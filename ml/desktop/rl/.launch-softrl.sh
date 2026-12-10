#!/usr/bin/env bash
# Step 1: PPO from the soft (sampling) schema-2 policy, soft teacher anchor
# faded 1 -> 0, scored by the 800-game sampled protocol.
cd /mnt/d/Work/tower_defence
# RESUME=1 resumes each run from its latest checkpoint (same schedules).
launch() { # name faction evalT shapingScale
  local N=$1 F=$2 T=$3 S=$4 R=""
  if [ -n "$RESUME" ]; then
    local ck=$(ls ml/desktop/rl/ckpt-s2-$F-$N/ppo-$F-iter*.pt | sort -V | tail -1)
    R="--resume $ck"
  fi
  # setsid: own session. OMP/MKL=3: four runs share the CPU; unlimited torch
  # threads oversubscribed it (~6 cores each spinning in PPO updates).
  setsid env OMP_NUM_THREADS=3 MKL_NUM_THREADS=3 RL_DISABLED_KINDS=sell \
    RL_REWARD_BUILD_COEF=$(python3 -c "print(0.002*$S)") \
    RL_REWARD_MAZE_COEF=$(python3 -c "print(0.04*$S)") \
    RL_REWARD_EXPOSURE_COEF=$(python3 -c "print(0.005*$S)") \
    nohup python3 ml/desktop/rl/train_ppo.py --structured --faction $F $R --total-iters 100 \
    --init-policy ml/desktop/rl/policy-s2-$F-soft.json --map all \
    --iters 100 --episodes-per-iter 64 --workers 6 \
    --lr 1e-4 --lr-final 3e-5 --entropy-coef 0.003 --entropy-final 0.002 --target-kl 0.01 \
    --critic-warmup 8 --eval-every 10 --eval-protocol --eval-episodes 80 \
    --eval-stochastic --eval-temperature $T --eval-repeats 10 \
    --anchor-data "ml/desktop/rl/sbc-soft/$F/*.jsonl" --anchor-soft --anchor-coef 1.0 --anchor-final 0.0 \
    --policy-out ml/desktop/rl/policy-s2-$F-$N.json \
    --ckpt-dir ml/desktop/rl/ckpt-s2-$F-$N --traj-dir ml/desktop/rl/traj-s2-$F-$N \
    >> ml/desktop/rl/train-s2-$F-$N.log 2>&1 < /dev/null &
}
launch softrl-low arcane 0.7 0.1
launch softrl-none arcane 0.7 0
launch softrl-low mechanical 1.0 0.1
launch softrl-none mechanical 1.0 0
