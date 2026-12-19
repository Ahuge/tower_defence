"""PPO policy for the tower_defence RL prototype.

Supports two architectures (selected via `arch`):
  1. 'shared' (legacy):
     Shared trunk state_dim -> 128 -> 64 (ReLU), policy head 64 -> 86 (logits),
     value head 64 -> 1.
  2. 'decoupled_res' (v4):
     Separate Actor and Critic trunks with residual Tanh blocks and
     orthogonal initialization (gain sqrt(2) on trunk layers, 0.01 on
     policy head for uniform initial entropy, 1.0 on value head).
     Decoupling prevents high-variance value loss gradients from corrupting
     the policy representation over long training runs.

Weights are exchanged with the TypeScript brain (RLBrain) as JSON in the
shared contract format.
"""

import json
import logging
import math
from pathlib import Path

import torch
import torch.nn as nn

logger = logging.getLogger(__name__)

STATE_DIM = 17
HIDDEN = [128, 64]
ACTION_DIM = 86


def _ortho_linear(in_dim, out_dim, gain=math.sqrt(2.0)):
    layer = nn.Linear(in_dim, out_dim)
    nn.init.orthogonal_(layer.weight, gain=gain)
    nn.init.constant_(layer.bias, 0.0)
    return layer


class ActorCritic(nn.Module):
    def __init__(self, state_dim=STATE_DIM, hidden=HIDDEN,
                 action_dim=ACTION_DIM, arch='shared'):
        super().__init__()
        if arch not in ('shared', 'decoupled_res'):
            raise ValueError(f'unknown arch {arch!r}')
        self.arch = arch
        self.state_dim = state_dim
        self.hidden = list(hidden)
        self.action_dim = action_dim

        if arch == 'decoupled_res':
            d = hidden[0] if hidden else 128
            self.hidden = [d, d]
            self.actor_in = _ortho_linear(state_dim, d)
            self.actor_res1 = _ortho_linear(d, d)
            self.actor_res2 = _ortho_linear(d, d)
            self.policy_head = _ortho_linear(d, action_dim, gain=0.01)

            self.critic_in = _ortho_linear(state_dim, d)
            self.critic_res1 = _ortho_linear(d, d)
            self.critic_res2 = _ortho_linear(d, d)
            self.value_head = _ortho_linear(d, 1, gain=1.0)
        else:
            self.trunk1 = nn.Linear(state_dim, hidden[0])
            self.trunk2 = nn.Linear(hidden[0], hidden[1])
            self.policy_head = nn.Linear(hidden[1], action_dim)
            self.value_head = nn.Linear(hidden[1], 1)

    def forward(self, state, mask=None):
        """Return (logits, value).

        state: [B, state_dim] float tensor. mask: optional [B, action_dim]
        float tensor (1 = valid, 0 = invalid). The mask is applied to the
        logits (invalid -> -1e9) BEFORE any softmax.
        value: [B, 1].
        """
        if self.arch == 'decoupled_res':
            a0 = torch.tanh(self.actor_in(state))
            a1 = a0 + torch.tanh(self.actor_res1(a0))
            a2 = a1 + torch.tanh(self.actor_res2(a1))
            logits = self.policy_head(a2)

            c0 = torch.tanh(self.critic_in(state))
            c1 = c0 + torch.tanh(self.critic_res1(c0))
            c2 = c1 + torch.tanh(self.critic_res2(c1))
            value = self.value_head(c2)
        else:
            h1 = torch.relu(self.trunk1(state))
            h2 = torch.relu(self.trunk2(h1))
            logits = self.policy_head(h2)
            value = self.value_head(h2)

        if mask is not None:
            logits = logits.masked_fill(mask == 0, -1e9)
        return logits, value

    @torch.no_grad()
    def act(self, state, mask=None):
        """Sample one action. Returns (action:int, logprob:float, value:float)."""
        if not isinstance(state, torch.Tensor):
            state = torch.tensor(state, dtype=torch.float32)
        if state.dim() == 1:
            state = state.unsqueeze(0)
        if mask is not None and not isinstance(mask, torch.Tensor):
            mask = torch.tensor(mask, dtype=torch.float32)
        if mask is not None and mask.dim() == 1:
            mask = mask.unsqueeze(0)
        logits, value = self.forward(state, mask)
        dist = torch.distributions.Categorical(logits=logits)
        action = dist.sample()
        return (int(action.item()), float(dist.log_prob(action).item()),
                float(value.item()))

    def export_json(self, path):
        """Write weights in the shared contract format (nested lists)."""
        sd = self.state_dict()
        if self.arch == 'decoupled_res':
            layers = {
                'actor_in_w': sd['actor_in.weight'].tolist(),
                'actor_in_b': sd['actor_in.bias'].tolist(),
                'actor_res1_w': sd['actor_res1.weight'].tolist(),
                'actor_res1_b': sd['actor_res1.bias'].tolist(),
                'actor_res2_w': sd['actor_res2.weight'].tolist(),
                'actor_res2_b': sd['actor_res2.bias'].tolist(),
                'critic_in_w': sd['critic_in.weight'].tolist(),
                'critic_in_b': sd['critic_in.bias'].tolist(),
                'critic_res1_w': sd['critic_res1.weight'].tolist(),
                'critic_res1_b': sd['critic_res1.bias'].tolist(),
                'critic_res2_w': sd['critic_res2.weight'].tolist(),
                'critic_res2_b': sd['critic_res2.bias'].tolist(),
                'policy_w': sd['policy_head.weight'].tolist(),
                'policy_b': sd['policy_head.bias'].tolist(),
                'value_w': sd['value_head.weight'].tolist(),
                'value_b': sd['value_head.bias'].tolist(),
            }
        else:
            layers = {
                'trunk1_w': sd['trunk1.weight'].tolist(),
                'trunk1_b': sd['trunk1.bias'].tolist(),
                'trunk2_w': sd['trunk2.weight'].tolist(),
                'trunk2_b': sd['trunk2.bias'].tolist(),
                'policy_w': sd['policy_head.weight'].tolist(),
                'policy_b': sd['policy_head.bias'].tolist(),
                'value_w': sd['value_head.weight'].tolist(),
                'value_b': sd['value_head.bias'].tolist(),
            }
        out = {
            'policySchema': 1,
            'actionContract': 'legacy-zone',
            'arch': self.arch,
            'state_dim': self.state_dim,
            'hidden': self.hidden,
            'action_dim': self.action_dim,
            'layers': layers,
        }
        path = Path(path)
        path.parent.mkdir(parents=True, exist_ok=True)
        with open(path, 'w') as f:
            json.dump(out, f)
        return path

    @classmethod
    def load_json(cls, path):
        """Load weights from the shared contract format."""
        with open(path) as f:
            data = json.load(f)
        arch = data.get('arch', 'shared')
        model = cls(state_dim=data['state_dim'], hidden=data['hidden'],
                    action_dim=data['action_dim'], arch=arch)
        layers = data['layers']
        if arch == 'decoupled_res':
            sd = {
                'actor_in.weight': torch.tensor(layers['actor_in_w']),
                'actor_in.bias': torch.tensor(layers['actor_in_b']),
                'actor_res1.weight': torch.tensor(layers['actor_res1_w']),
                'actor_res1.bias': torch.tensor(layers['actor_res1_b']),
                'actor_res2.weight': torch.tensor(layers['actor_res2_w']),
                'actor_res2.bias': torch.tensor(layers['actor_res2_b']),
                'critic_in.weight': torch.tensor(layers['critic_in_w']),
                'critic_in.bias': torch.tensor(layers['critic_in_b']),
                'critic_res1.weight': torch.tensor(layers['critic_res1_w']),
                'critic_res1.bias': torch.tensor(layers['critic_res1_b']),
                'critic_res2.weight': torch.tensor(layers['critic_res2_w']),
                'critic_res2.bias': torch.tensor(layers['critic_res2_b']),
                'policy_head.weight': torch.tensor(layers['policy_w']),
                'policy_head.bias': torch.tensor(layers['policy_b']),
                'value_head.weight': torch.tensor(layers['value_w']),
                'value_head.bias': torch.tensor(layers['value_b']),
            }
        else:
            sd = {
                'trunk1.weight': torch.tensor(layers['trunk1_w']),
                'trunk1.bias': torch.tensor(layers['trunk1_b']),
                'trunk2.weight': torch.tensor(layers['trunk2_w']),
                'trunk2.bias': torch.tensor(layers['trunk2_b']),
                'policy_head.weight': torch.tensor(layers['policy_w']),
                'policy_head.bias': torch.tensor(layers['policy_b']),
                'value_head.weight': torch.tensor(layers['value_w']),
                'value_head.bias': torch.tensor(layers['value_b']),
            }
        model.load_state_dict(sd)
        return model

    def init_from_scorer(self, scorer_pt_path):
        """Initialize matching layers from an imitation scorer checkpoint."""
        path = Path(scorer_pt_path)
        if not path.exists():
            raise FileNotFoundError(f'scorer checkpoint not found: {path}')
        if self.arch != 'shared':
            logger.info('init_from_scorer: skipped for arch=%s (uses orthogonal init)',
                        self.arch)
            return []
        state = torch.load(path, map_location='cpu', weights_only=True)
        mapping = [
            ('net.0.weight', 'trunk1.weight', 'trunk1 (17->128)'),
            ('net.3.weight', 'trunk2.weight', 'trunk2 (128->64)'),
            ('net.6.weight', 'value_head.weight', 'value head (64->1)'),
        ]
        transferred = []
        own = self.state_dict()
        for src_w, dst_w, label in mapping:
            src_b = src_w.replace('weight', 'bias')
            dst_b = dst_w.replace('weight', 'bias')
            if src_w not in state or src_b not in state:
                logger.info('init_from_scorer: %s — keys missing, skipped', label)
                continue
            if state[src_w].shape != own[dst_w].shape:
                logger.info(
                    'init_from_scorer: %s — shape mismatch scorer %s vs '
                    'policy %s, skipped (random init kept)',
                    label, tuple(state[src_w].shape), tuple(own[dst_w].shape))
                continue
            own[dst_w] = state[src_w]
            own[dst_b] = state[src_b]
            transferred.append(dst_w)
            logger.info('init_from_scorer: transferred %s', label)
        self.load_state_dict(own)
        logger.info('init_from_scorer: policy head (64->86) has no scorer '
                    'counterpart — randomly initialized')
        return transferred


