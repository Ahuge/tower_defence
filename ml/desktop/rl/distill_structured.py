"""Distill a legacy (schema-1) RL policy into a schema-2 structured policy.

Reads the JSONL written by generate_structured_bc.mts (structured state,
per-head masks, the teacher's argmax action as structured head indices,
and the teacher's shaped rewards) and trains a StructuredActorCritic:

  actor  — maximise the joint log-prob of the teacher's action
           (exactly the quantity PPO later optimises, via evaluate())
  critic — regress Monte-Carlo discounted returns of the teacher's
           episodes, so PPO fine-tuning starts with a sensible baseline
           instead of a random critic that would wreck the cloned actor

Reports held-out greedy-decode agreement with the teacher (kind, and the
full action), which is what deterministic evaluation actually plays.

--soft trains on the teacher's full action distribution (the `soft` field)
instead of its argmax: the expected joint NLL under the teacher,
    CE(kind) + q(build) CE(tower) + sum_t q(build,t) CE(zone|t)
    + q(upgrade) NLL(target, branch|target).
Hard labels collapse the student to p(argmax) ~ 0.9999, which throws away
the teacher's sampled-play advantage; soft targets keep it. The best
checkpoint is then chosen by held-out soft loss.

Usage:
    python ml/desktop/rl/distill_structured.py \\
        --data 'ml/desktop/rl/sbc/arcane/*.jsonl' \\
        --out ml/desktop/rl/policy-s2-arcane-distilled.json
"""

import argparse
import glob
import json
import logging
import random

import numpy as np
import torch
import torch.nn as nn

from env import ACTION_KINDS, STRUCTURED_ACTION_HEADS, STRUCTURED_HEAD_NAMES, STRUCTURED_STATE_DIM
from policy import HEAD_OFFSETS, StructuredActorCritic

logging.basicConfig(level=logging.INFO,
                    format='%(asctime)s %(levelname)s %(message)s')
logger = logging.getLogger(__name__)

H = {h: i for i, h in enumerate(STRUCTURED_HEAD_NAMES)}


def load_episodes(pattern):
    files = sorted(glob.glob(pattern))
    if not files:
        raise FileNotFoundError(f'no files match {pattern}')
    episodes = []
    for f in files:
        cur, key = [], None
        with open(f) as fh:
            for line in fh:
                line = line.strip()
                if not line:
                    continue
                r = json.loads(line)
                k = (r['episode'], r['seed'])
                if key is not None and k != key:
                    episodes.append(cur)
                    cur = []
                key = k
                cur.append(r)
        if cur:
            episodes.append(cur)
    for ep in episodes:
        if not ep[-1]['done']:
            raise ValueError(f'episode seed={ep[-1]["seed"]} has no terminal step')
        if len(ep[0]['state']) != STRUCTURED_STATE_DIM:
            raise ValueError(f'state dim {len(ep[0]["state"])} != {STRUCTURED_STATE_DIM}')
    return episodes



def _pad_nested(values):
    """Recursively right-pad nested lists with zeros to a rectangular shape.

    Soft heads can be empty when no legal action exists for a row (e.g.
    no build towers). Padding keeps the tensors rectangular while the
    corresponding mask stays all-zero, so those rows contribute no loss.
    Nested rows use the global max width per depth so that e.g. 8x12
    zone distributions stay rectangular even when some tower rows are
    empty or all their zone lists are empty.
    """
    if not isinstance(values[0], (list, tuple)):
        return [float(v) for v in values]
    width = max((len(v) for v in values), default=0)
    padded = [list(v) + [0] * (width - len(v)) for v in values]
    if width == 0:
        return padded
    if not isinstance(padded[0][0], (list, tuple)):
        return padded
    # Determine the child width globally, not per parent row.
    child_width = max(
        (len(cell) for row in padded for cell in row
         if isinstance(cell, (list, tuple))),
        default=0,
    )
    out = []
    for row in padded:
        out_row = []
        for cell in row:
            vals = list(cell) if isinstance(cell, (list, tuple)) else [cell]
            vals = vals + [0] * (child_width - len(vals))
            if child_width and isinstance(vals[0], (list, tuple)):
                raise ValueError('soft target nesting deeper than 2 is unsupported')
            out_row.append(vals)
        out.append(out_row)
    return out

