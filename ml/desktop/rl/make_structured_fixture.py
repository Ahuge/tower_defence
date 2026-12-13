"""Write the TS<->Python parity fixture for schema-2 policies.

Exports a small random StructuredActorCritic plus a set of (state, masks,
heads) cases with the joint log-prob and value Python computes. The vitest
suite (RLBrain.test.ts, "schema-2 parity") recomputes them in TypeScript.
Regenerate after any change to the head contract or network layout:

    python3 ml/desktop/rl/make_structured_fixture.py
"""

import json
import random
import sys
from pathlib import Path

import torch

sys.path.insert(0, str(Path(__file__).parent))
from env import (  # noqa: E402
    ACTION_KINDS, STRUCTURED_ACTION_HEADS, STRUCTURED_HEAD_NAMES,
    STRUCTURED_KIND_HEADS, STRUCTURED_STATE_DIM,
)
from policy import HEAD_OFFSETS, StructuredActorCritic  # noqa: E402

OUT = (Path(__file__).resolve().parents[3]
       / 'src/systems/bots/brains/__fixtures__/structured-parity.json')


def main():
    torch.manual_seed(7)
    rng = random.Random(7)
    model = StructuredActorCritic(hidden=16)
    with torch.no_grad():
        for head in model.heads.values():  # non-trivial logits
            head.weight.normal_(0, 0.5)
            head.bias.normal_(0, 0.5)
    tmp = OUT.with_suffix('.policy.tmp.json')
    model.export_json(tmp)
    policy_json = json.loads(tmp.read_text())
    tmp.unlink()
    # Round-trip so expectations use exactly the weights the TS side sees.
    tmp.write_text(json.dumps(policy_json))
    model = StructuredActorCritic.load_json(tmp).double()
    tmp.unlink()

    cases = []
    for kind_i, kind in enumerate(ACTION_KINDS):
        for _ in range(2):
            state = [rng.random() for _ in range(STRUCTURED_STATE_DIM)]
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

    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps({
        'headNames': list(STRUCTURED_HEAD_NAMES),
        'headSizes': [STRUCTURED_ACTION_HEADS[h] for h in STRUCTURED_HEAD_NAMES],
        'kindHeads': {k: list(v) for k, v in STRUCTURED_KIND_HEADS.items()},
        'stateDim': STRUCTURED_STATE_DIM,
        'policy': policy_json,
        'cases': cases,
    }))
    print(f'wrote {OUT} ({len(cases)} cases)')


if __name__ == '__main__':
    main()
