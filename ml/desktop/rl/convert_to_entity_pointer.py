"""Warm-start an entity_pointer policy from a schema-2 StructuredActorCritic.

Copies the actor/critic residual trunks (padded to state v6 width), value
head, and all non-pointer heads. The new token encoders and pointer heads
are left at their random init and must be trained by PPO.

Usage:
    python3 ml/desktop/rl/convert_to_entity_pointer.py IN.json OUT.json
"""
import argparse
import sys
from pathlib import Path

import torch

sys.path.insert(0, str(Path(__file__).resolve().parent))
from env import STRUCTURED_HEAD_NAMES  # noqa: E402
from policy import (EntityPointerActorCritic, StructuredActorCritic,  # noqa: E402
                    load_any_policy)


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('src')
    p.add_argument('dst')
    p.add_argument('--placement', default=None, choices=['topk4', 'grid4'],
                   help='enable learned cell placement (topk4: 4-cell hand '
                        'shortlist via branch head; grid4: 4-cell hand '
                        'shortlist scored by a geometry-feature cell head)')
    a = p.parse_args()
    old = load_any_policy(a.src)
    if not isinstance(old, StructuredActorCritic) or isinstance(old, EntityPointerActorCritic):
        raise SystemExit('source must be a non-entity schema-2 policy')
    new = EntityPointerActorCritic(hidden=old.hidden[0], placement=a.placement)
    osd = old.state_dict()
    nsd = new.state_dict()
    for name in ('actor_in', 'actor_res1', 'actor_res2',
                 'critic_in', 'critic_res1', 'critic_res2', 'value_head'):
        w = osd[f'{name}.weight']
        b = osd[f'{name}.bias']
        if name in ('actor_in', 'critic_in'):
            ow = torch.zeros(nsd[f'{name}.weight'].shape[0], nsd[f'{name}.weight'].shape[1])
            ow[:, :w.shape[1]] = w
            w = ow
        nsd[f'{name}.weight'] = w
        nsd[f'{name}.bias'] = b
    for h in STRUCTURED_HEAD_NAMES:
        if h in EntityPointerActorCritic.POINTER_HEADS or h == 'buildZone':
            continue
        nsd[f'heads.{h}.weight'] = osd[f'heads.{h}.weight']
        nsd[f'heads.{h}.bias'] = osd[f'heads.{h}.bias']
    new.load_state_dict(nsd)
    if a.placement == 'topk4':
        # The branch head is reused as the 4-cell shortlist head for builds;
        # start it strongly on the hand-scorer's top cell (slot 0) so the
        # converted policy has the old placement until RL learns otherwise.
        with torch.no_grad():
            new.heads['branch'].weight.zero_()
            new.heads['branch'].bias.copy_(torch.tensor([6.0, 0.0, 0.0, 0.0]))
    new.export_json(a.dst)
    print(f'{a.dst}: entity_pointer from {a.src} '
          f'(old state {old.state_dim} -> {new.state_dim}, '
          f'pointer heads + token encoders freshly initialised)')


if __name__ == '__main__':
    main()