def soft_tensors(episodes):
    """Convert recorded soft targets to tensors.

    Accepts both the legacy generator schema (`tower`/`zone`/`up`/
    `branch`) and the full run_episode schema (`buildTower`/
    `buildZone`/`upgradeTarget`/`branch` matrices plus the remaining
    argument heads). Upgrade target/branch slots are derived from the
    recorded hard `heads` when no explicit slot field exists.
    """
    rows = [r['soft'] for ep in episodes for r in ep]
    head_rows = [r.get('heads', [-1] * len(STRUCTURED_HEAD_NAMES))
                 for ep in episodes for r in ep]
    if any(s is None for s in rows):
        raise ValueError('--soft needs data generated with soft targets')

    def col(name, alt, dtype):
        vals = [s.get(name, s.get(alt)) for s in rows]
        if any(v is None for v in vals):
            raise ValueError(f'soft targets missing `{name}`/`{alt}`')
        if dtype == torch.float32:
            vals = _pad_nested(vals)
        return torch.tensor(vals, dtype=dtype)

    up, branch = [], []
    for s, h in zip(rows, head_rows):
        up.append(s['upgradeSlot'] if 'upgradeSlot' in s
                  else h[STRUCTURED_HEAD_NAMES.index('upgradeTarget')])
        branch.append(s['branchSlot'] if 'branchSlot' in s
                      else h[STRUCTURED_HEAD_NAMES.index('branch')])
    out = {
        'kind': col('kind', 'kind', torch.float32),
        'tower': col('buildTower', 'tower', torch.float32),
        'zone': col('buildZone', 'zone', torch.float32),
        'up': torch.tensor(up, dtype=torch.long),
        'branch': torch.tensor(branch, dtype=torch.long),
    }
    # Marginal masks for unconditioned heads come from the flat mask
    # recorded with each step. They are concatenated in canonical head
    # order, so slice them out here.
    step_rows = [r for ep in episodes for r in ep]
    if all('mask' in r for r in step_rows):
        flat = torch.tensor([r['mask'] for r in step_rows], dtype=torch.float32)
        for key, head in [('kind', 'kind'), ('tower', 'buildTower'),
                          ('up', 'upgradeTarget'), ('sell', 'sellTarget'),
                          ('send', 'send'),
                          ('frontier_buy', 'frontierBuy'),
                          ('manage_target', 'manageTarget')]:
            lo, hi = HEAD_OFFSETS[head]
            out[key + '_mask'] = flat[:, lo:hi]
    # Full alternative-parent masks, recorded by sampleStructuredPolicy
    # when --soft-targets is enabled.
    for key, name in [('zone_masks', 'buildZoneMasks'),
                      ('branch_masks', 'branchMasks'),
                      ('manage_action_masks', 'manageActionMasks')]:
        if name in rows[0]:
            width = max((len(r) for s in rows for r in s[name]), default=0)
            out[key] = torch.tensor([
                [(list(r) + [0] * width)[:width] for r in s[name]]
                for s in rows
            ], dtype=torch.float32)
    for key, name in [('upgrade_target', 'upgradeTarget'),
                      ('upgrade_branch', 'branch'),
                      ('sell', 'sellTarget'), ('send', 'send'),
                      ('frontier_buy', 'frontierBuy'),
                      ('manage_target', 'manageTarget'),
                      ('manage_action', 'manageAction')]:
        if name in rows[0]:
            out[key] = torch.tensor(_pad_nested([s[name] for s in rows]),
                                    dtype=torch.float32)
    if 'cell' in rows[0] or any('cell' in s for s in rows):
        width = max(len(s.get('cell', [])) for s in rows)
        out['cell'] = torch.tensor(
            [(s.get('cell') or [0.0] * width) for s in rows],
            dtype=torch.float32)
    return out


def masked_lsm(logits, mask):
    return torch.log_softmax(logits.masked_fill(mask == 0, -1e9), dim=-1)


def _needs_tokens(policy):
    return getattr(policy, 'arch', '') == 'entity_set_v2'


def _head_logits(policy, head, features, parent_idx=None, tokens=None):
    """Shared head-logit dispatch for flat and entity-set policies."""
    if _needs_tokens(policy):
        if tokens is None:
            raise ValueError(
                f'{type(policy).__name__}.head_logits({head!r}) needs state-v9 tokens')
        return policy.head_logits(head, features, parent_idx, tokens)
    return policy.head_logits(head, features, parent_idx)


