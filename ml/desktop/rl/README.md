# RL Prototype — PPO for Tower Defence

Reinforcement learning that can eventually surpass imitation learning.
Faction-parameterized: all 11 fixed-roster factions are wired up.
The classic policy shape is a 17-dim base state / 86 actions (7 build
slots), with trailing build slots padded/masked for smaller rosters;
8-tower factions (mechanical, nature, aliens) use 18-dim / 98 actions.
The v7 feature set extends the state to 94 dims (95 for 8-slot
factions) with per-zone spatial, mazing, exposure, and map-topology
features. The v8 feature set adds the global aura-network features plus
per-zone aura-coverage / short-range coverage features (28 dims →
122 / 123 for 8-slot factions) — the features that let a single policy
model aura-stacking play (Harmonic) and corner flamethrower play
(Mechanical).

## Why RL, why arcane

Imitation learning hit its ceiling in eval-v7: better data + cleaner
features = worse results (85/550, psionic 13→0). The model can only copy
what Alex has done. RL learns from its own wins and losses and can
discover strategies nobody has tried.

Arcane is the first faction because it already wins 20/50 with the
imitation model — the faction is learnable, there's a working baseline
to beat, and improvement is measurable. Void at 0% would force RL to
discover everything from scratch with no way to tell a broken setup
from a hard faction.

## Architecture — two-stage

```
┌─────────────────────────────────────────────────────────┐
│  RL policy (WHAT + ZONE)   Imitation scorer (EXACT CELL)│
│  17/18-dim base → 86/98 actions  cell → score           │
│  "build frost in zone 7"   "put it at (5, 12)"          │
└─────────────────────────────────────────────────────────┘
```

