"""Baseline-protocol evaluation for RL policies of either schema.

Reproduces the protocol of baseline-<faction>-schema1.json exactly:
episode i plays map MAPS[i % 8] (alphabetical) on seed EVAL_SEEDS[i % 25]
(100..2500), hard, deterministic. One runner process per episode, run in
parallel, so the per-episode (map, seed) pairing never depends on how work
is split across workers.

Usage:
    python ml/desktop/rl/eval_protocol.py --policy P.json --faction arcane \\
        --episodes 80 --out ml/desktop/rl/eval-s2-arcane.json
Env vars (RL_DISABLED_KINDS, RL_REWARD_*) pass through to the runner.

--stochastic plays sampled actions instead of argmax (optionally at
--temperature T) from a private policy RNG seeded per (repeat, episode),
so the game's own seeded randomness is unchanged and --repeats R replays
the same 80 (map, seed) games R times with fresh action samples. That
is a legitimate live-game policy (no hindsight selection), unlike
best-of-N.
"""

import argparse
import json
import math
import os
import statistics
import subprocess
import tempfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

RL_DIR = Path(__file__).resolve().parent
REPO = RL_DIR.parents[2]
MAPS = ['crossroads', 'fortress', 'gauntlet', 'islands',
        'plains', 'serpentine', 'siege', 'spiral']
EVAL_SEEDS = list(range(100, 2600, 100))


def run_one(i, policy, faction, difficulty, tmp, seeds=EVAL_SEEDS,
            stochastic=False, temperature=1.0, repeat=0, maps=MAPS, waves=20,
            match_mode='standard'):
    m, seed = maps[i % len(maps)], seeds[i % len(seeds)]
    tag = f'r{repeat}ep{i}'
    traj, summ = Path(tmp) / f'{tag}.jsonl', Path(tmp) / f'{tag}.json'
    cmd = ['node', str(RL_DIR / 'run_episode.bundle.mjs'), '--policy', str(policy),
           '--faction', faction, '--difficulty', difficulty, '--map', m,
           '--seeds', str(seed), '--episodes', '1',
           '--out', str(traj), '--summary', str(summ)]
    if match_mode == 'endless':
        cmd += ['--match-mode', 'endless', '--max-waves', str(waves)]
    env = dict(os.environ)
    env['RL_WAVE_COUNT'] = str(waves)
    if stochastic:
        env['RL_TEMPERATURE'] = str(temperature)
        env['RL_POLICY_SEED'] = str(1_000_003 * (repeat + 1) + 7919 * i)
    else:
        cmd.append('--deterministic')
    res = subprocess.run(cmd, cwd=REPO, capture_output=True, text=True, env=env)
    if res.returncode != 0:
        raise RuntimeError(f'episode {i} ({m}, {seed}) failed:\n{res.stderr[-2000:]}')
    ep = json.loads(summ.read_text())['episodes'][0]
    steps = [json.loads(l) for l in traj.read_text().splitlines() if l.strip()]
    kinds = {}
    for s in steps:
        k = s['heads'][0] if 'heads' in s else s['action']
        kinds[k] = kinds.get(k, 0) + 1
    return {'ep': i, 'repeat': repeat, 'mapId': m, 'seed': seed, 'won': ep['won'],
            'waveReached': ep['waveReached'], 'totalReward': ep['total_reward'],
            'steps': ep['steps'], 'downgradedActions': ep.get('downgradedActions', 0),
            'kinds': kinds}


