#!/usr/bin/env bash
# entity_set_v2 Phase 2 driver. Every stage skips work already on disk.
#   pipeline_dagger.sh r0            teacher data, soft/hard/flat students, dev evals
#   pipeline_dagger.sh dagger N      round N: student r(N-1) drives, teacher labels, retrain
set -euo pipefail
cd "$(dirname "$0")"
DEV=860003; LOG=es2/pipeline.log; W=${WORKERS:-20}
say() { echo "$(date '+%F %T') $*" | tee -a $LOG; }
train() { local n=$1; shift; for try in 1 2 3; do  # python on the WSL drive mount occasionally fails to start
    [ -f es2/models/$n.json ] || python3 train_dagger.py --out es2/models/$n.json "$@" > es2/models/$n.log 2>&1 || { sleep 20; continue; }
    break
  done
  [ -f es2/models/$n.json ] || { say "$n FAILED"; exit 1; }
  say "$n: $(grep 'best step' es2/models/$n.log | cut -c25-)"; }
ev() { local n=$1 p=$2; shift 2; python3 eval_gate2.py --name $n --policy $p --seed-start $DEV --workers $W "$@" >> es2/eval.log 2>&1; say "eval $n done"; }
case $1 in
r0)
  say "collect r0"
  python3 collect_dagger.py --driver teacher --out es2/data/r0 --games 480 --seed-base 2000000 --workers $W > es2/data/r0.log 2>&1
  train r0 --data es2/data/r0
  train r0hard --data es2/data/r0 --hard
  train r0flat --data es2/data/r0 --arch flat
  ev teacher teacher
  ev shared_big es2/models/shared_big.json
  ev r0 es2/models/r0.json
  ev r0hard es2/models/r0hard.json --modes g
  ev r0flat es2/models/r0flat.json --modes g
  ;;
dagger)
  N=$2; P=$((N-1)); D=es2/data/r0; for i in $(seq 1 $N); do D=$D,es2/data/r$i; done
  say "collect r$N (student r$P drives)"
  python3 collect_dagger.py --driver es2/models/r$P.json --out es2/data/r$N --games ${GAMES:-480} --temperature 1.0 \
    --seed-base $((2000000 + 200000*N)) --workers $W > es2/data/r$N.log 2>&1
  train r$N --data $D
  ev r$N es2/models/r$N.json
  ;;
esac
say "stage $* complete"
