"""Pack capture_mazes.mts outputs into maze-viewer/mazes.json.

Keeps every standard run, the deepest survival and endless run per
(faction, map), and a summary row for every run. Towers become
[col, row, towerTypeIndex, level]; paths keep their [col, row] points.

Usage: python ml/desktop/rl/build_maze_data.py
"""
import glob
import json
from pathlib import Path

RL = Path(__file__).resolve().parent
runs = [json.load(open(f)) for f in sorted(glob.glob(str(RL / 'mazes' / '*.json')))]
if not runs:
    raise SystemExit('no captures in ml/desktop/rl/mazes/')

summary = [{'faction': r['faction'], 'map': r['map'], 'seed': r['seed'], 'mode': r['mode'],
            'outcome': r['outcome'], 'wave': r['waveReached'],
            'towers': len(r['snapshots'][-1]['towers']) if r['snapshots'] else 0}
           for r in runs]

keep = {}
for r in runs:
    key = (r['faction'], r['map'], r['mode'])
    best = keep.get(key)
    if r['mode'] == 'standard':
        if best is None or r['seed'] < best['seed']:
            keep[key] = r
    elif best is None or r['waveReached'] > best['waveReached']:
        keep[key] = r

towers = {}
packed = []
for (faction, m, mode), r in sorted(keep.items()):
    for tid, info in r['towerInfo'].items():
        towers.setdefault(tid, {'name': info['name'], 'cost': info['cost'], 'faction': faction})
    tids = list(towers)
    snaps = [{'w': s['wave'], 'l': s['lives'], 'g': s['budget'],
              't': [[t['col'], t['row'], tids.index(t['towerId']), t['level']] for t in s['towers']],
              'p': s['paths']} for s in r['snapshots']]
    packed.append({'faction': faction, 'map': m, 'mode': mode, 'seed': r['seed'],
                   'outcome': r['outcome'], 'wave': r['waveReached'],
                   'temperature': r['temperature'], 'layout': r['layout'], 'snaps': snaps})

out = {'towers': [{'id': k, **v} for k, v in towers.items()], 'runs': packed, 'summary': summary}
(RL / 'maze-viewer' / 'mazes.json').write_text(json.dumps(out, separators=(',', ':')))
print(f"{len(packed)} runs, {len(summary)} summary rows, "
      f"{(RL / 'maze-viewer' / 'mazes.json').stat().st_size / 1024:.0f} KB")
