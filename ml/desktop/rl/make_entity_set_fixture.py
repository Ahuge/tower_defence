"""Write the TS<->Python parity fixture for the entity_set_v2 architecture.

Exports a small random EntitySetActorCritic policy (state-v9 token pack,
d=128) plus cases covering every action kind with active-only masks that
match the runtime environment. RLBrain.test.ts recomputes the joint
log-prob and value in pure TypeScript.

By default also writes a random 32-active-tower v9 state used by the TS
latency benchmark (so the benchmark measures a realistic large board).

    python3 ml/desktop/rl/make_entity_set_fixture.py
"""
import json
import random
import sys
from pathlib import Path

import torch

sys.path.insert(0, str(Path(__file__).parent))
from env import (  # noqa: E402
    ACTION_KINDS, STRUCTURED_ACTION_HEADS, STRUCTURED_HEAD_NAMES,
    STRUCTURED_KIND_HEADS, STRUCTURED_STATE_DIM_V9,
    STRUCTURED_V9_BUILD_START, STRUCTURED_V9_BUILD_SLOTS,
    STRUCTURED_V9_BUILD_TOKEN_DIM, STRUCTURED_V9_FRONTIER_START,
    STRUCTURED_V9_FRONTIER_SLOTS, STRUCTURED_V9_FRONTIER_TOKEN_DIM,
    STRUCTURED_V9_GLOBAL_DIM, STRUCTURED_V9_GLOBAL_START,
    STRUCTURED_V9_TOWER_START, STRUCTURED_V9_TOWER_SLOTS,
    STRUCTURED_V9_TOWER_TOKEN_DIM, STRUCTURED_V9_ZONE_START,
    STRUCTURED_V9_ZONE_SLOTS, STRUCTURED_V9_ZONE_TOKEN_DIM,
)
from policy import HEAD_OFFSETS, EntitySetActorCritic, load_any_policy  # noqa: E402

FIX_DIR = (Path(__file__).resolve().parents[3]
           / 'src/systems/bots/brains/__fixtures__')


def make_state(rng, n_build_active=3, n_tower_active=4, n_frontier_active=2):
    """Random state-v9 vector with realistic present flags and active slots."""
    state = [0.0] * STRUCTURED_STATE_DIM_V9
    # Global token: all 75 dims are always present features.
    for k in range(STRUCTURED_V9_GLOBAL_DIM):
        state[STRUCTURED_V9_GLOBAL_START + k] = rng.random()

    build_active = sorted(rng.sample(range(STRUCTURED_V9_BUILD_SLOTS), n_build_active))
    for slot in build_active:
        off = STRUCTURED_V9_BUILD_START + slot * STRUCTURED_V9_BUILD_TOKEN_DIM
        state[off] = 1.0
        for k in range(1, STRUCTURED_V9_BUILD_TOKEN_DIM):
            state[off + k] = rng.random()

    tower_active = sorted(rng.sample(range(STRUCTURED_V9_TOWER_SLOTS), n_tower_active))
    for slot in tower_active:
        off = STRUCTURED_V9_TOWER_START + slot * STRUCTURED_V9_TOWER_TOKEN_DIM
        state[off] = 1.0
        for k in range(1, STRUCTURED_V9_TOWER_TOKEN_DIM):
            state[off + k] = rng.random()

    # All 12 zones are active.
    for slot in range(STRUCTURED_V9_ZONE_SLOTS):
        off = STRUCTURED_V9_ZONE_START + slot * STRUCTURED_V9_ZONE_TOKEN_DIM
        for k in range(STRUCTURED_V9_ZONE_TOKEN_DIM):
            state[off + k] = rng.random()

    frontier_active = sorted(rng.sample(range(STRUCTURED_V9_FRONTIER_SLOTS),
                                        n_frontier_active))
    for slot in frontier_active:
        off = STRUCTURED_V9_FRONTIER_START + slot * STRUCTURED_V9_FRONTIER_TOKEN_DIM
        state[off] = 1.0
        for k in range(1, STRUCTURED_V9_FRONTIER_TOKEN_DIM):
            state[off + k] = rng.random()

    active = {
        'build': build_active,
        'tower': tower_active,
        'frontier': frontier_active,
    }
    return state, active


