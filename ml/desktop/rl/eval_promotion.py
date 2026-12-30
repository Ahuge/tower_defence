"""Final promotion check (plan Phase 4): candidate vs the bots now in
public/rl-policies, each played exactly as the live game plays it.

    python eval_promotion.py --candidate p3b=es2/phase4 --seed-start 1300057
    python eval_promotion.py --candidate p3b=es2/phase4 --seed-start 1300057 --report

The shipped bot follows rlPolicyFiles.ts: policy-shared-s2.json for SHARED
factions, else policy-<faction>-s2.json, else policy-<faction>-multimap.json. Temperature and disabled kinds come from each file's
`play` block (none: T=1, nothing disabled), so RL_DISABLED_KINDS stays unset.
Finished cells are cached as promo-shipped__*: after installing a new bot, use a
new --seed-start, or "shipped" still means the bot shipped when they were played.
The bots changed on 2026-12-29, so that applies to 4940001 (dev) too.
Candidate files are <dir>/policy-<faction>-s2.json from export_live_policy.py.

Ship rule, fixed before the run and applied to sampled play:
  gain  average wave up on std30, rstd30 or rend60, 95% after a Bonferroni
        correction for the three chances (98.33% paired bootstrap CI above 0)
  drop  std20 average wave or win rate down (95% paired CI below 0)
  SHIP = gain and no drop; ASK = gain and drop, or gain with a significant
  loss on std30, rstd30, end60 or rend60; KEEP = no gain.
"""
import argparse
import json
import os
import tempfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np

from collect_dagger import FACTIONS, REPO, RL
from eval_protocol import MAPS, paired_bootstrap_delta, run_one

ARMS = {'std20': ('standard', 20, MAPS), 'std30': ('standard', 30, MAPS),
        'rstd30': ('standard', 30, ['random']), 'end60': ('endless', 60, MAPS),
        'rend60': ('endless', 60, ['random'])}
# Mirrors RL_SHARED_POLICY_FACTIONS in src/systems/bots/rlPolicyFiles.ts.
SHARED = {'aliens', 'celestial', 'harmonic', 'infernal', 'military', 'nature', 'psionic'}
GAIN_ARMS = ('std30', 'rstd30', 'rend60')


def shipped(f):
    d = REPO / 'public' / 'rl-policies'
    p = d / f'policy-{"shared" if f in SHARED else f}-s2.json'
    return p if p.exists() else d / f'policy-{f}-multimap.json'


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument('--candidate', required=True, help='name=dir')
    ap.add_argument('--seed-start', type=int, required=True)
    ap.add_argument('--games', type=int, default=160)
    ap.add_argument('--arms', default=','.join(ARMS))
    ap.add_argument('--mode', default='s', choices=['s', 'g'])
    ap.add_argument('--factions', default=','.join(f for f in FACTIONS if f != 'void'))
    ap.add_argument('--workers', type=int, default=24)
    ap.add_argument('--report', action='store_true')
    a = ap.parse_args()
    name, cdir = a.candidate.split('=')
    factions, arms = a.factions.split(','), a.arms.split(',')
    out = RL / 'es2' / 'eval' / str(a.seed_start)

    def cell(who, f, arm):
        return out / f'promo-{who}__{f}__{arm}__{a.mode}__{a.games}.json'
    if a.report:
        return report(name, factions, arms, cell)
    os.environ.pop('RL_DISABLED_KINDS', None)
    out.mkdir(parents=True, exist_ok=True)
    seeds = [a.seed_start + 100 * i for i in range(a.games)]
    with tempfile.TemporaryDirectory() as tmp, ThreadPoolExecutor(a.workers) as ex:
        futs = {}
        for f in factions:
            for who in ('shipped', name):
                pol = shipped(f) if who == 'shipped' else (RL / cdir / f'policy-{f}-s2.json').resolve()
                temp = json.loads(pol.read_text()).get('play', {}).get('temperature', 1.0)
                for arm in arms:
                    if cell(who, f, arm).exists():
                        continue
                    mm, waves, maps = ARMS[arm]
                    sub = Path(tmp) / f'{who}{f}{arm}'
                    sub.mkdir()
                    futs[who, f, arm] = [ex.submit(run_one, i, pol, f, 'hard', sub, seeds,
                                                   a.mode == 's', temp, 0, maps, waves, mm)
                                         for i in range(a.games)]
        for (who, f, arm), fs in futs.items():
            eps = [x.result() for x in fs]
            cell(who, f, arm).write_text(json.dumps(eps))
            print(who, f, arm, 'wave %.2f' % np.mean([e['waveReached'] for e in eps]),
                  'wins', sum(e['won'] for e in eps), flush=True)


def report(name, factions, arms, cell):
    print('avg wave shipped -> candidate (delta [95% CI]*, wins); * = CI excludes 0')
    for f in factions:
        gain, drop, loss = [], [], []
        print(f'\n{f}  (vs {shipped(f).name})')
        for arm in arms:
            s, c = (json.loads(cell(w, f, arm).read_text()) for w in ('shipped', name))
            sw, cw = ([e['waveReached'] for e in x] for x in (s, c))
            sv, cv = ([float(e['won']) for e in x] for x in (s, c))
            d, lo, hi, _ = paired_bootstrap_delta(cw, sw, samples=10000)
            glo = paired_bootstrap_delta(cw, sw, confidence=1 - 0.05 / 3, samples=10000)[1]
            _, wlo, whi, _ = paired_bootstrap_delta(cv, sv, samples=10000)
            print(f'  {arm:7s}{np.mean(sw):6.2f} -> {np.mean(cw):6.2f}  {d:+.2f} [{lo:+.2f}, {hi:+.2f}]'
                  f'{"*" if lo > 0 or hi < 0 else " "}  wins {sum(sv):.0f} -> {sum(cv):.0f}'
                  f'{"*" if wlo > 0 or whi < 0 else ""} of {len(s)}')
            if arm in GAIN_ARMS and glo > 0:
                gain.append(arm)
            if arm == 'std20' and (hi < 0 or whi < 0):
                drop.append(arm)
            if arm != 'std20' and hi < 0:
                loss.append(arm)
        verdict = 'KEEP' if not gain else 'ASK' if drop or loss else 'SHIP'
        print(f'  => {verdict}  gain: {gain or "-"}  drop: {drop + loss or "-"}')


if __name__ == '__main__':
    main()
