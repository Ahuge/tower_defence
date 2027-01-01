#!/usr/bin/env bash
# Run pipeline_faction.sh for every remaining faction, three at a time,
# strongest legacy bots first (they gained most for Arcane).
cd /mnt/d/Work/tower_defence
mkdir -p ml/desktop/rl/eval-all
setsid nohup bash -c 'printf "%s\n" void cypherpunk psionic celestial infernal harmonic aliens military | xargs -P 3 -I{} ml/desktop/rl/pipeline_faction.sh {} 8; echo ALL FACTIONS DONE >> ml/desktop/rl/eval-all/ALL.log' > ml/desktop/rl/eval-all/driver.log 2>&1 < /dev/null &