def evaluate(policy, faction, episodes=80, difficulty='hard', workers=14, seeds=EVAL_SEEDS,
             stochastic=False, temperature=1.0, repeats=1, maps=MAPS, waves=20,
             match_mode='standard'):
    """Run the protocol and return the results dict (see module doc)."""
    if repeats > 1 and not stochastic:
        raise ValueError('repeats > 1 only makes sense with stochastic play')
    policy = Path(policy).resolve()
    jobs = [(r, i) for r in range(repeats) for i in range(episodes)]
    with tempfile.TemporaryDirectory() as tmp, ThreadPoolExecutor(workers) as ex:
        eps = list(ex.map(lambda ri: run_one(ri[1], policy, faction, difficulty, tmp, seeds,
                                             stochastic, temperature, ri[0], maps, waves,
                                             match_mode),
                         jobs))
    n = len(eps)
    wins = sum(e['won'] for e in eps)
    per_repeat = [sum(e['won'] for e in eps if e['repeat'] == r) for r in range(repeats)]
    p = wins / n
    per_map = {}
    per_map_waves = {}
    for m in maps:
        me = [e for e in eps if e['mapId'] == m]
        if me:
            per_map[m] = f"{sum(e['won'] for e in me)}/{len(me)}"
            per_map_waves[m] = sum(e['waveReached'] for e in me) / len(me)
    waves_reached = [e['waveReached'] for e in eps]
    return {
        'policy': str(policy), 'faction': faction,
        'difficulty': difficulty, 'match_mode': match_mode,
        'episodes': n, 'deterministic': not stochastic,
        'temperature': temperature if stochastic else None, 'repeats': repeats,
        'maps': list(maps), 'waves': waves,
        'wins': wins, 'win_rate': p, 'win_rate_stderr': math.sqrt(p * (1 - p) / n),
        'wins_per_repeat': per_repeat,
        'avg_wave': sum(waves_reached) / n,
        'median_wave': float(statistics.median(waves_reached)),
        'max_wave': max(waves_reached) if waves_reached else 0,
        'mean_reward': sum(e['totalReward'] for e in eps) / n,
        'mean_episode_length': sum(e['steps'] for e in eps) / n,
        'downgraded_actions': sum(e['downgradedActions'] for e in eps),
        'per_map': per_map,
        'per_map_waves': per_map_waves,
        'episodes_detail': eps,
    }


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--policy', required=True)
    p.add_argument('--faction', required=True)
    p.add_argument('--episodes', type=int, default=80)
    p.add_argument('--difficulty', default='hard')
    p.add_argument('--workers', type=int, default=14)
    p.add_argument('--out', default=None)
    p.add_argument('--stochastic', action='store_true', help='sample actions instead of argmax')
    p.add_argument('--temperature', type=float, default=1.0)
    p.add_argument('--repeats', type=int, default=1,
                   help='replay the episode set this many times (stochastic only)')
    p.add_argument('--seed-start', type=int, default=100,
                   help='first of 25 seeds (step 100); default 100 is the baseline '
                        'protocol, anything else is a fresh held-out seed set')
    p.add_argument('--n-seeds', type=int, default=25,
                   help='number of seeds (step 100); raise it with --maps random so '
                        'every episode gets its own procedural map')
    p.add_argument('--maps', default=None,
                   help='comma-separated map ids instead of the 8 standard maps '
                        '(e.g. "random": the procedural map, generated from each seed)')
    p.add_argument('--waves', type=int, default=20,
                   help='waves per match (20 = the scored length; more = survival). '
                        'For --match-mode endless this is the simulation cap.')
    p.add_argument('--match-mode', default='standard', choices=['standard', 'endless'],
                   help='standard fixed-wave match or endless scaling waves')
    args = p.parse_args()
    seeds = list(range(args.seed_start, args.seed_start + 100 * args.n_seeds, 100))
    maps = args.maps.split(',') if args.maps else MAPS
    out = evaluate(args.policy, args.faction, args.episodes, args.difficulty,
                   args.workers, seeds, args.stochastic, args.temperature, args.repeats,
                   maps, args.waves, args.match_mode)
    out['seeds'] = seeds
    out['policy'] = str(args.policy)
    if args.out:
        Path(args.out).write_text(json.dumps(out, indent=2))
    print(json.dumps({k: v for k, v in out.items() if k != 'episodes_detail'}, indent=2))


if __name__ == '__main__':
    main()