# ---------------------------------------------------------------------------
# Schema-2: factorized structured policy
# ---------------------------------------------------------------------------

from env import (  # noqa: E402
    ACTION_KINDS, MAX_BUILD_ACTIONS, MAX_BUILD_SLOTS, MAX_TOWER_TARGETS,
    MAX_OWNED_FRONTIER, STRUCTURED_ACTION_HEADS, STRUCTURED_BUILD_SLOT_DIM,
    STRUCTURED_BUILD_SLOTS, STRUCTURED_FRONTIER_SLOT_DIM,
    STRUCTURED_HEAD_DIM, STRUCTURED_HEAD_NAMES, STRUCTURED_HEAD_PARENTS,
    STRUCTURED_KIND_HEADS, STRUCTURED_STATE_DIM, STRUCTURED_STATE_DIM_V2,
    STRUCTURED_STATE_DIM_V3, STRUCTURED_STATE_DIM_V4,
    STRUCTURED_STATE_DIM_V5, STRUCTURED_STATE_DIM_V6, STRUCTURED_STATE_DIM_V7, STRUCTURED_STATE_DIM_V8,
    STRUCTURED_PLACEMENT_CELL_FEATURES, STRUCTURED_PLACEMENT_CELL_SLOTS,
    STRUCTURED_TOWER_DEF_DIM, STRUCTURED_TOWER_POS_DIM,
    STRUCTURED_TOWER_SLOT_DIM, STRUCTURED_VERSUS_DIM, STATE_DIM_V8,
)


def head_layer_name(head):
    """'buildZone' -> 'head_build_zone' (matches structuredHeadLayer in TS)."""
    return 'head_' + ''.join('_' + c.lower() if c.isupper() else c for c in head)


def _head_offsets():
    offs, o = {}, 0
    for h in STRUCTURED_HEAD_NAMES:
        offs[h] = (o, o + STRUCTURED_ACTION_HEADS[h])
        o += STRUCTURED_ACTION_HEADS[h]
    return offs


HEAD_OFFSETS = _head_offsets()

# Initial kind-head bias. In the headless runner "wait" ends the build
# phase and starts the next wave, so a uniform kind head waits ~1/6 of
# the time, builds almost nothing and loses by wave 3 — no learning signal.
# The legacy flat head started with ~84/86 of its mass on builds; this
# prior gives the factorized head a similar start (~80% build when every
# kind is legal) while leaving every kind reachable.
KIND_PRIOR_LOGITS = {
    'build': 2.5, 'upgrade': 0.0, 'sell': -3.0, 'send': -3.0,
    'frontierBuy': -1.0, 'frontierManage': -1.0, 'wait': 0.0,
}
# kind index -> boolean usage per head, [n_kinds, n_heads]
_KIND_USES = torch.tensor([
    [h == 'kind' or h in STRUCTURED_KIND_HEADS[k] for h in STRUCTURED_HEAD_NAMES]
    for k in ACTION_KINDS
], dtype=torch.bool)
# Cell-placement variant: for kind=build, the branch head (4-wide) is
# reused as a shortlist cell choice after buildZone.
_KIND_USES_TOPK = torch.tensor([
    [h == 'kind' or h in STRUCTURED_KIND_HEADS[k] or (k == 'build' and h == 'branch')
     for h in STRUCTURED_HEAD_NAMES]
    for k in ACTION_KINDS
], dtype=torch.bool)


