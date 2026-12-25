"""Zero one schema-2 action head in a policy JSON.

Used to test whether an agent is stuck in the legacy teacher's local
optimum: keeping the trunk and every other head, reset the buildTower
head to uniform so the policy has to discover tower preferences from
its own reward again.

Usage:
    python3 ml/desktop/rl/reset_structured_head.py IN.json OUT.json \
        [--head buildTower]
"""
import argparse
import json
from pathlib import Path


def head_layer_name(head):
    return 'head_' + ''.join('_' + c.lower() if c.isupper() else c for c in head)


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('src')
    p.add_argument('dst')
    p.add_argument('--head', default='buildTower')
    a = p.parse_args()
    d = json.loads(Path(a.src).read_text())
    if d.get('policySchema') != 2:
        raise SystemExit('not a schema-2 policy')
    base = head_layer_name(a.head)
    wkey, bkey = f'{base}_w', f'{base}_b'
    L = d.get('layers', {})
    if wkey not in L or bkey not in L:
        raise SystemExit(f'head {a.head!r} not found in policy layers')
    out = len(L[wkey])
    inp = len(L[wkey][0]) if out else 0
    L[wkey] = [[0.0] * inp for _ in range(out)]
    L[bkey] = [0.0] * out
    d.pop('play', None)
    Path(a.dst).write_text(json.dumps(d))
    print(f'{a.dst}: reset {a.head} head ({out}x{inp}) to uniform')


if __name__ == '__main__':
    main()
