#!/usr/bin/env bash
# Parallel distillation-data generation: gen_sbc.sh <faction> <teacher.json> <outdir> [workers]
# Deterministic teacher on seeds 30000+ and stochastic teacher on 40000+
# (never the 100..2500 eval seeds). 8 maps cycled per worker.
set -euo pipefail
FACTION=$1; TEACHER=$2; OUTDIR=$3; WORKERS=${4:-14}
DET_PER=${DET_PER:-24}; STO_PER=${STO_PER:-48}
cd "$(dirname "$0")/../../.."
mkdir -p "$OUTDIR"
pids=()
for w in $(seq 0 $((WORKERS-1))); do
  det=$(python3 -c "print(','.join(str(30000+$w*1000+i) for i in range($DET_PER)))")
  sto=$(python3 -c "print(','.join(str(40000+$w*1000+i) for i in range($STO_PER)))")
  ( node --import tsx ml/desktop/rl/generate_structured_bc.mts --teacher "$TEACHER" --faction "$FACTION" \
      --seeds "$det" --map-offset $w --out "$OUTDIR/det-$w.jsonl" > "$OUTDIR/det-$w.log" 2>&1 && \
    node --import tsx ml/desktop/rl/generate_structured_bc.mts --teacher "$TEACHER" --faction "$FACTION" \
      --seeds "$sto" --map-offset $w --stochastic --out "$OUTDIR/sto-$w.jsonl" > "$OUTDIR/sto-$w.log" 2>&1 ) &
  pids+=($!)
done
fail=0
for p in "${pids[@]}"; do wait "$p" || fail=1; done
grep -h "teacher wins" "$OUTDIR"/*.log
exit $fail
