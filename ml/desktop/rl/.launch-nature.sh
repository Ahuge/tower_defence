#!/usr/bin/env bash
# Nature schema-2, step 1: PPO from the soft-distilled policy (the recipe that
# worked best for Mechanical: softrl-none = soft teacher anchor faded 1 -> 0,
# no shaping bonuses), scored on the 800-game sampled protocol at T 1.0.
cd /mnt/d/Work/tower_defence
F=nature N=softrl-none
setsid env OMP_NUM_THREADS=3 MKL_NUM_THREADS=3 RL_DISABLED_KINDS=sell \
  RL_REWARD_BUILD_COEF=0 RL_REWARD_MAZE_COEF=0 RL_REWARD_EXPOSURE_COEF=0 \
  nohup python3 ml/desktop/rl/train_ppo.py --structured --faction $F --total-iters 100 \
  --init-policy ml/desktop/rl/policy-s2-$F-soft.json --map all \
  --iters 100 --episodes-per-iter 64 --workers 12 \
  --lr 1e-4 --lr-final 3e-5 --entropy-coef 0.003 --entropy-final 0.002 --target-kl 0.01 \
  --critic-warmup 8 --eval-every 10 --eval-protocol --eval-episodes 80 \
  --eval-stochastic --eval-temperature 1.0 --eval-repeats 10 \
  --anchor-data "ml/desktop/rl/sbc-soft/$F/*.jsonl" --anchor-soft --anchor-coef 1.0 --anchor-final 0.0 \
  --policy-out ml/desktop/rl/policy-s2-$F-$N.json \
  --ckpt-dir ml/desktop/rl/ckpt-s2-$F-$N --traj-dir ml/desktop/rl/traj-s2-$F-$N \
  >> ml/desktop/rl/train-s2-$F-$N.log 2>&1 < /dev/null &
