"""Distill per-faction schema-2 teachers into one shared state-v8 flat policy.

Reads trajectory JSONL files (run_episode format) generated with teachers
widened to state v8, pads nothing (all states must already be 928-dim), and
fits one StructuredActorCritic by supervised joint log-prob + value MSE.

Optional `--soft` consumes per-step teacher distributions recorded in the
`soft` field (kind/buildTower/buildZone/upgrade/branch), matching
`distill_structured.soft_loss`. When soft data is absent the recorded
`heads` are used as hard labels (deterministic teacher argmax, or sampled
actions for sampled rollouts).
"""
import argparse
import copy
import glob
import json
import logging
import math
import random
import sys
import time
from pathlib import Path

import numpy as np
import torch
import torch.nn as nn

sys.path.insert(0, str(Path(__file__).resolve().parent))
from env import (STRUCTURED_STATE_DIM_V7, STRUCTURED_STATE_DIM_V8,  # noqa: E402,F401
                 STRUCTURED_STATE_DIM_V9, STRUCTURED_HEAD_DIM)
from policy import EntitySetActorCritic, StructuredActorCritic  # noqa: E402
from distill_structured import soft_loss, soft_loss_full, soft_tensors  # noqa: E402

logging.basicConfig(level=logging.INFO, format='%(asctime)s %(levelname)s %(message)s')
log = logging.getLogger(__name__)


def load_eps(pattern):
    eps = []
    for fn in sorted(glob.glob(pattern)):
        cur = []
        key = None
        for line in open(fn):
            line = line.strip()
            if not line:
                continue
            r = json.loads(line)
            if 'heads' not in r or 'state' not in r:
                continue
            k = (fn, r.get('episode', 0))
            if key is not None and k != key:
                eps.append(cur)
                cur = []
            key = k
            cur.append(r)
        if cur:
            eps.append(cur)
    return eps


