"""PPO training loop for the tower_defence RL prototype.

Faction-parameterized (--faction, default arcane): the policy shape
is shared across factions (17/22/46-dim state, 86 actions), with trailing
build slots padded/masked for factions with fewer than 7 towers
(see env.FACTION_TOWERS).
The game runs in TypeScript. Each iteration:
  1. Export the current policy to JSON (the live policy the TS runner loads).
  2. Run the TS episode runner as a subprocess to collect trajectories.
  3. Compute GAE advantages from the recorded rewards/values.
  4. PPO update (clipped surrogate + clipped value loss + entropy bonus + KL early stop).
  5. Optional periodic deterministic evaluation + best-policy checkpointing.

A failed runner invocation or missing trajectory file skips that iteration
(logged, run continues) instead of crashing the whole training run.
"""

import argparse
import copy
import json
import logging
import random
import shutil
from pathlib import Path

import numpy as np
import os
import torch
import torch.nn as nn

from env import (ACTION_DIM, ACTION_SAVE, ACTION_UPGRADE, MAX_BUILD_ACTIONS,
                 STATE_DIM, STATE_DIM_V3, STATE_DIM_V4, STATE_DIM_V5,
                 STATE_DIM_V6, STATE_DIM_V7, STATE_DIM_V8, ZONE_DIM,
                 AURA_FEATURE_NAMES, ZONE_EXPOSURE_FEATURE_NAMES,
                 ZONE_MAZE_FEATURE_NAMES, ZONE_SYNERGY_FEATURE_NAMES,
                 ZONE_TOPOLOGY_FEATURE_NAMES, action_dim,
                 action_save, action_upgrade, build_slots, build_towers,
                 collect_trajectories, compute_gae, episode_stats,
                 load_trajectories, state_dim, summary_stats, zone_of_cell)
from policy import (ActorCritic, EntitySetActorCritic,
                    EntityPointerActorCritic,
                    ResidualEntityPointerActorCritic,
                    StructuredActorCritic, load_any_policy)
from policy import (HEAD_OFFSETS, STRUCTURED_PLACEMENT_CELL_FEATURES,
                    STRUCTURED_PLACEMENT_CELL_SLOTS, _KIND_USES,
                    _KIND_USES_TOPK)
import eval_protocol
from env import (ACTION_KINDS, MAX_BUILD_SLOTS, STRUCTURED_HEAD_DIM,
                 STRUCTURED_HEAD_NAMES, STRUCTURED_HEAD_PARENTS,
                 STRUCTURED_STATE_DIM,
                 STRUCTURED_STATE_DIM_V2, STRUCTURED_STATE_DIM_V3,
                 STRUCTURED_STATE_DIM_V4, STRUCTURED_STATE_DIM_V5,
                 STRUCTURED_STATE_DIM_V6, STRUCTURED_STATE_DIM_V7,
                 STRUCTURED_STATE_DIM_V8, STRUCTURED_STATE_DIM_V9)

logging.basicConfig(level=logging.INFO,
                    format='%(asctime)s %(levelname)s %(message)s')
logger = logging.getLogger(__name__)

REPO_ROOT = Path(__file__).resolve().parents[3]
DEFAULT_RUNNER = Path(__file__).parent / 'run_episode.mts'
DEFAULT_POLICY_OUT = Path(__file__).parent / 'policy-arcane.json'
DEFAULT_CKPT_DIR = Path(__file__).parent / 'checkpoints'
DEFAULT_TRAJ_DIR = Path(__file__).parent / 'trajectories'
DEFAULT_BC_DATA = REPO_ROOT / 'ml' / 'placement-data.jsonl'


# ---------------------------------------------------------------------------
# Behavior-cloning warm start
# ---------------------------------------------------------------------------

def reconstruct_bc_state(example, faction='arcane', state_version=2):
    """Rebuild the RL state and v2 action at a recorded placement.

    From a placement-data example (wave, gold/lives if recorded, board
    list of [towerId, col, row], chosen [col, row]). Next-wave features
    are unknown at capture time so they are 0; candidate-cell count is
    unknown, use 0.5. Feature 15 is occupied zones / 12.
    For state_version 3 or 4, pads spatial features with sensible estimates
    (zone tower counts derived from board).
    Returns (state list of floats, action int) or None if the tower
    built is not one of the faction's build actions or the placement
    cell is missing.
    """
    towers = build_towers(faction)
    slots = build_slots(faction)
    tower_id = example.get('towerId')
    if tower_id not in towers:
        return None
    chosen = example.get('chosen')
    if not chosen or len(chosen) < 2:
        return None
    board = example.get('board', []) or []
    counts = {t: 0 for t in towers}
    occupied = set()
    zone_towers = [0] * ZONE_DIM
    for entry in board:
        tid = entry[0] if entry else None
        if tid in counts:
            counts[tid] += 1
        if entry and len(entry) >= 3:
            z = zone_of_cell(entry[1], entry[2])
            occupied.add(z)
            zone_towers[z] += 1
    state = [
        example.get('wave', 0) / 20.0,
        min(example.get('gold', 1000.0) / 1000.0, 1.0),
        min(example.get('lives', 100.0) / 100.0, 1.0),
        min(len(board) / 100.0, 1.0),
    ]
    state += [min(counts.get(t, 0) / 20.0, 1.0) for t in towers]
    state += [0.0] * (slots - len(towers))
    state += [0.0, 0.0, 0.0, 0.0]  # next-wave features unknown
    state += [min(len(occupied) / ZONE_DIM, 1.0)]  # occupied zones
    state += [0.5]                  # candidate cells unknown
    if state_version >= 3:
        # 5 global spatial aggregates (estimated from board size)
        cov_est = min(len(board) / 20.0, 1.0)
        state += [cov_est, 0.0, 0.3, 0.2, 1.0 if len(board) >= 6 else 0.0]
    if state_version >= 4:
        # 12 zone tower densities + 12 zone path-coverage potentials
        state += [min(c / 10.0, 1.0) for c in zone_towers]
        state += [0.3] * ZONE_DIM
    if state_version >= 5:
        state += [0.0] * len(ZONE_MAZE_FEATURE_NAMES)
    if state_version >= 6:
        state += [0.0] * len(ZONE_EXPOSURE_FEATURE_NAMES)
    if state_version >= 7:
        state += [0.0] * len(ZONE_TOPOLOGY_FEATURE_NAMES)
    if state_version >= 8:
        state += [0.0] * len(AURA_FEATURE_NAMES)
        state += [0.0] * len(ZONE_SYNERGY_FEATURE_NAMES)
    expected = state_dim(faction, state_version)
    assert len(state) == expected
    tower_idx = towers.index(tower_id)
    zone = zone_of_cell(chosen[0], chosen[1])
    return state, tower_idx * ZONE_DIM + zone


def load_bc_data(path, faction='arcane', state_version=2):
    """Load (states, actions) for behavior cloning from placement data."""
    path = Path(path)
    if not path.exists():
        logger.warning('BC data not found: %s (may only exist on Alex\'s '
                       'desktop) — skipping pre-training', path)
        return None, None
    states, actions = [], []
    n_skipped = 0
    with open(path) as f:
        for line in f:
            line = line.strip()
            if not line:
                continue
            ex = json.loads(line)
            if ex.get('faction') != faction:
                continue
            if 'state' in ex and 'action' in ex:
                # New generate_bc_data.mts format: pre-extracted
                # (state, action) pairs with the full feature vector.
                if len(ex['state']) != state_dim(faction, state_version):
                    n_skipped += 1
                    continue
                states.append([float(x) for x in ex['state']])
                actions.append(int(ex['action']))
                continue
            rec = reconstruct_bc_state(ex, faction, state_version=state_version)
            if rec is None:
                n_skipped += 1
                continue
            s, a = rec
            states.append(s)
            actions.append(a)
    if not states:
        logger.warning('BC data: no usable %s examples in %s', faction, path)
        return None, None
    logger.info('BC data: %d %s examples (%d skipped: non-build tower '
                'or missing placement)', len(states), faction, n_skipped)
    return (torch.tensor(states, dtype=torch.float32),
            torch.tensor(actions, dtype=torch.long))


def behavior_clone(policy, data_path, device, epochs=20, lr=1e-3,
                   batch_size=16, faction='arcane', state_version=2):
    """Cross-entropy warm start: teach 'build what Alex builds'."""
    states, actions = load_bc_data(data_path, faction, state_version=state_version)
    if states is None:
        return None
    states, actions = states.to(device), actions.to(device)
    if len(states) < 10:
        logger.warning('BC data is very thin (%d examples) — warm start '
                       'will be weak; PPO will have to do most of the work',
                       len(states))
    opt = torch.optim.AdamW(policy.parameters(), lr=lr, weight_decay=0.01)
    n = len(states)
    for epoch in range(epochs):
        policy.train()
        perm = torch.randperm(n, device=device)
        total_loss, total_correct = 0.0, 0
        for i in range(0, n, batch_size):
            idx = perm[i:i + batch_size]
            logits, _ = policy(states[idx])
            loss = nn.functional.cross_entropy(logits, actions[idx])
            opt.zero_grad()
            loss.backward()
            torch.nn.utils.clip_grad_norm_(policy.parameters(), 1.0)
            opt.step()
            total_loss += loss.item() * len(idx)
            total_correct += (logits.argmax(-1) == actions[idx]).sum().item()
        acc = total_correct / n
        if (epoch + 1) % 5 == 0 or epoch == 0:
            logger.info('  BC epoch %d/%d: loss=%.4f top1-acc=%.3f',
                        epoch + 1, epochs, total_loss / n, acc)
    policy.eval()
    with torch.no_grad():
        logits, _ = policy(states)
        acc = (logits.argmax(-1) == actions).float().mean().item()
    logger.info('BC pre-training done: top-1 accuracy %.3f on %d examples',
                acc, n)
    return acc


