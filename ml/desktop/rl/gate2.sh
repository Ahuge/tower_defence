#!/usr/bin/env bash
# Phase 2 formal gate on the one-shot seed set 970019. Resumable per arm.
set -euo pipefail
cd "$(dirname "$0")"
[ -f es2/models/flatall.json ] || python3 train_dagger.py --arch flat --data es2/data/r0,es2/data/r1,es2/data/r2 \
  --out es2/models/flatall.json > es2/models/flatall.log 2>&1
for p in teacher:teacher flatall:es2/models/flatall.json shared_big:es2/models/shared_big.json r2:es2/models/r2.json; do
  python3 eval_gate2.py --name ${p%%:*} --policy ${p#*:} --seed-start 970019 --games 80 \
    --arms std30,end60,rstd30,rend60 --workers 24 >> es2/gate2.log 2>&1
  echo "$(date '+%T') gate ${p%%:*} done"
done
