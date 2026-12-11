#!/usr/bin/env bash
# Survey the legacy (schema-1) multimap teachers: sampled, 160 games each on the standard maps.
cd /mnt/d/Work/tower_defence/ml/desktop/rl
export RL_DISABLED_KINDS=sell
for f in aliens celestial cypherpunk harmonic infernal military nature psionic void; do
  python3 eval_protocol.py --policy /mnt/d/Work/tower_defence/public/rl-policies/policy-$f-multimap.json --faction $f --stochastic --temperature 1.0 --workers 26 --repeats 2 --seed-start 7 --out eval-legacy/$f.json > eval-legacy/$f.log 2>&1
  python3 -c "import json;d=json.load(open('eval-legacy/$f.json'));print('$f',d['wins'],'/',d['episodes'],round(100*d['win_rate'],1),'wave',round(d['avg_wave'],1),d['per_map'])" || echo "$f FAILED"
done
echo SURVEY DONE
