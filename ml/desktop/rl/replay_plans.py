"""Replay searched build plans under the live rules, through the policy's own
action masks, and keep the best plan per faction+map cell.

    python replay_plans.py --src es2/openings --out es2/plans [--games 24]

Every plan saved for a cell (winner + runners-up) plays the ranking seeds
2_950_024+; the winner is then re-scored on 2_950_100+, so the reported wins
are not inflated by picking the best of several. Training range only.
"""
import argparse
import json
import os
import subprocess
import tempfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from eval_promotion import shipped

RL = Path(__file__).resolve().parent
RANK, CONFIRM = 2_950_024, 2_950_100


def play(faction, map_id, plan, seeds, tmp, waves=20):
    """One runner process; returns its episode summaries."""
    stem = tempfile.mktemp(dir=tmp)
    # legacy (multimap) bots cannot play a plan; the shared policy file can
    policy = shipped('nature') if plan else shipped(faction)
    cmd = ['node', str(RL / 'run_episode.bundle.mjs'), '--policy', str(policy),
           '--faction', faction, '--map', map_id, '--difficulty', 'hard',
           '--seeds', ','.join(map(str, seeds)), '--episodes', str(len(seeds)),
           '--out', stem + '.jsonl', '--summary', stem + '.json']
    if plan:
        cmd += ['--plan', str(plan), '--plan-acts']
    env = dict(os.environ, RL_WAVE_COUNT=str(waves), RL_POLICY_SEED=str(seeds[0] * 31 + 7),
               RL_TEMPERATURE='0.7', RL_DISABLED_KINDS='sell')
    r = subprocess.run(cmd, capture_output=True, text=True, env=env)
    if r.returncode:
        raise RuntimeError(r.stderr[-800:])
    os.unlink(stem + '.jsonl')
    return json.loads(Path(stem + '.json').read_text())['episodes']


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument('--src', default='es2/openings')
    ap.add_argument('--glob', default='*-zone.json', help="'*-r?.json' for es2/openings_live")
    ap.add_argument('--out', default='es2/plans')
    ap.add_argument('--games', type=int, default=24)
    ap.add_argument('--workers', type=int, default=26)
    ap.add_argument('--waves', type=int, default=20, help='match length plans are ranked at')
    ap.add_argument('--also', type=int, default=0, help='also score the winner at this length')
    a = ap.parse_args()
    out = RL / a.out
    out.mkdir(parents=True, exist_ok=True)
    cells = {}
    for p in sorted((RL / a.src).glob(a.glob)):  # restarts of one cell are pooled
        d = json.loads(p.read_text())
        gs = [d['genome']] + [r['genome'] for r in d.get('runnersUp', [])]
        cells.setdefault((d['faction'], d['mapId']), (d, []))[1].extend(gs)
    with tempfile.TemporaryDirectory(dir='/dev/shm') as tmp, ThreadPoolExecutor(a.workers) as ex:
        def submit(key, i, g, base, waves=a.waves):
            p = Path(tmp) / f'{key[0]}-{key[1]}-{i}.json'
            p.write_text(json.dumps({'genome': g}))
            return [ex.submit(play, *key, p, list(range(base + s, base + min(s + 6, a.games))), tmp, waves)
                    for s in range(0, a.games, 6)]
        def score(fs):
            e = [x for f in fs for x in f.result()]
            return sum(x['won'] for x in e), sum(x['waveReached'] for x in e) / len(e)
        rank = {(k, i): submit(k, i, g, RANK) for k, (_, gs) in cells.items() for i, g in enumerate(gs)}
        best = {}
        for (k, i), fs in rank.items():
            best.setdefault(k, []).append((*score(fs), -i))
        top = {k: max(v) for k, v in best.items()}
        conf = {k: submit(k, 'c', cells[k][1][-t[2]], CONFIRM) for k, t in top.items()}
        also = {k: submit(k, 'c', cells[k][1][-t[2]], CONFIRM, a.also) for k, t in top.items()} if a.also else {}
        print(f'{"cell":26}{"old wins":>9}{"now: orig plan":>15}{"best (rank)":>12}{"best (fresh)":>13}{"wave":>7}')
        for k, t in top.items():
            w, wave = score(conf[k])
            d, gs = cells[k]
            old = f"{d['plan']['wins']}/{d['plan']['n']}"
            print(f'{k[0] + "/" + k[1]:26}{old:>9}{best[k][0][0]:>15}{t[0]:>12}{w:>13}{wave:7.1f}'
                  + (f'   at {a.also} waves: %d (%.1f)' % (o := score(also[k])) if also else ''), flush=True)
            (out / f'{k[0]}-{k[1]}.json').write_text(json.dumps(
                {'faction': k[0], 'mapId': k[1], 'wins': w, 'n': a.games, 'wave': wave, 'waves': a.waves, 'genome': gs[-t[2]],
                 **({f'wins{a.also}': o[0]} if also else {})}))


if __name__ == '__main__':
    main()