The RL policy decides **what** to do (which tower to build, when to
save, when to upgrade) and **which zone** to build in. The existing
imitation placement scorer picks the exact cell inside that zone.
This reuses what works (the scorer knows Alex's placement patterns)
while letting RL learn board-level placement — the part imitation
can't learn. Without zone control the policy built towers in a blob:
every build went to the scorer's single favourite cell region.

```
                    ┌──────────────┐
                    │ train_ppo.py │  Python (PyTorch)
                    │  PPO update  │
                    └──────┬───────┘
                           │ policy JSON
                           ▼
┌──────────────────────────────────────────────────────┐
│ run_episode.mts → runMatch → RLBrain.decide()        │  TypeScript
│  - extracts 17/18-dim base state (94/95 at v7, 122/123 at v8)    │
│  - runs policy forward pass                          │
│  - applies action mask, samples action               │
│  - places via LearnedScorer / saves / upgrades       │
│  - records (state, action, logprob, value, reward)   │
└──────────────────────────────────────────────────────┘
                           │ trajectories JSONL
                           ▼
                    ┌──────────────┐
                    │ train_ppo.py │  GAE → PPO update → new policy
                    └──────────────┘
```

## State (17 dims base; 94 at v7; 122 at v8)

| # | Feature | Notes |
|---|---------|-------|
| 0 | wave / 20 | |
| 1 | gold / 1000 | |
| 2 | lives / 100 | |
| 3 | tower_count / 100 | |
| 4–10 | count per faction tower / 20 | 7 build slots for ≤7-tower factions; the 8-tower factions add an 8th count and shift the later indices by one (18-dim base). Trailing slots for smaller rosters are always 0. |
| 11 | next wave creep count / 50 | from ctx.upcomingWaves[0] |
| 12 | next wave has armored 0/1 | |
| 13 | next wave has flying 0/1 | |
| 14 | next wave has shielded 0/1 | |
| 15 | occupied zones / 12 | v2 placement signal; v1 policies still see betweenWaves 0/1 |
| 16 | candidate cells / 936 | |
| 17–21 | global aura network: `aura_pairs_norm`, `buffed_dps_frac`, `aura_towers_norm`, `damage_towers_norm` | v8. Aura pairs = in-range (damage, aura) tower pairs. |
| 22–33 | per-zone aura coverage / short-range coverage | v8. `zone_aura_cover_z0..11` then `zone_short_cover_z0..11` (12 each). |

Versions 3–7 append 5 spatial aggregates (22), 24 per-zone spatial
(46), 12 per-zone mazing (58), 12 per-zone exposure (70), and 24
per-zone topology features (94). Version 8 appends the 4 global aura
features + 24 per-zone synergy features (122). Each version is
prefix-compatible.

All values clamped to [0, 1]. The canonical order is defined in
`env.py` (`STATE_NAMES`) and mirrored in `RLBrain.ts` — they must stay
in sync.

## Action space (86 actions; 98 for 8-tower factions)

The 36x26 board is split into 12 zones (6 columns x 2 rows). Zone
index = `rowBucket * 6 + colBucket` (0-5 top row, 6-11 bottom row).

| # | Action |
|---|--------|
| 0–83 | build tower `i` in zone `z`: `i * 12 + z` (7 slots for ≤7-tower factions; 8-tower factions use 0–95 with 8 slots) |
| 84 | save (skip — ends the decision round, starts the next wave) |
| 85 | upgrade cheapest upgradable tower |

For an 8-tower faction the save/upgrade ids shift to 96/97 and the
action vector is 98 wide. `env.action_dim(faction)`,
`action_save(faction)`, and `action_upgrade(faction)` are the single
source of truth; the TS brain derives the same slots from the loaded
policy's `action_dim`.

The LearnedScorer picks the exact cell inside the chosen zone. The
policy therefore controls board-level placement while the scorer keeps
Alex's fine-grained positioning.

**Action masking:** a build action is valid only if the tower is
affordable *and* the chosen zone contains at least one candidate cell;
upgrade only if an upgradable affordable tower exists; save is always
valid. The mask is applied to logits (invalid → −1e9) before softmax,
both in the TS brain (when acting) and in Python (when recomputing
logprobs for the PPO loss). The mask is recorded in every trajectory
step.

**Legacy v1 policies.** Policies with `action_dim: 9` still load: they
use the old 9-action mask/execute path and the old state feature 15
(betweenWaves), so previously trained policies remain evaluable.

## Policy schemas and the structured-v2 contract

Policy JSON now carries explicit contract metadata:

```json
{
  "policySchema": 1,
  "actionContract": "legacy-zone"
}
```

Missing metadata is treated as schema 1, so every existing policy keeps
its old state, mask and execution path. New exports declare the schema
explicitly. Schema 2 is validated separately (exact layer shapes) and
runs through its own executor; it is never interpreted as a flat policy.

Schema 2 uses the pure contract in
`src/systems/bots/learning/RLActionContract.ts`:

| Kind | Arguments | Phase |
|---|---|---|
| build | tower slot + zone | between waves / mid-wave |
| upgrade | target tower + default/branch | between waves / mid-wave |
| sell | target tower | between waves / mid-wave |
| send | send option slot | between waves, Versus |
| frontierBuy | available building slot | between waves |
| frontierManage | owned building + overcharge/dig/harvest | between waves |
| wait | none | both |

The contract fixes target ordering, head sizes and mask rules. Python
mirrors the constants in `env.py` (`ACTION_KINDS`, `STRUCTURED_MASK_NAMES`,
`STRUCTURED_HEAD_DIM`). Exact-cell selection remains the environment's
job; the policy chooses tower + zone and the existing placement scorer
picks the cell.

### Schema-2 executor and trainer

**State (441 dims, `RL_STRUCTURED_STATE_DIM`).** The full v8 state at 8
build slots (123 dims, so a schema-2 policy sees everything a v8 policy
sees), then fixed blocks: 8 build slots x (available, affordable, cost),
32 tower slots x (present, roster slot, level, upgrade affordable,
cheapest upgrade cost, sell value, zone) in the same canonical order the
target heads use, 8 owned-frontier slots x (present, mechanic one-hot,
actionable, income), and 6 public Versus features (zero in PvE).

**Network (`arch: decoupled_res_factorized`).** Same decoupled residual
actor/critic trunks as v4+, with one linear head per argument. Heads are
autoregressive: zone | tower, branch | upgrade target and manage action |
building see a one-hot of the parent's choice. The joint log-prob is
`log p(kind) + sum(log p(arg))` over the heads that kind uses
(`RL_KIND_HEADS` / `STRUCTURED_KIND_HEADS`). Branch and manage-action
masks are computed for the target actually chosen, so the sampled action
is the executed action. The kind head starts with a build-favouring bias
(`KIND_PRIOR_LOGITS`), because "wait" ends the build phase and a uniform
kind head loses by wave 3.

**Trajectories.** Schema-2 steps carry `heads` (one index per head in
`RL_HEAD_NAMES` order, -1 = unused) and `mask` (per-head masks
concatenated, 116 values). `train_ppo.py --structured` trains
`StructuredActorCritic` on them; the episode summary reports
`downgradedActions` (sampled actions the environment could not execute).

**Parity.** `make_structured_fixture.py` exports a random policy plus
cases covering every kind with Python's joint log-prob and value; the
vitest "schema-2 structured policy" suite replays them in TypeScript.
Regenerate it after any change to heads or network layout.

```bash
python3 ml/desktop/rl/train_ppo.py --structured --faction arcane \
  --difficulty hard --map all --hidden-dim 128 --iters 200 \
  --runner ml/desktop/rl/run_episode.bundle.mjs
```

### Schema-2 warm start: distil a legacy policy, then fine-tune

Training schema-2 from random weights does not reach the legacy
policies, which each sit on a chain of warm starts. The schema-2
pipeline therefore starts the same way:

1. **Record the teacher.** `generate_structured_bc.mts` plays a legacy
   policy and, at every decision, writes the 441-dim structured state,
   the per-head masks (sell off, send off outside Versus) and the
   teacher's **argmax** action mapped onto the heads: build to
   (tower, zone), save to wait, upgrade to (cheapest upgradable tower,
   linear branch). `--stochastic` samples the executed action for wider
   state coverage, but the label is always the argmax. `gen_sbc.sh` runs
   14 workers on seeds 30000+ (deterministic) and 40000+ (stochastic).
   These never overlap the 100..2500 eval seeds.
2. **Distil.** `distill_structured.py` maximises the joint log-prob of
   the teacher labels and fits the critic to the teacher's Monte-Carlo
   returns. It reports held-out greedy agreement.
3. **Check parity.** `eval_protocol.py` reproduces the
   `baseline-<faction>-schema1.json` protocol exactly: episode i plays
   map i % 8 (alphabetical) on seed 100 * (i % 25 + 1), deterministic,
   one process per episode. `--seed-start N` gives a fresh seed set.
4. **Fine-tune.** `train_ppo.py --structured --init-policy <distilled>`
   adds the following options:
   - `--critic-warmup N`: value-only updates for the first N iterations.
   - `--eval-protocol`: mid-run evals use the step-3 protocol. The
     starting policy is evaluated first, so "restore best" can never
     return something worse.
   - `--anchor-data <glob> --anchor-coef c --anchor-final c'`: adds a
     teacher log-likelihood term to every PPO minibatch (DAPG-style).

`RL_DISABLED_KINDS=sell` (an `RLBrain` `disabledKinds` option) masks
kinds off for like-for-like comparisons against legacy policies. Selling
a tower now claws back the shaping reward its placement and upgrades
earned, so a sell-then-rebuild loop nets zero shaping. That loop was the
reward hack in the from-scratch run.

Results so far (hard, deterministic, baseline protocol):

| | Legacy | Distilled schema-2 | + plain PPO (iter 20) | + anchored PPO |
|---|---|---|---|---|
| Arcane (80) | 60/80, wave 18.40 | 60/80, wave 18.40, same per map | 40/80 | 60/80 at every eval (80 iters) |
| Mechanical (40) | 8/40, wave 15.08 | 8/40, wave 15.05 | 5/40 | 8/40 at every eval (80 iters) |
| Mechanical, fresh seeds (80) | 15/80, wave 15.19 | 15/80, wave 15.19 | n/a | 15/80, wave 15.21 |

Arcane outcomes depend on the map, not the seed: the legacy policy wins
10/10 on six maps and 0/10 on Fortress and Gauntlet. Neither teacher
ever chooses its upgrade action, so the distilled policies start with
almost no upgrade probability.

```bash
./ml/desktop/rl/gen_sbc.sh arcane ml/desktop/rl/policy-v7-arcane-multimap.json ml/desktop/rl/sbc/arcane 14
python3 ml/desktop/rl/distill_structured.py --data 'ml/desktop/rl/sbc/arcane/*.jsonl' \
  --out ml/desktop/rl/policy-s2-arcane-distilled.json --epochs 40
RL_DISABLED_KINDS=sell python3 ml/desktop/rl/eval_protocol.py \
  --policy ml/desktop/rl/policy-s2-arcane-distilled.json --faction arcane --episodes 80
RL_DISABLED_KINDS=sell python3 ml/desktop/rl/train_ppo.py --structured --faction arcane \
  --init-policy ml/desktop/rl/policy-s2-arcane-distilled.json --map all --iters 80 \
  --lr 1e-4 --lr-final 3e-5 --entropy-coef 0.003 --entropy-final 0.001 --target-kl 0.01 \
  --critic-warmup 5 --eval-every 10 --eval-protocol --eval-episodes 80 \
  --anchor-data 'ml/desktop/rl/sbc/arcane/*.jsonl' --anchor-coef 1.0 --anchor-final 0.1
```

### Evaluation hygiene (2026-12-20)

- Seed `50007` is retired: it has been reused for many sequential selection
  rounds. `eval_protocol.py` rejects it unless `--allow-legacy-seeds` is
  passed. Use `eval_protocol.FRESH_SEED_STARTS` (310007, 420011, 530017,
  640021) and `--require-fresh`; add standard-30 (`--waves 30`), Random
  maps (`--maps random`), and sampled play (`--stochastic --repeats`) to
  every adoption gate.
- `ablate_features.py` runs the same eval with `RL_ZERO_FEATURES=v7|v8`
  to test whether a widened state block actually caused the measured
  gain. A gain that survives zeroing the new features is not caused by
  them.
- `eval_protocol.py` supports standard-30 on fresh seeds directly
  (`--waves 30 --seed-start 310007 --n-seeds 25`).


#### Sampled play and soft-target distillation

Both legacy teachers win more when they **sample** their moves than when
they take the argmax, and a live game can use that directly: no hindsight
or replays are involved. Argmax distillation throws this away because the
student collapses to p(chosen) ~ 0.9999, so sampling it is the same as
argmax. Soft-target distillation keeps it:

- `generate_structured_bc.mts` also writes `soft`, the teacher's full
  distribution on the heads: kind probs, the tower marginal given build,
  the zone conditional per tower, and the upgrade target/branch.
- `distill_structured.py --soft` minimises the expected joint NLL under
  that distribution and keeps the checkpoint with the best held-out soft
  loss.
- `RLBrain` takes `temperature` and `policySeed`; the runner reads
  `RL_TEMPERATURE` and `RL_POLICY_SEED`. With a policy seed, sampling uses
  a private RNG, so it does not consume the match's seeded game RNG and
  repeated runs of one (map, seed) get fresh samples.
- `eval_protocol.py --stochastic --temperature T --repeats R` replays
  the 80-game protocol R times with fresh samples (800 games at R=10).

Results (hard, 80-game protocol; sampled rows are 800 games, ±1 s.e.):

| | Argmax | Legacy sampled | Soft schema-2 sampled | Soft schema-2, fresh seeds |
|---|---|---|---|---|
| Arcane | 60/80 (75%) | 83.4% ±1.3 (T 0.7) | **83.0% ±1.3** (T 0.7) | **83.3% ±1.3** (argmax 75%) |
| Mechanical | 17/80 (21%) | 35.4% ±1.7 (T 1.0) | **31.5% ±1.6** (T 1.0) | **31.9% ±1.6** (argmax 19%) |

Sampling unlocks Arcane's Fortress (0/10 by argmax to ~95%). Gauntlet
stays at 0. The temperature was picked on the baseline seeds and then
confirmed on fresh seeds (`--seed-start 7`). The hard-label student
gives identical results at every temperature. The soft student's argmax
is not a faithful copy (Arcane 64/80, Mechanical 14/80), so it should be
played sampled.

```bash
./ml/desktop/rl/gen_sbc.sh arcane ml/desktop/rl/policy-v7-arcane-multimap.json ml/desktop/rl/sbc-soft/arcane 14
python3 ml/desktop/rl/distill_structured.py --soft --data 'ml/desktop/rl/sbc-soft/arcane/*.jsonl' \
  --out ml/desktop/rl/policy-s2-arcane-soft.json
RL_DISABLED_KINDS=sell python3 ml/desktop/rl/eval_protocol.py --policy ml/desktop/rl/policy-s2-arcane-soft.json \
  --faction arcane --stochastic --temperature 0.7 --repeats 10
```

#### RL from the sampling policy (2026-12-09)

PPO fine-tuning that starts from the soft (sampling) schema-2 policy
improves on it. The earlier fine-tunes started from the hard copy, which
was 99.99% sure of every move and so had nothing to explore. Setup
(`.launch-softrl.sh`):
- `--init-policy policy-s2-<f>-soft.json`, 100 iterations, 64 games per
  iteration.
- `--anchor-soft`: the anchor is the teacher's full distribution,
  faded from 1 to 0.
- Placement, maze and exposure bonuses at 0.1x (low) or 0 (none).
- `--eval-stochastic --eval-repeats 10`: every 10 iterations, 800
  sampled games on the baseline protocol.

| | Start (sampled) | Best low-bonus | Best no-bonus | Fresh seeds (best arm) |
|---|---|---|---|---|
| Arcane (T 0.7) | 83.0% | 86.3% (iter 100) | 86.0% (iter 90) | **86.5%** ±1.2 (low), from 83.3% |
| Mechanical (T 1.0) | 31.5% | 47.0% (iter 100) | 49.8% (iter 100) | **49.6%** ±1.8 (none), from 31.9% |

Mechanical climbed steadily and was still rising at iteration 100. It
now wins about 90-95% on islands, plains, serpentine and siege, has
started winning spiral (0% to 24%), and still loses every crossroads,
fortress and gauntlet game. Arcane gains about 3 points; it is limited
by Gauntlet (still 0%).

Run four trainings at once with `OMP_NUM_THREADS=3`. Unlimited torch
threads oversubscribed the CPU and made each iteration take about 10
minutes instead of about 25 seconds. `--total-iters N` makes a
`--resume` continue the original schedules and best-so-far instead of
restarting them.

#### Random maps, weighted maps and 25-wave training (2026-12-10)

`HeadlessMatch` now generates the game's procedural `random` map from
`mapSeed ?? seed` (it used to load an empty placeholder). The runner's
`--map-sample` draws each episode's map from the `--map` list (repeat
an id to weight it), `RL_WAVE_COUNT` sets the match length, and
`eval_protocol.py` takes `--maps`, `--n-seeds` and `--waves`.
`train_ppo.py --eval-random-episodes N` adds N Random-map games (seeds
from 200007) to checkpoint selection.

