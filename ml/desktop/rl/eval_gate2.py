"""Paired multi-faction evaluation of one or more policies (plan Gates 2-4).

    python eval_gate2.py --name r0 --policy es2/models/r0.json --seed-start 860003
    python eval_gate2.py --name teacher --policy teacher ...      # specialists
    python eval_gate2.py --report teacher,shared_big,r0 --seed-start 860003

Arms: std30 / end60 on the 8 standard maps and rstd / rend on Random maps,
each greedy (g) or sampled at T=1 (s). Results cache in es2/eval/. sell is
disabled for every policy, as in the shipped bots.
"""
import argparse
import json
import os
import sys
from concurrent.futures import ThreadPoolExecutor
import tempfile
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
from collect_dagger import FACTIONS, RL, TEACHERS  # noqa: E402
from eval_protocol import MAPS, paired_bootstrap_delta, run_one  # noqa: E402

ARMS = {'std30': ('standard', 30, MAPS), 'end60': ('endless', 60, MAPS),
        'rstd30': ('standard', 30, ['random']), 'rend60': ('endless', 60, ['random'])}


def path(name, f, arm, mode, start):
    return RL / 'es2' / 'eval' / str(start) / f'{name}__{f}__{arm}__{mode}.json'


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument('--name')
    ap.add_argument('--policy')
    ap.add_argument('--report')
    ap.add_argument('--seed-start', type=int, required=True)
    ap.add_argument('--games', type=int, default=40)
    ap.add_argument('--arms', default='std30,end60')
    ap.add_argument('--modes', default='g,s')
    ap.add_argument('--factions', default=','.join(FACTIONS))
    ap.add_argument('--workers', type=int, default=20)
    a = ap.parse_args()
    factions, arms, modes = a.factions.split(','), a.arms.split(','), a.modes.split(',')
    if a.report:
        return report(a, factions, arms, modes)
    os.environ['RL_DISABLED_KINDS'] = 'sell'
    seeds = [a.seed_start + 100 * i for i in range(a.games)]
    todo = [(f, arm, m) for f in factions for arm in arms for m in modes
            if not path(a.name, f, arm, m, a.seed_start).exists()]
    with tempfile.TemporaryDirectory() as tmp, ThreadPoolExecutor(a.workers) as ex:
        futs = {}
        for f, arm, m in todo:
            mm, waves, maps = ARMS[arm]
            pol = (RL / TEACHERS[f]) if a.policy == 'teacher' else Path(a.policy).resolve()
            sub = Path(tmp) / f'{f}{arm}{m}'
            sub.mkdir()
            futs[(f, arm, m)] = [ex.submit(run_one, i, pol, f, 'hard', sub, seeds, m == 's',
                                           1.0, 0, maps, waves, mm) for i in range(a.games)]
        for (f, arm, m), fs in futs.items():
            eps = [x.result() for x in fs]
            p = path(a.name, f, arm, m, a.seed_start)
            p.parent.mkdir(parents=True, exist_ok=True)
            p.write_text(json.dumps(eps))
            print(a.name, f, arm, m, 'wave %.2f' % np.mean([e['waveReached'] for e in eps]),
                  'wins', sum(e['won'] for e in eps), flush=True)


def report(a, factions, arms, modes):
    names = a.report.split(',')
    base = names[0]
    for arm in arms:
        for m in modes:
            print(f'\n{arm} {"greedy" if m == "g" else "sampled"}: avg wave (wins); '
                  f'delta vs {base}, * = 95% CI excludes 0')
            print('%-11s' % 'faction' + ''.join('%24s' % n for n in names))
            rel = {n: [] for n in names}
            for f in factions:
                try:
                    d = {n: json.loads(path(n, f, arm, m, a.seed_start).read_text()) for n in names}
                except FileNotFoundError:
                    continue
                row, bw = '%-11s' % f, [e['waveReached'] for e in d[base]]
                for n in names:
                    w = [e['waveReached'] for e in d[n]]
                    dl, lo, hi, _ = paired_bootstrap_delta(w, bw)
                    rel[n].append(np.mean(w) / np.mean(bw))
                    star = '*' if lo > 0 or hi < 0 else ''
                    row += '%24s' % (f'{np.mean(w):.1f} ({sum(e["won"] for e in d[n])})'
                                     + ('' if n == base else f' {dl:+.1f}{star}'))
                print(row)
            print('%-11s' % 'mean ratio' + ''.join('%24s' % f'{100 * np.mean(rel[n]):.1f}%'
                                                   for n in names if rel[n]))


if __name__ == '__main__':
    main()
