"""Phase 3: PPO on all 11 factions at once, from the Phase 2 shared policy.

    python train_mtppo.py --init es2/models/flatall.json --run p3a --iters 150

Each iteration plays every faction in four settings (standard-30 and
endless-60, on the 8 fixed maps and on Random maps), normalises advantages
inside each (faction, mode) group and takes one PPO update with the exact
KL(pi || init) as an anchor. Terminal rewards are aligned: endless pays +1
for getting past wave 30, like a standard win (RL_ENDLESS_WIN_WAVE).

--cells adds games on chosen faction/map pairs (standard, --cell-waves long;
several lengths take turns), with their own advantage group per length. --loose names factions or faction/map pairs whose KL
anchor is multiplied by --loose-kl.

Every --eval-every iterations the policy is scored on the Phase 3 DEV seeds
with eval_gate2.py (greedy + sampled, all four settings) and kept as
es2/ppo/<run>/it<N>.json. Pick from those with the printed dev table; the
gate itself runs once on a different seed start. Resumes from last.pt.
"""
import argparse
import copy
import json
import os
import subprocess
import sys
import tempfile
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np
import torch

sys.path.insert(0, str(Path(__file__).resolve().parent))
from collect_dagger import FACTIONS, REPO, RL  # noqa: E402
from env import compute_gae  # noqa: E402
from eval_protocol import MAPS  # noqa: E402
from policy import load_any_policy  # noqa: E402
from train_ppo import (_split_grad_params, flatten,  # noqa: E402
                       normalize_advantages_by_group, ppo_update)

DEV_SEEDS = 1_080_031
SEED_BASE = 5_000_000  # training seeds; evaluation sets live below 2_000_000
CHUNK = 4              # games per runner process
ARMS = ['std30', 'end60', 'rstd30', 'rend60']


def export(policy, path):
    """export_json with 6-decimal weights (a third of the size to parse)."""
    policy.export_json(path)
    d = json.loads(Path(path).read_text(), parse_float=lambda x: round(float(x), 6))
    Path(path).write_text(json.dumps(d, separators=(',', ':')))


