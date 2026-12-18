"""Behavior-preserving width expansion for flat schema-2 policies.

Builds a wider decoupled-residual flat policy whose old channels occupy the
first H rows/columns and whose extra channels start with zero outgoing weights
into all heads/value outputs.  Thus logits and value are identical to the
source at initialization; extra channels have nonzero activations so their
output weights (and then their input/residual weights) receive gradients on
the first PPO update.

Test-only helper for capacity ablations; not used by live exports.
"""
import argparse
import json
import math
import sys
from pathlib import Path

import torch

sys.path.insert(0, str(Path(__file__).resolve().parent))
from policy import StructuredActorCritic, load_any_policy  # noqa: E402
from env import (STRUCTURED_HEAD_NAMES, STRUCTURED_HEAD_PARENTS,
                 STRUCTURED_ACTION_HEADS, STRUCTURED_HEAD_DIM,
                 ACTION_KINDS, STRUCTURED_KIND_HEADS)  # noqa: E402
from policy import HEAD_OFFSETS  # noqa: E402


def expand_flat_width(src, dst, new_h=None, seed=0):
    data = json.loads(Path(src).read_text())
    if data.get('policySchema') != 2 or data.get('arch', 'decoupled_res_factorized') == 'entity_pointer':
        raise ValueError('source must be a flat schema-2 policy')
    if data.get('arch') and data['arch'] != 'decoupled_res_factorized':
        raise ValueError(f"unsupported arch {data['arch']!r}")
    old_h = int(data['hidden'][0])
    if new_h is None:
        new_h = old_h * 2
    if new_h <= old_h:
        raise ValueError('new_h must be greater than old hidden size')
    torch.manual_seed(seed)
    old = load_any_policy(src)
    osd = old.state_dict()
    model = StructuredActorCritic(state_dim=data['state_dim'], hidden=new_h)
    nsd = model.state_dict()

    def expand_in(name, old_in, new_in, old_out, new_out, make_new_rows):
        w = torch.zeros(new_out, new_in)
        old_w = osd[f'{name}.weight']
        w[:old_out, :old_in] = old_w
        if make_new_rows:
            w[old_out:, :old_in] = torch.randn(new_out - old_out, old_in) * (0.02 / math.sqrt(max(1, old_in)))
        b = torch.zeros(new_out)
        b[:old_out] = osd[f'{name}.bias']
        return w, b

    def expand_res(name):
        w = torch.zeros(new_h, new_h)
        old_w = osd[f'{name}.weight']
        w[:old_h, :old_h] = old_w
        # New channels interact only with themselves/source; top-right stays
        # zero so old top-channel output is exactly unchanged.
        w[old_h:, :old_h] = torch.randn(new_h - old_h, old_h) * (0.02 / math.sqrt(max(1, old_h)))
        b = torch.zeros(new_h)
        b[:old_h] = osd[f'{name}.bias']
        return w, b

    def expand_head(name, old_w, old_b, parent_dim=0):
        # old input layout: [features(old_h), parent_onehot(parent_dim)]
        new_in = new_h + parent_dim
        w = torch.zeros(old_w.shape[0], new_in)
        w[:, :old_h] = old_w[:, :old_h]
        if parent_dim:
            w[:, new_h:new_h + parent_dim] = old_w[:, old_h:old_h + parent_dim]
        # new feature columns old_h:new_h remain zero -> exact parity.
        return w, old_b.clone()

    for name in ('actor_in', 'critic_in'):
        w, b = expand_in(name, osd[f'{name}.weight'].shape[1], data['state_dim'],
                         old_h, new_h, True)
        nsd[f'{name}.weight'] = w; nsd[f'{name}.bias'] = b
    for name in ('actor_res1', 'actor_res2', 'critic_res1', 'critic_res2'):
        w, b = expand_res(name)
        nsd[f'{name}.weight'] = w; nsd[f'{name}.bias'] = b
    # value
    vw = torch.zeros(1, new_h)
    vw[:, :old_h] = osd['value_head.weight']
    nsd['value_head.weight'] = vw
    nsd['value_head.bias'] = osd['value_head.bias'].clone()
    # heads
    for h in STRUCTURED_HEAD_NAMES:
        parent = STRUCTURED_HEAD_PARENTS.get(h)
        p = STRUCTURED_ACTION_HEADS[parent] if parent else 0
        old_w = osd[f'heads.{h}.weight']; old_b = osd[f'heads.{h}.bias']
        w, b = expand_head(h, old_w, old_b, p)
        nsd[f'heads.{h}.weight'] = w; nsd[f'heads.{h}.bias'] = b
    model.load_state_dict(nsd)
    model.export_json(dst)
    # Parity check.
    old.eval(); model.eval()
    torch.manual_seed(seed + 1)
    B = 8
    states = torch.rand(B, data['state_dim'])
    mask = torch.ones(B, STRUCTURED_HEAD_DIM)
    heads_idx = torch.full((B, len(STRUCTURED_HEAD_NAMES)), -1, dtype=torch.long)
    for b in range(B):
        kind = ACTION_KINDS[b % len(ACTION_KINDS)]
        k = ACTION_KINDS.index(kind); heads_idx[b, 0] = k
        for h in STRUCTURED_KIND_HEADS[kind]:
            lo, hi = HEAD_OFFSETS[h]
            heads_idx[b, STRUCTURED_HEAD_NAMES.index(h)] = (hi - lo) - 1
    with torch.no_grad():
        lp1, e1, v1 = old.evaluate(states, heads_idx, mask)
        lp2, e2, v2 = model.evaluate(states, heads_idx, mask)
    diff = max((lp1 - lp2).abs().max().item(), (e1 - e2).abs().max().item(), (v1 - v2).abs().max().item())
    if diff > 1e-5:
        raise RuntimeError(f'width expansion parity failed: max diff {diff}')
    print(f'{dst}: widened hidden {old_h} -> {new_h}, parity max diff {diff:.2e}')


if __name__ == '__main__':
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument('src'); ap.add_argument('dst')
    ap.add_argument('--new-hidden', type=int, default=None)
    ap.add_argument('--seed', type=int, default=0)
    a = ap.parse_args()
    expand_flat_width(a.src, a.dst, a.new_hidden, a.seed)
