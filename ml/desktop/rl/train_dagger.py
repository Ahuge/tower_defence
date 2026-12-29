"""Distil the specialist teachers into one entity_set_v2 policy (plan Phase 2).

Trains on the .npz shards written by collect_dagger.py. Faction-balanced
sampling (each faction contributes equally however long its games are),
AdamW with warmup + cosine decay, and the exact expected joint NLL over all
ten heads, vectorised over every alternative parent.

    python train_dagger.py --data es2/data/r0 --out es2/models/r0.json
    python train_dagger.py --data es2/data/r0,es2/data/r1 --init es2/models/r0.json ...

--hard uses the teacher's greedy action instead of its distributions.
--holdout f1,f2 leaves factions out (leave-one-faction-out test).
--plan-data adds shards from collect_plans.py: --plan-frac of every batch
comes from them, split evenly over the faction+map cells.
--arch flat trains the old flat MLP on the same v9 vector (architecture control).
"""
import argparse
import json
import logging
import math
import sys
import time
from pathlib import Path

import numpy as np
import torch
import torch.nn as nn

sys.path.insert(0, str(Path(__file__).resolve().parent))
from collect_dagger import FACTIONS, SOFT, SOFT_MASKS  # noqa: E402
from env import STRUCTURED_STATE_DIM_V9  # noqa: E402
from policy import (ACTION_KINDS, HEAD_OFFSETS, STRUCTURED_HEAD_NAMES,  # noqa: E402
                    EntitySetActorCritic, StructuredActorCritic, load_any_policy)

logging.basicConfig(level=logging.INFO, format='%(asctime)s %(message)s')
log = logging.getLogger(__name__)
H = {h: i for i, h in enumerate(STRUCTURED_HEAD_NAMES)}
K = {k: i for i, k in enumerate(ACTION_KINDS)}
# argument heads with no parent: (kind that uses it, head)
FLAT_ARGS = [('build', 'buildTower'), ('upgrade', 'upgradeTarget'), ('sell', 'sellTarget'),
             ('send', 'send'), ('frontierBuy', 'frontierBuy'), ('frontierManage', 'manageTarget')]
# (kind, parent head, child head, child mask key)
CHILD_ARGS = [('build', 'buildTower', 'buildZone', 'buildZoneMasks'),
              ('upgrade', 'upgradeTarget', 'branch', 'branchMasks'),
              ('frontierManage', 'manageTarget', 'manageAction', 'manageActionMasks')]


def lsm(logits, mask):
    return torch.log_softmax(logits.float().masked_fill(mask == 0, -1e9), dim=-1)


def all_head_logits(policy, state):
    """Logits of every head; child heads for every parent: [B, parents, size]."""
    if getattr(policy, 'arch', '') == 'entity_set_v2':
        feats, _, tok = policy._encode(state)
        out = {h: policy.head_logits(h, feats, None, tok)
               for h in ['kind'] + [h for _, h in FLAT_ARGS]}
        g, inv = tok['global'], 1.0 / math.sqrt(policy.hidden_dim)

        def with_parent(group):
            p = tok[group]
            return torch.cat([g.unsqueeze(1).expand(-1, p.shape[1], -1), p], dim=-1)
        q = torch.tanh(policy.build_zone_query(with_parent('build')))
        out['buildZone'] = torch.einsum('bpd,bnd->bpn', q, tok['zone']) * inv
        out['branch'] = policy.head_branch(with_parent('tower'))
        out['manageAction'] = policy.head_manage_action(with_parent('frontier'))
        return out
    feats, _ = policy.trunk(state)
    out = {h: policy.head_logits(h, feats) for h in ['kind'] + [h for _, h in FLAT_ARGS]}
    for _, parent, child, _ in CHILD_ARGS:
        n = SOFT[child][0]
        out[child] = torch.stack([
            policy.head_logits(child, feats, torch.full((state.shape[0],), t, device=state.device))
            for t in range(n)], dim=1)
    return out