`.launch-mix.sh` continued the step-1 best policies for 100 iterations
with the maps each faction loses at 2x, Random at about 25-30% of
episodes, no anchor and no placement bonuses. A 20-wave arm and an
all-25-wave arm ran per faction. Seed sets are disjoint: training
< 100000, selection 200007.., report 100007.. (Random) and 7.. (standard).

Held-out results (`eval-mix/`, sampled; standard = 800 games at 20
waves, 400 at 25 waves; Random = 400 games on 200 maps):

| Policy | Standard, 20 waves | Standard, 25 waves | Random maps |
|---|---|---|---|
| Mechanical start (softrl-none) | 49.6% | 9.8% | 6.2% |
| Mechanical mix20 | 60.6% | 35.5% | 38.5% |
| Mechanical mix25 | 61.3% | 59.8% | 31.0% |
| Arcane start (softrl-low) | 86.5% | 67.5% | 33.3% |
| Arcane mix20 | 84.5% | 65.5% | 47.8% |
| Arcane mix25 | 87.2% | 85.0% | 51.5% |

Training on 25-wave matches did not cost 20-wave strength and made the
policies far better in longer games. Remaining zeros: Crossroads,
Fortress and Gauntlet as Mechanical (1-3 wins in 100 on Crossroads),
Gauntlet as Arcane.

#### Live deployment (2026-12-10)

`export_live_policy.py --policy P --faction F --temperature T` writes
`public/rl-policies/policy-<F>-s2.json`: weights rounded to 7 significant
digits (5.8 MB instead of 10.8 MB; the exported Arcane file scores 87.5%
on 400 held-out games, same as the source) and a `play` block
`{temperature, disabledKinds}` that `RLBrain` uses unless the caller passes
its own. The VS CPU lobby loads the `-s2` file when it exists, else the
legacy multimap policy. Shipped: Arcane and Mechanical `mix25-best`, then `mix30-best`.
`e2e/rl-s2-cpu.spec.ts` plays a real match against each.

**Update 2026-12-24:** `src/systems/bots/rlPolicyFiles.ts` decides which file
a faction plays. Aliens, Cypherpunk, Harmonic, Infernal, Military and Nature
share `policy-shared-s2.json` (state v9, trained by `train_mtppo.py`); Arcane,
Mechanical and Void keep their own `-s2` file; Celestial and Psionic use the
legacy one. The exporter zeroes the Versus block at columns 69-74 for v9.
Promotion checks use `eval_promotion.py`.

**Update 2026-12-29:** `policy-shared-s2.json` is now the plan-taught bot (p4
it80, temperature 0.7) and plays Aliens, Celestial, Harmonic, Infernal,
Military, Nature and Psionic. Cypherpunk keeps the previous shared policy as
`policy-cypherpunk-s2.json`. Arcane, Mechanical and Void are unchanged.

**Update 2026-12-31:** Aliens plays its own `policy-aliens-s2.json` (al4, taught
from 30-wave plans). Weights are rounded to 6 decimals like the shared file.

#### 30-wave step (2026-12-10)