# ---------------------------------------------------------------------------
# PPO
# ---------------------------------------------------------------------------

def group_key_from_summary(episodes, summary, factions=None, modes=None):
    """Return one ``(faction, mode)`` group label per episode.

    For the common single-faction/single-mode case callers can pass the
    values directly. Multi-task training maps episodes to the runner's
    per-episode summary rows (same order) when available, falling back to
    a single global group.
    """
    n = len(episodes)
    if factions is None or modes is None:
        return ['all'] * n
    if len(factions) == 1 and len(modes) == 1:
        return [f'{factions[0]}:{modes[0]}'] * n
    rows = (summary or {}).get('episodes') if isinstance(summary, dict) else None
    if isinstance(rows, list) and len(rows) == n:
        out = []
        for row in rows:
            mode = row.get('matchMode')
            faction = row.get('faction')
            if mode is None or faction is None:
                # summary rows only carry match-mode info in newer runners
                return ['all'] * n
            out.append(f'{faction}:{mode}')
        return out
    return ['all'] * n


def flatten(episodes, action_dim_value=ACTION_DIM, groups=None):
    """Flatten GAE-annotated episodes into training tensors (numpy)."""
    states, actions, old_logprobs, old_values, masks, advs, rets = (
        [], [], [], [], [], [], []
    )
    group_rows = []
    heads = []
    cell_features = []
    has_cell_features = False
    for ep in episodes:
        for s in ep:
            states.append(s['state'])
            actions.append(s['action'])
            if 'heads' in s:
                heads.append(s['heads'])
            if 'cellFeatures' in s:
                has_cell_features = True
                cell_features.append(s['cellFeatures'])
            else:
                cell_features.append([0.0] * (4 * 9))
            old_logprobs.append(s['logprob'])
            old_values.append(s.get('value', 0.0))
            masks.append(s.get('mask', [1] * action_dim_value))
            advs.append(s['advantage'])
            rets.append(s['return'])
    out_heads = {}
    if heads:
        if len(heads) != len(states):
            raise ValueError('flatten: mixed schema-1 and schema-2 steps in one batch')
        out_heads = {'heads': np.array(heads, dtype=np.int64)}
    out_cells = {}
    if has_cell_features:
        out_cells = {'cell_features': np.array(cell_features, dtype=np.float32)}
    if groups is not None:
        if len(groups) != len(episodes):
            raise ValueError('flatten: groups must have one label per episode')
        for g, ep in zip(groups, episodes):
            group_rows.extend([g] * len(ep))
        out_groups = {'groups': np.asarray(group_rows, dtype=object)}
    else:
        out_groups = {}
    return {
        **out_heads,
        **out_cells,
        **out_groups,
        'states': np.array(states, dtype=np.float32),
        'actions': np.array(actions, dtype=np.int64),
        'old_logprobs': np.array(old_logprobs, dtype=np.float32),
        'old_values': np.array(old_values, dtype=np.float32),
        'masks': np.array(masks, dtype=np.float32),
        'advantages': np.array(advs, dtype=np.float32),
        'returns': np.array(rets, dtype=np.float32),
    }


def structured_board_potential(states):
    """Per-state board-strength potential for PBRS.

    Uses the structured state v2+ per-tower value block (32 slots x
    [cells, log1p(dmgPerCreep)/10, log1p(upgGain)/10, upgValue]):
    phi = log1p(sum dmgPerCreep) + 0.15*log1p(sum upgGain). Returns an
    array of shape [N] (zeros for state layouts without the block).
    """
    s = np.asarray(states, dtype=np.float32)
    if s.ndim == 1:
        s = s[None, :]
    if s.shape[1] < STRUCTURED_STATE_DIM_V2:
        return np.zeros(s.shape[0], dtype=np.float32)
    # The value block is appended after v1; 4 values per 32 slots.
    off = STRUCTURED_STATE_DIM
    v = s[:, off:off + 32 * 4].reshape(s.shape[0], 32, 4)
    dmg = np.expm1(10.0 * np.clip(v[:, :, 1], 0.0, 1.0))
    upg = np.expm1(10.0 * np.clip(v[:, :, 2], 0.0, 1.0))
    phi = np.log1p(dmg.sum(axis=1)) + 0.15 * np.log1p(upg.sum(axis=1))
    if s.shape[1] >= STRUCTURED_STATE_DIM_V5:
        # v5 appends firewall beam state; a live beam across the lane
        # has real defensive value (dps + slow) that the v2 damage
        # block misses because a firewall's own damage is 0.
        fw = s[:, STRUCTURED_STATE_DIM_V4:STRUCTURED_STATE_DIM_V5]
        phi = phi + 2.0 * fw[:, 2] + 0.25 * fw[:, 0]
    return phi.astype(np.float32)


def load_structured_potential(path):
    """Load a JSON MLP written by train_potential.py as callable phi(states).

    Returns predicted remaining waves per state (raw units, not the
    network's normalised output), matching the scale of the board
    heuristic potential.
    """
    data = json.loads(Path(path).read_text())
    if data.get('kind') != 'structured_board_potential':
        raise ValueError(f'{path}: not a structured_board_potential model')
    L = data['layers']
    w1 = np.asarray(L['w1'], dtype=np.float32)
    b1 = np.asarray(L['b1'], dtype=np.float32)
    w2 = np.asarray(L['w2'], dtype=np.float32)
    b2 = np.asarray(L['b2'], dtype=np.float32)
    w3 = np.asarray(L['w3'], dtype=np.float32)
    b3 = np.asarray(L['b3'], dtype=np.float32)
    dim = int(data['input_dim'])
    scale = float(data.get('label_scale', 1.0))

    def phi(states):
        x = np.asarray(states, dtype=np.float32)
        if x.ndim == 1:
            x = x[None, :]
        x = x[:, :dim]
        h1 = np.maximum(0.0, x @ w1.T + b1)
        h2 = np.maximum(0.0, h1 @ w2.T + b2)
        return ((h2 @ w3.T + b3).reshape(-1) * scale).astype(np.float32)

    return phi


def add_potential_shaping(episodes, gamma=0.99, coef=1.0, potential_fn=None,
                          wave_gamma=None, wave_lam=None):
    """Add potential-based reward shaping to every step in place.

    r'_t = r_t + coef * (gamma * phi(s_{t+1}) - phi(s_t)), with a true
    terminal state's potential taken as 0. With ``wave_gamma`` the
    discount matches ``compute_gae``'s per-wave discount, preserving PBRS
    policy invariance. A truncated (time/wave-limit) final step keeps its
    own potential instead of being treated as a zero-potential terminal.
    Because the term is a difference of a state potential, the optimal
    policy is unchanged; it only densifies credit assignment.
    """
    if coef == 0:
        return episodes
    if wave_gamma is not None and wave_lam is None:
        wave_lam = 0.95
    for ep in episodes:
        if not ep:
            continue
        states = np.asarray([st['state'] for st in ep], dtype=np.float32)
        phi = (potential_fn(states) if potential_fn is not None
               else structured_board_potential(states))
        n = len(ep)
        per_wave = wave_gamma is not None and all('wave' in s for s in ep)
        for t, step in enumerate(ep):
            truncated = bool(step.get('truncated', False))
            if t + 1 < n:
                next_phi = float(phi[t + 1])
            elif truncated:
                next_phi = float(phi[t])
            else:
                next_phi = 0.0
            g = gamma
            if per_wave and t + 1 < n:
                dw = max(0, int(ep[t + 1]['wave']) - int(step['wave']))
                g = wave_gamma ** dw
            elif per_wave and truncated:
                g = wave_gamma ** int(step.get('truncation_wave_delta', 1))
            step['reward'] = float(step.get('reward', 0.0)) + coef * (
                g * next_phi - float(phi[t]))
    return episodes


def _split_grad_params(policy):
    """Return (actor_params, critic_params) for decoupled policies.

    Decoupled architectures have no shared actor/critic trunk, so clipping
    the two groups independently prevents a large critic MSE gradient from
    shrinking the actor's effective step (and vice versa). Architectures
    with a genuinely shared trunk return (None, None) and fall back to a
    single combined clip.
    """
    actor, critic = [], []
    for name, param in policy.named_parameters():
        if not param.requires_grad:
            continue
        if name.startswith(('critic_', 'value_head.')):
            critic.append(param)
        else:
            actor.append(param)
    shared_trunk = any(n.startswith(('trunk', 'trunk1', 'trunk2'))
                       for n, _ in policy.named_parameters())
    if shared_trunk:
        return None, None
    return actor, critic