def soft_nll(logits, b):
    """Per-row expected joint NLL under the teacher; equals soft_loss_full."""
    seg = lambda h: b['mask'][:, HEAD_OFFSETS[h][0]:HEAD_OFFSETS[h][1]]
    qk = b['q_kind']
    loss = -(qk * lsm(logits['kind'], seg('kind'))).sum(-1)
    for kind, head in FLAT_ARGS:
        loss = loss - qk[:, K[kind]] * (b['q_' + head] * lsm(logits[head], seg(head))).sum(-1)
    for kind, parent, child, mk in CHILD_ARGS:
        per_parent = (b['q_' + child] * lsm(logits[child], b['m_' + mk])).sum(-1)
        loss = loss - qk[:, K[kind]] * (b['q_' + parent] * per_parent).sum(-1)
    return loss


def hard_targets(b):
    """One-hot the teacher's greedy path so --hard reuses soft_nll."""
    out, h = dict(b), b['heads'].long()
    for k, shape in SOFT.items():
        q = torch.zeros_like(b['q_' + k])
        idx = h[:, H[k]]
        rows = torch.where(idx >= 0)[0]
        if len(shape) == 1:
            q[rows, idx[rows]] = 1.0
        else:
            parent = next(p for _, p, c, _ in CHILD_ARGS if c == k)
            q[rows, h[rows, H[parent]], idx[rows]] = 1.0
        out['q_' + k] = q
    return out


@torch.no_grad()
def agreement(logits, b):
    """Greedy decode vs the teacher's greedy action (full action, not per head)."""
    seg = lambda h: b['mask'][:, HEAD_OFFSETS[h][0]:HEAD_OFFSETS[h][1]]
    h = b['heads'].long()
    kind = lsm(logits['kind'], seg('kind')).argmax(-1)
    kind_ok = kind == h[:, H['kind']]
    full = kind_ok.clone()
    res = {'kind': kind_ok}
    for kn, parent, child, mk in CHILD_ARGS:
        used = h[:, H['kind']] == K[kn]
        p = lsm(logits[parent], seg(parent)).argmax(-1)
        ar = torch.arange(len(p), device=p.device)
        c = lsm(logits[child][ar, p], b['m_' + mk][ar, p]).argmax(-1)
        ok = (p == h[:, H[parent]]) & (c == h[:, H[child]])
        full &= ~used | ok
        # accuracy of the argument heads, only where the teacher used them
        res[parent] = (p == h[:, H[parent]])[used]
        tp = h[:, H[parent]].clamp(min=0)
        tc = lsm(logits[child][ar, tp], b['m_' + mk][ar, tp]).argmax(-1)
        res[child] = (tc == h[:, H[child]])[used]
    fb = h[:, H['kind']] == K['frontierBuy']
    full &= ~fb | (lsm(logits['frontierBuy'], seg('frontierBuy')).argmax(-1) == h[:, H['frontierBuy']])
    res['full'] = full
    return res