class StructuredActorCritic(nn.Module):
    """Decoupled residual actor/critic with factorized action heads.

    The actor trunk feeds one linear head per action argument. Child heads
    (zone | tower, branch | upgrade target, manage action | building) also
    see a one-hot of the parent's chosen index, so the joint distribution is
    autoregressive: log p(a) = log p(kind) + sum over the kind's argument
    heads of the masked log-prob. Mirrors sampleStructuredPolicy in
    RLBrain.ts exactly (validated by the parity fixture test).
    """

    arch = 'decoupled_res_factorized'

    def __init__(self, state_dim=STRUCTURED_STATE_DIM, hidden=128):
        super().__init__()
        if isinstance(hidden, (list, tuple)):
            hidden = hidden[0]
        self.state_dim = state_dim
        self.hidden = [hidden, hidden]
        self.action_dim = STRUCTURED_HEAD_DIM
        d = hidden
        self.actor_in = _ortho_linear(state_dim, d)
        self.actor_res1 = _ortho_linear(d, d)
        self.actor_res2 = _ortho_linear(d, d)
        self.critic_in = _ortho_linear(state_dim, d)
        self.critic_res1 = _ortho_linear(d, d)
        self.critic_res2 = _ortho_linear(d, d)
        self.value_head = _ortho_linear(d, 1, gain=1.0)
        heads = {}
        for h in STRUCTURED_HEAD_NAMES:
            parent = STRUCTURED_HEAD_PARENTS.get(h)
            in_dim = d + (STRUCTURED_ACTION_HEADS[parent] if parent else 0)
            heads[h] = _ortho_linear(in_dim, STRUCTURED_ACTION_HEADS[h], gain=0.01)
        self.heads = nn.ModuleDict(heads)
        with torch.no_grad():
            self.heads['kind'].bias.copy_(torch.tensor(
                [KIND_PRIOR_LOGITS[k] for k in ACTION_KINDS]))

    def trunk(self, state):
        a0 = torch.tanh(self.actor_in(state))
        a1 = a0 + torch.tanh(self.actor_res1(a0))
        a2 = a1 + torch.tanh(self.actor_res2(a1))
        c0 = torch.tanh(self.critic_in(state))
        c1 = c0 + torch.tanh(self.critic_res1(c0))
        c2 = c1 + torch.tanh(self.critic_res2(c1))
        return a2, self.value_head(c2).squeeze(-1)

    def head_logits(self, head, features, parent_idx=None):
        parent = STRUCTURED_HEAD_PARENTS.get(head)
        x = features
        if parent:
            n = STRUCTURED_ACTION_HEADS[parent]
            idx = parent_idx.clamp(min=0)
            one_hot = nn.functional.one_hot(idx, n).to(features.dtype)
            one_hot = one_hot * (parent_idx >= 0).unsqueeze(-1).to(features.dtype)
            x = torch.cat([features, one_hot], dim=-1)
        return self.heads[head](x)

    def evaluate(self, state, heads_idx, masks):
        """Joint log-prob, entropy and value for recorded actions.

        state [B, S]; heads_idx [B, n_heads] long (-1 = unused);
        masks [B, STRUCTURED_HEAD_DIM] flat per-head masks.
        Returns (logprob [B], entropy [B], value [B]). Entropy is the kind
        entropy plus the entropies of the argument heads the sampled kind
        used (an unbiased single-sample estimate of the joint entropy).
        """
        features, value = self.trunk(state)
        kind_idx = heads_idx[:, 0]
        uses = _KIND_USES.to(state.device)[kind_idx]  # [B, n_heads]
        logprob = torch.zeros(state.shape[0], device=state.device)
        entropy = torch.zeros(state.shape[0], device=state.device)
        for j, h in enumerate(STRUCTURED_HEAD_NAMES):
            used = uses[:, j]
            if not bool(used.any()):
                continue
            lo, hi = HEAD_OFFSETS[h]
            m = masks[:, lo:hi]
            # Unused rows may carry all-zero masks; give them a dummy valid
            # mask so log_softmax stays finite, then zero their terms.
            m = torch.where(used.unsqueeze(-1), m, torch.ones_like(m))
            parent = STRUCTURED_HEAD_PARENTS.get(h)
            parent_idx = (heads_idx[:, STRUCTURED_HEAD_NAMES.index(parent)]
                          if parent else None)
            logits = self.head_logits(h, features, parent_idx)
            logits = logits.masked_fill(m == 0, -1e9)
            lsm = torch.log_softmax(logits, dim=-1)
            idx = heads_idx[:, j].clamp(min=0)
            lp = lsm.gather(1, idx.unsqueeze(1)).squeeze(1)
            ent = -(lsm.exp() * lsm).sum(-1)
            usedf = used.to(lsm.dtype)
            logprob = logprob + lp * usedf
            entropy = entropy + ent * usedf
        return logprob, entropy, value

    def export_json(self, path):
        sd = self.state_dict()
        layers = {}
        for name in ('actor_in', 'actor_res1', 'actor_res2',
                     'critic_in', 'critic_res1', 'critic_res2'):
            layers[f'{name}_w'] = sd[f'{name}.weight'].tolist()
            layers[f'{name}_b'] = sd[f'{name}.bias'].tolist()
        layers['value_w'] = sd['value_head.weight'].tolist()
        layers['value_b'] = sd['value_head.bias'].tolist()
        for h in STRUCTURED_HEAD_NAMES:
            layers[f'{head_layer_name(h)}_w'] = sd[f'heads.{h}.weight'].tolist()
            layers[f'{head_layer_name(h)}_b'] = sd[f'heads.{h}.bias'].tolist()
        out = {
            'policySchema': 2,
            'actionContract': 'factorized-v2',
            'arch': self.arch,
            'build_slots': MAX_BUILD_SLOTS,
            'base_state_version': 8,
            'state_dim': self.state_dim,
            'structured_state_version': {
                STRUCTURED_STATE_DIM_V2: 2,
                STRUCTURED_STATE_DIM_V3: 3,
                STRUCTURED_STATE_DIM_V4: 4,
                STRUCTURED_STATE_DIM_V5: 5,
                STRUCTURED_STATE_DIM_V6: 6,
                STRUCTURED_STATE_DIM_V7: 7,
                STRUCTURED_STATE_DIM_V8: 8,
            }.get(self.state_dim, 1),
            'hidden': self.hidden,
            'action_dim': self.action_dim,
            'layers': layers,
        }
        path = Path(path)
        path.parent.mkdir(parents=True, exist_ok=True)
        with open(path, 'w') as f:
            json.dump(out, f)
        return path

    @classmethod
    def load_json(cls, path):
        with open(path) as f:
            data = json.load(f)
        if data.get('policySchema') != 2:
            raise ValueError(f'{path}: not a schema-2 policy')
        model = cls(state_dim=data['state_dim'], hidden=data['hidden'])
        L = data['layers']
        sd = {}
        for name in ('actor_in', 'actor_res1', 'actor_res2',
                     'critic_in', 'critic_res1', 'critic_res2'):
            sd[f'{name}.weight'] = torch.tensor(L[f'{name}_w'])
            sd[f'{name}.bias'] = torch.tensor(L[f'{name}_b'])
        sd['value_head.weight'] = torch.tensor(L['value_w'])
        sd['value_head.bias'] = torch.tensor(L['value_b'])
        for h in STRUCTURED_HEAD_NAMES:
            sd[f'heads.{h}.weight'] = torch.tensor(L[f'{head_layer_name(h)}_w'])
            sd[f'heads.{h}.bias'] = torch.tensor(L[f'{head_layer_name(h)}_b'])
        model.load_state_dict(sd)
        return model


