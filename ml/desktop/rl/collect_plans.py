"""Collect labelled games on the losing faction+map cells that have a plan.

Every decision is labelled by the cell's searched plan (one-hot, see
plan_teacher.mts); from the plan's handover wave on, by --teacher (soft).

    python collect_plans.py --driver plan --teacher T.json --out es2/data/plan0 --seed-base 2_300_000
    python collect_plans.py --driver student.json ...   # states the student visits

Writes the same .npz shards as collect_dagger.py, one per runner process,
named <faction>-<map>-*.npz so train_dagger.py can balance cells.
"""
import argparse
import json
import os
import subprocess
import tempfile
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np

from collect_dagger import CHUNK, REPO, RL, convert, plan_wins


def run_job(job, a):
    cell, waves, seed0 = job
    faction, map_id = cell['faction'], cell['mapId']
    out = Path(a.out) / f'{faction}-{map_id}-w{waves}-{seed0}.npz'
    if out.exists():
        return None
    plan_drives = a.driver == 'plan'
    with tempfile.TemporaryDirectory(dir='/dev/shm') as tmp:
        plan = Path(tmp) / 'plan.json'
        g = dict(cell['genome'])
        g['handover'] = min(g['handover'], cell.get('handover30', 99) if waves > 20 else 99)
        plan.write_text(json.dumps({'genome': g}))
        cmd = ['node', str(RL / 'run_episode.bundle.mjs'),
               '--policy', str(Path(a.teacher if plan_drives else a.driver).resolve()),
               '--teacher', str(Path(a.teacher).resolve()), '--plan', str(plan),
               '--record-state-version', '9', '--soft-targets',
               '--faction', faction, '--difficulty', 'hard', '--map', map_id,
               '--seeds', ','.join(str(seed0 + i) for i in range(CHUNK)), '--episodes', str(CHUNK),
               '--out', f'{tmp}/t.jsonl', '--summary', f'{tmp}/s.json']
        if plan_drives:
            cmd.append('--plan-acts')
        env = dict(os.environ, RL_WAVE_COUNT=str(waves), RL_DISABLED_KINDS='sell',
                   RL_TEMPERATURE=str(a.temperature), RL_POLICY_SEED=str(seed0 * 31 + 7))
        r = subprocess.run(cmd, cwd=REPO, capture_output=True, text=True, env=env)
        if r.returncode:
            raise RuntimeError(f'{faction}/{map_id}: {r.stderr[-1500:]}')
        data = convert(f'{tmp}/t.jsonl', faction, 'std', 0.99)
        eps = json.loads(Path(f'{tmp}/s.json').read_text())['episodes']
    part = out.with_suffix('.part.npz')
    np.savez_compressed(part, **data)
    part.rename(out)
    return (faction, map_id, waves), len(data['ret']), [(e['won'], e['waveReached']) for e in eps]


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument('--driver', required=True, help='"plan" or a student policy JSON')
    ap.add_argument('--teacher', required=True, help='labels moves after the handover wave')
    ap.add_argument('--plans', default=str(RL / 'es2/plans'))
    ap.add_argument('--out', required=True)
    ap.add_argument('--games20', type=int, default=32, help='20-wave games per cell')
    ap.add_argument('--games30', type=int, default=16, help='30-wave games per cell')
    ap.add_argument('--min-wins', type=int, default=8, help='skip plans that won fewer of 24')
    ap.add_argument('--seed-base', type=int, required=True)
    ap.add_argument('--temperature', type=float, default=0.7)
    ap.add_argument('--workers', type=int, default=24)
    a = ap.parse_args()
    if not 2_000_000 <= a.seed_base < 2_900_000:
        ap.error('seed base must be in 2_000_000..2_899_999')
    Path(a.out).mkdir(parents=True, exist_ok=True)
    cells = [json.loads(p.read_text()) for p in sorted(Path(a.plans).glob('*.json'))]
    cells = [c for c in cells if plan_wins(c) >= a.min_wins]
    jobs = []
    for ci, c in enumerate(cells):
        seed = a.seed_base + 1000 * ci
        for waves, n in ((20, a.games20), (30, a.games30)):
            for _ in range(n // CHUNK):
                jobs.append((c, waves, seed))
                seed += CHUNK
    t0, res, steps = time.time(), {}, 0
    with ThreadPoolExecutor(a.workers) as ex:
        for r in ex.map(lambda j: run_job(j, a), jobs):
            if r:
                res.setdefault(r[0], []).extend(r[2])
                steps += r[1]
    for k, e in sorted(res.items()):
        print(f'{k[0]}/{k[1]} {k[2]}w: {sum(w for w, _ in e)}/{len(e)} wins, wave {np.mean([x for _, x in e]):.1f}')
    print(f'{len(cells)} cells, {steps} steps, {time.time() - t0:.0f}s')


if __name__ == '__main__':
    main()
