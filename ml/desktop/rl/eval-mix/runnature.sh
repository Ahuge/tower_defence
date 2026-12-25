#!/usr/bin/env bash
# Held-out: Nature legacy vs schema-2 step-1 (softrl-none) vs v2w20, standard 20 waves + Random.
cd /mnt/d/Work/tower_defence/ml/desktop/rl
export RL_DISABLED_KINDS=sell
ev() {
  local tag=$1 p=$2; shift 2
  python3 eval_protocol.py --policy $p --faction nature --stochastic --temperature 1.0 --workers 26 --out eval-mix/$tag.json "$@" > /dev/null
  python3 -c "import json;d=json.load(open('eval-mix/$tag.json'));print('$tag',d['wins'],'/',d['episodes'],round(100*d['win_rate'],1),'+-',round(100*d['win_rate_stderr'],1),'wave',round(d['avg_wave'],1),d['per_map'])"
}
for r in softrl-none-best v2w20-best; do
  ev nature-$r-std20 policy-s2-nature-$r.json --repeats 10 --seed-start 7
  ev nature-$r-random policy-s2-nature-$r.json --repeats 2 --maps random --n-seeds 200 --episodes 200 --seed-start 100007
done
ev nature-legacy-std20 /mnt/d/Work/tower_defence/public/rl-policies/policy-nature-multimap.json --repeats 10 --seed-start 7
echo ALL EVALS DONE
