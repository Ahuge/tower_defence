#!/usr/bin/env bash
# Leave-factions-out: train without the pair, then play it zero-shot. Both archs.
set -euo pipefail
cd "$(dirname "$0")"
DEV=860003
for pair in celestial,mechanical void,psionic; do
  tag=${pair/,/-}
  for arch in entity_set_v2 flat; do
    n=lofo-$arch-$tag
    [ -f es2/models/$n.json ] || python3 train_dagger.py --data es2/data/r0 --holdout $pair --arch $arch \
      --steps 12000 --eval-every 2000 --out es2/models/$n.json > es2/models/$n.log 2>&1
    python3 eval_gate2.py --name lofo-$arch --policy es2/models/$n.json --factions $pair --seed-start $DEV --workers 8
  done
done
python3 eval_gate2.py --name untrained --policy es2/models/untrained.json --factions celestial,mechanical,void,psionic --seed-start $DEV --workers 8
echo LOFO DONE