`.launch-w30.sh` trained from the mix25 best policies on all-30-wave
matches (the game's default standard length). Held out (`eval-mix/results30.txt`):

| Policy | Standard, 20 waves | Standard, 30 waves | Random maps (20 waves) |
|---|---|---|---|
| Mechanical mix25 | 61.3% | 20.5% | 31.0% |
| Mechanical mix30 | 62.1% | 24.5% | 43.5% |
| Arcane mix25 | 87.2% | 0.2% | 51.5% |
| Arcane mix30 | 87.1% | 2.8% | 61.0% |

Arcane dies across waves 25-29 (no single wave); mix30 doubled its
upgrades per game (13.9 -> 26.2). Live `-s2` files now hold mix30-best.
`CONT=1 .launch-w30.sh` runs 100 more 30-wave iterations (`mix30b`).

`mix30b` (those 100 more iterations, `eval-mix/results30b.txt`): Arcane
unchanged (30w 2.8%, 20w 87.1%, Random 62.3%). Mechanical kept 24% at 30
waves but collapsed at 20 waves (62.1% -> 31.1%): on Islands, Plains and
Siege, unwinnable at 30 waves, it drifted to a strategy that dies early,
and selection on 30-wave wins alone could not see it. Not shipped. Long
runs should select on a blend (20-wave wins, or avg wave reached).

`v2w30` (`.launch-v2.sh`): mix30 widened to structured state v2 (the
per-tower value block, zero-initialised), plus `RL_REWARD_WAVE_LATE=0.3`
past wave 20, 100 iterations of 30-wave training. Held out
(`eval-mix/resultsv2.txt`, same sets as above):

| Policy | Standard, 20 waves | Standard, 30 waves | Random maps |
|---|---|---|---|
| Mechanical mix30 | 62.1% | 24.5% | 43.5% |
| Mechanical v2w30 | 62.4% | 26.5% | 46.5% |
| Arcane mix30 | 87.1% | 2.8% (wave 26.0) | 61.0% |
| Arcane v2w30 | 87.2% | 3.8% (wave 26.4) | 65.2% |

Those gaps are inside the error bars, so `eval-mix/runv2big.sh` played
1,600 fresh Random-map games (seeds 300007+, unused anywhere else) per
policy, paired by seed (`eval-mix/resultsv2big.txt`):

| | mix30 (live before) | v2w30 | v2w30, value inputs zeroed |
|---|---|---|---|
| Mechanical | 41.5% | 44.8% (+3.2, z 4.1) | 43.6% |
| Arcane | 57.7% | 63.2% (+5.5, z 7.4) | 61.7% |

Most of the gain survives zeroing the 128 new input columns, so it comes
from the late-wave reward and extra 30-wave training. The value inputs
add a little: +1.5 points for Arcane (z 3.2), +1.2 for Mechanical (z 1.6,
not significant). Their trained weights are small (column norm ~0.09 vs
~1.3 for the old inputs) and upgrades per game did not rise. Live `-s2`
files now hold v2w30-best (rounded exports re-checked: 46.5% / 65.2% on
the 400-game Random set, identical to source). `e2e/rl-s2-cpu.spec.ts`
asserts the live CPU feeds a 569-dim state with a non-zero value block.

#### Live Versus inputs are zeroed at export (2026-12-10)

The structured state ends its v1 part with a 6-dim public-Versus block
(columns 435-440). Headless training never has Versus state, so those
input weights stay at their random init (column norms ~1.05, identical
across factions). `export_live_policy.py` zeroes them in both trunks
(`versusInputs: "zeroed"` in the file; `--keep-versus` opts out once a
policy is trained with Versus state). Headless play is unchanged; live
VS CPU play now matches it. The `send` kind is likewise never trained
(masked outside Versus); its bias is -3, so live sends are rare.

#### Late-game diagnosis (2026-12-10)

`diagnose_late.mts` plays sampled matches and logs, per wave: lives,
unspent and peak budget, towers, total levels, buildable cells,
affordable upgrades, and the kinds chosen. `--force-spend-from W` turns
a between-wave skip with gold into the best linear upgrade by damage per
creep per gold (a counterfactual for "it dies hoarding").

Arcane v2w30, 72 games at 30 waves (7 winnable maps, `diag/`): 60/68
losses die at wave 29, the first all-mix wave (38 creeps vs 19). It
stops acting from about wave 26 and dies holding ~130 gold with ~28
affordable upgrades, but forced spending from wave 21 did not help
(3 wins vs 4, avg wave 28.96 vs 28.90). Games that reach wave 30 do not
have more towers or levels at waves 20-28 than games that die at 29.
The structured state's wave input is `wave/20` clamped, so waves 21-30
are indistinguishable; the next-wave inputs are only count and three
flags (no health, no boss flag).

#### Nature (2026-12-10)

Legacy Nature, sampled T 1.0, 160 games (`eval-legacy/survey.txt`, all
nine legacy factions): 46.2%. Soft-distilled schema-2: 49.4%, same per
map. `.launch-nature.sh` (step 1, softrl-none recipe): 48.1% -> 49.8%,
flat. `.launch-nature2.sh`: widened to v2, map mix with Random, a
25-wave and a 20-wave arm (a 30-wave arm started at 7.5% 30-wave wins,
too weak a selection signal, and was stopped).

Held out (`eval-mix/resultsnature.txt`; 800 standard games at 20 waves,
400 Random-map games):

| | Standard, 20 waves | Random maps |
|---|---|---|
| Legacy (live) | 48.2% | 8.0% (`eval-legacy/nature-random.txt`) |
| Schema-2 step 1 (softrl-none) | 49.6% | 7.8% |
| v2w20 | 49.9% | 8.8% (avg wave 8.2) |

The v2w25 arm was flat too (selection 40.6% -> 41.1%). Nothing beats
the legacy policy, so nothing shipped. Nature wins Islands, Plains,
Serpentine and Siege ~100% and the other four maps 0%, and dies by about
wave 8 on Random maps; unlike Mechanical (Random 6% -> 38% on the same
recipe) PPO finds no gradient there.

#### Late game with state v3 (2026-12-10)

`.launch-v3.sh`: Arcane v2w30-best widened to v3, 100 iterations of the
30-wave recipe. Selection (1,000 games at 30 waves) stayed at 2.3-4.2%
against 3.7% at the start, avg wave 25.2-25.4 against 25.5. No gain;
not evaluated further or shipped.

#### All factions (2026-12-11)

`pipeline_faction.sh <f>` runs the whole schema-2 recipe from a legacy
policy (soft distillation, step-1 PPO, v2 25-wave map mix, held-out
evals of legacy/step1/step2); `.launch-all.sh` ran the eight remaining
factions three at a time. `pipeline_step3.sh` adds a 30-wave round from
the step-2 best. Stages resume from checkpoints after a sleep/reboot.
Held out (`eval-all/<f>.txt`; 800 games at 20 waves, 400 at 30, 400
Random), sampled at T 1.0:

| Faction | Legacy 20w / 30w / Random | Shipped policy | Shipped 20w / 30w / Random |
|---|---|---|---|
| Harmonic | 61.8 / 0.0 / 15.8 | g30sel | 62.5 / 61.3 / 61.3 |
| Infernal | 60.4 / 23.5 / 27.0 | step 2 | 87.5 / 48.5 / 67.5 |
| Aliens | 40.5 / 0.0 / 3.5 | step 1 (state v1) | 47.8 / 0.0 / 6.2 |
| Military | 16.4 / 2.0 / 0.0 | g30sel | 24.5 / 24.8 / 19.2 |
| Cypherpunk | 80.9 / 1.8 / 36.8 | step 3 (v2w30) | 86.1 / 0.8 / 49.5 |
| Void | 84.1 / 81.5 / 25.5 | g30sel (see below) | 84.5 / 80.2 / 64.8 |
| Psionic | 74.1 / 1.0 / 10.8 | not shipped (step 1: 76.8 / 1.2 / 13.8) | |
| Celestial | 74.9 / 0.2 / 32.2 | not shipped (step 2 Random 17.8) | |

Void 30-wave fix (2026-12-12): step 3 (87.2 / 66.0 / 64.8) had trained
away Siphon, the gold engine (`diagnose_late.mts` now logs tower types per
wave: legacy ~77 Siphons at wave 20, step 3 ~8; 18k vs 4.7k gold per
30-wave Fortress game). It went in step 2. `pipeline_wave_discount.sh`
ran two arms from the step-1 policy on 30-wave map-mix games with
`--eval-guard-frac 0.95` (a checkpoint can't be best if its standard-map
wins drop below 95% of the start's): `sel` (guard only) and `wave` (guard
plus `--wave-gamma 0.97 --wave-lambda 0.85`, discounting per game wave).
Held out 20w / 30w / Random: sel 84.5 / 80.2 / 64.8, wave 84.9 / 81.2 /
27.5. The wave arm became unstable after iteration 20 (selection wins
347 -> 181) and its best kept no Random gain. Fresh set (seed 300007+,
400 games each): 30w legacy 80.5, step 3 64.2, sel 79.0; Random legacy
22.8, step 3 63.7, sel 59.8. Paired over both sets: Random sel vs step 3
z -1.6, 30w sel vs legacy z -1.1, 20w sel vs step 3 z -4.3. The guard
never triggered in the sel run, so its gain is from going straight from
step 1 to 30-wave training (no 25-wave round), not from the guard. sel
ships; its export matches the source game for game (259/400).

g30sel on other factions (2026-12-12, `pipeline_wave_discount.sh <f> sel`,
`.launch-g30.sh`): Harmonic 62.5 / 61.3 / 61.3 vs step 2 62.5 / 58.0 /
61.8 (paired 30w +16 -3, z 3.0; Random z -0.7) -> shipped, export 245/400
game-for-game identical. Cypherpunk 93.6 / 2.0 / 28.0 (vs step 3 86.1 /
0.8 / 49.5) not shipped. Psionic and Celestial: no checkpoint beat the
start (no 30-wave wins to select on). Aliens skipped (`eval-all/SKIP-aliens`). Military 24.5 / 24.8 / 19.2 vs step 2
24.6 / 24.0 / 0.5 (paired Random +76 -1, z 8.6; 20w and 30w n.s.) ->
shipped, export 77/400 game-for-game identical. Infernal 87.0 / 46.8 /
67.0 vs step 2 87.5 / 48.5 / 67.5 (all n.s.; 20w -4 games) -> kept step 2.

Notes: Cypherpunk's step 2 reached 95.1% at 20 waves and won Gauntlet
79/100 (a first) but fell on Random maps; step 3 traded that back.
Psionic's step 2 collapsed during training (25-wave selection 18% ->
1-4%), so its best stayed the start. Rounded exports were re-checked
against the source on one held-out set each (identical counts).

#### Maze capture, Endless and Survival runs