def _clip_update_grads(policy, max_norm=0.5):
    actor, critic = _split_grad_params(policy)
    if actor is None:
        torch.nn.utils.clip_grad_norm_(policy.parameters(), max_norm)
        return
    if actor:
        torch.nn.utils.clip_grad_norm_(actor, max_norm)
    if critic:
        torch.nn.utils.clip_grad_norm_(critic, max_norm)


def normalize_advantages_by_group(batch):
    """Standardize advantages within each ``batch['groups']`` entry.

    Mixed-mode/multi-faction batches have incompatible advantage scales
    (e.g. endless-60 vs standard-30). Pooling them into one mean/std lets
    the larger-return group dominate the policy update. Group labels are
    plain strings such as ``"arcane:standard"``.
    """
    adv = np.asarray(batch['advantages'], dtype=np.float32)
    groups = batch.get('groups')
    if groups is None:
        batch['advantages'] = (adv - adv.mean()) / (adv.std() + 1e-8)
        return batch
    groups = np.asarray(groups)
    out = np.empty_like(adv)
    for g in np.unique(groups):
        idx = groups == g
        a = adv[idx]
        out[idx] = (a - a.mean()) / (a.std() + 1e-8)
    batch['advantages'] = out
    return batch


def _structured_log_probs(policy, states, heads_idx, masks, cell_features=None):
    """Masked log-softmax for every action head, shape [B, head, dim].

    Mirrors the distribution used by ``StructuredActorCritic.evaluate``
    (including the entity/pointer placement variants), so a KL computed
    from these tensors is the exact factorized-policy KL, not a
    single-sample logprob difference.
    """
    is_entity_set = isinstance(policy, EntitySetActorCritic)
    is_entity = isinstance(policy, (EntityPointerActorCritic,
                                   ResidualEntityPointerActorCritic))
    if is_entity_set:
        features, _, tokens = policy._encode(states)
        uses_table = _KIND_USES
    elif is_entity:
        features, _, tokens = policy._encode(states)
        if getattr(policy, 'placement', None) == 'grid4':
            if cell_features is None:
                cell_features = torch.zeros(
                    states.shape[0], STRUCTURED_PLACEMENT_CELL_SLOTS,
                    STRUCTURED_PLACEMENT_CELL_FEATURES,
                    device=states.device, dtype=states.dtype)
            else:
                cell_features = cell_features.to(
                    device=states.device, dtype=states.dtype).reshape(
                    states.shape[0], STRUCTURED_PLACEMENT_CELL_SLOTS,
                    STRUCTURED_PLACEMENT_CELL_FEATURES)
        uses_table = (_KIND_USES_TOPK
                      if policy.placement in ('topk4', 'grid4') else _KIND_USES)
    else:
        features, _ = policy.trunk(states)
        tokens = None
        uses_table = _KIND_USES
    kind_idx = heads_idx[:, 0]
    uses = uses_table.to(states.device)[kind_idx]
    out = []
    for j, h in enumerate(STRUCTURED_HEAD_NAMES):
        used = uses[:, j]
        lo, hi = HEAD_OFFSETS[h]
        m = masks[:, lo:hi]
        m = torch.where(used.unsqueeze(-1), m, torch.ones_like(m))
        parent = STRUCTURED_HEAD_PARENTS.get(h)
        parent_idx = (heads_idx[:, STRUCTURED_HEAD_NAMES.index(parent)]
                      if parent else None)
        if is_entity or is_entity_set:
            placement = getattr(policy, 'placement', None)
            if placement == 'topk4' and h == 'branch':
                is_build = kind_idx == ACTION_KINDS.index('build')
                z_idx = heads_idx[:, STRUCTURED_HEAD_NAMES.index('buildZone')]
                u_idx = heads_idx[:, STRUCTURED_HEAD_NAMES.index('upgradeTarget')]
                parent_idx = torch.where(is_build, z_idx, u_idx)
            if placement == 'grid4' and h == 'branch':
                is_build = kind_idx == ACTION_KINDS.index('build')
                normal = policy.head_logits(h, features, parent_idx, tokens)
                t_idx = heads_idx[:, STRUCTURED_HEAD_NAMES.index('buildTower')]
                z_idx = heads_idx[:, STRUCTURED_HEAD_NAMES.index('buildZone')]
                cell = policy.cell_logits(features, tokens, t_idx, z_idx,
                                          cell_features)
                logits = torch.where(is_build.unsqueeze(-1), cell, normal)
            else:
                logits = policy.head_logits(h, features, parent_idx, tokens)
        else:
            logits = policy.head_logits(h, features, parent_idx)
        logits = logits.masked_fill(m == 0, -1e9)
        out.append(torch.log_softmax(logits, dim=-1))
    return out, uses


def _structured_kl_to_base(policy, base_policy, states, heads_idx, masks,
                           cell_features=None, weight=None):
    """Exact per-head KL(pi || base), averaged over used heads.

    The previous implementation used a detached single-sample logprob
    from the base policy, which made the base cancel out of the gradient
    and simply pushed down the sampled actions' logprob. Summing the full
    masked categorical KL over the heads the sampled action actually uses
    gives the exact per-state KL of the used heads with the correct
    gradient (the expected-KL direction). It still conditions on the
    behavior action's used-head set, so it is not a full joint-sequence
    KL over every possible action.
    """
    new_lps, uses = _structured_log_probs(
        policy, states, heads_idx, masks, cell_features)
    with torch.no_grad():
        base_lps, _ = _structured_log_probs(
            base_policy, states, heads_idx, masks, cell_features)
    kl = torch.zeros(states.shape[0], device=states.device)
    for lsm, base_lsm, used in zip(new_lps, base_lps, uses.T):
        p = lsm.exp()
        term = (p * (lsm - base_lsm)).sum(-1)
        kl = kl + term * used.to(term.dtype)
    if weight is not None:  # per-row anchor strength, e.g. looser on losing cells
        kl = kl * weight
    return kl.mean()


