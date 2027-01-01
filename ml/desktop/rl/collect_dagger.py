"""Collect specialist-labelled state-v9 games for entity_set_v2 distillation.

Every decision of every game is labelled by that faction's specialist
teacher (full masked 10-head distributions plus its greedy action). The
driver decides who plays:

  round 0:  --driver teacher        (behaviour cloning data)
  DAgger:   --driver student.json   (states the student actually visits)

    python collect_dagger.py --driver teacher --out es2/data/r0 --workers 14

Per faction this plays std30, endless60, and both again on Random maps,
half greedy / half sampled, and writes one compressed .npz per runner job.
Training seeds live in 2_000_000+; no evaluation set uses that range.
"""
import argparse
import json
import os
import subprocess
import sys
import tempfile
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
from distill_shared import returns_for  # noqa: E402
from env import STRUCTURED_STATE_DIM_V9  # noqa: E402
from eval_protocol import MAPS  # noqa: E402

RL = Path(__file__).resolve().parent
REPO = RL.parents[2]
TEACHERS = {
    'arcane': 'policy-s2-arcane-v2w30-best.json',
    'mechanical': 'policy-s2-mechanical-v2w30-best.json',
    'nature': 'policy-s2-nature-v2w25-best.json',
    'void': 'policy-s2-void-g30sel-best.json',
    'military': 'policy-s2-military-g30sel-best.json',
    'aliens': 'policy-s2-aliens-v2w25-best.json',
    'cypherpunk': 'policy-s2-cypherpunk-v2w30-best.json',
    'infernal': 'policy-s2-infernal-v2w25-best.json',
    'celestial': 'policy-s2-celestial-v2w25-best.json',
    'psionic': 'policy-s2-psionic-v2w25-best.json',
    'harmonic': 'policy-s2-harmonic-g30sel-best.json',
}
FACTIONS = list(TEACHERS)
# (name, match mode, maps, share of the per-faction games)
SETTINGS = [('std', 'standard', 'all', 1 / 3), ('end', 'endless', 'all', 1 / 3),
            ('rstd', 'standard', 'random', 1 / 6), ('rend', 'endless', 'random', 1 / 6)]
CHUNK = 8  # games per runner process; 8 covers each standard map once
SOFT = {'kind': (7,), 'buildTower': (8,), 'buildZone': (8, 12), 'upgradeTarget': (32,),
        'branch': (32, 4), 'sellTarget': (32,), 'send': (8,), 'frontierBuy': (2,),
        'manageTarget': (8,), 'manageAction': (8, 3)}
SOFT_MASKS = {'buildZoneMasks': (8, 12), 'branchMasks': (32, 4), 'manageActionMasks': (8, 3)}


def _fill(rows, shape, dtype):
    """Stack possibly-empty (illegal parent) lists into a zero-padded array."""
    out = np.zeros((len(rows), *shape), dtype=dtype)
    for i, r in enumerate(rows):
        if len(shape) == 1:
            if r:
                out[i, :len(r)] = r
        else:
            for j, c in enumerate(r):
                if c:
                    out[i, j, :len(c)] = c
    return out


def convert(traj, faction, setting, gamma):
    eps, cur = [], []
    for line in open(traj):
        r = json.loads(line)
        if cur and r['episode'] != cur[-1]['episode']:
            eps.append(cur)
            cur = []
        cur.append(r)
    if cur:
        eps.append(cur)
    rows = [r for ep in eps for r in ep]
    out = {
        'state': np.array([r['state'] for r in rows], dtype=np.float16),
        'mask': np.array([r['mask'] for r in rows], dtype=np.uint8),
        'heads': np.array([r['heads'] for r in rows], dtype=np.int8),
        'ret': np.array([x for ep in eps for x in returns_for(ep, gamma)], dtype=np.float32),
        'ep': np.array([i for i, ep in enumerate(eps) for _ in ep], dtype=np.int32),
        'faction': np.full(len(rows), FACTIONS.index(faction), dtype=np.int8),
        'setting': np.full(len(rows), [s[0] for s in SETTINGS].index(setting), dtype=np.int8),
    }
    assert out['state'].shape[1] == STRUCTURED_STATE_DIM_V9, out['state'].shape
    for k, shape in SOFT.items():
        out['q_' + k] = _fill([r['soft'][k] for r in rows], shape, np.float16)
    for k, shape in SOFT_MASKS.items():
        out['m_' + k] = _fill([r['soft'][k] for r in rows], shape, np.uint8)
    return out


def plan_wins(cell):
    """Best score over the match lengths a plan was tested at (replay_plans.py)."""
    return max(cell['wins'], cell.get('wins20', 0))


