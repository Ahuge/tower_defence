"""Wins and average wave of the shipped bots and several candidates, from
eval_promotion.py's cached games. Dev-seed comparison only, no ship verdict.

    python cand_table.py 4940001 80 live4,p3b [--maps]
"""
import json
import sys
from pathlib import Path

from collect_dagger import FACTIONS, RL
from eval_protocol import MAPS

start, games, names = sys.argv[1], sys.argv[2], ['shipped', *sys.argv[3].split(',')]
ev = RL / 'es2/eval' / start
get = lambda n, f, arm: json.loads((ev / f'promo-{n}__{f}__{arm}__s__{games}.json').read_text())
for arm in ('std20', 'std30', 'rstd30'):
    print(f'\n{arm}: wins of {games} (avg wave)' + ''.join(f'{n:>14}' for n in names))
    tot = [[0, 0.0] for _ in names]
    for f in FACTIONS:
        row = ''
        for i, n in enumerate(names):
            e = get(n, f, arm)
            w, a = sum(x['won'] for x in e), sum(x['waveReached'] for x in e) / len(e)
            tot[i][0] += w
            tot[i][1] += a / len(FACTIONS)
            row += f'{w:7d} ({a:4.1f})'
        print(f'{f:28}' + row)
    print(f'{"ALL":28}' + ''.join(f'{w:7d} ({a:4.1f})' for w, a in tot))
if '--maps' in sys.argv:
    n = names[1]
    print(f'\nstd20 wins of 10 per map, shipped>{n}\n' + ' ' * 11 + ''.join(f'{m[:9]:>11}' for m in MAPS))
    for f in FACTIONS:
        c = {(k, m): sum(x['won'] for x in get(k, f, 'std20') if x['mapId'] == m) for k in ('shipped', n) for m in MAPS}
        print(f'{f:11}' + ''.join(f'{c["shipped", m]:>8}>{c[n, m]:<2}' for m in MAPS))
