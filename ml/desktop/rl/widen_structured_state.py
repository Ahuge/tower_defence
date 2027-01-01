"""Widen a schema-2 policy to a later structured state version.

Each structured state version appends inputs at the end of the previous
one (see RL_STRUCTURED_STATE_DIM_V2/V3/V4 in RLBrain.ts):
  v1 441 -> v2 569 (per-tower value block) -> v3 578 (wave-horizon block)
  -> v4 591 (unclamped wave, match mode/cap, 9-dim map one-hot)
  -> v5 595 (firewall linked-pair/beam coverage state)
  -> v6 787 (tower definitions for the 8 build slots + exact positions).
This adds matching input columns to actor_in and critic_in, initialised to
zero, so the widened policy computes exactly what the source policy did
until training learns to use the new inputs.

Usage:
    python ml/desktop/rl/widen_structured_state.py IN.json OUT.json [--to 2|3|4|5]
"""
import argparse
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from env import (  # noqa: E402
    STRUCTURED_STATE_DIM, STRUCTURED_STATE_DIM_V2, STRUCTURED_STATE_DIM_V3,
    STRUCTURED_STATE_DIM_V4, STRUCTURED_STATE_DIM_V5,
    STRUCTURED_STATE_DIM_V6, STRUCTURED_STATE_DIM_V7, STRUCTURED_STATE_DIM_V8,
)

DIMS = {1: STRUCTURED_STATE_DIM, 2: STRUCTURED_STATE_DIM_V2,
        3: STRUCTURED_STATE_DIM_V3, 4: STRUCTURED_STATE_DIM_V4,
        5: STRUCTURED_STATE_DIM_V5, 6: STRUCTURED_STATE_DIM_V6,
        7: STRUCTURED_STATE_DIM_V7, 8: STRUCTURED_STATE_DIM_V8}


def widen(d, to=2):
    if d.get('policySchema') != 2:
        raise ValueError('not a schema-2 policy')
    src = d.get('structured_state_version', 1)
    if d['state_dim'] != DIMS.get(src):
        raise ValueError(f"state_dim {d['state_dim']} does not match structured_state_version {src}")
    if to not in DIMS or to <= src:
        raise ValueError(f'cannot widen v{src} to v{to}')
    extra = DIMS[to] - DIMS[src]
    for trunk in ('actor_in_w', 'critic_in_w'):
        d['layers'][trunk] = [row + [0.0] * extra for row in d['layers'][trunk]]
    d['state_dim'] = DIMS[to]
    d['structured_state_version'] = to
    d.pop('play', None)
    return d


if __name__ == '__main__':
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('src')
    p.add_argument('dst')
    p.add_argument('--to', type=int, default=2)
    a = p.parse_args()
    d = widen(json.loads(Path(a.src).read_text()), a.to)
    Path(a.dst).write_text(json.dumps(d))
    print(f'{a.dst}: state_dim {d["state_dim"]} (v{d["structured_state_version"]})')