def ppo_update(policy, opt, batch, device, clip, ppo_epochs, minibatch,
               entropy_coef, value_coef, target_kl=None, clip_value=False,
               value_clip=None, critic_only=False, anchor=None, anchor_coef=0.0,
               base_policy=None, base_kl_coef=0.0):
    """Run ppo_epochs of minibatch PPO updates on one iteration's data.

    Includes:
      - Optional value clipping. ``clip_value`` enables it and
        ``value_clip`` (default: ``clip``) is the absolute trust region in
        raw return units. Returns span roughly [-1, 10+], so the old
        reuse of the 0.2 policy ratio clip is disabled by default.
      - Target-KL early stopping per epoch (prevents catastrophic policy
        drift when advantages spike)
    """
    if value_clip is None:
        value_clip = clip
    states = torch.tensor(batch['states'], device=device)
    actions = torch.tensor(batch['actions'], device=device)
    old_logprobs = torch.tensor(batch['old_logprobs'], device=device)
    old_values = torch.tensor(batch['old_values'], device=device)
    masks = torch.tensor(batch['masks'], device=device)
    advantages = torch.tensor(batch['advantages'], device=device)
    returns = torch.tensor(batch['returns'], device=device)
    structured = isinstance(policy, StructuredActorCritic)
    if structured:
        heads = torch.tensor(batch['heads'], device=device)
    cell_features = None
    if structured and batch.get('cell_features') is not None:
        cell_features = torch.tensor(batch['cell_features'], device=device)
    kl_weight = (torch.tensor(batch['kl_weight'], device=device)
                 if 'kl_weight' in batch else None)
    n = len(states)

    stats = {'policy_loss': 0.0, 'value_loss': 0.0, 'entropy': 0.0,
             'approx_kl': 0.0, 'clip_frac': 0.0, 'base_kl': 0.0}
    n_updates = 0
    for epoch in range(ppo_epochs):
        perm = torch.randperm(n, device=device)
        epoch_kl = 0.0
        epoch_steps = 0
        for i in range(0, n, minibatch):
            idx = perm[i:i + minibatch]
            base_kl_term = None
            if structured:
                eval_kwargs = {}
                if cell_features is not None and getattr(policy, 'placement', None) == 'grid4':
                    eval_kwargs['cell_features'] = cell_features[idx]
                new_logprobs, ent, v_pred = policy.evaluate(
                    states[idx], heads[idx], masks[idx], **eval_kwargs)
                entropy = ent.mean()
                if base_policy is not None and base_kl_coef > 0:
                    base_kl_term = _structured_kl_to_base(
                        policy, base_policy, states[idx], heads[idx],
                        masks[idx], eval_kwargs.get('cell_features'),
                        None if kl_weight is None else kl_weight[idx])
            else:
                logits, value = policy(states[idx], masks[idx])
                v_pred = value.squeeze(-1)
                log_probs = torch.log_softmax(logits, dim=-1)
                new_logprobs = log_probs.gather(1, actions[idx].unsqueeze(1)).squeeze(1)
                probs = log_probs.exp()
                entropy = -(probs * log_probs).sum(-1).mean()

            logratio = new_logprobs - old_logprobs[idx]
            ratio = torch.exp(logratio)
            surr1 = ratio * advantages[idx]
            surr2 = torch.clamp(ratio, 1 - clip, 1 + clip) * advantages[idx]
            policy_loss = -torch.min(surr1, surr2).mean()

            if isinstance(policy, EntitySetActorCritic):
                # Symlog two-hot distributional critic: train the 41-bin
                # logits with cross-entropy against the two-hot return
                # target. evaluate() exposes their expected raw value.
                value_loss = policy.value_loss(states[idx], returns[idx])
            elif clip_value:
                v_clipped = old_values[idx] + torch.clamp(
                    v_pred - old_values[idx], -value_clip, value_clip)
                v_loss1 = (v_pred - returns[idx]) ** 2
                v_loss2 = (v_clipped - returns[idx]) ** 2
                value_loss = 0.5 * torch.max(v_loss1, v_loss2).mean()
            else:
                # Preserve the historical 0.5 factor (the clipped branch
                # also used 0.5*MSE), so disabling clipping doesn't
                # silently double the effective value_coef.
                value_loss = 0.5 * nn.functional.mse_loss(v_pred, returns[idx])

            if anchor is not None and anchor_coef > 0 and not critic_only:
                # Teacher anchor (DAPG-style): keep the joint log-prob of the
                # distillation labels high so PPO improves on the cloned
                # policy instead of drifting away from it.
                a_s, a_h, a_m, a_q = anchor
                aidx = torch.randint(0, len(a_s), (minibatch,), device=device)
                if a_q is not None:
                    # Soft anchor: expected NLL under the teacher's full
                    # distribution, so the anchor keeps the policy's useful
                    # randomness instead of pulling it toward the argmax.
                    from distill_structured import soft_loss
                    if isinstance(policy, EntitySetActorCritic):
                        feats, _, tok = policy._encode(a_s[aidx])
                    else:
                        feats, _ = policy.trunk(a_s[aidx])
                        tok = None
                    anchor_nll = soft_loss(policy, feats, a_m[aidx],
                                           {k: t[aidx] for k, t in a_q.items()},
                                           tokens=tok).mean()
                else:
                    a_logp, _, _ = policy.evaluate(a_s[aidx], a_h[aidx], a_m[aidx])
                    anchor_nll = -a_logp.mean()
            else:
                anchor_nll = None
            if critic_only:
                # Critic warmup: fit the value head to this policy's returns
                # without moving the (pretrained) actor.
                loss = value_coef * value_loss
            else:
                loss = policy_loss + value_coef * value_loss - entropy_coef * entropy
                if anchor_nll is not None:
                    loss = loss + anchor_coef * anchor_nll
                if base_kl_term is not None:
                    loss = loss + base_kl_coef * base_kl_term

            opt.zero_grad()
            loss.backward()
            _clip_update_grads(policy, 0.5)
            opt.step()

            with torch.no_grad():
                # Schulman's unbiased approx KL estimator: (ratio - 1) - logratio
                approx_kl = ((ratio - 1) - logratio).mean().item()
                clip_frac = ((ratio < 1 - clip) | (ratio > 1 + clip)).float().mean().item()
            stats['policy_loss'] += policy_loss.item()
            stats['value_loss'] += value_loss.item()
            stats['entropy'] += entropy.item()
            stats['approx_kl'] += approx_kl
            stats['clip_frac'] += clip_frac
            if base_kl_term is not None:
                stats['base_kl'] += base_kl_term.item()
            n_updates += 1
            epoch_kl += approx_kl
            epoch_steps += 1

        if not critic_only and target_kl is not None and epoch_steps > 0:
            if (epoch_kl / epoch_steps) > 1.5 * target_kl:
                break

    for k in stats:
        stats[k] /= max(n_updates, 1)
    return stats


def run_mid_eval(policy_json, faction, difficulty, episodes, runner_path,
                 traj_dir, workers, map_arg='plains', match_mode='standard',
                 max_waves=None):
    """Run a deterministic evaluation on fixed seeds (100..100*episodes)."""
    seeds = [100 * (i + 1) for i in range(episodes)]
    eval_traj = traj_dir / '_mid_eval.jsonl'
    eval_sum = traj_dir / '_mid_eval_summary.json'
    extra = ['--faction', faction, '--map', map_arg, '--deterministic',
             '--seeds', ','.join(str(s) for s in seeds)]
    if match_mode == 'endless':
        extra += ['--match-mode', 'endless', '--max-waves', str(max_waves or 60)]
    eps, summary = collect_trajectories(
        policy_json, episodes, difficulty, eval_traj, eval_sum,
        runner_path, extra_args=extra, workers=workers)
    st = summary_stats(summary, episode_stats(eps))
    wins = int(round((st['win_rate'] or 0.0) * st['episodes']))
    return {
        'wins': wins,
        'episodes': st['episodes'],
        'win_rate': st['win_rate'] or 0.0,
        'avg_wave': st['avg_wave'] or 0.0,
        'median_wave': st.get('median_wave', st['avg_wave'] or 0.0),
        'mean_reward': st['mean_reward'] or 0.0,
    }


