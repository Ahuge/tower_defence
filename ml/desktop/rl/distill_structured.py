"""Distill a legacy (schema-1) RL policy into a schema-2 structured policy.

Reads the JSONL written by generate_structured_bc.mts (structured state,
per-head masks, the teacher's argmax action as structured head indices,
and the teacher's shaped rewards) and trains a StructuredActorCritic:

  actor  — maximise the joint log-prob of the teacher's action
           (exactly the quantity PPO later optimises, via evaluate())
  critic — regress Monte-Carlo discounted returns of the teacher's
           episodes, so PPO fine-tuning starts with a sensible baseline
           instead of a random critic that would wreck the cloned actor

Reports held-out greedy-decode agreement with the teacher (kind, and the
full action), which is what deterministic evaluation actually plays.

Usage:
    python ml/desktop/rl/distill_structured.py \\
        --data 'ml/desktop/rl/sbc/arcane/*.jsonl' \\
        --out ml/desktop/rl/policy-s2-arcane-distilled.json
"""

import argparse
import glob
import json
import logging
import random

import numpy as np
import torch
import torch.nn as nn

from env import ACTION_KINDS, STRUCTURED_HEAD_NAMES, STRUCTURED_STATE_DIM
from policy import HEAD_OFFSETS, StructuredActorCritic

logging.basicConfig(level=logging.INFO,
                    format='%(asctime)s %(levelname)s %(message)s')
logger = logging.getLogger(__name__)

H = {h: i for i, h in enumerate(STRUCTURED_HEAD_NAMES)}


def load_episodes(pattern):
    files = sorted(glob.glob(pattern))
    if not files:
        raise FileNotFoundError(f'no files match {pattern}')
    episodes = []
    for f in files:
        cur, key = [], None
        with open(f) as fh:
            for line in fh:
                line = line.strip()
                if not line:
                    continue
                r = json.loads(line)
                k = (r['episode'], r['seed'])
                if key is not None and k != key:
                    episodes.append(cur)
                    cur = []
                key = k
                cur.append(r)
        if cur:
            episodes.append(cur)
    for ep in episodes:
        if not ep[-1]['done']:
            raise ValueError(f'episode seed={ep[-1]["seed"]} has no terminal step')
        if len(ep[0]['state']) != STRUCTURED_STATE_DIM:
            raise ValueError(f'state dim {len(ep[0]["state"])} != {STRUCTURED_STATE_DIM}')
    return episodes


def to_tensors(episodes, gamma):
    states, heads, masks, rets = [], [], [], []
    for ep in episodes:
        g = 0.0
        ep_rets = []
        for r in reversed(ep):
            g = r['reward'] + gamma * g * (0.0 if r['done'] else 1.0)
            ep_rets.append(g)
        ep_rets.reverse()
        for r, ret in zip(ep, ep_rets):
            states.append(r['state'])
            heads.append(r['heads'])
            masks.append(r['mask'])
            rets.append(ret)
    return (torch.tensor(states, dtype=torch.float32),
            torch.tensor(heads, dtype=torch.long),
            torch.tensor(masks, dtype=torch.float32),
            torch.tensor(rets, dtype=torch.float32))


def masked_argmax(logits, mask):
    return logits.masked_fill(mask == 0, -1e9).argmax(-1)


