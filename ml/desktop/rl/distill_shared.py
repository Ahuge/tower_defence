"""Distill per-faction schema-2 teachers into one shared state-v8 flat policy."""
"""Distill per-faction schema-2 teachers into one shared state-v8 flat policy.

Reads trajectory JSONL files (run_episode format) generated with teachers
widened to state v8, pads nothing (all states must already be 928-dim), and
fits one StructuredActorCritic by supervised joint log-prob + value MSE.
"""
import argparse, glob, json, logging, math, random, time
from pathlib import Path
import numpy as np
import torch
import torch.nn as nn
import sys
sys.path.insert(0, str(Path(__file__).resolve().parent))
from env import STRUCTURED_STATE_DIM_V8, STRUCTURED_HEAD_DIM
from policy import StructuredActorCritic

logging.basicConfig(level=logging.INFO, format='%(asctime)s %(levelname)s %(message)s')
log=logging.getLogger(__name__)

def load_eps(pattern):
    eps=[]
    for fn in sorted(glob.glob(pattern)):
        cur=[]; key=None
        for line in open(fn):
            line=line.strip()
            if not line: continue
            r=json.loads(line)
            if 'heads' not in r or 'state' not in r: continue
            k=(fn, r.get('episode',0))
            if key is not None and k!=key:
                eps.append(cur); cur=[]
            key=k; cur.append(r)
        if cur: eps.append(cur)
    return eps

def returns_for(ep,gamma=0.99):
    g=0.0; out=[]
    for r in reversed(ep):
        g=r.get('reward',0.0)+gamma*g*(0.0 if r.get('done') else 1.0)
        out.append(g)
    out.reverse(); return out

def main():
    ap=argparse.ArgumentParser()
    ap.add_argument('--data', required=True)
    ap.add_argument('--out', required=True)
    ap.add_argument('--hidden', type=int, default=256)
    ap.add_argument('--epochs', type=int, default=8)
    ap.add_argument('--batch', type=int, default=256)
    ap.add_argument('--lr', type=float, default=3e-4)
    ap.add_argument('--val-every', type=int, default=10)
    ap.add_argument('--seed', type=int, default=0)
    a=ap.parse_args()
    torch.manual_seed(a.seed); random.seed(a.seed); np.random.seed(a.seed)
    torch.set_num_threads(4)
    eps=load_eps(a.data)
    log.info('loaded %d trajectories from %s', len(eps), a.data)
    # Split by episode order (files sorted); 90/10.
    val_idx=set(range(0, len(eps), a.val_every))
    states=[]; masks=[]; heads=[]; rets=[]; is_val=[]
    for i,ep in enumerate(eps):
        rs=returns_for(ep)
        for r,ret in zip(ep,rs):
            states.append(r['state']); masks.append(r['mask']); heads.append(r['heads']); rets.append(ret); is_val.append(i in val_idx)
    states=torch.tensor(states,dtype=torch.float32); masks=torch.tensor(masks,dtype=torch.float32)
    heads=torch.tensor(heads,dtype=torch.long); rets=torch.tensor(rets,dtype=torch.float32)
    is_val=torch.tensor(is_val,dtype=torch.bool)
    log.info('examples %d val %d state_dim %d', len(states), int(is_val.sum()), states.shape[1])
    assert states.shape[1]==STRUCTURED_STATE_DIM_V8
    tr=~is_val; va=is_val
    policy=StructuredActorCritic(state_dim=STRUCTURED_STATE_DIM_V8, hidden=a.hidden)
    opt=torch.optim.AdamW(policy.parameters(), lr=a.lr, weight_decay=1e-4)
    idx=torch.where(tr)[0]
    best=float('inf'); best_state=None; out=Path(a.out)
    out.parent.mkdir(parents=True,exist_ok=True)
    for epoch in range(a.epochs):
        policy.train(); perm=idx[torch.randperm(len(idx))]
        tot=0; n=0; t0=time.time()
        for i in range(0,len(perm),a.batch):
            b=perm[i:i+a.batch]
            lp,_,v=policy.evaluate(states[b],heads[b],masks[b])
            loss=-lp.mean()+0.05*nn.functional.mse_loss(v,rets[b])
            opt.zero_grad(); loss.backward(); opt.step()
            tot+=loss.item()*len(b); n+=len(b)
        policy.eval()
        with torch.no_grad():
            vids=torch.where(va)[0]
            vl=0; vn=0
            for i in range(0,len(vids),512):
                b=vids[i:i+512]
                lp,_,v=policy.evaluate(states[b],heads[b],masks[b])
                loss=-lp.mean()+0.05*nn.functional.mse_loss(v,rets[b])
                vl+=loss.item()*len(b); vn+=len(b)
        val_loss=vl/max(1,vn)
        log.info('epoch %d train %.4f val %.4f (%.1fs)',epoch,tot/max(1,n),val_loss,time.time()-t0)
        if val_loss<best:
            best=val_loss; policy.export_json(out)
    log.info('best val %.4f saved %s',best,out)

if __name__=='__main__': main()