def load(dirs, holdout, val_frac, plan_dirs=()):
    """Concatenate shards; whole runner jobs go to train or validation.
    Adds 'cell': -1 for ordinary shards, else the plan cell's index."""
    parts, val, cells = [], [], {}
    files = sorted(f for d in [*dirs, *plan_dirs] for f in Path(d).glob('*.npz') if '.part' not in f.name)
    plan = {Path(d).resolve() for d in plan_dirs}
    rng = np.random.default_rng(0)
    for f in files:
        if f.name.split('-')[0] in holdout:
            continue
        z = np.load(f)
        parts.append({k: z[k] for k in z.files})
        name = '/'.join(f.name.split('-')[:2])
        cell = cells.setdefault(name, len(cells)) if f.parent.resolve() in plan else -1
        parts[-1]['cell'] = np.full(len(z['ret']), cell, dtype=np.int16)
        val.append(np.full(len(z['ret']), rng.random() < val_frac))
    data = {k: torch.from_numpy(np.concatenate([p[k] for p in parts])) for k in parts[0]}
    return data, torch.from_numpy(np.concatenate(val)), len(parts), list(cells)


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument('--data', required=True, help='comma-separated shard directories')
    ap.add_argument('--out', required=True)
    ap.add_argument('--plan-data', default='', help='comma-separated collect_plans.py directories')
    ap.add_argument('--plan-frac', type=float, default=0.4)
    ap.add_argument('--init', default=None)
    ap.add_argument('--arch', default='entity_set_v2', choices=['entity_set_v2', 'flat'])
    ap.add_argument('--hard', action='store_true')
    ap.add_argument('--holdout', default='')
    ap.add_argument('--steps', type=int, default=20000)
    ap.add_argument('--batch', type=int, default=1024)
    ap.add_argument('--lr', type=float, default=1e-3)
    ap.add_argument('--warmup', type=int, default=500)
    ap.add_argument('--weight-decay', type=float, default=0.01)
    ap.add_argument('--value-coef', type=float, default=0.1)
    ap.add_argument('--eval-every', type=int, default=1000)
    ap.add_argument('--val-frac', type=float, default=0.08)
    ap.add_argument('--seed', type=int, default=0)
    a = ap.parse_args()
    torch.manual_seed(a.seed)
    dev = torch.device('cuda' if torch.cuda.is_available() else 'cpu')
    holdout = set(filter(None, a.holdout.split(',')))
    data, is_val, n_files, cells = load(a.data.split(','), holdout, a.val_frac,
                                        list(filter(None, a.plan_data.split(','))))
    data = {k: v.to(dev) for k, v in data.items()}
    tr, va = torch.where(~is_val)[0].to(dev), torch.where(is_val)[0].to(dev)
    fac = data['faction'].long()
    cell = data['cell'].long()
    plan_pools = [tr[cell[tr] == i] for i in range(len(cells))]
    plan_va, va = va[cell[va] >= 0], va[cell[va] < 0]
    tr = tr[cell[tr] < 0]
    pools = [tr[fac[tr] == i] for i in range(len(FACTIONS))]
    present = [i for i, p in enumerate(pools) if len(p)]
    log.info('%d shards, train %d val %d, %s', n_files, len(tr), len(va),
             {FACTIONS[i]: len(pools[i]) for i in present})
    log.info('plan cells %s', {c: len(p) for c, p in zip(cells, plan_pools)})

    if a.init:
        policy = load_any_policy(a.init)
    elif a.arch == 'flat':
        policy = StructuredActorCritic(state_dim=STRUCTURED_STATE_DIM_V9, hidden=256)
    else:
        policy = EntitySetActorCritic()
    policy = policy.to(dev)
    log.info('%s params %d', a.arch, sum(p.numel() for p in policy.parameters()))
    decay = [p for p in policy.parameters() if p.ndim >= 2]
    rest = [p for p in policy.parameters() if p.ndim < 2]
    opt = torch.optim.AdamW([{'params': decay, 'weight_decay': a.weight_decay},
                             {'params': rest, 'weight_decay': 0.0}], lr=a.lr)
    sched = torch.optim.lr_scheduler.LambdaLR(opt, lambda s: min(
        (s + 1) / a.warmup, 0.02 + 0.98 * 0.5 * (1 + math.cos(math.pi * min(1, s / a.steps)))))
    amp = lambda: torch.autocast(dev.type, dtype=torch.bfloat16, enabled=dev.type == 'cuda')

    def batch(ix):
        b = {k: v[ix] for k, v in data.items()}
        return {k: v.float() if v.is_floating_point() else v for k, v in b.items()}

    @torch.no_grad()
    def validate_plans():
        """Full-move agreement with the plan, per cell."""
        policy.eval()
        ok = []
        for i in range(0, len(plan_va), 4096):
            b = batch(plan_va[i:i + 4096])
            with amp():
                lg = all_head_logits(policy, b['state'])
            ok.append(agreement(lg, b)['full'].float())
        policy.train()
        ok, c = torch.cat(ok), cell[plan_va]
        return {cells[j]: round(ok[c == j].mean().item(), 2) for j in c.unique().tolist()}

    def validate():
        policy.eval()
        nll, acc, ent = {}, {}, {}
        with torch.no_grad():
            for i in range(0, len(va), 4096):
                b = batch(va[i:i + 4096])
                with amp():
                    lg = all_head_logits(policy, b['state'])
                # subtracting the teacher's own entropy turns NLL into KL
                l_ = soft_nll(lg, b)
                res = agreement(lg, b)
                f = b['faction'].long()
                for j in f.unique().tolist():
                    nll.setdefault(j, []).append(l_[f == j])
                    ent.setdefault(j, []).append(res['full'][f == j].float())
                for k, v in res.items():
                    acc.setdefault(k, []).append(v.float())
        policy.train()
        per = {FACTIONS[j]: (torch.cat(nll[j]).mean().item(), torch.cat(ent[j]).mean().item())
               for j in sorted(nll)}
        return (float(np.mean([v[0] for v in per.values()])),
                float(np.mean([v[1] for v in per.values()])),
                {k: round(torch.cat(v).mean().item(), 3) for k, v in acc.items()}, per)

    out = Path(a.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    best, hist, t0, run = float('inf'), [], time.time(), []
    policy.train()
    n_plan = int(a.batch * a.plan_frac) if cells else 0
    per_f = (a.batch - n_plan) // len(present)
    per_c = n_plan // max(1, len(cells))
    for step in range(1, a.steps + 1):
        ix = torch.cat([pools[i][torch.randint(len(pools[i]), (per_f,), device=dev)]
                        for i in present] + [p[torch.randint(len(p), (per_c,), device=dev)]
                                             for p in plan_pools])
        b = batch(ix)
        with amp():
            lg = all_head_logits(policy, b['state'])
            v_loss = (policy.value_loss(b['state'], b['ret']) if a.arch == 'entity_set_v2'
                      else nn.functional.mse_loss(policy.trunk(b['state'])[1], b['ret']))
        loss = soft_nll(lg, hard_targets(b) if a.hard else b).mean() + a.value_coef * v_loss.float()
        opt.zero_grad(set_to_none=True)
        loss.backward()
        nn.utils.clip_grad_norm_(policy.parameters(), 1.0)
        opt.step()
        sched.step()
        run.append(loss.detach())
        if step % a.eval_every == 0 or step == a.steps:
            nll, full, acc, per = validate()
            log.info('step %d train %.4f val_nll %.4f full_agree %.3f %s (%.0fs)', step,
                     torch.stack(run).mean().item(), nll, full, acc, time.time() - t0)
            hist.append({'step': step, 'val_nll': nll, 'full': full, 'acc': acc, 'per_faction': per})
            run = []
            if len(plan_va):
                log.info('  plan agreement %s', validate_plans())
            # with plan data the ordinary score alone would pick the start: keep the last
            if nll < best or cells:
                best = nll
                cpu = {k: v.detach().cpu().clone() for k, v in policy.state_dict().items()}
    policy.load_state_dict(cpu)
    policy.cpu().export_json(out)
    out.with_suffix('.hist.json').write_text(json.dumps({'args': vars(a), 'history': hist}, indent=1))
    last = hist[-1] if cells else min(hist, key=lambda h: h['val_nll'])
    log.info('best step %d val_nll %.4f full %.3f -> %s', last['step'], best, last['full'], out)
    for f, (n, g) in last['per_faction'].items():
        log.info('  %-11s nll %.3f full_agree %.3f', f, n, g)


if __name__ == '__main__':
    main()
