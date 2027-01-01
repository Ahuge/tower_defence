#!/usr/bin/env python3
"""Feature-zeroing ablation for trained structured policies.

Runs the same eval_protocol suite with RL_ZERO_FEATURES unset (baseline)
and with one or more feature blocks zeroed, then reports the paired
win/avg-wave delta. This directly tests whether v7/v8 features caused
an observed gain, rather than assuming it from training curves.

Usage:
    python ml/desktop/rl/ablate_features.py \
        --policy ml/desktop/rl/policy-s2-harmonic-v2w25.json \
        --faction harmonic --waves 30 --episodes 80 \
        --seed-start 310007 --zero v7 --zero v8
"""
import argparse
import copy
import json
import os
from pathlib import Path

import eval_protocol


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument('--policy', required=True)
    ap.add_argument('--faction', required=True)
    ap.add_argument('--episodes', type=int, default=80)
    ap.add_argument('--waves', type=int, default=30)
    ap.add_argument('--difficulty', default='hard')
    ap.add_argument('--workers', type=int, default=14)
    ap.add_argument('--seed-start', type=int, default=310007)
    ap.add_argument('--n-seeds', type=int, default=25)
    ap.add_argument('--maps', default=None)
    ap.add_argument('--match-mode', default='standard',
                    choices=['standard', 'endless'])
    ap.add_argument('--stochastic', action='store_true')
    ap.add_argument('--temperature', type=float, default=1.0)
    ap.add_argument('--zero', action='append', default=[],
                    choices=['v7', 'v8'],
                    help='feature block(s) to zero; may repeat')
    ap.add_argument('--out', default=None)
    args = ap.parse_args()

    eval_protocol.require_fresh_seed_start(args.seed_start)
    seeds = list(range(args.seed_start,
                       args.seed_start + 100 * args.n_seeds, 100))
    maps = args.maps.split(',') if args.maps else eval_protocol.MAPS

    def run(tag):
        old = os.environ.get('RL_ZERO_FEATURES')
        if tag:
            os.environ['RL_ZERO_FEATURES'] = tag
        else:
            os.environ.pop('RL_ZERO_FEATURES', None)
        try:
            res = eval_protocol.evaluate(
                args.policy, args.faction, args.episodes, args.difficulty,
                args.workers, seeds=seeds, stochastic=args.stochastic,
                temperature=args.temperature, maps=maps, waves=args.waves,
                match_mode=args.match_mode)
        finally:
            if old is None:
                os.environ.pop('RL_ZERO_FEATURES', None)
            else:
                os.environ['RL_ZERO_FEATURES'] = old
        res['ablation'] = tag or 'none'
        return res

    baseline = run(None)
    results = {'baseline': baseline, 'ablations': []}
    print(f"baseline win_rate={baseline['win_rate']:.3f} "
          f"avg_wave={baseline['avg_wave']:.2f}")
    for z in args.zero:
        res = run(z)
        delta = res['avg_wave'] - baseline['avg_wave']
        print(f"zero {z}: win_rate={res['win_rate']:.3f} "
              f"avg_wave={res['avg_wave']:.2f} (delta {delta:+.2f})")
        results['ablations'].append(res)
    if args.out:
        Path(args.out).write_text(json.dumps(results, indent=2))
        print('wrote', args.out)


if __name__ == '__main__':
    main()