def soft_loss(policy, features, masks, q, tokens=None):
    """Per-row expected joint NLL of the student under the teacher distribution."""
    seg = lambda h: masks[:, HEAD_OFFSETS[h][0]:HEAD_OFFSETS[h][1]]
    b, u = ACTION_KINDS.index('build'), ACTION_KINDS.index('upgrade')
    loss = -(q['kind'] * masked_lsm(
        _head_logits(policy, 'kind', features, tokens=tokens),
        seg('kind'))).sum(-1)
    q_build = q['kind'][:, b]
    zmask = seg('buildZone')
    if bool((q_build > 0).any()):
        lsm_t = masked_lsm(
            _head_logits(policy, 'buildTower', features, tokens=tokens),
            seg('buildTower'))
        loss = loss - q_build * (q['tower'] * lsm_t).sum(-1)
        for t in range(q['tower'].shape[1]):
            w = q_build * q['tower'][:, t]
            if not bool((w > 0).any()):
                continue
            tidx = torch.full((features.shape[0],), t, dtype=torch.long,
                              device=features.device)
            lsm_z = masked_lsm(
                _head_logits(policy, 'buildZone', features, tidx, tokens=tokens),
                zmask)
            loss = loss - w * (q['zone'][:, t] * lsm_z).sum(-1)
    has_up = q['up'] >= 0
    if bool(has_up.any()):
        w = q['kind'][:, u] * has_up.float()
        up = q['up'].clamp(min=0)
        tmask = torch.where(has_up.unsqueeze(-1), seg('upgradeTarget'),
                            torch.ones_like(seg('upgradeTarget')))
        lp_t = masked_lsm(
            _head_logits(policy, 'upgradeTarget', features, tokens=tokens),
            tmask).gather(1, up.unsqueeze(1)).squeeze(1)
        bmask = torch.where(has_up.unsqueeze(-1), seg('branch'), torch.ones_like(seg('branch')))
        lp_b = masked_lsm(
            _head_logits(policy, 'branch', features, q['up'], tokens=tokens),
            bmask).gather(1, q['branch'].clamp(min=0).unsqueeze(1)).squeeze(1)
        loss = loss - w * (lp_t + lp_b)
    return loss

def soft_loss_full(policy, features, q, tokens=None):
    """Expected joint NLL under a full 10-head teacher distribution.

    `q` comes from soft_tensors() for run_episode soft targets. It
    includes the teacher's masked distributions for every argument head
    plus the conditional masks for alternative parents. This avoids the
    old build/upgrade/wait-only approximation and is exact for
    sell/send/frontier/cell-placement teachers too.
    """
    b = ACTION_KINDS.index('build')
    u = ACTION_KINDS.index('upgrade')
    s = ACTION_KINDS.index('sell')
    send_i = ACTION_KINDS.index('send')
    fb = ACTION_KINDS.index('frontierBuy')
    fm = ACTION_KINDS.index('frontierManage')
    batch = features.shape[0]
    device = features.device

    def dist(name, head, parent_idx=None, mask=None):
        logits = _head_logits(policy, head, features, parent_idx, tokens)
        if mask is None:
            mask = torch.ones_like(logits)
        return masked_lsm(logits, mask)

    loss = -(q['kind'] * dist('kind', 'kind', mask=q['kind_mask'])).sum(-1)
    q_kind = q['kind']

    # build: kind * tower * zone (conditional on each legal tower)
    qb = q_kind[:, b]
    if bool((qb > 0).any()) and 'tower' in q:
        lsm_t = dist('buildTower', 'buildTower', mask=q.get('tower_mask'))
        loss = loss - qb * (q['tower'] * lsm_t).sum(-1)
        zone_masks = q.get('zone_masks')
        for t in range(q['tower'].shape[1]):
            w = qb * q['tower'][:, t]
            if not bool((w > 0).any()):
                continue
            zm = (zone_masks[:, t] if zone_masks is not None
                  else q.get('zone_mask'))
            lsm_z = dist('buildZone', 'buildZone',
                         torch.full((batch,), t, dtype=torch.long, device=device),
                         zm)
            loss = loss - w * (q['zone'][:, t] * lsm_z).sum(-1)

    # upgrade: target + branch, target-conditioned branch masks
    qu = q_kind[:, u]
    up_q = q.get('upgrade_target')
    up_mask = q.get('up_mask')
    if up_q is None and 'up' in q:
        up_q = torch.zeros(batch, STRUCTURED_ACTION_HEADS['upgradeTarget'],
                           device=device)
        valid = q['up'] >= 0
        up_q[torch.arange(batch, device=device)[valid],
             q['up'][valid].clamp(min=0)] = 1.0
        up_mask = q.get('up_mask')
    if up_q is not None and bool((qu > 0).any()):
        lsm_t = dist('upgradeTarget', 'upgradeTarget', mask=up_mask)
        loss = loss - qu * (up_q * lsm_t).sum(-1)
        branch_masks = q.get('branch_masks')
        branch_mask = q.get('branch_mask')
        for t in range(up_q.shape[1]):
            w = qu * up_q[:, t]
            if not bool((w > 0).any()):
                continue
            bm = (branch_masks[:, t] if branch_masks is not None
                  else q.get('branch_mask'))
            lsm_b = dist('branch', 'branch',
                         torch.full((batch,), t, dtype=torch.long, device=device),
                         bm)
            loss = loss - w * (q['upgrade_branch'][:, t] * lsm_b).sum(-1)

    # Flat argument heads for the remaining kinds.
    for kind_idx, key, head in [
        (s, 'sell', 'sellTarget'),
        (send_i, 'send', 'send'),
        (fb, 'frontier_buy', 'frontierBuy'),
        (fm, 'manage_target', 'manageTarget'),
    ]:
        qk = q_kind[:, kind_idx]
        if key in q and bool((qk > 0).any()):
            lsm = dist(key, head, mask=q.get(key + '_mask'))
            loss = loss - qk * (q[key] * lsm).sum(-1)

    # Manage action conditioned on each legal building.
    qk = q_kind[:, fm]
    if 'manage_target' in q and 'manage_action' in q and bool((qk > 0).any()):
        action_masks = q.get('manage_action_masks')
        for t in range(q['manage_target'].shape[1]):
            w = qk * q['manage_target'][:, t]
            if not bool((w > 0).any()):
                continue
            am = (action_masks[:, t] if action_masks is not None
                  else q['manage_action_mask'])
            lsm_a = dist('manageAction', 'manageAction',
                         torch.full((batch,), t, dtype=torch.long, device=device),
                         am)
            loss = loss - w * (q['manage_action'][:, t] * lsm_a).sum(-1)

    # grid4/topk4 build cell shortlist, conditioned on chosen tower+zone.
    if 'cell' in q and bool((qb > 0).any()):
        cell_mask = q.get('cell_mask')
        lsm_c = dist('cell', 'branch', mask=cell_mask)
        loss = loss - qb * (q['cell'] * lsm_c).sum(-1)
    return loss


