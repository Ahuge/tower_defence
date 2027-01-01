#!/usr/bin/env bash
# Queue step 3 (30-wave round) for the factions named, once the all-factions
# batch has finished (eval-all/ALL.log). Two at a time.
cd /mnt/d/Work/tower_defence
FACTIONS=${*:-void cypherpunk}
setsid nohup bash -c "until grep -q 'ALL FACTIONS DONE' ml/desktop/rl/eval-all/ALL.log 2>/dev/null; do sleep 120; done; printf '%s\n' $FACTIONS | xargs -P 2 -I{} ml/desktop/rl/pipeline_step3.sh {} 10; echo STEP3 DONE >> ml/desktop/rl/eval-all/ALL.log" > ml/desktop/rl/eval-all/step3-driver.log 2>&1 < /dev/null &
