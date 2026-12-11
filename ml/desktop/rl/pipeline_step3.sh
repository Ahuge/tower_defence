#!/usr/bin/env bash
# Step 3 for a faction whose step 2 (25-wave map mix) gained but traded away
# something: 100 more iterations on 30-wave matches (the game's default
# length) from the step-2 best, same map mix, late-wave reward 0.3. This is
# the step that took Arcane/Mechanical from mix25 to mix30. Resumes after a
# sleep like pipeline_faction.sh. Held-out evals as step 3 in eval-all/<f>.txt.
#
# Usage: ml/desktop/rl/pipeline_step3.sh <faction> [workers]
set -uo pipefail
F=$1; W=${2:-8}; T=1.0
cd /mnt/d/Work/tower_defence
RL=ml/desktop/rl
LOG=$RL/eval-all/$F.pipeline.log
say() { echo "$(date '+%F %T') [$F] $*" | tee -a $LOG; }
export RL_DISABLED_KINDS=sell
stage_done() { grep -q "Restored best eval policy" "$1" 2>/dev/null; }
resume_arg() { local ck; ck=$(ls "$1"/ppo-*-iter*.pt 2>/dev/null | sort -V | tail -1); [ -n "$ck" ] && echo "--resume $ck"; }
MAPS=$(grep -o "step 2 (v2w25) maps=[^ ]*" $LOG | head -1 | sed 's/.*maps=//')
[ -n "$MAPS" ] || { say "step 3: no step-2 map mix in log"; exit 1; }
if ! stage_done $RL/train-s2-$F-v2w30.log; then
  R3=$(resume_arg $RL/ckpt-s2-$F-v2w30)
  say "step 3 (v2w30) $R3"
  env OMP_NUM_THREADS=3 MKL_NUM_THREADS=3 RL_WAVE_COUNT=30 \
    RL_REWARD_WAVE_LATE=0.3 RL_REWARD_LATE_FROM=20 \
    RL_REWARD_BUILD_COEF=0 RL_REWARD_MAZE_COEF=0 RL_REWARD_EXPOSURE_COEF=0 \
    python3 $RL/train_ppo.py --structured --faction $F --total-iters 100 $R3 \
    --init-policy $RL/policy-s2-$F-v2w25-best.json --map $MAPS --map-sample \
    --iters 100 --episodes-per-iter 96 --workers $W \
    --lr 6e-5 --lr-final 2e-5 --entropy-coef 0.002 --entropy-final 0.002 --target-kl 0.01 \
    --critic-warmup 8 --eval-every 20 --eval-protocol --eval-episodes 80 \
    --eval-stochastic --eval-temperature $T --eval-repeats 5 --eval-waves 30 \
    --eval-random-episodes 100 \
    --policy-out $RL/policy-s2-$F-v2w30.json \
    --ckpt-dir $RL/ckpt-s2-$F-v2w30 --traj-dir $RL/traj-s2-$F-v2w30 \
    >> $RL/train-s2-$F-v2w30.log 2>&1 < /dev/null || { say "step 3 failed"; exit 1; }
fi
say "step 3 held-out evals"
ev() {
  local tag=$1 p=$2; shift 2
  local out=$RL/eval-all/$F-$tag.json
  [ -f $out ] || (cd $RL && python3 eval_protocol.py --policy $p --faction $F --stochastic --temperature $T \
      --workers $W --out eval-all/$F-$tag.json "$@" > /dev/null 2>&1) || { say "eval $tag failed"; return; }
  python3 -c "import json;d=json.load(open('$out'));print('$F-$tag',d['wins'],'/',d['episodes'],round(100*d['win_rate'],1),'+-',round(100*d['win_rate_stderr'],1),'wave',round(d['avg_wave'],1),d['per_map'])" >> $RL/eval-all/$F.txt
}
P=policy-s2-$F-v2w30-best.json
ev step3-std20 $P --repeats 10 --seed-start 7
ev step3-std30 $P --waves 30 --repeats 5 --seed-start 7
ev step3-random $P --repeats 2 --maps random --n-seeds 200 --episodes 200 --seed-start 100007
say "step 3 done"
