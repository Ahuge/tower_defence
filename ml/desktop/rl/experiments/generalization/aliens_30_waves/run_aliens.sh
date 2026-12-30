# Aliens-only fine-tune from the installed shared bot, taught by 30-wave plans.
set -e
cd /mnt/d/Work/tower_defence/ml/desktop/rl
T=es2/ppo/p4/it80.json
P=es2/plans30
python collect_plans.py --driver plan --teacher $T --plans $P --out es2/data/al_plan0 --games20 32 --games30 32 --seed-base 2100000 --workers 27
python collect_dagger.py --driver teacher --teacher $T --factions aliens --skip-plans $P --out es2/data/al_hold --games 240 --seed-base 2450000 --temperature 1 --workers 27
python train_dagger.py --arch flat --init $T --data es2/data/al_hold --plan-data es2/data/al_plan0 --plan-frac 0.6 --out es2/models/al0.json --steps 6000 --lr 3e-4 --warmup 200
for r in 1 2 3 4; do
  prev=es2/models/al$((r-1)).json
  python collect_plans.py --driver $prev --teacher $T --plans $P --out es2/data/al_plan$r --games20 32 --games30 32 --seed-base $((2100000+50000*r)) --workers 27
  D=es2/data/al_plan0; for i in $(seq 1 $r); do D=$D,es2/data/al_plan$i; done
  python train_dagger.py --arch flat --init $prev --data es2/data/al_hold --plan-data $D --plan-frac 0.6 --out es2/models/al$r.json --steps 8000 --lr 3e-4 --warmup 200
done
for n in al2 al4; do
  mkdir -p es2/cand/$n
  python export_live_policy.py --policy es2/models/$n.json --faction aliens --temperature 0.7 --out es2/cand/$n/policy-aliens-s2.json
  python eval_promotion.py --candidate $n=es2/cand/$n --seed-start 4950001 --games 80 --arms std20,std30,rstd30,rend60 --factions aliens --workers 27
done
echo ALIENS IMITATION DONE