_V6_BASE = STATE_DIM_V8 + (STRUCTURED_BUILD_SLOTS - MAX_BUILD_ACTIONS)  # 123
_V6_BUILD_START = _V6_BASE
_V6_TOWER_START = _V6_BUILD_START + STRUCTURED_BUILD_SLOTS * STRUCTURED_BUILD_SLOT_DIM
_V6_FRONTIER_START = _V6_TOWER_START + MAX_TOWER_TARGETS * STRUCTURED_TOWER_SLOT_DIM
_V6_VERSUS_START = _V6_FRONTIER_START + MAX_OWNED_FRONTIER * STRUCTURED_FRONTIER_SLOT_DIM
_V6_VALUE_START = _V6_VERSUS_START + STRUCTURED_VERSUS_DIM
_V6_DEF_START = STRUCTURED_STATE_DIM_V5
_V6_POS_START = _V6_DEF_START + STRUCTURED_BUILD_SLOTS * STRUCTURED_TOWER_DEF_DIM
_CELL_TOKEN_DIM = STRUCTURED_PLACEMENT_CELL_FEATURES  # 9
_BUILD_TOKEN_DIM = STRUCTURED_BUILD_SLOT_DIM + STRUCTURED_TOWER_DEF_DIM  # 19
_TOWER_TOKEN_DIM = (STRUCTURED_TOWER_SLOT_DIM + 4 +
                    STRUCTURED_TOWER_POS_DIM + STRUCTURED_TOWER_DEF_DIM)  # 29
_FRONTIER_TOKEN_DIM = STRUCTURED_FRONTIER_SLOT_DIM  # 8
_ZONE_TOKEN_DIM = 8  # per-zone spatial/maze/exposure/topology/aura features
_POINTER_HEADS = ('buildTower', 'upgradeTarget', 'sellTarget', 'manageTarget')
_POINTER_TOKEN_GROUP = {
    'buildTower': 'build',
    'upgradeTarget': 'tower',
    'sellTarget': 'tower',
    'manageTarget': 'frontier',
}


