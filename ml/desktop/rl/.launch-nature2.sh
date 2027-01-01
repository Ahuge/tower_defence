#!/usr/bin/env bash
# Nature step 2 (same recipe as .launch-v2.sh). Structured state v2 (per-tower value: path cells in range, damage per
# passing creep, upgrade gain and gain per gold) + late-wave reward.
# From the mix30 best policies widened to v2 (zero weights on the new
# inputs, so they start identical), 100 iterations of 30-wave matches on
# the same map mix. Waves past 20 pay RL_REWARD_WAVE_LATE=0.3 (0.1 before),
# so dying at wave 28 is worth clearly more than dying at wave 16.
cd /mnt/d/Work/tower_defence
MECH_MAPS=crossroads,crossroads,fortress,fortress,gauntlet,gauntlet,spiral,spiral,islands,plains,serpentine,siege,random,random,random,random
ARC_MAPS=crossroads,fortress,gauntlet,gauntlet,islands,plains,serpentine,siege,spiral,random,random,random,random
launch() { # name faction evalT initPolicy waves maps
  local N=$1 F=$2 T=$3 I=$4 W=$5 M=$6
  setsid env OMP_NUM_THREADS=3 MKL_NUM_THREADS=3 RL_DISABLED_KINDS=sell RL_WAVE_COUNT=$W \
    RL_REWARD_WAVE_LATE=0.3 RL_REWARD_LATE_FROM=20 \
    RL_REWARD_BUILD_COEF=0 RL_REWARD_MAZE_COEF=0 RL_REWARD_EXPOSURE_COEF=0 \
    nohup python3 ml/desktop/rl/train_ppo.py --structured --faction $F --total-iters 100 \
    --init-policy ml/desktop/rl/$I --map $M --map-sample \
    --iters 100 --episodes-per-iter 96 --workers 8 \
    --lr 6e-5 --lr-final 2e-5 --entropy-coef 0.002 --entropy-final 0.002 --target-kl 0.01 \
    --critic-warmup 8 --eval-every 10 --eval-protocol --eval-episodes 80 \
    --eval-stochastic --eval-temperature $T --eval-repeats 10 --eval-waves $W \
    --eval-random-episodes 200 \
    --policy-out ml/desktop/rl/policy-s2-$F-$N.json \
    --ckpt-dir ml/desktop/rl/ckpt-s2-$F-$N --traj-dir ml/desktop/rl/traj-s2-$F-$N \
    >> ml/desktop/rl/train-s2-$F-$N.log 2>&1 < /dev/null &
}
NAT_MAPS=crossroads,crossroads,fortress,fortress,gauntlet,gauntlet,spiral,spiral,islands,plains,serpentine,siege,random,random,random,random
# Nature: from the step-1 best (softrl-none) widened to v2; a 25- and a 20-wave arm.
# (A 30-wave arm started at 7.5% 30-wave wins, too weak a selection signal; stopped.)
[ -z "$ONLY20" ] && launch v2w25 nature 1.0 policy-s2-nature-softrl-v2init.json 25 $NAT_MAPS
launch v2w20 nature 1.0 policy-s2-nature-softrl-v2init.json 20 $NAT_MAPS
