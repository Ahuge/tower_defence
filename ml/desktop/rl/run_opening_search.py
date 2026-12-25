"""Run opening_search over every faction+map cell the shipped bots lose.

    npx esbuild opening_search.mts --bundle --platform=node --format=esm \
        --external:jsdom --external:canvas --outfile=opening_search.bundle.mjs
    python run_opening_search.py [games] [workers]

Finished cells are skipped, so an interrupted run can be restarted.
"""
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

RL = Path(__file__).resolve().parent
sys.path.insert(0, str(RL))
from eval_promotion import shipped  # noqa: E402

HARD = ['crossroads', 'fortress', 'gauntlet']  # searched, but not for training
CELLS = {
    'mechanical': HARD, 'nature': HARD + ['spiral'],
    'military': HARD + ['islands', 'plains', 'siege'], 'aliens': HARD + ['spiral'],
    'psionic': ['gauntlet'], 'harmonic': ['fortress', 'gauntlet', 'spiral'],
    'celestial': ['gauntlet', 'spiral'], 'arcane': ['gauntlet'],
    'infernal': ['gauntlet'], 'cypherpunk': ['gauntlet'],
}
OUT = RL / 'es2/openings'


def job(j):
    f, m, arm, games = j
    out = OUT / f'{f}-{m}-{arm}.json'
    if out.exists():
        return
    r = subprocess.run(['node', str(RL / 'opening_search.bundle.mjs'), f, m, arm,
                        str(shipped(f)), str(out), games], capture_output=True, text=True)
    print(r.stdout.strip() if r.returncode == 0 else f'FAILED {j}: {r.stderr[-600:]}', flush=True)


if __name__ == '__main__':
    games = sys.argv[1] if len(sys.argv) > 1 else '6000'
    OUT.mkdir(parents=True, exist_ok=True)
    jobs = [(f, m, arm, games) for arm in ('zone', 'free') for f, ms in CELLS.items() for m in ms]
    with ThreadPoolExecutor(int(sys.argv[2]) if len(sys.argv) > 2 else 26) as ex:
        list(ex.map(job, jobs))
    print('DONE', len(list(OUT.glob('*.json'))), 'of', len(jobs))
