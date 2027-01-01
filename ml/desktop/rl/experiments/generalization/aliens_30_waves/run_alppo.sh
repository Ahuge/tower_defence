cd /mnt/d/Work/tower_defence/ml/desktop/rl
C=aliens/crossroads,aliens/fortress,aliens/islands,aliens/plains,aliens/serpentine,aliens/siege,aliens/spiral
exec python train_mtppo.py --init es2/models/al4.json --run al1 --factions aliens --iters 80 --stop-at $1 \
  --cells $C --n-cell 8 --cell-waves 20,30 --n-std 0 --n-rstd 48 --n-end 8 --n-rend 16 \
  --minibatch 512 --kl-coef 0.05 --kl-final 0.02 --critic-warmup 6 --terminal 3 --life 0.02 --gold 0 \
  --eval-every 20 --eval-games 40 --workers 27