def save_checkpoint(policy, opt, iteration, history, ckpt_dir, faction='arcane'):
    ckpt_dir = Path(ckpt_dir)
    ckpt_dir.mkdir(parents=True, exist_ok=True)
    path = ckpt_dir / f'ppo-{faction}-iter{iteration}.pt'
    torch.save({
        'iteration': iteration,
        'policy_state': policy.state_dict(),
        'optimizer_state': opt.state_dict(),
        'history': history,
    }, path)
    return path


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--train-factions', default=None,
                   help='optional comma-separated factions for shared multi-faction '
                        'training; overrides --faction for rollouts')
    p.add_argument('--faction', default='arcane',
                   help='faction to train (arcane, psionic, ...)')
    p.add_argument('--episodes-per-iter', type=int, default=32)
    p.add_argument('--iters', type=int, default=50)
    p.add_argument('--policy-out', default=None,
                   help='live policy weights JSON the TS runner loads '
                        '(default: policy-<faction>.json)')
    p.add_argument('--best-policy-out', default=None,
                   help='path to save the best deterministic-eval policy JSON')
    p.add_argument('--ckpt-dir', default=str(DEFAULT_CKPT_DIR))
    p.add_argument('--resume', default=None, help='checkpoint .pt to resume from')
    p.add_argument('--total-iters', type=int, default=None,
                   help='run until this absolute iteration and anneal every '
                        'schedule (lr, entropy, anchor, critic warmup) over it, '
                        'so a --resume continues the original run exactly. '
                        'Default: --iters more iterations, schedules restart.')
    p.add_argument('--arch', default='decoupled_res',
                   choices=['shared', 'decoupled_res', 'entity_set_v2'],
                   help='network architecture (default: decoupled_res; '
                        'entity_set_v2 uses the semantic token transformer '
                        'with --structured)')
    p.add_argument('--structured', action='store_true',
                   help='train a schema-2 factorized policy (StructuredActorCritic, '
                        '441-dim state, kind + argument heads). Ignores --arch and '
                        '--state-version; --pretrain/--init-from-scorer unsupported.')
    p.add_argument('--entity-pointer', action='store_true',
                   help='use the entity/pointer schema-2 architecture (state v6, '
                        'tower/build/frontier token encoders + pointer heads); '
                        'requires --structured')
    p.add_argument('--placement', default=None, choices=['topk4', 'grid4'],
                   help='entity_pointer placement mode: topk4 reuses branch head as '
                        'learned 4-cell shortlist choice after buildZone; grid4 '
                        'scores state-v7 candidate cells with a conditioned head')
    p.add_argument('--residual-base', action='store_true',
                   help='with --entity-pointer: use the behavior-preserving residual '
                        'architecture (flat base heads + zero-init pointer deltas)')
    p.add_argument('--freeze-base', action='store_true',
                   help='with --entity-pointer --residual-base: freeze the flat actor '
                        'trunk and base heads; train tokens/residuals/critic only')
    p.add_argument('--structured-state-version', type=int, default=1,
                   choices=[1, 2, 3, 4, 5, 6, 7, 8, 9],
                   help='structured state layout for a fresh --structured policy '
                        '(1=441, 2=569, 3=578, 4=591, 5=595, 6=787, 7=868, '
                        '8=928, 9=1907 entity tokens); ignored with --init-policy')
    p.add_argument('--init-policy', default=None,
                   help='schema-2 policy JSON to start from (e.g. the output of '
                        'distill_structured.py); requires --structured')
    p.add_argument('--eval-start', action='store_true',
                   help='evaluate the starting policy before iteration 1 when '
                        'using --eval-protocol (also automatic with --init-policy)')
    p.add_argument('--eval-protocol', action='store_true',
                   help='mid-run evals use eval_protocol.py (the exact '
                        'baseline-<faction>-schema1.json pairing of map and '
                        'seed) with --eval-episodes episodes')
    p.add_argument('--anchor-data', default=None,
                   help='glob of generate_structured_bc JSONL: adds a teacher '
                        'log-likelihood term to every PPO minibatch (requires --structured)')
    p.add_argument('--anchor-coef', type=float, default=0.0,
                   help='weight of the teacher anchor term (annealed with --anchor-final)')
    p.add_argument('--anchor-final', type=float, default=None)
    p.add_argument('--anchor-soft', action='store_true',
                   help='anchor to the teacher distribution (soft field of the '
                        'anchor data) instead of its argmax labels')
    p.add_argument('--eval-stochastic', action='store_true',
                   help='--eval-protocol plays sampled moves (with a private '
                        'policy RNG) instead of argmax')
    p.add_argument('--eval-temperature', type=float, default=1.0)
    p.add_argument('--eval-repeats', type=int, default=1,
                   help='replay the eval episode set this many times (stochastic only)')
    p.add_argument('--critic-warmup', type=int, default=0,
                   help='first N iterations update only the critic (use with '
                        '--init-policy so a fresh/teacher-fit critic cannot '
                        'push the cloned actor around)')
    p.add_argument('--hidden-dim', type=int, default=128,
                   help='hidden dimension for decoupled_res trunk')
    p.add_argument('--lr', type=float, default=3e-4)
    p.add_argument('--lr-final', type=float, default=None,
                   help='if set, linearly anneal learning rate to this value')
    p.add_argument('--clip', type=float, default=0.2)
    p.add_argument('--clip-value', action='store_true',
                    help='clip critic values by --value-clip (absolute raw-return '
                         'units). Off by default: raw returns span [-1, 10+], '
                         'so the old policy-ratio clip of 0.2 froze learning.')
    p.add_argument('--value-clip', type=float, default=1.0,
                    help='absolute trust region for --clip-value (raw return units)')
    p.add_argument('--target-kl', type=float, default=0.02,
                   help='target KL for early-stopping PPO epochs (0 to disable)')
    p.add_argument('--gamma', type=float, default=0.99)
    p.add_argument('--gae-lambda', type=float, default=0.95)
    p.add_argument('--wave-gamma', type=float, default=None,
                   help='discount per game wave instead of per decision '
                        '(needs trajectories with a wave field)')
    p.add_argument('--wave-lambda', type=float, default=None,
                   help='GAE lambda per wave (default: --gae-lambda)')
    p.add_argument('--eval-guard-frac', type=float, default=None,
                   help='a checkpoint can only become best if its standard-map '
                        'wins are at least this fraction of the start policy\'s')
    p.add_argument('--eval-guard-avg-frac', type=float, default=None,
                   help='a checkpoint can only become best if its guard-mode '
                        'avg wave is at least this fraction of the start policy\'s')
    p.add_argument('--eval-guard-waves', type=int, default=30,
                   help='guard evaluation wave count (default 30; used with '
                        '--eval-guard-frac/--eval-guard-avg-frac in endless mode)')
    p.add_argument('--ppo-epochs', type=int, default=4)
    p.add_argument('--minibatch', type=int, default=64)
    p.add_argument('--base-kl-coef', type=float, default=0.0,
                   help='structured only: penalty on (logprob - initial base policy logprob)')
    p.add_argument('--base-kl-final', type=float, default=None,
                   help='final --base-kl-coef value (linear schedule)')
    p.add_argument('--entropy-coef', type=float, default=0.01)
    p.add_argument('--entropy-final', type=float, default=None,
                   help='if set, linearly anneal the entropy coefficient '
                        'from --entropy-coef to this value over the run.')
    p.add_argument('--value-coef', type=float, default=0.5)
    p.add_argument('--eval-every', type=int, default=20,
                   help='run deterministic eval every N iterations (0 to disable)')
    p.add_argument('--eval-episodes', type=int, default=25,
                   help='number of fixed-seed episodes per mid-run eval')
    p.add_argument('--pretrain', action='store_true',
                   help='behavior-cloning warm start before PPO')
    p.add_argument('--bc-data', default=str(DEFAULT_BC_DATA))
    p.add_argument('--bc-epochs', type=int, default=20)
    p.add_argument('--bc-lr', type=float, default=1e-3)
    p.add_argument('--init-from-scorer', default=None,
                   help='imitation scorer .pt to warm-start trunk2/value')
    p.add_argument('--runner', default=str(DEFAULT_RUNNER),
                   help='path to run_episode.mts')
    p.add_argument('--traj-dir', default=None,
                   help='trajectory output dir '
                        '(default: trajectories-<faction>)')
    p.add_argument('--difficulty', default='hard')
    p.add_argument('--match-mode', default='standard',
                   choices=['standard', 'endless'],
                   help='standard fixed-wave matches or endless generated scaling '
                        'waves (episode ends on loss or --max-waves)')
    p.add_argument('--train-modes', default=None,
                   help='optional comma-separated match modes for mixed rollout '
                        'training (e.g. endless,standard); defaults to --match-mode')
    p.add_argument('--train-standard-waves', type=int, default=30,
                   help='wave count for standard-mode episodes in --train-modes')
    p.add_argument('--max-waves', type=int, default=60,
                   help='safety cap on waves in endless training matches')
    p.add_argument('--potential-coef', type=float, default=0.0,
                   help='weight of potential-based board-strength shaping '
                        '(structured schema-2 states only). 0 disables.')
    p.add_argument('--potential-model', default=None,
                   help='JSON MLP from train_potential.py; replaces the '
                        'heuristic board potential when --potential-coef != 0')
    p.add_argument('--map-sample', action='store_true',
                   help='draw each training episode\'s map at random from --map '
                        '(repeat an id to weight it; "random" = procedural map)')
    p.add_argument('--eval-random-episodes', type=int, default=0,
                   help='add this many procedural-map games (one map per seed) to '
                        'every --eval-protocol eval; wins count toward selection')
    p.add_argument('--eval-random-seed-start', type=int, default=200007,
                   help='first seed of the procedural-map selection set (step 100)')
    p.add_argument('--eval-seed-start', type=int, default=None,
                   help='first seed for --eval-protocol mid-run evals '
                        '(default: legacy baseline EVAL_SEEDS 100..2500). '
                        'Use a fresh held-out start, e.g. 310007.')
    p.add_argument('--eval-n-seeds', type=int, default=25,
                   help='number of seeds for --eval-protocol mid-run evals')
    p.add_argument('--eval-require-fresh', action='store_true',
                   help='reject mid-run eval seeds that overlap EVAL_SEEDS '
                        'or the retired 50007 set')
    p.add_argument('--checkpoint-evals', action='store_true',
                   help='save a .pt snapshot at every eval iteration so '
                        'best-checkpoint selection is auditable instead of '
                        'only keeping the argmax of noisy evals')
    p.add_argument('--eval-repeats-ci', type=int, default=1,
                   help='number of independent sampled repeats for mid-run '
                        'eval; 1 keeps legacy behavior. The report records '
                        'mean and 95%% bootstrap CI from episodes_detail.')
    p.add_argument('--eval-waves', type=int, default=20,
                   help='waves per match in --eval-protocol evals (20 = scored length)')
    p.add_argument('--map', default='plains',
                   help='map id, comma-separated list, or "all" for all 8 standard maps')
    p.add_argument('--state-version', type=int, default=7, choices=[2, 3, 4, 5, 6, 7, 8],
                   help='state features: 2 = 17-dim, 3 = 22-dim, '
                        '4 = 46-dim, 5 = 58-dim (+ per-zone maze gain), '
                        '6 = 70-dim (+ per-zone Total Army Exposure gain), '
                        '7 = 94-dim (+ per-zone exit proximity & lane traffic), '
                        '8 = 122-dim (+ aura synergy & short-range coverage). '
                        '8-tower factions have one extra base dim (e.g. 95 at v7, 96 at v8).')
    p.add_argument('--workers', type=int, default=None,
                   help='parallel episode-runner processes')
    p.add_argument('--device', default='auto',
                   choices=['auto', 'cpu', 'cuda'])
    args = p.parse_args()

    train_factions = ([x.strip() for x in args.train_factions.split(',') if x.strip()]
                      if args.train_factions else [args.faction])
    train_modes = ([x.strip() for x in args.train_modes.split(',') if x.strip()]
                   if args.train_modes else [args.match_mode])
    for _m in train_modes:
        if _m not in ('standard', 'endless'):
            p.error(f'unknown training match mode {_m!r}')
    if 'standard' in train_modes:
        os.environ['RL_WAVE_COUNT'] = str(args.train_standard_waves)
    for _f in train_factions:
        build_towers(_f)
    if args.policy_out is None:
        args.policy_out = str(Path(__file__).parent
                              / f'policy-{args.faction}.json')
    if args.traj_dir is None:
        args.traj_dir = str(Path(__file__).parent
                            / f'trajectories-{args.faction}')

    if args.entity_pointer and not args.structured:
        p.error('--entity-pointer requires --structured')
    if args.base_kl_coef and not args.structured:
        p.error('--base-kl-coef requires --structured')
    if args.arch == 'entity_set_v2' and not args.structured:
        p.error('--arch entity_set_v2 requires --structured')
    if args.entity_pointer and args.arch == 'entity_set_v2':
        p.error('--entity-pointer and --arch entity_set_v2 are mutually exclusive')

    if args.device == 'auto':
        device = torch.device('cpu')
        logger.info('Device: cpu (auto)')
    else:
        device = torch.device(args.device)
        if device.type == 'cuda' and not torch.cuda.is_available():
            logger.warning('--device cuda requested but CUDA not available — CPU')
            device = torch.device('cpu')
        logger.info('Device: %s', device)
    torch.manual_seed(0)
    random.seed(0)
    np.random.seed(0)

    if args.structured:
        if args.pretrain or args.init_from_scorer:
            p.error('--structured does not support --pretrain/--init-from-scorer yet')
        if args.arch == 'entity_set_v2':
            if args.residual_base or args.placement or args.freeze_base:
                p.error('--residual-base/--placement/--freeze-base are only for '
                        '--entity-pointer')
            if args.structured_state_version not in (1, 9):
                p.error('--arch entity_set_v2 uses structured state v9')
            args.structured_state_version = 9
            args.state_version = 8
            n_actions = STRUCTURED_HEAD_DIM
            if args.init_policy:
                policy = load_any_policy(args.init_policy).to(device)
                if not isinstance(policy, EntitySetActorCritic):
                    p.error('--init-policy must be an entity_set_v2 policy with '
                            '--arch entity_set_v2')
                logger.info('Initialised entity-set policy from %s (hidden=%s)',
                            args.init_policy, policy.hidden)
            else:
                if args.hidden_dim != 128:
                    p.error('--arch entity_set_v2 requires d=128 (--hidden-dim 128)')
                policy = EntitySetActorCritic(
                    state_dim=STRUCTURED_STATE_DIM_V9,
                    hidden=args.hidden_dim).to(device)
                logger.info('Fresh entity-set policy: state_dim=%d hidden=%d',
                            STRUCTURED_STATE_DIM_V9, args.hidden_dim)
        elif args.entity_pointer:
            if args.anchor_data:
                p.error('--anchor-data is not supported with --entity-pointer')
            if args.structured_state_version == 9:
                p.error('state v9 requires --arch entity_set_v2')
            if args.freeze_base and not args.residual_base:
                p.error('--freeze-base requires --residual-base')
            args.state_version = 8
            n_actions = STRUCTURED_HEAD_DIM
            if args.residual_base:
                if args.placement:
                    p.error('--residual-base does not support --placement yet')
                fresh_dim = STRUCTURED_STATE_DIM_V6
                if args.init_policy:
                    policy = load_any_policy(args.init_policy).to(device)
                    if not isinstance(policy, ResidualEntityPointerActorCritic):
                        p.error('--init-policy must be an entity_pointer_residual policy '
                                'with --entity-pointer --residual-base')
                    logger.info('Initialised residual entity/pointer policy from %s (hidden=%s)',
                                args.init_policy, policy.hidden)
                else:
                    policy = ResidualEntityPointerActorCritic(
                        state_dim=fresh_dim, hidden=args.hidden_dim).to(device)
                    logger.info('Fresh residual entity/pointer policy: state_dim=%d hidden=%d',
                                fresh_dim, args.hidden_dim)
                if args.freeze_base:
                    frozen = 0
                    trainable = 0
                    for name, param in policy.named_parameters():
                        if name.startswith(('actor_', 'base_heads.')):
                            param.requires_grad_(False)
                            frozen += 1
                        else:
                            trainable += 1
                    logger.info('Frozen flat actor base: %d param tensors frozen, %d trainable',
                                frozen, trainable)
            elif args.init_policy:
                policy = load_any_policy(args.init_policy).to(device)
                if not isinstance(policy, EntityPointerActorCritic):
                    p.error('--init-policy must be an entity_pointer policy with --entity-pointer')
                logger.info('Initialised entity/pointer policy from %s (hidden=%s)',
                            args.init_policy, policy.hidden)
            else:
                fresh_dim = STRUCTURED_STATE_DIM_V6
                policy = EntityPointerActorCritic(
                    state_dim=fresh_dim,
                    hidden=args.hidden_dim,
                    placement=args.placement).to(device)
                logger.info('Fresh entity/pointer policy: state_dim=%d hidden=%d placement=%s',
                            fresh_dim, args.hidden_dim, args.placement)
        else:
            if args.structured_state_version == 6:
                p.error('state v6 requires --entity-pointer')
            if args.structured_state_version == 9:
                p.error('state v9 requires --arch entity_set_v2')
            args.state_version = 8
            n_actions = STRUCTURED_HEAD_DIM
            if args.init_policy:
                policy = load_any_policy(args.init_policy).to(device)
                if (not isinstance(policy, StructuredActorCritic)
                        or isinstance(policy, (EntityPointerActorCritic,
                                               ResidualEntityPointerActorCritic,
                                               EntitySetActorCritic))):
                    p.error('--init-policy must be a structured (non-entity) policy')
                logger.info('Initialised schema-2 policy from %s (hidden=%s)',
                            args.init_policy, policy.hidden)
            else:
                sdim = {1: STRUCTURED_STATE_DIM, 2: STRUCTURED_STATE_DIM_V2,
                        3: STRUCTURED_STATE_DIM_V3,
                        4: STRUCTURED_STATE_DIM_V4,
                        5: STRUCTURED_STATE_DIM_V5, 6: STRUCTURED_STATE_DIM_V6,
                        7: STRUCTURED_STATE_DIM_V7,
                        8: STRUCTURED_STATE_DIM_V8}[args.structured_state_version]
                policy = StructuredActorCritic(
                    state_dim=sdim, hidden=args.hidden_dim).to(device)
                logger.info('Fresh schema-2 policy: state_dim=%d hidden=%d',
                            sdim, args.hidden_dim)
    else:
        if args.init_policy:
            p.error('--init-policy requires --structured')
        state_dim_value = state_dim(args.faction, args.state_version)
        n_actions = action_dim(args.faction)
        hidden = ([args.hidden_dim, args.hidden_dim]
                  if args.arch == 'decoupled_res' else [128, 64])
        policy = ActorCritic(state_dim=state_dim_value, hidden=hidden,
                             action_dim=n_actions, arch=args.arch).to(device)
    opt = torch.optim.AdamW(policy.parameters(), lr=args.lr, weight_decay=1e-4)
    start_iter = 0
    history = []

    if args.resume:
        ckpt = torch.load(args.resume, map_location=device, weights_only=False)
        policy.load_state_dict(ckpt['policy_state'])
        opt.load_state_dict(ckpt['optimizer_state'])
        start_iter = ckpt['iteration']
        history = ckpt.get('history', [])
        logger.info('Resumed from %s at iteration %d', args.resume, start_iter)

    base_policy = None
    if args.base_kl_coef > 0:
        base_policy = copy.deepcopy(policy).to(device)
        base_policy.eval()
        for prm in base_policy.parameters():
            prm.requires_grad_(False)
        logger.info('Base policy anchor enabled: base_kl_coef=%.4f final=%s',
                    args.base_kl_coef, args.base_kl_final)

    if args.init_from_scorer:
        transferred = policy.init_from_scorer(args.init_from_scorer)
        logger.info('init_from_scorer transferred: %s',
                    transferred or 'none (all skipped)')

    if args.pretrain:
        logger.info('Behavior-cloning warm start (%s)...', args.faction)
        behavior_clone(policy, args.bc_data, device,
                       epochs=args.bc_epochs, lr=args.bc_lr,
                       faction=args.faction,
                       state_version=args.state_version)

    anchor = None
    if args.anchor_data:
        if not args.structured:
            p.error('--anchor-data requires --structured')
        from distill_structured import load_episodes, to_tensors, soft_tensors
        a_eps = load_episodes(args.anchor_data)
        a_s, a_h, a_m, _ = to_tensors(a_eps, args.gamma)
        a_q = ({k: t.to(device) for k, t in soft_tensors(a_eps).items()}
               if args.anchor_soft else None)
        anchor = (a_s.to(device), a_h.to(device), a_m.to(device), a_q)
        logger.info('Teacher anchor: %d steps from %s', len(a_s), args.anchor_data)

    potential_fn = None
    if args.potential_model:
        potential_fn = load_structured_potential(args.potential_model)
        logger.info('Loaded potential model %s', args.potential_model)

    policy_out = Path(args.policy_out)
    best_policy_out = (Path(args.best_policy_out)
                       if args.best_policy_out
                       else policy_out.with_name(policy_out.stem + '-best.json'))
    traj_dir = Path(args.traj_dir)
    traj_dir.mkdir(parents=True, exist_ok=True)

    if args.eval_stochastic and not args.eval_protocol:
        p.error('--eval-stochastic requires --eval-protocol')

    def eval_key(ev):
        if args.match_mode == 'endless':
            return (round(ev.get('avg_wave', 0.0), 2),
                    round(ev.get('median_wave', ev.get('avg_wave', 0.0)), 2),
                    round(ev.get('mean_reward', 0.0), 3))
        return (ev.get('wins', 0), round(ev.get('avg_wave', 0.0), 2),
                round(ev.get('mean_reward', 0.0), 3))

    def eval_meta(full):
        return {k: full[k] for k in (
            'wins', 'episodes', 'win_rate', 'avg_wave', 'median_wave',
            'mean_reward', 'per_map', 'per_map_waves', 'std_wins',
            'guard_wins', 'guard_avg_wave', 'guard_episodes') if k in full}

    eval_seeds = None
    if args.eval_seed_start is not None:
        if args.eval_require_fresh:
            eval_protocol.require_fresh_seed_start(args.eval_seed_start)
        if args.eval_seed_start == 50007 and not args.eval_require_fresh:
            logger.warning('mid-run eval uses retired seed-start 50007; '
                           'pass --eval-require-fresh to reject it')
        eval_seeds = list(range(
            args.eval_seed_start,
            args.eval_seed_start + 100 * args.eval_n_seeds, 100))
        logger.info('mid-run eval seeds: %d..%d (%d seeds)',
                    eval_seeds[0], eval_seeds[-1], len(eval_seeds))
    elif args.eval_require_fresh:
        p.error('--eval-require-fresh requires --eval-seed-start')

    def protocol_eval():
        full = eval_protocol.evaluate(
            policy_out, args.faction, args.eval_episodes, args.difficulty,
            args.workers or 14, seeds=eval_seeds or eval_protocol.EVAL_SEEDS,
            stochastic=args.eval_stochastic,
            temperature=args.eval_temperature,
            repeats=args.eval_repeats if args.eval_stochastic else 1,
            waves=args.eval_waves, match_mode=args.match_mode)
        full['std_wins'] = full['wins']
        # Endless-mode standard guardrail: evaluate the same policy on the
        # standard wave count (default 30) so endless gains cannot silently
        # destroy standard-mode performance.  Stored as guard_* fields.
        if (args.match_mode == 'endless'
                and (args.eval_guard_frac is not None
                     or args.eval_guard_avg_frac is not None)):
            guard = eval_protocol.evaluate(
                policy_out, args.faction, args.eval_episodes, args.difficulty,
                args.workers or 14, stochastic=False,
                seeds=eval_seeds or eval_protocol.EVAL_SEEDS,
                waves=args.eval_guard_waves, match_mode='standard')
            full['guard_wins'] = guard['wins']
            full['guard_avg_wave'] = guard['avg_wave']
            full['guard_episodes'] = guard['episodes']
            full['guard_per_map'] = guard.get('per_map', {})
        if args.eval_random_episodes <= 0:
            return full
        # Procedural-map slice, one map per seed, on a seed set disjoint from
        # training (seeds < 100000) and from the final report set.
        n = args.eval_random_episodes
        rnd = eval_protocol.evaluate(
            policy_out, args.faction, n, args.difficulty, args.workers or 14,
            seeds=list(range(args.eval_random_seed_start,
                             args.eval_random_seed_start + 100 * n, 100)),
            stochastic=args.eval_stochastic, temperature=args.eval_temperature,
            repeats=1, maps=['random'], waves=args.eval_waves,
            match_mode=args.match_mode)
        tot = full['episodes'] + rnd['episodes']
        merged = dict(full)
        merged['wins'] = full['wins'] + rnd['wins']
        merged['episodes'] = tot
        merged['win_rate'] = merged['wins'] / tot
        for k in ('avg_wave', 'mean_reward'):
            merged[k] = (full[k] * full['episodes'] + rnd[k] * rnd['episodes']) / tot
        merged['per_map'] = dict(full['per_map'], **rnd['per_map'])
        merged['per_map_waves'] = dict(full.get('per_map_waves', {}),
                                       **rnd.get('per_map_waves', {}))
        merged['std_wins'] = full['wins']
        return merged

    # --eval-guard-frac: standard-map wins of the start policy, the floor a
    # new best must stay above (Random-map gains can't buy back losses there).
    guard_std = None
    guard_avg0 = None

    best_eval_key = ((-1.0, -1.0, float('-inf')) if args.match_mode == 'endless'
                     else (-1, -1.0, float('-inf')))
    if args.resume and best_policy_out.exists():
        # Continue the original run's best-so-far instead of re-evaluating
        # the start policy and forgetting every eval since. Guard baselines
        # come from the earliest recorded eval (the start policy).
        for h in history:
            ev = h.get('eval')
            if ev:
                # ``std_wins`` in endless evals is the endless cap-hit
                # count, NOT standard-30 performance. Prefer the explicit
                # standard-mode guard fields; only fall back to std_wins
                # when no standard guard exists (e.g. pure standard runs).
                if args.match_mode == 'endless':
                    if guard_std is None and 'guard_wins' in ev:
                        guard_std = ev['guard_wins']
                    if guard_std is None and 'std_wins' in ev:
                        guard_std = ev['std_wins']
                else:
                    if guard_std is None and 'std_wins' in ev:
                        guard_std = ev['std_wins']
                    if guard_std is None and 'guard_wins' in ev:
                        guard_std = ev['guard_wins']
                if guard_avg0 is None and 'guard_avg_wave' in ev:
                    guard_avg0 = ev['guard_avg_wave']
                best_eval_key = max(best_eval_key, eval_key(ev))
        logger.info('Resumed best eval key %s (%s)', best_eval_key, best_policy_out)
    elif (args.init_policy or args.eval_start) and args.eval_protocol and args.eval_every > 0:
        # The starting policy is the bar to beat: evaluate it first so the
        # end-of-run "restore best" can never hand back something worse.
        policy.export_json(policy_out)
        full = protocol_eval()
        best_eval_key = eval_key(full)
        if args.match_mode == 'standard':
            guard_std = full.get('std_wins')
        elif 'guard_wins' in full:
            guard_std = full['guard_wins']
        guard_avg0 = full.get('guard_avg_wave') if args.match_mode == 'endless' else None
        shutil.copyfile(policy_out, best_policy_out)
        history.append({'iteration': start_iter, 'eval': eval_meta(full)})
        logger.info('  [EVAL start] det wins=%d/%d avg_wave=%.2f median=%.1f %s',
                    full['wins'], full['episodes'], full['avg_wave'],
                    full.get('median_wave', full['avg_wave']), full['per_map'])
    target_kl = args.target_kl if (args.target_kl and args.target_kl > 0) else None

    end_iter = args.total_iters if args.total_iters else start_iter + args.iters
    if end_iter <= start_iter:
        p.error(f'--total-iters {end_iter} is not past the resumed iteration {start_iter}')
    # Schedules run over [sched_start, end_iter]: the whole original run with
    # --total-iters, otherwise just this invocation (legacy behaviour).
    sched_start = 0 if args.total_iters else start_iter
    for it in range(start_iter + 1, end_iter + 1):
        logger.info('=== iteration %d/%d ===', it, end_iter)
        policy.export_json(policy_out)

        traj_path = traj_dir / f'iter{it}.jsonl'
        summary_path = traj_dir / f'iter{it}-summary.json'
        try:
            def _collect(faction, n_eps, tpath, spath, mode):
                return collect_trajectories(
                    policy_out, n_eps, args.difficulty, tpath, spath, args.runner,
                    extra_args=['--faction', faction,
                                '--map', args.map,
                                '--state-version', str(args.state_version),
                                '--match-mode', mode]
                    + (['--max-waves', str(args.max_waves)]
                       if mode == 'endless' else [])
                    + (['--map-sample'] if args.map_sample else []),
                    workers=args.workers)
            train_tasks = [(f, m) for f in train_factions for m in train_modes]
            if len(train_tasks) == 1:
                episodes, summary = _collect(train_tasks[0][0], args.episodes_per_iter,
                                             traj_path, summary_path, train_tasks[0][1])
            else:
                episodes = []
                merged_eps = []
                base_n, rem = divmod(args.episodes_per_iter, len(train_tasks))
                for ti, (faction, mode) in enumerate(train_tasks):
                    n_f = base_n + (1 if ti < rem else 0)
                    if n_f <= 0:
                        continue
                    tag = f'{faction}-{mode}-{ti}'
                    sub_traj = traj_path.with_name(
                        f'{traj_path.stem}-{tag}{traj_path.suffix}')
                    sub_sum = summary_path.with_name(
                        f'{summary_path.stem}-{tag}{summary_path.suffix}')
                    eps_f, sum_f = _collect(faction, n_f, sub_traj, sub_sum, mode)
                    episodes.extend(eps_f)
                    if sum_f and isinstance(sum_f.get('episodes'), list):
                        merged_eps.extend(sum_f['episodes'])
                summary = {'episodes': merged_eps} if merged_eps else None
        except (FileNotFoundError, RuntimeError) as e:
            logger.error('iteration %d: runner failed, skipping: %s', it, e)
            continue
        if not episodes:
            logger.error('iteration %d: no trajectories collected, skipping', it)
            continue

        if args.potential_coef:
            add_potential_shaping(episodes, gamma=args.gamma,
                                  coef=args.potential_coef,
                                  potential_fn=potential_fn,
                                  wave_gamma=args.wave_gamma,
                                  wave_lam=args.wave_lambda)
        compute_gae(episodes, gamma=args.gamma, lam=args.gae_lambda,
                    wave_gamma=args.wave_gamma, wave_lam=args.wave_lambda)
        groups = group_key_from_summary(
            episodes, summary, train_factions, train_modes)
        batch = flatten(episodes, n_actions, groups=groups)
        normalize_advantages_by_group(batch)

        total = max(end_iter - sched_start, 1)
        progress = (it - sched_start - 1) / max(total - 1, 1)
        progress = min(1.0, max(0.0, progress))
        ent_coef = args.entropy_coef
        if args.entropy_final is not None:
            ent_coef = (args.entropy_coef
                        + (args.entropy_final - args.entropy_coef) * progress)

        anchor_coef = args.anchor_coef
        if args.anchor_final is not None:
            anchor_coef = args.anchor_coef + (args.anchor_final - args.anchor_coef) * progress
        base_kl_coef = args.base_kl_coef
        if args.base_kl_final is not None:
            base_kl_coef = args.base_kl_coef + (args.base_kl_final - args.base_kl_coef) * progress
        if args.lr_final is not None:
            cur_lr = args.lr + (args.lr_final - args.lr) * progress
            for pg in opt.param_groups:
                pg['lr'] = cur_lr

        upd = ppo_update(policy, opt, batch, device, args.clip,
                         args.ppo_epochs, args.minibatch,
                         ent_coef, args.value_coef,
                         target_kl=target_kl,
                         clip_value=args.clip_value,
                         value_clip=args.value_clip,
                         critic_only=(it - sched_start) <= args.critic_warmup,
                         anchor=anchor, anchor_coef=anchor_coef,
                         base_policy=base_policy, base_kl_coef=base_kl_coef)

        build_tower_counts = None
        build_top_share = None
        build_entropy = None
        if args.structured:
            # Kind mix: build / wait("save") / upgrade, plus the full counts.
            act_counts = np.bincount(batch['heads'][:, 0], minlength=len(ACTION_KINDS))
            n_act = max(int(act_counts.sum()), 1)
            build_frac = float(act_counts[ACTION_KINDS.index('build')]) / n_act
            save_frac = float(act_counts[ACTION_KINDS.index('wait')]) / n_act
            upg_frac = float(act_counts[ACTION_KINDS.index('upgrade')]) / n_act
            # Build-tower-head diagnostics: track collapse to one tower
            # (the failure mode that made weak factions spam their
            # cheapest tower through 60+ iterations).
            bh = batch['heads']
            is_build = bh[:, 0] == ACTION_KINDS.index('build')
            ti = STRUCTURED_HEAD_NAMES.index('buildTower')
            picked = bh[is_build, ti]
            picked = picked[(picked >= 0) & (picked < MAX_BUILD_SLOTS)]
            bcounts = np.bincount(picked, minlength=MAX_BUILD_SLOTS).astype(np.float64)
            build_tower_counts = [int(c) for c in bcounts]
            btot = float(bcounts.sum())
            if btot > 0:
                bp = bcounts / btot
                build_top_share = float(bp.max())
                nz = bp[bp > 0]
                build_entropy = float(-(nz * np.log(nz)).sum())
        else:
            act_counts = np.bincount(batch['actions'], minlength=n_actions)
            n_act = max(int(act_counts.sum()), 1)
            a_save = action_save(args.faction)
            a_upgrade = action_upgrade(args.faction)
            build_frac = float(act_counts[:a_save].sum()) / n_act
            save_frac = float(act_counts[a_save]) / n_act
            upg_frac = float(act_counts[a_upgrade]) / n_act
        top_action = int(act_counts.argmax())

        stats = summary_stats(summary, episode_stats(episodes))
        rec = {'iteration': it, **stats, **upd,
               'entropy_coef': ent_coef,
               'build_frac': build_frac, 'save_frac': save_frac,
               'upgrade_frac': upg_frac, 'top_action': top_action,
               'action_counts': act_counts.tolist(),
               'potential_coef': args.potential_coef}
        if args.structured:
            rec['build_tower_counts'] = build_tower_counts
            rec['build_tower_top_share'] = build_top_share
            rec['build_tower_entropy'] = build_entropy

        policy.export_json(policy_out)

        # Periodic deterministic evaluation & best-checkpoint tracking
        if args.eval_every > 0 and (it % args.eval_every == 0 or it == end_iter):
            try:
                if args.eval_protocol:
                    full = protocol_eval()
                    ev = eval_meta(full)
                else:
                    ev = run_mid_eval(policy_out, args.faction, args.difficulty,
                                      args.eval_episodes, args.runner, traj_dir,
                                      args.workers, map_arg=args.map,
                                      match_mode=args.match_mode,
                                      max_waves=args.max_waves)
                rec['eval'] = ev
                key = eval_key(ev)
                is_best = key > best_eval_key
                if is_best and args.eval_guard_frac is not None and guard_std:
                    gw = (ev.get('guard_wins') if args.match_mode == 'endless'
                          else ev.get('std_wins', 0))
                    if gw is not None and gw < args.eval_guard_frac * guard_std:
                        logger.info(
                            '  [EVAL iter %d] guard: std wins %s < %.2f x %s, not eligible',
                            it, gw, args.eval_guard_frac, guard_std)
                        is_best = False
                if is_best and args.match_mode == 'endless' and args.eval_guard_avg_frac is not None and guard_avg0:
                    ga = ev.get('guard_avg_wave')
                    if ga is not None and ga < args.eval_guard_avg_frac * guard_avg0:
                        logger.info(
                            '  [EVAL iter %d] guard: std avg_wave %s < %.2f x %s, not eligible',
                            it, ga, args.eval_guard_avg_frac, guard_avg0)
                        is_best = False
                if is_best:
                    best_eval_key = key
                    shutil.copyfile(policy_out, best_policy_out)
                logger.info(
                    '  [EVAL iter %d] det wins=%d/%d (%.1f%%) avg_wave=%.1f '
                    'median=%.1f mean_reward=%.3f %s %s',
                    it, ev['wins'], ev['episodes'], 100.0 * ev['win_rate'],
                    ev['avg_wave'], ev.get('median_wave', ev['avg_wave']),
                    ev.get('mean_reward', 0.0), ev.get('per_map', ''),
                    '*** NEW BEST ***' if is_best else '')
            except Exception as e:
                logger.warning('  [EVAL iter %d] failed: %s', it, e)

        if args.checkpoint_evals and 'eval' in rec:
            snap = save_checkpoint(policy, opt, it, history + [rec],
                                   Path(args.ckpt_dir) / 'eval-snapshots',
                                   args.faction)
            logger.info('eval snapshot saved: %s', snap)

        history.append(rec)
        bt = ''
        if args.structured and build_top_share is not None:
            bt = ' btop=%.2f bent=%.2f' % (build_top_share, build_entropy or 0.0)
        logger.info(
            'iter %d: mean_reward=%.3f win_rate=%s avg_wave=%.1f '
            'mean_len=%.1f pol_loss=%.4f val_loss=%.4f entropy=%.4f '
            'approx_kl=%.4f clip_frac=%.3f ent_coef=%.4f '
            'mix(build/save/upg)=%.2f/%.2f/%.2f top=%d%s',
            it, rec['mean_reward'],
            ('%.3f' % rec['win_rate']) if rec['win_rate'] is not None else 'n/a',
            rec['avg_wave'], rec['mean_length'],
            upd['policy_loss'], upd['value_loss'], upd['entropy'],
            upd['approx_kl'], upd['clip_frac'], ent_coef,
            build_frac, save_frac, upg_frac, top_action, bt)

        if it % 5 == 0:
            ckpt_path = save_checkpoint(policy, opt, it, history,
                                        args.ckpt_dir, args.faction)
            logger.info('checkpoint saved: %s', ckpt_path)
        hist_path = Path(args.ckpt_dir) / 'history.json'
        hist_path.parent.mkdir(parents=True, exist_ok=True)
        hist_path.write_text(json.dumps(history, indent=2))

    save_checkpoint(policy, opt, end_iter, history,
                    args.ckpt_dir, args.faction)
    # If we tracked a best deterministic-eval policy during the run, restore it
    # to policy_out at the end so downstream eval_rl.py evaluates the peak model
    # rather than a potentially over-sharpened final iteration.
    if best_policy_out.exists() and best_eval_key[0] >= 0:
        shutil.copyfile(best_policy_out, policy_out)
        logger.info('Restored best eval policy (key=%s) -> %s',
                    best_eval_key, policy_out)
    else:
        policy.export_json(policy_out)
    logger.info('Done. Final policy: %s', policy_out)


if __name__ == '__main__':
    main()