@torch.no_grad()
def greedy_agreement(policy, states, heads, masks):
    """Greedy (deterministic) decode vs teacher labels.

    Mirrors sampleStructuredPolicy(deterministic=true): argmax kind, then
    argmax of each argument head conditioned on the predicted parent.
    The recorded branch mask is conditioned on the teacher's target, so
    for upgrades only the target is compared.
    """
    features, _ = policy.trunk(states)
    seg = lambda h: masks[:, HEAD_OFFSETS[h][0]:HEAD_OFFSETS[h][1]]
    kind = masked_argmax(policy.head_logits('kind', features), seg('kind'))
    tower = masked_argmax(policy.head_logits('buildTower', features), seg('buildTower'))
    zone = masked_argmax(policy.head_logits('buildZone', features, tower), seg('buildZone'))
    target = masked_argmax(policy.head_logits('upgradeTarget', features), seg('upgradeTarget'))
    t_kind = heads[:, H['kind']]
    kind_ok = kind == t_kind
    b = ACTION_KINDS.index('build')
    u = ACTION_KINDS.index('upgrade')
    full = kind_ok.clone()
    is_b = t_kind == b
    full[is_b] &= (tower[is_b] == heads[is_b, H['buildTower']]) & \
                  (zone[is_b] == heads[is_b, H['buildZone']])
    is_u = t_kind == u
    full[is_u] &= target[is_u] == heads[is_u, H['upgradeTarget']]
    per_kind = {}
    for k, name in enumerate(ACTION_KINDS):
        sel = t_kind == k
        if sel.any():
            per_kind[name] = (int(sel.sum()), float(full[sel].float().mean()))
    pred_counts = np.bincount(kind.numpy(), minlength=len(ACTION_KINDS)).tolist()
    return float(kind_ok.float().mean()), float(full.float().mean()), per_kind, pred_counts


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--data', required=True, help='glob of generate_structured_bc JSONL files')
    p.add_argument('--out', required=True, help='schema-2 policy JSON to write')
    p.add_argument('--hidden-dim', type=int, default=256)
    p.add_argument('--epochs', type=int, default=60)
    p.add_argument('--batch', type=int, default=256)
    p.add_argument('--lr', type=float, default=1e-3)
    p.add_argument('--gamma', type=float, default=0.99)
    p.add_argument('--value-coef', type=float, default=0.5)
    p.add_argument('--holdout', type=float, default=0.1)
    p.add_argument('--seed', type=int, default=0)
    args = p.parse_args()

    torch.manual_seed(args.seed)
    random.seed(args.seed)
    episodes = load_episodes(args.data)
    random.shuffle(episodes)
    n_val = max(1, int(len(episodes) * args.holdout))
    val_eps, train_eps = episodes[:n_val], episodes[n_val:]
    S, Hd, M, R = to_tensors(train_eps, args.gamma)
    vS, vH, vM, vR = to_tensors(val_eps, args.gamma)
    kinds = np.bincount(Hd[:, 0].numpy(), minlength=len(ACTION_KINDS))
    logger.info('train %d steps / %d episodes, val %d steps / %d episodes; '
                'teacher kind mix %s', len(S), len(train_eps), len(vS), len(val_eps),
                dict(zip(ACTION_KINDS, kinds.tolist())))

    policy = StructuredActorCritic(hidden=args.hidden_dim)
    opt = torch.optim.AdamW(policy.parameters(), lr=args.lr, weight_decay=1e-4)
    sched = torch.optim.lr_scheduler.CosineAnnealingLR(opt, T_max=args.epochs)
    n = len(S)
    best = (-1.0, None)
    for epoch in range(1, args.epochs + 1):
        policy.train()
        perm = torch.randperm(n)
        tot_nll = tot_v = 0.0
        for i in range(0, n, args.batch):
            idx = perm[i:i + args.batch]
            logp, _, v = policy.evaluate(S[idx], Hd[idx], M[idx])
            nll = -logp.mean()
            v_loss = nn.functional.mse_loss(v, R[idx])
            loss = nll + args.value_coef * v_loss
            opt.zero_grad()
            loss.backward()
            torch.nn.utils.clip_grad_norm_(policy.parameters(), 1.0)
            opt.step()
            tot_nll += nll.item() * len(idx)
            tot_v += v_loss.item() * len(idx)
        sched.step()
        policy.eval()
        with torch.no_grad():
            vlogp, _, vv = policy.evaluate(vS, vH, vM)
            v_nll = -vlogp.mean().item()
            v_vl = nn.functional.mse_loss(vv, vR).item()
        k_acc, f_acc, per_kind, pred = greedy_agreement(policy, vS, vH, vM)
        if f_acc > best[0]:
            best = (f_acc, {k: t.clone() for k, t in policy.state_dict().items()})
        if epoch == 1 or epoch % 5 == 0 or epoch == args.epochs:
            logger.info('epoch %d: train nll=%.4f v=%.4f | val nll=%.4f v=%.4f '
                        'greedy kind-acc=%.4f full-acc=%.4f per-kind=%s pred-kinds=%s',
                        epoch, tot_nll / n, tot_v / n, v_nll, v_vl, k_acc, f_acc,
                        {k: f'{c}:{a:.3f}' for k, (c, a) in per_kind.items()}, pred)

    policy.load_state_dict(best[1])
    policy.export_json(args.out)
    logger.info('best held-out greedy full-action agreement %.4f -> %s', best[0], args.out)


if __name__ == '__main__':
    main()
