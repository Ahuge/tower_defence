"""Does the shaped return rank games the way we do (win > further wave)?

Plays the same policy under several reward settings (identical games, only
the reward differs) and reports, per setting: mean return of wins and
losses, rank correlation of return with wave reached, and how often a game
that got further scored a LOWER return than one that died earlier.
"""
import argparse
import sys
import tempfile
from concurrent.futures import ThreadPoolExecutor
from itertools import combinations
from pathlib import Path
from types import SimpleNamespace

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
from collect_dagger import FACTIONS  # noqa: E402
from train_mtppo import make_jobs, play  # noqa: E402

CONFIGS = {  # terminal, wave_late, life, gold
    'current': (1, 0.3, 0.5, 0.002), 'no gold': (1, 0.3, 0.5, 0.0),
    'win': (3, 0.3, 0.02, 0.0), 'win+gold': (3, 0.3, 0.02, 0.0005)}

ap = argparse.ArgumentParser(description=__doc__)
ap.add_argument('--policy', default='es2/models/flatall.json')
ap.add_argument('--games', type=int, default=24)
ap.add_argument('--workers', type=int, default=24)
a = ap.parse_args()
for name, (t, wl, life, gold) in CONFIGS.items():
    c = SimpleNamespace(terminal=t, wave_late=wl, life=life, gold=gold, seed=0,
                        factions=','.join(FACTIONS), n_std=a.games, n_rstd=0, n_end=a.games, n_rend=0)
    with tempfile.TemporaryDirectory(dir='/dev/shm') as tmp, ThreadPoolExecutor(a.workers) as ex:
        pol = Path(a.policy).resolve()
        games = [g for r in ex.map(lambda j: play(j, pol, c, tmp), make_jobs(9000, c)) for g in r]
    for mode in ('standard', 'endless'):
        bad = tot = 0
        w, l = [], []
        for f in FACTIONS:
            rows = [(g[3]['waveReached'] + g[3]['won'], sum(s['reward'] for s in g[4]), g[3]['won'])
                    for g in games if g[0] == f'{f}:{mode}']
            w += [r for _, r, won in rows if won]
            l += [r for _, r, won in rows if not won]
            for x, y in combinations(rows, 2):
                if abs(x[0] - y[0]) >= 3:
                    tot += 1
                    bad += (x[0] - y[0]) * (x[1] - y[1]) < 0
        print(f'{name:9s} {mode:8s} wins {len(w):3d} mean {np.mean(w) if w else float("nan"):6.2f} '
              f'(min {min(w) if w else float("nan"):6.2f}) | losses mean {np.mean(l):6.2f} '
              f'(max {max(l):6.2f}) | misordered pairs {100 * bad / tot:.1f}%', flush=True)
