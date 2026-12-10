"""Widen a schema-2 policy from structured state v1 (441) to v2 (569).

The v2 state appends a per-tower value block at the end of the v1 vector
(see RL_STRUCTURED_STATE_DIM_V2 in RLBrain.ts). This adds matching input
columns to actor_in and critic_in, initialised to zero, so the widened
policy computes exactly what the v1 policy did until training learns to
use the new inputs.

Usage:
    python ml/desktop/rl/widen_structured_state.py IN.json OUT.json
"""
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from env import STRUCTURED_STATE_DIM, STRUCTURED_STATE_DIM_V2  # noqa: E402


def widen(d):
    if d.get('policySchema') != 2:
        raise ValueError('not a schema-2 policy')
    if d.get('structured_state_version', 1) != 1 or d['state_dim'] != STRUCTURED_STATE_DIM:
        raise ValueError(f"expected a v1 ({STRUCTURED_STATE_DIM}-dim) policy, got {d['state_dim']}")
    extra = STRUCTURED_STATE_DIM_V2 - STRUCTURED_STATE_DIM
    for trunk in ('actor_in_w', 'critic_in_w'):
        d['layers'][trunk] = [row + [0.0] * extra for row in d['layers'][trunk]]
    d['state_dim'] = STRUCTURED_STATE_DIM_V2
    d['structured_state_version'] = 2
    d.pop('play', None)
    return d


if __name__ == '__main__':
    src, dst = sys.argv[1], sys.argv[2]
    d = widen(json.loads(Path(src).read_text()))
    Path(dst).write_text(json.dumps(d))
    print(f'{dst}: state_dim {d["state_dim"]}')
