"""Summarise schema-2 rollout trajectories: kind mix and per-head choices.

The policy collapse seen on weak factions (98-99% of builds picking the
cheapest tower while upgrades rise) is invisible in the scalar reward and
kind-mix logs alone. This prints the chosen-index distribution and entropy
for every factorized head so collapse shows up directly.

Usage:
    python3 ml/desktop/rl/analyze_structured_rollouts.py \
        ml/desktop/rl/traj-s2-cypherpunk-g30sel/iter100.jsonl [...]
"""
import collections
import json
import math
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from env import ACTION_KINDS, STRUCTURED_HEAD_NAMES  # noqa: E402


def entropy(counts):
    total = sum(counts.values())
    if total <= 0:
        return 0.0
    return -sum((c / total) * math.log(c / total) for c in counts.values() if c > 0)


def summarize(path):
    kinds = collections.Counter()
    heads = [collections.Counter() for _ in STRUCTURED_HEAD_NAMES]
    n = 0
    waves = []
    for line in open(path):
        line = line.strip()
        if not line:
            continue
        row = json.loads(line)
        h = row.get('heads')
        if not h:
            continue
        n += 1
        kinds[h[0]] += 1
        for j, v in enumerate(h):
            if v >= 0:
                heads[j][v] += 1
        if 'wave' in row:
            waves.append(row['wave'])
    if n == 0:
        print(f'{path}: no structured steps')
        return
    mix = ' '.join(f'{ACTION_KINDS[k]}={kinds[k] / n:.3f}'
                   for k in sorted(kinds) if 0 <= k < len(ACTION_KINDS))
    print(f'=== {path}  steps={n}  {mix}')
    for j, name in enumerate(STRUCTURED_HEAD_NAMES):
        c = heads[j]
        if not c:
            continue
        top = c.most_common(4)
        total = sum(c.values())
        top_text = ' '.join(f'{i}:{v / total:.3f}' for i, v in top)
        print(f'  {name:15s} used={total:6d} ent={entropy(c):.3f} top={top_text}')
    if waves:
        waves_sorted = sorted(waves)
        print(f'  step_wave min/median/max: {waves_sorted[0]}/'
              f'{waves_sorted[len(waves_sorted) // 2]}/{waves_sorted[-1]}')


def main():
    if len(sys.argv) < 2:
        raise SystemExit(__doc__)
    for arg in sys.argv[1:]:
        p = Path(arg)
        if p.is_dir():
            for f in sorted(p.glob('*.jsonl')):
                summarize(f)
        else:
            summarize(p)


if __name__ == '__main__':
    main()