`capture_mazes.mts` plays one match and records the static map plus, at
each wave start, the placed towers and every creep path. `--mode`
chooses `standard` (20 waves), `endless` (the game's Endless curve) or
`survival`, which continues the standard curve the policies were
trained on past wave 20 until they lose (`--max-waves`, default 300).
`build_maze_data.py` packs the captures in `mazes/` into
`maze-viewer/mazes.json` for `maze-viewer/index.html`, which replays the
boards wave by wave and charts how far each run got.

Results with the soft schema-2 policies, sampled (5 seeds x 8 maps):

| | Survival: mean wave (best) | Endless: mean wave (best) |
|---|---|---|
| Arcane | 23.3 (29) | 20.3 (26) |
| Mechanical | 15.6 (25) | 13.8 (21) |

No run reaches the wave-30 boss. Endless runs often die exactly at the
wave-10 or wave-20 boss, which has double health in Endless. The
policies build long mazes on most maps: on Fortress, Arcane stretches
three 19-tile paths to 67-82 tiles. On Gauntlet they barely build a maze
at all. They almost never upgrade: 9 of 9,297 towers on the final boards
are upgraded.

```bash
RL_DISABLED_KINDS=sell node --import tsx ml/desktop/rl/capture_mazes.mts \
  --policy ml/desktop/rl/policy-s2-arcane-soft.json --faction arcane --temperature 0.7 \
  --map fortress --seed 100 --mode survival --out ml/desktop/rl/mazes/arcane-fortress-100-survival.json
python3 ml/desktop/rl/build_maze_data.py
```

`BotContext` now optionally exposes `frontierOwned` and `versus` public
state. `BotAI` passes `upcomingWaves`, owned frontier and public Versus
state through suppliers. Legacy state extractors ignore these fields,
which is pinned by tests so old policies remain unchanged.

**Send is excluded in PvE.** Standard mode has no send target
(`HeadlessMatch` returns false for sends), so the legacy space omits it
and schema-2 masks the send kind whenever there is no Versus state.

## Policy network

```
17/18 → 128 → 128 residual Tanh blocks → policy head → 86/98 logits
                                        → value head  → 1
```

No dropout (PPO policies typically don't use it). ~16k parameters.

**Pre-training — two warm starts, both optional:**
1. **Behavior cloning** (`--pretrain`): trains the policy head with
   cross-entropy on expert (state, action) pairs from
   `generate_bc_data.mts` (`--faction ... --brain strategist ... --
   out bc-<faction>.jsonl`), or from the legacy placement records in
   `ml/placement-data.jsonl` (state reconstructed from board/wave/
   gold/lives, action = tower built + zone of the recorded cell).
   Teaches "build what the expert builds, roughly where he builds it".
   The new `generate_bc_data.mts` records the full feature vector, so
   v8 features are preserved; the legacy path re-derives them. Arcane is
   thin — only 49 examples, mostly bolt — so it teaches little beyond
   "build bolt". Psionic is better: 106 examples (65 probe, 34 mesmer, 7
   terror; no mind_spike/overmind in his wins — his psionic games never
   built the expensive towers). The new path produced 1556 harmonic
   examples (strategist, hard, evolved aura knobs).
2. **Scorer weight transfer** (`--init-from-scorer`): copies the
   imitation scorer's 128→64 trunk layer and 64→1 output layer into
   the RL network (same shapes). The 17→128 first layer can't transfer
   (scorer is 11-dim input) and the 64→86 policy head is random.

## Reward function

Shaped (dense) reward, not just win/loss — sparse rewards make early
training nearly impossible when the agent dies at wave 3.

| Term | Value | Why |
|------|-------|-----|
| Wave cleared | +0.1 per wave | Surviving longer is the primary goal |
| Gold earned | +0.002 per gold, capped at +0.2/wave | Economy matters; dense signal for kills + income |
| Life lost | −0.05 per life (sweepable) | Leaks are costly, but a large penalty teaches hoarding |
| Gold spent | +0.002 per gold | Positive signal for investing in the board |
| Win | +1.0 terminal | The actual objective |
| Loss | −1.0 terminal | |
| Aura pair gain | +0.03 per new (damage, aura) in-range pair | Rewards stacking auras around damage towers (Harmonic) |
| DPS-weighted coverage | +0.05 per damage tower placed, DPS × covered path cells / 200 | Rewards flamethrowers on corners over wall spam (Mechanical) |

**Gold is income-based and floored at 0.** Income is
`budget_delta + gold_spent`, so spending gold is NOT punished. An
earlier version rewarded the raw delta, which taught the agent to never
build anything.

**Wave credit is distributed across the between-wave window.** A wave
outcome only becomes known at the next wave boundary, and the last
decision before a wave is usually a *forced* `save` (mask `000000010`).
A forced action has zero policy gradient, so crediting only the last
step threw the wave signal away and every build received reward 0 —
which is why psionic collapsed to spamming the cheapest tower. The
brain now keeps every decision since the last boundary in a window and
splits the outcome across it, weighted by `(1 + gold spent)`. Builds and
upgrades get most of the credit; the save gets a small share. The
terminal ±1 is distributed the same way.

**Build-investment reward.** Each build/upgrade also receives
`rewardBuildCoef × gold spent` (default 0.002) immediately. Without it a
large leak penalty dominates and the agent learns to hoard gold and die
(observed on psionic: 66% saves, wipe at wave 3). With it, psionic's
average wave went from 3.0 to 9.3 in 60 iterations.

**Aura-stacking reward.** Each placement that creates a new in-range
(damage, aura) pair earns `rewardAuraCoef` (env
`RL_REWARD_AURA_COEF`, default 0) — the building block of Harmonic's
"few resonators inside a stacked aura field" play.

**Damage-weighted coverage reward.** Each placement earns
`rewardCoverageCoef × dps × path cells covered / 200` (`RL_REWARD_
COVERAGE_COEF`, default 0) — a flamethrower on a corner lane earns far
more than a wall on the same cell.

**Known issue (mitigated):** early-training rewards run strongly
negative because a random policy loses many lives plus the terminal −1.
This is expected — the value function starts near 0 and learns the
negative baseline. The build-investment reward and smaller default leak
penalty soften it substantially.

## PPO hyperparameters

| Param | Default | Sweeped? |
|-------|---------|----------|
| Learning rate | 1e-3 (AdamW) | yes (`lr`) |
| Clip ratio | 0.2 | yes (`clip`) |
| Gamma (discount) | 0.99 | yes (`gamma`) |
| GAE lambda | 0.95 | yes (`lam`) |
| PPO epochs per update | 4 | yes (`ppo_epochs`) |
| Minibatch size | 64 | yes (`minibatch`) |
| Entropy coefficient | 0.3 → 0.05 annealed | yes (`entropy`, `entropy_final`) |
| Value loss coefficient | 0.5 | yes (`value_coef`) |
| Grad clip norm | 1.0 | no |

**Entropy annealing.** `--entropy-final` linearly anneals the entropy
coefficient over the run: high early exploration (to escape the
cheap-tower local optimum) and sharpening late. The trainer logs the
current coefficient, the per-action mix (`build/save/upg`), and the
argmax action every iteration, so a collapse to one action is visible in
the log instead of only in a post-hoc trajectory audit.

## Files

| File | What |
|------|------|
| `src/systems/bots/brains/RLBrain.ts` | BotBrain: state extraction, policy forward, masking, trajectory recording, lazy rewards |
| `ml/desktop/rl/run_episode.mts` | Episode runner: plays N matches, writes trajectories + summary |
| `ml/desktop/rl/policy.py` | ActorCritic, export/load JSON, scorer weight transfer |
| `ml/desktop/rl/env.py` | Constants, reward docs, trajectory loading, GAE, subprocess wrapper |
| `ml/desktop/rl/train_ppo.py` | PPO loop + BC pre-training (`--faction`) |
| `ml/desktop/rl/eval_rl.py` | Fixed-seed eval vs the faction's imitation baseline (`--faction`) |
| `ml/desktop/rl/test_rl.py` | Verification tests (GAE, masking, BC state) |
| `ml/desktop/rl/sweep.sh` | Hyperparameter sweep for one faction (`[hours] [faction]`) |
| `ml/desktop/rl/sweep-multi.sh` | Parallel sweeps for several factions (`[hours] faction...`) |
| `ml/desktop/rl/train-factions.sh` | Train the v7 recipe for several factions (`[ITERS=...] [faction...]`) |
| `ml/desktop/rl/build-runner.mjs` | esbuild bundle for the episode runner |

## Usage

```bash
# Behavior-cloning warm start + PPO (50 iters × 32 episodes)
# Needs a CUDA torch install on the training machine.
python ml/desktop/rl/train_ppo.py --pretrain --faction arcane \
    --init-from-scorer ml/desktop/models/scorer-arcane.pt \
    --policy-out ml/desktop/rl/policy-arcane.json

# Psionic: same pipeline, different tower set + baseline (13/50)
python ml/desktop/rl/train_ppo.py --pretrain --faction psionic \
    --init-from-scorer ml/desktop/models/scorer-psionic.pt \
    --policy-out ml/desktop/rl/policy-psionic.json

# Resume from a checkpoint
python ml/desktop/rl/train_ppo.py \
    --resume ml/desktop/rl/checkpoints/ppo-arcane-iter5.pt --iters 20

# Evaluate a policy on 50 fixed seeds, deterministic
python ml/desktop/rl/eval_rl.py --policy ml/desktop/rl/policy-arcane.json \
    --faction arcane \
    --episodes 50 --deterministic --out ml/desktop/rl/eval-arcane.json

# Train the v7 all-map recipe for every remaining faction (200 iters,
# 2 concurrent, deterministic eval afterwards). Pass faction names to
# train a subset, or ITERS/PARALLEL/WORKERS to tune the budget.
./ml/desktop/rl/train-factions.sh mechanical nature void
ITERS=120 PARALLEL=3 ./ml/desktop/rl/train-factions.sh

# Train Harmonic with a v8 (aura-aware) state + expert BC warm start:
python3 ml/desktop/rl/train_ppo.py \
  --faction harmonic --difficulty hard --map all \
  --state-version 8 --arch decoupled_res --hidden-dim 128 \
  --lr 3e-4 --lr-final 5e-5 --entropy-coef 0.08 --entropy-final 0.01 \
  --episodes-per-iter 32 --iters 150 \
  --eval-every 20 --eval-episodes 40 \
  --device cpu --runner ml/desktop/rl/run_episode.bundle.mjs \
  --policy-out ml/desktop/rl/policy-harmonic-v8-multimap.json \
  --ckpt-dir ml/desktop/rl/ckpt-harmonic-v8 \
  --traj-dir ml/desktop/rl/traj-harmonic-v8 \
  --workers 9 --pretrain --bc-data ml/desktop/rl/bc-harmonic.jsonl \
  --bc-epochs 20
```

**Imitation baselines** (eval-v5, hard, 50 episodes) — what RL has
to beat: arcane 20/50 (40%), psionic 13/50 (26%). The psionic v7
collapse to 0/50 was a one-hot-removal artifact, so v5 is the
comparison point for both.

## Sweep config syntax

`sweep.sh` runs a fixed grid via `run_config NAME key=value ...`.
Defaults are the validated shaping config (lr 1e-3, entropy 0.3→0.05,
life 0.05, build 0.002, no BC), so a config only names what it varies:

```bash
run_config "v2-life-0.02" life=0.02
run_config "v2-lr-3e-3" lr=3e-3
run_config "v2-pretrain" pretrain=1 init_scorer=1
run_config "v2-ent-flat" entropy=0.3 entropy_final=
```

Keys: `lr entropy entropy_final clip life wave gold_coef gold_cap
build gamma lam ppo_epochs minibatch value_coef pretrain init_scorer
iters`. `pretrain=1` behavior-clones `ml/placement-data.jsonl`;
`init_scorer=1` initialises the trunk/heads from
`ml/desktop/models/scorer-<faction>.pt`. `entropy_final=` (empty)
disables annealing.

Every config writes one row to `summary.csv` (schema v2) with all
knobs, eval wins, avg wave, and mean reward. Phase 5 picks the best
non-BC config by **(wins, avg wave)** and runs it for 300 iterations.
The best policy is tracked with the same tie-break, so a 0-win config
that survives much deeper still replaces a shallower one. Config names
are prefixed `v2-` so results from the old reward code are never
mistaken for new ones on resume; an old `summary.csv` is archived to
`summary-legacy-<timestamp>.csv` when the schema changes.

## Multi-faction sweeps

A single sweep saturates roughly one core per worker during episode
collection, then goes quiet during the tiny PPO update, so one faction
leaves most of a many-core desktop idle. Run several factions at once
to use the hardware (workers are divided between them — see below):

```bash
# Two factions in parallel, 24h each
./ml/desktop/rl/sweep-multi.sh 24 arcane psionic

# Just psionic
./ml/desktop/rl/sweep-multi.sh 12 psionic

# See what would launch, without launching anything
./ml/desktop/rl/sweep-multi.sh --dry-run 24 arcane psionic
```

Each faction gets its own results dir
(`ml/desktop/rl/sweep-results-<faction>/`), traj dir, log
(`ml/desktop/rl/sweep-<faction>.log`), and best policy
(`ml/desktop/rl/policy-best-<faction>.json`), so parallel sweeps
never overwrite each other. `sweep-multi.sh` waits for all of them
and prints a combined summary at the end; Ctrl-C stops the waiting,
not the sweeps (they keep running in the background — stop one with
`kill "$(cat ml/desktop/rl/.sweep-<faction>.lock)"`).

**Double-launch protection:** `sweep.sh` writes its PID to
`ml/desktop/rl/.sweep-<faction>.lock` and refuses to start if a live
sweep for the same faction already holds it (a stale lock from a dead
process is reclaimed). The runner bundle is built once up front by
`sweep-multi.sh`; `sweep.sh` also builds it, behind a lock dir, if
it's stale.

**Workers are split across factions:** each sweep would default to
`$(nproc)` runners, so N factions meant N × `$(nproc)` Node processes
(2 factions on a 28-thread i7-14700K = 56 runnable processes on 28
threads). `sweep-multi.sh` now divides the *logical* CPU count across
the requested factions (28 threads / 2 factions = 14 workers each) and
exports `RL_WORKERS`. Keeping SMT siblings is worth it: 56 episodes
measured 2.44s on 28 workers vs 2.90s on 14 physical cores (~19% more
throughput). Pass `RL_WORKERS=10` to override the split explicitly.

**Push races:** parallel sweeps share the
`feature/imitation-placement` branch. Each sweep's end-of-run push
rebases and retries (up to 3 tries) if another sweep pushed first;
if all tries fail the results stay committed locally and the log
says so — push manually.

**Legacy results:** sweeps before the per-faction split wrote to
`ml/desktop/rl/sweep-results/` (arcane only). On first run, the
arcane sweep moves that dir into `sweep-results-arcane/` (renaming
the old one with a timestamp) so resume still finds the completed
configs.

**Stopping a running sweep before pulling:** bash reads a running
script from disk as it executes — pulling a new `sweep.sh` while one
is running can corrupt the run. Stop the sweep first (Ctrl-C in its
tmux session), then `git pull`, then relaunch.

**Timing estimate:** each headless match is ~0.5–2s of CPU (60-step
episodes are ~1s). With the fixes below, a 64–84 episode iteration
takes ~3–8s wall on 14–28 workers instead of 40–85s. The bottleneck is
game simulation, not the PPO update — the GPU sits idle by design (the
policy is a tiny 13k-param MLP).

**Parallel collection:** episodes are collected across `--workers`
parallel Node processes (default: CPU count, clamped to episode
count). Each worker gets its own trajectory/summary part file and its
own slice of the seeds (`--seeds`/`--seed-base` are split, never
duplicated); parts are merged into the single output files, so the
merged format is identical to a single-worker run. Speedup is roughly
linear up to core count *for the simulation-bound portion*. Lower
`--workers` if parallel Node processes run out of RAM.

**Bundled runner (startup):** each worker used to pay tsx startup
(transpiling the whole import graph) before simulating a single
episode. `node ml/desktop/rl/build-runner.mjs` bundles
`run_episode.mts` with esbuild into `run_episode.bundle.mjs` (plain
`node`, ~0.2s startup). `env.py` prefers the bundle when it exists and
falls back to tsx with a warning when it doesn't. The bundle is a build
artifact (gitignored), as are the scorer-model copies the build script
places in `ml/desktop/rl/models/` — `LearnedScorer` resolves models
relative to its own file, which after bundling is the bundle's
directory. `sweep.sh` builds the bundle up front (temp file + atomic
rename, so a running sweep never reads a partial bundle).

**The real startup killer was jsdom, not tsx.** `jsdom-setup.ts` used
to `import { JSDOM } from 'jsdom'` before every headless run. jsdom is
~10 MB across ~700 files plus its dependency tree; on a repo checked
out on WSL `/mnt/d` (DrvFs) that import alone took **25–45s wall and
~3s CPU per process** — and the sweep spawns one process per worker per
iteration. The harness now installs a ~1 ms hand-rolled DOM shim
(window/document/2d-canvas/localStorage) that is enough for Phaser's
import-time feature detection; headless game code never renders.
Set `TD_HEADLESS_DOM=jsdom` to force the old behaviour. One episode
went from ~27s wall to ~0.5s. This also speeds up `playtest/`,
`generate_data.mts` and brain-search, which share `jsdom-setup`.

**Per-episode I/O:** the runner batches a whole episode's trajectory
into one append instead of one `appendFileSync` per step (~60 sync
writes/episode; on `/mnt/d` that was ~0.4s/episode of blocked I/O).
`RLBrain` also caches the parsed policy JSON (240 KB) and scorer model
(210 KB) per process instead of re-reading them for every episode.

**Episodes per iteration:** the sweep targets ~3 episodes per worker
and rounds up to a multiple of `--workers` (minimum 64), e.g. 84 for
28 workers. A static split of 64 across 28 workers leaves 8 workers
with 3 episodes and 20 with 2, so most cores idle at the end of
collection. Override with `RL_EPISODES_PER_ITER`.

**PPO device:** `train_ppo.py` defaults to `--device auto`, which
picks **CPU**. The policy is 17→128→64→9 (~13k params); a PPO update
measured 0.29s on CPU vs 0.88s on an RTX 4070 because kernel-launch
latency dominates. Pass `--device cuda` to force the GPU. This is why
GPU utilisation stays near 0% — it is not the bottleneck.

```bash
# 8 parallel runners for training and eval
python ml/desktop/rl/train_ppo.py --pretrain --workers 8 \
    --init-from-scorer ml/desktop/models/scorer-arcane.pt \
    --policy-out ml/desktop/rl/policy-arcane.json
python ml/desktop/rl/eval_rl.py --policy ml/desktop/rl/policy-arcane.json \
    --episodes 50 --deterministic --workers 8 --out ml/desktop/rl/eval-arcane.json
```

**Torch:** this VM has CPU torch 2.15 in `~/.venvs/rl-torch` (for
verification only — too slow for real training). Alex's desktop needs
a CUDA torch install for actual runs.

## Additions (2026-12-17)

- **Top-K cell placement head.** `placement: "topk4"` on an
  `entity_pointer` policy reuses the 4-wide `branch` head as a learned
  choice over the top four hand-ranked cells from `pickCellInZone` /
  the Firewall picker. Slot 0 is the scorer's best cell; masks record
  available slots. `convert_to_entity_pointer.py --placement topk4` and
  `train_ppo.py --placement topk4` enable it; parity is pinned by
  `entity-pointer-topk-parity.json`.
- **Grid4 cell-feature placement head.** `placement: "grid4"` keeps the
  same hand-scorer 4-cell shortlist but scores the shortlisted cells with
  a learned pointer head over a 4x9 candidate feature bank
  (`PlacementFeatures.ts`: presence, col, row, path proximity, path cells
  in range 3/6, nearby towers, Firewall beam coverage with an unpaired
  Firewall, on-path flag). The cell features travel with each build
  trajectory step (`cellFeatures`), the query is conditioned on global
  actor features + build-tower token + zone token, and a learned per-slot
  `cell_bias` starts biased to the hand scorer's top cell. Training
  passes the feature bank through `flatten`/`ppo_update`; parity is
  pinned by `entity-pointer-grid4-parity.json`.

## Additions (2026-12-16)

- **Entity/pointer architecture.** `--entity-pointer` selects
  `EntityPointerActorCritic`: state v6 (787 dims) includes tower
  definitions and tower positions; build/tower/frontier/zone tokens feed
  pointer heads for `buildTower`/`upgradeTarget`/`sellTarget`/
  `manageTarget`, with `buildZone` a conditional candidate pointer over
  zone tokens (tower density, coverage, maze, exposure, topology,
  synergy). Action contract/masks are unchanged. Python/TS parity is
  pinned by `entity-pointer-parity.json`; `convert_to_entity_pointer.py`
  warm-starts from an old schema-2 policy.

## Additions (2026-12-15)

- **Endless mode.** `run_episode.mts`, `eval_protocol.py` and
  `train_ppo.py` accept `--match-mode endless` plus a wave cap. In
  endless, selection is by avg/median waves reached; reaching the cap
  is a truncation/success.
- **Structured state v4/v5.** v4 appends unclamped log-wave, endless
  flag, wave cap, mode-known flag and a 9-dim map one-hot. v5 appends
  Cypherpunk Firewall state: linked pairs, unpaired Firewalls, beam
  path coverage and implied DPS. `widen_structured_state.py --to 4|5`
  widens older policies with zero weights.
- **Firewall planning.** `src/systems/bots/learning/FirewallPlanning.ts`
  + `pickFirewallCellInZone` in `RLBrain.ts` pair Firewalls and score
  beam coverage across active paths, including on-path placements with
  reroute simulation.
- **TD-style shaping / diagnostics.** `--potential-coef` adds
  potential-based board-strength shaping; `--potential-model` loads a
  learned remaining-waves potential from `train_potential.py`.
  `analyze_structured_rollouts.py` reports per-head choice/entropy and
  `reset_structured_head.py` can zero a collapsed head for exploration
  experiments.

## Verification status (2026-11-06)

- TS side: `tsc` clean. Random-policy smoke test (2 episodes):
  0 wins, avg wave 9.0. Trajectory validation passed on 50 steps
  (17-dim states in [0,1], masks match affordability, logprobs
  correct, rewards recompute from deltas). Deterministic mode is
  byte-identical across runs with the same seeds.
- Python side: GAE verified against hand-computed examples. Policy
  forward shapes correct, masking zeroes invalid actions after
  softmax, export→load round trip exact. PPO update on a synthetic
  batch produces finite losses.
- **End-to-end:** 1-iteration PPO run completed (Python → TS runner →
  trajectories → PPO update → checkpoint). BC warm start + 2-episode
  deterministic eval ran (avg wave 8.0 vs 3.5 for random policy).
- Untested: multi-iteration training, `--resume`, full 50-episode
  eval, CUDA path, real scorer checkpoint transfer (models live on
  Alex's desktop).

## Known limitations

- **Episode granularity, not tick-level.** Python can't step the game
  tick-by-tick — it drives whole episodes via subprocess. A
  persistent Node process with a JSON-RPC interface would be faster
  (no per-episode Node startup) and would allow mid-wave decisions.
  Future optimization, not needed for the prototype.
- **Between-waves decisions only.** The brain returns skip mid-wave.
  Mid-wave upgrades (spending kill gold during combat) are a real
  part of play but not yet in the action space.
- **No placement learning.** The WHERE is fixed to the imitation
  scorer. If the scorer is wrong for a situation, RL can't fix it.
  A future version could let RL pick the cell too (much larger action
  space — needs a CNN board encoding).
- **Single map (plains), single difficulty default (hard).**
- **BC data is thin** (49 arcane examples; psionic 106 is better) —
  the warm start is weak for arcane.
- **Reward shaping is a guess.** The +0.1/wave, −0.5/life weights
  were chosen by intuition, not tuned. If training stalls or the
  agent learns degenerate behavior (e.g. never spending gold, or
  spamming cheap towers), the reward function is the first thing to
  revisit.

## Next steps

1. **Run it.** Multi-iteration training on Alex's GPU. Watch whether
   win rate climbs above the 20/50 imitation baseline.
2. **Tune rewards** if the agent plateaus or learns degenerate
   behavior.
3. **Add mid-wave upgrade actions** (the brain already gets called
   mid-wave every 30 ticks).
4. **Expand to other factions** — psionic is wired up (5 towers,
   slots 5–6 padded/masked, baseline 13/50). Adding another faction
   is: a `FACTION_TOWERS` entry in `env.py` + `RL_FACTION_TOWERS` in
   `RLBrain.ts` + a baseline in `eval_rl.py` + the faction name in
   `sweep.sh`/`sweep-multi.sh`. Void is the interesting test: 0%
   imitation baseline means any RL win is pure discovery.
5. **CNN board encoding** — replace the 17-dim hand-crafted state
   with a spatial board representation so the policy can see the maze.
6. **Persistent Node process** (JSON-RPC) for faster episode
   collection once the pipeline is proven.

## Additions (2026-12-17, behavior-preserving residual + generalization)

- **Residual entity/pointer architecture.** `entity_pointer_residual` keeps the
  flat schema-2 trunk/value/base linear heads intact and adds zero-initialized
  additive pointer deltas for `buildTower`, `upgradeTarget`, `sellTarget`,
  `manageTarget` and `buildZone` using state-v6 tokens. Conversion via
  `convert_to_entity_pointer.py --residual` matches the flat policy exactly at
  initialization (11/11 factions, 880/880 deterministic endless episodes).
  Training flags: `train_ppo.py --structured --entity-pointer --residual-base
  [--freeze-base]`.
- **All-faction generalization experiments.** Details and CSV/JSON data under
  `ml/desktop/rl/experiments/generalization/` and
  `GENERALIZATION_PLAN.md`. Residual frozen was safe but small (Celestial
  +0.23, Psionic +1.15). Zero-initialized state widening to v6 was stronger
  (Mechanical +2.21, Military +3.20, Psionic +1.07, Harmonic +1.12 avg waves
  on endless; no endless regressions), with standard-30 guardrail flags on
  Mechanical/Psionic.

### Guardrail selection (2026-12-17 follow-up)

`train_ppo.py` can enforce a standard-30 guardrail during endless-mode
checkpoint selection:
- `--eval-guard-frac` (standard wins fraction of start policy)
- `--eval-guard-avg-frac` (standard avg-wave fraction of start policy)
- `--eval-guard-waves` (default 30)

Fresh-seed validation and guardrail retraining data live in
`ml/desktop/rl/experiments/generalization/` (see `PHASE_REPORT.md`).


### State v7 feature expansion (2026-12-18)

Structured state v7 (868 dims) appends 81 zero-init-widen features after v6:
6 macro economy/board, 48 per-zone candidate/level/DPS features, and 27
next-3-wave composition features. `widen_structured_state.py --to 7` widens
flat policies with zero input weights. Guardrail-selected widen7 adopted
Mechanical (+2.17 fresh endless; std wins 20→22), Infernal (+8.30 fresh;
std wins 36→40), Nature (+0.54 fresh), while Harmonic keeps widen6 (+1.30
fresh, std 43→49). See `experiments/generalization/PHASE_REPORT.md`.


### Standard-anchored base-KL training (2026-12-18)

`train_ppo.py --base-kl-coef C [--base-kl-final C2]` adds a penalty on
`logprob - frozen_initial_policy_logprob` during structured PPO updates to
limit standard-mode drift. Tested on Military/Psionic widen6 and Infernal
widen7; see `experiments/generalization/PHASE_REPORT.md`.


### Shared pilot and capacity ablation (2026-12-18)

`train_ppo.py --train-factions f1,f2,...` collects mixed-faction rollouts into
one flat policy. A naive pilot initialized from Mechanical widen7 did not
transfer to Arcane/Harmonic/Psionic. `expand_flat_width.py` does behavior-
preserving flat width expansion; 512-wide Mechanical/Psionic guardrail runs
did not beat 256-wide and doubled policy size, so width scaling is deprioritized.
See `experiments/generalization/PHASE_REPORT.md`.


### Mixed-mode training + planning note (2026-12-18)

`train_ppo.py --train-modes endless,standard --train-standard-waves 30` splits
each iteration's episodes across endless and standard-30 matches for one
policy. Mixed training gave guardrail-clean candidate gains on Arcane,
Celestial and Psionic (see `mixed_mode_validation.csv` / PHASE_REPORT.md).
Optional one-step value reranking of placement cells (`RL_PLANNING_CELLS=1`)
degraded every tested policy and is not recommended.


Repeated entries in `--train-modes` act as weights (e.g.
`endless,standard,standard` = 1:2) with unique per-task trajectory tags.
1:2 mixed training did not rescue Military/Cypherpunk standard average wave.


### State v8 feature expansion (2026-12-19)

Structured state v8 (928 dims) appends 60 zero-init-widen features: global
readiness/economy (DPS, upgrade affordability/costs, coverage, frontier) and
per-zone placed-tower role mix. Widen8 gave Military a significant fresh-seed
endless gain (+2.27) with standard-avg regression, and Aliens a standard-avg
improvement with tiny endless gain. See `experiments/generalization/`.


### Shared distillation model (2026-12-19)

`distill_shared.py --data 'trajectories/*.jsonl' --out shared.json` trains one
shared state-v8 flat StructuredActorCritic from per-faction teacher rollouts
by joint log-prob + value MSE. The 30-epoch shared student was evaluated
zero-shot across all 11 factions; see `shared_distillation_zero_shot.csv`.

Since 2026-12-20 the shared distiller also supports:
- `--soft`: consume per-head teacher distributions recorded with
  `run_episode.mts --soft-targets`. The full 10-head loss covers
  sell/send/frontier/manage/cell placement, using the recorded conditional
  masks for alternative parents (the old `soft_loss` covers only
  build/wait/upgrade and is used for the legacy 441-dim data).
- `--pt-out`: best-in-memory `.pt` checkpoint (policy + optimizer + state
  version metadata), not just JSON.
- `--gamma`, `--value-coef`, `--normalize-returns`, `--grad-clip`,
  `--device`, and actor-NLL checkpoint selection.

`run_episode.mts --soft-targets` (or `RL_SOFT_TARGETS=1`) records masked
per-head teacher distributions and conditional parent masks in every
trajectory row; `RLBrain` must have a structured policy loaded. Generate
teacher data on fresh seeds and evaluate the student with sampled play.



### Entity-set v2 transformer (state v9, 2026-12-21)

The next-generation generic policy is `arch: entity_set_v2`
(`EntitySetActorCritic` in `policy.py`, mirrored in pure TypeScript in
`RLBrain.ts`). It consumes structured state v9 (1907 dims), which packs
semantic entity tokens instead of flat slot features:

- global 75
- 8 build tokens x 32 (present, affordable, cost, onboard count, 28-dim
  `towerDefinitionFeaturesV2` vector)
- 32 tower tokens x 40 (present, level, upgrade/cost/sell, zone, col/row,
  cells/range, damage/upgrade stats, 28-dim definition vector)
- 12 zone tokens x 18 (v4–v8 zone features + centroid)
- 8 frontier tokens x 10 (mechanic one-hot, actionable, income, growth)

The network is a d=128, 2-layer Pre-LN 4-head masked self-attention
encoder over active tokens with per-type encoders. Action heads are
pointer queries over the matching entity tokens (`buildTower`,
`upgradeTarget`, `sellTarget`, `manageTarget`), cross-attention
`buildZone` from `[global, chosen build token]` to zones, and
parent-conditioned heads for `branch`/`send`/`frontierBuy`/`manageAction`.
The critic is decoupled and predicts a 41-bin symlog two-hot distribution
whose expectation is the scalar value.

Training entry points:

```bash
python3 ml/desktop/rl/distill_shared.py --data 'trajectories/*.jsonl' \
  --out shared-es.json --arch entity_set_v2 --soft
python3 ml/desktop/rl/train_ppo.py --structured --arch entity_set_v2 \
  --init-policy shared-es.json --train-factions arcane,mechanical
```

`make_entity_set_fixture.py` regenerates the Python<->TS parity fixture
(`entity-set-parity.json`) and the 61-token latency benchmark state
(`entity-set-bench-state.json`). Gate 1 status: parity (<1e-4),
permutation equivariance (<1e-5), and export size (4.81 MB < 5 MB) pass;
single-decision latency on the max 61-token board is ~7 ms and does not
meet the <2 ms pure-TS target. Phase 2 is on hold pending a latency
decision.

### Scaled shared distillation (2026-12-19)

Distilling 660 teacher trajectories (30 endless + 30 standard-30 per faction)
into one state-v8 shared policy yielded fresh-seed zero-shot endless gains on
Mechanical +0.89, Military +3.12, Infernal +3.21, Celestial +0.23 but standard
guardrail regressions remain; intended as shared initialization + guardrailed
per-faction fine-tuning. See `shared_distillation_big_validation.csv`.


### Shared-init fine-tuning (2026-12-19)

Starting per-faction 1:1 mixed endless/standard training from the scaled
shared state-v8 policy gave Military fresh endless +3.52±2.71 vs baseline
(standard wins 20→20, std avg −0.96), improved Void over shared init but below
specialist, and no gain on Aliens/Cypherpunk. See `shared_finetune_validation.csv`.

## Live pacing and the VS CPU board

`RLBrain.fastBuild` makes `BotAI` ask for one move per frame until the policy
waits, matching the unlimited build phase in `HeadlessMatch`. The CPU's
board (`CpuBoard`) and `HeadlessMatch` both run on
`src/systems/board/BoardSim.ts`, and `CpuBoard.test.ts` checks that whole
matches come out identical.

**Scores from before 2026-12-25 are not comparable for Infernal, Celestial and
Aliens.** Headless matches used to skip the wave-start/wave-end tower rules. Set
`waveLifecycle: false` in `MatchConfig` to reproduce them. Paired results are in
`experiments/generalization/live_rules/` (run `summarize.py`). One difference
remains: live policies see non-zero Versus inputs, and training leaves them zero.

## Teaching from searched plans

For faction+map cells the bots lose (results in
`experiments/generalization/plan_taught/`):

1. `run_opening_search.py infernal/spiral,...` evolves build plans.
2. `replay_plans.py --src es2/openings_live --glob '*-r?.json' --out es2/plans`
   re-scores them on fresh seeds and keeps the best per cell.
3. `collect_plans.py --driver plan ...` writes labelled games; with
   `--driver student.json` the student plays and the plan labels (DAgger).
4. `collect_dagger.py --teacher P.json --skip-plans es2/plans ...` collects the
   ordinary games to hold on to, leaving planned cells out.
5. `train_dagger.py --plan-data ... --init P.json` mixes the two.
6. `train_mtppo.py --cells ... --loose ...` practises with extra games and a
   weaker drift penalty on those cells.
7. `cand_table.py` compares candidates on dev seeds; `eval_promotion.py` is the
   one-shot check.
