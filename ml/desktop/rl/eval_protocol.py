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
"""

import argparse
import json
import subprocess
import tempfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

RL_DIR = Path(__file__).resolve().parent
REPO = RL_DIR.parents[2]
MAPS = ['crossroads', 'fortress', 'gauntlet', 'islands',
        'plains', 'serpentine', 'siege', 'spiral']
EVAL_SEEDS = list(range(100, 2600, 100))


def run_one(i, policy, faction, difficulty, tmp, seeds=EVAL_SEEDS):
    m, seed = MAPS[i % len(MAPS)], seeds[i % len(seeds)]
    traj, summ = Path(tmp) / f'ep{i}.jsonl', Path(tmp) / f'ep{i}.json'
    cmd = ['node', str(RL_DIR / 'run_episode.bundle.mjs'), '--policy', str(policy),
           '--faction', faction, '--difficulty', difficulty, '--map', m,
           '--seeds', str(seed), '--episodes', '1', '--deterministic',
           '--out', str(traj), '--summary', str(summ)]
    res = subprocess.run(cmd, cwd=REPO, capture_output=True, text=True)
    if res.returncode != 0:
        raise RuntimeError(f'episode {i} ({m}, {seed}) failed:\n{res.stderr[-2000:]}')
    ep = json.loads(summ.read_text())['episodes'][0]
    steps = [json.loads(l) for l in traj.read_text().splitlines() if l.strip()]
    kinds = {}
    for s in steps:
        k = s['heads'][0] if 'heads' in s else s['action']
        kinds[k] = kinds.get(k, 0) + 1
    return {'ep': i, 'mapId': m, 'seed': seed, 'won': ep['won'],
            'waveReached': ep['waveReached'], 'totalReward': ep['total_reward'],
            'steps': ep['steps'], 'downgradedActions': ep.get('downgradedActions', 0),
            'kinds': kinds}


def evaluate(policy, faction, episodes=80, difficulty='hard', workers=14, seeds=EVAL_SEEDS):
    """Run the protocol and return the results dict (see module doc)."""
    policy = Path(policy).resolve()
    with tempfile.TemporaryDirectory() as tmp, ThreadPoolExecutor(workers) as ex:
        eps = list(ex.map(lambda i: run_one(i, policy, faction, difficulty, tmp, seeds),
                          range(episodes)))
    n = len(eps)
    wins = sum(e['won'] for e in eps)
    per_map = {}
    for m in MAPS:
        me = [e for e in eps if e['mapId'] == m]
        if me:
            per_map[m] = f"{sum(e['won'] for e in me)}/{len(me)}"
    return {
        'policy': str(policy), 'faction': faction,
        'difficulty': difficulty, 'episodes': n, 'deterministic': True,
        'wins': wins, 'win_rate': wins / n,
        'avg_wave': sum(e['waveReached'] for e in eps) / n,
        'mean_reward': sum(e['totalReward'] for e in eps) / n,
        'mean_episode_length': sum(e['steps'] for e in eps) / n,
        'downgraded_actions': sum(e['downgradedActions'] for e in eps),
        'per_map': per_map,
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
    p.add_argument('--seed-start', type=int, default=100,
                   help='first of 25 seeds (step 100); default 100 is the baseline '
                        'protocol, anything else is a fresh held-out seed set')
    args = p.parse_args()
    seeds = list(range(args.seed_start, args.seed_start + 2500, 100))
    out = evaluate(args.policy, args.faction, args.episodes, args.difficulty,
                   args.workers, seeds)
    out['seeds'] = seeds
    out['policy'] = str(args.policy)
    if args.out:
        Path(args.out).write_text(json.dumps(out, indent=2))
    print(json.dumps({k: v for k, v in out.items() if k != 'episodes_detail'}, indent=2))


if __name__ == '__main__':
    main()
