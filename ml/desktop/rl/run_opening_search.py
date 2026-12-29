"""Run opening_search under the live rules over cells the shipped bots lose.

    npx esbuild opening_search.mts --bundle --platform=node --format=esm \
        --external:jsdom --external:canvas --outfile=opening_search.bundle.mjs
    python run_opening_search.py infernal/spiral,infernal/fortress [games] [workers] [restarts]

Writes es2/openings_live/<faction>-<map>-r<restart>.json. Finished runs are
skipped, so an interrupted search can be restarted. Old-rules plans for the
same cell, if any, are put in the first population.
"""
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

RL = Path(__file__).resolve().parent
sys.path.insert(0, str(RL))
from eval_promotion import shipped  # noqa: E402

OUT = RL / 'es2/openings_live'


def job(j):
    f, m, k, games = j
    out = OUT / f'{f}-{m}-r{k}.json'
    if out.exists():
        return
    r = subprocess.run(['node', str(RL / 'opening_search.bundle.mjs'), f, m, str(shipped(f)), str(out),
                        games, str(k), str(RL / f'es2/openings/{f}-{m}-zone.json')],
                       capture_output=True, text=True)
    print(r.stdout.strip() if r.returncode == 0 else f'FAILED {j}: {r.stderr[-600:]}', flush=True)


if __name__ == '__main__':
    arg = lambda i, d: sys.argv[i] if len(sys.argv) > i else d
    OUT.mkdir(parents=True, exist_ok=True)
    jobs = [(*c.split('/'), k, arg(2, '6000')) for k in range(int(arg(4, '3'))) for c in sys.argv[1].split(',')]
    with ThreadPoolExecutor(int(arg(3, '24'))) as ex:
        list(ex.map(job, jobs))
    print('DONE')
