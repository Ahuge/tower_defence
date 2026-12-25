#!/usr/bin/env bash
# Full schema-2 pipeline for one faction, from its legacy (schema-1) policy:
#   1. soft distillation data from the legacy teacher (gen_sbc.sh)
#   2. soft distillation -> policy-s2-<f>-soft.json
#   3. step 1: PPO from the soft policy, soft teacher anchor faded 1 -> 0,
#      no shaping bonuses (softrl-none, the recipe that worked for Mechanical);
#      60 iterations. Checkpoint selection every 20 iterations on 400 sampled
#      games (step 2: 400 standard + 100 Random). The first three factions
#      (void, cypherpunk, psionic) ran 100 iterations with selection every 10
#      on 800 (+200 Random); with three factions sharing the CPU those evals
#      dominated wall time.
#   4. step 2: widened to state v2, 25-wave matches on a map mix (maps the
#      legacy bot loses at 2x, Random at ~25%), late-wave reward 0.3
#   5. held-out evals of legacy, step 1 and step 2: standard maps at 20
#      waves (800 games, seeds 7+), at 30 waves (400), Random maps (400,
#      seeds 100007+). Results: eval-all/<f>.txt
# Every stage is skipped when finished, and a training stage that was cut
# off resumes from its newest checkpoint, so a rerun picks up where it stopped.
#
# Usage: ml/desktop/rl/pipeline_faction.sh <faction> [workers]
set -uo pipefail
F=$1; W=${2:-8}; T=1.0
cd /mnt/d/Work/tower_defence
RL=ml/desktop/rl
LEGACY=public/rl-policies/policy-$F-multimap.json
LOG=$RL/eval-all/$F.pipeline.log
mkdir -p $RL/eval-all
say() { echo "$(date '+%F %T') [$F] $*" | tee -a $LOG; }
export RL_DISABLED_KINDS=sell
# A training stage is finished when its log says so; otherwise it resumes
# from its newest checkpoint (the machine sleeping or rebooting kills runs).
stage_done() { grep -q "Restored best eval policy" "$1" 2>/dev/null; }
# The first three factions started step 2 with the heavier selection evals
# (every 10 iterations, 800 standard + 200 Random); a resumed run must keep
# them, or new eval counts are compared against the old best's larger ones.
case $F in
  void|cypherpunk|psionic) S2_EVERY=10 S2_REP=10 S2_RAND=200 ;;
  *) S2_EVERY=20 S2_REP=5 S2_RAND=100 ;;
esac
resume_arg() { local ck; ck=$(ls "$1"/ppo-*-iter*.pt 2>/dev/null | sort -V | tail -1); [ -n "$ck" ] && echo "--resume $ck"; }

# 1. distillation data
if ! ls $RL/sbc-soft/$F/sto-*.jsonl >/dev/null 2>&1; then
  say "generating soft distillation data"
  $RL/gen_sbc.sh $F $LEGACY $RL/sbc-soft/$F 10 >> $LOG 2>&1 || { say "gen_sbc failed"; exit 1; }
fi

# 2. distillation
if [ ! -f $RL/policy-s2-$F-soft.json ]; then
  say "distilling"
  OMP_NUM_THREADS=4 python3 $RL/distill_structured.py --soft --data "$RL/sbc-soft/$F/*.jsonl" \
    --out $RL/policy-s2-$F-soft.json > $RL/distill-$F-soft.log 2>&1 || { say "distill failed"; exit 1; }
fi

# 3. step 1
if ! stage_done $RL/train-s2-$F-softrl-none.log; then
  R1=$(resume_arg $RL/ckpt-s2-$F-softrl-none)
  say "step 1 (softrl-none) $R1"
  env OMP_NUM_THREADS=3 MKL_NUM_THREADS=3 \
    RL_REWARD_BUILD_COEF=0 RL_REWARD_MAZE_COEF=0 RL_REWARD_EXPOSURE_COEF=0 \
    python3 $RL/train_ppo.py --structured --faction $F --total-iters 60 $R1 \
    --init-policy $RL/policy-s2-$F-soft.json --map all \
    --iters 60 --episodes-per-iter 64 --workers $W \
    --lr 1e-4 --lr-final 3e-5 --entropy-coef 0.003 --entropy-final 0.002 --target-kl 0.01 \
    --critic-warmup 8 --eval-every 20 --eval-protocol --eval-episodes 80 \
    --eval-stochastic --eval-temperature $T --eval-repeats 5 \
    --anchor-data "$RL/sbc-soft/$F/*.jsonl" --anchor-soft --anchor-coef 1.0 --anchor-final 0.0 \
    --policy-out $RL/policy-s2-$F-softrl-none.json \
    --ckpt-dir $RL/ckpt-s2-$F-softrl-none --traj-dir $RL/traj-s2-$F-softrl-none \
    >> $RL/train-s2-$F-softrl-none.log 2>&1 < /dev/null || { say "step 1 failed"; exit 1; }
