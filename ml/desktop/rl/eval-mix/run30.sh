#!/usr/bin/env bash
# Held-out evals for the 30-wave arm (same seed sets as run.sh).
cd /mnt/d/Work/tower_defence/ml/desktop/rl
export RL_DISABLED_KINDS=sell
ev() {
  local tag=$1 p=$2 f=$3 t=$4; shift 4
  python3 eval_protocol.py --policy $p --faction $f --stochastic --temperature $t --workers 26 --out eval-mix/$tag.json "$@" > /dev/null
  python3 -c "import json,collections;d=json.load(open('eval-mix/$tag.json'));print('$tag',d['wins'],'/',d['episodes'],round(100*d['win_rate'],1),'+-',round(100*d['win_rate_stderr'],1),'wave',round(d['avg_wave'],1),d['per_map'])"
}
for F in mechanical:1.0 arcane:0.7; do
  IFS=: read f t <<<"$F"
  ev $f-mix25-std30 policy-s2-$f-mix25-best.json $f $t --waves 30 --repeats 5 --seed-start 7
  ev $f-mix30-std30 policy-s2-$f-mix30-best.json $f $t --waves 30 --repeats 5 --seed-start 7
  ev $f-mix30-std20 policy-s2-$f-mix30-best.json $f $t --repeats 10 --seed-start 7
  ev $f-mix30-random policy-s2-$f-mix30-best.json $f $t --repeats 2 --maps random --n-seeds 200 --episodes 200 --seed-start 100007
done
echo ALL EVALS DONE
