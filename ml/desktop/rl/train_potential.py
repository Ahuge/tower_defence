"""Train a board-strength potential from logged schema-2 rollouts.

The potential is a small MLP over the first STRUCTURED_STATE_DIM_V2
state features (shared by structured state v2/v3/v4). It predicts
``(episode_max_wave - step_wave) / label_scale``: how many more waves
the current board is expected to survive. The PPO trainer can load it
with ``--potential-model`` and add potential-based shaping
(local-value change per decision), giving dense credit without
changing the optimal policy.

Usage:
    python3 ml/desktop/rl/train_potential.py \\
        --faction cypherpunk --extra-dir traj-s2-cypherpunk-g30sel \\
        --out potential-cypherpunk.json
"""
import argparse
import json
import math
import random
from pathlib import Path

import numpy as np
import torch
import torch.nn as nn

import sys
sys.path.insert(0, str(Path(__file__).resolve().parent))
from env import STRUCTURED_STATE_DIM_V2  # noqa: E402


def load_rows(paths, input_dim=STRUCTURED_STATE_DIM_V2, stride=1, max_rows=200000):
    """Return (states, remaining_waves) sampled from trajectory JSONLs."""
    states, labels = [], []
    rng = random.Random(0)
    for path in paths:
        episodes = {}
        with open(path) as f:
            for line in f:
                line = line.strip()
                if not line:
                    continue
                try:
                    row = json.loads(line)
                except json.JSONDecodeError:
                    continue
                st = row.get('state')
                if not st or len(st) < input_dim or 'wave' not in row:
                    continue
                episodes.setdefault(row.get('episode', 0), []).append(row)
        for ep in episodes.values():
            max_wave = max(int(r.get('wave', 0)) for r in ep)
            for i, row in enumerate(ep):
                if i % stride:
                    continue
                w = int(row.get('wave', 0))
                states.append(row['state'][:input_dim])
                labels.append(max(0, max_wave - w))
                if len(states) >= max_rows:
                    break
            if len(states) >= max_rows:
                break
        if len(states) >= max_rows:
            break
    x = np.asarray(states, dtype=np.float32)
    y = np.asarray(labels, dtype=np.float32)
    return x, y


class PotentialNet(nn.Module):
    def __init__(self, input_dim=STRUCTURED_STATE_DIM_V2, hidden=128):
        super().__init__()
        self.input_dim = input_dim
        self.hidden = hidden
        self.net = nn.Sequential(
            nn.Linear(input_dim, hidden), nn.ReLU(),
            nn.Linear(hidden, hidden // 2), nn.ReLU(),
            nn.Linear(hidden // 2, 1),
        )

    def forward(self, x):
        return self.net(x).squeeze(-1)


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--faction', default='cypherpunk',
                   help='used only for default trajectory paths')
    p.add_argument('--glob', default=None,
                   help='glob of trajectory JSONLs (overrides --extra-dir)')
    p.add_argument('--extra-dir', default=None,
                   help='trajectory dir; every 10th iter*.jsonl is sampled')
    p.add_argument('--out', required=True)
    p.add_argument('--label-scale', type=float, default=20.0)
    p.add_argument('--stride', type=int, default=1)
    p.add_argument('--max-rows', type=int, default=120000)
    p.add_argument('--hidden', type=int, default=128)
    p.add_argument('--epochs', type=int, default=8)
    p.add_argument('--batch', type=int, default=512)
    p.add_argument('--lr', type=float, default=1e-3)
    args = p.parse_args()

    if args.glob:
        paths = sorted(Path().glob(args.glob))
    elif args.extra_dir:
        files = sorted(Path(args.extra_dir).glob('iter*.jsonl'),
                       key=lambda q: int(''.join(c for c in q.stem if c.isdigit()) or 0))
        paths = files[::10]
    else:
        raise SystemExit('pass --glob or --extra-dir')
    if not paths:
        raise SystemExit('no trajectory files found')
    print(f'loading {len(paths)} files (stride {args.stride}, max {args.max_rows})')
    x, y = load_rows(paths, stride=args.stride, max_rows=args.max_rows)
    if len(x) < 100:
        raise SystemExit(f'too few rows: {len(x)}')
    # Random split by row is fine here (rows within an episode are correlated,
    # so prefer a file-level split; with one pooled load, split contiguous files
    # is approximated by a random split with a fixed seed).
    rng = np.random.RandomState(0)
    perm = rng.permutation(len(x))
    x, y = x[perm], y[perm]
    n_val = max(1, int(len(x) * 0.1))
    xv, yv = x[:n_val], y[:n_val]
    xt, yt = x[n_val:], y[n_val:]
    yt_n = yt / args.label_scale
    yv_n = yv / args.label_scale
    print(f'rows {len(x)} train {len(xt)} val {len(xv)} '
          f'remaining_waves mean={y.mean():.2f} std={y.std():.2f}')

    torch.manual_seed(0)
    model = PotentialNet(input_dim=STRUCTURED_STATE_DIM_V2, hidden=args.hidden)
    opt = torch.optim.Adam(model.parameters(), lr=args.lr)
    loss_fn = nn.MSELoss()
    xt_t = torch.from_numpy(xt)
    yt_t = torch.from_numpy(yt_n)
    for epoch in range(args.epochs):
        model.train()
        idx = torch.randperm(len(xt_t))
        total, n = 0.0, 0
        for i in range(0, len(idx), args.batch):
            j = idx[i:i + args.batch]
            pred = model(xt_t[j])
            loss = loss_fn(pred, yt_t[j])
            opt.zero_grad()
            loss.backward()
            opt.step()
            total += loss.item() * len(j)
            n += len(j)
        model.eval()
        with torch.no_grad():
            pv = model(torch.from_numpy(xv))
            val_loss = loss_fn(pv, torch.from_numpy(yv_n)).item()
            mae_waves = float((pv.numpy() - yv_n).__abs__().mean() * args.label_scale)
        print(f'epoch {epoch + 1}/{args.epochs} train_mse={total / n:.5f} '
              f'val_mse={val_loss:.5f} val_mae_waves={mae_waves:.2f}')

    sd = model.state_dict()
    out = {
        'kind': 'structured_board_potential',
        'input_dim': STRUCTURED_STATE_DIM_V2,
        'label_scale': args.label_scale,
        'hidden': args.hidden,
        'layers': {
            'w1': sd['net.0.weight'].tolist(), 'b1': sd['net.0.bias'].tolist(),
            'w2': sd['net.2.weight'].tolist(), 'b2': sd['net.2.bias'].tolist(),
            'w3': sd['net.4.weight'].tolist(), 'b3': sd['net.4.bias'].tolist(),
        },
        'val_mae_waves': mae_waves,
    }
    Path(args.out).write_text(json.dumps(out))
    print(f'wrote {args.out}')


if __name__ == '__main__':
    main()
