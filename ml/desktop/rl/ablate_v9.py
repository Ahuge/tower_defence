"""State-v9 feature-block ablation (plan Phase 4 step 3).

Zeroes the actor's input weights for one semantic block at a time, which is
the same as feeding zeros for that block, and replays the DEV seeds. A block
that matters makes the bot worse without it. RL_ZERO_FEATURES only covers
the v6-v8 blocks of the old layouts.

    python ablate_v9.py --policy es2/phase4/policy-nature-s2.json
"""
import argparse
import json
import os
import tempfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np

from collect_dagger import FACTIONS
from eval_protocol import MAPS, paired_bootstrap_delta, run_one

BLOCKS = {
    'none': [],
    'map_topology': range(34, 42),
    'upcoming_waves': range(42, 69),
    # towerDefinitionFeaturesV2: columns 4-31 of each build token and
    # 12-39 of each placed-tower token.
    'tower_semantics': [75 + 32 * i + j for i in range(8) for j in range(4, 32)]
    + [331 + 40 * i + j for i in range(32) for j in range(12, 40)],
    'zones': range(1611, 1827),
    'frontier': range(1827, 1907),
}


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument('--policy', required=True)
    ap.add_argument('--seed-start', type=int, default=1_080_031)
    ap.add_argument('--games', type=int, default=24)
    ap.add_argument('--workers', type=int, default=24)
    a = ap.parse_args()
    base = json.loads(Path(a.policy).read_text())
    seeds = [a.seed_start + 100 * i for i in range(a.games)]
    os.environ.pop('RL_DISABLED_KINDS', None)
    factions = [f for f in FACTIONS if f != 'void']
    with tempfile.TemporaryDirectory() as tmp, ThreadPoolExecutor(a.workers) as ex:
        futs = {}
        W = np.array(base['layers']['actor_in_w'])
        for b, cols in BLOCKS.items():
            w = W.copy()
            w[:, list(cols)] = 0
            p = Path(tmp) / f'{b}.json'
            p.write_text(json.dumps({**base, 'layers': {**base['layers'], 'actor_in_w': w.tolist()}}))
            for f in factions:
                for arm, maps in (('std30', MAPS), ('rstd30', ['random'])):
                    sub = Path(tmp) / f'{b}{f}{arm}'
                    sub.mkdir()
                    futs[b, f, arm] = [ex.submit(run_one, i, p, f, 'hard', sub, seeds, True,
                                                 0.7 if f == 'arcane' else 1.0, 0, maps, 30)
                                       for i in range(a.games)]
        res = {k: [x.result()['waveReached'] for x in v] for k, v in futs.items()}
    for arm in ('std30', 'rstd30'):
        full = sum((res['none', f, arm] for f in factions), [])
        print(f'\n{arm}: full bot {np.mean(full):.2f} waves')
        for b in BLOCKS:
            if b == 'none':
                continue
            d, lo, hi, _ = paired_bootstrap_delta(sum((res[b, f, arm] for f in factions), []), full)
            print(f'  without {b:16s}{d:+.2f} [{lo:+.2f}, {hi:+.2f}]', flush=True)


if __name__ == '__main__':
    main()