def to_tensors(episodes, gamma):
    states, heads, masks, rets = [], [], [], []
    for ep in episodes:
        g = 0.0
        ep_rets = []
        for r in reversed(ep):
            g = r['reward'] + gamma * g * (0.0 if r['done'] else 1.0)
            ep_rets.append(g)
        ep_rets.reverse()
        for r, ret in zip(ep, ep_rets):
            states.append(r['state'])
            heads.append(r['heads'])
            masks.append(r['mask'])
            rets.append(ret)
    return (torch.tensor(states, dtype=torch.float32),
            torch.tensor(heads, dtype=torch.long),
            torch.tensor(masks, dtype=torch.float32),
            torch.tensor(rets, dtype=torch.float32))


def masked_argmax(logits, mask):
    return logits.masked_fill(mask == 0, -1e9).argmax(-1)


@torch.no_grad()
def greedy_agreement(policy, states, heads, masks):
    """Greedy (deterministic) decode vs teacher labels.

    Mirrors sampleStructuredPolicy(deterministic=true): argmax kind, then
    argmax of each argument head conditioned on the predicted parent.
    The recorded branch mask is conditioned on the teacher's target, so
    for upgrades only the target is compared.
    """
    features, _ = policy.trunk(states)
    seg = lambda h: masks[:, HEAD_OFFSETS[h][0]:HEAD_OFFSETS[h][1]]
    kind = masked_argmax(policy.head_logits('kind', features), seg('kind'))
    tower = masked_argmax(policy.head_logits('buildTower', features), seg('buildTower'))
    zone = masked_argmax(policy.head_logits('buildZone', features, tower), seg('buildZone'))
    target = masked_argmax(policy.head_logits('upgradeTarget', features), seg('upgradeTarget'))
    t_kind = heads[:, H['kind']]
    kind_ok = kind == t_kind
    b = ACTION_KINDS.index('build')
    u = ACTION_KINDS.index('upgrade')
    full = kind_ok.clone()
    is_b = t_kind == b
    full[is_b] &= (tower[is_b] == heads[is_b, H['buildTower']]) & \
                  (zone[is_b] == heads[is_b, H['buildZone']])
    is_u = t_kind == u
    full[is_u] &= target[is_u] == heads[is_u, H['upgradeTarget']]
    per_kind = {}
    for k, name in enumerate(ACTION_KINDS):
        sel = t_kind == k
        if sel.any():
            per_kind[name] = (int(sel.sum()), float(full[sel].float().mean()))
    pred_counts = np.bincount(kind.numpy(), minlength=len(ACTION_KINDS)).tolist()
    return float(kind_ok.float().mean()), float(full.float().mean()), per_kind, pred_counts


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--data', required=True, help='glob of generate_structured_bc JSONL files')
    p.add_argument('--out', required=True, help='schema-2 policy JSON to write')
    p.add_argument('--hidden-dim', type=int, default=256)
    p.add_argument('--epochs', type=int, default=60)
    p.add_argument('--batch', type=int, default=256)
    p.add_argument('--lr', type=float, default=1e-3)
    p.add_argument('--gamma', type=float, default=0.99)
    p.add_argument('--value-coef', type=float, default=0.5)
    p.add_argument('--holdout', type=float, default=0.1)
    p.add_argument('--seed', type=int, default=0)
    p.add_argument('--soft', action='store_true',
                   help='distil the teacher distribution (soft field) instead of its argmax')
    args = p.parse_args()

    torch.manual_seed(args.seed)
    random.seed(args.seed)
    episodes = load_episodes(args.data)
    random.shuffle(episodes)
    n_val = max(1, int(len(episodes) * args.holdout))
    val_eps, train_eps = episodes[:n_val], episodes[n_val:]
    S, Hd, M, R = to_tensors(train_eps, args.gamma)
    vS, vH, vM, vR = to_tensors(val_eps, args.gamma)
    if args.soft:
        Q, vQ = soft_tensors(train_eps), soft_tensors(val_eps)
    kinds = np.bincount(Hd[:, 0].numpy(), minlength=len(ACTION_KINDS))
    logger.info('train %d steps / %d episodes, val %d steps / %d episodes; '
                'teacher kind mix %s', len(S), len(train_eps), len(vS), len(val_eps),
                dict(zip(ACTION_KINDS, kinds.tolist())))

    policy = StructuredActorCritic(hidden=args.hidden_dim)
    opt = torch.optim.AdamW(policy.parameters(), lr=args.lr, weight_decay=1e-4)
    sched = torch.optim.lr_scheduler.CosineAnnealingLR(opt, T_max=args.epochs)
    n = len(S)
    best = (float('inf'), None)  # minimise: -agreement (hard) or val soft loss
    for epoch in range(1, args.epochs + 1):
        policy.train()
        perm = torch.randperm(n)
        tot_nll = tot_v = 0.0
        for i in range(0, n, args.batch):
            idx = perm[i:i + args.batch]
            if args.soft:
                feats, v = policy.trunk(S[idx])
                nll = soft_loss(policy, feats, M[idx], {k: t[idx] for k, t in Q.items()}).mean()
            else:
                logp, _, v = policy.evaluate(S[idx], Hd[idx], M[idx])
                nll = -logp.mean()
            v_loss = nn.functional.mse_loss(v, R[idx])
            loss = nll + args.value_coef * v_loss
            opt.zero_grad()
            loss.backward()
            torch.nn.utils.clip_grad_norm_(policy.parameters(), 1.0)
            opt.step()
            tot_nll += nll.item() * len(idx)
            tot_v += v_loss.item() * len(idx)
        sched.step()
        policy.eval()
        with torch.no_grad():
            if args.soft:
                vf, vv = policy.trunk(vS)
                v_nll = soft_loss(policy, vf, vM, vQ).mean().item()
            else:
                vlogp, _, vv = policy.evaluate(vS, vH, vM)
                v_nll = -vlogp.mean().item()
            v_vl = nn.functional.mse_loss(vv, vR).item()
        k_acc, f_acc, per_kind, pred = greedy_agreement(policy, vS, vH, vM)
        score = v_nll if args.soft else -f_acc
        if score < best[0]:
            best = (score, {k: t.clone() for k, t in policy.state_dict().items()})
        if epoch == 1 or epoch % 5 == 0 or epoch == args.epochs:
            logger.info('epoch %d: train nll=%.4f v=%.4f | val nll=%.4f v=%.4f '
                        'greedy kind-acc=%.4f full-acc=%.4f per-kind=%s pred-kinds=%s',
                        epoch, tot_nll / n, tot_v / n, v_nll, v_vl, k_acc, f_acc,
                        {k: f'{c}:{a:.3f}' for k, (c, a) in per_kind.items()}, pred)

    policy.load_state_dict(best[1])
    policy.export_json(args.out)
    logger.info('best held-out %s %.4f -> %s',
                'soft loss' if args.soft else 'greedy full-action agreement',
                best[0] if args.soft else -best[0], args.out)


if __name__ == '__main__':
    main()
