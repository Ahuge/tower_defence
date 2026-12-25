#!/usr/bin/env bash
# 30-wave regression fix, two arms from the step-1 policy (widened to v2):
#   arm sel   — 30-wave map-mix PPO, checkpoint selection guarded so
#               standard-map 30-wave wins can't drop below 95% of the start
#   arm wave  — the same plus discounting per game wave (0.97/wave,
#               GAE lambda 0.85/wave) instead of per decision
# Everything else (maps, seeds, lr, reward, iterations) is identical, so the
# difference between the arms is the discount alone. Held-out evals go to
# eval-all/<f>.txt as <arm>-std20/std30/random.
#
# Usage: ml/desktop/rl/pipeline_wave_discount.sh <faction> <sel|wave> [workers]
set -uo pipefail
F=$1; ARM=$2; W=${3:-12}; T=1.0
cd /mnt/d/Work/tower_defence
RL=ml/desktop/rl
LOG=$RL/eval-all/$F.pipeline.log
say() { echo "$(date '+%F %T') [$F/$ARM] $*" | tee -a $LOG; }
export RL_DISABLED_KINDS=sell
[ -f $RL/eval-all/SKIP-$F ] && { say "skipped ($RL/eval-all/SKIP-$F)"; exit 0; }
stage_done() { grep -q "Restored best eval policy" "$1" 2>/dev/null; }
resume_arg() { local ck; ck=$(ls "$1"/ppo-*-iter*.pt 2>/dev/null | sort -V | tail -1); [ -n "$ck" ] && echo "--resume $ck"; }
MAPS=$(grep -o "step 2 (v2w25) maps=[^ ]*" $LOG | head -1 | sed 's/.*maps=//')
[ -n "$MAPS" ] || { say "no step-2 map mix in log"; exit 1; }
case $ARM in
  sel) EXTRA="" ;;
  wave) EXTRA="--wave-gamma 0.97 --wave-lambda 0.85" ;;
  *) echo "arm must be sel or wave"; exit 1 ;;
esac
N=$F-g30$ARM
if ! stage_done $RL/train-s2-$N.log; then
  R=$(resume_arg $RL/ckpt-s2-$N)
  say "train $N maps=$MAPS $EXTRA $R"
  env OMP_NUM_THREADS=3 MKL_NUM_THREADS=3 RL_WAVE_COUNT=30 \
    RL_REWARD_WAVE_LATE=0.3 RL_REWARD_LATE_FROM=20 \
    RL_REWARD_BUILD_COEF=0 RL_REWARD_MAZE_COEF=0 RL_REWARD_EXPOSURE_COEF=0 \
    python3 $RL/train_ppo.py --structured --faction $F --total-iters 100 $R \
    --init-policy $RL/policy-s2-$F-softrl-v2init.json --map $MAPS --map-sample \
    --iters 100 --episodes-per-iter 96 --workers $W \
    --lr 6e-5 --lr-final 2e-5 --entropy-coef 0.002 --entropy-final 0.002 --target-kl 0.01 \
    --critic-warmup 16 --eval-every 20 --eval-protocol --eval-episodes 80 \
    --eval-stochastic --eval-temperature $T --eval-repeats 5 --eval-waves 30 \
    --eval-random-episodes 100 --eval-guard-frac 0.95 $EXTRA \
    --policy-out $RL/policy-s2-$N.json \
    --ckpt-dir $RL/ckpt-s2-$N --traj-dir $RL/traj-s2-$N \
    >> $RL/train-s2-$N.log 2>&1 < /dev/null || { say "train failed"; exit 1; }
fi
say "held-out evals"
ev() {
  local tag=$1 p=$2; shift 2
  local out=$RL/eval-all/$F-$tag.json
  [ -f $out ] || (cd $RL && python3 eval_protocol.py --policy $p --faction $F --stochastic --temperature $T \
      --workers $W --out eval-all/$F-$tag.json "$@" > /dev/null 2>&1) || { say "eval $tag failed"; return; }
  python3 -c "import json;d=json.load(open('$out'));print('$F-$tag',d['wins'],'/',d['episodes'],round(100*d['win_rate'],1),'+-',round(100*d['win_rate_stderr'],1),'wave',round(d['avg_wave'],1),d['per_map'])" >> $RL/eval-all/$F.txt
}
P=policy-s2-$N-best.json
ev g30$ARM-std30 $P --waves 30 --repeats 5 --seed-start 7
ev g30$ARM-random $P --repeats 2 --maps random --n-seeds 200 --episodes 200 --seed-start 100007
ev g30$ARM-std20 $P --repeats 10 --seed-start 7
say "done"