def planned_cells(plans, min_wins=8):
    cells = [json.loads(p.read_text()) for p in Path(plans).glob('*.json')]
    return {(c['faction'], c['mapId']) for c in cells if plan_wins(c) >= min_wins}


def run_job(job, a):
    faction, name, mode, maps, greedy, seed0, n = job
    out = Path(a.out) / f'{faction}-{name}-{"g" if greedy else "s"}-{seed0}.npz'
    if out.exists():
        return job, None
    teacher = Path(a.teacher).resolve() if a.teacher else RL / TEACHERS[faction]
    if maps == 'all' and a.skip_plans:
        # a plan labels these cells; the teacher's losing play there would contradict it
        maps = ','.join(m for m in MAPS if (faction, m) not in planned_cells(a.skip_plans))
    driver = teacher if a.driver == 'teacher' else Path(a.driver).resolve()
    with tempfile.TemporaryDirectory(dir=a.tmp) as tmp:
        traj, summ = f'{tmp}/t.jsonl', f'{tmp}/s.json'
        cmd = ['node', str(RL / 'run_episode.bundle.mjs'), '--policy', str(driver),
               '--teacher', str(teacher), '--record-state-version', '9', '--soft-targets',
               '--faction', faction, '--difficulty', 'hard', '--map', maps,
               '--seeds', ','.join(str(seed0 + i) for i in range(n)), '--episodes', str(n),
               '--out', traj, '--summary', summ]
        if mode == 'endless':
            cmd += ['--match-mode', 'endless', '--max-waves', '60']
        if greedy:
            cmd.append('--deterministic')
        env = dict(os.environ, RL_WAVE_COUNT='30', RL_DISABLED_KINDS='sell',
                   RL_TEMPERATURE=str(a.temperature), RL_POLICY_SEED=str(seed0 * 31 + 7))
        res = subprocess.run(cmd, cwd=REPO, capture_output=True, text=True, env=env)
        if res.returncode:
            raise RuntimeError(f'{job}: {res.stderr[-1500:]}')
        data = convert(traj, faction, name, a.gamma)
        eps = json.load(open(summ))['episodes']
    part = out.with_suffix('.part.npz')
    np.savez_compressed(part, **data)
    part.rename(out)
    return job, (len(data['ret']), sum(e['waveReached'] for e in eps) / len(eps))


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument('--driver', required=True, help='"teacher" or a student policy JSON')
    ap.add_argument('--out', required=True)
    ap.add_argument('--teacher', default=None, help='one teacher for every faction (default: specialists)')
    ap.add_argument('--skip-plans', default=None, help='plans directory: leave its winning cells out')
    ap.add_argument('--games', type=int, default=144, help='games per faction')
    ap.add_argument('--factions', default=','.join(FACTIONS))
    ap.add_argument('--seed-base', type=int, required=True, help='2_000_000 or above')
    ap.add_argument('--temperature', type=float, default=0.7)
    ap.add_argument('--gamma', type=float, default=0.99)
    ap.add_argument('--workers', type=int, default=14)
    ap.add_argument('--tmp', default=None)
    a = ap.parse_args()
    if a.seed_base < 2_000_000:
        ap.error('training seeds must stay at 2_000_000+ (evaluation sets live below)')
    Path(a.out).mkdir(parents=True, exist_ok=True)
    jobs = []
    for fi, f in enumerate(a.factions.split(',')):
        seed = a.seed_base + 10_000 * FACTIONS.index(f)
        for name, mode, maps, share in SETTINGS:
            for c in range(max(1, round(a.games * share / CHUNK))):
                jobs.append((f, name, mode, maps, c % 2 == 0, seed, CHUNK))
                seed += CHUNK
    jobs.sort(key=lambda j: j[5] % 10_000)  # interleave factions
    t0, steps, waves = time.time(), {}, {}
    with ThreadPoolExecutor(a.workers) as ex:
        futs = [ex.submit(run_job, j, a) for j in jobs]
        for i, fu in enumerate(as_completed(futs), 1):
            job, r = fu.result()
            if r:
                steps[job[0]] = steps.get(job[0], 0) + r[0]
                waves.setdefault((job[0], job[1]), []).append(r[1])
            if i % 20 == 0 or i == len(jobs):
                print(f'{i}/{len(jobs)} jobs, {sum(steps.values())} steps, {time.time() - t0:.0f}s',
                      flush=True)
    for f in a.factions.split(','):
        print(f, steps.get(f, 0), {s[0]: round(float(np.mean(waves[(f, s[0])])), 1)
                                   for s in SETTINGS if (f, s[0]) in waves}, flush=True)


if __name__ == '__main__':
    main()