fi

# 4. step 2: map mix from the legacy per-map results (eval-legacy/<f>.json)
if ! stage_done $RL/train-s2-$F-v2w25.log; then
  R2=$(resume_arg $RL/ckpt-s2-$F-v2w25)
  [ -f $RL/policy-s2-$F-softrl-v2init.json ] || python3 $RL/widen_structured_state.py $RL/policy-s2-$F-softrl-none-best.json $RL/policy-s2-$F-softrl-v2init.json --to 2 >> $LOG 2>&1
  MAPS=$(python3 - "$RL/eval-legacy/$F.json" <<'PY'
import json, sys
pm = json.load(open(sys.argv[1]))['per_map']
out = []
for m, r in sorted(pm.items()):
    w, n = (int(x) for x in r.split('/'))
    out += [m] * (2 if w / n < 0.5 else 1)
out += ['random'] * max(3, round(len(out) / 3))
print(','.join(out))
PY
)
  say "step 2 (v2w25) maps=$MAPS $R2"
  env OMP_NUM_THREADS=3 MKL_NUM_THREADS=3 RL_WAVE_COUNT=25 \
    RL_REWARD_WAVE_LATE=0.3 RL_REWARD_LATE_FROM=20 \
    RL_REWARD_BUILD_COEF=0 RL_REWARD_MAZE_COEF=0 RL_REWARD_EXPOSURE_COEF=0 \
    python3 $RL/train_ppo.py --structured --faction $F --total-iters 100 $R2 \
    --init-policy $RL/policy-s2-$F-softrl-v2init.json --map $MAPS --map-sample \
    --iters 100 --episodes-per-iter 96 --workers $W \
    --lr 6e-5 --lr-final 2e-5 --entropy-coef 0.002 --entropy-final 0.002 --target-kl 0.01 \
    --critic-warmup 8 --eval-every $S2_EVERY --eval-protocol --eval-episodes 80 \
    --eval-stochastic --eval-temperature $T --eval-repeats $S2_REP --eval-waves 25 \
    --eval-random-episodes $S2_RAND \
    --policy-out $RL/policy-s2-$F-v2w25.json \
    --ckpt-dir $RL/ckpt-s2-$F-v2w25 --traj-dir $RL/traj-s2-$F-v2w25 \
    >> $RL/train-s2-$F-v2w25.log 2>&1 < /dev/null || { say "step 2 failed"; exit 1; }
fi

# 5. held-out evals
ev() {
  local tag=$1 p=$2; shift 2
  local out=$RL/eval-all/$F-$tag.json
  if [ ! -f $out ]; then
    (cd $RL && python3 eval_protocol.py --policy $p --faction $F --stochastic --temperature $T \
      --workers $W --out eval-all/$F-$tag.json "$@" > /dev/null 2>&1) || { say "eval $tag failed"; return; }
  fi
  python3 -c "import json;d=json.load(open('$out'));print('$F-$tag',d['wins'],'/',d['episodes'],round(100*d['win_rate'],1),'+-',round(100*d['win_rate_stderr'],1),'wave',round(d['avg_wave'],1),d['per_map'])" >> $RL/eval-all/$F.txt
}
say "held-out evals"
: > $RL/eval-all/$F.txt
for pair in legacy:/mnt/d/Work/tower_defence/$LEGACY step1:policy-s2-$F-softrl-none-best.json step2:policy-s2-$F-v2w25-best.json; do
  tag=${pair%%:*}; p=${pair#*:}
  ev $tag-std20 $p --repeats 10 --seed-start 7
  ev $tag-std30 $p --waves 30 --repeats 5 --seed-start 7
  ev $tag-random $p --repeats 2 --maps random --n-seeds 200 --episodes 200 --seed-start 100007
done
say "done"
