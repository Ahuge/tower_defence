"""Write the TS<->Python parity fixtures for the entity_pointer architecture.

Exports small random EntityPointerActorCritic policies (standard and
topk4 cell-placement) plus cases with the joint log-prob/value Python
computes. RLBrain.test.ts recomputes them in TS.
    python3 ml/desktop/rl/make_entity_pointer_fixture.py
"""
import json
import random
import sys
from pathlib import Path

import torch

sys.path.insert(0, str(Path(__file__).parent))
from env import (  # noqa: E402
    ACTION_KINDS, STRUCTURED_ACTION_HEADS, STRUCTURED_HEAD_NAMES,
    STRUCTURED_KIND_HEADS, STRUCTURED_STATE_DIM_V6,
)
from policy import (  # noqa: E402
    HEAD_OFFSETS, EntityPointerActorCritic, ResidualEntityPointerActorCritic,
)

FIX_DIR = (Path(__file__).resolve().parents[3]
           / 'src/systems/bots/brains/__fixtures__')


def build_fixture(name, placement, seed):
    torch.manual_seed(seed)
    rng = random.Random(seed)
    model = EntityPointerActorCritic(hidden=16, placement=placement)
    with torch.no_grad():
        for n, p in model.named_parameters():
            if n.startswith(('heads', 'build_token', 'tower_token',
                             'frontier_token', 'zone_token', 'cell_token',
                             'cell_head')) or n == 'cell_bias':
                p.normal_(0, 0.5)
    out = FIX_DIR / name
    tmp = out.with_suffix('.policy.tmp.json')
    model.export_json(tmp)
    policy_json = json.loads(tmp.read_text())
    tmp.unlink()
    tmp.write_text(json.dumps(policy_json))
    model = EntityPointerActorCritic.load_json(tmp).double()
    tmp.unlink()

    cases = []
    for kind_i, kind in enumerate(ACTION_KINDS):
        for _ in range(2):
            state = [rng.random() for _ in range(STRUCTURED_STATE_DIM_V6)]
            mask = []
            for h in STRUCTURED_HEAD_NAMES:
                n = STRUCTURED_ACTION_HEADS[h]
                m = [1 if rng.random() < 0.6 else 0 for _ in range(n)]
                m[rng.randrange(n)] = 1
                mask.extend(m)
            mask[HEAD_OFFSETS['kind'][0] + kind_i] = 1
            heads = [-1] * len(STRUCTURED_HEAD_NAMES)
            heads[0] = kind_i
            used = list(STRUCTURED_KIND_HEADS[kind])
            if placement in ('topk4', 'grid4') and kind == 'build':
                used.append('branch')
            for h in used:
                lo, hi = HEAD_OFFSETS[h]
                valid = [i for i in range(hi - lo) if mask[lo + i] == 1]
                heads[STRUCTURED_HEAD_NAMES.index(h)] = rng.choice(valid)
            cell_features = None
            if placement == 'grid4':
                cell_features = [[rng.random() for _ in range(9)]
                                 for _ in range(4)]
                cf_t = torch.tensor([cell_features], dtype=torch.float64)
                with torch.no_grad():
                    lp, ent, v = model.evaluate(
                        torch.tensor([state], dtype=torch.float64),
                        torch.tensor([heads], dtype=torch.long),
                        torch.tensor([mask], dtype=torch.float64),
                        cell_features=cf_t)
            else:
                with torch.no_grad():
                    lp, ent, v = model.evaluate(
                        torch.tensor([state], dtype=torch.float64),
                        torch.tensor([heads], dtype=torch.long),
                        torch.tensor([mask], dtype=torch.float64))
            case = {'state': state, 'mask': mask, 'heads': heads,
                    'logprob': float(lp[0]), 'value': float(v[0])}
            if cell_features is not None:
                case['cellFeatures'] = [x for row in cell_features for x in row]
            cases.append(case)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps({
        'headNames': list(STRUCTURED_HEAD_NAMES),
        'headSizes': [STRUCTURED_ACTION_HEADS[h] for h in STRUCTURED_HEAD_NAMES],
        'kindHeads': {k: list(v) for k, v in STRUCTURED_KIND_HEADS.items()},
        'stateDim': STRUCTURED_STATE_DIM_V6,
        'policy': policy_json,
        'cases': cases,
    }))
    print(f'wrote {out} ({len(cases)} cases)')



def build_residual_fixture(name, seed):
    torch.manual_seed(seed)
    rng = random.Random(seed)
    model = ResidualEntityPointerActorCritic(hidden=16)
    with torch.no_grad():
        for n, p in model.named_parameters():
            if n.startswith(('base_heads', 'res_heads', 'build_token',
                             'tower_token', 'frontier_token', 'zone_token')):
                p.normal_(0, 0.5)
    out = FIX_DIR / name
    tmp = out.with_suffix('.policy.tmp.json')
    model.export_json(tmp)
    policy_json = json.loads(tmp.read_text())
    tmp.unlink()
    tmp.write_text(json.dumps(policy_json))
    model = ResidualEntityPointerActorCritic.load_json(tmp).double()
    tmp.unlink()
    cases = []
    for kind_i, kind in enumerate(ACTION_KINDS):
        for _ in range(2):
            state = [rng.random() for _ in range(STRUCTURED_STATE_DIM_V6)]
            mask = []
            for h in STRUCTURED_HEAD_NAMES:
                n = STRUCTURED_ACTION_HEADS[h]
                m = [1 if rng.random() < 0.6 else 0 for _ in range(n)]
                m[rng.randrange(n)] = 1
                mask.extend(m)
            mask[HEAD_OFFSETS['kind'][0] + kind_i] = 1
            heads = [-1] * len(STRUCTURED_HEAD_NAMES)
            heads[0] = kind_i
            for h in STRUCTURED_KIND_HEADS[kind]:
                lo, hi = HEAD_OFFSETS[h]
                valid = [i for i in range(hi - lo) if mask[lo + i] == 1]
                heads[STRUCTURED_HEAD_NAMES.index(h)] = rng.choice(valid)
            with torch.no_grad():
                lp, ent, v = model.evaluate(
                    torch.tensor([state], dtype=torch.float64),
                    torch.tensor([heads], dtype=torch.long),
                    torch.tensor([mask], dtype=torch.float64))
            cases.append({'state': state, 'mask': mask, 'heads': heads,
                          'logprob': float(lp[0]), 'value': float(v[0])})
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps({
        'headNames': list(STRUCTURED_HEAD_NAMES),
        'headSizes': [STRUCTURED_ACTION_HEADS[h] for h in STRUCTURED_HEAD_NAMES],
        'kindHeads': {k: list(v) for k, v in STRUCTURED_KIND_HEADS.items()},
        'stateDim': STRUCTURED_STATE_DIM_V6,
        'policy': policy_json,
        'cases': cases,
    }))
    print(f'wrote {out} ({len(cases)} cases)')


def main():
    build_fixture('entity-pointer-parity.json', None, 7)
    build_fixture('entity-pointer-topk-parity.json', 'topk4', 8)
    build_fixture('entity-pointer-grid4-parity.json', 'grid4', 9)
    build_residual_fixture('entity-pointer-residual-parity.json', 11)


if __name__ == '__main__':
    main()
