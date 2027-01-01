#!/usr/bin/env bash
# Fresh Random-map seed range (300007+, unused by training, selection or the report set):
# 1600 games each for live mix30, v2w30, and v2w30 with the tower-value inputs zeroed (noval).
cd /mnt/d/Work/tower_defence/ml/desktop/rl
export RL_DISABLED_KINDS=sell
for F in mechanical:1.0 arcane:0.7; do
  IFS=: read f t <<<"$F"
  for r in mix30-best v2w30-best v2w30-noval; do
    tag=$f-$r-rand1600
    python3 eval_protocol.py --policy policy-s2-$f-$r.json --faction $f --stochastic --temperature $t --workers 26 --maps random --n-seeds 800 --episodes 800 --repeats 2 --seed-start 300007 --out eval-mix/$tag.json > /dev/null
    python3 -c "import json;d=json.load(open('eval-mix/$tag.json'));print('$tag',d['wins'],'/',d['episodes'],round(100*d['win_rate'],1),'+-',round(100*d['win_rate_stderr'],1),'wave',round(d['avg_wave'],2))"
  done
done
echo ALL EVALS DONE
