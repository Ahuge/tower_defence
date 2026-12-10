#!/usr/bin/env bash
# Survival-horizon curriculum, step 2: 30-wave matches (see .launch-mix.sh).
# on a map mix (2x the maps each faction loses, the game's Random map at
# ~25-30% of episodes, one fresh procedural map per episode), with a
# 20-wave arm and a separate all-25-wave (survival-horizon) arm.
# No anchor and no placement bonuses: only win/loss and wave progress.
# Selection = 800 sampled standard-map games + 200 Random-map games on
# seeds >= 200007 (training seeds are < 100000; the final report uses
# 100007.. and the fresh standard seed set 7..).
cd /mnt/d/Work/tower_defence
MECH_MAPS=crossroads,crossroads,fortress,fortress,gauntlet,gauntlet,spiral,spiral,islands,plains,serpentine,siege,random,random,random,random
ARC_MAPS=crossroads,fortress,gauntlet,gauntlet,islands,plains,serpentine,siege,spiral,random,random,random,random
launch() { # name faction evalT initPolicy waves maps
  local N=$1 F=$2 T=$3 I=$4 W=$5 M=$6 R=""
  if [ -n "$RESUME" ]; then
    local ck=$(ls ml/desktop/rl/ckpt-s2-$F-$N/ppo-$F-iter*.pt | sort -V | tail -1)
    R="--resume $ck"
  fi
  setsid env OMP_NUM_THREADS=3 MKL_NUM_THREADS=3 RL_DISABLED_KINDS=sell RL_WAVE_COUNT=$W \
    RL_REWARD_BUILD_COEF=0 RL_REWARD_MAZE_COEF=0 RL_REWARD_EXPOSURE_COEF=0 \
    nohup python3 ml/desktop/rl/train_ppo.py --structured --faction $F $R --total-iters 100 \
    --init-policy ml/desktop/rl/$I --map $M --map-sample \
    --iters 100 --episodes-per-iter 96 --workers 6 \
    --lr 6e-5 --lr-final 2e-5 --entropy-coef 0.002 --entropy-final 0.002 --target-kl 0.01 \
    --critic-warmup 8 --eval-every 10 --eval-protocol --eval-episodes 80 \
    --eval-stochastic --eval-temperature $T --eval-repeats 10 --eval-waves $W \
    --eval-random-episodes 200 \
    --policy-out ml/desktop/rl/policy-s2-$F-$N.json \
    --ckpt-dir ml/desktop/rl/ckpt-s2-$F-$N --traj-dir ml/desktop/rl/traj-s2-$F-$N \
    >> ml/desktop/rl/train-s2-$F-$N.log 2>&1 < /dev/null &
}




# Horizon step 2 (2026-12-10): from the mix25 best policies, all-30-wave matches.
[ -z "$CONT" ] && launch mix30 mechanical 1.0 policy-s2-mechanical-mix25-best.json 30 $MECH_MAPS
[ -z "$CONT" ] && launch mix30 arcane 0.7 policy-s2-arcane-mix25-best.json 30 $ARC_MAPS
# Continuation (2026-12-10): 100 more 30-wave iterations from the mix30 best
# policies (Arcane only reached 3% at 30 waves but doubled its upgrades).
# Run with CONT=1 to launch only these.
[ -n "$CONT" ] && launch mix30b mechanical 1.0 policy-s2-mechanical-mix30-best.json 30 $MECH_MAPS
[ -n "$CONT" ] && launch mix30b arcane 0.7 policy-s2-arcane-mix30-best.json 30 $ARC_MAPS
