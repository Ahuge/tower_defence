"""Export a trained schema-2 policy for the live game.

Writes public/rl-policies/policy-<faction>-s2.json: the same weights with
floats rounded to 7 significant digits (float32 precision; roughly halves
the file) and a `play` block recording the settings the policy was scored
with, which RLBrain uses unless the caller overrides them.

The public-Versus input block (6 columns; position depends on the state version) is always
zero in headless training, so its input weights never move from their
random initialisation. In a live VS CPU match those inputs are non-zero
and would feed that random projection into every decision. The export
zeroes those columns (in actor and critic trunks) so live play matches
what was trained and evaluated; --keep-versus opts out once a policy has
actually been trained with Versus state.

Usage:
    python ml/desktop/rl/export_live_policy.py \\
        --policy ml/desktop/rl/policy-s2-arcane-mix25-best.json \\
        --faction arcane --temperature 0.7
"""
import argparse
import json
from pathlib import Path

REPO = Path(__file__).resolve().parents[3]
# Structured state v1 is 441 dims; its last 6 are the public-Versus block
# (RL_STRUCTURED_VERSUS_DIM in RLBrain.ts). States v2-v8 append after it.
# State v9 has its own layout: the block ends the 75-dim global token.
VERSUS_COLS = range(435, 441)
VERSUS_COLS_V9 = range(69, 75)


def rounded(x, digits):
    if isinstance(x, list):
        return [rounded(v, digits) for v in x]
    if isinstance(x, float):
        return float(f'{x:.{digits}g}')
    return x


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--policy', required=True)
    p.add_argument('--faction', required=True)
    p.add_argument('--temperature', type=float, required=True)
    p.add_argument('--disabled-kinds', default='sell',
                   help="comma-separated kinds masked off in play ('' for none)")
    p.add_argument('--digits', type=int, default=7)
    p.add_argument('--out', default=None)
    p.add_argument('--keep-versus', action='store_true',
                   help='keep the (untrained) public-Versus input weights')
    args = p.parse_args()
    d = json.loads(Path(args.policy).read_text())
    if d.get('policySchema') != 2:
        raise SystemExit(f'{args.policy} is not a schema-2 policy')
    if not args.keep_versus:
        cols = VERSUS_COLS_V9 if d.get('structured_state_version') == 9 else VERSUS_COLS
        for trunk in ('actor_in_w', 'critic_in_w'):
            for row in d['layers'][trunk]:
                for c in cols:
                    row[c] = 0.0
    d['layers'] = {k: rounded(v, args.digits) for k, v in d['layers'].items()}
    d['play'] = {'temperature': args.temperature,
                 'disabledKinds': [k for k in args.disabled_kinds.split(',') if k]}
    d['source'] = Path(args.policy).name
    d['versusInputs'] = 'kept' if args.keep_versus else 'zeroed'
    out = Path(args.out) if args.out else REPO / 'public' / 'rl-policies' / f'policy-{args.faction}-s2.json'
    out.write_text(json.dumps(d, separators=(',', ':')))
    print(f'{out}: {out.stat().st_size / 1e6:.1f} MB, play={d["play"]}')


if __name__ == '__main__':
    main()