class EntityPointerActorCritic(StructuredActorCritic):
    """Schema-2 entity/pointer policy (stage 1).

    Keeps the exact same factorized action contract/masks as
    StructuredActorCritic, but changes how head logits are produced:

    - The board state (v6) is parsed into build-slot, placed-tower and
      frontier tokens. Build tokens carry the roster's tower-definition
      vector; tower tokens carry their slot/value/position features plus
      the definition looked up from the roster index.
    - buildTower, upgradeTarget, sellTarget and manageTarget are pointer
      heads: a query from the global actor features attends (dot product)
      over the token encodings instead of a fixed linear layer over state.
    - Other heads keep their linear parent-conditioned form.

    All token math is mirrored by RLBrain.ts for live/headless parity.
    """

    arch = 'entity_pointer'
    POINTER_HEADS = _POINTER_HEADS

    def __init__(self, state_dim=None, hidden=128, placement=None):
        nn.Module.__init__(self)
        if placement not in (None, 'topk4', 'grid4'):
            raise ValueError(f'unknown placement {placement!r}')
        if state_dim is None:
            state_dim = STRUCTURED_STATE_DIM_V6
        if state_dim != STRUCTURED_STATE_DIM_V6:
            raise ValueError(
                f'EntityPointerActorCritic expects state_dim {STRUCTURED_STATE_DIM_V6}, '
                f'got {state_dim}')
        if isinstance(hidden, (list, tuple)):
            hidden = hidden[0]
        self.state_dim = state_dim
        self.hidden = [hidden, hidden]
        self.action_dim = STRUCTURED_HEAD_DIM
        self.placement = placement
        d = hidden
        self.actor_in = _ortho_linear(state_dim, d)
        self.actor_res1 = _ortho_linear(d, d)
        self.actor_res2 = _ortho_linear(d, d)
        self.critic_in = _ortho_linear(state_dim, d)
        self.critic_res1 = _ortho_linear(d, d)
        self.critic_res2 = _ortho_linear(d, d)
        self.value_head = _ortho_linear(d, 1, gain=1.0)
        self.build_token = _ortho_linear(_BUILD_TOKEN_DIM, d)
        self.tower_token = _ortho_linear(_TOWER_TOKEN_DIM, d)
        self.frontier_token = _ortho_linear(_FRONTIER_TOKEN_DIM, d)
        self.zone_token = _ortho_linear(_ZONE_TOKEN_DIM, d)
        if self.placement == 'grid4':
            self.cell_token = _ortho_linear(_CELL_TOKEN_DIM, d)
            self.cell_head = _ortho_linear(3 * d, d, gain=math.sqrt(2.0))
            self.cell_bias = nn.Parameter(torch.tensor([4.0, 0.0, 0.0, 0.0]))
        heads = {}
        for h in STRUCTURED_HEAD_NAMES:
            if h == 'buildZone':
                # conditional candidate pointer: query from [global, tower token]
                heads[h] = _ortho_linear(2 * d, d, gain=math.sqrt(2.0))
            elif h in self.POINTER_HEADS:
                # query projection d -> d; token keys are the tokens
                heads[h] = _ortho_linear(d, d, gain=math.sqrt(2.0))
            else:
                parent = STRUCTURED_HEAD_PARENTS.get(h)
                in_dim = d + (STRUCTURED_ACTION_HEADS[parent] if parent else 0)
                heads[h] = _ortho_linear(in_dim, STRUCTURED_ACTION_HEADS[h], gain=0.01)
        self.heads = nn.ModuleDict(heads)
        with torch.no_grad():
            self.heads['kind'].bias.copy_(torch.tensor(
                [KIND_PRIOR_LOGITS[k] for k in ACTION_KINDS]))

    def _encode(self, state):
        B = state.shape[0]
        d = self.hidden[0]
        a0 = torch.tanh(self.actor_in(state))
        a1 = a0 + torch.tanh(self.actor_res1(a0))
        a2 = a1 + torch.tanh(self.actor_res2(a1))
        c0 = torch.tanh(self.critic_in(state))
        c1 = c0 + torch.tanh(self.critic_res1(c0))
        c2 = c1 + torch.tanh(self.critic_res2(c1))
        value = self.value_head(c2).squeeze(-1)

        build_feat = state[:, _V6_BUILD_START:
                             _V6_BUILD_START + MAX_BUILD_SLOTS * STRUCTURED_BUILD_SLOT_DIM
                             ].reshape(B, MAX_BUILD_SLOTS, STRUCTURED_BUILD_SLOT_DIM)
        defs = state[:, _V6_DEF_START:
                      _V6_DEF_START + MAX_BUILD_SLOTS * STRUCTURED_TOWER_DEF_DIM
                      ].reshape(B, MAX_BUILD_SLOTS, STRUCTURED_TOWER_DEF_DIM)
        build_x = torch.cat([build_feat, defs], dim=-1)
        build_tok = torch.tanh(self.build_token(build_x))

        tower_feat = state[:, _V6_TOWER_START:
                            _V6_TOWER_START + MAX_TOWER_TARGETS * STRUCTURED_TOWER_SLOT_DIM
                            ].reshape(B, MAX_TOWER_TARGETS, STRUCTURED_TOWER_SLOT_DIM)
        tval = state[:, _V6_VALUE_START:
                      _V6_VALUE_START + MAX_TOWER_TARGETS * 4
                      ].reshape(B, MAX_TOWER_TARGETS, 4)
        tpos = state[:, _V6_POS_START:
                      _V6_POS_START + MAX_TOWER_TARGETS * STRUCTURED_TOWER_POS_DIM
                      ].reshape(B, MAX_TOWER_TARGETS, STRUCTURED_TOWER_POS_DIM)
        roster = torch.round(tower_feat[:, :, 1] * MAX_BUILD_SLOTS).long() - 1
        roster = roster.clamp(min=0, max=MAX_BUILD_SLOTS - 1)
        gather_idx = roster.unsqueeze(-1).expand(-1, -1, STRUCTURED_TOWER_DEF_DIM)
        tdef = torch.gather(defs, 1, gather_idx)
        tower_x = torch.cat([tower_feat, tval, tpos, tdef], dim=-1)
        tower_tok = torch.tanh(self.tower_token(tower_x))

        front_feat = state[:, _V6_FRONTIER_START:
                            _V6_FRONTIER_START + MAX_OWNED_FRONTIER * _FRONTIER_TOKEN_DIM
                            ].reshape(B, MAX_OWNED_FRONTIER, _FRONTIER_TOKEN_DIM)
        front_tok = torch.tanh(self.frontier_token(front_feat))
        # Base v8 zone features at 8 build slots: 5 spatial (18..22),
        # 24 zone spatial (23..46), 12 maze (47..58), 12 exposure
        # (59..70), 24 topology (71..94), 4 aura (95..98), 24 synergy
        # (99..122). One 8-dim token per zone, in the canonical order.
        z = lambda lo: state[:, lo:lo + 12]
        zone_feat = torch.stack([
            z(23), z(35), z(47), z(59), z(71), z(83), z(99), z(111),
        ], dim=-1)
        zone_tok = torch.tanh(self.zone_token(zone_feat))
        tokens = {'build': build_tok, 'tower': tower_tok,
                  'frontier': front_tok, 'zone': zone_tok}
        return a2, value, tokens

    def trunk(self, state):
        features, value, _ = self._encode(state)
        return features, value

    def cell_logits(self, features, tokens, tower_idx, zone_idx, cell_features):
        """Score the four shortlisted cells for a build action.

        Query = tanh(cell_head([global, build-tower token, zone token])),
        keys = tanh(cell_token(cell_features)) [B, 4, 9], dot-product
        scaled by sqrt(d), plus the learned per-slot cell bias. Mirrors
        structuredGridCellLogits in RLBrain.ts (pinned by parity fixture).
        """
        B = features.shape[0]
        d = features.shape[-1]
        tower_idx = tower_idx.clamp(min=0, max=tokens['build'].shape[1] - 1)
        zone_idx = zone_idx.clamp(min=0, max=tokens['zone'].shape[1] - 1)
        tower_tok = tokens['build'][torch.arange(B, device=features.device), tower_idx]
        zone_tok = tokens['zone'][torch.arange(B, device=features.device), zone_idx]
        q = torch.tanh(self.cell_head(torch.cat(
            [features, tower_tok, zone_tok], dim=-1)))
        keys = torch.tanh(self.cell_token(cell_features))
        return torch.einsum('bd,bnd->bn', q, keys) / math.sqrt(d) + self.cell_bias

    def head_logits(self, head, features, parent_idx=None, tokens=None):
        if head == 'buildZone':
            if tokens is None:
                raise ValueError('EntityPointerActorCritic: buildZone needs tokens')
            B = features.shape[0]
            if parent_idx is None:
                parent_tok = torch.zeros_like(features)
            else:
                idx = parent_idx.clamp(min=0, max=tokens['build'].shape[1] - 1)
                parent_tok = tokens['build'][torch.arange(B, device=features.device), idx]
                parent_tok = parent_tok * (parent_idx >= 0).unsqueeze(-1).to(features.dtype)
            q = torch.tanh(self.heads[head](torch.cat([features, parent_tok], dim=-1)))
            return torch.einsum('bd,bnd->bn', q, tokens['zone']) / math.sqrt(features.shape[-1])
        if head in self.POINTER_HEADS:
            if tokens is None:
                raise ValueError(f'EntityPointerActorCritic: {head} needs tokens')
            q = torch.tanh(self.heads[head](features))
            tok = tokens[_POINTER_TOKEN_GROUP[head]]
            return torch.einsum('bd,bnd->bn', q, tok) / math.sqrt(features.shape[-1])
        parent = STRUCTURED_HEAD_PARENTS.get(head)
        x = features
        if parent:
            n = STRUCTURED_ACTION_HEADS[parent]
            idx = parent_idx.clamp(min=0)
            one_hot = nn.functional.one_hot(idx, n).to(features.dtype)
            one_hot = one_hot * (parent_idx >= 0).unsqueeze(-1).to(features.dtype)
            x = torch.cat([features, one_hot], dim=-1)
        return self.heads[head](x)

    def evaluate(self, state, heads_idx, masks, cell_features=None):
        features, value, tokens = self._encode(state)
        if self.placement == 'grid4':
            if cell_features is None:
                cell_features = torch.zeros(
                    state.shape[0], STRUCTURED_PLACEMENT_CELL_SLOTS,
                    STRUCTURED_PLACEMENT_CELL_FEATURES,
                    device=state.device, dtype=state.dtype)
            else:
                cell_features = cell_features.to(device=state.device,
                                                 dtype=state.dtype).reshape(
                    state.shape[0], STRUCTURED_PLACEMENT_CELL_SLOTS,
                    STRUCTURED_PLACEMENT_CELL_FEATURES)
        kind_idx = heads_idx[:, 0]
        uses_table = (_KIND_USES_TOPK
                      if self.placement in ('topk4', 'grid4') else _KIND_USES)
        uses = uses_table.to(state.device)[kind_idx]
        logprob = torch.zeros(state.shape[0], device=state.device)
        entropy = torch.zeros(state.shape[0], device=state.device)
        for j, h in enumerate(STRUCTURED_HEAD_NAMES):
            used = uses[:, j]
            if not bool(used.any()):
                continue
            lo, hi = HEAD_OFFSETS[h]
            m = masks[:, lo:hi]
            m = torch.where(used.unsqueeze(-1), m, torch.ones_like(m))
            parent = STRUCTURED_HEAD_PARENTS.get(h)
            parent_idx = (heads_idx[:, STRUCTURED_HEAD_NAMES.index(parent)]
                          if parent else None)
            if self.placement == 'topk4' and h == 'branch':
                is_build = kind_idx == ACTION_KINDS.index('build')
                z_idx = heads_idx[:, STRUCTURED_HEAD_NAMES.index('buildZone')]
                u_idx = heads_idx[:, STRUCTURED_HEAD_NAMES.index('upgradeTarget')]
                parent_idx = torch.where(is_build, z_idx, u_idx)
            if self.placement == 'grid4' and h == 'branch':
                is_build = kind_idx == ACTION_KINDS.index('build')
                normal = self.head_logits(h, features, parent_idx, tokens)
                t_idx = heads_idx[:, STRUCTURED_HEAD_NAMES.index('buildTower')]
                z_idx = heads_idx[:, STRUCTURED_HEAD_NAMES.index('buildZone')]
                cell = self.cell_logits(features, tokens, t_idx, z_idx,
                                        cell_features)
                logits = torch.where(is_build.unsqueeze(-1), cell, normal)
            else:
                logits = self.head_logits(h, features, parent_idx, tokens)
            logits = logits.masked_fill(m == 0, -1e9)
            lsm = torch.log_softmax(logits, dim=-1)
            idx = heads_idx[:, j].clamp(min=0)
            lp = lsm.gather(1, idx.unsqueeze(1)).squeeze(1)
            ent = -(lsm.exp() * lsm).sum(-1)
            usedf = used.to(lsm.dtype)
            logprob = logprob + lp * usedf
            entropy = entropy + ent * usedf
        return logprob, entropy, value

    def export_json(self, path):
        sd = self.state_dict()
        layers = {}
        for name in ('actor_in', 'actor_res1', 'actor_res2',
                     'critic_in', 'critic_res1', 'critic_res2'):
            layers[f'{name}_w'] = sd[f'{name}.weight'].tolist()
            layers[f'{name}_b'] = sd[f'{name}.bias'].tolist()
        layers['value_w'] = sd['value_head.weight'].tolist()
        layers['value_b'] = sd['value_head.bias'].tolist()
        for key in ('build_token', 'tower_token', 'frontier_token', 'zone_token'):
            layers[f'{key}_w'] = sd[f'{key}.weight'].tolist()
            layers[f'{key}_b'] = sd[f'{key}.bias'].tolist()
        if self.placement == 'grid4':
            for key in ('cell_token', 'cell_head'):
                layers[f'{key}_w'] = sd[f'{key}.weight'].tolist()
                layers[f'{key}_b'] = sd[f'{key}.bias'].tolist()
            layers['cell_bias'] = sd['cell_bias'].tolist()
        for h in STRUCTURED_HEAD_NAMES:
            layers[f'{head_layer_name(h)}_w'] = sd[f'heads.{h}.weight'].tolist()
            layers[f'{head_layer_name(h)}_b'] = sd[f'heads.{h}.bias'].tolist()
        out = {
            'policySchema': 2,
            'actionContract': 'factorized-v2',
            'arch': self.arch,
            'build_slots': MAX_BUILD_SLOTS,
            'base_state_version': 8,
            'state_dim': self.state_dim,
            'structured_state_version': 6,
            **({'placement': self.placement} if self.placement else {}),
            'hidden': self.hidden,
            'action_dim': self.action_dim,
            'layers': layers,
        }
        path = Path(path)
        path.parent.mkdir(parents=True, exist_ok=True)
        with open(path, 'w') as f:
            json.dump(out, f)
        return path

    @classmethod
    def load_json(cls, path):
        with open(path) as f:
            data = json.load(f)
        if data.get('policySchema') != 2 or data.get('arch') != cls.arch:
            raise ValueError(f'{path}: not an entity_pointer schema-2 policy')
        model = cls(state_dim=data['state_dim'], hidden=data['hidden'],
                    placement=data.get('placement'))
        L = data['layers']
        sd = {}
        for name in ('actor_in', 'actor_res1', 'actor_res2',
                     'critic_in', 'critic_res1', 'critic_res2'):
            sd[f'{name}.weight'] = torch.tensor(L[f'{name}_w'])
            sd[f'{name}.bias'] = torch.tensor(L[f'{name}_b'])
        sd['value_head.weight'] = torch.tensor(L['value_w'])
        sd['value_head.bias'] = torch.tensor(L['value_b'])
        for key in ('build_token', 'tower_token', 'frontier_token', 'zone_token'):
            sd[f'{key}.weight'] = torch.tensor(L[f'{key}_w'])
            sd[f'{key}.bias'] = torch.tensor(L[f'{key}_b'])
        if data.get('placement') == 'grid4':
            for key in ('cell_token', 'cell_head'):
                sd[f'{key}.weight'] = torch.tensor(L[f'{key}_w'])
                sd[f'{key}.bias'] = torch.tensor(L[f'{key}_b'])
            sd['cell_bias'] = torch.tensor(L['cell_bias'])
        for h in STRUCTURED_HEAD_NAMES:
            sd[f'heads.{h}.weight'] = torch.tensor(L[f'{head_layer_name(h)}_w'])
            sd[f'heads.{h}.bias'] = torch.tensor(L[f'{head_layer_name(h)}_b'])
        model.load_state_dict(sd)
        return model