def case_for_kind(rng, kind_i, active):
    kind = ACTION_KINDS[kind_i]
    mask = [0] * (sum(STRUCTURED_ACTION_HEADS.values()))
    heads = [-1] * len(STRUCTURED_HEAD_NAMES)
    heads[0] = kind_i

    def set_mask(head, slots, chosen):
        lo, hi = HEAD_OFFSETS[head]
        valid = []
        for s in slots:
            if s == chosen or rng.random() < 0.55:
                mask[lo + s] = 1
                valid.append(s)
        if chosen not in valid:
            mask[lo + chosen] = 1

    def choose(head, slots):
        chosen = rng.choice(slots)
        set_mask(head, slots, chosen)
        heads[STRUCTURED_HEAD_NAMES.index(head)] = chosen
        return chosen

    # Kind mask: legal kinds subset including chosen.
    lo, hi = HEAD_OFFSETS['kind']
    for k in range(hi - lo):
        if k == kind_i or rng.random() < 0.5:
            mask[lo + k] = 1

    if kind == 'build':
        choose('buildTower', active['build'])
        choose('buildZone', list(range(STRUCTURED_V9_ZONE_SLOTS)))
    elif kind == 'upgrade':
        choose('upgradeTarget', active['tower'])
        choose('branch', list(range(STRUCTURED_ACTION_HEADS['branch'])))
    elif kind == 'sell':
        choose('sellTarget', active['tower'])
    elif kind == 'send':
        choose('send', list(range(STRUCTURED_ACTION_HEADS['send'])))
    elif kind == 'frontierBuy':
        choose('frontierBuy', list(range(STRUCTURED_ACTION_HEADS['frontierBuy'])))
    elif kind == 'frontierManage':
        choose('manageTarget', active['frontier'])
        choose('manageAction', list(range(STRUCTURED_ACTION_HEADS['manageAction'])))
    return mask, heads


def build_fixture(name='entity-set-parity.json', seed=13):
    torch.manual_seed(seed)
    rng = random.Random(seed)
    model = EntitySetActorCritic()
    with torch.no_grad():
        # Randomize all parameters (including type embeddings and critic).
        for n, p in model.named_parameters():
            if 'bias' in n:
                p.normal_(0, 0.1)
            else:
                p.normal_(0, 0.15)
        # Keep kind prior bias non-degenerate but distinct from init.
        model.kind_fc2.bias.normal_(0, 0.3)

    out = FIX_DIR / name
    out.parent.mkdir(parents=True, exist_ok=True)
    tmp = out.with_suffix('.policy.tmp.json')
    model.export_json(tmp)
    export_bytes = tmp.stat().st_size
    with open(tmp) as f:
        policy_json = json.load(f)
    # Reload from the rounded compact JSON exactly as the browser/TS does.
    model = load_any_policy(tmp).double()
    tmp.unlink()

    cases = []
    for kind_i in range(len(ACTION_KINDS)):
        for rep in range(2):
            state, active = make_state(rng)
            mask, heads = case_for_kind(rng, kind_i, active)
            with torch.no_grad():
                lp, ent, v = model.evaluate(
                    torch.tensor([state], dtype=torch.float64),
                    torch.tensor([heads], dtype=torch.long),
                    torch.tensor([mask], dtype=torch.float64))
            cases.append({
                'state': state, 'mask': mask, 'heads': heads,
                'logprob': float(lp[0]), 'value': float(v[0]),
            })

    fixture = {
        'headNames': list(STRUCTURED_HEAD_NAMES),
        'headSizes': [STRUCTURED_ACTION_HEADS[h]
                      for h in STRUCTURED_HEAD_NAMES],
        'kindHeads': {k: list(v) for k, v in STRUCTURED_KIND_HEADS.items()},
        'stateDim': STRUCTURED_STATE_DIM_V9,
        'policy': policy_json,
        'cases': cases,
        'exportedPolicyBytes': export_bytes,
    }
    out.write_text(json.dumps(fixture, separators=(',', ':')))
    print(f'wrote {out} ({len(cases)} cases, policy export {export_bytes} bytes, '
          f'fixture {out.stat().st_size} bytes)')

    # Latency-benchmark state: all 8 builds, 32 towers, 12 zones, 8 frontier
    # active (61 tokens).
    state, _ = make_state(rng, n_build_active=8, n_tower_active=32,
                          n_frontier_active=8)
    (FIX_DIR / 'entity-set-bench-state.json').write_text(
        json.dumps(state, separators=(',', ':')))
    print('wrote entity-set-bench-state.json')


def main():
    build_fixture()


if __name__ == '__main__':
    main()