def make_jobs(it, a):
    """[(faction, setting, mode, map list, seeds)] for one iteration."""
    jobs, seed = [], SEED_BASE + a.seed * 50_000_000 + it * 10_000
    for f in a.factions.split(','):
        for name, mode, fixed, n in (('std', 'standard', True, a.n_std),
                                     ('rstd', 'standard', False, a.n_rstd),
                                     ('end', 'endless', True, a.n_end),
                                     ('rend', 'endless', False, a.n_rend)):
            for c in range(0, n, CHUNK):
                k = min(CHUNK, n - c)
                # offset by iteration so any per-iteration count covers all maps
                maps = [MAPS[(it * n + c + i) % len(MAPS)] for i in range(k)] if fixed else ['random']
                jobs.append((f, name, mode, maps, list(range(seed, seed + k))))
                seed += k
    for cell in filter(None, a.cells.split(',')):
        f, m = cell.split('/')
        lengths = a.cell_waves.split(',')
        for i, c in enumerate(range(0, a.n_cell, CHUNK)):
            k = min(CHUNK, a.n_cell - c)
            # offset by iteration so one chunk per iteration still covers every length
            waves = lengths[(it * -(-a.n_cell // CHUNK) + i) % len(lengths)]
            jobs.append((f, f'cell{waves}', 'standard', [m], list(range(seed, seed + k))))
            seed += k
    return jobs


def play(job, policy_json, a, tmp):
    f, name, mode, maps, seeds = job
    stem = f'{tmp}/{f}-{name}-{seeds[0]}'
    cmd = ['node', str(RL / 'run_episode.bundle.mjs'), '--policy', str(policy_json),
           '--faction', f, '--difficulty', 'hard', '--map', ','.join(maps),
           '--seeds', ','.join(map(str, seeds)), '--episodes', str(len(seeds)),
           '--out', stem + '.jsonl', '--summary', stem + '.json']
    if mode == 'endless':
        cmd += ['--match-mode', 'endless', '--max-waves', '60']
    env = dict(os.environ, RL_WAVE_COUNT=name.removeprefix('cell') if name.startswith('cell') else '30',
               RL_DISABLED_KINDS='sell',
               RL_POLICY_SEED=str(seeds[0] * 31 + 7), RL_ENDLESS_WIN_WAVE='30',
               RL_REWARD_TERMINAL=str(a.terminal), RL_REWARD_WAVE_LATE=str(a.wave_late),
               RL_REWARD_LATE_FROM='20', RL_REWARD_LIFE_PENALTY=str(a.life),
               RL_REWARD_GOLD_COEF=str(a.gold), RL_REWARD_BUILD_COEF='0', RL_REWARD_MAZE_COEF='0',
               RL_REWARD_EXPOSURE_COEF='0')
    res = subprocess.run(cmd, cwd=REPO, capture_output=True, text=True, env=env)
    if res.returncode:
        raise RuntimeError(f'{job}: {res.stderr[-1500:]}')
    eps = {}
    with open(stem + '.jsonl') as fh:
        for line in fh:
            r = json.loads(line)
            r['state'] = np.asarray(r['state'], dtype=np.float32)
            eps.setdefault(r['episode'], []).append(r)
    rows = json.loads(Path(stem + '.json').read_text())['episodes']
    os.unlink(stem + '.jsonl')
    # a game that ended before its first decision has no steps to learn from
    return [(f'{f}:{name if name.startswith("cell") else mode}', f, name, rows[i], eps[rows[i]['episode']])
            for i in range(len(rows)) if rows[i]['episode'] in eps]


def dev_eval(a, out, tag, log):
    """Score one snapshot on DEV seeds; return its table row vs the init."""
    names = [f'{a.init_name}', f'{a.run}-{tag}']
    for n, p in zip(names, (a.init, out / f'{tag}.json')):
        subprocess.run([sys.executable, str(RL / 'eval_gate2.py'), '--name', n, '--policy', str(p),
                        '--seed-start', str(a.dev_seeds), '--games', str(a.eval_games),
                        '--arms', ','.join(ARMS), '--workers', str(a.workers), '--factions', a.factions],
                       check=True, stdout=subprocess.DEVNULL)
    ev = RL / 'es2' / 'eval' / str(a.dev_seeds)
    res = {'tag': tag}
    for m in 'gs':
        for arm in ARMS:
            rel, wins = [], [0, 0]
            for f in a.factions.split(','):
                b, n = (json.loads((ev / f'{x}__{f}__{arm}__{m}.json').read_text()) for x in names)
                rel.append(np.mean([e['waveReached'] for e in n]) / np.mean([e['waveReached'] for e in b]))
                wins[0] += sum(e['won'] for e in b)
                wins[1] += sum(e['won'] for e in n)
            res[f'{arm}-{m}'] = [round(100 * float(np.mean(rel)), 1), *wins]
    res['mean'] = round(float(np.mean([v[0] for k, v in res.items() if '-' in k])), 2)
    with open(out / 'dev.jsonl', 'a') as fh:
        fh.write(json.dumps(res) + '\n')
    log('DEV ' + json.dumps(res))


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument('--init', default=str(RL / 'es2/models/flatall.json'))
    ap.add_argument('--run', required=True)
    ap.add_argument('--iters', type=int, default=150)
    ap.add_argument('--stop-at', type=int, default=None, help='end early; schedules still span --iters')
    ap.add_argument('--factions', default=','.join(FACTIONS))
    ap.add_argument('--n-std', type=int, default=8)
    ap.add_argument('--n-rstd', type=int, default=8)
    ap.add_argument('--n-end', type=int, default=8)
    ap.add_argument('--n-rend', type=int, default=4)
    ap.add_argument('--cells', default='', help='extra faction/map pairs, comma-separated')
    ap.add_argument('--n-cell', type=int, default=8, help='extra games per pair and iteration')
    ap.add_argument('--cell-waves', default='30', help='match lengths for --cells, e.g. 20,30')
    ap.add_argument('--loose', default='', help='factions or faction/map pairs with a weaker anchor')
    ap.add_argument('--loose-kl', type=float, default=0.2)
    ap.add_argument('--lr', type=float, default=1e-4)
    ap.add_argument('--lr-final', type=float, default=3e-5)
    ap.add_argument('--critic-lr', type=float, default=3e-4)
    ap.add_argument('--clip', type=float, default=0.2)
    ap.add_argument('--target-kl', type=float, default=0.01)
    ap.add_argument('--epochs', type=int, default=4)
    ap.add_argument('--minibatch', type=int, default=2048)
    ap.add_argument('--entropy', type=float, default=0.002)
    ap.add_argument('--kl-coef', type=float, default=0.03)
    ap.add_argument('--kl-final', type=float, default=0.01)
    ap.add_argument('--gamma', type=float, default=0.995)
    ap.add_argument('--lam', type=float, default=0.95)
    ap.add_argument('--critic-warmup', type=int, default=6)
    ap.add_argument('--terminal', type=float, default=1.0)
    ap.add_argument('--wave-late', type=float, default=0.3)
    ap.add_argument('--life', type=float, default=0.5, help='penalty per life lost')
    ap.add_argument('--gold', type=float, default=0.002, help='reward per gold earned')
    ap.add_argument('--eval-every', type=int, default=25)
    ap.add_argument('--eval-games', type=int, default=24)
    ap.add_argument('--dev-seeds', type=int, default=DEV_SEEDS)
    ap.add_argument('--workers', type=int, default=24)
    ap.add_argument('--seed', type=int, default=0)
    a = ap.parse_args()
    a.init = str(Path(a.init).resolve())
    a.init_name = Path(a.init).stem
    out = RL / 'es2' / 'ppo' / a.run
    out.mkdir(parents=True, exist_ok=True)

    def log(msg):
        line = time.strftime('%F %T ') + msg
        print(line, flush=True)
        with open(out / 'train.log', 'a') as fh:
            fh.write(line + '\n')

    torch.manual_seed(a.seed)
    dev = torch.device('cuda' if torch.cuda.is_available() else 'cpu')
    policy = load_any_policy(a.init).to(dev)
    base = copy.deepcopy(policy).eval().requires_grad_(False)
    actor, critic = _split_grad_params(policy)
    opt = torch.optim.AdamW([{'params': actor, 'lr': a.lr}, {'params': critic, 'lr': a.critic_lr}],
                            weight_decay=1e-4)
    start = 0
    if (out / 'last.pt').exists():
        ck = torch.load(out / 'last.pt', map_location=dev, weights_only=False)
        policy.load_state_dict(ck['policy'])
        opt.load_state_dict(ck['opt'])
        start = ck['it']
        # a stop between checkpoint and evaluation must not lose the evaluation
        if start and start % a.eval_every == 0 and f'it{start}"' not in (
                (out / 'dev.jsonl').read_text() if (out / 'dev.jsonl').exists() else ''):
            export(policy, out / f'it{start}.json')
            dev_eval(a, out, f'it{start}', log)
    log(f'start at {start} on {dev}: {vars(a)}')

    end = min(a.iters, a.stop_at or a.iters)
    for it in range(start + 1, end + 1):
        t0 = time.time()
        frac = (it - 1) / max(a.iters - 1, 1)
        kl_coef = a.kl_coef + (a.kl_final - a.kl_coef) * frac
        opt.param_groups[0]['lr'] = a.lr + (a.lr_final - a.lr) * frac
        with tempfile.TemporaryDirectory(dir='/dev/shm') as tmp, ThreadPoolExecutor(a.workers) as ex:
            export(policy, f'{tmp}/policy.json')
            # longest (endless) jobs first so the pool drains evenly
            jobs = sorted(make_jobs(it, a), key=lambda j: j[2] != 'endless')
            games = [g for r in ex.map(lambda j: play(j, f'{tmp}/policy.json', a, tmp), jobs) for g in r]
        t1 = time.time()
        episodes = [g[4] for g in games]
        compute_gae(episodes, gamma=a.gamma, lam=a.lam)
        batch = flatten(episodes, groups=[g[0] for g in games])
        loose = set(a.loose.split(','))
        batch['kl_weight'] = np.concatenate([np.full(
            len(g[4]), a.loose_kl if {g[1], f'{g[1]}/{g[3]["mapId"]}'} & loose else 1.0,
            dtype=np.float32) for g in games])
        var = float(1 - np.var(batch['returns'] - batch['old_values']) / np.var(batch['returns']))
        normalize_advantages_by_group(batch)
        warm = it <= a.critic_warmup
        upd = ppo_update(policy, opt, batch, dev, a.clip, 10 if warm else a.epochs, a.minibatch,
                         a.entropy, 0.5, target_kl=a.target_kl, critic_only=warm,
                         base_policy=None if warm else base, base_kl_coef=kl_coef)
        rec = {'it': it, 'steps': len(batch['returns']), 'explained_var': round(var, 3),
               'play_s': round(t1 - t0), 'total_s': round(time.time() - t0),
               **{k: round(v, 5) for k, v in upd.items()}}
        for s in ('std', 'rstd', 'end', 'rend', *(f'cell{w}' for w in a.cell_waves.split(','))):
            rows = [g[3] for g in games if g[2] == s]
            if rows:
                rec[s] = [round(float(np.mean([r['waveReached'] for r in rows])), 2),
                          round(float(np.mean([r['won'] for r in rows])), 3)]
        rec['wave'] = {f: round(float(np.mean([g[3]['waveReached'] for g in games if g[1] == f])), 1)
                       for f in a.factions.split(',')}
        cells = {}
        for g in games:
            if g[2].startswith('cell'):
                key = f'{g[1]}/{g[3]["mapId"]}' + ('' if a.cell_waves == '30' else f'/{g[2][4:]}w')
                cells.setdefault(key, []).append(g[3]['waveReached'])
        if cells:
            rec['cells'] = {k: round(float(np.mean(v)), 1) for k, v in cells.items()}
        log(json.dumps(rec))
        if not all(torch.isfinite(p).all() for p in policy.parameters()):
            raise RuntimeError('non-finite weights')
        torch.save({'policy': policy.state_dict(), 'opt': opt.state_dict(), 'it': it}, out / 'last.tmp')
        (out / 'last.tmp').rename(out / 'last.pt')
        if it % a.eval_every == 0 or it == end:
            export(policy, out / f'it{it}.json')
            dev_eval(a, out, f'it{it}', log)
    log(f'STOPPED AT {end}' if end < a.iters else 'TRAINING DONE')


if __name__ == '__main__':
    main()