class ResidualEntityPointerActorCritic(StructuredActorCritic):
    """Behavior-preserving residual entity/pointer policy.

    The flat schema-2 policy is kept intact as a base: the actor/critic
    trunks, value head and every base linear head are copied from the flat
    source policy.  The entity/pointer token encoders add residual logits on
    top of the base heads for buildTower, upgradeTarget, sellTarget,
    manageTarget and buildZone.  All residual query projections are
    zero-initialized, so at initialization the residual delta is exactly
    zero and the policy reproduces the flat policy's logits/actions.

    Gradients still reach the residual query weights on the first update
    (q = tanh(W x); d(dot(q,k))/dW is nonzero at W=0 because q'(0)=1).
    Exact cell placement stays on the existing hand picker (no placement
    mode); learned cell placement is a separate later phase.
    """

    arch = 'entity_pointer_residual'
    POINTER_HEADS = _POINTER_HEADS

    def __init__(self, state_dim=None, hidden=128):
        nn.Module.__init__(self)
        if state_dim is None:
            state_dim = STRUCTURED_STATE_DIM_V6
        if state_dim != STRUCTURED_STATE_DIM_V6:
            raise ValueError(
                f'ResidualEntityPointerActorCritic expects state_dim {STRUCTURED_STATE_DIM_V6}, '
                f'got {state_dim}')
        if isinstance(hidden, (list, tuple)):
            hidden = hidden[0]
        self.state_dim = state_dim
        self.hidden = [hidden, hidden]
        self.action_dim = STRUCTURED_HEAD_DIM
        self.placement = None
        d = hidden
        self.actor_in = _ortho_linear(state_dim, d)
        self.actor_res1 = _ortho_linear(d, d)
        self.actor_res2 = _ortho_linear(d, d)
        self.critic_in = _ortho_linear(state_dim, d)
        self.critic_res1 = _ortho_linear(d, d)
        self.critic_res2 = _ortho_linear(d, d)
        self.value_head = _ortho_linear(d, 1, gain=1.0)
        self.build_token = _ortho_linear(_BUILD_TOKEN_DIM, d)
        self.tower_token = _ortho_linear(_TOWER_TOKEN_DIM, d)
        self.frontier_token = _ortho_linear(_FRONTIER_TOKEN_DIM, d)
        self.zone_token = _ortho_linear(_ZONE_TOKEN_DIM, d)
        base_heads = {}
        for h in STRUCTURED_HEAD_NAMES:
            parent = STRUCTURED_HEAD_PARENTS.get(h)
            in_dim = d + (STRUCTURED_ACTION_HEADS[parent] if parent else 0)
            base_heads[h] = _ortho_linear(in_dim, STRUCTURED_ACTION_HEADS[h], gain=0.01)
        self.base_heads = nn.ModuleDict(base_heads)
        with torch.no_grad():
            self.base_heads['kind'].bias.copy_(torch.tensor(
                [KIND_PRIOR_LOGITS[k] for k in ACTION_KINDS]))
        res_heads = {}
        for h in STRUCTURED_HEAD_NAMES:
            if h == 'buildZone':
                layer = _ortho_linear(2 * d, d, gain=math.sqrt(2.0))
            elif h in self.POINTER_HEADS:
                layer = _ortho_linear(d, d, gain=math.sqrt(2.0))
            else:
                continue
            with torch.no_grad():
                layer.weight.zero_()
                layer.bias.zero_()
            res_heads[h] = layer
        self.res_heads = nn.ModuleDict(res_heads)

    def _encode(self, state):
        B = state.shape[0]
        d = self.hidden[0]
        a0 = torch.tanh(self.actor_in(state))
        a1 = a0 + torch.tanh(self.actor_res1(a0))
        a2 = a1 + torch.tanh(self.actor_res2(a1))
        c0 = torch.tanh(self.critic_in(state))
        c1 = c0 + torch.tanh(self.critic_res1(c0))
        c2 = c1 + torch.tanh(self.critic_res2(c1))
        value = self.value_head(c2).squeeze(-1)

        build_feat = state[:, _V6_BUILD_START:
                             _V6_BUILD_START + MAX_BUILD_SLOTS * STRUCTURED_BUILD_SLOT_DIM
                             ].reshape(B, MAX_BUILD_SLOTS, STRUCTURED_BUILD_SLOT_DIM)
        defs = state[:, _V6_DEF_START:
                      _V6_DEF_START + MAX_BUILD_SLOTS * STRUCTURED_TOWER_DEF_DIM
                      ].reshape(B, MAX_BUILD_SLOTS, STRUCTURED_TOWER_DEF_DIM)
        build_x = torch.cat([build_feat, defs], dim=-1)
        build_tok = torch.tanh(self.build_token(build_x))

        tower_feat = state[:, _V6_TOWER_START:
                            _V6_TOWER_START + MAX_TOWER_TARGETS * STRUCTURED_TOWER_SLOT_DIM
                            ].reshape(B, MAX_TOWER_TARGETS, STRUCTURED_TOWER_SLOT_DIM)
        tval = state[:, _V6_VALUE_START:
                      _V6_VALUE_START + MAX_TOWER_TARGETS * 4
                      ].reshape(B, MAX_TOWER_TARGETS, 4)
        tpos = state[:, _V6_POS_START:
                      _V6_POS_START + MAX_TOWER_TARGETS * STRUCTURED_TOWER_POS_DIM
                      ].reshape(B, MAX_TOWER_TARGETS, STRUCTURED_TOWER_POS_DIM)
        roster = torch.round(tower_feat[:, :, 1] * MAX_BUILD_SLOTS).long() - 1
        roster = roster.clamp(min=0, max=MAX_BUILD_SLOTS - 1)
        gather_idx = roster.unsqueeze(-1).expand(-1, -1, STRUCTURED_TOWER_DEF_DIM)
        tdef = torch.gather(defs, 1, gather_idx)
        tower_x = torch.cat([tower_feat, tval, tpos, tdef], dim=-1)
        tower_tok = torch.tanh(self.tower_token(tower_x))

        front_feat = state[:, _V6_FRONTIER_START:
                            _V6_FRONTIER_START + MAX_OWNED_FRONTIER * _FRONTIER_TOKEN_DIM
                            ].reshape(B, MAX_OWNED_FRONTIER, _FRONTIER_TOKEN_DIM)
        front_tok = torch.tanh(self.frontier_token(front_feat))
        z = lambda lo: state[:, lo:lo + 12]
        zone_feat = torch.stack([
            z(23), z(35), z(47), z(59), z(71), z(83), z(99), z(111),
        ], dim=-1)
        zone_tok = torch.tanh(self.zone_token(zone_feat))
        tokens = {'build': build_tok, 'tower': tower_tok,
                  'frontier': front_tok, 'zone': zone_tok}
        return a2, value, tokens

    def base_head_logits(self, head, features, parent_idx=None):
        parent = STRUCTURED_HEAD_PARENTS.get(head)
        x = features
        if parent:
            n = STRUCTURED_ACTION_HEADS[parent]
            if parent_idx is None:
                parent_idx = torch.full((features.shape[0],), -1, dtype=torch.long,
                                        device=features.device)
            idx = parent_idx.clamp(min=0)
            one_hot = nn.functional.one_hot(idx, n).to(features.dtype)
            one_hot = one_hot * (parent_idx >= 0).unsqueeze(-1).to(features.dtype)
            x = torch.cat([features, one_hot], dim=-1)
        return self.base_heads[head](x)

    def head_logits(self, head, features, parent_idx=None, tokens=None):
        logits = self.base_head_logits(head, features, parent_idx)
        if head not in self.res_heads:
            return logits
        if tokens is None:
            raise ValueError(f'ResidualEntityPointerActorCritic: {head} needs tokens')
        B = features.shape[0]
        d = features.shape[-1]
        if head == 'buildZone':
            if parent_idx is None:
                parent_tok = torch.zeros_like(features)
            else:
                idx = parent_idx.clamp(min=0, max=tokens['build'].shape[1] - 1)
                parent_tok = tokens['build'][torch.arange(B, device=features.device), idx]
                parent_tok = parent_tok * (parent_idx >= 0).unsqueeze(-1).to(features.dtype)
            q = torch.tanh(self.res_heads[head](torch.cat([features, parent_tok], dim=-1)))
            delta = torch.einsum('bd,bnd->bn', q, tokens['zone']) / math.sqrt(d)
        else:
            q = torch.tanh(self.res_heads[head](features))
            tok = tokens[_POINTER_TOKEN_GROUP[head]]
            delta = torch.einsum('bd,bnd->bn', q, tok) / math.sqrt(d)
        return logits + delta

    def trunk(self, state):
        features, value, _ = self._encode(state)
        return features, value

    def evaluate(self, state, heads_idx, masks, cell_features=None):
        features, value, tokens = self._encode(state)
        kind_idx = heads_idx[:, 0]
        uses = _KIND_USES.to(state.device)[kind_idx]
        logprob = torch.zeros(state.shape[0], device=state.device)
        entropy = torch.zeros(state.shape[0], device=state.device)
        for j, h in enumerate(STRUCTURED_HEAD_NAMES):
            used = uses[:, j]
            if not bool(used.any()):
                continue
            lo, hi = HEAD_OFFSETS[h]
            m = masks[:, lo:hi]
            m = torch.where(used.unsqueeze(-1), m, torch.ones_like(m))
            parent = STRUCTURED_HEAD_PARENTS.get(h)
            parent_idx = (heads_idx[:, STRUCTURED_HEAD_NAMES.index(parent)]
                          if parent else None)
            logits = self.head_logits(h, features, parent_idx, tokens)
            logits = logits.masked_fill(m == 0, -1e9)
            lsm = torch.log_softmax(logits, dim=-1)
            idx = heads_idx[:, j].clamp(min=0)
            lp = lsm.gather(1, idx.unsqueeze(1)).squeeze(1)
            ent = -(lsm.exp() * lsm).sum(-1)
            usedf = used.to(lsm.dtype)
            logprob = logprob + lp * usedf
            entropy = entropy + ent * usedf
        return logprob, entropy, value

    def export_json(self, path):
        sd = self.state_dict()
        layers = {}
        for name in ('actor_in', 'actor_res1', 'actor_res2',
                     'critic_in', 'critic_res1', 'critic_res2'):
            layers[f'{name}_w'] = sd[f'{name}.weight'].tolist()
            layers[f'{name}_b'] = sd[f'{name}.bias'].tolist()
        layers['value_w'] = sd['value_head.weight'].tolist()
        layers['value_b'] = sd['value_head.bias'].tolist()
        for key in ('build_token', 'tower_token', 'frontier_token', 'zone_token'):
            layers[f'{key}_w'] = sd[f'{key}.weight'].tolist()
            layers[f'{key}_b'] = sd[f'{key}.bias'].tolist()
        for h in STRUCTURED_HEAD_NAMES:
            layers[f'{head_layer_name(h)}_w'] = sd[f'base_heads.{h}.weight'].tolist()
            layers[f'{head_layer_name(h)}_b'] = sd[f'base_heads.{h}.bias'].tolist()
        for h in self.res_heads.keys():
            layers[f'res_{head_layer_name(h)}_w'] = sd[f'res_heads.{h}.weight'].tolist()
            layers[f'res_{head_layer_name(h)}_b'] = sd[f'res_heads.{h}.bias'].tolist()
        out = {
            'policySchema': 2,
            'actionContract': 'factorized-v2',
            'arch': self.arch,
            'build_slots': MAX_BUILD_SLOTS,
            'base_state_version': 8,
            'state_dim': self.state_dim,
            'structured_state_version': 6,
            'hidden': self.hidden,
            'action_dim': self.action_dim,
            'layers': layers,
        }
        path = Path(path)
        path.parent.mkdir(parents=True, exist_ok=True)
        with open(path, 'w') as f:
            json.dump(out, f)
        return path

    @classmethod
    def load_json(cls, path):
        with open(path) as f:
            data = json.load(f)
        if data.get('policySchema') != 2 or data.get('arch') != cls.arch:
            raise ValueError(f'{path}: not an entity_pointer_residual schema-2 policy')
        model = cls(state_dim=data['state_dim'], hidden=data['hidden'])
        L = data['layers']
        sd = {}
        for name in ('actor_in', 'actor_res1', 'actor_res2',
                     'critic_in', 'critic_res1', 'critic_res2'):
            sd[f'{name}.weight'] = torch.tensor(L[f'{name}_w'])
            sd[f'{name}.bias'] = torch.tensor(L[f'{name}_b'])
        sd['value_head.weight'] = torch.tensor(L['value_w'])
        sd['value_head.bias'] = torch.tensor(L['value_b'])
        for key in ('build_token', 'tower_token', 'frontier_token', 'zone_token'):
            sd[f'{key}.weight'] = torch.tensor(L[f'{key}_w'])
            sd[f'{key}.bias'] = torch.tensor(L[f'{key}_b'])
        for h in STRUCTURED_HEAD_NAMES:
            sd[f'base_heads.{h}.weight'] = torch.tensor(L[f'{head_layer_name(h)}_w'])
            sd[f'base_heads.{h}.bias'] = torch.tensor(L[f'{head_layer_name(h)}_b'])
        for h in model.res_heads.keys():
            sd[f'res_heads.{h}.weight'] = torch.tensor(L[f'res_{head_layer_name(h)}_w'])
            sd[f'res_heads.{h}.bias'] = torch.tensor(L[f'res_{head_layer_name(h)}_b'])
        model.load_state_dict(sd)
        return model


def load_any_policy(path):
    """Load a policy JSON of either schema/architecture."""
    with open(path) as f:
        data = json.load(f)
    schema = data.get('policySchema', 1)
    if schema == 2:
        if data.get('arch') == ResidualEntityPointerActorCritic.arch:
            return ResidualEntityPointerActorCritic.load_json(path)
        if data.get('arch') == EntityPointerActorCritic.arch:
            return EntityPointerActorCritic.load_json(path)
        return StructuredActorCritic.load_json(path)
    return ActorCritic.load_json(path)
