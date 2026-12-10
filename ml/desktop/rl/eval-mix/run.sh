#!/usr/bin/env bash
# Held-out evals for the mix runs: fresh standard seeds 7.. (never used for
# selection) and Random maps on seeds 100007.. (outside training < 100000 and
# selection 200007..).
cd /mnt/d/Work/tower_defence/ml/desktop/rl
export RL_DISABLED_KINDS=sell
ev() { # tag policy faction T extra...
  local tag=$1 p=$2 f=$3 t=$4; shift 4
  python3 eval_protocol.py --policy $p --faction $f --stochastic --temperature $t --workers 26 --out eval-mix/$tag.json "$@" > /dev/null
  python3 -c "import json;d=json.load(open('eval-mix/$tag.json'));print('$tag',d['wins'],'/',d['episodes'],round(100*d['win_rate'],1),'+-',round(100*d['win_rate_stderr'],1),'wave',round(d['avg_wave'],1),d['per_map'])"
}
for F in mechanical:1.0:policy-s2-mechanical-softrl-none-best.json arcane:0.7:policy-s2-arcane-softrl-low-best.json; do
  IFS=: read f t p <<<"$F"
  ev $f-start-std25 $p $f $t --waves 25 --repeats 5 --seed-start 7
  for a in mix20 mix25; do
    q=policy-s2-$f-$a-best.json
    ev $f-$a-std20 $q $f $t --repeats 10 --seed-start 7
    ev $f-$a-random $q $f $t --repeats 2 --maps random --n-seeds 200 --episodes 200 --seed-start 100007
    ev $f-$a-std25 $q $f $t --waves 25 --repeats 5 --seed-start 7
  done
done
echo ALL EVALS DONE