def returns_for(ep, gamma=0.99):
    g = 0.0
    out = []
    for r in reversed(ep):
        # Truncated episodes bootstrap from their recorded value; true
        # terminals contribute no future return.
        if r.get('done') and not r.get('truncated'):
            boot = 0.0
        elif r.get('done') and r.get('truncated'):
            boot = float(r.get('bootstrap_value', r.get('value', 0.0)))
        else:
            boot = g
        g = r.get('reward', 0.0) + gamma * boot
        out.append(g)
    out.reverse()
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--data', required=True)
    ap.add_argument('--out', required=True)
    ap.add_argument('--pt-out', default=None,
                    help='best-in-memory .pt checkpoint (default: <out>.pt)')
    ap.add_argument('--arch', default='decoupled_res_factorized',
                    choices=['decoupled_res_factorized', 'entity_set_v2'],
                    help='student architecture; entity_set_v2 requires state v9')
    ap.add_argument('--hidden', type=int, default=None,
                    help='hidden width (default: 256 flat, 128 entity_set_v2)')
    ap.add_argument('--epochs', type=int, default=8)
    ap.add_argument('--batch', type=int, default=256)
    ap.add_argument('--lr', type=float, default=3e-4)
    ap.add_argument('--val-every', type=int, default=10)
    ap.add_argument('--seed', type=int, default=0)
    ap.add_argument('--soft', action='store_true',
                    help='use per-step soft teacher distributions (soft field)')
    ap.add_argument('--gamma', type=float, default=0.99,
                    help='return discount for the critic target')
    ap.add_argument('--value-coef', type=float, default=0.05)
    ap.add_argument('--grad-clip', type=float, default=1.0)
    ap.add_argument('--device', default='auto', choices=['auto', 'cpu', 'cuda'])
    ap.add_argument('--normalize-returns', action='store_true',
                    help='standardize critic targets over the training set')
    a = ap.parse_args()
    if a.hidden is None:
        a.hidden = 128 if a.arch == 'entity_set_v2' else 256
    entity_set = a.arch == 'entity_set_v2'
    torch.manual_seed(a.seed)
    random.seed(a.seed)
    np.random.seed(a.seed)
    torch.set_num_threads(4)

    if a.device == 'auto':
        device = torch.device('cuda' if torch.cuda.is_available() else 'cpu')
    else:
        device = torch.device(a.device)
    log.info('device %s', device)

    eps = load_eps(a.data)
    log.info('loaded %d trajectories from %s', len(eps), a.data)
    # Split by episode order (files sorted); 90/10.
    val_idx = set(range(0, len(eps), a.val_every))
    states, masks, heads, rets, is_val = [], [], [], [], []
    soft_rows = []
    for i, ep in enumerate(eps):
        rs = returns_for(ep, a.gamma)
        for r, ret in zip(ep, rs):
            states.append(r['state'])
            masks.append(r['mask'])
            heads.append(r['heads'])
            rets.append(ret)
            is_val.append(i in val_idx)
            if a.soft:
                if 'soft' not in r:
                    raise ValueError(
                        f'episode {i}: --soft requires a `soft` field on every step '
                        '(generate with run_episode.mts soft-target recording)')
                soft_rows.append(r['soft'])
    states = torch.tensor(states, dtype=torch.float32)
    if entity_set:
        if states.shape[1] != STRUCTURED_STATE_DIM_V9:
            raise ValueError(
                f'entity_set_v2 expects state-v9 dim {STRUCTURED_STATE_DIM_V9}, '
                f'got {states.shape[1]}')
    elif states.shape[1] == STRUCTURED_STATE_DIM_V7:
        # v7 teacher rollouts are zero-padded into the v8 layout. The
        # student starts with zero weights on the new v8 features (same
        # as the widen tooling) and can learn them during distillation.
        pad = torch.zeros(states.shape[0],
                          STRUCTURED_STATE_DIM_V8 - STRUCTURED_STATE_DIM_V7)
        states = torch.cat([states, pad], dim=1)
        log.info('padded state-v7 teacher states to v8 (%d dims)',
                 STRUCTURED_STATE_DIM_V8)
    elif states.shape[1] != STRUCTURED_STATE_DIM_V8:
        raise ValueError(f'expected state dim v7 or v8, got {states.shape[1]}')
    masks = torch.tensor(masks, dtype=torch.float32)
    heads = torch.tensor(heads, dtype=torch.long)
    rets = torch.tensor(rets, dtype=torch.float32)
    is_val = torch.tensor(is_val, dtype=torch.bool)
    log.info('examples %d val %d state_dim %d', len(states),
             int(is_val.sum()), states.shape[1])
    expected_dim = STRUCTURED_STATE_DIM_V9 if entity_set else STRUCTURED_STATE_DIM_V8
    assert states.shape[1] == expected_dim

    tr = ~is_val
    va = is_val
    ret_mean = ret_std = None
    if a.normalize_returns:
        ret_mean = rets[tr].mean()
        ret_std = rets[tr].std().clamp(min=1e-6)
        rets = (rets - ret_mean) / ret_std
        log.info('normalized returns mean=%.3f std=%.3f',
                 ret_mean.item(), ret_std.item())

    if entity_set:
        policy = EntitySetActorCritic(
            state_dim=STRUCTURED_STATE_DIM_V9, hidden=a.hidden).to(device)
    else:
        policy = StructuredActorCritic(
            state_dim=STRUCTURED_STATE_DIM_V8, hidden=a.hidden).to(device)
    opt = torch.optim.AdamW(policy.parameters(), lr=a.lr, weight_decay=1e-4)

    states, masks = states.to(device), masks.to(device)
    heads, rets = heads.to(device), rets.to(device)
    Q = None
    if a.soft:
        # soft_tensors expects [episode][step]; load_eps preserves that
        # shape, and its flattening order matches states/heads/rets.
        Q = {k: t.to(device) for k, t in soft_tensors(eps).items()}
        log.info('soft targets: %s', {k: tuple(v.shape) for k, v in Q.items()})

    def actor_nll(b):
        if Q is None:
            lp, _, _ = policy.evaluate(states[b], heads[b], masks[b])
            return -lp.mean()
        if entity_set:
            feats, _, tok = policy._encode(states[b])
        else:
            feats, _ = policy.trunk(states[b])
            tok = None
        q_b = {k: t[b] for k, t in Q.items()}
        if 'sell' in Q or 'manage_target' in Q or 'zone_masks' in Q:
            return soft_loss_full(policy, feats, q_b, tokens=tok).mean()
        return soft_loss(policy, feats, masks[b], q_b, tokens=tok).mean()

    idx = torch.where(tr)[0]
    best = float('inf')
    best_state = None
    best_opt = None
    best_epoch = -1
    out = Path(a.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    pt_out = Path(a.pt_out) if a.pt_out else out.with_suffix('.pt')
    for epoch in range(a.epochs):
        policy.train()
        perm = idx[torch.randperm(len(idx))]
        tot, n = 0.0, 0
        t0 = time.time()
        for i in range(0, len(perm), a.batch):
            b = perm[i:i + a.batch]
            nll = actor_nll(b)
            if entity_set:
                v_loss = policy.value_loss(states[b], rets[b])
            else:
                _, _, v = policy.evaluate(states[b], heads[b], masks[b])
                v_loss = nn.functional.mse_loss(v, rets[b])
            loss = nll + a.value_coef * v_loss
            opt.zero_grad()
            loss.backward()
            if a.grad_clip:
                torch.nn.utils.clip_grad_norm_(policy.parameters(), a.grad_clip)
            opt.step()
            tot += loss.item() * len(b)
            n += len(b)
        policy.eval()
        with torch.no_grad():
            vids = torch.where(va)[0]
            vl, vn = 0.0, 0
            for i in range(0, len(vids), 512):
                b = vids[i:i + 512]
                nll = actor_nll(b)
                _, _, v = policy.evaluate(states[b], heads[b], masks[b])
                # Select on the comparable actor objective; in soft mode
                # this is soft NLL, in hard mode joint hard NLL.
                vl += nll.item() * len(b)
                vn += len(b)
        val_loss = vl / max(1, vn)
        log.info('epoch %d train %.4f val_actor_nll %.4f (%.1fs)',
                 epoch, tot / max(1, n), val_loss, time.time() - t0)
        if val_loss < best:
            best = val_loss
            best_epoch = epoch
            best_state = {k: t.detach().cpu().clone()
                          for k, t in policy.state_dict().items()}
            best_opt = copy.deepcopy(opt.state_dict())
            policy.export_json(out)
    log.info('best val_actor_nll %.4f (epoch %d) saved %s',
             best, best_epoch, out)

    if best_state is None:
        log.error('no best state recorded')
        return
    ckpt = {
        'iteration': best_epoch,
        'policy_state': best_state,
        'optimizer_state': best_opt,
        'history': [],
        'state_dim': expected_dim,
        'hidden': a.hidden,
        'arch': policy.arch,
        'policySchema': 2,
        'actionContract': 'factorized-v2',
        'structured_state_version': 9 if entity_set else 8,
        'base_state_version': 8,
        'action_dim': policy.action_dim,
        'val_actor_nll': float(best),
        'soft_targets': a.soft,
        'gamma': a.gamma,
        'value_coef': a.value_coef,
        'return_mean': None if ret_mean is None else float(ret_mean),
        'return_std': None if ret_std is None else float(ret_std),
    }
    pt_out.parent.mkdir(parents=True, exist_ok=True)
    torch.save(ckpt, pt_out)
    log.info('saved .pt checkpoint %s', pt_out)


if __name__ == '__main__':
    main()