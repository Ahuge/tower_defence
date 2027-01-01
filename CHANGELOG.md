# Changelog

## 2026-12-31 (New Aliens bot in the game, and big armies no longer freeze it)

- The Aliens bot trained on 30-wave builds now plays RL Spawn Aliens in VS CPU.
  It wins by massing Swarmlings: up to about 700 units by wave 30.
- Fixed a freeze when watching the CPU's board: every CPU move redrew every unit
  from scratch. With 400 units each move froze the test browser for about 1.1
  seconds; it now takes about 0.1 ms. Opening the view is quick too.
- RL bots choose moves faster with big armies, 11.5 to 5.3 ms at wave 30 on
  Serpentine, and make exactly the same moves as before. On a slowed-down phone
  test, building still drops frames late in the game.
- Stopped tracking 6.5 GB of old tuning results. They stay on local disk.
- Browser tests on GitHub skip the CPU-board timing run, which has nothing to
  pass or fail and pushed the job past its 20-minute limit.

## 2026-12-30 (An Aliens bot that wins 30-wave games)

- Searched for build plans in full 30-wave games and trained an Aliens-only RL
  bot on them. On untouched test seeds it wins 98 of 160 30-wave games instead
  of 1, and 134 of 160 20-wave games instead of 104. It no longer slips on
  Islands, Plains or Siege. Random maps and Gauntlet are still weak.
- Fixed the browser tests crashing on GitHub before running any test: Playwright
  was loading this branch's 6.9 GB diff into memory.

## 2026-12-29 (RL bots learn from searched build plans)

- Trained a new shared RL bot under the real rules by showing it winning build
  plans on maps it always lost, then letting it practise. On untouched test
  seeds it wins 1364 of 1760 20-wave games instead of 1151, and 675 instead of
  553 at 30 waves. Biggest jumps: Military 39 to 131 of 160, Nature 80 to 127,
  Infernal 75 to 111.
- It passes the ship rule for Nature, Military, Aliens, Infernal and Psionic.
  Void, Celestial and Harmonic are trade-offs; Arcane, Mechanical and
  Cypherpunk are better off with their current bots.
- A build plan can now drive or label a bot's games (`ScriptedPlan` in RLBrain),
  and a plan given to an old-format bot raises an error instead of being ignored.
- The new bot now plays Aliens, Celestial, Harmonic, Infernal, Military, Nature
  and Psionic in VS CPU. Known costs: Aliens drops some games on Islands, Plains
  and Siege that it always won, and Harmonic is slightly worse in endless. Void
  keeps its bot because the new one wins fewer 30-wave and endless games.
- Fixed training games throwing away the bot's first build move when a wave ended
  on one of its mid-wave turns. Live games never did this. Replaying 2,640 games
  moved wins by at most 6 in 880, so the scores above still stand.

## 2026-12-25 (The CPU opponent plays the real game)

- In VS CPU, the CPU's board now runs on the real game engine instead of a
  simplified stand-in. Its towers face the same armor, shields and resistances
  yours do, mobile units (Swarmlings, wolves, drones) fight, every tower trait
  works, and it earns the same gold you do, including the 10 base gold per wave
  it was missing. This applies to every CPU opponent, not just the RL ones.
- The CPU can no longer build a tower that seals off its path.
- When you view the CPU's board, its mobile units now walk around.
- Training and live play now share one engine (`BoardSim`), and a test checks
  that a bot plays the same match move for move in both.
- Fixed the training engine skipping wave-end rules: Imps never expired,
  Hellfires never decayed, Brood Mothers never spawned Swarmlings, and Celestial
  life gain never paid out. Under the real rules the shipped RL Infernal bot
  wins 86 of 192 test games instead of 165, so it needs retraining. Celestial
  and Aliens do slightly better; the other factions don't change measurably.

## 2026-12-25 (RL bots build at full speed in VS CPU, opening search)

- RL opponents now build as fast as one move per frame (up to 64 a second)
  between waves, instead of one move every 4 seconds. They train with unlimited
  moves, so the old pace made them weaker live than in our tests, mostly Aliens
  and Cypherpunk, and all of them if you started waves early. Other CPU bots
  keep the slower pace.
- The CPU says it's ready only once an RL bot has finished building. It also no
  longer loses its ready vote when you clear a wave after it does, which used to
  make you wait out the full 30 seconds.
- New `opening_search.mts` and `run_opening_search.py`: search for build plans
  on the faction and map pairs the RL bots lose.

## 2026-12-24 (shared RL bot for six factions, lobby launch fix)

- Cypherpunk, Nature, Aliens, Military, Infernal and Harmonic now share one RL
  bot in VS CPU (`policy-shared-s2.json`, 4.3 MB compressed), replacing five
  separate files. Infernal and Harmonic trade a tiny drop in standard games for
  much longer endless runs. Other factions keep their bots.
- Fixed a lobby race: picking your faction before the RL bot finished loading
  started the match against the default Balanced bot with a random faction. The
  match now waits for the bot, then starts by itself.
- The VS CPU end-to-end test checks which bot is really playing, and covers
  Nature.

## 2026-12-24 (final check of the shared bot)

- Tested the shared bot on unused seeds against the RL bots on this branch. It
  passes the ship rule for Nature, Military, Aliens and Cypherpunk, has a
  trade-off on Infernal, Harmonic, Psionic and Celestial, and shows no gain on
  Arcane and Mechanical.
- Fixed `export_live_policy.py`: for state-v9 bots it zeroed tower inputs
  instead of the Versus inputs.
- New `eval_promotion.py` (ship rule in code) and `ablate_v9.py`. The bot relies
  on tower and zone features; map topology, upcoming waves and frontier inputs
  show no measurable effect.


## 2026-12-23 (shared bot trained to win: better overall, not shipped)

- Trained the shared bot on all 11 factions at once. With sampled moves, as in
  the live game, it gets 8-11% further than the specialists in endless and on
  Random maps, and is level in standard 30-wave games.
- It misses the strict Phase 3 gate: small standard 30-wave drops on Mechanical
  and Psionic (and on Void against its specialist). Not shipped.
- Fixed the endless reward (any death before wave 60 scored as a full loss) and
  found a second flaw: lives lost on the fatal wave were never charged, so
  surviving a wave could score worse than dying on it.
- New `train_mtppo.py` and `diagnose_reward.py`.

## 2026-12-23 (one shared bot now matches all 11 specialists)

- A single policy, distilled with soft labels from standard, endless and Random
  map games, reaches 98-101% of the specialists' average wave in all eight
  evaluation settings (80 fresh games per faction each). The previous shared
  model managed 81-99%.
- The gain is from the data and soft labels, not the transformer: the old flat
  network on the same v9 state does as well, and transfers better to factions
  it never saw. DAgger rounds added nothing measurable.
- Not shipped: it matches the specialists, it does not beat them yet.
- Flat policies now export the right version tag for v9 states.
- Details: `ml/desktop/rl/experiments/generalization/PHASE_REPORT.md`.

## 2026-12-22 (entity_set_v2 Phase 2 started: DAgger pipeline, latency budget relaxed)

- **Latency gate relaxed from 2 ms to 10 ms per decision (desktop).** The live
  bot thinks once every 4 s, so ~7 ms is about 0.2% of the time, and headless
  games make only ~150 network calls. WebGPU/WASM is not worth the complexity.
  Phone latency still has to be measured before anything ships.
- **DAgger labelling in the runner.** `run_episode.mts --teacher T.json` lets
  one policy play while the specialist labels every visited board;
  `--record-state-version 9` stores v9 states for v2 teachers.
- New `collect_dagger.py`, `train_dagger.py` (faction-balanced, cosine LR,
  vectorised 10-head soft loss equal to `soft_loss_full`), `eval_gate2.py`
  and `pipeline_dagger.sh`.
- Noted: the "maze gain" state feature samples 40 random cells from the game
  RNG, so policies with different state layouts diverge on the same seed.

## 2026-12-21 (entity_set_v2 Phase 0–1: state v9 + semantic token transformer)

Implemented Phases 0–1 of the `plan.md` RL redesign: a genuinely
slot-independent, cross-faction semantic entity-set policy. Stopped at
Gate 1 (before any Phase 2 distillation/training) to report metrics.

**Phase 0 — state v9 token pack (1907 dims).** Added the 28-dim semantic
`towerDefinitionFeaturesV2` vector (role, range, AoE/chain, slow, shred,
DoT, econ, anti-air, mobile, firewall, aura, expiry/decay, upgrade gain,
branch availability, damage type) and packed structured state v9 as
global 75 + 8 build × 32 + 32 tower × 40 + 12 zone × 18 + 8 frontier × 10.
Mirrored constants in `env.py` and `RLBrain.ts`; `validatePolicyWeights`,
`run_episode.mts`, and `RLBrainOptions` accept version 9. Added TS and
Python v9 tests.

**Phase 1 — `EntitySetActorCritic` (`arch: entity_set_v2`).** d=128,
per-type linear/LayerNorm/tanh-GELU encoders, 2-layer Pre-LN 4-head masked
self-attention (inactive tokens are masked keys/values), pointer heads for
`buildTower`/`upgradeTarget`/`sellTarget`/`manageTarget`, cross-attention
`buildZone` from `[global, chosen build token]` to zone tokens,
parent-conditioned `branch`/`send`/`frontierBuy`/`manageAction`, and a
pooled mean `kind` head. Decoupled critic with its own type encoders,
active-token mean+max pooling, and a 41-bin symlog two-hot value head.
Implemented exact masked per-head KL (`_structured_kl_to_base`), full
10-head token-aware soft loss (`soft_loss` / `soft_loss_full`), and a
pure-TypeScript runtime using flat `Float32Array` ops (no WASM). Added a
compact JSON writer (`_dumps_compact_json`) to keep exports under 5 MB.
`distill_shared.py --arch entity_set_v2` (hard and `--soft`) and
`train_ppo.py --structured --arch entity_set_v2` now construct, train,
export, and reload the entity-set policy (state-v9 PPO, exact base-KL
anchor, symlog critic loss, token-aware teacher soft anchors).

**Gate 1 measurements:**
- Python↔TS parity (`entity-set-parity.json`, 14 cases covering all 7
  action kinds): joint log-prob and value agree within `1e-4`.
- Permutation equivariance: value, kind, token representations, and all
  pointer/parent-conditioned heads match within `1e-5` under within-group
  slot swaps (`rtol=0`).
- Exported policy JSON: 4,812,564 bytes (~4.81 MB, under 5 MB).
- Pure-TS single-decision latency on the max 61-token board (32 towers,
  8 builds, 12 zones, 8 frontier): **~7.0–7.1 ms**, which **misses the
  <2 ms Gate 1 target**. The forward pass is ~20M MACs and scalar JS
  sustains ~3.5 GMAC/s, so the target is not reachable in pure JS without
  WASM/WebGPU or a smaller model; reported honestly rather than relaxing
  the gate silently.
- Validation: `npx tsc --noEmit` clean; Vitest full suite green; Python
  `ml/desktop/rl/test_rl.py` green including new entity-set
  equivariance/roundtrip/KL/PPO/soft-loss tests; runner bundle rebuilt and
  smoke-tested end-to-end on v9 rollouts, `distill_shared --soft`, and
  `train_ppo` entity-set PPO step.

Gate 1 is **not cleared** because of the latency miss; Phase 2 was not
started pending a decision on the latency budget/model size or runtime.

## 2026-12-21 (corrected held-out gate: adopted candidates re-evaluated)

Ran the corrected evaluation gate on the candidate adoption list using
fresh seed 310007..312407 (never used for training/selection), paired
standard-30 and endless-60 protocols, sampled play (T=1.0, 2 repeats),
Random maps, and feature-zeroing ablations. 132 eval JSONs saved in
`ml/desktop/rl/experiments/generalization/corrected_gate/` with
`final_gate_summary.json`.

Headline results (paired Δ avg waves ±95% CI vs documented specialists):
- Harmonic widen6: std +0.12±0.07 (48→50 wins), endless **+1.27±0.46**.
  Endless gain replicates, but zeroing v6 *improves* it (+1.91±0.69), so
  the v6 block is not the cause; treat it as a trained-policy gain.
- Harmonic widen7: std −0.05±0.06, endless +0.66±0.40. Strictly worse
  than widen6; reject.
- Mechanical widen7: std +0.35±0.30, endless **+1.55±0.62**,
  sampled endless +0.50±0.68, Random-map endless +1.05±0.81. Cleanest
  all-around candidate; v7 zeroing removes ~44% of the endless gain.
- Nature widen7: std +0.28±0.30, endless +0.60±0.57, but sampled play
  is worse than baseline in both modes. Hold as marginal.
- Infernal widen7: endless **+9.30±3.14** (sampled +1.75±0.97) but
  standard-30 **−1.14±0.56**. Not a clean default; optional endless
  specialist only. The standard-avg regression is now confirmed on
  fresh seeds rather than hidden by the 36→39 wins count.
- Arcane mixed: no meaningful change; hold.
- Celestial mixed: deterministic std +0.21±0.13 but sampled std
  **−0.62±0.26**; reject.
- Psionic mixed: std wins 9→4 and sampled std −0.33±0.27; Random-map
  std +1.82±0.80 is interesting but needs more evidence. Hold.

Adoption recommendation: Mechanical widen7 is the only clean all-around
candidate; Harmonic widen6 is an endless-only trained-policy gain;
Infernal widen7 remains an endless specialist with a real standard
cost. No candidate is cleared as a universal production default.

## 2026-12-20 (RL audit fixes: critic, KL anchoring, truncation, soft distillation)

Acted on the three-audit review of the RL model/critic/environment and fixed
the bugs that were silently invalidating recent experiments before trying
any new "next steps." No new architecture work until these are validated.

Training/critic (ml/desktop/rl/train_ppo.py, env.py, policy.py):
- `--base-kl-coef` was mathematically broken: the base log-prob was detached
  inside `no_grad()`, so the gradient ignored the base policy and pushed
  sampled-action logprobs down without bound. Replaced with the exact masked
  per-head categorical KL(pi || base) over the heads the action uses
  (`_structured_kl_to_base`). This is the first real test of KL anchoring.
- Value clipping reused the 0.2 policy ratio clip on raw returns spanning
  [-1, 10+], freezing the critic whenever it needed to move more than 0.2.
  It is now opt-in (`--clip-value` with absolute `--value-clip`, default 1.0).
- Actor and critic gradients are clipped independently for decoupled
  architectures instead of one shared norm that let critic MSE shrink the
  actor step.
- Mixed-mode/multi-faction batches now normalize advantages per
  `(faction, mode)` group instead of pooling endless-60 and standard-30
  return scales. Group labels come from the runner's per-episode summary.
- `--structured-state-version` now actually accepts and builds v7/v8.
- `--resume` guardrail no longer compares standard-30 wins against endless
  cap-hit wins; `guard_wins`/`guard_avg_wave` are preferred in endless mode.
- `compute_gae` distinguishes true terminals from time/wave-limit
  truncations. Truncated episodes bootstrap `bootstrap_value` (or the last
  value) instead of teaching the critic that survival is absorbing. PBRS
  uses the same per-wave gamma as GAE and no longer zeroes potential on
  truncated episodes. `distill_shared` value targets use the same rule.

Environment/runner (RLBrain.ts, HeadlessMatch.ts, run_episode.mts, types.ts):
- Fixed endless cap accounting: the loop now stops before opening the
  wave maxWaves+1 build phase, and `capReached` distinguishes a real cap
  clear from a `maxSimMs` timeout that happened to be on wave MAX_WAVES.
  A wall-clock timeout mid-cap-wave is now a truncated survival episode,
  not a win. Ordinary endless deaths remain true terminals.
- Trajectory rows carry `truncated` / `bootstrap_value`; summary rows carry
  `faction`, `matchMode`, and `capReached` so mixed-mode grouping is exact.
- Branch-transformed towers (e.g. mech_piercer, nature_razor_bramble) no
  longer encode as `rosterIdx=-1`, which the Python/entity-pointer decoder
  silently mapped to build-roster slot 0. Unknown/branch-only towers now
  use an explicit roster-0 sentinel and a zeroed definition block.
- State v8 readiness/maxed/cost features use `upgradeChoices()`, so
  branch-only upgrade points are no longer counted as max-level.
- Sell refunds are tracked per reward window and subtracted from the
  budget-delta gold-income formula, removing the sell-for-income exploit.
- `simulatePlacementState` keeps the candidate cell occupied through
  `extractStructuredState` (and restores afterward), so the critic's
  simulated next-state sees the actual post-placement board.
- Downgraded structured actions now record the executed `wait` action and
  its exact log-probability instead of the unreachable sampled action.

Distillation/evaluation (distill_shared.py, distill_structured.py,
eval_protocol.py, ablate_features.py):
- `distill_shared` gained `--soft` (full-teacher distributions), `--pt-out`
  best-in-memory checkpoint export, `--gamma`, `--value-coef`,
  `--normalize-returns`, `--grad-clip`, and `--device`. Validation now
  selects on actor NLL, not critic-dominated mixed loss. Legacy hard-mode
  still works. `soft_loss` CUDA parent-index bug fixed.
- New full 10-head soft loss (`soft_loss_full`) handles sell/send/frontier/
  manage/cell-placement teachers with conditional masks, replacing the
  build/upgrade/wait-only approximation.
- `run_episode.mts --soft-targets` records masked per-head teacher
  distributions (including every legal alternative parent) plus
  conditional masks. `sampleStructuredPolicy` returns complete soft targets
  without changing sampled actions.
- Eval protocol now rejects the retired, repeatedly reused 50007 seed set
  unless `--allow-legacy-seeds` is explicit; `FRESH_SEED_STARTS` and
  `--require-fresh` support clean held-out standard-20/30, Random-map, and
  endless sets. Sampled-play evaluation was already supported.
- Added `ablate_features.py` + runtime `RL_ZERO_FEATURES=v7,v8` hook for
  feature-zeroing tests of whether the new state blocks caused gains.

Validation: `npx tsc --noEmit` clean; RLBrain vitest 57/57; Python RL suite
all passing (incl. new GAE truncation, per-group normalization, exact-KL
direction, value-clip, soft-loss, and distill checkpoint tests). Rebuilt
`run_episode.bundle.mjs`; smoke-tested `--soft-targets` end to end.

Evaluation hardening (same day, follow-up): added bootstrap 95% CIs and
paired bootstrap deltas to `eval_protocol.py`; `--eval-seed-start` /
`--eval-n-seeds` / `--eval-require-fresh` in `train_ppo.py` so mid-run
selection can use fresh held-out standard-30 seeds instead of the reused
dev set; `--checkpoint-evals` writes a .pt snapshot at every eval so
best-of-N selection is auditable. Headless tests pin the cap-vs-timeout
behavior (maxSimMs during cap wave is not a win; no wave max+1 build
phase).


## 2026-12-19 (shared-init fine-tuning)

Fine-tuned the scaled shared state-v8 model per faction with 1:1
endless+standard-30 mixed rollouts and standard guardrail on baseline-held
factions. Military improved from shared 17.50 to 19.00 dev / fresh endless
18.68 vs 15.15 baseline (+3.52±2.71) with standard wins 20→20 but std avg
−0.96±0.19 regression; Void improved over shared init to35.40 dev but remains
below 39.45 specialist; Aliens/Cypherpunk did not beat shared start/baseline.
Data: `shared_finetune_validation.csv`, PHASE_REPORT.md.


## 2026-12-19 (scaled shared distillation)

Scaled shared-faction teacher distillation from 10+10 to 30 endless + 30
standard-30 episodes/faction (660 trajectories, state-v8 teachers), trained
30 epochs. Fresh-seed zero-shot gains: Mechanical +0.89±0.64, Military
+3.12±1.82, Infernal +3.21±1.91, Celestial +0.23±0.15 endless; standard-30
guardrail still regresses on some factions (Mechanical wins 20→4, Psionic 6→0).
Use as shared init with per-faction guardrailed fine-tuning. Data:
`shared_distillation_big_validation.csv`, PHASE_REPORT.md.


## 2026-12-19 (shared model distillation)

### Proper Shared-Faction Model via Teacher Distillation

Added `ml/desktop/rl/distill_shared.py`: distills deterministic trajectories
from all 11 per-faction state-v8-widened teachers into one shared state-v8 flat
StructuredActorCritic (24,741 steps, 220 trajectories: 10 endless + 10
standard-30 episodes per faction). Val joint NLL fell 2.16 -> 0.68 over 30
epochs. Zero-shot 80-game endless eval of the shared student reached near
baseline on several factions (Harmonic 31.10 vs 31.44, Infernal 23.40 vs 22.18,
Celestial 20.96 vs 20.77, Cypherpunk 22.00 vs 23.76) and far exceeded naive
single-faction initialization, while still trailing specialized baselines on
hard factions (Void 27.16 vs 39.45, Military 11.16 vs 15.53). Data:
`shared_distillation_zero_shot.csv`.


## 2026-12-19

### Structured State v8 Readiness/Economy + Zone Role Mix

Added structured state v8 (928 dims = v7 868 + 60): 12 global readiness/economy
features (total DPS, affordable upgrades, cheapest/total upgrade cost,
max-level count, total placed-tower path coverage, average level, mobile/aura
counts, frontier count/income/growth) and 12 zones x 4 placed-tower role
counts (wall, damage, slow, other). Zero-initialized widening supports flat
policies (`widen_structured_state.py --to 8`), TS extraction/tests and Python
export/validation.

Guardrail-selected widen8 on the four remaining baseline factions:
- Military: dev 17.60; fresh endless +2.27 ±1.87 (significant), standard wins
  20→20 but avg wave −0.39 ±0.14 (regression). v8+mixed gave no gain; v8+base-KL
  0.01 with 0.98 avg guard gave fresh +0.62 ±0.97 n.s., standard avg −0.05 ±0.07.
  Held under strict no-regression gate; viable candidate if standard wins parity
  is sufficient.
- Aliens: dev 14.01; fresh endless +0.21 ±0.23 n.s., standard avg +0.54 ±0.35
  (significant improvement); safe optional candidate.
- Void, Cypherpunk: no gain; baseline retained.

Data/report: `widen8_remaining_validation.csv`, `widen8_military_options.csv`,
`PHASE_REPORT.md`.


## 2026-12-18 (late)

### Mixed-mode weighting by repeated mode entries

Repeated `--train-modes` entries now weight rollouts (unique per-task trajectory
tags): `endless,standard,standard` = 1:2 split. Guardrail-selected Military
(17.00 dev; fresh +0.76±1.21 n.s.; std avg −0.34±0.13) and Cypherpunk (23.77;
fresh +0.31±0.58; std avg −0.71±0.48) did not improve; both held on baseline.
Data: `mixed_ratio_validation.csv`, `PHASE_REPORT.md`.


## 2026-12-18 (evening)

### Mixed standard+endless training and inference-planning negative result

- Added `train_ppo.py --train-modes endless,standard --train-standard-waves 30`
  to split every iteration's rollout batch across endless and standard 30-wave
  episodes for one policy. Guardrail-selected mixed training produced clean
  fresh-seed/standard-30 wins for **Arcane** (+0.33±0.24 endless, std avg
  −0.07 n.s.), **Celestial** (+0.28±0.12, std avg +0.25) and **Psionic**
  (+0.74±0.54, std wins 6→6), with Psionic/Military first pilot results and
  remaining factions in `mixed_mode_validation.csv`. Cypherpunk held (std avg
  −0.57); Military held; Aliens/Void baseline.
- Added optional `RLBrain` inference-time `planningCells` (`RL_PLANNING_CELLS=1`):
  simulate each hand-top-4 placement cell and select max critic V(s'). It
  degraded all adopted policies badly (Harmonic −11.79, Mechanical −4.94,
  Nature −0.51, Infernal −7.95 avg waves); documented as rejected.
- Data/report: `planning_cell_rerank_eval.csv`, `mixed_mode_validation.csv`,
  `experiments/generalization/PHASE_REPORT.md`.


## 2026-12-18 (continued)

### Shared-Model Pilot, Capacity Ablation, and Recommendation Data

- Added `--train-factions` to `train_ppo.py` for mixed-faction rollouts. Naive
  shared-policy pilot initialized from Mechanical widen7 and trained 10 iters
  across Arcane/Mechanical/Harmonic/Psionic: zero-shot init was far below
  baselines on other rosters (Arcane 8.8, Harmonic 4.0, Psionic 8.4) and 320
  mixed episodes did not adapt (final 11.4/4.0/9.5). Proper shared training
  needs teacher distillation or faction-conditioned tokens with a larger
  mixed rollout budget.
- Added `expand_flat_width.py` behavior-preserving width expansion (exact init
  parity; extra channels zero-output but trainable). 512-wide guardrailed
  ablations on Mechanical/Psionic did not improve over 256-wide (Mechanical
  stayed 16.65; Psionic iter10 guard rejected std wins 1<6, selected 17.51)
  while doubling policy size (~13MB→32MB). Raw width is not the bottleneck.
- Data/report: `shared_model_pilot.csv`, `capacity_ablation_512.csv`,
  `experiments/generalization/PHASE_REPORT.md`.


## 2026-12-18

### Structured State v7 Feature Expansion (Macro/Zone/Wave Composition)

Added structured state v7 (868 dims = v6 787 + 81 appended features) with
zero-initialized flat-width widening support (`widen_structured_state.py --to
7`; TS/Python validation, extraction, and state test):
- 6 macro economy/board features (tower count, summed levels, sell value,
  base cost, candidate cells, on-path candidates).
- 12 zones x 4: candidate count, on-path candidates, placed level sum,
  placed tower DPS.
- Next 3 waves x 9 composition features: count, HP, flying, armored,
  shielded, swarm, evasive, splitter, boss.

Guardrail-selected widen7 training (10 iters, standard-30 wins/avg ≥0.95x
guardrail) with fresh-seed validation (`seed-start 50007`) and standard-30
guardrail comparison:
- **Mechanical**: fresh endless +2.17 ±0.76; standard wins 20→22, avg
  22.32→22.51. Fixes widen6's standard regression — clean adopt.
- **Infernal**: fresh endless +8.30 ±2.81 (31.09 vs 22.79); standard wins
  36→40, avg 27.07→26.04. Large win with improved standard wins.
- **Nature**: fresh endless +0.54 ±0.41; standard avg 15.34→15.60, wins 0→0.
- **Harmonic**: widen7 passes guard (+0.82 fresh, std 43→46) but widen6 is
  stronger (+1.30 fresh; std 43→49), so keep widen6 for Harmonic.
- **Military** passes guard at +1.36 ±1.99 fresh but below its widen6/guard
  checkpoints and standard avg slightly lower; held.
- **Psionic** widen7 iterations rejected by guardrail (std wins 0<6); baseline
  retained. Arcane/Void/Aliens/Cypherpunk restored baseline (no endless gain);
  Celestial negligible/mixed.

Data/report: `ml/desktop/rl/experiments/generalization/widen7_all_factions_summary.csv`
and `PHASE_REPORT.md`.

Added standard-anchored base-KL training (`--base-kl-coef`,
`--base-kl-final`) to `train_ppo.py` (frozen copy of initial policy;
penalty on `logprob - base_logprob`). Tested on Military/Psionic widen6
and Infernal widen7 with strict guardrail: Military/Psionic passed binary
guardrail but still lost standard average wave and fresh-endless gain was
not significant; Infernal's KL run suppressed its endless gain. Baseline
retained for Military/Psionic; Infernal widen7 stays adopted.


## 2026-12-17

### Behavior-Preserving Residual Entity/Pointer Architecture and Generalization Audit

Added a residual schema-2 architecture (`entity_pointer_residual`) that keeps
the flat model's trunk, value head and all base linear heads intact and adds
zero-initialized additive pointer deltas on top for `buildTower`,
`upgradeTarget`, `sellTarget`, `manageTarget` and `buildZone` from state-v6
tokens. Converted policies reproduce the flat baseline exactly on 11/11
factions (880/880 deterministic endless episodes exact); Python/TS parity is
pinned by `entity-pointer-residual-parity.json`. New flags:
`convert_to_entity_pointer.py --residual`, `train_ppo.py --entity-pointer
--residual-base [--freeze-base]`. Flat state v6 widening/validation is also
supported for zero-initialized input-column widening.

All-faction endless evaluation (80 deterministic games/faction, same 10-iter
endless PPO recipe as flat controls; data in
`ml/desktop/rl/experiments/generalization/`):
- Residual frozen-base never regressed on endless; significant gains on
  Celestial (+0.23 waves, 95% CI ±0.13) and Psionic (+1.15 ±0.54), mean
  +0.19 across 11 factions. Residual full-unfreeze was worse.
- Fallback zero-initialized flat state widening to v6 was stronger: mean
  +0.69 waves over 11 factions, significant gains on Mechanical (+2.21),
  Military (+3.20), Psionic (+1.07), Harmonic (+1.12), no endless regressions.
  Standard-30 guardrail: Harmonic improved (43→49 wins); Mechanical (20→10)
  and Psionic (6→0) regressed, so per-faction guardrail/dual-objective
  selection is required before shipping.
- Follow-up: added endless-mode standard-30 guardrail selection to
  `train_ppo.py` (`--eval-guard-avg-frac`, `--eval-guard-waves`, plus
  `--eval-guard-frac` support). Fresh held-out seeds (50007+) replicated
  widen6 gains: Mechanical +1.77±0.97, Military +2.26±1.45, Psionic +1.14±0.51,
  Harmonic +1.30±0.47. Guardrail-aware retraining selected baseline for
  Mechanical/Psionic (guard rejected their standard-win collapses), a
  guard-compliant Military checkpoint (16.60 endless; fresh 16.94 vs 15.15;
  standard wins 20→20 but avg wave −0.50), while Harmonic passed both
  guardrail and held-out validation and is the only clean adoption.


## 2026-12-17

### Entity-Pointer Top-K Cell Placement Head

The entity/pointer architecture can now choose among a ranked shortlist
of exact placement cells for build actions. With `placement: "topk4"` on
an `entity_pointer` policy, the 4-wide `branch` head is reused as the
cell-choice head after `buildTower` + `buildZone`; the branch mask
segment records which shortlist slots exist. `pickCellInZone` (and the
Firewall picker) now retain the top four cells by the existing hand
scorer, and `pickCellCandidatesInZone` exposes them; slot 0 is the old
best cell, so setting the branch bias to favour slot 0 preserves the old
placement until RL learns deviations. The action contract, action_dim
and trajectory format stay compatible; Python/TS parity is pinned by a
new `entity-pointer-topk-parity.json` fixture.

Training support: `convert_to_entity_pointer.py --placement topk4`,
`train_ppo.py --placement topk4` for fresh policies, and a shortlist
cache in `RLBrain` so sampling and execution use the same cells.
Cypherpunk endless pilot: converted policy started at 7.05 avg waves
(80-game eval), improved to 15.2 at iter 5 and 21.7 at iter 10; this is
still below the candidate-zone model (22.1) and old flat-MLP (~25), and
no policy is shipped. The shortlist is still hand-ranked without
candidate-cell features; the next step is a board/grid encoder feeding
the candidate scorer.

### Entity-Pointer Grid4 Cell-Feature Placement Head

Added `placement: "grid4"` to the entity/pointer policy: the build
branch head now scores the same four hand-shortlisted cells from
`pickCellInZone` / the Firewall picker using the candidate's geometry
features, conditioned on the chosen tower and zone. `PlacementFeatures.ts`
builds a fixed 4 x 9 bank (presence, col, row, path proximity, path cells
in range 3 and 6, nearby towers, Firewall beam coverage with an unpaired
Firewall, on-path flag) for the shortlisted cells; the bank travels with
each build trajectory step (`cellFeatures`) so Python PPO can recompute the
exact conditional cell log-prob. The policy gains `cell_token` (9 -> H),
`cell_head` (3H -> H query over global + tower token + zone token) and a
learned 4-slot `cell_bias` (initialised toward the hand scorer's top cell).
`convert_to_entity_pointer.py --placement grid4` and
`train_ppo.py --placement grid4` enable it; Python/TS parity is pinned by
`entity-pointer-grid4-parity.json`.

An earlier variant that used a tower-independent geometric top-4 shortlist
in state v7 started at 5.51 and only reached 11.2 avg waves; it was
replaced by the per-action shortlist feature bank above. With the feature
bank, the Cypherpunk endless pilot started at 9.25 avg waves (80-game
eval) and reached **21.7 avg waves at iter 5** (median 25.5), then 20.6
at iter 10 (best iter5 restored). It learns cell deviations more often
than `topk4` (~5% vs ~1% of build steps) and reaches the topk4-level
score faster, but is still below the candidate-zone model (22.1) and old
flat-MLP (~25); no policy is shipped. A lower-LR continuation from the
iter5 checkpoint scored 20.4 at iter5 and was stopped.

## 2026-12-16

### Entity/Pointer Schema-2 Policy Architecture (Stage 1)

Added a second schema-2 architecture, `entity_pointer`, while keeping the
existing factorized contract, masks and trajectory format unchanged.
Structured state v6 (787 dims) appends each roster tower's definition
vector to the build slots (cost, damage, range, fire rate, DPS, ultimate,
role one-hot, firewall/mobile/slow/aura flags) and exact positions for the
32 placed-tower slots. The new policy parses state into build, tower and
frontier and zone tokens: `buildTower`, `upgradeTarget`, `sellTarget` and
`manageTarget` are pointer queries over token encodings instead of fixed
linear heads. `buildZone` is a candidate pointer over 12 zone tokens
(per-zone tower density, coverage, maze, exposure, topology and synergy
features) conditioned on the chosen tower token; `kind`, `branch`,
send/frontier and `manage_action` stay linear parent-conditioned heads.
Tower definitions
and token encoders are shared foundations for later cross-faction
training.

Added `--entity-pointer` to `train_ppo.py`, a state-v6/v6-policy parity
fixture (`entity-pointer-parity.json`), a Python/TS parity test, and
`convert_to_entity_pointer.py` to warm-start the new architecture from an
existing schema-2 policy (actor/critic/value and non-pointer heads copied;
tokens and pointer heads fresh). A Cypherpunk endless pilot from a
converted old policy improved 18.55 -> 22.5 avg waves by iteration 5;
continuing it to iteration 20 on 80-game evals gave 22.01 start ->
21.1 / 21.0 / 20.6, so the pointer architecture had not yet caught the
old flat-MLP policy (~25) and no policy is shipped. The follow-up added
the conditional `buildZone` candidate pointer above.

## 2026-12-15

### RL Harness Gets Endless Mode, Map/Horizon State, and Firewall Awareness

The RL pipeline now trains and evaluates on the game's Endless mode
alongside standard fixed-wave matches. The runner and evaluator take
`--match-mode standard|endless` and a wave cap; hitting the cap is a
truncation/success rather than a loss. Endless metrics are average,
median, and max waves reached plus per-map averages (replacing wins as
the selection metric in endless runs). Live endless baseline (8 games
per faction, one per map, hard, temperature 1, cap 60): Void 43.9 avg
waves (4/8 cap), Harmonic 25.8, Cypherpunk 23.9, Infernal 22.9,
Arcane 22.0, Psionic 21.6, Celestial 21.6, Mechanical 17.0, Nature
15.6, Aliens 15.5, Military 11.6.

Structured state v4 adds unclamped wave, endless/cap/mode flags and a
9-dim map one-hot; v5 adds Firewall beam state (linked pairs, unpaired
Firewalls, beam path coverage and implied DPS). The live CPU driver
also passes map/mode/cap context to brains. v1-v3 policies remain
unchanged.

**Firewall (Cypherpunk).** A Firewall has zero base damage and only
does anything when linked to another Firewall within 8 tiles, so the
old state/potential (which valued each tower by its own DPS) treated it
as a zero and the exact-cell picker never tried to pair firewalls
across the lane. Added `FirewallPlanning`: pair detection matching the
game's one-partner rule, beam path coverage (sampled within the 0.6
tile beam radius), marginal coverage for a new Firewall, and board
features. `pickFirewallCellInZone` now links to an unpaired Firewall
and maximises beam coverage over the active path, including placements
on the path (it simulates the reroute and rejects exit-sealing cells);
the first Firewall is placed nearest the lane. The heuristic board
potential gets credit for linked beam coverage on v5 states.

Early Cypherpunk endless results: resetting the collapsed `buildTower`
head plus v5 state and the Firewall-aware potential learned to build
Firewalls (deterministic sample: 36 Firewalls / 108 Pings vs 2/158 for
the live policy). Its iter-5 checkpoint beat the starting policy on 80
paired deterministic endless games, 25.02 vs 24.21 avg waves (+0.81,
32 better / 31 worse / 17 tied) and peaked at 19.75 path tiles of beam
coverage. Longer training regressed (24.0 at iter 10, 23.1 at iter 15);
the checkpoint is not shipped.

Also added `--potential-coef` / `--potential-model` (potential-based
board-strength shaping, including a learned remaining-waves MLP from
`train_potential.py`), build-tower entropy/top-share logging (`btop`,
`bent`), `analyze_structured_rollouts.py`, and
`reset_structured_head.py`.

## 2026-12-12

### Military VS CPU Bot Learns Random Maps

Military, the weakest faction, now wins Random maps: 0.5% -> 19.2%
(paired 76 games gained vs 1 lost on the same held-out games), with 20
waves (24.5%) and 30 waves (24.0% -> 24.8%) holding. Same recipe as
Harmonic and Void.

Infernal's retrain came out level with its live bot (87.0 / 46.8 / 67.0
vs 87.5 / 48.5 / 67.5, no real difference), so it keeps the current one.

### Harmonic VS CPU Bot: Better at 30 Waves

The recipe that fixed Void (retrain the first-round bot straight on
30-wave games) is now running across the other factions. Harmonic is the
first new ship: 30-wave wins 58.0% -> 61.3% (paired 16 games gained vs
3 lost on the same held-out games), with 20 waves (62.5%) and Random
maps (61.8% -> 61.3%, no real change) holding.

No change for Cypherpunk (gained at 20 waves, 86.1% -> 93.6%, but lost
Random maps 49.5% -> 28.0%), Psionic or Celestial (training never beat
its start). None of their bots wins 30-wave games, so there is nothing
for 30-wave training to select on; Aliens was skipped for the same
reason.

### Void VS CPU Bot Gets Its 30-Wave Strength Back

The Void bot shipped yesterday was much stronger on Random maps but had
lost ground in the default 30-wave match. The cause was its economy: it
had trained away Siphon, Void's gold tower. The old bot had about 77
Siphons by wave 20; the new one had about 8 and earned roughly a quarter
of the gold. The loss happened in the round of 25-wave games mixed with
Random maps.

The fix retrains from the earlier version that still had the Siphon
economy, going straight to 30-wave games (skipping the 25-wave round).
A guard that rejects checkpoints whose standard-map wins drop below 95%
of the start was on, but never had to act, so the gain comes from the
30-wave training itself. A second version that also discounted future
reward per wave instead of per decision went unstable at the setting
tried (0.97 per wave) and kept no Random-map gain, so it isn't used.

Held out (first set, then a fresh set of games):

| Void | 20 waves | 30 waves | Random maps |
|---|---|---|---|
| Old bot | 84.1% | 81.5% / 80.5% | 25.5% / 22.8% |
| Yesterday's bot | 87.2% | 66.0% / 64.2% | 64.8% / 63.7% |
| New bot (now live) | 84.5% | 80.2% / 79.0% | 64.8% / 59.8% |

So it's back level with the old bot at 30 waves (about 1 point below,
not significant on paired games), keeps most of the Random-map gain
(about 2 points below yesterday's bot, not significant), and is ~3
points below yesterday's bot at 20 waves, which is a real drop (paired
z -4.3). It ties rather than beats the bars set for it; it went live
because it fixes the default 30-wave match. It
still builds fewer Siphons than the old bot (about 40 by wave 29 vs
86), but enough to keep up late.

## 2026-12-11

### Harmonic, Infernal, Aliens, Military, Cypherpunk and Void VS CPU Bots Upgraded

Every remaining faction is going through the newer RL bot pipeline (copy
the old bot, a training round on standard maps, then a round of 25-wave
games mixed with Random maps and the maps it loses), tested on held-out
games against its old bot. A faction only goes live if it's better.

Harmonic is the first to clear the bar, and by a lot:

| Harmonic | 20 waves | 30 waves | Random maps |
|---|---|---|---|
| Old bot | 61.8% | 0% | 15.8% |
| New bot (now live) | 62.5% | 58.0% | 61.8% |

Infernal is the second:

| Infernal | 20 waves | 30 waves | Random maps |
|---|---|---|---|
| Old bot | 60.4% | 23.5% | 27.0% |
| New bot (now live) | 87.5% | 48.5% | 67.5% |

It now wins Crossroads and Fortress every time at 20 waves (the old bot
won 5% and 1%).

Aliens is the third, a smaller step: 20-wave wins 40.5% -> 47.8% and
Random maps 3.5% -> 6.2% (neither bot wins 30-wave games). Its second
round added nothing, so the first-round version ships.

Military is the fourth: 20-wave wins 16.4% -> 24.6% and 30-wave wins
2.0% -> 24.0%. It still can't win Random maps (0% -> 0.5%) and is the
weakest faction overall.

Results so far for the others:
- **Cypherpunk** (now live, after an extra 30-wave round): 20-wave
  wins 80.9% -> 86.1%, Random maps 36.8% -> 49.5% (30-wave wins ~1% for
  both). The 25-wave version had reached 95% at 20 waves and won Gauntlet
  79% of the time, but lost ground on Random maps; the 30-wave round
  traded some of that back for Random-map strength.
- **Void** (now live, after an extra 30-wave round, by your call): 20
  waves 84.1% -> 87.2% and Random maps 25.5% -> 64.8%, but 30-wave wins
  on the standard maps drop 81.5% -> 66.0% (Fortress and Spiral fall
  most). Fixing that 30-wave drop is the next piece of work.
- **Psionic:** a small edge (20 waves 74.1% -> 76.8%, Random 10.8% ->
  13.8%), within noise. Not shipped.
- **Celestial:** no better at 20 waves and worse on Random maps. Not shipped.
- **Nature** (tried earlier) tied its old bot. Not shipped.

## 2026-12-10

### Live RL Bots No Longer Read Random Noise About Their Opponent

In a VS CPU match the RL bot is told a few public facts about the human
(lives, wave, send income, incoming sends). Training games never have an
opponent, so those six inputs were always zero there and their weights
never moved from random. Live, they were non-zero and fed that random
projection into every decision the Arcane and Mechanical bots made.
The live policy files now zero those weights, so the bots in the game
play exactly what was trained and tested. A unit test pins it.

### Why Arcane Dies at Wave 29

In 72 sampled 30-wave games, 60 of the 68 losses came at exactly wave 29,
the first "everything at once" wave (38 creeps against 19 in waves 27-28,
four of them flying). The bot does stop spending from about wave 26 and
dies holding ~130 gold, but forcing it to spend that gold on its best
upgrades changed nothing (3 wins vs 4): it's only about 3 upgrades. The
games that survive wave 29 don't have a visibly bigger board either. The
wall is set by what it builds in waves 20-28, not a last-minute mistake.
One thing the bot can't see: its wave input stops at 20, so waves 21-29
all look the same to it.

### Nature Tried on the Newer RL Bot Pipeline: No Gain, Not Shipped

The new Nature bot learned to copy the old one, but three rounds of
training (300 rounds of games) didn't make it any better. On held-out
games the best version wins 49.9% on standard maps and 8.8% on Random
maps; the old bot wins 48.2% and 8.0%. It wins Islands, Plains,
Serpentine and Siege nearly every time and never wins the other four,
and on Random maps it usually dies by wave 8. Mechanical, which started
in a similar place, went from 6% to 38% on Random maps over the same
recipe; Nature didn't move. The live Nature bot stays as it was.

### Late-Game Arcane Run: No Gain, Not Shipped

Giving Arcane the real wave number past 20 and a look at the next two
waves (total health, flyers, boss) and training 100 more 30-wave rounds
left it where it was: 2-4% 30-wave wins throughout, against 3.7% at the
start. Seeing wave 29 coming isn't enough to beat it.

### Live RL Bots Updated: Better on Random Maps

The Arcane and Mechanical VS CPU bots now run a policy that also sees
each tower's place in the maze (path tiles in range, damage per creep,
and what its best upgrade would add per gold), and was trained with
waves past 20 paid three times as much. On 1,600 fresh Random-map games
each, Arcane went from 57.7% to 63.2% wins and Mechanical from 41.5% to
44.8%. 20-wave scores held (87% / 62%), and 30-wave wins ticked up
(Arcane 2.8% → 3.8%, Mechanical 24.5% → 26.5%, within noise).

Honest split: most of the gain came from the late-wave reward and the
extra training. Switching the per-tower inputs off costs only 1–1.5
points, and the bots don't upgrade more yet. The per-tower information
is in place and slightly used; it's not the breakthrough on its own.

### A Second 30-Wave Round Did Not Help (Not Shipped)

100 more 30-wave iterations left Arcane where it was (2.8% at 30 waves,
87% at 20, 62% on Random maps) and quietly broke Mechanical: its 30-wave
score held at 24%, but it gave up on Islands, Plains and Siege, where it
can't win 30-wave games anyway, and its 20-wave win rate fell from 62% to
31%. Checkpoints were picked on 30-wave wins only, which can't see that.
The live bots keep the first-round 30-wave policies. Future long-match
runs need the 20-wave score or waves survived in the selection score.

### 30-Wave Training; Live Bots Updated Again

The game's standard match is 30 waves by default, so the RL bots took
the next step up: 100 iterations on 30-wave matches. The new policies are
as good or better everywhere (seeds no run trained or was picked on):

| | 20 waves | 30 waves | Random maps |
|---|---|---|---|
| Mechanical | 61% to 62% | 20.5% to 24.5% | 31% to 43.5% |
| Arcane | 87% to 87% | 0.2% to 2.8% | 51.5% to 61% |

Arcane hits a wall around waves 25-29, where every creep type arrives at
ever-higher HP; it has started upgrading twice as often (26 upgrades a game,
up from 14), and a second 100-iteration 30-wave run is under way. VS CPU's
RL Arcane and RL Mechanical now play these policies.

### The Best RL Bots Are Now in the Game

VS CPU's **RL Arcane** and **RL Mechanical** opponents now play the new
policies trained on 25-wave matches and Random maps (Arcane 87% / Mechanical
61% on hard, up from the older bots' 83% / 35% sampled). The files ship as
`public/rl-policies/policy-<faction>-s2.json` beside the old ones; the lobby
prefers them and falls back to the old file for every other faction. Each
file carries its own play settings (Arcane samples at temperature 0.7,
neither bot sells), and a new browser test plays a real VS CPU match against
each one. The Placement Advisor still uses the older policies.

### RL Bots Learn Random Maps and Longer Matches

Training never actually played the game's Random map: the headless
simulator loaded an empty placeholder instead of generating a layout.
It now builds the map from the seed exactly like the game does, and RL
training can mix maps with weights and play longer matches.

Continuing from the best policies, with the maps each faction loses
weighted 2x and about a quarter of games on fresh Random maps, gave
gains everywhere, measured on seeds no run trained or was picked on:

| | 20 waves | 25 waves | Random maps |
|---|---|---|---|
| Mechanical | 50% to 61% | 10% to 60% | 6% to 31% |
| Arcane | 86.5% to 87% | 67.5% to 85% | 33% to 51.5% |

Those are the 25-wave runs, the best overall; the 20-wave runs did a
bit better on Random maps for Mechanical (38.5%) but much worse at 25
waves. Arcane now wins nearly every game on every map except Gauntlet.
Mechanical still can't win Crossroads, Fortress or Gauntlet.

For scale, on hard Random maps the older RL bots win 13.5% (Arcane) and
0.5% (Mechanical), and the scripted bots almost never win.

## 2026-12-09

### RL Training Finally Improves the Model

Running RL from the sampling version of the schema-2 policy, instead of
the near-deterministic copy, gives real gains, confirmed on fresh seeds
over 800 games each:

- **Mechanical: 32% to 50%.** It now wins about 90-95% on Islands,
  Plains, Serpentine and Siege, and has started winning Spiral (0% to
  24%). It was still improving when the 100-iteration run ended.
- **Arcane: 83% to 86.5%.** Gauntlet is still lost every time.

The changes that made it work: the anchor to the old policy now uses
its full move probabilities and fades to zero, the placement and maze
bonuses were cut to a tenth or removed so winning dominates the reward,
and every checkpoint is scored on 800 sampled games. `train_ppo.py`
also gained `--total-iters` for exact resumes. Capping torch threads
made training about 20x faster when several runs share the machine.

## 2026-12-08

### RL Bots Sample Their Moves; Maze Atlas and Survival Runs

- **Live RL bots now sample.** `BotAI` builds its RL brains with
  sampled play instead of always taking the top move, after sampling
  won clearly more on the 800-game test (Arcane 75% to 83%, Mechanical
  21% to 35%). Each bot draws from its own random stream, so the game's
  shared seed, which Versus uses to mirror waves, is not touched.
- **Maze capture.** `capture_mazes.mts` records the towers and creep
  paths at every wave, and `maze-viewer/` replays them wave by wave for
  all eight maps.
- **How far the AI gets.** A new survival mode continues the standard
  waves past 20. The Arcane AI averages wave 23 (best 29) and Mechanical
  wave 16 (best 25). In the game's Endless mode it is wave 20 and 14,
  often dying at the wave-10 and wave-20 bosses. The policies were
  trained on 20-wave matches and almost never upgrade towers (9 of
  9,297), which is where they fall off. They build long mazes on most
  maps but barely any on Gauntlet, the map they always lose.

## 2026-12-06

### RL v2: Sampled Play Beats the Baselines

The legacy RL policies were always scored by their top move. Letting
them sample their moves instead wins clearly more games on the same
80-game hard protocol, measured over 800 games each:

- **Arcane: 75% to 83%.** Fortress goes from lost every time to won about
  95% of the time. Gauntlet is still 0.
- **Mechanical: 21% to 32-35%.**

A live game can use this as is: the bot just samples each move, with no
replays or hindsight. The first schema-2 copy could not, because training
on the teacher's single best move made it 99.99% certain of every move,
so sampling it changed nothing. The schema-2 policies are now distilled
on the teacher's full move probabilities (`distill_structured.py --soft`)
and keep the gain: Arcane 83.0% and Mechanical 31.5%, confirmed on fresh
seeds at 83.3% and 31.9%.

`RLBrain` gained `temperature` and `policySeed` options
(`RL_TEMPERATURE` / `RL_POLICY_SEED` in the runner). The policy seed
gives sampling its own RNG, so it no longer consumes the match's seeded
randomness. `eval_protocol.py` gained `--stochastic`, `--temperature`
and `--repeats`. In-game bots still play the top move; switching them
to sampling is a one-line change in `BotAI`.

## 2026-12-05

### RL v2: Distilled Warm Start Reaches Parity

The first schema-2 run was not a fair test. It trained from random
weights, refused the warm starts every strong legacy policy was built on,
and offered a sell action with no reward cost, which the policy farmed
by selling and rebuilding. This redo starts schema-2 the way the legacy
policies started:

- **Distillation.** `generate_structured_bc.mts` records a legacy policy's
  argmax decisions in the schema-2 action format, and
  `distill_structured.py` trains a schema-2 policy on them (actor
  log-likelihood plus critic on the teacher's returns). Held-out
  agreement with the teacher is 96.5% for Arcane and 97.9% for
  Mechanical.
- **Parity, on the same games as the baseline.** `eval_protocol.py`
  reproduces the baseline protocol exactly; re-running the legacy
  policies with it gives the same 60/80 and 8/40. The distilled
  policies score Arcane 60/80 (wave 18.40, the same result on every map)
  and Mechanical 8/40 (wave 15.05). On a fresh 80-game seed set, legacy
  and distilled Mechanical both score 15/80.
- **Fine-tuning.** Plain PPO from the distilled policy degraded it
  (Arcane 60/80 to 40/80, Mechanical 8/40 to 5/40, both by iteration 20).
  PPO with a teacher anchor (`--anchor-data`), a critic warmup and the
  starting policy as the bar held parity for 80 iterations: Arcane
  60/80 and Mechanical 8/40 at every eval, and 15/80 on fresh seeds. It
  made no gains, with or without the placement shaping rewards.
- **Sell fixes.** Selling now claws back the shaping reward the tower
  earned, and `RL_DISABLED_KINDS` / `disabledKinds` can mask a kind off.
- **Findings.** Arcane results depend on the map, not the seed: 6 maps
  are won 10/10 and Fortress and Gauntlet are lost 10/10. Neither teacher
  ever chooses its upgrade action. Both teachers win more when they
  sample than when they take their top move: Arcane about 83% vs 75%,
  Mechanical about 37% vs 22%.

## 2026-12-04

### RL v2: Schema-2 Structured Policy Executor and Trainer

Schema-2 policies can now be trained and played end to end. The CPU
picks an action kind (build, upgrade, sell, send, frontier buy/manage,
wait) and then its arguments, instead of one flat "tower x zone / save /
upgrade" id. Legacy schema-1 policies are untouched.

- **The state is a superset of v8.** 441 dims: the full v8 state plus
  per-build-slot, per-tower, per-frontier-building and Versus blocks. A
  schema-2 policy never sees less than the policies it has to beat.
- **Autoregressive heads.** The zone head sees the chosen tower; the
  branch and manage-action heads see the chosen target, with masks
  computed for that target. The recorded log-prob is exactly the
  probability of the executed action, which keeps PPO honest.
- **Python trainer.** `StructuredActorCritic` in `policy.py`,
  `train_ppo.py --structured`, and the runner now writes per-head action
  indices plus per-head masks and reports `downgradedActions`.
- **TS/Python parity test.** A fixture generated by
  `make_structured_fixture.py` pins joint log-prob and value across all
  seven kinds.
- **Two fixes found by the smoke run.** A uniform kind head waited
  (which starts the next wave) so often that every game ended by wave 3,
  so the kind head now starts biased toward building. The structured
  resolver also rejected the placement picker's seam-strip cells, which
  turned roughly 1 in 10 builds into a skip. It now accepts any
  candidate in the zone's column sector, like the legacy path.

Baselines to beat, captured before this change (schema-1, hard, all 8
maps, deterministic): Arcane 75% (60/80), avg wave 18.4; Mechanical 20%
(8/40), avg wave 15.1.

## 2026-11-29

### RL v2 Foundation: Schema Negotiation, Context Parity and Structured Actions

Started the RL v2 work without changing any existing policy's behavior:

- **Explicit policy schemas.** Policy JSON can now declare
  `policySchema` + `actionContract`. Missing metadata remains legacy
  schema 1; schema 2 is recognised and fails fast until its factorized
  executor lands instead of silently running as a flat legacy policy.
- **Structured action contract.** New pure
  `RLActionContract.ts` defines factorized build / targeted upgrade /
  branch / sell / send / frontier purchase / frontier manage / wait
  actions, stable target ordering, phase-aware masks and resolution into
  the existing `BotDecision` union. Python mirrors the constants in
  `env.py`; 12 contract tests cover masks, branches, frontier state,
  stale actions and zone validation.
- **Train/live context parity.** `BotAI` now passes upcoming waves,
  owned frontier state and public Versus state. Legacy state extractors
  ignore the new optional fields, pinned by golden tests.
- **Real CPU frontier.** Versus CPU purchases and
  overcharge/dig/harvest actions now use `FrontierManager` instead of a
  flat income approximation, with wave-end income routed into the bot's
  private economy.
- **Authoritative branch costs.** `HeadlessMatch` now uses
  `Tower.getUpgradeOptions()` for upgrade fees, matching the live game
  and `BotAI` instead of a brittle first-upgrade lookup.
- **Send income tracking.** `BotAI` tracks send-only income separately
  so structured Versus policies can learn send ROI without conflating
  frontier income.
- **CPU sends are no longer discarded.** `OpponentSimulation` now keeps
  between-wave sends in a pending queue and merges them into the next
  wave; `startWave()` used to clear the spawn queue and silently drop
  every human send.

Validation: `tsc --noEmit`, full vitest suite, Python `test_rl.py`, and
headless integration tests for frontier context + branch-cost parity.

## 2026-11-22

### Phone: Waves / Economy Panels No Longer Cover the Versus Minimap

On phone the whole canvas is the viewport, so the full-width WAVES and
ECONOMY panels drew straight over the opponent minimap in the top-right
corner (desktop is unaffected — the panels are 340px in an inline
sidebar there).

- `OpponentMinimap` now exports its footprint
  (`OPPONENT_MINIMAP_WIDTH` / `HEIGHT` / `MARGIN`) so DOM overlays can
  reserve the same space instead of guessing at magic numbers.
- `GameUIStore.opponentMinimapVisible` is set by GameScene when the
  minimap is created and cleared on teardown; `GameSidebar` reads it and,
  on phone only, narrows its panels to clear the minimap.
- `CollapsiblePanel` headers now wrap instead of clipping, so a long
  badge (`100g | +10/w`) stays readable in the narrower panel.

Verified at the Pixel 7 viewport (`e2e/_versus_phone.spec.ts`).

### Versus: Swapping to the Opponent's Board Is Now a Full Swap

Clicking the opponent minimap used to leave your towers "slightly grayed
out" underneath their layout. The board swap only hid each tower's
procedural Graphics body, but most factions draw towers as a separate
sprite, so your towers stayed on screen under a 30% black dim pass.

- **Towers hide completely**: new `Tower.setVisible()` covers the Graphics
  body, the sprite, and any in-flight projectiles. Projectiles fired while
  the board is swapped away also stay invisible instead of drawing over
  theirs.
- **No more dim veil**: the opponent overlay no longer darkens the board;
  with your board actually hidden, theirs reads at full brightness.
- **Rest of your board follows**: the creep overlay (HP bars, shadows,
  status rings) is hidden via `CreepManager.setOverlayVisible()`, along
  with selection chrome, the placement ghost, hover highlight and the
  selected tower's range circle. The Placement Advisor's heatmap is
  suppressed too (`PlacementAdvisor.setSuppressed`), since it scores
  *your* board.
- **The path line follows the viewed board**: `drawPath()` now draws the
  opponent's maze path (from their shadow grid) instead of always drawing
  yours, so their routing reads correctly instead of a stale one.
- **Clicks don't leak through**: building, selling, inspecting and hover
  are ignored while watching the opponent, so a click on their map can't
  change yours.
- **ESC swaps back**, and picking a tower from the dock snaps back to
  your board first (that view fades the minimap, which is otherwise the
  only way back).

### Versus: Board Swap Shows a Real Opponent Board

Viewing the opponent's board now swaps the whole presentation instead of
overlaying theirs on top of yours:

- **Your board is hidden completely** while you view theirs (towers,
  creeps, path flow) and restored when you swap back.
- **The opponent's board is a full simulation view**: their towers, the
  shadow sim's creeps fighting them, spawn/exit markers, and a maze path
  drawn from *their* grid (their towers re-route it) with flow indicators.
- Creeps already walking are re-pointed at the nearest new route when the
  opponent's towers change, so a creep never walks across a tower cell.
- **Minimap previews the board you are NOT viewing** (it is the swap
  target) instead of mirroring the one on screen.
- **Minimap lives/wave now update**: the wave read `opponentWave`, which
  only changed on the per-wave handshake message and reset each wave.
  `VersusManager.opponentWavesCleared` keeps the highest cleared wave for
  the whole match, and the banner/minimap read that.

### `?unlock=true` Unlocks the Versus and Circle Lobbies Too

The debug flag reached every mode tile except the two lobbies. Their
tiles in `MenuScreen` compared `playerLevel` against `LOBBY_UNLOCK_LEVEL`
directly instead of going through a gate helper, so `?unlock=true` (which
only short-circuits inside `UnlockGates`) never applied to them.

- New `isLobbyUnlocked(lobbyId, level)` in `UnlockGates.ts` honours
  `UNLOCK_ALL_FACTIONS` like `isModeUnlocked` / `isMapUnlocked`.
- The Faction Tree tile had the same inline `playerLevel >= 3` check;
  it now goes through `isFactionTreeUnlocked(level)`.
- `MenuScreen` uses both helpers, so all seven mode tiles and the
  Faction Tree card render at Level 1 with the flag on.
- `UnlockGates.test.ts` pins the lobby + faction-tree behaviour both with
  and without the flag.

The Playwright e2e job also stopped installing browsers in CI:
`ubuntu-latest` now resolves to 26.04, which Playwright 1.59 has no
chromium build for. The e2e job is pinned to `ubuntu-24.04`.

### `?unlock=true` Unlocks Modes and Maps Too

The playtesting URL flag previously only bypassed faction unlocks. It
now also bypasses the Player Level gates:

- `isModeUnlocked` / `isMapUnlocked` (`UnlockGates.ts`) return true for
  every mode and map when `?unlock=true` is set, so the menu shows all
  mode tiles (Endless, Battle, Hero Defense, Gauntlet, Circle Co-op,
  Versus lobby, …) and all maps.
- Runtime only, same as before: nothing is written to the player's
  stored unlock progress.
- Tests: `UnlockGates.test.ts` pins both the flag-on and flag-off
  behaviour.

### Versus Opponent Page + RL-Driven Placement Advisor

Polished the "view the opponent's board" page in Versus and made the
Placement Advisor use the trained RL policy for the player's faction:

- **Opponent board view (`GameScene.drawOpponentView`)**: opponent creeps
  from the shadow simulation now render with their real creep sprites
  (walk animation, facing, status tints for root / slow / poison) instead
  of plain dots, with HP bars. Tower sprites are rebuilt only when the
  opponent's board actually changes (they used to be destroyed and
  recreated every frame), and upgraded towers show level pips. The banner
  names the opponent faction and shows their lives + wave.
- **Your own board hides while viewing theirs**: towers *and* creep
  sprites are hidden on toggle (new `CreepManager.setSpritesVisible`,
  which also keeps creeps spawned mid-view hidden and skips their HP-bar
  overlay), so the two boards no longer overlap.
- **Minimap labels match the grid** (`OpponentMinimap`): the map caption
  is synced with the board actually being shown every frame, and the
  "your board" caption no longer claims you're viewing the opponent.
- **Opponent view cleanup**: tower sprites, creep sprites, overlay and
  banner are torn down when leaving the view and on scene shutdown.
- **Advisor loads the faction's RL policy** (`PlacementAdvisor.loadRlPolicy`):
  toggling the advisor (G) now also fetches
  `/rl-policies/policy-<faction>-multimap.json` for your faction. The
  policy's masked action probabilities decide which tower + zone to buy
  (and whether saving or upgrading beats both), while the imitation
  model still picks the exact cell inside that zone. Without a policy (or
  for chaos/random) the advisor behaves exactly as before.
- **RL ranking refactor (`RLBrain`)**: `derivePolicyShape`,
  `computePolicyMask`, `rankPolicyActions` and `RLBrain.rankActions` are
  exported so the advisor masks and ranks identically to the bot.
- **CPU scorer preload**: in a Versus CPU match the RL opponent's
  imitation scorer model is preloaded when the match starts, so the CPU
  places cells with the learned prior even when the lobby's brain picker
  never ran (its first decision is ~4s in).
- **Tests**: new cases for the policy-driven heatmap helpers
  (`zoneWeight`, `scoreCellWithPolicy`) and for `rankPolicyActions`
  (masking, equal-probability ranking on the real 86-action shape).

## 2026-11-21

### RL v8 — Aura-Synergy State Features, Damage-Weighted Coverage Reward, Expert Behavior Cloning

Added the v8 feature set and expert warm start that teach the RL brain
the two play styles behind Harmonic (aura stacking) and Mechanical
(flamethrower corners), then kicked off a fresh Harmonic training run on
top of it:

- **v8 state (122-dim / 123-dim for 8-slot factions)**: Appended 4 global
  aura-network features (`aura_pairs_norm`, `buffed_dps_frac`,
  `aura_towers_norm`, `damage_towers_norm`) plus 12 per-zone aura-cover and
  12 per-zone short-range coverage features to the v7 vector.
- **Aura synergy placement scoring**: Auras now count damage towers within
  range (weight 0.22 each, cap 1.2) instead of raw neighbours, and damage
  towers count every covering aura (cap 1.1) — tighter buff-field clustering.
- **New reward terms** (`RL_REWARD_AURA_COEF` default 0, `RL_REWARD_COVERAGE_COEF`
  default 0): aura-pair credit on placement; DPS × covered-path-cells credit so
  corner flamethrowers outscore wall spam.
- **Expert behavior cloning**: New `ml/desktop/rl/generate_bc_data.mts`
  records (state, action) pairs from any strategist brain across maps /
  difficulties; `train_ppo.py::load_bc_data` accepts both the new format and
  the legacy board-reconstruction format. Generated 1556 Harmonic expert
  records (`bc-harmonic.jsonl`, strategist hard + evolved aura knobs:
  5 resonators, 6 auras, panicLives 13).
- **Training**: `train-factions.sh` now runs the v8 recipe (`--state-version
  8`, reward coefs 0.03 / 0.05).

- **First v8 run**: Harmonic v8 (aura-aware state + expert BC + reward
  shaping) reached **25/40 (62.5%)** deterministic wins on Hard — up from
  0/40 at v7 — avg wave 15.2, with 5/5 on Plains, Crossroads, Islands,
  Serpentine and Siege.
- **Mechanical v8**: v8 state + DPS-weighted coverage reward lifted
  Mechanical from 0/40 (wave 13.8 at v7) to 9/40 (22.5%), avg wave
  15.2 — with 4/5 on Serpentine and 3/5 on Islands.


### RL PvP — Play Against the Trained Models

Wired the trained policies into the in-game **VS CPU** 1v1 mode so a
human can play against them (see `docs/rl-pvp-plan.md`):

- `RLBrain` accepts an in-memory `policyJSON` (browser path) plus
  `useLearnedScorer: false` with a new `PlacementScorer`/`NullScorer`,
  so the Node-only `LearnedScorer` is never built in the game bundle.
  Policy version/slots/state-dim are derived from the weights
  (`validatePolicyWeights` refactor).
- `BotAI.addBot` builds an RL brain for `rl-<faction>` ids
  (deterministic argmax, no trajectory recording).
- `VersusManager` carries `cpuPolicy`; `GameScene` passes it through.
- Versus setup gains a **CPU opponent brain** picker (Balanced /
  faction specialists / RL models); picking an RL model fetches
  `/rl-policies/policy-<faction>-multimap.json` and locks the CPU
  faction to the policy's roster.
- `public/rl-policies/` ships all 11 fixed-roster policies.
- Fixed the policy URL to resolve against Vite `BASE_URL`
  (`/tower_defence/` in dev) — a hard-coded `/rl-policies` 404'd and
  left the CPU on its random faction while the button looked selected.
- The CPU now uses the imitation `LearnedScorer` placement prior:
  `scorerModelLoader.ts` dynamic-imports the faction's scorer JSON
  (already code-split for `PlacementAdvisor`) and `LearnedScorer`
  accepts in-memory models, so the policy plays with the same cell
  prior it trained with. Falls back to the heuristic scorer when no
  model is available, and never constructs the fs-backed class in
  the browser.
- Smoke-tested headless: `policyJSON` + `useLearnedScorer:false`
  (Harmonic, Hard, Plains) wins wave 20 with 61 towers.

### RL Faction Generalization — All 11 Fixed-Roster Factions (8-Slot Action Space, Mobile-Unit Awareness)

Extended the v7 multi-map RL brain and training pipeline from Arcane/Psionic to every fixed-roster faction, with per-faction action/state dimensions and non-blocking mobile-unit handling:

- **Full faction rosters (`src/systems/bots/brains/RLBrain.ts`, `ml/desktop/rl/env.py`)**: Added build-action tower tables for mechanical, nature, void, military, aliens, cypherpunk, infernal, celestial, and harmonic (matching `src/data/Factions.ts`). `chaos`/`random` stay excluded because they have no fixed roster.
- **Per-faction action/state contracts**: `build_slots(faction)` is 7 for ≤7-tower factions (86 actions / 17-dim base state, unchanged and backwards-compatible with every existing policy) and 8 for mechanical/nature/aliens (98 actions / 18-dim base state, 95 dims at v7). `action_dim`, `action_save`, `action_upgrade`, and `state_dim` helpers are shared by `train_ppo.py`, `eval_rl.py`, and `test_rl.py`; the TS brain derives slots from the loaded policy's `action_dim` so old 86-action policies still run.
- **Mobile-unit awareness (`RLBrain.ts`)**: Towers with the `mobile_unit` trait (e.g. Aliens swarmlings, Mechanical units) no longer simulate path blocking or earn mazing/scaffold/blob bonuses; they are scored purely on path coverage. Aura detection is generalized to per-faction aura tokens.
- **Pipeline plumbing (`run_episode.mts`, `train_ppo.py`, `env.py`)**: The runner now accepts any fixed-roster `--faction` (typed via `FactionId`), PPO uses the faction's action dimension in its masks/action histogram, and behavior-cloning state reconstruction pads v5–v7 features.
- **Multi-faction trainer (`ml/desktop/rl/train-factions.sh`)**: Added a reproducible runner for the v7 recipe (`ITERS`, `PARALLEL`, `EPISODES`, `WORKERS`, `DEVICE`, `EVAL`, `FORCE`, `--dry-run`) that trains all remaining factions with per-faction policies/checkpoints/logs and a deterministic all-map eval afterwards. Updated `ml/desktop/rl/README.md` for the per-faction action/state contracts.
- **Optional imitation baselines (`ml/desktop/rl/eval_rl.py`)**: Factions without a `BASELINES` entry now eval normally and report absolute win rate (`baseline`/`delta_vs_baseline` are `null`) instead of raising.
- **All-faction v7 benchmark (`ml/desktop/rl/train-factions.sh`, `policy-<faction>-multimap.json`, `eval-<faction>-multimap-det.json`)**: Trained every remaining fixed-roster faction for 200 PPO iters on all 8 standard maps, then ran 40 deterministic episodes per faction (5 per map). Results:

  | Faction | Wins | Win rate | Avg wave |
  | --- | --- | --- | --- |
  | Celestial | 30/40 | 75.0% | 18.1 |
  | Cypherpunk | 30/40 | 75.0% | 18.0 |
  | Infernal | 30/40 | 75.0% | 16.8 |
  | Void | 29/40 | 72.5% | 18.1 |
  | Nature | 20/40 | 50.0% | 13.2 |
  | Aliens | 11/40 | 27.5% | 13.6 |
  | Military | 9/40 | 22.5% | 11.5 |
  | Psionic | 8/40 | 20.0% | 16.9 |
  | Mechanical | 0/40 | 0.0% | 13.8 |
  | Harmonic | 0/40 | 0.0% | 9.5 |
  | *Arcane (reference)* | *60/80* | *75.0%* | *18.4* |

  The top four match Arcane's 75% ceiling on 6–7 of 8 maps; the weak factions all share 0/5 on **Gauntlet**, and Mechanical/Harmonic fail on every map. `eval-*-multimap-det.json` carries the per-map breakdown for each faction.
- **Zero-win factions diagnosed as balance, not pipeline**: Both remaining 0% factions beat their own heuristic baselines, so the RL loop is not the bottleneck:
  - **Harmonic** (0/40, wave 9.5) vs. the aura-stack specialist `HarmonicBrain` (0/40, wave 5.8). The RL policy builds almost only Resonators (1,137 of 1,345 builds) because Harmonic has one 20g/11.4-DPS damage tower and four zero-damage aura towers; aura stacks only pay off after a large Resonator cluster exists, and Crescendo (650g) is never affordable. On **normal** difficulty the same policy reaches **5/40 (12.5%), wave 12.2** (`eval-harmonic-multimap-normal-det.json`).
  - **Mechanical** (0/40, wave 13.8) vs. `BalancedBrain` (0/40, wave 8.6). The policy spams Walls (881) and Turrets (980) and never saves for Tesla/Mortar/Railgun/Titan, so it has no late-game scaling. On **normal** difficulty it reaches **8/40 (20.0%), wave 16.2** (`eval-mechanical-multimap-normal-det.json`).
  - Both policies still improve monotonically through iter 200 (Harmonic wave 3→9.5, Mechanical 9→14.1), so longer training may add a few wins, but closing the gap needs faction buffs or a faction-specific build prior rather than more PPO iterations alone.
- **Tests**: Added per-faction action/state contract tests in `RLBrain.test.ts` (8-tower vs. 7-tower slots) and `test_rl.py` (all 11 factions, all state versions). Full suites: **43/43 vitest** and **9/9 pytest** pass.

### RL v6 Promotion + v7 Multi-Map Generalization (94-dim Topology Features & Dynamic Serpentine Scaffolds)

Fixed the PPO best-checkpoint tie-breaker, promoted v6 iter 100 to `policy-v6-arcane.json` (with 50 embedded v6 replays in `replay-viewer.html`), and generalized the entire RL brain and pipeline from `plains`-only to all 8 standard maps:

- **Fixed `train_ppo.py` best-checkpoint tie-breaking**: Added `mean_reward` as the 3rd key in `(wins, round(avg_wave, 2), round(mean_reward, 3))` so 100%-win later iterations aren't discarded in favor of an earlier 100%-win checkpoint. Promoted `ckpt-v6-arcane/ppo-arcane-iter100.pt` → `ml/desktop/rl/policy-v6-arcane.json`: **50/50 (100.0%) deterministic wins** on Arcane/Hard (`eval-v6-arcane-det.json`, mean reward `13.43` vs `9.49` at iter 20, avg `14.3` lives remaining, `+33.1` avg path gain), plus 50 embedded v6 replays (`ml/desktop/replays/rl-v6-arcane/`) set as default in `ml/desktop/replay-viewer.html`.
- **Dynamic Geometry-Derived Serpentine Scaffolds (`src/systems/bots/brains/RLBrain.ts`)**: Replaced hardcoded `plains`-only `ZONE_SERPENTINE_SCAFFOLD` coordinates with `buildDynamicSerpentineScaffold(grid, paths)` computed lazily once per match from grid dimensions, entries/exits, obstacles, and local creep-path flow orientation (horizontal vs. vertical). Tightened `computeMask` to exact populated zones, restricted horizontal seam spanning in `pickCellInZone` to column sectors where a path actually hugs the seam, and added selective per-path A* re-pathing + per-zone sampling caps in `BoardEncoder.ts` for fast multi-entry / long-canyon evaluation.
- **v7 Per-Zone Map Topology Features (94-dim state, `BoardEncoder.ts`, `RLBrain.ts`, `ml/desktop/rl/env.py`)**: Appended 12 `zone_exit_prox_z0..11` (proximity to nearest exit) and 12 `zone_path_traffic_z0..11` (fraction of active creep paths traversing each zone) so a single policy can distinguish right-exit vs. center-exit maps and multi-lane convergence points.
- **Multi-Map RL Pipeline (`run_episode.mts`, `env.py`, `train_ppo.py`, `eval_rl.py`)**: Added `--map <id|comma,list|all>` across runner, worker sharding, mid-run eval, and per-map eval reporting.
- **v7 Multi-Map Benchmark (`ml/desktop/rl/policy-v7-arcane-multimap.json`, `ml/desktop/rl/eval-v7-arcane-multimap-det.json`)**: Trained 200 PPO iters across all 8 standard maps on Arcane/Hard → **60/80 (75.0%) deterministic wins, avg wave 18.4** (vs. 55.0% zero-shot from v6): **100% (10/10)** on **Plains, Siege, Islands, Serpentine, Crossroads, and Spiral**; **Fortress** at avg wave **19.2/20**; **Gauntlet** at avg wave **8.1/20**.
- **Tests**: Added dynamic-scaffold (all 8 maps) + v7 94-dim topology tests in `RLBrain.test.ts` (40/40 vitest pass) and `--map all` worker-sharding test in `ml/desktop/rl/test_rl.py` (8/8 pytest pass).

### RL v5 & v6 — Mazing Potential (58-dim), Total Army Exposure (70-dim) & Corridor Switchback Scoring

Extended the v4 decoupled ResNet PPO pipeline with explicit path-mazing and post-placement army-exposure features, corridor-aware cell scoring, and reward shaping:

- **v5 Per-Zone Mazing Potential (58-dim state, `src/systems/learning/BoardEncoder.ts`, `src/systems/bots/brains/RLBrain.ts`, `ml/desktop/rl/env.py`)**: Added `extractZoneMazeFeatures` (12 per-zone max path-length gain ΔL features) and `rewardMazeCoef` (`RL_REWARD_MAZE_COEF`, default `0.04`).
- **v5 Benchmark (`ml/desktop/rl/policy-v5-arcane.json`, `ml/desktop/rl/eval-v5-arcane-det.json`)**: Reached **48/50 deterministic wins (96.0% win rate, avg wave 20.0)** on Arcane/Hard vs. 34/50 (68.0%) v4 and 20/50 (40.0%) imitation baseline (+56.0%). Added v5/v4 model selector and 50 embedded v5 replays (`ml/desktop/replays/rl-v5-arcane/`) to `ml/desktop/replay-viewer.html`.
- **v6 Post-Placement Total Army Exposure + Corridor Mazing (70-dim state, `src/systems/learning/BoardEncoder.ts`, `src/systems/bots/brains/RLBrain.ts`, `ml/desktop/rl/train_ppo.py`, `ml/desktop/rl/run_episode.mts`)**: Added `extractZoneExposureFeatures` / `computeArmyExposure` (12 per-zone post-placement ΔE features), `computePlacementImpact`, and `rewardExposureCoef` (`RL_REWARD_EXPOSURE_COEF`, default `0.005`). Upgraded `pickCellInZone` with exact post-placement path simulation, anti-blob / 1-tile corridor geometry bonuses, column-sector switchback spanning, and `ZONE_SERPENTINE_SCAFFOLD` ordering.
- **v6 Benchmark (`ml/desktop/rl/policy-v6-arcane.json`)**: Hit **25/25 (100.0%) deterministic wins** on every mid-run eval from iter 20 through iter 100 (iter 100 train: 100% win rate, avg wave 20.0, mean reward 16.45).
- **Tests & Tooling**: Added v5/v6 state-shape and placement-impact tests in `src/systems/bots/brains/RLBrain.test.ts` and plumbed `--state-version` through `ml/desktop/rl/sweep.sh`.

### RL v4 Decoupled ResNet + 46-dim Per-Zone State + Live Sprite Replay Viewer

Diagnosed why long 300-iteration v3 PPO runs collapsed on deterministic evaluation (0/50 wins deterministically despite 76% stochastic win rate): the 17/22-dim state vector had no per-zone occupancy features, causing deterministic `argmax` to spam the same `(tower, zone)` action repeatedly, and the shared Actor-Critic trunk suffered late-run value-gradient interference.

- **46-dim Per-Zone Spatial State (`v4`, `src/systems/learning/BoardEncoder.ts`, `src/systems/bots/brains/RLBrain.ts`)**: Added `extractZoneSpatialFeatures` appending 12 per-zone tower densities (`zone_towers_z0..11`) and 12 per-zone best path-coverage potentials (`zone_cover_z0..11`).
- **Decoupled Residual Actor-Critic (`decoupled_res`, `ml/desktop/rl/policy.py`, `src/systems/bots/brains/RLBrain.ts`)**: Separate Actor and Critic networks (`46 → 128 → ResBlock(128) → ResBlock(128)`) with `tanh` activations and orthogonal weight initialization (`gain=0.01` on policy head).
- **PPO Stability & Peak Checkpointing (`ml/desktop/rl/train_ppo.py`)**: Added clipped value loss, target-KL early stopping (`--target-kl`), linear LR annealing (`--lr-final`), and periodic mid-run deterministic evaluation (`--eval-every`) that restores the best deterministic checkpoint at the end of training.
- **Benchmark (`ml/desktop/rl/policy-v4-arcane.json`)**: Reached **34/50 deterministic wins (68.0% win rate, avg wave 19.24)** on Arcane/Hard vs. the 20/50 (40.0%) imitation baseline (+28.0%) and 26/50 (52.0%) v3 sweep best.
- **Deterministic Live Sim & Sprite Replay Viewer (`ml/desktop/replay-viewer.html`, `ml/desktop/replay_sim_entry.ts`)**: Bundled the deterministic headless match loop (`LiveReplaySession`) for the browser so replays run live creep movement, A* pathfinding, combat, and projectiles from `replay.seed` + recorded placements, rendered with actual game spritesheets (terrain tileset, animated water, 64×64 tower idle/fire frames, 4-frame creep walk cycles with HP/slow overlays, and travelling projectiles) across all 50 embedded v4 evaluation matches.

## 2026-11-05

### Nature: Bramble Hedge gains splash

Alex lost two nature Hard games at waves 3-4 with mostly brambles and roots on the board. The Hedge is nature's main early-game tower (12g, 3 damage, single-target) and early waves come in groups — it couldn't clear them fast enough.

- **Bramble Hedge gains `splash_damage` (radius 28, 1 tile).** Lets it handle early creep groups without changing its identity as a wall. Razor Bramble stays the dedicated DPS branch for later.

## 2026-11-04

### Celestial rework: Martyr + Prophet replace Sanctuary

Alex found celestial boring to play — acolyte and ult were the only interesting towers, the rest felt like weak support. This rework gives the faction two new mid-game playmakers built around its life-gain identity.

- **Sanctuary removed.** Alex never built it ("not feeling it"). The `leak_absorb` trait handler stays for backwards compat.
- **New: Martyr (120g, hotkey 4).** Holy executioner that spends your lives to insta-kill creeps. Proc chance scales with life total: 5% at 50 lives → 20% at 110+. Only triggers above 50 lives, costs 10 lives per proc. Per-tower toggle in the info panel (heart button) to enable/disable spending. Bosses take 4x damage instead of insta-kill (same quartering as Gambler's jackpot).
- **New: Prophet (180g, hotkey 5).** Damage and attack speed scale with lives: ~14 DPS at 20 lives (underpowered), ~42 DPS at 75 (worth it), ~83 DPS at 125 (overpowered). Gives players the choice between RNG execute (Martyr) and reliable scaling damage (Prophet).
- **Acolyte nerf + Ward synergy.** Acolyte `life_on_kill` 5% → 2%. Ward gains `acolyte_blessing_aura`: nearby acolytes get 7.5% life-on-kill while in Ward range. Makes Ward an active positioning decision instead of a mute-bot you place and forget.
- **Absolution hotkey 5 → 6** (Prophet takes 5).
- New traits: `life_execute`, `life_scaling`, `acolyte_blessing_aura`. HitContext/UpdateContext gain optional `getLives`/`spendLives`/`tower` fields, wired through TowerManager in both GameScene and headless.
- Sprites: Martyr (hooded executioner with greatsword) and Prophet (robed seer with glowing scroll) added to celestial_sprites.tsx; sheet regenerated.

## 2026-11-01

### Mech: Piercer armor-killer + wall 8g

Alex barely won mech Hard with 1 life and flagged armor as the faction's pressure point. Two changes:

- **Wall 10g → 8g.** The wall "barely attacks" — it's purely a maze tax. On Hard's 0.6× gold, the old cost punished the wall-spam maze that Hard demands.
- **Turret L2 Piercer branch.** New `mech_piercer` TowerType, reachable only via Turret's L2 upgrade branch (not dock-placeable). The faction's only `true_damage` (ignores armor), keeps `ramp_up`, scales to L5 (200g, 55 dmg).

The Piercer went through three iterations during playtesting. The flat +50% vs armored (PR #88) "didn't feel like it was moving the needle" — it lacked a distinct identity from the normal turret. Rebuilt as **armor-scaling damage** (PR #89): damage × (1 + armorTier × scale), so the armor itself becomes the weapon. Useless vs swarms (10 dmg vs 0 armor), devastating vs tanks (40 dmg vs heavy at base, 220 at L5). Scale bumped 0.75 → 1.0 (PR #92) after more testing.

Also fixed a critical bug (PR #93): branch transformations never swapped `tower.traits`, so the Piercer was a reskinned turret with no actual abilities. Now fixed for all branches.

- **Art:** black-barrel turret variant generated programmatically (9th spritesheet column).

### Military rework: Sniper + Artillery, sandbag 4g

Alex found military "hard hard hard" on Hard — the tank splash felt invisible, the melee Brawler went unbuilt, and sandbags were too expensive for the maze-heavy play the faction demands.

- **Sandbag 8g → 4g.** Cheapest wall in the game. The maze tax had to go.
- **Brawler dropped** from the faction (Alex never built it; definition kept for compat).
- **Sniper (85g, mobile).** Alex picked sniper from the brainstorm and insisted "sniper needs to be a unit." `mobile_unit` (moveSpeed 50, engageRange 8.5) + direct damage: 80 dmg, range 9, 2500 fireRate. The mobile precision piece — great leak support.
- **Artillery (220g, static).** The fire base: 50 dmg, range 7, 4000 fireRate, splash 120px, `stun_on_hit` (1.2s) + `damage_amp_on_hit` (+25% vulnerable, 4s). Alex: "stun and inflict vulnerable." Pairs with the Sniper as the static hammer to the Sniper's mobile scalpel.

Cost ladder: 4 (sandbag) → 25 (wire) → 40 (rifleman) → 85 (sniper) → 120 (tank) → 220 (artillery) → 750 (commander). Tank splash also bumped 48→84px (PR #96) so it's actually noticeable.

## 2026-10-31

### `?unlock=true` — unlock-all-factions URL flag

Alex needed a way to playtest every faction without grinding the shard/campaign unlock flow for balance recordings. Added `UNLOCK_ALL_FACTIONS` to `src/systems/DebugFlags.ts` following the existing `?debug` URL-flag pattern: visiting the game with `?unlock=true` makes `isFactionPlayable()` and the faction-tree `playable` check return true for every faction. It bypasses the gates at runtime only — nothing is written to stored unlock progress, so his real campaign/shard state is untouched when the flag is off.

## 2026-05-25

### Campaign lobby + VoidStatePanel — token migration

Followed up the 05-24 raw-px polish work by migrating the campaign lobby (`CampaignLobbyScreen.tsx`) and the Snake Eyes state panel (`VoidStatePanel.tsx`) off raw px values onto the design-token scale defined in `src/ui/styles/tokens.css`. Goal: one source of truth for the type/spacing scale instead of ~80 inline literals scattered across two files, so the next campaign UI inherits sizing decisions rather than re-discovering them.

- **Type scale tokens consumed inline.** Every `fontSize: '11px'` / `'12px'` / `'13px'` / `'22px'` was replaced with `var(--text-xs)` / `var(--text-sm)` / `var(--text-xl)` etc. Some elements snap by 1–2px (13→14, 11→12, 22→24) — all changes are within the visual-noise floor for non-prose elements and were verified by the Playwright screenshot harness.
- **Two new tokens for legitimate edge cases.** `--text-2xs` (10px) for fine-print labels (archetype badges, threshold ticks, "Coming Soon" tags) and `--text-pixel-glyph` (20px) for the campaign lobby's per-mission Silkscreen "01"/"02"/… glyph — between `--text-lg` and `--text-xl` in visual weight. Both tokens are commented in `tokens.css` explaining their narrow use.
- **Spacing tokens consumed inline.** Every `marginTop: '6px'` / `padding: '14px 16px'` / `gap: '10px'` was replaced with the 8pt-grid spacing tokens. Added `--space-tight` (2px) for the fine-grained gaps that exist between adjacent label rows where 4px would produce visible vertical drift.
- **Border radii consumed inline.** `'3px'` → `var(--radius-sm)` (4px), `'8px'` → `var(--radius-md)`, `'12px'` → `var(--radius-lg)`.

### Screenshot harness — viewport-only captures

The Playwright spec at `e2e/_screenshots.spec.ts` was previously capturing a `fullPage: true` PNG of the whole lobby (~2500px tall) which choked the chat reader on view. Dropped that capture; the four scrolled viewport-only screenshots (`01-lobby-top`, `02-lobby-ledger`, `03-lobby-mission-cards`, `04-story-modal`) give the same visual coverage at ~150KB each instead of one mega-PNG.

## 2026-05-24

### Mobile-first guardrails — pin tests + workflow

Three rounds of phone polish + a player-flagged regression each round made it clear the failure mode wasn't bad code, it was the assistant declaring UI work "done" after `tsc + vitest` without ever rendering the page on a phone. Adding two pin tests + a documented workflow step so the next assistant can't make the same mistake.

- **New pin test `src/ui/mobileFirst.test.ts` with two checks.**
  - **Ban uncapped `UIScale.font(N)` in DOM components.** The `font()` helper multiplies the desktop value by 2.5 on phone with no ceiling — `font(17)` becomes 43px. That's how the Snake Eyes Wager name (`The Counterfactual's Cut`) wrapped to 3 lines and each card consumed half a viewport. The pin scans every `.tsx` under `src/ui/` for `UIScale.font(...)` that isn't `.fontCapped(...)` and fails the build with a message pointing at the offending lines. Two latent uses in `SnakeEyesEndingPanel.tsx` (`font(20)` → 50px M10 title, `font(46)` → 115px tarot glyph) were caught + fixed by the audit — both would have shipped broken on phone the first time a player reached the M10 ending.
  - **Prose render sites must declare `whiteSpace: pre-wrap`.** Pins the four sites that render author-written multi-paragraph briefings (`{campaign.intro}`, `{campaign.outro}`, `{mission.story}`, `{pendingMission.story}`) and checks the enclosing styled element has `whiteSpace` declared. Catches the original regression (Snake Eyes intro collapsed to a wall of text because the lobby div missed `pre-wrap` while the story modal had it).
  - Both pins sanity-verified by injecting + reverting a violation, confirming the test catches it with a useful error message.

- **CLAUDE.md "Mobile-first workflow" section.** Documents the required phone-screenshot step via the `mcp__plugin_chrome-devtools-mcp_chrome-devtools__*` tools (`new_page` → `resize_page width=360 height=740` → `navigate_page` → `take_screenshot`) before declaring any UI task done. Also documents the `fontCapped(desktopPx, maxPhonePx)` sizing guidance the audit converged on: prose ≤16, labels 22–28, headlines 28–32, never uncapped.

Skipped (per architect review): a scoped raw-px ban on `fontSize: 'Npx'` literals. There are 229 across `src/ui/` — most ship fine, banning would be a maintenance allowlist game. The two pins above cover the high-frequency regression classes; the screenshot workflow covers the judgment calls (long-form prose at the maximum cap can still be visually wrong, only a render check catches that).

### Pactbook gate + Debt meter — round 2 mobile polish

Follow-up to the lobby fixes earlier today. Player flagged three remaining issues from a fresh phone session.

- **Debt-meter threshold labels overlapped on phone.** `UIScale.fontCapped(9, 18) = 18px` was too large for the tick-gap budget — on a 280px-wide phone meter, ticks sit at ~127/165/204/255px (gaps of 38–51px), and four 4-digit "1000/1300/1600/2000" labels at 18px Silkscreen comfortably exceeded those gaps. Adjacent labels collided into "1 0 0 1 3 0 0" mush. Two fixes layered: (1) compact format ("1k" / "1.3k" / "1.6k" / "2k") drops worst-case label width from 4 chars to 3; (2) phone cap drops from 18px to 12px. Each tick now has breathing room and the order-of-magnitude reads cleanly.

- **LoadingScreen was not scrollable, stranding the Pactbook gate above the fold.** The outer `position: fixed` container carried `overflow: hidden` — fine before campaigns, but the Snake Eyes Pactbook gate adds 3 stacked Wager cards + Begin button to the existing splash + info pills, easily exceeding a phone viewport. The cards rendered, then got clipped, and the Begin button sat below the fold with no way to reach it. Restructured: outer container becomes `overflowY: auto`, an inner wrapper handles flex-centering (so short content still sits centered as before), and the splash + vignette + glow backgrounds moved from `position: absolute` to `position: fixed` so they stay anchored to the viewport during scroll instead of scrolling out the top.

- **Pactbook Wager name + "DEALER DEALS" header used uncapped `UIScale.font(N)`.** Two sites used the uncapped form: header at `font(16) = 40px` on phone, wager name at `font(17) = 43px`. The wager name in particular caused "The Counterfactual's Cut" to wrap to 3 lines and each card to consume ~half a viewport. Switched both to `fontCapped` — header at 24px cap, wager name at 22px cap. Cards still scan name-first but no longer dominate the screen.

Together: the Snake Eyes pre-mission flow on a 360-css-px phone now reads the intro paragraphs, the Debt meter with legible threshold ticks, and a Pactbook gate that fits in ~1.5 viewport heights (was 3.5 before the earlier minHeight fix + un-scrollable container before this one).

### Campaign lobby + Pactbook gate — mobile polish

Player flagged the Snake Eyes pre-game flow as cramped on phone. Investigation surfaced five distinct issues; three universal to every campaign, one Greenward-only, one Snake Eyes-only.

- **Intro/outro paragraph collapse (all 4 campaigns).** Every campaign concatenates its intro/outro with literal `"\n" + "\n"` newlines, but the lobby's intro and "Campaign Complete" boxes were missing `whiteSpace: pre-wrap`. Result: every paragraph break collapsed into one space — Snake Eyes' "He's already here." beat, Arcane's three-stanza brief, Greenward's three-paragraph charge, Mech's six-paragraph charge all read as one wall of text. The pre-mission story modal in the same file already did this correctly; the wrapper just missed the same treatment. Fixed by adding `whiteSpace: pre-wrap` to both blocks.

- **CampaignLobbyScreen had zero UIScale calls (all 4 campaigns).** Every fontSize / padding / margin was a raw px value — the named anti-pattern per CLAUDE.md "Mobile/Phone UI". On a 360-css-px phone the 13px intro text, 11px archetype blurb, 10px badges, and 14px star ratings read tight. Replaced every site with `UIScale.fontCapped(desktopPx, maxPhonePx)` for fonts and `UIScale.space(desktopPx)` for spacing. Caps chosen per-element (26-36px for headlines, 22-24px for body, 18-22px for badge/blurb) so phone scaling doesn't stretch elements past their row height. Same pattern that `VoidStatePanel` and `PactbookPanel` already follow. Also added `flexWrap: 'wrap'` + `minWidth: 0` to the mission card header so long mission names + archetype badges don't get pushed off-screen by 1.6× phone scaling.

- **GreenwardStatePanel raw px (Greenward only).** Was never given the UIScale treatment its sibling `VoidStatePanel` got. ~15 sites updated to mirror the Void panel's pattern (`fontCapped` for fonts, `space` for spacing). Reserves meter, mode-lean tally, and Caer Wenna line now scale legibly on phone.

- **PactbookPanel cards too tall on phone (Snake Eyes only).** Each card had `minHeight: UIScale.space(220) = 440px` on phone — designed as a desktop side-by-side row-equaliser. On phone the panel stacks 1-column (already handled correctly), so the floor forced ~1700px of pointless scroll for the gate (~3.5 viewport heights to read 3 cards + decline button). Changed to `UIScale.isPhone ? 0 : UIScale.space(220)` — content fills naturally on phone; desktop equalisation preserved. Cuts the Pactbook gate to ~2 viewport heights.

Three commits, each independently shippable. tsc clean. 1345/1345 vitest pass — no regressions.

## 2026-05-23

### Campaign-#5 unblockers — items 5-7 (round 2)

Earlier today items 1-4 shipped (`MissionRunner.getActiveLifecycle`, `UISurfaceAspect.endingPanel`, ADR realignment, data-passthrough freeze). Items 5-7 close the remaining audit gaps so the next campaign can be authored without re-litigating any of these architectural decisions.

- **Item 5 — Drop optional chaining from `WorldMutator` host dispatch.** `WorldHost` previously declared every install/remove method optional (`installPrePlacedTowers?(towers)`) and `WorldMutatorImpl` forwarded via `this.host.installPrePlacedTowers?.(towers)`. That meant a missing GameScene host method silently no-op'd at runtime — exactly the class of bug that produced the Phase E3 Arcane pre-placed Frost regression caught earlier today. Item 5 makes every `WorldHost` method REQUIRED; deleting a host method without removing its aspect caller no longer compiles. GameScene implements the latent narrow primitives (`installSummoningCircles`, `installDestructibleTowers`, `installWorkshop`, `applyRuinCells`, `registerActionIntercept`, `setSendPathOverride` + counterparts) as documented no-ops per ADR-0002 — they're preserved in case a future campaign decomposes cleanly into them, and the WorldMutator infra layer stays narrow-API-shaped even though no caller exercises that surface yet. `WorldMutator.test.ts` updated with a `makeHost()` helper that returns a complete vi.fn() host; the obsolete "no-op when host doesn't implement the method" case is deleted.

- **Item 6 — `GreenwardCampaignLifecycle` reachability wrapper (worked example for ADR-0003).** ADR-0003 grandfathers Greenward / Mech / Arcane on the legacy "controller stored as a `_*Controller` private field on GameScene" pattern indefinitely, but campaign #5 needs a worked example showing the migration path when a legacy campaign eventually needs DOM-side controller access. This commit adds the **minimum viable** migration: a thin `LifecycleAspect` (`GreenwardCampaignLifecycle`) whose `update`/`shutdown` are no-ops and whose role is purely to hold references to the controllers GameScene constructs in `installGreenwardRules`. DOM consumers reach the controller via `getActiveGreenwardController()` — a one-liner over `MissionRunner.getActiveLifecycle(GreenwardCampaignLifecycle)` — same pattern as `getActiveSnakeEyesController`. The 7 in-scene callsites that touch `_greenwardController` are unchanged; future migrations can move them through the wrapper one at a time. New unit test `GreenwardCampaignLifecycle.test.ts` pins null-before-set, populated-after-set, shutdown-nulls-refs, and accessor-returns-null-for-foreign-lifecycle semantics.

- **Item 7 — `MissionResult.custom` keys namespaced by `factionId`.** `MissionResult.custom` is a flat `Record<string, unknown>` consumed by every campaign's star objective predicates + UI surface. A naive key like `ruinsClaimed` is silently aliased if two campaigns happen to pick the same name — one campaign's predicate would read another's value, accepting a star it shouldn't (or rejecting one it should). The convention added to CONTEXT.md "Author conventions": new keys MUST be prefixed with the owning campaign's `factionId` and an underscore (e.g. `arcane_channelsInterrupted`, `void_mirrorWagerWon`). Existing un-prefixed keys (23 of them, originated by arcane/greenward/mech/voidc campaigns) are grandfathered via an explicit allowlist in the new pin test `src/data/campaigns/customKeys.test.ts`. The test extracts every `*.custom.X`, `*.custom['X']`, and `setCustom('X', ...)` reference across data/campaigns + greenward + voidc + GameScene; any new un-prefixed key fails the test with a message explaining how to fix. Sanity-tested by injecting a fake `r.custom.brandNewKey` reference, observing the test fail with the expected guidance, then reverting.

All 1345 tests pass (was 1338; +7 from `GreenwardCampaignLifecycle.test.ts` + the new customKeys pin). tsc clean. After items 1-7, the campaign #5 author can: copy Snake Eyes' typed accessor (item 1), populate `ui.endingPanel` (item 2), put per-mission state in a Mission Controller wrapper without ADR-0002 ceremony (items 3+6), pass typed `MissionEntry.campaign` payloads instead of new data-passthrough fields (item 4), trust tsc to catch missing host methods (item 5), and avoid silent collisions with existing campaigns by namespacing custom keys (item 7).

### Campaign-#5 unblockers — items 1-4 from the future-proofing audit

Architecture review for the next campaign surfaced 7 sharp friction points; items 1-4 ship now (this commit + the two ADR commits + the items-1+4 MissionRunner commit), items 5-7 deferred to a separate post-merge PR.

**Items shipped (across 3 commits):**

- **Item 1 — `MissionRunner.getActiveLifecycle<T>(ctor)` generic accessor.** Centralises the `instanceof`-narrowing-over-getCurrentRuntime pattern (ADR-0003) so every campaign's typed accessor is a one-liner. Migrated `getActiveSnakeEyesController` as the worked example. Campaign #5 copies the accessor verbatim, replaces the controller class — no per-campaign reinvention of the narrowing.

- **Item 2 — `UISurfaceAspect.endingPanel` for per-campaign M10-win panels.** Replaces the prior `archetypeId === 'final_X'` branching in GameOverScreen. Greenward + Snake Eyes extensions populate `ui.endingPanel`; GameOverScreen reads it polymorphically via `getCampaign(factionId)?.ui?.endingPanel?.(ctx)`. New campaign with a custom M10 ending plugs in by populating its extension, no shared-file edit. New `CampaignEndingContext` type (won + missionIdx + custom bag) keeps the engine layer pure (no import from `scenes/`). `MissionResultSummary` gains a `custom` field so panels can read mission-specific data without GameScene hoisting per-campaign fields.

- **Item 3 — ADR-0002 + ADR-0003 reality-aligning revisions.** ADR-0002 originally framed three god-object install methods as "exceptions to be refactored." Audit revealed 5 of 5 production `world.install*` calls go through campaign-specific methods, and the alternative narrow-primitive path has zero callers. Revised ADR-0002 accepts campaign-specific install methods as the canonical pattern (no ADR-0004 deferral required for campaign #5); narrow primitives stay as latent infrastructure. ADR-0003 originally claimed Greenward + Snake Eyes both "match the pattern." Audit revealed only Snake Eyes (1 of 4) follows the new Lifecycle-aspect controller pattern; legacy controllers (Greenward/Mech/Arcane on private GameScene fields) are now grandfathered indefinitely. Both ADRs now honest about the actual code shape.

- **Item 4 — Freeze MissionRunner data passthrough.** Strong "DATA PASSTHROUGH — CLOSED FOR ADDITIONS" comment block at the UIBridge.startScene data assembly in `MissionRunner.startV2`. New campaign-shape knobs go through `MissionEntry.campaign` (typed TCfg discriminator) or `MissionEntry.core` (engine config), never through new `mission*` data-passthrough fields. Convention also captured in `CONTEXT.md` under a new "Author conventions" section. Inline comment is at the exact line a contributor would otherwise add a 57th field.

**Items deferred to a follow-up PR (after this branch merges):**

- Item 5: Remove optional chaining from `WorldMutatorImpl` host dispatch — convert silent regressions into tsc errors.
- Item 6: Migrate one legacy controller (Greenward most likely) to the Snake Eyes Lifecycle-aspect pattern as a worked example for ADR-0003.
- Item 7: Type `MissionResult.custom` per-campaign — closes the silent-collision risk between campaigns that happen to pick the same key name.

All 1338 tests pass. tsc clean. The pattern-fragmentation cost for campaign #5 author is materially smaller: one accessor pattern (item 1), one ending-panel pattern (item 2), no architectural-gate ceremony (item 3), no data-passthrough additions (item 4).

### Arcane M1+M2 — restore pre-placed Frost towers (Phase E3 regression)

Pre-merge campaign audit caught a silent regression introduced by Phase E3 (commit `8cce9054`): the legacy `missionPrePlacedTowers: merged.prePlacedTowers` data-passthrough was deleted from `MissionRunner.start`, expecting the new aspect path (`arcanePrePlacedRuntime` → `world.installPrePlacedTowers(towers)`) to take over. But `WorldMutatorImpl.installPrePlacedTowers` forwards via `this.host.installPrePlacedTowers?.(towers)` — optional chaining — and `GameScene` was never given the host method. Net effect: M1 and M2 ship without their pre-placed Frost towers, the entire Arcane campaign's early-game Frost-interrupt teaching path is missing, and the regression is silent (no console warning).

Fixed:

- **Added `installPrePlacedTowers(towers)` and `removePrePlacedTowers(towers)` host methods on `GameScene`.** The install method lifts the existing inline loop from `GameScene.init` into a reusable method; the remove method is a documented no-op (pre-placed towers live for the scene's lifetime; Phaser tears the towerMgr down with the scene). The inline loop now calls the new method too, so the legacy `_missionPrePlacedTowers` data path (currently unused but typed) still works if anything ever re-introduces it.
- **Imported `PrePlacedTowerSpec` type** alongside the existing `RuntimeAspects` from `systems/campaign/types`.
- **New regression-pin test `src/scenes/GameScene.hostMethods.test.ts`** — 10 static-text assertions that every documented `WorldHost` install/remove method exists in `GameScene.ts`. Static-text style matches the existing `MechCreeps.test.ts` pattern; catches the gap before a Phaser scene mount + cheap to run. Pairs with `WorldMutator.test.ts` (which already verifies the forwarding semantics) to close the chain: both ends + every link verified.

All 1338 tests pass (was 1328; +10 from the new pin file). tsc clean. Arcane M1+M2 will now place Frost towers as intended.

## 2026-05-23

### Snake Eyes M10 polish — all four items shipped per docs/snake-eyes-m10-polish-prd.md

Followed the PRD's recommended D → B → C → A sequencing:

- **Polish-D — Star-3 predicate reads through controller, not `MissionResult.custom`.** M10 star-3 was `r.won && (r.custom.mirrorLaneWonOutright as boolean | undefined) === true` — populated by a GameScene IIFE at finalize time. Refactored to read directly via `getActiveSnakeEyesController()?.getM10Controller()?.mirrorLaneWonOutright()`. The fragile string contract between the predicate (read) and the GameScene IIFE (write) is gone; pattern is now symmetric with M8 star-3 (read through controller). Deleted the GameScene IIFE — it had only this one consumer.

- **Polish-B — Counterfactual boss HP scales from `counterfactualBossHp(tally)` at spawn.** Previously the wave-script `hpScale: 200` baseline determined difficulty regardless of the player's Pactbook tally. Now the controller's `m10ScaleCounterfactualHp(creep)` overrides `creep.hp` and `creep.maxHp` to the controller's `bossHpMax` (2000-12000 range based on lifetime accepted-T1/T2/T3 - declined). GameScene's existing instanceof Snake Eyes block scans live creeps for `void_counterfactual` and dispatches per-frame; controller dedupes via an internal Set keyed by creep id so the override applies exactly once per Counterfactual instance. Snake-eyes-campaign-plan's "Acceptance-heavy runs leave a bigger boss" beat is now gameplay-visible.

- **Polish-C — M10 launch e2e + testHook fast-forward seams.** New `e2e/snake-eyes-m10.spec.ts` covers the four-stage flow: launch (no `final_unimplemented` throw); 5 approach-advances flip stage to `mirror_lane`; force-player-lane-win flips to `table`; force-boss-kill flips `isWon` and the `SnakeEyesEndingPanel` renders (queried via the existing `data-testid="snake-eyes-ending"`). Three new controller test-only seams (`_forceM10ApproachAdvance`, `_forceM10PlayerLaneWin`, `_forceM10BossKill`) following the `_resetMissionLeakCounter` / `_clearMissionPactbook` convention; four new testHook entries route through them. Spec doesn't fight the simulated CF lane timer or wave-by-wave play — it asserts the wiring through `MissionRunner` + `GameScene` + `GameOverScreen` holds together.

- **Polish-A — Mirror Lane HUD strip.** New `src/ui/campaign/MirrorLaneHud.tsx` (~150 LOC Preact). Self-gates on `getActiveSnakeEyesController()?.getM10Controller()?.getStage() === 'mirror_lane'` via 10Hz polling — renders nothing outside the setpiece. Shows player lane progress / lane-gap chip (green when player is ahead; red when behind) / Counterfactual lane progress with the Snake Eyes palette (violet for player, gold for CF, matching the lobby tier visual language). Closes the comprehension gap from v1 where the lane race was invisible because the player had no UI reading the simulated Counterfactual clears. `pointerEvents: 'none'` so the HUD overlay never blocks game-canvas clicks.

Tests: 2 new on `SnakeEyesMissionController.test.ts` for the HP scaling override (overrides on first call; idempotent on repeat; no-op for non-M10 controllers). All 1326 tests pass. tsc clean. New e2e spec gated on `?test=1` (the existing convention).

This closes the Snake Eyes M10 polish PRD end-to-end. Remaining Snake Eyes follow-ups (full paired-grid Mirror Lane render, bespoke Counterfactual sprite art) are deliberate non-goals per the PRD section 4 and stay tracked there.

### Snake Eyes M10 — review pre-merge fixes + polish PRD

Three pre-merge fixes from the architecture review on PR #85:

- **`void_counterfactual` creep type** — replaces the generic `boss` creep on M10 wave 11/12. Removes the structural-by-coincidence risk where a future commit adding a `boss` creep anywhere in M10 would silently trigger `m10MarkBossDefeated` mid-mission. The wave script + the GameScene boss-kill detection both narrow on the Snake-Eyes-specific id now. Sprite-alias added to `CREEP_TYPE_TO_COL` (col 5 — boss silhouette as the v1 stand-in; bespoke art is in the polish PRD).

- **`m10MarkLost` handles the `mirror_lane` stage** — previously only `approach` and `table` had loss branches; lives-zero during Mirror Lane left the controller stuck in `mirror_lane` even after GameScene's standard game-over fired. Mirror Lane loss now calls `MirrorLaneController.forceResolve('counterfactual')` + `completeMirrorLane` so the controller transitions to `lost_mirror_lane` cleanly. EpilogueComposer + any future stage-readers see `isLost() === true` uniformly across all loss paths.

- **One-shot M10 win guard moved from GameScene to controller** — was a `_m10WonFired: boolean = false` private field on GameScene. Per ADR-0003, scene-lifetime state should die with the controller, not persist on a GameScene field that resets only at field-declaration time. New `controller.consumeM10WinTrigger()` returns true exactly once (the first frame `m10.isWon()` is true) and false on every subsequent call. Round-trips correctly with the scene's `_campaignRuntime` on replay.

Also adds **`docs/snake-eyes-m10-polish-prd.md`** — bundles the four remaining v1 deferrals from the review (Mirror Lane HUD strip, boss HP scales from `counterfactualBossHp(tally)` at spawn, M10 launch e2e spec, M10 star-3 predicate refactored to read through the controller instead of `MissionResult.custom`). Each item is small (10-200 LOC) and independently shippable; PRD prescribes recommended sequencing (D → B → C → A) so each follow-up commit is cheap to review.

All 1324 tests pass. tsc clean.

### Snake Eyes M10 — Counterfactual finale launchable + epilogue panel renders

M10 (`counterfactual_mirror`) was the last orphaned piece of the Snake Eyes campaign. The mission was marked `unlaunchable: true` with `kind: 'final_unimplemented'` and `buildRuntime` threw on launch. The pure-logic state machine (`CounterfactualMirrorController` + `MirrorLaneController`), the boss-HP scaling formula (`counterfactualBossHp`), and the personalised epilogue (`EpilogueComposer` + `SnakeEyesEndingPanel`) were all implemented + tested but never instantiated.

This commit closes the loop end-to-end:

- **`kind: 'final'` discriminator** added to `SnakeEyesMissionCfg`. M10 entry now uses it. The `final_unimplemented` variant stays in the union as a defensive throw so a stale fixture pinned back can't silently bypass the implementation.
- **`SnakeEyesMissionController`** gains an optional wrapped `CounterfactualMirrorController` (constructed when `isM10: true`). Pattern: the per-mission controller hosts the M10 sub-controller as a getter; the campaign's `buildRuntime` flips `isM10` based on the cfg kind. ADR-0003 holds — runtime state stays on the controller, no module globals.
- **Per-frame `update` ticks the simulated Counterfactual Mirror Lane race** (v1 — single-grid simulation; full paired-grid rendering is a follow-up). Interval derived from `getPressureCoefficients().counterfactualPressure`: base 10s × pressure coefficient, so high-Divergence runs (player took risks) have a CF that coasts faster on his lane.
- **Per-wave setpiece advancement** via gameplay aspect's `onWaveCleared` → `controller.m10OnWaveCleared(waveNum)`. Waves 1-5 = Approach (advance after each clear; flip to Mirror Lane on wave 5). Waves 6-10 = Mirror Lane (each player clear records on the lane race; player wins → stage flips to Table). Wave 11+ = Table.
- **Custom 12-wave script `buildSnakeEyesM10Waves`** in `SnakeEyesWaveScripts.ts`. 5 Approach + 5 Mirror Lane + 1 Counterfactual boss + 1 backstop. `waveCount: 999` (matches Mech sabotage finale) so the player can't run out of waves while fighting the boss.
- **GameScene per-frame win/loss propagation**: while M10 is in 'table' stage, scan `creepMgr.justDiedCreeps` for `creepTypeId === 'boss'` → `controller.m10MarkBossDefeated`. When `m10.isWon()` fires (once, guarded by `_m10WonFired`), emit `gameWon` + `goToGameOver(true)`. Lives-zero in Approach → `m10MarkLost` (epilogue composer reads the loss-stage at finalize).
- **`MissionResult.custom.mirrorLaneWonOutright`** populated at finalize from `m10.mirrorLaneWonOutright()` so the M10 star-3 predicate (won + Mirror Lane won by ≥2 wave gap) is readable from the standard star-evaluation path.
- **`GameOverScreen`** renders `SnakeEyesEndingPanel` parallel to `GreenwardEndingPanel`, branched on `missionResult.archetypeId === 'final_void' && won`. Panel reads live `SnakeEyesState` via `composeEpilogue()` to stitch the personalised epilogue from 11 paragraph fragments.

**Known v1 limitations** (deferred to follow-ups):
- Mirror Lane is a single-grid simulation. The paired-grid visual (two grids side-by-side, towers mirrored at half stats) is a multi-week UI lift. The mechanical race + win-condition + lane-gap-for-star-3 all work via the controllers; the player just doesn't see the CF grid as a parallel render.
- Counterfactual boss HP at spawn time uses the wave-script's `hpScale` (200) rather than the controller's tally-scaled `bossHpMax`. The pure-logic HP scaling is tested + working; the spawn-time HP override is a follow-up.
- No bespoke Counterfactual creep sprite yet — boss type reused. Add `void_counterfactual` to `CreepTypes.ts` + a bespoke sprite in a follow-up PR.

Tests: 11 new on `SnakeEyesMissionController.test.ts` covering M1-M9 no m10 sub-controller; M10 controller construction; Approach wave advancement; Mirror Lane player-clear recording; CF lane tick; player wins lane race → table; CF wins → lost_mirror_lane; boss kill → complete; lives-zero → lost_approach; update ticks CF lane after interval; update is no-op outside mirror_lane stage. All 1324 tests pass.

This closes the Snake Eyes orphaned-systems list end-to-end. Every campaign feature in the snake-eyes-campaign-plan now has a working runtime path: DebtTracker (Pass 1) → PactbookPanel (Pass 2) → Wager effects (Phase 3) → Collector (M8 commit) → Counterfactual three-setpiece + EpilogueComposer (this commit).

### Snake Eyes M8 — the Collector actually shows up + does his job

The M8 mission (`snake_eyes_proper`) lore narrates "The Collector came down the road on foot" — the Dealer's enforcer who taxes the player's towers (temporarily disabling them) and whose defeat cancels next mission's interest charge. `CollectorBehavior.ts` had the per-creep state machine + tower-disable event emission since the original snake-eyes-campaign-plan, but nothing instantiated it or wove it into the wave script.

This commit closes the loop:

- **Custom 12-wave script** `buildSnakeEyesM8Waves` in new `SnakeEyesWaveScripts.ts` (matches `MechWaveScripts.ts` pattern). Default standard-mode generator can't produce `void_collector`. The Collector arrives on wave 7 with armored escort, mid-mission, after the player has had 6 waves to build out to the 6-tower cap. Killing him grants the 5× gold bounty from `CreepTypes.applyDifficulty` — a meaningful injection for the frugal economy.

- **`SnakeEyesMissionController` gains Collector management**: a private map of `CollectorBehavior` instances keyed by creep id; `tickCollectors(now, towers, creeps, disableFn)` lazy-creates a behavior on first sighting of each void_collector, ticks it with the creep's position + tower list, fires the disable callback when a token cooldown elapses. `onCollectorMaybeKilled(creepId)` dispatches to `behavior.onDefeated` (which writes `state.collectorDefeatedAt` via `markCollectorDefeated`); `onCollectorMaybeReached(creepId)` silently removes the entry without marking defeated (a leaked Collector is not a defeat). `wasCollectorDefeatedThisMission()` reads the persistent flag for star predicates.

- **Snake Eyes gameplay aspect** now dispatches `onCreepKilled` / `onCreepReached` to the controller's new methods. The controller's collector map is a cheap no-op when the id isn't tracked, so the dispatch is unconditional per event.

- **GameScene update loop** drives `controller.tickCollectors` per frame via the existing instanceof-narrowed Snake Eyes block. The disable callback writes `tower._disabledRemaining = durationMs / 1000` — reusing the existing Stormcaller-stun field on Tower. No new disable mechanism added.

- **M8 star objectives wired**: star 2 = `won && collectorDefeatedAt === 7`; star 3 = star 2 conditions + `state.debt <= ctrl.getDebtAtStart()`. The controller's debt-at-start snapshot is captured in its ctor (after `tickBetweenMissions` applied the interest tick, before mission start). Lore-faithful: "Collector defeated + Debt ≤ Debt at mission start" requires either accepting a wager that paid down at least 50g OR a no-leak run + Collector bounty offsetting the +50g interest.

- **Tower-disable contract**: `CollectorDisableFn<T>` takes a typed tower reference + duration. Generic over the minimal `TickCollectorsTower` interface so the controller stays unit-testable without a real Tower. Caller (GameScene) supplies the live Tower; the callback writes `_disabledRemaining` directly.

Tests: 8 new on `SnakeEyesMissionController.test.ts` covering tickCollectors lazy-create + ignore-non-collectors + disable-on-cooldown; `onCollectorMaybeKilled` marks state + removes from map; `onCollectorMaybeReached` removes without marking; `wasCollectorDefeatedThisMission` reflects state; `getDebtAtStart` snapshot stability. All 1313 tests pass.

What still doesn't work (next backlog items):
- **M10 Counterfactual** — still throws `final_unimplemented`. Three-setpiece controller + Mirror Lane paired grid not built.
- **M10 `EpilogueComposer` rendering** — deferred until M10 launches.

### Snake Eyes Phase 3 — mid-mission Wager effects actually fire now

The `WagerEffectHandler` interface had impls for all 12 Pactbook cards (Coin Flip's RNG roll, House Cut's kill-gold tax, Markers' Siphon-only trait, Hot Streak's wave-clear counter, Inverted Stakes' paydown multiplier, etc.) but nothing in `GameScene` ever called the hooks. Accepted wagers updated the cross-mission tally + applied a flat-tier paydown, but during gameplay they were cosmetic — no gold modification, no trait injection, no on-wave-cleared logic, no paydown scaling.

This commit wires every hook in the interface:

- **`onMissionStart(ctx)`** — runs once when `GameScene.create` finishes the runtime install (Snake Eyes only). Applies `goldDelta` via `EconomyManager.addGold`, `debtDelta` via `applyDebtDelta`, and merges `flags` into the controller's mission flag bag.
- **`modifyCreepKillGold(ctx, base)`** — `StandardDeathHandler` ctor now accepts an optional `goldTransform: (base) => number` that runs after the mission killGoldMult. Snake Eyes passes a transform that delegates to `controller.modifyCreepKillGold` (which forwards to the handler). House Cut's "-10% +1g" now actually reduces gold per kill; future tier-2 wagers that modify gold-per-kill plug in for free.
- **`getTraitsForTower(towerTypeId)`** — `GameScene` listens to `towerPlaced` for Snake Eyes missions and pushes wager-supplied traits onto the live `Tower` instance via `TowerManager.getTowerAt`. Markers' `void_markers_siphon` trait now reaches the Siphon tower; future per-tower wagers compose without GameScene edits.
- **`onWaveCleared(ctx, leaked, flags)`** — the gameplay aspect's `onWaveStarted` / `onWaveCleared` callbacks dispatch to `controller.onWaveStartedHook` / `onWaveClearedHook`. The controller snapshots leak count at wave start and derives the `leaked` boolean from the delta, then forwards to the handler. Hot Streak's streak counter now updates per wave; the handler's returned flag bag is persisted on the controller.
- **`getPaydownMultiplier(result)`** — `resolveWagerAtMissionEnd` now reads the handler's multiplier. Inverted Stakes' "2× on perfect-run, 0 on any leak" actually applies — a perfect T3 win pays down 500g instead of the flat 250g, a leaked T3 win pays down 0g instead of 250g.

`SnakeEyesMissionController` grew the dispatch infrastructure: `getWagerHandler` / `getWagerContext` / `getFlags` / `setFlag(s)` / `modifyCreepKillGold` / `getTraitsForTower` / `onWaveStartedHook` / `onWaveClearedHook` / `applyMissionStartEffects(economy)`. The mission flag bag (typed `WagerMissionFlags`) and per-wave leak snapshot live on the controller — no new module globals (ADR-0003 holds).

GameScene's instanceof-narrowed Snake Eyes wiring sits next to the existing `_campaignRuntime` aspect install block. The narrowing pattern matches ADR-0003's recommendation for scene-side dispatch that needs scene-specific handles (EconomyManager + TowerManager here).

Tests: 12 new on `SnakeEyesMissionController.test.ts` covering no-op when no wager / no-op when handler doesn't implement / dispatch when handler does (House Cut + Markers + Sleeve Card + Coin Flip + Inverted Stakes); `applyMissionStartEffects` idempotence + goldDelta + flag merge; per-wave hook firing without throw; paydown multiplier scaling (Inverted Stakes 2× perfect, 0× leaked). All 1305 tests pass.

### Architecture catch-up: ADR-0003 + ADR-0002 schedule + UISurface migration (B1)

Architecture-review pass against the campaign-aspects PRD surfaced three plan-vs-reality gaps. All three closed in this batch:

- **ADR-0003 (new)** documents the per-campaign Mission Controller pattern + the cross-DOM access pattern established by Pass 2.5. Locks in: every campaign's per-mission runtime state lives in a `<Campaign>MissionController` class implementing `LifecycleAspect`; module globals for runtime state are forbidden; DOM consumers reach the controller via `MissionRunner.getCurrentRuntime()` + `instanceof` narrowing in a typed `getActive<Campaign>Controller()` accessor. Pattern is mandatory for new campaigns, not retroactive for the existing four. Includes naming convention, testing guidance, and a constraint that future aspect types must be behaviour interfaces, not state containers.

- **ADR-0002 schedule** — promotes the open TODO into a concrete trigger. The `WorldMutator` god-object regression (three campaign-specific install methods) gets refactored as commit #1 of the campaign-#5 design PR, BEFORE any new install method exists. Two-deferral hard stop: campaign #5 can defer the fix only with an explicit ADR-0004 + reviewer sign-off; campaign #6 cannot start without the fix shipping. Status line tracks the next review.

- **UISurface migration (B1 carry-through)** — completes the original PRD Phase F deliverable that got skipped. `CampaignStatePanelRegistry.ts` and its two side-effect imports in `main.ts` are deleted; Greenward and Snake Eyes lobby panels now live on each extension's `ui.panels` field (the typed channel that already existed in `UISurfaceAspect` since Phase A). `CampaignLobbyScreen` reads `campaign.ui?.panels` and renders each, passing the extension's current `missionState.read()` (or `initialState` as fallback) as the state arg. Existing panels ignore the state — they still read via module-level getters — but the typed pipe is there for future panels that want pure state-as-props. Pattern fragmentation closed: per-campaign lobby UI flows through one channel, not two.

### Pre-merge review fixes: ADR-0002 + Snake Eyes smoke e2e

Self-review pass against the campaign-aspects PR flagged three pre-merge items:

- **ADR-0002 `docs/adr/0002-deferred-worldmutator-god-object.md`** — promotes the TODO comment at `types.ts:399` into a proper architectural decision record. Documents the three campaign-specific install methods (`installMechSabotage`, `installArcaneFinale`, `installGreenwardRules`) that reintroduce the god-object pattern ADR-0001 was supposed to retire, captures the two resolution paths (generic dispatcher OR narrow primitive composition), and locks in the hard constraint that campaign #5 must NOT add a fourth `install<CampaignName><Verb>` method without one of the resolution paths shipping first. The code comment at `types.ts:399` now points at the ADR instead of carrying its own TODO.

- **Snake Eyes smoke e2e `e2e/snake-eyes-smoke.spec.ts`** — closes the integration-coverage gap on the three Snake Eyes wiring passes. Four tests: M1 launches with a 3-wager Pactbook + starting Debt 800g; accepting flips Pactbook.isResolved and records acceptedId; declining all three applies the +20g penalty; `getSnakeEyesStatus` returns null inside a non-void mission (instanceof narrowing works as designed). Pairs with three new testHook helpers — `getSnakeEyesStatus`, `acceptSnakeEyesWager`, `declineSnakeEyesWagers` — that read through `getActiveSnakeEyesController()` (typed, no module globals).

### Snake Eyes — architectural refactor (Pass 2.5) — restore aspect-pattern symmetry with Greenward

Architectural review of Passes 1 + 2 surfaced four smells that an architectural-review session pinned down:

- The new `ActiveMissionPactbook` was a module-singleton — typed but global-mutable, reintroducing exactly the god-object pattern ADR-0001's aspect refactor was designed to retire.
- `snakeEyesMissionStateAspect.applyDynamicOverrides` ran side effects (`applyMissionStart`) on a hook the interface documents as pure entry transformation. Set a "you can side-effect any aspect hook" precedent that defeats the narrow-typed-interface design.
- The module-level `_missionLeakCount` shared state between the per-mission gameplay aspect and the per-campaign missionState aspect via untyped globals. Test isolation hazard, orphan-on-error hazard, single-process assumption baked in.
- Snake Eyes ended up implementing all of the above DIFFERENTLY from Greenward, which owns its per-mission state in a `GreenwardMissionController` class that IS the Lifecycle aspect. Two patterns is worse than one.

This commit fixes all four by aligning Snake Eyes to Greenward's shape, and improves the shared aspect interface so both campaigns can use the cleaner pattern:

**Aspect interface change.** `MissionStateAspect.tickBetweenMissions(state, entry)` now accepts the upcoming `MissionEntry`. The earlier "we can't know entry.idx in tickBetweenMissions" justification for the side-effect-in-applyDynamicOverrides was real but the right fix was the interface, not the abuse. Greenward's regen ignores the new parameter (still mission-agnostic) so the change is backwards-compatible.

**New `MissionRunner.getCurrentRuntime()` accessor.** Returns the active `RuntimeAspects` bundle. Single typed pipe for DOM-land consumers (`LoadingScreen`) to reach the live aspect instances without module-global access. Cleared automatically with `this.active` on finalize/abort.

**New `SnakeEyesMissionController` class.** Implements `LifecycleAspect`. Owns the active `Pactbook` (eagerly constructed + drawn in ctor), the per-mission leak counter, and wager resolution. `buildRuntime` returns it as the `lifecycle` aspect, so the same `_campaignRuntime.lifecycle.shutdown()` GameScene already invokes will tear it down on scene end — no orphan window.

**New `getActiveSnakeEyesController()` typed accessor.** Reads `MissionRunner.getCurrentRuntime()` and narrows `.lifecycle` via `instanceof SnakeEyesMissionController`. Consumed by `LoadingScreen`. Three properties: typed at the consumption site; honest about the cast (instanceof, not `as`); returns null cleanly if the current mission is a different campaign or none is active.

**`snakeEyesMissionStateAspect` simplified.** `applyDynamicOverrides` is now a pure pass-through. `tickBetweenMissions(state, entry)` does the interest tick (was previously misplaced in `applyDynamicOverrides`). `applyMissionResult` delegates leak-surcharge and wager-resolution to the controller via the typed accessor — module-level `_missionLeakCount` deleted. Pattern now mirrors `greenwardMissionStateAspect` exactly.

**Deletes.** `ActiveMissionPactbook.ts` + its test file (folded into the controller). Net diff: +218 / -480.

Pattern symmetry table (both campaigns):

| Concern | Greenward | Snake Eyes (now) |
|---|---|---|
| `applyDynamicOverrides` | pure pass-through | pure pass-through |
| Per-mission runtime state | `GreenwardMissionController` (Lifecycle) | `SnakeEyesMissionController` (Lifecycle) |
| Cross-aspect communication | through controller methods | through controller methods |
| `tickBetweenMissions` | pure transform | pure transform |
| DOM-land access pattern | (n/a — no pre-mission UI yet) | `getActive<X>Controller()` via MissionRunner |

Tests: all 1293 passing (no regressions). New `SnakeEyesMissionController` test file covers construction (draws 3 cards), leak counter recording + consumption, wager resolution returning the accepted Wager + applying win-paydown on victory + skipping on loss, and the typed accessor narrowing correctly (returns the controller for Snake Eyes, null for other campaigns, null when no mission is active).

## 2026-05-22

### Snake Eyes — render PactbookPanel before each mission (the 3 wager cards actually appear now)

Follow-up to the same-day DebtTracker wiring commit. The 3-card PactbookPanel was already implemented and tested but lived as orphaned code — no scene rendered it. This commit threads it into the pre-mission `LoadingScreen` so the player actually sees the wagers and can accept one or decline all.

New `ActiveMissionPactbook` module is a single-instance bridge between the DOM-side `PactbookPanel` and the scene-side gameplay aspects. Snake Eyes' `buildRuntime` now calls `beginMissionPactbook()` at mission launch (which constructs a new `Pactbook`, draws 3 cards from the deck weighted by the Dealer's threshold table, and stores the instance). `LoadingScreen` reads `getMissionPactbook()` when `campaignFactionId === 'void'`, renders the panel inline above the Begin button, and gates the Begin button on the player resolving the panel. The accepted Wager survives in module state across the loading → gameplay transition so future commits can wire `WagerEffectHandler` hooks (gold modifier, on-wave-cleared, paydown multiplier) into GameScene.

At mission end, `snakeEyesMissionStateAspect.applyMissionResult` calls `resolveActiveWagerAtMissionEnd(result)`. For accepted Wagers this:
- Updates the cross-mission Pactbook tally (succeeded / failed counters that `VoidStatePanel` displays)
- Applies base win-paydown on victory (`PAYDOWN_BASE + PAYDOWN_PER_DIVERGENCE × wager.tier`), reducing Debt by 150g for a Tier 1, 200g for Tier 2, 250g for Tier 3 — first meaningful Debt paydown the player can earn.
- Clears state so the next mission starts fresh.

Threading added a new `campaignFactionId` field on `LoadingData` / `LoadingScreen` props — distinct from `faction` (which is the player's faction). For Snake Eyes both happen to be `'void'` but the distinction matters for future campaigns where the player may play a different faction than the campaign's defender.

What still doesn't work (next follow-ups):
- **Mid-mission wager effects.** The `WagerEffectHandler` registry has handlers for all 12 cards (gold delta, debt delta, trait injection, kill-gold modifier, on-wave-cleared streak logic, paydown multiplier). None are read at runtime — that's a separate GameScene integration. Currently a wager is purely cosmetic during gameplay; only the tally + base paydown apply.
- **The Collector (M8) boss.** `CollectorBehavior` exists but isn't instantiated anywhere.
- **M10 Counterfactual.** `buildRuntime` still throws on `final_unimplemented`.
- **`SnakeEyesEndingPanel`** for M10 win. Deferred until M10 is launchable.

Tests: 12 new for `ActiveMissionPactbook` covering Pactbook lifecycle (begin / replace-on-retry / decline / accept), `resolveActiveWagerAtMissionEnd` returning the accepted wager, win-paydown applying only on victory, tally counter updates, and decline penalty. Combined with the 10 from Pass 1 and the prior 287 voidc/ tests: 1293 total passing.

### Snake Eyes — wire DebtTracker into the mission lifecycle (the 800g actually moves now)

Integration audit of the four shipped campaigns surfaced that Snake Eyes was the only campaign whose `buildRuntime` returned `{}` for every mission — meaning none of its bespoke systems (Pactbook, DebtTracker, EpilogueComposer, CollectorBehavior) were actually invoked at runtime. The starting 800g Debt that `VoidStatePanel` rendered in the campaign lobby never changed across missions, because nobody was calling `applyMissionStart` / `applyLeaks` / `applyDeclinePenalty`. The mutator functions were tested and stable; they just had no caller.

Also surfaced: the file `src/data/campaigns/snake-eyes.ts` declared `SnakeEyesState = Record<string, never>` while `src/systems/voidc/DebtTracker.ts` declared an unrelated typed `SnakeEyesState` interface with the real shape (debt, pactbookTally, theresStatus, …). Two types with the same name in different files, occupying the same `CampaignState` slot keyed by `'void'`. Latent foot-gun: `MissionRunner.startV2` would have read `ext.initialState = {}` as a fallback if the missionState aspect was ever absent, clobbering the persistent slot.

This commit:

- **Unifies the type.** `snake-eyes.ts` now re-exports `SnakeEyesState` from `DebtTracker.ts`. The two declarations collapse to one.
- **Builds `snakeEyesMissionStateAspect`** that calls `applyMissionStart(entry.idx)` in `applyDynamicOverrides` (interest tick at every mission start) and `applyLeaks(missionLeakCount)` in `applyMissionResult` (leak surcharge at mission end). Pattern mirrors `greenwardMissionStateAspect`.
- **Adds a per-mission gameplay aspect** via `buildRuntime` that listens to `onCreepReached` and increments a module-level leak counter consumed by `applyMissionResult`. The counter is the accurate leak-count source — `result.livesStart - result.livesRemaining` would over-charge for boss leaks (5 lives each = 1 actual leak in the surcharge model).
- **Sets `initialState: DEFAULT_SNAKE_EYES_STATE`** so the fallback path inside `MissionRunner.startV2` writes the right shape if the missionState aspect were ever stripped.
- **Tests:** 10 new unit tests covering interest accumulation across missions, leak surcharge via counter, fallback to livesLost when the counter is empty, and counter reset between missions. All passing.

What still doesn't work (deferred to follow-up commits): the 3-card `PactbookPanel` UI is implemented but never rendered, the `SnakeEyesEndingPanel` post-M10 panel is implemented but never rendered, the `CollectorBehavior` for M8 isn't instantiated, and the M10 Counterfactual three-setpiece controller is unimplemented (intentional — `buildRuntime` throws on `final_unimplemented`).

## 2026-05-21

### Mech campaign — custom wave scripts for M3, M7, M10 (bespoke creep coverage)

Three mech missions were using default wave generation and spawning generic mechanical-faction creeps (`standard` / `fast` / `armored` / `swarm`) instead of the bespoke `mech_*` campaign art. Audit found:

- **M3 The Cipher** — lore promises "an armored convoy bound for the foundries," player fought generic mechs.
- **M7 Rationed Mana** — neutral lore, but visual identity broke mid-act.
- **M10 The Overthrow** — finale lore promises "every surviving walker and pilot in the region converges on the factory district to defend him," player fought generic standard/fast/armored mechs and never saw a single flagship or ace pilot. Worst miss in the campaign and it was the finale.

Added three new wave-script builders in `MechWaveScripts.ts`:

- **`buildArmoredConvoy`** (M3, 10 waves) — scouts open as forward outriders → skiffs screen the air → `mech_armored_walker` becomes the convoy body from wave 3 → wave 10 boss plays as the convoy lead arriving in force (8 armored + 4 light + 5 skiff). Light walkers join mid-script so the convoy reads as a full column rather than just heavy units.
- **`buildRationedSiege`** (M7, 15 waves) — Iron Cascade tempo but lighter counts than M2/M4, since the player has half gold + a 6-tower cap and the restriction is the challenge. Scouts open, light walkers form the body, armored frames join mid-campaign, skiffs harass island chokepoints. No ace/flagship — those are reserved for M5 and M9.
- **`buildThroneSiege`** (M10, 999 waves) — endless throne-siege generator that delivers the lore's promised convergence. Light + armored walkers as the backbone, skiff air harass every wave, scout probes on odd waves, `mech_ace_pilot` interludes every 5th wave (Voss's surviving aces), `mech_flagship_walker` capstones every 8th wave (M5's named flagships reappearing as throne defenders). HP scales steadily so the 999-wave tail stays meaningful past wave 50; counts cap at 8-12 per type so late waves stay readable. Win condition unchanged (throne-down, not survival).

### Mech campaign — fix bespoke walker / scout / skiff sprites being silently overridden

`createCreepAnimations` in `CreepSpriteManager.ts` registered the faction-sheet animations *before* the campaign-bespoke ones. For every mech campaign creep id (`mech_scout`, `mech_skiff`, `mech_light_walker`, `mech_armored_walker`, `mech_flagship_walker`, `mech_ace_pilot`), the faction loop iterated over `CREEP_TYPE_TO_COL`'s fallback aliases first and claimed the anim key `creep_mechanical_<id>_walk` with the faction sheet. The subsequent `registerCampaignAnims` call hit its own `if (!scene.anims.exists(walkKey))` guard, no-opped, and the bespoke art never reached the screen.

In-game flow: `createCreepSprite` correctly resolved to the campaign sheet and built the sprite from the bespoke frame, but `sprite.play(walkKey)` immediately swapped the texture back to the faction sheet at the aliased fallback column. Net effect: every mech campaign creep rendered as its faction-sheet fallback shape — `mech_light_walker` as the standard mech, `mech_scout` as the fast mech, `mech_armored_walker` as the armored mech, etc. — even though the bespoke tripod walker / siege walker / scout / skiff / flagship / ace-pilot pixels were sitting in `mech_campaign_creeps.png` the whole time.

Fixed by reordering `createCreepAnimations` so campaign animations register first. The faction loop's `if (!scene.anims.exists)` guard now skips the aliased mech_* keys when the campaign sheet is present, and the aliases revert to their intended role of cold-start fallback (used only if the campaign sheet failed to load).

### Mech M6 — rebalance walker presence

`buildRailYardAssault` (M6 First Light) was spawning walkers so sparsely that the bespoke walker art on `mech_campaign_creeps` cols 2 and 3 barely got screen time. Old script gated `mech_light_walker` to wave ≥4 and `mech_armored_walker` to wave ≥10, with peak counts of 6 and 3 against 10 scouts + 12 skiffs — walkers were ~23% of the wave budget across the mission.

Rewired the composition so walkers carry the rail-yard visual story: light walkers spawn from wave 1 with `2 + floor(i/2)` count (peak 12), armored walkers join from wave 5 with `1 + floor((i-5)/3)` (peak 6). Scouts/skiffs reduced to perimeter/air-screen role. Walkers now sit at ~48% of total creeps with light walkers dominating mid-to-late waves, matching the "rail yard mobilizing — frames rolling off the assembly line" narrative.

### Campaign-as-Aspect-Modules refactor

Three-week, 23-commit refactor of the campaign system from a flat `MissionOverrides` god-object schema into composable per-campaign `CampaignExtension` modules with six narrow aspect interfaces. The before-state had 30+ fields on `MissionOverrides`, ~half of them campaign-specific (`finaleRules` / `sabotageRules` / `greenwardRules` / `suppressionPylons` / attacker knobs / coop knobs), `MissionRunner.start` threading 25 of those fields field-by-field into `UIBridge.startScene`, and `GameScene.init` branching on each `*Rules` field to instantiate per-campaign controllers. Adding any new campaign-specific mechanic required edits across `CampaignDef.ts`, `MissionRunner.ts`, and `GameScene.ts` in lockstep.

The grill session that drove the design lives in `docs/campaign-aspects-refactor-prd.md`; the architectural decision + rejected alternatives are in `docs/adr/0001-campaigns-as-aspect-modules.md`; the glossary is `CONTEXT.md`.

After the refactor:
- Each campaign is a single module (`src/data/campaigns/<faction>.ts`) exposing a typed `CampaignExtension<TState, TCfg>`. `TState` is the campaign's cross-mission persistent state (`{}` for Mech / Arcane, `GreenwardState` for Greenward); `TCfg` is the per-mission payload (`MechMissionCfg` is a discriminated union of `'plain' | 'pylons' | 'sabotage'`).
- Six aspect interfaces, each consumed by exactly one engine subsystem:
  - **Setup** — one-shot world mutation through `WorldMutator` helpers
  - **Lifecycle** — per-frame `update` + `shutdown`
  - **Gameplay** — auto-subscribed event handlers via `EventBusBridge`
  - **Intercept** — consume player input before defaults (Mech pylon channel)
  - **MissionState** — cross-mission state lifecycle (Greenward reserves regen, runs in `MissionRunner.startV2` before scene init via `tickBetweenMissions`)
  - **UISurface** — campaign-specific panels + parametric story + epilogue
- `MissionRunner.start` collapsed from 100 lines to 6 — a registry lookup that redirects to `startV2`. The 25-field `UIBridge.startScene` passthrough is gone.
- `MissionRunner.finalize` now feeds `MissionStateAspect.applyMissionResult` cleanly; the legacy `mission.stateUpdater` v1 hook is gone.
- `GameScene.init` lost the four `if (this._missionXxxRules) { ... }` dispatch branches + the runtime `throw new Error('Mission has both finaleRules and sabotageRules')` — the discriminated cfg payload makes mutual exclusion structural.
- The 17-entry `MissionArchetype` runtime registry collapsed to a 16-entry display lookup (`ArchetypeLabels.ts`); the runtime info (baseMode, defaults, stub flag) moved onto `MissionEntry` itself (`core.mode`, `unlaunchable`).
- Snake Eyes M10 (Counterfactual's Mirror) stays unlaunchable via a `kind: 'final_unimplemented'` cfg discriminator that throws in `buildRuntime` — failure surfaces at mission start instead of silently in gameplay.

Phase breakdown:
- **A** — Type foundation (`types.ts`, `CampaignRegistry.ts`)
- **B** — Engine plumbing (`WorldMutator`, `EventBusBridge`, GameScene capture/dispatch/teardown)
- **C** — Mech port + cutover (5 sub-commits: scaffold → pylons aspect → sabotage skeleton → host methods + intercept → routing flip)
- **D** — Arcane, Greenward, Snake Eyes ports (D0 wires `MissionStateAspect`, D1/D2/D3 port each campaign)
- **E** — Legacy cleanup (`_missionXxxRules` fields + dispatch branches + `MissionRunner.start` body + the runtime mutex throw + the `unknown as` cast)
- **F** — Schema deletion (legacy data files + tests + `CampaignDef.ts` + `MissionArchetypes.ts` + `data/campaigns/index.ts`; rename `*-v2.ts` → canonical names; CHANGELOG/README updates)

Validation across the refactor:
- vitest: 1270/1270 pass post-cleanup (was 1329 pre-refactor; the delta is dropped legacy + parity tests, plus new aspect tests)
- Playwright e2e: M10 Overthrow + Greenward smoke pass on desktop + mobile across every phase
- Two checkpoint reviews (Phase C, Phase D) each surfaced ~5 High/Medium concerns that landed as follow-up commits before moving on

Branch: `ah/refactor/campaign-aspects`.

## 2026-05-18 (continued)

### Iron Cascade (Mech) narrative-gameplay buildout

User-flagged: "Mech campaign has some cool narrative things that don't materialize into gameplay, ie talking about the walkers and how the engineer can take them down, just 5 easy normal waves spawn for that mission and it feels very disjointed." The campaign's narrative referenced specific enemy types (walkers, scouts, the Ace pilot, flagship walkers with vent-armor) but the wave content was generic — zero Mech-specific creep types existed and every mission ran the default wave generator.

This buildout fixes the disjoint end-to-end across 6 commits:

- **Six new mech_* creep variants** (CreepTypes.ts): Scout Rider (fast/fragile), Skiff (light/grouped), Light Walker (medium-armored standard), Armored Walker (heavy/slow), Flagship Walker (boss with vent-armor trait), The Ace (named M9 boss with shield).
- **mech_pylon_vent_armor trait** — M5 flagship walker takes 60% bonus damage while any Suppression Pylon is channel-muted. Bridges the creep-damage trait pipeline (no scene context) to the active SuppressionManager via a module-level singleton (`ActiveSuppressionManager`) that GameScene sets on Mech-mission init + clears on shutdown.
- **M5 Iron Convoy** (the marquee fix) — custom 5-wave script with escalating flagship-walker bosses + escort. Each flagship carries the vent-armor trait; the 2 Pylons gate the damage windows. Cold-open wave 1 is a single flagship alone (learn the mechanic), wave 5 layers 1 flagship + 3 armored + 6 skiffs.
- **M9 The Ace** — 5-phase duel against the named Ace pilot with escalating walker support. Wave 1: Ace alone. Waves 2-5 add light + armored walker squadrons. hpScale ramps 90 → 175 so the Ace stays credible as the Engineer hero levels up.
- **M1, M2, M4, M6** lighter wave-script alignment (`MechWaveScripts.ts`):
  - M1 Listening Post: scouts open, walkers join mid (matches "fast riders and light walkers").
  - M2 The Pass: 15-wave column composition through canyon Pylons (scouts → skiffs → walkers → armored).
  - M4 Spire Falls: walker-heavy 15 waves on base_defense (matches "walkers press from every approach").
  - M6 First Light: 20-wave rail-yard assault with tightening spawn intervals.

Architecture: builder functions in `MechWaveScripts.ts` keep mechanical.ts readable. M5 + M9 wave scripts stay inline (marquee missions worth reading top-to-bottom). M3 (Cipher heist), M7 (Rationed Mana frugal), M8 (Saboteur attacker), M10 (Overthrow finale) had narrative-gameplay alignment already — left untouched.

**Test count.** 1232 → 1251 across 24 new tests in MechCreeps.test.ts, ActiveSuppressionManager.test.ts, mechanical.test.ts.

### Campaign #4 — Snake Eyes (Void)

The fourth campaign — the Void faction's "Snake Eyes" — shipped end-to-end through a 22-commit phased plan plus follow-up PRs for bespoke maps, illustrated Wager card faces, and the M10 paired-grid e2e (per the plan doc split). Design + writer-reviewed prose locked in `docs/snake-eyes-campaign-plan.md`.

**POV.** Ardax — a degenerate gambler who owes the House more than the House can collect. Stable cocky tone throughout; first-person past-tense narration, noir antihero register. **Antagonist face:** **The Counterfactual** — the version of Ardax who took the safe bet twenty years ago. Escalates across M2 (silhouette) → M4 (mirror tower) → M7 (Mirror Walker creep variant) → M10 (boss). **Persistent named character:** **Theris**, Ardax's partner gambler — rides with him M1-M5, cashes out at M6 with a note ("I cashed out, Ardax. You should too."), appears on the Counterfactual's side at M10. **Destination:** the **Counterfactual's Mirror** — a paired-grid M10 setpiece where Ardax sits across from himself.

**Two campaign-unique systems shipped:**

- **The Pactbook** (signature) — pre-mission 12-card deck draw. Each mission the Dealer deals 3 Wagers (tier-weighted per mission); Ardax picks 1 or declines all (+20g Debt). 12 cards across 3 tiers (small / medium / high-risk). Tier-1: Coin Flip, House Cut, Sleeve Card, Markers. Tier-2: Double Down, Echo Ledger, Loaded Dice, Hot Streak. Tier-3: Pact of Zeros, Inverted Stakes, Counterfactual's Cut, Mirror Wager. Wager mutators route through the bag-of-flags v2 trait pipeline — zero edits to `Tower.ts`. Campaign-wide tally persisted; M10 epilogue reads dominant tier.

- **Debt × Divergence** (supporting) — persistent campaign pressure. Ardax starts owing the House 800g. Per-mission interest +50g (one-shot-cancellable by defeating M8's Collector), leak surcharge +5g/leak, decline penalty +20g. Win paydown = base 100g + (50 × Divergence) g — Divergence is the per-mission risk-tally from accepted Wagers (0-10 clamped, +1/+2/+3 per accepted tier). Defer paying down → late-mission **Dealer Actions** geometrically escalate (≥1000g bounty wave; ≥1300g random tower repossession; ≥1600g one Wager slot voided; ≥2000g two slots voided + extra bounty). The pressure curve makes the campaign winnable for an aggressive risk-taker and crushing for a cashout-and-decline player.

**The Counterfactual** spawns through `CounterfactualSpawner` (silhouette / mirror tower / Mirror Walker creep — three escalating beats keyed on mission idx). The M10 boss runs through `CounterfactualMirrorController` — a three-setpiece state machine (Approach → Mirror Lane paired-grid → The Table boss). Boss HP scales on lifetime Pactbook tally (clamped [2000, 12000]).

**Theris** rides via `TheresInterludes` — narrative-only, no per-tower hook. Mid-M6 overlay + post-M6 note + M10 mirror-table presence.

**Personalised M10 epilogue** — Snake Eyes' answer to Greenward's three-Nave fork. A single illustrated tableau + a 4-sentence epilogue stitched by `EpilogueComposer` from 11 writer-authored fragments across 4 axes (Debt × Divergence × Theris × Pactbook-tally) = **54 reachable text-states**. Reads as written-for-this-run.

**Card-flip end animation** — three playing-card-styled flip-reveals at 400ms / 900ms / 1400ms (ME / vs / HIM), epilogue body fades in at 1900ms. Polish move above Greenward's static reveal.

**M10 setpiece 2 — Mirror Lane** — paired-grid mechanic via `MirrorLaneController`. Player + Counterfactual each clear their own waves; first to laneLength wins. Player's lifetime Divergence biases pressure coefficients (high Divergence → harsher player grid, lighter Counterfactual grid — recklessness costs you in the rematch). Same controller backs the tier-3 Mirror Wager card on regular missions (no Divergence bias there).

**Test count.** ~150 new tests across `src/systems/voidc/` + `src/ui/campaign/` + `src/ui/screens/`. 1082 → 1169 across the campaign build. All green.

**Files.** `docs/snake-eyes-campaign-plan.md`; `src/data/campaigns/snake-eyes.ts` (+test); `src/data/campaigns/texts/snake-eyes.texts.ts`; `src/data/campaigns/CampaignDef.ts` (+ `final_void` archetype id); `src/data/campaigns/MissionArchetypes.ts` (+ `final_void` registration); `src/data/campaigns/index.ts` (registration); `src/data/CreepTypes.ts` (+ `void_collector` boss creep); `src/systems/voidc/{DebtTracker,DivergenceTracker,Pactbook,WagerEffects,DealerActions,CounterfactualSpawner,TheresInterludes,CollectorBehavior,MirrorLaneController,CounterfactualMirrorController,EpilogueComposer}.ts` (+ tests for each); `src/systems/voidc/wagers/{tier1,tier2,tier3,index}.ts` (+ tests); `src/ui/campaign/{VoidStatePanel,PactbookPanel}.tsx` (+ tests); `src/ui/screens/SnakeEyesEndingPanel.tsx` (+ tests); `src/main.ts` (side-effect registrations).

### Campaign #3 — The Greenward

The third campaign — the Nature faction's "The Greenward" — shipped end-to-end across four phases (22-commit core plan + three follow-up PRs for named characters, bespoke maps, and the M10 endings UI). Design + writer-reviewed prose locked in `docs/greenward-campaign-plan.md`.

**POV.** Marra Greenward — the Druid who argued against the pact to spread the Wildwood south, lost the vote, and is now bound to execute it. **Antagonists:** the Inheritors — things that moved into empty thrones. **Recurring figure:** the Heron of Eadwin, escalating across M3 / M6 / M8 / M10. **Destination:** Caer Lythen, the Sun-Cathedral.

**Two campaign-unique systems shipped:**

- **Consecration Modes** (signature) — per-mission ruin tiles claimed in one of three modes. Ceremony (place a Blossom adjacent + hold a 10s channel without it being damaged), Siege (auto-claims when bound Inheritor defenders die), Mercy (claims when defenders die provided the bound Watcher took no damage). 4-adjacency Blossom detection, idempotent damage tracking, snapshot API the UI + e2e read. Lives in `ConsecrationManager` + `MercyWatcherTracker`. 29 tests.

- **Wildwood Reserves** (supporting) — campaign-wide persistent resource. Starts at 100. Per-mission regen of +10 applied at the start of each mission *after* the first. Hard cap at 95 once any spending occurs ("the Wildwood never fully recovers" — the campaign's mechanical thesis). Stored under `PlayerProfile.campaignState['nature']` via the existing `CampaignState` plumbing.

**Caer Wenna tower-grief beat.** The player's first Elder Treant placed in M1-M6 binds to a persistent "Caer Wenna" slot. In M7 and M8 specifically she refuses re-placement — "the grove cannot spare her again." From M9 onward the refusal lifts; new Elders are just Elders. M8's intro acknowledges her loss: *"The eastern slope where Wenna stood is quiet now."*

**Mode-lean tally.** Each mission's claims feed `ModeLeanTracker`. ≥3 Ceremony claims unlocks the Ceremony path at the M10 Nave; ≥3 Mercy claims unlocks the Mercy path; otherwise the Nave falls back to Siege. Both can be unlocked at once. Surfaced in the **GreenwardStatePanel** (registered with `CampaignStatePanelRegistry`) — the lobby's faction-state slot, populated for the first time by any campaign in this codebase.

**Heron of Eadwin** spritesheet (4 frames: silhouette / watching / walking / kneeling) bakes via `greenward_campaign_sprites.tsx` and `scripts/render_greenward_campaign_sprites.ts`. `HeronSpawner` state machine picks the right frame per mission idx + (at M10) mode-lean.

**Inheritor creep variants** (6) added to `CREEP_TYPES`: Road-Walker (slow baseline), Den-Walker (lurker), Messenger (fast/fragile), River-Crawler (water-only), Civilian (zero gold, no difficulty scaling — constraint, not threat), Wedding-Stone (slow, heavy-armored).

**Named characters shipped** (PR #75): the M8 bosses Knight + Herald arrive via the boss-rush wave-script and flip typed `BossKillFlag` entries on death; the Watchers — Old Woman (M3), Cethric (M4), Stone Bride (M7), Child (M8) — instantiate via a unified `spawnGreenwardNamed` pipeline. Stationary Watchers spawn at fixed cells with a single-point path; the Stone Bride mingles into the wedding-stone livery wave and the controller's per-frame resolver binds the first matching typeId. The named-spawn registry is a discriminated union (`watcher_at_cell` | `watcher_in_wave`) so the compiler enforces variant contracts and future campaigns reuse the dispatcher without modification.

**`GreenwardMissionController`** is the per-mission orchestrator that wires Consecration + Mercy + ModeLean writeback through `MissionResult.custom`. `GameScene` + `MissionRunner` thread `missionGreenwardRules` from each mission def through scene init, ticks the controller each frame, and writes the typed custom payload at game-end alongside the existing finale / sabotage / counterspell counters.

**All 10 missions' Consecration ruin specs wired** (M1-M10). Mode distribution: Ceremony 7, Siege 7, Mercy 5 — matching the writer-reviewed plan exactly. M10 (Caer Lythen) gets three setpiece ruins (Courtyard / Nave / Throne); the runtime three-setpiece state machine drives the finale.

**Bespoke maps for every mission** (PR #77). M1-M10 each ship a hand-authored JSON layout in `src/data/maps/greenward/` instead of procedural fallbacks — entries/exits, ruin cell coords, and terrain themes per the writer's mission notes. Pathfind invariants enforced by `greenward-maps.test.ts`: every entry reaches at least one exit and every exit is reachable from at least one entry (catches dead-letter regressions a single-pair check would miss).

**M10 endings UI** (PR #76). The three writer-locked outro tableaux in `greenward_endings.png` get framed end-card scenes wired to the three Nave paths (Ceremony / Mercy / Siege). Playwright spec covers force-claiming each setpiece (`courtyard → nave → throne → complete`) with `waitForFunction`-backed polling so the assertion fires the moment the finale state advances rather than on a fixed timeout.

**Status: shipped.** The campaign boots M1-M9 through Consecration / Reserves / Caer Wenna / ModeLean; M10 runs the three-setpiece state machine with Nave gating by campaign mode-lean (or Reserves-zero narrowing to Siege); each of the three M10 endings has its illustrated tableau frame + a writer-locked outro paragraph in `GREENWARD_M10_ENDINGS`. Playwright smoke (`e2e/greenward-smoke.spec.ts`) covers M1 ruin shape + M10 setpiece bootup; `e2e/greenward-m10-endings.spec.ts` covers all three Nave-path endings end-to-end.

**Test count.** 700 → 801 across new test files in `src/systems/greenward/`, `src/data/maps/`, plus creep / campaign shape tests. All green.

Files: `docs/greenward-campaign-plan.md` (committed in commit 1), `src/data/campaigns/greenward.ts` (+test), `src/data/campaigns/texts/greenward.texts.ts`, `src/data/CreepTypes.ts` (+test), `src/data/Maps.ts` (stub map ids), `src/data/campaigns/CampaignDef.ts` (`final_greenward` archetype id + `greenwardRules` field), `src/data/campaigns/MissionArchetypes.ts` (stub registration), `src/data/campaigns/index.ts`, `src/systems/greenward/{WildwoodReserves,PersistedTowerState,ConsecrationManager,MercyWatcher,ModeLeanTracker,HeronSpawner,GreenwardMissionController}.ts` (+tests for each), `src/ui/campaign/GreenwardStatePanel.tsx`, `src/main.ts` (side-effect import), `src/scenes/GameScene.ts` (+ MissionRunner.ts), `greenward_campaign_sprites.tsx` (root, per project sprite convention), `scripts/render_greenward_campaign_sprites.ts`, `public/assets/arena/{heron_of_eadwin,inheritor_base}.png`.

### Tower.ts bag-of-flags refactor (v2)

Two campaigns shipped, two campaigns' worth of mission-specific flags accreted on `Tower.ts`. Each new campaign would have piled on another 5–8 fields. This refactor extracts every mission-specific concern off the base class onto declarative traits, so campaign #3+ adds zero `Tower.ts` lines.

**Design** (in `docs/tower-bag-of-flags-v2-plan.md`): three new pipelines on `Tower` replace hard-coded forks.

1. **Damage pipeline** — `Tower.takeDamage(amount, source?)` flows through `resolveDamageVeto` → `resolveTowerDamageModifiers` → apply → `resolveOnTakeDamage` → `resolveOnKill`. Future shields, % resists, last-stand mechanics hang off these registries as trait handlers. Composable, not boolean.
2. **Render-hooks registry** — `drawTower` ends with `resolveOverlayDraw(traits, ...)`. Campaign overlays (golden ult border, conduit link arc, future hack/decrypt visuals) register as trait handlers; `drawTower` no longer knows about any specific campaign.
3. **Trait lifecycle extension** — `Trait.ts` gains `onSpawn` / `onDespawn` / `onTakeDamage` / `onKill` / `onOverlayDraw` registries paralleling the existing `onFire` / `towerUpdate` registries. Purely additive.

**What moved to traits.** Mech finale tags (`mech_generator` carrying `linkedCells`, `mech_throne`, `invulnerable`), suppression state (`suppressible` with `stress` + `seenLastFired`), Arcane finale (`arcane_ult_target`), conduit linking (`conduit_linked` with `srcX` / `srcY`). Controllers stay for orchestration but read traits instead of stamping flags on `Tower`.

**What stayed on `Tower`** (intentional, per the plan): `_disabledRemaining` (generic status, future StatusEffects target), `_expired` / `alive` (lifecycle — used by non-destructible towers too), `_lastAttackedHeroAt` (outbound retaliation, not bag-of-flags). Destructibility grouped into a single `Tower.destructible: DestructibleState | null` sub-object (hp / maxHp / lastHitAt); inbound retaliation onto `Tower.assailants: AssailantLog` (last-hit timestamps by source type, shared with `DestructibleStructure`).

**Three `(this as any)` casts in `drawTower`** that have been embarrassing since they landed are gone — replaced by typed trait state.

**Sequencing.** Seven commits, each self-contained with `npx tsc --noEmit` clean + full unit suite green + M10 e2e green after each. Test count: 626 → 645. The M10 e2e (`e2e/m10-overthrow.spec.ts`) is the integration safety net — asserts on `SabotageController.getSnapshot()` state, not flag shapes, so it caught regressions through the rewrite.

Files: `src/entities/Tower.ts`, `src/entities/Destructibility.ts` (new), `src/entities/Damageable.ts` (lifted from `systems/finale/`), `src/systems/traits/Trait.ts` (+test), `src/systems/sabotage/SabotageTraits.ts` (new), `src/systems/finale/FinaleTraits.ts` (new), `src/systems/traits/TowerTraitHandlers.ts`, `src/systems/sabotage/SabotageController.ts` (+test), `src/systems/suppression/SuppressionManager.ts` (+test), `src/systems/suppression/SuppressionRender.ts`, `src/systems/finale/FinaleController.ts`, `src/systems/finale/cpuPlacement.ts`, `src/entities/DestructibleStructure.ts`, `src/entities/Hero.ts`, `src/scenes/GameScene.ts`, `src/systems/TowerManager.ts`, `src/main.ts`, `src/entities/Tower.takeDamage.test.ts`.

### Suppression pylon-cell invariant

The pylon-on-noBuild assumption (load-bearing for the GameScene click-handler's pylon-channel intercept) moved out of GameScene's inline stamp loop into `SuppressionManager`'s constructor. Auto-converts Empty → NoBuild (preserves old behavior); warns loudly when a pylon sits on Entry/Exit/Blocked/Tower without mutating the cell type (so the bug stays visible in-game). Silently skips out-of-bounds pylons. Five new tests.

## 2026-05-17

### Mech M10 Playwright e2e coverage

Two specs in `e2e/m10-overthrow.spec.ts` lock in regression coverage for "The Overthrow" finale:

1. **Smoke** — programmatic mission launch via `MissionRunner.start('mechanical', 9)`, polls until `SabotageController` is initialised, asserts every generator is alive and the throne is invulnerable at boot. Catches "campaign launch broke" and "M10 map definition lost its generators/throne" regressions.

2. **Happy path** — drives the win-condition chain end-to-end. Force-kills each generator one at a time through the real `Damageable.takeDamage` path, asserting the throne stays invulnerable until the *last* generator dies. Then subscribes to `gameWon` via `__td_test.onceEvent`, force-kills the throne, and asserts the player profile recorded ≥1 star for M10. Includes a negative assertion that a throne kill before generators are down returns false — implicitly tests the controller's invulnerability gate.

**Runtime:** ~22s for both specs (43s wall including the shared playwright build). Under the PRD's <60s target.

**New `GameEvents`:** `mech_generator_killed`, `mech_throne_killed`, `mech_workshop_used`, `mech_raider_spawned`. Two of the four are wired now and consumed by the spec; the other two are reserved for the future workshop-UI / raider e2e specs and Analytics funnels.

**New `__td_test` hooks:** `isGameSceneActive`, `getSabotageStatus`, `forceKillSabotageTarget`, `onceEvent`, `launchCampaignMission`. Three are generic (will be reused by campaign #3+ specs); two are M10-specific.

**SabotageController gains** `getSnapshot()` (plain-object state pass-through), `forceKillTarget(kind, idx)` (e2e-only damage primitive), `onGeneratorKilled` and `onThroneKilled` callbacks (the latter fires before `onWin` so subscribers wanting the lower-level signal don't race the GameOver scene swap — asserted via `vi.fn` invocationCallOrder in the unit suite).

Design rationale in `docs/m10-e2e-prd.md`. Files: `src/systems/EventBus.ts`, `src/systems/sabotage/SabotageController.ts` (+test), `src/scenes/GameScene.ts`, `src/testHook.ts`, `e2e/fixtures.ts`, `e2e/m10-overthrow.spec.ts`, `docs/m10-e2e-prd.md`.

## 2026-05-13

### Mana Drain ↔ Suppression Pylon siphon mechanic

Mana Drains now literally attack Suppression Pylons. When a Mana Drain (`arcane_drain`) has no creep target in range, it falls back to firing siphon projectiles at the closest active pylon. Each impact applies +1 `siphon_drain` stack to the pylon; at 5 stacks the pylon mutes for 15s (same outcome as the manual click-channel). One drain solo = ~5s to channel, then 15s muted, repeat — pylons spend the majority of the match dim once you commit a 120g drain to the cluster.

**Stack model unifies both pathways.** The 2.5s manual channel now applies the full threshold (5 stacks) at completion, routing through the same `applyStacks` path. Single source of truth, no parallel state.

**Visual.** Five forge-blue dots above each pylon fill as stacks accumulate. Reads cleanly at a glance: "this pylon is 3/5 of the way to a mute." Existing 2.5s channel ring stays for manual-input feedback. No new sprite work — the standard Mana Drain projectile is the visual for siphon shots.

**M2 "The Pass" pylon density** bumped from 1 → 3 pylons spanning the top / middle / bottom corridors of `serpentine`. Player can no longer maze in a single safe corner; every corridor stalls in pulses now. Story copy updated accordingly. Other pylon missions (M5, M6, M8) unchanged.

**Arcane M3 + M4 bugfixes (bundled).** M3 *Ritual Circle* starting gold +75 (100 → 175) so the Coalition kit can field a Sniper + Frost before the wave-3 archmage. M4 *Spire Under Siege* boss-per-spawn floor capped at `min(numPaths, 4)`: the previous formula scaled bosses to match path count, which meant `base_arena`'s 32 entries turned wave-10's "1 boss" group into 32 simultaneous bosses. Cap only bites on `base_arena` (the only multi-entry map with >4 paths); all other maps unchanged.

Files: `src/entities/SuppressionPylon.ts` (siphonStacks + addStacks/resetStacks), `src/systems/suppression/SuppressionManager.ts` (`SIPHON_STACK_THRESHOLD`, `applyStacks`, `getActivePylonsInRangeOf`, manual channel routed through stacks), `src/systems/suppression/SuppressionRender.ts` (5-dot indicator), `src/entities/Tower.ts` (pylonTarget projectile field, findPylonTarget, firePylon, onProjectileHitPylon), `src/data/TowerTypes.ts` (`siphons_pylons` trait on `arcane_drain`), `src/data/campaigns/mechanical.ts` (M2 pylon density), `src/data/campaigns/arcane.ts` (M3 goldStart), `src/systems/SpawnManager.ts` (boss cap). 6 new tests, 621 total.

## 2026-05-10

### Mechanical Campaign — Iron Cascade

Second campaign shipped: 10 missions, the new `final_sabotage` archetype, a recurring Suppression Pylon antagonist mechanic, and a story arc that puts an Arcane archmage (Master Vael) against a Mech tyrant (Lord-Architect Voss) who has outlawed magic.

**Story arc.** Three acts. M1–M3 defend the Eastern Spire and recover stolen tomes. M4 *Spire Falls* — the inciting loss; the spire is overrun and Vael flees east with the codex. M5–M7 pursue Voss's column on rationed reserves. M8–M10 strike into his industrial heart: a saboteur attacker mission, a Hero Duel against his Ace, and the throne overthrow.

**Suppression Pylons** — Voss's recurring anti-arcane device. Pre-placed on the map, cannot be destroyed in M1–M9, project a Chebyshev tile radius that suppresses player towers inside it: every shot accumulates 1 stress; at 5 stress the tower stalls for 3s via the existing `_disabledRemaining` channel. Player counter: click the pylon to start a 2.5s channel that mutes it for 15s. Pylons appear on M2 (the canyon bottleneck), M5 (Iron Convoy boss-route), M6 (First Light speedrun gates), and M8 (Voss's assembly-line gates).

**M10 The Overthrow** — new `final_sabotage` archetype. The player no longer builds Mana Drains and summons a hero (that's M10 Arcane); instead, a pre-placed **Workshop** trains **Raider** units on a gold + cooldown gate. Three global upgrade tiers per axis (Plate / Edge / Tread, 600 / 1200 / 1800g each); upgrades stamp on Raiders at *build time only* — already-alive Raiders keep what they were born with, so spend-vs-train is a real economic decision. No cap; gold + cooldown rate-limits naturally. No auto-respawn — Raiders permadeath.

**Generators + Throne gating.** Four pre-placed Generators each own a cluster of CPU defender towers via a `linkedTowers` cell list. When a Generator dies, its linked towers cascade-power-down (set `_expired = true`, no XP/gold reward). The Throne (Voss himself) starts `_invulnerable`; once every Generator is down, the throne becomes mortal and is the win-condition target. Generators are inert HP bags — they don't fire (cosmetically still visible as mortar silhouettes pending bespoke art).

**Workshop HUD** — DOM panel bottom-right. Shows generator progress ("X / N down" → "THRONE EXPOSED"), Train Raider button (cost + cooldown gauge + alive count), and three upgrade rows with current tier + next-tier cost. Clicks dispatch window events the GameScene listens for. Mounts only when `sabotageRules` is set on the mission.

**Render layers + click model.** `SabotageRender` draws Workshop (placeholder box), Raiders (orange circles with HP bars), and selection-highlight outlines. `SuppressionRender` draws each pylon (diamond + radius circle) plus a clockwise channel-progress arc. Click priority: pylon-channel > sabotage interactions (workshop-train / raider-select / cpu-target) > standard tower placement.

**Shared infrastructure** lifted out for reuse. New `placeCpuTowers` helper in `src/systems/finale/cpuPlacement.ts` dedupes the destructible-tower placement loop between `FinaleController` (Arcane M10) and `SabotageController` (Mech M10). New `CampaignDef.defaultPlayerFaction` + `defaultMapThemeOverride` flow through a `campaignDefaults` merge layer in `MissionRunner` — drops 10× per-mission `faction: 'arcane'` from `mechanical.ts` and works the same way `defaultMapThemeOverride: 'factory'` already does. `SuppressionPylonSpec` interface shared between `MapDefinition` and `MissionOverrides`. `SabotageEvents.ts` exports typed window-event names.

**Bug fix bundle on top of the campaign:** the throne originally sat at col 1 (adjacent to the entry wall), which blocked the only creep-spawn cell from finding a path. Moved to col 3. Pylon cells on shared maps are now auto-marked `noBuild` so a build-mode click can't drop a tower on top of one. M10 should now play end-to-end.

Files: `src/data/campaigns/mechanical.ts`, `src/data/campaigns/CampaignDef.ts`, `src/data/campaigns/MissionArchetypes.ts`, `src/data/Maps.ts` (added `mech_throne_finale` + schema fields), `src/systems/sabotage/*` (NEW: SabotageController, Workshop, WorkshopUpgrades, SabotageRender, SabotageEvents), `src/systems/suppression/*` (NEW: SuppressionManager, SuppressionRender), `src/systems/finale/cpuPlacement.ts` (NEW), `src/entities/{Raider,SuppressionPylon}.ts` (NEW), `src/entities/Tower.ts` (fields), `src/ui/game/SabotageHudDOM.tsx` (NEW), `src/ui/GameUIStore.ts`. 45 new vitest specs, 610 total. tsc clean.

## 2026-05-08

### Announcements: in-game release-notes modal + persistent mailbox

New "announcements" framework so future content drops can take over the main menu the first time a returning player launches the build. First entry is `campaigns-released` — a recap of the campaign system, the faction-tree unlock route, mission archetypes, and the first-launch SplashScreen.

**Behaviour.** On the menu, the *newest* unseen announcement auto-pops in a near-fullscreen modal. Closing it (button, ESC, click-out) marks it seen via `PlayerProfile.markAnnouncementSeen(id)`, which writes a `flags['announcement_seen.<id>']` key to localStorage and dispatches `td-announcements-changed` so the avatar badge + mailbox panel re-render live. Older announcements never auto-pop — they sit in the mailbox waiting to be re-read.

**Mailbox** lives inside `SettingsScreen` (the player's profile page). Lists every announcement newest-first with a gold border + dot for unread items; row clicks fire `td-announcement-open` with the requested id, opening the modal in `reviewMode` so the seen flag isn't toggled.

**Avatar badge.** `ProfileAvatar` overlays a red `9+`-capped pill on the upper-right whenever there are unseen announcements, anchored to the avatar size. Clicking the avatar still routes to Settings (where the mailbox lives), preserving the existing single-tap-to-profile contract.

**Reusable shell.** Extracted a `<FullscreenOverlay>` component that owns the position-fixed scaffolding, scrim/gradient backdrop, ESC + click-out dismissal, and fade-in keyframe. Both `LevelUpModal` and `FactionUnlockSplash` now compose against it, so the announcement modal inherits identical motion + a11y from those existing surfaces.

**Art status.** Modal currently renders with an accent-tinted radial-gradient placeholder (no baked text). Real keyart spec lives in `docs/art/announcement-campaigns-released.md` — coalition-of-heroes composition, dark-navy + gold palette, 1920×1080 landscape + 1080×1920 portrait WebP deliverables. Modal is shippable as-is; art is enhancement.

Files: `src/data/Announcements.{ts,test.ts}`, `src/systems/profile/PlayerProfile.ts`, `src/ui/components/{AnnouncementModal,FullscreenOverlay,LevelUpModal,FactionUnlockSplash,ProfileAvatar}.tsx`, `src/ui/screens/SettingsScreen.tsx`, `src/ui/App.tsx`, `docs/art/announcement-campaigns-released.md`. 558 tests + tsc clean.

### Harmonic auras: order-dependent buff bug fix + Quickener uncapped exponential stacking

Two changes to the Harmonic aura system shipped together as `ah/fix/harmonic-auras`.

**Order-dependent range buff (bug fix).** `range_aura` (Reach) was silently doing nothing whenever the buffed tower had been built *before* the Reach. The buff is applied via the `_harmonic_range` virtual trait, accumulated each frame by `range_aura` and applied directly to `tower.range` inside the trait's per-frame update. But within `TowerManager.updateTowers`'s single iteration over towers, a target processed before its source ran its apply step on `bonus = 0`, missing every contribution that frame and every frame after. Fixed by:

- Adding a `_basePxRange` field on `Tower` that tracks the post-upgrade pre-aura range (set in the constructor and on both upgrade paths). The per-frame reset in `TowerManager` now uses this instead of `typeDef.range`, fixing a side-bug where linear-upgraded towers under a Reach were silently downgraded back to L1 range every frame.
- Moving the `_harmonic_range` apply out of the trait handler and into a dedicated second pass in `TowerManager.updateTowers`, after every aura source has contributed. Order independence guaranteed.

**All Harmonic auras switched to multiplicative compounding (balance).** Every aura source now compounds onto the buffed tower's running multiplier instead of additively summing into a hard-capped scalar. Stacks 7+ at the old caps were pure wasted gold; the new model has no cap and every additional stack still meaningfully scales the effect.

Per-stack values are tuned per aura so 5-stack power is roughly equivalent to the old additive-cap power, and stacks 6+ scale beyond what the old model could express:

| Aura | Old | New | 5 stacks | 10 stacks |
|---|---|---|---|---|
| `damage_aura` (Amplifier) | +20% additive per stack, uncapped (linear ramp, eventually game-breaking) | `(1 + 0.15 × level)` multiplicative | +101% (parity with old +100%) | +305% (vs old +200%) |
| `rate_aura` (Quickener) | +15% additive per stack, capped at 80% reduction (5× speed) | `(1 + 0.10 × level)` fire-rate multiplier, 50ms cooldown floor | +61% speed | +159% speed |
| `range_aura` (Reach) | +1.5 tiles additive per stack, uncapped | `(1 + 0.10 × level)` range multiplier (proportional to base range) | +61% range | +159% range |
| `crit_aura` (Critical Mass) | +15% additive chance per stack, capped at 80% | `1 − (1−c)(1−0.20)` chance compound | 67% chance | 89% chance, 99% at 20 |

Per-stack default lands at `0.07` for the three multiplier-style auras and `0.15` for crit chance. Conduit's `shareAura` and re-emit pathway switched from `addOrRefreshTrait` (which silently overwrote direct-source contributions) to compounding-via-find, so a Conduit feeding into a tower that's already getting a direct aura now actually adds to it instead of clobbering. Range buff is now proportional rather than absolute — so a Sniper at 7-tile base under one Reach gains 0.49 tiles, while a Resonator at 3.5 tiles only gains 0.245; long-range towers benefit more proportionally.

**Order-dependent range buff (bug fix, shipped same branch).** `range_aura` was silently doing nothing whenever the buffed tower was placed *before* the Reach. `_harmonic_range`'s apply step ran once per frame inside the trait handler; if the target tower was iterated before the source, it applied bonus=0 and missed every contribution. Fixed by moving the apply into a dedicated second pass in `TowerManager.updateTowers` that runs after every aura source has contributed. Side-bug fixed: per-frame reset previously used `tower.typeDef.range` (always base level), silently downgrading linear-upgraded towers to L1 range every frame they were under a Reach — now uses `Tower._basePxRange` which tracks the current post-upgrade pre-aura range.

Files: `src/entities/Tower.ts`, `src/systems/TowerManager.ts`, `src/systems/traits/TowerTraitHandlers.ts`, `src/data/TowerTypes.ts`, `src/headless/harness/ChangeCatalog.ts`. Tests + tsc clean.

## 2026-05-06

### M10 hero economy panel + decoupled HeroEconomyController

M10 now has the full Hero Defense progression loop — items, tomes, accessories, ability upgrades — plugged into the existing DOM panel via a shared, mode-agnostic controller.

**1. New `HeroEconomyController`** (`src/systems/hero/HeroEconomyController.ts`) owns purchase callbacks (buy item / tome / accessory / hero upgrade / ability upgrade), accessory shop rotation, and the hero-shop state push to `GameUIStore`. Configurable via `HeroEconomyOptions`: rotation cadence, initial rotation wave, opt-out of constructor's initial offer roll. Per-wave hooks are opt-in via the options bag (`healPercent`, `interestRate`, `onInterestPaid`) so each mode picks the knobs that fit.

**2. Decoupling.** `HeroDefenseMode` no longer inlines the shop logic — it constructs a `HeroEconomyController` and delegates registerCallbacks / syncToDOM / onWaveCleared to it. `ArenaManager` lost `currentAccessoryOffers`, `nextRotationWave`, `rotateAccessories()`, `buyAccessory()` — those are the controller's job now. `ItemShopPanel` (legacy Phaser sidebar in HD) takes a `HeroEconomyController` in its constructor instead of an `ArenaManager`. Same panel, no behavior change — just sourced state.

**3. M10 wiring.** `FinaleController` now takes `economy` + `eventLog` in `FinaleSetupArgs` and lazily constructs a `HeroEconomyController` when the hero first summons (rotation cadence 4 vs HD's 5, since the M10 match is longer). `GameScene.onWaveCleared` calls `_finaleController.onWaveCleared(waveNum)` after the active mode's hook — heals the hero 15%, pays interest, rotates the accessory offers. The Items tab in `EconomyPanelDOM` auto-shows when `heroShop` becomes non-null, so M10 gets the panel for free.

**4. Tests.** New `HeroEconomyController.test.ts` covers accessory rotation cadence, custom cadence, skipInitialRoll, gold-spend gating on accessory buys, full-slots / duplicate / can't-afford rejection paths, healPercent / interestRate / onInterestPaid options, and destroy() shutdown. 16 new tests, suite total 555/555.

## 2026-05-04

### M10 v6 — projectiles, HUD, pathing focus, sprite origin, send trickle

Seven fixes after v5 playtest:

**1. "RESPAWN Infinitys" text bug.** v5 set `respawnSeconds = Infinity` to block auto-respawn, which the in-world overlay rendered as "RESPAWN ∞s". Now shows "AWAITING SUMMON" in lavender — the DOM HUD has the live charge percentage so the player has the actual progress.

**2. DOM HUD shows charge bar while hero is dead.** `heroSummoned` stayed true once the hero existed, so on death the HUD kept showing the (frozen) hero HP bar instead of the refilling charge meter. New `showChargeBar = !heroSummoned || heroDead` flag flips it back to the charge UI on death; label changes to "RE-SUMMONING" so the player knows it's a refill.

**3. CPU tower projectiles now match the normal attack visuals.** The earlier "random laser style" custom line is replaced with `createProjectileSprite` from the same spritesheet the tower uses to fire at creeps. Sprite tweens from tower to hero pixel position over `dist / projectileSpeed` ms, rotated to face the hero so directional sprites (arrows / bolts) point along their flight. Falls back to a Phaser circle if no sprite registered for that tower.

**4. Hero attacks CPU towers — actually works now.** v5's pathfinding + this commit's "don't fight the player's command" change make the chain end-to-end: click tower → path to an adjacent cell → walk through the maze → in range → fire `attackTower` on cooldown → tower HP bar drops.

**5. Hero pathing no longer fights with creep auto-target.** The auto-attack-creep walk-toward block is now gated on `!this.pathWaypoints` (in addition to the existing `!moveTarget && !clickedTowerTarget`). When the player has commanded a path, the hero ignores the creep auto-pathing pull. Hero still auto-attacks creeps that walk into its existing range — just doesn't chase them.

**6. Hero sprite origin centered.** Hero Defense's default `setOrigin(0.5, 0.75)` made the sprite visually float ~one tile above the click position on the tile grid. FinaleController now overrides to `setOrigin(0.5, 0.5)` after the hero is constructed, so `hero.x/y` matches the visual center.

**7. Sends trickle-damage CPU towers.** Each alive friendly send within 40px of a CPU tower deals 5 dps to that tower (debt accumulator handles sub-1 damages between frames). Sends still primarily decoy fire, but they also chip in. The whole send-fodder-strategy is now: spawn → walk into the lattice → draw fire from hero → die slowly while contributing trickle damage.

### M10 v5 — re-summoning, hero pathfinding, HP redraw, tower projectiles

Five fixes after v4 playtest:

**1. HP bar redraw.** `Tower.runTraitUpdates` `needsRedraw` check excluded destructibles, so HP bars rendered once at construction and never updated. Damage was happening invisibly. Added `this.destructible` to the redraw set so the bar reflects live HP.

**2. Hero re-summoning instead of auto-respawn.** Hero death used to start a 20s respawn timer. Now per user spec: hero death resets the charge meter to 0; the player has to charge again via Conduits to bring the hero back. Hero retains XP / items / level through the cycle (`Hero.respawn()` already preserves all state). `Hero.respawnSeconds` set to `Infinity` at finale construction so the internal timer never fires.

**3. Hero pathfinding.** Hero used to walk straight-line and got stuck on perimeter walls / central arrow-cross. Added `Hero.pathWaypoints: {x,y}[]`. `FinaleController.moveHeroTo / setHeroTowerTarget` now compute a `findPath`-based pixel waypoint list; for tower targets, picks an adjacent walkable cell (the tower's own cell is blocked, so paths can't end on it). Hero walks waypoint-to-waypoint each frame, advancing on arrival. Straight-line fallback gated on `!worldBounds` so non-finale Hero Defense runs unchanged.

**4. CPU tower → hero visual projectiles.** Damage was instant + invisible. Now each fire spawns a colored line from tower to hero (tower color, 3px, alpha 0.9), tweened to 0 alpha over 300ms.

**5. Tower attack mechanism.** With pathfinding fixed and HP bars redrawing, the hero's existing attack-tower path is now end-to-end functional: click tower → FinaleController computes path to adjacent cell → hero walks through the maze → arrives in range → fires `attackTower` on cooldown → tower's HP bar visibly drops. The earlier "hero doesn't attack towers" report was downstream of pathing + HP-bar-not-updating.

### M10 v4 — CPU towers shoot hero, friendly sends, hero collision, right-click gate

Five fixes after v3 playtest:

**1. CPU towers attack the hero.** New parallel pass in `FinaleController.update`: each frame, every alive destructible tower checks if the hero is in range. If yes AND no send is closer (decoy priority), and the tower's fire-rate cooldown has elapsed, it fires at the hero. Reuses `tower.lastFired` so the existing creep-fire path doesn't double-fire on the same tick. Damage is instant (no projectile flying — instant + flash + damage number is fine for v1; full projectile rendering is a polish item).

**2. Player sends are friendly to player towers.** Sends used to be slaughtered by the player's own arcane_bolt / arcane_storm towers because the standard target-search saw them as creeps. New `Creep.isFriendly` field set by SendManager when a `sendPathOverride` is active (i.e., finale mode). Player towers' `findTarget` skips friendly creeps. CPU defender towers still target sends as designed.

**3. Sends re-route around player-placed towers.** The reverse send path was computed once at scene init and stayed stale as the player built towers. Now `tryBuildTower` recomputes the reverse path via `findPath(exit, entry)` whenever the placement changed paths, and SendManager picks up the new override on next spawn.

**4. Hero collision with blocked cells.** Hero used to no-clip through perimeter walls and the central arrow-cross divider. FinaleController now post-processes the hero each frame: convert pixel position to grid cell, check `CellType.Blocked`, restore the last valid pixel position when the hero would walk into a wall. Player towers and CPU towers still pass-through (hero is small enough; v2 polish could add tower collision if it feels weird).

**5. Right-click sell gate.** Player could right-click-sell CPU defender towers. `handleRightClick` now checks `tower.destructible` and bails before invoking `towerMgr.sellTower`. CPU towers are tower-property of the cabal — only the hero kills them.

### M10 v3 — bug fix + tower-interaction gate + open buildable

Three fixes after v2 playtest:

**Conduits-don't-charge bug.** The FinaleController was being passed `this._towers` (the underlying field, which is `[]` because TowerManager owns the live tower list) instead of `this.towers` (the getter that proxies to `towerMgr.towers`). Player-placed Conduits never appeared in the iteration, so `chargeContribution` returned 0 every frame. One-line fix in the update tick.

**CPU tower interaction gate.** Clicking a CPU defender tower used to fall through to `enterInspectMode` — the player could open the inspect panel for the cabal's towers, even attempt to upgrade them. Now the click handler short-circuits on any CPU tower: when a hero exists + non-build mode → assault command, otherwise no-op. Inspect mode is unreachable for destructible CPU towers.

**Open buildable zone.** Old `playerBuildableCells` was two narrow 8-cell rings around the circles, which forced a tight defense and confused the player about where they could build. Now the entire right half of the map (cols ≥ 18, just right of the central arrow-cross) is buildable. The player decides per-cell: damage tower for defense, or Mana Conduit specifically adjacent to a Circle (only the conduit's adjacency matters — non-adjacent conduits are wasted gold). Magenta tint dropped to 7% alpha so the wider zone doesn't overwhelm the eye.

### M10 v2 — Mana Conduit tower, full kit, reversed paths, DOM HUD

Four corrections after Phase 1 playtest reveal:

**1. New Mana Conduit tower (`arcane_conduit`).** The summoning circle now charges from a *dedicated* tower instead of co-opting the Mana Drain. Conduits cost 40g, do no damage, exist only to feed the circle. Lets the player keep the full Arcane kit available for actual defense and treat conduits as a deliberate spend.

**2. Full Arcane kit access.** M10's `restrictions.allowedTowerIds` opened up to the entire Arcane kit (Bolt / Frost / Storm / Focus / Mana Drain / Meteor / Nova) plus the new Conduit. Coalition Wall stays explicitly off (`noWalls: true`). Player decides per-cell whether the slot is offense (Bolt etc.) or summon-feed (Conduit).

**3. Reversed path mechanics.** Wave creeps spawn at the LEFT edge (the cabal's own pets, walking past their own towers) and walk RIGHT toward the player's home — CPU towers ignore them. Player sends use a reversed path: spawn at the RIGHT edge (player's home) and walk LEFT into the CPU tower lattice — CPU towers DO target sends, drawing fire away from the hero. SendManager gains `setSendPathOverride(path)`; FinaleController computes the reverse path at scene init via `findPath(exit, entry)`. Tower.findTarget for destructible CPU towers now ignores wave creeps entirely (only sends in range fire targeting; hero is wired separately).

**4. DOM HUD bar.** `GameUIStore.finaleHud` slice + new `FinaleHudDOM` component pinned top-centre. Two rows:
- **Pre-summon**: lavender→teal "SUMMONING CHARGE" progress bar with percentage + a subtitle prompt explaining what the player needs to do.
- **Post-summon**: hero name + HP bar (green→amber→red), or "HERO RESPAWN Xs" countdown when dead.
- **Always**: "CABAL LATTICE: N / TOTAL destroyed" win-progress meter.

Per-frame snapshot push from GameScene; equality check on the setter prevents 60Hz re-renders.

`SummoningCircle.chargeContribution` updated to count `arcane_conduit` instead of `arcane_drain`. Test fixtures updated.

### M10 The Reckoning: full Arcane finale siege

The vanilla 30-wave standard mode M10 felt boring. Replaced with a unique siege climax:

- Player builds **Mana Drains** in two magenta zones on the right side of the map (`playerBuildableCells` enforced at the placement gate, magenta tint overlay drawn at scene init).
- Drains adjacent to either of the two **Summoning Circles** (Chebyshev distance ≤ 1 to any of the 2x2 footprint cells, no double-count) feed a single shared charge meter at `0.156%/s per drain`. 8 drains max → ~80s to first summon.
- At 100% charge, the **Forge Mage hero** spawns at the midpoint between the two circles. Pre-leveled to 3 (Q+W ready); 20s respawn at the same anchor on death.
- The hero **attacks CPU defender towers** when commanded (click on a tower to set target). Auto-attacks creeps when no tower target is set. Crit + lifesteal still apply; status effects no-op against towers in v1.
- Pre-placed **destructible CPU towers** with HP — 22 Arcane towers + the Ult Throne (5000 HP) clustered on the left around the green exit. HP bars render above each. White-flash on hit.
- **Path recompute on tower death**: every CPU tower the hero kills opens a creep shortcut. Wave creeps reroute through cleared cells. Ramping pressure as the hero pushes deeper — feedback loop.
- **CPU tower target priority**: sends > non-send creeps > hero. Player sends decoy CPU defender fire while the hero closes distance.
- **Ult Throne phase mechanics**: at 50% HP heals 10%, at 25% HP summons reinforcements (event log only in v1), at 10% HP doubles attack speed.
- **Win condition**: zero alive destructible CPU towers → emit `gameWon`. The standard wave-cleared win is suppressed when the finale is active.
- **Tower kill rewards**: 50g + 50xp per tower, 500g + 250xp on the Ult kill.
- **Respawn countdown** overlay above the anchor when the hero is dead.
- **Tower death VFX**: scale-up + fade-out tween + sprite white-flash on the killing blow.

**New systems:**
- `src/entities/SummoningCircle.ts` — 2x2 entity with charge ring + adjacent-drain count.
- `src/systems/finale/FinaleController.ts` — owns hero, circles, charge, win-check, Ult phases, respawn overlay, kill rewards.
- `src/data/Maps.ts:arcane_throne_finale` — 36×26 map matching the user's reference image.
- `src/data/TowerTypes.ts:arcane_ult_throne` — boss tower for the win-target.

**Schema additions (all optional, gated):**
- `MapDefinition.playerBuildableCells / summoningCircles / destructibleTowers`.
- `Tower.hp / maxHp / destructible / isUlt / takeDamage()`.
- `MissionOverrides.finaleRules` and `'final_arcane'` archetype.
- `Hero.spawnAnchor / worldBounds / respawnSeconds / clickedTowerTarget / towersDestroyed / attackTower()`.
- `Creep.isSend` (set by SendManager).

**Stars:** ★ = win; ★★ = win in <25 minutes; ★★★ = win without a single hero death.

9 new tests (Tower.takeDamage + SummoningCircle.chargeContribution). Total 539 passing.

### M10 Reckoning: pure-spellcraft kit, no Wall

The final Arcane mission still listed `coalition_wall` in its allowed-tower set, which thematically didn't fit — by the showdown the player has earned the full Arcane lattice and shouldn't be falling back on plain stone. Dropped it from `allowedTowerIds` and added `noWalls: true` belt-and-braces so the dock UI can't sneak it back in.

Story tweaked to acknowledge the transition: "The stone-and-mortar Walls are gone too: every coin we have left goes to spellcraft." Plus a callout that the map (`arcane_throne`) has three converging approaches.

### M9: heavier waves + boss-per-spawn + real star objectives

Three M9 fixes:

**Heavier creep counts** — the 2-player team-size formula gave 3× creeps which felt thin across the two zones. New mission override `coopCreepCountMult` multiplies on top; M9 set to 2.5× → ~7.5× a solo wave. Two zones now feel like a real coordinated assault.

**Boss per spawn point** — on multi-entry maps, boss waves used round-robin distribution that could leave a path with no boss if the boss count rounded to less than `numPaths`. Added a floor in `SpawnManager.startWave`: when the group is `creepType: 'boss'` and `numPaths > 1`, `actualCount` is bumped to at least `numPaths` so every entry sees a boss appear.

**Star objectives** — M9 was awarding only 1/3 stars even on flawless runs. Star 2's predicate was `() => false` (placeholder for ally-life tracking that was never built), and star 3 only fires if star 2 was achieved (sequential). Replaced both with shared-lives predicates that work in circle co-op:
- Star 2: win losing ≤5 shared lives
- Star 3: win without losing any shared lives (a 0-leak run earns the full 3 stars)

### M8 economy flip + M9 wave-progression + ally faction

**M8 economy flip:** previous run felt too easy on the player's side. Pulled both levers:
- Player essence cap: wave-1 80 → 60, growth 12/wave → 10/wave (W10 cap 188 → 150). Player now has to scrape together each wave.
- CPU difficulty: 'normal' → 'hard' (1.5× kill-gold treasury, up from 1.0×). Combined with the existing wave-scaling (×1.0 W1 → ×2.0 W11) the CPU earns up to ×3.0 by late game.
- CPU seed gold: 300 → 500. Wave 1 the bot can drop ~10-15 cheap towers before the player rushes Send.

**M9 wave 2 hang:** after wave 1 cleared, the next-wave countdown never started. CircleManager.checkAllWavesCleared waits for every player slot (including bot slots) to enter playersWaveCleared, but bots have no agent to fire their own notify — so the host hung waiting for the bot. Fixed: notifyWaveCleared now auto-adds every bot slot to playersWaveCleared on the host, and startWaveCountdown auto-readies them in playersReady. Wave progression no longer blocks on bot input.

**M9 ally faction:** the bot ally was being created with `this.faction` (Coalition), so it built basic arrow / cannon / sniper alongside the player's full Arcane kit. Changed the auto-bot setup to hardcode `'arcane'` faction — bot now builds Bolt / Frost / Storm / Focus / Mana Drain / Meteor / Nova, matching the player's loadout. Future faction campaigns can override via mission context when needed.

### M8 attacker v3 followups: brain tuning, palette costs, faction confirmation

Three fixes after M8 v3 first playtest reported "still Coalition, only 2 towers, T2 sends too strong."

**AttackerDefenderBrain** — new brain id wrapping BalancedBrain with attacker-mode tuning. Default BalancedBrain treats coverage > 1.5× as "good enough, just upgrade now"; the bot would place 2 arcane_bolts that cover most of the corridor and then never place again. New brain bumps `highCoverageRatio` to 5.0, zeroes `panicLives` (the bot's "lives" is the player's 999-leak counter, not real HP), zeroes `maxWallPlacements` (Arcane has no walls), zeroes meta-economy probabilities (no sends/frontier wired in attacker mode), and skips ultimate-save so the bot doesn't hoard 700g for Nova. Bot now keeps placing as long as candidates + budget last.

**Faction confirmation log** — `addBot` runs with the campaign's `creepFaction` (Arcane on M8). The defender brain instantiates with `FACTIONS.arcane.towerIds = ['arcane_bolt', 'arcane_frost', 'arcane_storm', 'arcane_focus', 'arcane_drain', 'arcane_meteor', 'arcane_nova']`. To make this verifiable in-game, M8 now logs `Defender: Arcane CPU.` to the event log at scene init.

**Palette cost rebalance** — T2 / T3 sends were dominating: 100e bought 8 Bulwarks or 7 Healers, both nearly unstoppable. T1 (Raider, Skirmisher) felt strictly worse. New costs:
- Wolfpack 8 → 12, Bulwark 12 → 20, Healer 14 → 25, Smoker 9 → 14, Battering Ram 60 → 100.
- Glider 10 → 8 (cheaper since the user reported it weak — flying bypass is situational against any non-mazed corridor).
- Raider 5, Skirmisher 4 unchanged.

100e budget now buys ~20 raiders OR 5 bulwarks OR 4 healers — T2 is a real spend decision instead of a strict upgrade.

### M8 attacker v3: real Arcane CPU brain, full game

The static defender lattice (arrow / cannon / sniper pre-placed at fixed positions, light upgrade ticks on top) was a thin "treadmill" — the player's strategy collapsed to "find the right composition once, repeat." Replaced with a real CPU brain playing a full game on the Arcane kit:

- **No more pre-placed lattice**. `attacker_assault` map clears `preplacedTowers` + `expansionSockets`. The map is empty corridor when the mission starts; the CPU builds everything from scratch.
- **BotAI defender** with the BalancedBrain spins up at scene init. Faction is the campaign's creep faction (M8 → Arcane), so the bot picks from `arcane_bolt / arcane_storm / arcane_focus / arcane_frost / arcane_drain / arcane_meteor / arcane_nova`. It mazes, builds, and upgrades exactly like a human Arcane player would.
- **Economy plumbing**: `addAttackerDefenderGold` now credits the bot's `EconomyManager` via `creditKill`, with the existing `treasuryMult × waveScale` multipliers applied. Wave-start / wave-clear events fan out to the bot too, so its income mirrors a real player's economy.
- **Seed gold**: 300g at scene init, enough for ~6 cheap towers wave 1 before kill-gold starts flowing in.
- The legacy `tickAttackerDefenderUpgrades` upgrade-only picker is no longer called in the attacker update branch; the bot's `tick(delta)` runs in its place. The expansion-socket helper code stays in the file as dead-code-callable (kept for future maps that might still want the static-lattice + sockets mode), but `attacker_assault` doesn't trigger it.

**M8 story** rewritten as a heist: the player is breaking in to steal the meteor archive (a tower they can't yet build), and the defending archmage is on the line in person — building, upgrading, calling in Frost and Mana Drain as needed. "Don't expect the same fight twice."

### M8 attacker: CPU defender now builds new towers; M9: bot ally now actually exists

Two related defender-side fixes.

**M8** was wired with `attackerDefenderDifficulty: 'easy'` which has `maxExpansions: 0` — the static lattice never grew across the run regardless of treasury. Bumped to `'normal'` (1× treasury, up to 2 socket builds). The corridor's 4 expansion sockets now fill in over the run as the defender accumulates kill gold.

**M9 (Allied Circle)** described a CPU partner in its story but didn't actually have one. Campaign missions launch straight into GameScene, bypassing CircleLobbyScene where the bot slot normally gets created — so `botSlots` was empty and the BotAI block never spun up. Added an auto-create path: when archetype is `coop_with_bot` and no `circle` is in the registry, GameScene now constructs a solo-host CircleManager + adds one bot with the player's faction, and the existing BotAI wiring picks it up.

### M5 Warlords: tighter rage timers + speed differentiation

Five Warlords were homogeneous mechanically — all had `channelDuration: 25` and similar `speedMultiplier` values (0.40–0.55). Engaging one effectively meant 25 seconds of buffer before the rage fired, which is plenty even with sloppy DPS. And every Warlord moved at the same crawl, so the player never had to reprioritize based on "who's about to leak."

Tighter timers + per-role speeds:

| Warlord | speed | rage duration |
|---|---|---|
| Stalwart | 0.40 (very slow) | 15s |
| Healer | 0.65 (medium) | 15s |
| Champion | 0.40 (very slow) | 18s |
| Tactician | **0.95 (fast)** | **12s** |
| Captain | 0.50 (slow) | 18s |

Tactician is the standout — almost normal-creep speed, the shortest rage window, and their rage hastes everyone alive. The player now has to either burn them down on sight or eat a fast wave. Stalwart and Champion remain anvils. Captain stays the capstone but loses 7s of grace.

Description updated on Tactician to call out the speed.

### LoadingScreen Begin button: pointer-events fix

The button rendered fine but couldn't be clicked — no cursor change on hover, no click response. Root cause: `#ui-root` carries `pointer-events: none` by default, only flipping to `auto` when a screen marks `.active`. UIBridge.startScene() clears `.active` before the LoadingScreen mounts (the loading screen lives in the gap between screens), so the entire loading overlay was inside a `pointer-events:none` container.

Children with `pointer-events: auto` should still receive events through a `pointer-events:none` parent, but in practice the button wasn't being hit. Forcing explicit `pointer-events: auto` on the LoadingScreen's outer div fixes both the hover cursor and the click handler.

### LoadingScreen Begin button — actually waits forever now

Two bugs in the campaign-mission loading flow:

- 10-second safety timer auto-dismissed the screen even when `requiresContinue=true`, defeating the purpose of the Begin gate.
- 800ms min display time meant the loading bar barely showed before the button appeared (effectively skipping the loading-bar phase).

Fixed:
- Safety timer skipped entirely when `requiresContinue` is set. The screen now genuinely waits forever for the player's click.
- Min display time bumped to 1500ms so the loading bar always animates fully at least once before the button can appear.
- Button visibility now gates on BOTH `sceneReady` AND min-time elapsed, so the loading bar always plays through before the Begin button takes its place. Previously the button could appear in <100ms on fast scene loads, making clicks silently no-op until 800ms had passed.

### Attacker mode economy v3 — temporal pressure + investment loop

After the Defender-Prep playtest the mode still felt static — every wave was a one-shot decision with no consequence carrying forward. Adding a real economy curve so the player has to make timing decisions across the run.

**Four mechanics ship together:**

1. **Reinforcement Camps** — new line item in the composer. 50e once → +15e to every subsequent wave's income, max 2 camps. First-wave question: build a camp (skip offense to compound income) or push hard now? Camps persist across waves; once built they can't be refunded.

2. **Income growth + carryover** — wave-1 income is 80e; each wave's cap rises by 12e (W10 cap = 188e). Unspent essence rolls forward, capped at 2× the current wave's income. Saving for a boss wave is now a real strategy. Composer header shows the breakdown: `income 92 + saved 70 = 162/180`.

3. **CPU treasury wave-scaling** — defender treasury earns +10% per wave the player has been alive (×1.0 W1 → ×2.0 W11). Stalling forever is no longer free; the lattice gets meaner the longer you sit on essence.

4. **Burst spawning** — attacker `spawnInterval` dropped from 150ms floor to 60ms floor. A 15-raider wave now flushes through in ~1s of charging column instead of a 9s trickle. Defender splash and slow towers actually matter; small-creep swarm comps are viable.

**Composer config refactor** — `AttackerComposer` constructor now takes either a number (legacy) or an `AttackerEconomyConfig` object. New mission overrides on `MissionOverrides`: `attackerEssenceGrowthPerWave`, `attackerEssenceCarryoverMult`, `attackerCampMax`, `attackerCampCost`, `attackerCampIncome`. M8 wired with the v3 numbers above.

9 new tests for carryover + camps + economy curve. Total 530 passing.

### Attacker v2 Phase 2.5: Defender Prep + composer compaction

After M8 first playtest the strategy collapsed into "always send boss + healer + bulwark" because the defender lattice was static. Adding a per-wave **Defender Prep** axis: each wave the defender announces what they're countering, and creeps of that type take a real HP penalty for the wave. Player has to rotate composition every 1-2 waves instead of finding one solved combo.

**Five prep types** (`src/data/AttackerPreps.ts`):
- **Sustained Fire** — all creeps -15% HP (broad pressure intro)
- **Anti-Light** — light-armor creeps -35% HP (Skirmisher/Wolfpack/Smoker/Glider)
- **Anti-Medium** — medium creeps -35% HP (Raider — single-target hit)
- **Anti-Heavy** — heavy creeps -40% HP (Bulwark/Healer/Battering Ram)
- **Anti-Air** — flying creeps -65% HP (Glider — hard counter)

Prep applies as an HP multiplier on the per-group `hpScale` at wave-build time. Player sees the prep in the composer header (red banner with the description) and per-card red badge with the percentage on countered creeps BEFORE composing. They route around it.

M8 ships a **10-wave prep order**: cycles all 5 preps with no two adjacent waves the same. Wave 1 is Sustained Fire (gentle); the order escalates through Anti-Heavy → Anti-Light → Anti-Medium → Anti-Air across the early waves so the player encounters every prep within the first half of the mission. Future faction attacker missions can ship their own prep order via `MissionOverrides.attackerPrepOrder`.

### Composer UI compaction

Phone overlay was overflowing the visible area with 8 creep cards + wagon + abilities. Tightened all paddings (10→8 / 6→3), shrunk creep card to a single row (description moves to the title attribute / hover tooltip), button sizes 24→22, fonts 12→11. Hard-capped to `60vh` on phone with internal scroll. The full panel including header, palette, wagon row, ability tray, and footer now fits comfortably in roughly half the screen on a 412×915 phone.

11 new tests (AttackerPreps math + M8 prep order). Total 521 passing.

## 2026-05-03

### Attacker v2 — Phase 2 + Phase 3 (abilities, wagons, smart CPU)

Lands the rest of the v2 plan from `notes/campaign-game-modes/09-attacker-v2-spec.md`. Player gains abilities + a mode-specific kit item; defender becomes adaptive.

**Phase 2 — abilities, wagons:**
- New `AttackerAbilities.ts` registry (mirrors ChannelEffects). Three v2 abilities: **Frenzy** (next-wave creeps move 2× speed), **Smoke Screen** (defender towers blinded for 5s at wave start), **Power Surge** (next-wave creeps gain +50% HP). Each has a wave-cooldown (3/4/3); composer ticks cooldowns down on `resetForWave`.
- `AttackerComposer` extended with ability slots (`{def, cooldownRemaining, queued}`) + `toggleAbility / commitQueuedAbilities`. Effects dispatch at Send-Wave time so the wave's spawned creeps inherit the buff.
- **Anti-magic Wagon** kit item — pre-wave, the player can spend essence (25e/wagon, max 2/wave) to grant the first N spawned creeps a 2-hit shield. New `Creep._wagonHits` field; `takeDamage()` short-circuits while shield > 0. `SpawnManager` reads `scene._pendingWagonCount` (set at Send Wave) and stamps the shield on each new creep.
- UI: `AttackerComposerOverlay` adds a wagon spinner row + an ability tray (3 buttons with cooldown indicators + queued highlight). All gated through `GameUIStore.requestAttackerAbilityToggle / WagonAdjust`.

**Phase 3 — smart CPU:**
- New `CpuDefender.ts` with a hand-tuned counter table for `(towerId, creepType)` pairs. `arrow` strongly prefers fast/swarm/evasive; `cannon` prefers swarm/armored; `slow` prefers fast; `sniper` prefers boss/regen/armored. 11 tests pin the math.
- `pickUpgradeTarget` combines a level-inverse base score (low-level catches up) with the counter multiplier vs the upcoming wave. Replaces the v1.5 lowest-level-first picker.
- **Expansion sockets** — `MapDefinition` gains `expansionSockets[]`. The CPU may build new towers on these as treasury accumulates, picking the counter-best affordable tower from each socket's allowedTowerIds. Path is recomputed + creeps reroute on placement. `attacker_assault` ships with 4 sockets staggered along the corridor.
- **Difficulty curve** — new `attackerDefenderDifficulty: 'easy' | 'normal' | 'hard'` on MissionOverrides. Easy = 0.5× treasury, no socket builds (M8's first-encounter setting). Normal = 1× + 2 builds. Hard = 1.5× + 4 builds. Treasury multiplier applied at `addAttackerDefenderGold` so downstream code stays simple.

**M8** runs `attackerDefenderDifficulty: 'easy'` so the first attacker encounter doesn't include socket builds; later faction campaigns will tune up. CHANGELOG note for this slot is in the "v2 polish" entry below.

### Attacker v2 polish: hide dock, mobile layout, M8 threshold tune

Three fixes after first M8 v2 playtest.

**Dock hidden in attacker mode** — `TowerDockDOM` returns null when `matchMode === 'attacker'`. The player isn't placing towers, the dock was dead chrome that overlapped the composer overlay.

**Sidebar trims WAVES + ECONOMY in attacker mode** — `GameSidebar` hides those two panels (gold counter is meaningless, upcoming-wave previews are stale until the player composes). MISSION + tower/creep info panels remain.

**Composer mobile layout** — on phone the overlay now occupies the full top row (left:8, right:8) instead of being clipped at right:12 with a 320px width that overflowed under the sidebar. Desktop is unchanged.

**M8 threshold + star tune** — at 100e/wave the player can dump ~20 raiders in a single wave, so the v1 default 5-leak threshold gave instant-win on round 2. New `attackerLeakThreshold` per-mission override; M8 set to 12. Stars switch from leak-count (capped by instant-win) to wave-count: ★★ = win in ≤6 waves, ★★★ = win in ≤4. Rewards composer efficiency.

### Attacker mode v2 — Phase 1 (composer + palette)

Phase 1 of the Plan 12 v2 spec at `notes/campaign-game-modes/09-attacker-v2-spec.md`. The player composes each wave from a palette by spending a per-wave essence budget — no more reusing standard waves where the player commands creeps but doesn't pick them.

**Engine** — three new files in `src/systems/attacker/` and `src/data/`:
- `AttackerPalettes.ts` — 8-entry Coalition palette: Raider (5e), Skirmisher (4e), Wolfpack swarm (8e), Bulwark armored (12e), Healer regen (14e), Smoker evasive (9e), Glider flying (10e), Battering Ram boss (60e). 100e per wave produces ~10-20 raiders depending on mix.
- `AttackerComposer.ts` — per-wave pick state (Map<creepType, count>), budget tracking, listener pattern for UI subscribe. `adjust(creepTypeId, delta)` clamps to budget + zero. `resetForWave(budget)` between waves.
- `AttackerWaveBuilder.ts` — pure function: `(picks, waveNum) → WaveDefinition` with hpScale/speedScale curves matching the standard generator.

**UI** — `src/ui/game/AttackerComposerOverlay.tsx` (Preact). Top-right overlay; appears when `GameUIStore.attackerComposer` is set. Header shows "COMPOSE WAVE N" + budget bar (teal→violet gradient). Palette cards with +/- buttons disabled when budget exhausted. Footer Clear + Send Wave buttons. Mounted in App.tsx alongside GameSidebar.

**GameScene wiring** — `attackerComposer` field initialized when mission supplies `attackerEssencePerWave`. Subscribe pushes snapshot to GameUIStore on every adjust. Send Wave overrides `waves[currentWave]` with the built wave then calls `startWave()`. `onWaveCleared` resets composer for next wave (which fires the snapshot push). Generic Next-Wave button / SPACE blocked while composer is active — wave only starts via Send Wave.

**M8 (Breach the Relay)** updated: `attackerEssencePerWave: 100`, `attackerPaletteFaction: 'coalition'`. Star objectives unchanged (8/12 leaks for stars 2/3).

Phase 2 (abilities + lane choice + mode-specific kit items like Mana Drain → Anti-magic Wagon) and Phase 3 (smart CPU + per-faction polish) are queued per the spec.

## 2026-05-02

### Hero Defense art PRDs 01-03 — procedural pixel-art generation

Three PRDs from `notes/art_prds/` shipped as Python generators + engine wire-up. All in the in-house pixel-art style (28 px scale, 1 px outlines, 3-color blob palette, NEAREST filter, no AA), matching existing terrain tilesets / structures / creep death animations. Hand-pixel polish remains a future option without changing engine consumers.

**PRD 01 — Arena floor tileset** (`scripts/generate_arena_floor_tileset.py`). 11 sheets, 448×56 each (16 cols × 2 rows × 28 px). Row 0 = 12 ground variants + 4 accents (rune / gem / dots / pip); row 1 = 16 alpha-PNG faction prop tiles (crystal / cog / blob / skull / chip / etc). Engine consumer: new `ArenaFloorRenderer` paints tiles into a `RenderTexture` once at depth -100; deterministic per-cell so layouts are stable across replays.

**PRD 02 — Per-faction HD base** (`scripts/generate_hero_base_sheets.py`). 11 sheets, 112×700 each (5 vertical damage frames × 112×140). Each frame's silhouette is a faction-specific shape (arch + spire / smelter + chimneys / tree shrine / floating shard / bunker / hive / server stack / altar / pillar / glass orb / tuning fork). Damage states reuse the silhouette and add cumulative chip-pixels / scorch / crack-lines / knock-out regions per level. New `ArenaBase` sprite class swaps frame on baseHp threshold (100/85/60/35/10/0 = frames 0-4). Replaces the legacy procedural blue rect when art loaded.

**PRD 03 — Hero ability VFX** (`scripts/generate_hero_vfx_atlas.py`). 12 sheets v1: arcanist (mage) / ranger / paladin × Q / W / E / R. 384×64 each (6 frames × 64×64). 18 fps anticipation→peak→decay cadence. Four archetypes assigned per ability: `burst` (single-target hit spikes), `ring` (expanding AoE), `aura` (centered self-cast rays), `beam` (vertical beam + ground flare). New `spawnHeroAbilityVfx()` helper, called from `Hero.useAbility` at the resolved impact location. No-op when sheet not authored — procedural FX continue to play.

`createHeroAbilityVfxAnimations()` registers play-once `repeat: 0` anims with the same defensive backstop timer as creep death animations (1.5× duration in case `animationcomplete` is dropped). All systems gate behind asset existence checks so missing files fall through to the procedural fallback.

### Post-mission UX + in-mission star tracker + leak-sprite bug

Three campaign-flow features in one batch.

**Post-mission flow → campaign lobby + Next Mission CTA**. Per user: "We need to drop the player back in the campaign menu after they finish a campaign match, ideally some sort of lobby where they can press yes and go to the next campaign level." GameOverScreen now detects mission runs and renders a star reveal block + per-objective met/unmet rows + mission-flow buttons. Won + has-next: "Next Mission →" is the primary CTA. Won + last: "Campaign Lobby" is primary. Lost: "Retry Mission" is primary, lobby + menu fall-throughs always present.

**In-mission objective tracker (sidebar MISSION panel)**. Per user: "I'd also like to see the things that give me stars throughout the mission and how I'm doing in realtime. Maybe a mission tab beside waves." New `MissionPanelDOM` renders inside `GameSidebar` above WAVES on campaign runs. Each frame GameScene pushes the live state of every star objective by evaluating its predicate against an "if I won this instant" snapshot — lives, sends bought, hero hp, attacker leaks, etc all tick the tracker live. Star icons fill / unfill in real time. Default-open on campaign runs so the player sees objectives without an extra tap.

**Bugfix: leaked creep sprites orphaned**. User report: "creeps I leaked got about halfway before my lives counter went down and they stopped moving but their sprites are still there." Root cause: `CreepManager.update`'s leak-processing loop ran the leak handler and marked `creep.alive = false` but never destroyed the sprite. Normal end-of-path leaks (Creep.update sets reached=true AND destroys sprite) were fine, but the wave-stuck recovery path (`forceLeakAllAlive` from `WaveController`) only sets `reached = true` — sprite was orphaned. Fixed: leak loop now destroys any lingering sprite on the leaked creep.

### Campaign mode now always available (level 1)

User feedback: a fresh player should be able to dive into the Arcane campaign immediately rather than grinding to level 7 first. Campaigns ARE the polished onboarding path into the faction content, not a late-game reward. Drops `MODE_UNLOCK_LEVEL.campaign` from 7 → 1.

### Bugfix: parallax v2 high-res silently overwritten by sheet slicer

Discovered while investigating "the parallax in `public/assets/arcane/` isn't the new stuff." Cause: `slice_high_res_art.py`'s `slice_parallax` step writes to the same output paths as `import_parallax_v2.py` (`{faction}_parallax_{far,mid,fore}.png`), so any time the slicer ran (e.g. for splash imports) it silently re-overwrote the high-res with low-res slices from `image_c.png`.

Fix: `slice_parallax` now skips any faction whose bespoke `parallax/parallax_<faction>_far.png` exists in the v2 source folder. `import_parallax_v2.py` retains exclusive ownership of those files for delivered factions; the sheet slicer continues to handle the 7 not-yet-delivered factions. Re-imported high-res for arcane / mech / nature / void; WebP refreshed.

### Mechanical campaign — 10 missions, Iron Cascade

Second complete campaign. Player fights AGAINST Mechanical across 10 missions; completing it unlocks playing AS Mechanical (alternate route to the Shards spend in the faction tree). Mechanical is a tier-1 unlock.

Mission lineup leans on the new Plan 11/12/13 archetypes:
- M1 Perimeter Breach — Standard with basic-kit restriction
- M2 Supply Road — Standard 15 on serpentine
- M3 The Depot Raid — **Heist** (steal back captured ordnance)
- M4 Foundry Siege — **Base Defense** (factory under all-sides assault)
- M5 Iron Convoy — Boss Rush (5 walker bosses)
- M6 First Light — Speedrun (20 waves before they mobilize)
- M7 Rationed Steel — Frugal (6 towers, half gold)
- M8 Assembly Strike — **Attacker** (we strike their fortified line)
- M9 The Ace — Hero vs Boss (Engineer vs the rival mech ace)
- M10 Cascade Terminus — Final Showdown (30 waves at the core foundry)

Tone is grimdark warhammer / war-machine — smoke, gears, oil, iron — counterpoint to Arcane's medieval-fantasy register. Reuses existing shared maps + the new archetype-default maps for the three new archetype missions; bespoke mech-tileset maps land in a follow-up.

`mechanical.test.ts` covers shape + registry + predicate behavior (15 new tests, mirrors arcane.test.ts).

### Bespoke mobile splashes — 10 of 11 factions

Artist drop in `resources/high_res_art_v2/splash_mobile_<faction>.png` (1530 × 2720, 9:16 aspect, hand-authored portrait composition rather than landscape center-crop). 10 factions delivered (everyone except void, which continues to auto-crop from the landscape source until its bespoke version lands).

Slicer update: `scripts/slice_high_res_art.py` now prefers the bespoke `splash_mobile_<faction>.png` if present, and falls back to center-cropping the landscape splash for any faction without one. Output filename + engine consumer paths unchanged — drop-in for `FactionUnlockSplash`, `LoadingScreen`, `CampaignLobbyScreen`.

WebP refresh: bespoke 4.5MB sources compress to ~200KB on average (~5% of original). Total mobile splash bundle: 4.3MB across all 11 factions.

### Bugfix: hero_vs_boss campaign missions never spawned a boss + ended early

User report: "In campaign, hero defence mode mentions 5 waves then boss. I never got the boss, and the wave 5 ended with creeps still in the hero area but says victory."

Two distinct issues, both fixed:

1. **No boss spawned**. The `hero_vs_boss` archetype defaulted to a 5-wave standard script. Wave 5 isn't a boss wave under the standard wave generator (bosses fall on multiples of 10), so the player got a regular wave instead. Fix: when a mission's archetype is `hero_vs_boss`, GameScene mutates the LAST wave of the generated script to a single-creep boss wave at 1.4× hpScale. The existing engine handles the boss flag transparently from there.
2. **Premature victory**. The wave-clear gate checked `this.creeps.length === 0` (path creeps) but ignored arena creeps in HD mode. With 10× creep spawn density and a hero mid-fight, the path drained while the arena was still busy → false victory. Fix: the gate now also waits for `arenaManager.arenaCreeps.every(c => !c.alive)` when an arena exists.

### Bugfix: dead creeps could persist indefinitely (sprite cleanup race)

User report: "lots of dead creeps with their art still just hanging around, no death animation or anything, just them there forever."

`playCreepDeath` relied solely on `sprite.once('animationcomplete', destroy)` to clean up the corpse. Phaser 4 has documented edge cases where the event is swallowed (scene transitions, sprite re-targeted, animation interrupted) — the corpse then lives forever. Fix: in addition to the listener, schedule a backstop `delayedCall` at 1.5× the natural animation duration. The two race; whichever fires first destroys the sprite, the second is a no-op.

### Plan 12 v1 polish — attacker HUD swap + intro hint

The 999-lives counter was misleading in attacker mode (the player WANTS leaks). Three changes for clarity:

- **`GameUIState.attackerProgress`**: new field `{ leaks, threshold } | null`, populated each frame by GameScene when `matchMode === 'attacker'`.
- **StatusBarDOM**: shows "Breakthrough: 2/5" instead of "Lives: 999" in attacker mode. Color flips to green once threshold met (player knows they can stop pushing).
- **Intro hint**: gameMessage event-log entry fires once at attacker-mode game start: "Attacker mode — you command the creeps. Get N through the defense to win." Persistent in the log so a player who misses it on first wave can scroll back.

### Faction tree backdrop dim 48% → 25%

Per user — the dark scrim behind the faction-detail modal was still too heavy after the v1 reduction. Dropped from `rgba(8,6,14,0.48)` to `rgba(8,6,14,0.25)`. Modal text contrast is preserved by the modal's own `--bg-surface` panel and border.

### CampaignLobbyScreen — faction keyart hero background

Wires the `_big_no_text` art delivery (`{faction}_keyart.webp`) into the campaign sub-scene lobby as a fixed-position background. Heavy radial vignette layered over it keeps the mission-card text readable. Falls back to the existing flat dark background for factions without keyart yet (psionic, harmonic, infernal, military, aliens, cypherpunk, celestial — until those land in the v2 parallax delivery). Currently visible on Arcane, Mechanical, Nature, Void.

### High-res parallax v2 import — arcane / mech / nature / void

Artist drop in `resources/high_res_art_v2/parallax/`. 6 files per faction (4 of 11 delivered so far). New `scripts/import_parallax_v2.py` routes them to the right engine slots:

| Source | Destination | Purpose |
|---|---|---|
| `parallax_<faction>_far.png` | `<faction>_parallax_far.png` | parallax background — strict upgrade (2040×708 vs v1's smaller slice) |
| `parallax_<faction>_mid.png` | `<faction>_parallax_mid.png` | parallax mid — RGBA, composites cleanly |
| `parallax_<faction>_fore.png` | `<faction>_parallax_fore.png` | parallax foreground — auto-luminosity-mask if shipped as RGB so dark regions don't block lower layers |
| `parallax_<faction>_big_no_text.png` | `<faction>_keyart.png` | NEW slot — square hero art (2040×1812) reserved for CampaignLobby / FactionTree detail panels |

Skipped: `_big` (text overlay, baked-in title) and `_composite` (pre-flattened, no current consumer). Both stay under `resources/` as design references.

**RGB → alpha auto-mask**: arcane and mech delivered the fore layer as opaque RGB which would block the mid+far layers when stacked. The importer applies a luminosity → alpha conversion (Rec.601 luminance × 1.4 bias) so dark sky/void becomes near-transparent while embers/crystals stay readable. Nature and void shipped as RGBA already and are copied straight through.

**WebP refresh**: `_keyart` added to the convert script's pattern list. Re-running `convert_assets_to_webp.py` now produces 4 new `_keyart.webp` files at ~90-120KB each (down from ~3.6MB PNG).

`FactionTreeScreen.FactionParallax` consumes the new files transparently — same paths, just higher quality. Keyart slot is staged for future wiring (next likely consumer: CampaignLobby hero background).

### Faction art loading speed — WebP conversion (95% size reduction)

User reported faction images and splash screen loading slowly. Cause: the high-res v2 art delivery shipped 2MB landscape splashes + 800KB emblems as PNG. New `scripts/convert_assets_to_webp.py` bulk-converts every `_splash` / `_splash_mobile` / `_emblem` / `_parallax_{far,mid,fore}` PNG to WebP at q=82.

**Conversion impact**: 42.7 MB → 2.1 MB across 11 factions (4.9% of original size). Per-faction breakdown roughly: splash 2MB → 100KB, emblem 800KB → 50KB, parallax bundle 600KB → 25KB.

**Component switch**: `FactionEmblem`, `FactionUnlockSplash`, `LoadingScreen`, and `FactionTreeScreen.parallaxSrc` all now point at `.webp` paths. WebP is universally supported in the target browser matrix (Chrome, Edge, Firefox 65+, Safari 14+, Capacitor WebView). PNG sources stay on disk as a defensive fallback for one release; cleanup PR after WebP ships verified.

**Preload helper**: `src/ui/utils/preloadFactionArt.ts` — when the player picks a faction in `FactionSelectScreen`, fire-and-forget `<img>` prefetches for `_splash.webp`, `_splash_mobile.webp`, and `_emblem.webp` warm the browser HTTP cache. By the time they reach LoadingScreen / FactionUnlockSplash a few clicks later, the art is decoded and renders instantly.

**Other tweaks**: `decoding="async"` added to FactionEmblem `<img>` so emblem decode happens off the main thread. Existing `loading="lazy"` retained — emblems in card lists shouldn't block initial paint.

**Verification**: 440/440 vitest pass, tsc clean. `FactionEmblem.test.tsx` updated to assert WebP path.

### Plan 12 v1 — Attacker mission archetype (pre-placed defender towers)

Roles reverse: the player commands the creep waves and the map ships with a fixed defender lattice. v1 implementation per the roadmap — bespoke `attacker_assault` map with hand-placed Arrow/Cannon/Sniper/Frost-Trap towers along a central corridor, the player can't build, and the win condition flips at end-of-waves.

**`MatchMode` extended**. Added `'attacker'` to the union in `WaveDefinitions.ts`. `getWavesForMode` calls `generateStandardWaves(waveCount ?? 10)` for it — same wave script as Standard, the asymmetry comes from the inverted player role rather than the spawn pattern.

**`MapDefinition.preplacedTowers`**. New optional field: `Array<{ col, row, towerId }>`. Loaded after `TowerManager` init when `matchMode === 'attacker'`; each entry calls the same placement path a player would, but skips gold cost and faction gating (they're authored fixtures). The lattice for `attacker_assault` is 10 towers — Arrow pairs flanking the corridor for chip damage, Cannon mid-corridor for splash, two Sniper anchors at long range, and a Frost-Trap pair to slow boss waves through the kill zone.

**GameScene attacker hooks**:
- `lives = 999` so the existing zero-lives game-over check doesn't fire prematurely (the player WANTS leaks to happen).
- `tryBuildTower` early-returns — no player tower placement.
- Wave-complete branch flips: if all waves cleared and `creepsLeaked < ATTACKER_LEAK_THRESHOLD_DEFAULT (5)`, that's a defeat ("Defenders held"). At or above threshold = victory ("Breakthrough"). Threshold is a constant for v1; mission overrides will be threaded through `MissionContext` later.
- `Analytics.gameEnd` and `PlayerProfile.awardGameEndXP` read `lives > 0` which correctly reports defeat (we explicitly zero lives in the under-threshold branch) or victory (lives stays at 999).

**Archetype unstubbed**. `MissionArchetypes.attacker` now points at `attacker_assault` with `baseMode: 'attacker'`, 10 waves, normal difficulty. `CampaignDef.test.ts` updated to assert the new shape (was asserting the stub remained).

**Out of scope for v1** (per the plan):
- Dynamic AI defender via `BotAI` on `this.grid` — the plan v2 work, won't ship until creep-buff palette is also designed.
- Essence-bought creep buffs / send composition picker — the player still gets standard "Z" sends, but a richer per-faction creep palette is the v2 piece.
- Standalone top-level Attacker mode in the menu — campaign-only until data justifies promotion.

**Verification**: 440/440 vitest pass, tsc clean.

## 2026-05-01

### High-res art v2 + parallax delivery + LoadingScreen splash

Second drop of bespoke art replacing the v1 lower-res files. Same engine slots, higher fidelity, plus a net-new parallax delivery.

**v2 files at `resources/high_res_art_v2/`**: 11 individual splash PNGs at 2164×816 (4× v1's 541×204), one 5016×5016 emblem reference sheet (4× v1's 1254×1254), and a brand-new 6144×4096 `image_c.png` parallax sheet containing all 33 layer cells (11 factions × Far / Mid / Fore).

**`scripts/slice_high_res_art.py` updates**:
- Reads from `resources/high_res_art_v2/` first, falls back to v1 if v2 isn't present.
- Splash files copy directly with `mech → mechanical` name normalization.
- Emblem cell boundaries auto-detected on the new 5016×5016 sheet (gutters between bright crests on dark background).
- Parallax cells sliced from `image_c.png` with hand-tuned y-bands. Discovered the top and bottom rows have different label conventions (top is image-then-label, bottom is label-before-image) so the boundary tables are kept separate.
- 11 splash + 11 emblem + 33 parallax PNGs land under `public/assets/{faction}/`. Engine slots (FactionEmblem, FactionUnlockSplash, FactionTreeScreen) consume the new files transparently — same paths as v1.

**LoadingScreen now uses faction art**. Per the user's request: while GameScene loads, the player's faction splash key art renders as a 35%-opacity background layer with a radial vignette over it for text readability. Self-hides on load failure or for meta factions (`chaos` / `random`) — the existing radial gradient mood lighting remains as the universal fallback.

**Two critical bug fixes shipped alongside**:
- **MissionRunner faction default → `arcane`**. Plan 14 v1 Arcane campaign missions launched with `faction: null` because the mission overrides didn't specify a player faction. GameScene fell back to the generic Arrow/Cannon/Sniper/Frost-Trap pool. Default to Arcane (every player has it as the free root); long-term, a pre-mission faction picker UI replaces this.
- **Wave-stuck auto-recovery after 30s**. `WaveController` now fires `onStuckForceClear` if a wave has been active >30s with no spawning, no sending, but creep count > 0. `CreepManager.forceLeakAllAlive()` marks every alive creep as `reached`, routing them through the existing leak handler. Player loses lives proportional to the leaks but the wave clears; previously a single mis-pathed creep could hang the entire match indefinitely (which is what the user hit).

**Verification**: 438/438 vitest pass, tsc clean (client + server).

## 2026-04-30

### Art-pass extraction + Plans 11 / 13 v1 (Base Defense + Heist) + art PRD

**Art-pass extraction.** A single 1536×1024 composite art-pass file (`resources/composite_art_theme.png`) sliced into 55 individual PNGs across `public/assets/{faction}/`. Per faction: `{faction}_emblem.png` (A1 row), `{faction}_splash.png` (A2 row), and a 3-layer parallax set `{faction}_parallax_far/mid/fore.png` (A3 grid). The composite's columns aren't aligned identically across rows — A1 emblems were detected by scanning for dark gutters between the bright crests, A2 splashes were hand-tuned (designer used wider cells on the left half / narrower on the right), A3 parallax was even-spaced from x=85..1528 because of the LAYER-label gutter on the left. Slicer lives in `scripts/slice_art_pass.py` and is regenerable.

**FactionEmblem** now PNG-first with SVG fallback. Renders `/assets/{faction}/{faction}_emblem.png` as an `<img>` with a CSS `grayscale + brightness` filter for the locked state. If the image fails to load (offline / missing / `chaos` / `random`) the component falls through to the procedural SVG glyph from before so the tree never shows a broken-image icon.

**FactionUnlockSplash** layers the per-faction splash key art behind the existing emblem + identity copy. Width-clamped to `min(90vw, 720px)`, blurred 0.5px and saturated, with a darkening radial vignette over it for text legibility. Self-hides the `<img>` on load failure — splash falls back to the radial-only mood lighting.

**FactionTreeScreen** layers in the focused faction's 3-layer parallax (far / mid / fore) when a node is selected. Pan rates per the PRD A3 spec — far at 240s/cycle, mid at 120s, fore at 60s, all with `repeat-x` / `cover` for any viewport size. The default starfield still renders when no node is focused; selecting a node fades the homeworld scene in over it.

**Plan 11 — Base Defense (v1)**. Archetype unstubbed. New `base_arena` map: 4 perimeter spawners (N/S/E/W edge midpoints) converging on a single central exit. The center cell is the "base" — a leak there costs lives like Standard. A 3×3 `noBuild` ring around the base prevents arm's-length walling. Corner pillars anchor the arena geometry and stop the player from fully encircling. v2 will add a bespoke Base entity with HP bar, hit-flash, and damage states (Plan 8-style polish); v1 reuses the standard lives counter for shipping speed.

**Plan 13 — Heist (v1)**. Archetype unstubbed. New `heist_vault` map: reverse-direction layout with a vault structure on the east edge spawning creeps westward. Two diagonal walls force a serpentine kill funnel. The signature gold-on-ground mechanic (killed creeps drop pickups; surviving creeps absorb them up to capacity) is deferred to v2 — it needs a new `GoldDrop` entity plus per-creep `carriedGold` plumbing on the Creep base class. v1 ships as a reverse-path Standard variant which still feels distinct from the regular kit.

**Plan 12 — Attacker stays stubbed**. The role-reversal needs net-new engine surface (creep-send picker UI, AI defender driver via existing `BalancedBrain`, win-by-leak condition flip). Tracked separately when that engine work is scoped — flipping a stub on a map alone wouldn't capture the design intent.

**New art_prd.md** in `notes/` — production PRD covering 50+ assets across 6 categories (Faction visual identity, Campaign content, Tutorial / onboarding, Profile / progression, Generic UI, Future Hero Defense). Per asset: code, purpose, dimensions, format, composition spec, animation requirements, acceptance criteria, priority. Recommended 4-wave production sequencing so the asset backlog has a paced delivery cadence rather than 50 simultaneous deliverables.

**Verification**: 438/438 vitest pass (+8 new, archetype tests rewritten for PNG-first behavior with SVG fallback). tsc clean.

### Bespoke Arcane maps + procedural faction emblems + tree polish + unlock splash

Picking up the open deferred items from Chunk A — visual identity for the faction tree and faction-themed maps for the Arcane campaign. Both done procedurally rather than with bespoke art so they ship without an asset pipeline.

**Three new Arcane-tileset maps** (added inline in `Maps.ts` with the `arcane_crystal` terrain theme so blocked cells render as crystal formations):

- **`arcane_outskirts`** — Mission 1 opener. Wide corridor with two offset crystal clusters; soft mazing hint, the player can route around either side.
- **`arcane_pass`** — Mission 6 speedrun. Long winding S-shape from top-left to bottom-right with mirrored crystal walls forcing a serpentine route. Built specifically for time-attack scoring.
- **`arcane_throne`** — Mission 10 final showdown. Three-entry approach (top, middle, bottom) converging on a central crystal nexus + unbuildable dais. Fortified funnel walls before the exit. The throne campaign closer.

The Arcane campaign was updated — missions 1, 6, 10 now reference these instead of `plains` / `serpentine` / `siege`. Other missions still use existing standard maps; bespoke art for those is on the long-tail content track.

**Procedural FactionEmblem component** (`src/ui/components/FactionEmblem.tsx`). Circular SVG crest pulled from the existing primary/secondary colors in `FACTIONS[id]`. Per-faction glyph: Arcane = 4-pointed star, Mechanical = gear, Nature = 3-petal flower, Void = spiral, Military = chevrons, Aliens = hexagon hive, Cypherpunk = bracket-circuit, Infernal = flame, Celestial = sun rays, Psionic = concentric brain-wave arcs, Harmonic = 3-circle network. Stroke-only at small sizes for silhouette legibility; locked variant uses a muted `#444/#666` palette. Hand-drawn art can drop into the same shell later — the emblem signature stays the same.

**Faction tree visual polish**:
- Animated CSS starfield background drifting at 60s/loop with two soft radial color washes.
- Per-tier `↓` dividers between rows so the parent → child topology reads at a glance.
- 2.4s pulsing halo (`box-shadow` keyframe) on every unlockable node so the next available step is visually obvious without a tutorial nudge.
- Each tree node shows its emblem at 56px above the faction name + state badge.

**FactionUnlockSplash** component — full-screen take-over after `attemptFactionUnlock` succeeds. Listens for a new `td-faction-unlocked` window event the unlock flow dispatches. Big 180px emblem with color-tinted drop-shadow glow + 3s glow-pulse animation, faction identity copy, "Begin Campaign" CTA when content is shipped or "Continue" otherwise. Decoupled from the tree screen via the window event so any future unlock surface (campaign-completion route, achievement route) gets the splash for free.

**No bespoke art assets** in this drop. Every visual is procedural CSS / SVG. When real per-faction illustrations and parallax homeworld backgrounds land later, they slot into the same component shells without engine changes.

**Verification**: 431/431 vitest pass (+12 new). tsc clean. Both changelogs updated.

### Mission restrictions enforced + custom counters wired (Plan 14 v1.1)

Cleanup pass on the open deferred items from Chunk A. Two real changes:

**Restriction enforcement**. `noSends` and `noFrontier` mission restrictions were wired into the schema in Plan 10 but had no runtime gates — purchases would silently succeed. Now both the keyboard send paths (`SendPanel` callback) and the DOM-side callbacks (`GameUIStore.onSend` / `onFrontierPurchase`) short-circuit with a "Sends are disabled for this mission." / "Frontier buildings are disabled for this mission." event-log message before the spend hits.

Implementation: `GameModeContext` gained a `missionRestrictions` field. `GameScene` populates it from `missionContext.restrictions` when the scene was launched as a mission. `StandardMode` + `BaseFrontierMode` read `ctx.missionRestrictions?.noSends` / `noFrontier` at the top of every purchase handler.

**Custom counters**. Two new per-mission counters fed into `MissionResult.custom`:

- `sendsBought` — incremented on the existing `sendPurchased` EventBus event. Always-on but only consumed by missions that care (the `sendPurchased` listener was already capturing for LiveCapture, so this is a single extra increment).
- `heroHpMin` — fraction (0..1) sampled once per `update()` frame from `arenaManager.hero.hp / hero.maxHp`. Tracks the lowest the hero ever fell. Skipped when no hero exists.

This lets two Arcane mission star-3 predicates flip from placeholder `() => false` to real conditions:

- **Mission 3 "Hero never falls below 50% HP"** → `r.custom.heroHpMin >= 0.5`
- **Mission 4 "Win without buying any sends"** → `r.custom.sendsBought === 0`

Two other placeholders remain — **Mission 5 "Kill every warlord before halfway"** (needs per-creep distance-traveled tracking) and **Mission 9 "Ally never below 5 lives"** (needs co-op state inspection). Both deferred until the surfaces get the right hooks; players still earn 1-2 stars on those missions via the simpler conditions.

**Verification**: 419/419 vitest pass (+5 new). tsc clean.

### Faction Tree — unlock-via-Shards-and-campaign progression UI (Plan 5)

The visible spine of progression. New `FactionTreeScreen` lets the player see all 11 factions, their unlock requirements, and their current state in the new two-step unlock model. Replaces the previous one-shot Shards spend in FactionSelect.

**Tree shape** (locked with the user in conversation):

```
                Arcane (root, L1, free)
                  /        |         \
        Mechanical (L3) Nature (L3)  Void (L3)         (1000 Shards each)
          /     \         /     \      /     \
      Military Celestial Aliens Infernal Psionic Cypherpunk   (1500 each)
                       \    |    |   /
                       Harmonic (L18, 2000 Shards, requires any 4)
```

**Two-step unlock model**: pay Shards on the tree → unlocks that faction's campaign → beat the campaign → faction becomes playable in every non-campaign mode (Standard, Endless, Battle, etc.). Arcane is the free root and always playable. No rerolls, no refunds.

**State machine** per node (drives the UI badge + CTA):
- `locked_level` — Player Level too low; silhouette + L_ tooltip
- `locked_parents` — parent(s) not yet Shards-unlocked
- `locked_capstone` — Harmonic, needs 4 other unlocks first
- `unlockable` — all gates clear, can spend Shards now
- `campaign_pending` — Shards spent but campaign content not yet shipped (Mech/Nature/Void/specialists at this point)
- `campaign_in_progress` — at least one mission won, not all
- `playable` — Arcane (free root) OR Shards-unlocked + campaign complete OR legacy migration

**Migration safety**: PlayerProfile's legacy migration (Plan 2) was extended — any faction the player already had in `td_store.unlockedFactions` gets pre-marked playable via `legacy_faction_playable.<id>` flags. Veterans keep their full roster on first launch with Plan 5; new players have only Arcane and walk the tree from there.

**Purchase flow** (`attemptFactionUnlock`): checks Shards balance, parent gates, level gate, capstone N-of-any. Switched from legacy `PlayerInventory.ownsFaction` (which still treats `FREE_FACTIONS` of arcane/mech/nature/void/military/celestial as free) to Plan-5-aware `isFactionCampaignPurchased` so the new model wins. Emits `faction_unlock_attempted` / `faction_unlocked` / `faction_unlock_failed` to the existing Plan-1 analytics catalog.

**FactionSelect** rewired — locked factions now tap into the tree screen rather than offering a one-shot Shards spend in place. Cleaner: the tree is the unlock surface, FactionSelect is "pick from your playable factions."

**Menu** now exposes a Factions tile at L3+ (matches the first archetype unlock). Replaces the temporary single-Campaigns tile that Plan 14 v1 used as a stopgap. The tree itself routes to campaign lobbies for any faction whose content has shipped.

New `'faction-tree'` ScreenId. New `src/data/FactionTree.ts` (graph spec). New `src/systems/profile/FactionUnlockFlow.ts` (purchase orchestration). New `src/ui/screens/FactionTreeScreen.tsx` (UI). UnlockGates extended with `isFactionPlayable` / `isFactionCampaignPurchased` / `isFactionCampaignComplete` / `getFactionNodeState`.

**Verification**: 414/414 vitest pass (+25 new). tsc clean. Both changelogs updated.

**Not shipped this plan**: bespoke per-faction emblem art, animated parallax homeworld backgrounds, edge animations between unlocked nodes, audio stings on unlock. Plan 5 v1 ships the structural shell + state machine; the polish art lands as a separate cosmetic-track release. Per-faction welcome splashes also deferred.

### Arcane campaign — first complete 10-mission campaign (Plan 14 v1)

The first piece of campaign content on top of Plan 10's framework. **Arcane Reckoning** — 10 missions where the player commands one of their unlocked factions and fights *against* Arcane creeps + bosses on Arcane-themed maps. Arcane is the free root faction in the Plan 5 tree, so beating this campaign rewards Cores + cosmetics rather than unlocking a new faction. It's the proof-of-concept demo that validates the unlock-via-campaign loop before the Mechanical campaign (Chunk C) lands with real faction-unlock stakes.

**Mission lineup** (v1, no Plans 11/12/13):

| # | Archetype | Map | Notes |
|--:|-----------|-----|-------|
| 1 | restriction | plains | First 4 towers only — soft opener |
| 2 | standard | serpentine | 15 waves, winding path |
| 3 | hero_vs_boss | hero_plains | Arcanist hero vs Archmage NPC |
| 4 | restriction | fortress | No walls allowed (swap-in for Base Defense) |
| 5 | boss_rush | crossroads | 5 boss-only waves on hard |
| 6 | speedrun | serpentine | 20 waves, time-attack |
| 7 | frugal | islands | 0.5× gold, 6-tower cap |
| 8 | standard | spiral | 25-wave siege (swap-in for Attacker) |
| 9 | coop_with_bot | circle_2p | Co-op with bot ally |
| 10 | final_showdown | siege | 30 waves, hard, the closer |

**Star objectives** per mission: 1 star = win, 2 = win + bonus condition (no leaks / fast clear / lives remaining etc.), 3 = stricter condition (perfect run / under N minutes etc.). Stars are monotonic (replays only upgrade). A handful of star-3 predicates are placeholder `() => false` where the underlying counter doesn't yet exist — hero HP-floor tracking, send count, per-creep "killed before halfway" markers. Players still earn 2 stars on those missions via the simpler condition; the 3-star path waits on a counter-instrumentation pass.

**Story tone** is terse-mechanical medieval-fantasy report style. Each mission has ~50 words of narrative — a coalition pushing back against an Arcane invasion in stages. No in-character flourish, no internal canon hardlock — keeps each future campaign's lore self-contained.

**Menu integration**: a new Campaigns tile on `MenuScreen` shows up at Player Level 7 (matches the existing `MODE_UNLOCK_LEVEL.campaign` gate). Opens the Arcane lobby directly. Plan 5's faction tree later supersedes this single tile with the full tree picker.

**Restriction enforcement** in GameScene at the placement gate: `allowedTowerIds`, `allowedFactions`, `noWalls` (filters out `mech_wall` / `mil_sandbag` / `mil_wire`), `maxTowers` (counts non-walls only). Sends + frontier restrictions are wired in the schema but not yet enforced — wired in Chunk C alongside the Mechanical campaign.

**Maps** are existing standard maps (plains, serpentine, fortress, crossroads, islands, spiral, circle_2p, siege, hero_plains). Bespoke Arcane-tileset maps deferred to a polish pass once Chunk C ships and we have content authoring tooling.

**Verification**: 389/389 vitest pass (+15 new). tsc clean on client + server. Both changelogs updated.

### Campaign framework — mission archetypes, MissionRunner, sub-scene lobby (Plan 10)

Foundation for the Arcane / Mechanical / future campaigns. Ships the *invisible* infrastructure — schema, runtime orchestrator, lobby UI, profile state — without any campaign content. Plan 14 (Arcane) and the Mechanical campaign land next as content drops on top of this framework.

**Schema** (`src/data/campaigns/CampaignDef.ts`). A campaign is 10 missions targeting one faction. Player fights *against* that faction in its tileset; beating all 10 unlocks playing AS that faction. Each mission picks a `MissionArchetype` and applies overrides — waveCount, difficulty, starting gold (delta or multiplier), lives, hero, modifier, restrictions (allowedFactions / allowedTowerIds / maxTowers / noWalls / noSends / noFrontier / forceHeroId). Star objectives are predicates evaluated at game-end against a `MissionResult` snapshot (won / wave / durationMs / livesRemaining / livesStart / goldRemaining / goldEarned / towerCount / perfectRun / custom counters).

**Archetype catalog**. 8 v1 archetypes that reuse existing MatchModes:
- `standard` — basic; 15 waves on Normal
- `boss_rush` — 10-wave hard; campaigns swap creep mix at wave-script time
- `speedrun` — 20 waves, time-attack scoring
- `frugal` — 15 waves, 0.5× starting gold, 6 tower cap
- `hero_vs_boss` — Hero Defense base mode, 5 waves
- `coop_with_bot` — Circle Co-op base mode for solo practice
- `final_showdown` — 30 waves, hard
- `restriction` — Standard with allowedTowerIds / noWalls etc.

Plus 3 stubs (`base_defense`, `attacker`, `heist`) reserved for Plans 11/12/13. Stub archetypes refuse to launch; the lobby surfaces them as "Coming Soon."

**MissionRunner** orchestrates a single run. `start(campaign, missionIdx)` resolves archetype defaults + mission overrides into init data, threads a `MissionContext` through `UIBridge.startScene('GameScene', ...)`, and emits `mission_started`. GameScene applies the gold / lives / wave overrides at init and, at game-end, calls `MissionRunner.finalize(result)` — which evaluates star predicates (1 = win, 2 = win + objective, 3 = perfect run), calls `PlayerProfile.recordMissionResult`, and emits `mission_completed` / `mission_failed`. Final mission completion fires `campaign_completed`.

**GameScene threading**. Init signature accepts `missionContext` + `missionGoldStart` + `missionGoldStartMult` + `missionLives`. Mission lives override beats both tutorial mode (99) and DraftModifier overrides. Gold delta + multiplier can both apply (delta first, then multiply by current). Game-end imports `MissionRunner` lazily and calls `finalize` only when the scene was launched as a mission.

**`CampaignLobbyScreen`** — Preact full-screen lobby per faction. Linear 10-mission card list with star ratings (★/☆), archetype badge per card, locked silhouettes (mission N is locked until N-1 has ≥1 star), pre-mission story modal showing the mission's narrative intro + objective list before launching. Completion banner ("Campaign Complete") with the campaign's `outro` copy when all 10 missions are won. Faction color theming pulled from `FACTIONS[id].primaryColor`. New `'campaign-lobby'` ScreenId in UIBridge.

**`PlayerProfile.campaignProgress`** reshaped from `{ factionId → count }` to `{ factionId → { missionIdx → stars } }`. Helpers: `getMissionStars`, `getCampaignProgress`, `getCampaignTotalStars`, `isMissionUnlocked`, `recordMissionResult`. Stars monotonic — replay can never downgrade. Mission N+1 unlocks at ≥1 star on mission N.

**Analytics + server**. New events: `campaign_lobby_opened`, `mission_started`, `mission_completed`, `mission_failed`, `campaign_completed`. Server's per-event dim list extended with `campaignFactionId` + `archetypeId`. Summary `dimQueries` adds `campaignViews` / `missionsByFaction` / `missionsByArchetype` / `missionFailsByFaction` breakdowns.

**Verification**: 374/374 vitest pass (+13 new). tsc clean on client and server.

**Not shipped**: campaign content (Arcane / Mechanical / etc.). Lobby UI gracefully shows "no campaign loaded" if opened without a `data.campaign` payload.

### Tutorial extensions — economy / vs-CPU / JIT / faction briefs / Help carousel (Plan 4)

Rounds out the onboarding surface beyond Plan 3's FTG. New player or returning, every tutorial concept now has a JIT or opt-in track behind it. Per the roadmap user calls: gentle (no drama), real games (not just primer screens), terse voice (no flavor padding).

**Tutorial 2 — Economy** (`tutorial_economy`). Four-wave embedded lesson on Hero Plains in tutorial mode (99 lives, can't fail). Teaches the three income sources in order: kill gold (wave 1), frontier buildings (wave 2), sends (wave 3), synthesis (wave 4). Reached from the ? Help carousel and via an end-of-FTG CTA. No auto-prompt — the user explicitly picked the gentle approach over the wave-4-spike "drama" alternative.

**Tutorial 3 — vs CPU** (`tutorial_vs_cpu`). Real 5-wave Versus session against the existing `BalancedBrain` CPU opponent. Routes through the lobby's existing `startVsCpu` flow via a window flag (`__tutorialVsCpuQueued`) — Lobby auto-runs setup, queues `waveCount=5`, and calls `TutorialManager.queueInGameTrack('tutorial_vs_cpu')` right before scene-switch so the 10s pendingAfterMatchLoad TTL doesn't expire while the player is picking a faction. In-game coach marks cover the three Versus-specific surfaces: sends-go-to-opponent, opponent minimap, ready vote.

**JIT (just-in-time) lessons.** Five new single-step scrimless popovers fired the first time the player encounters each archetype outside of a scripted tutorial: flying creeps (ignore the maze), regenerators (heal between hits), mage creeps (auras buff allies), bosses (cost 5 lives), and leaks (a creep made it past your towers). Idempotent via `PlayerProfile.flags.jit_seen.<concept>`. Suppressed during active tutorial tracks so they don't collide with the scripted lesson. Wired off the existing `creepSpawned` and `creepReached` EventBus events with a `mapCreepTypeToJITConcept` switch.

**Faction briefs.** The old single-line "Key Tip" expanded to a 5-line teaching block per faction: *identity / opener / key tower / what to avoid / how you win*. 11 factions × 5 steps each, terse-mechanical voice — no flavor padding (the picked option). Each faction takes ~30 seconds to read. Auto-fires once per faction the first time it's picked in FactionSelect.

**Skip-all-faction-briefs toggle.** New global persistent setting — when on, every `faction:*` auto-trigger early-returns in `TutorialManager.maybeAutoStart`. Reachable via a checkbox in the Help carousel's "All Tutorials" view. Player can still replay any specific brief on demand. Stored in `TutorialPersistence.skipAllFactionBriefs`.

**Help carousel + basics rewrite.** Replaces the old "?" track-list drawer with a 6-card How To Play carousel — *Mazing / Income / Factions / Modes / Sends / Online*. ≤40 words per card, plain teaching voice. The carousel is the default view; an "All Tutorials →" link swaps to the full replay list. The legacy `basics` track copy was rewritten — the user-flagged "What's Different: Mazing / What's Different: Income" framing dropped (read like marketing), now reads as a normal walkthrough. End-of-`basics` CTA now launches the FTG instead of the longer tutorial_match.

**No new analytics events** — Plan 1's `tutorial_track_started/completed/quit` plus `tutorial_step_seen/completed/skipped` already cover Tutorial 2 / 3 / JIT / brief funnels at the schema level. The new track ids show up automatically in summary `dim:` breakdowns by `trackId`.

361/361 vitest pass (+14 new). tsc clean on client. Server unchanged this plan.

### First Tutorial Game (FTG) splash + slim onboarding track (Plan 3 of progression roadmap)

Replaces the menu-first onboarding with a contained tutorial-game-first flow. Net-new players now see a single splash card before the menu — large **Play Tutorial (~3 min)** button, small **Skip**. Tap Play and you go straight into a 5-minute scripted Arcane round on a single straight-corridor map. Tap Skip and you go to the menu, never re-prompted.

Per the user-flagged "tutorial game mode has too much in it": the new `ftg` track is **mazing + towers ONLY**. Eight steps total — welcome, pick Bolt, place, mazing reveal, pick Bolt again, extend the maze, start wave 1, done. No frontier, no sends, no draft, no economy lesson. Income/sends introduction is deferred to Plan 4's separate `Tutorial 2` (Economy) and `Tutorial 3` (vs CPU) tracks.

The existing longer `tutorial_match` track (covers economy + sends + frontier) is preserved as a Help-menu replay option but no longer the default first-time experience.

Reuses the existing `TutorialMode` (99 lives, +250 starting gold) and the existing `tutorial` map. No new mode or map needed — Plan 3's value is the framing and the slimmer script.

**On FTG complete**: `PlayerProfile.markFirstGameComplete()` sets the `first_game_complete` flag (so the splash never re-prompts on this device) and grants a one-shot 200 XP bonus that crosses L1 → L2 cleanly so the player immediately sees the unlock loop from Plan 2. Quitting the FTG mid-game returns to menu.

**Migration**: legacy players (with `gamesPlayed > 0`) were already pre-marked at Plan 2 migration time as `first_game_complete=true`, so they never see the new splash — they go directly to menu like before.

**Existing `basics` menu walkthrough**: no longer auto-fires on cold boot. Still available via the Help menu's `?` button. The user-flagged "What's Different" framing in basics is left for Plan 4 to overhaul.

Server analytics already sliced `splash_play_tapped` / `splash_skip_tapped` from Plan 1, so the splash decision funnel is queryable from day one.

+10 unit tests covering the FTG track shape (8 expected step ids, no economy steps), `markFirstGameComplete` idempotency, and the migration path. 347/347 vitest pass. tsc clean.

### Player Profile + Player Level + hidden-content menu (Plan 2 of progression roadmap)

Builds the spine of long-term progression. New permanent global Player Level — distinct from the seasonal Battle Pass — gates the modes / maps / future faction-tree unlocks. Per the roadmap's user direction: **hide locked content** in the menu, **keep the faction list visible** (silhouettes come with the faction tree, Plan 5). The player should always see the next thing they're about to unlock.

XP curve is `200 × level` per step. Standard 30 win on Normal = 150 XP. Hard +50%, Insane +100%. First-time faction +50, first-time map win +25. Defeat at wave 5+ awards 10 XP so unlucky runs aren't completely empty. L20 takes ~250–300 games — paced for "always something next week."

**Mode unlock levels**: Endless L5, Hero Defense L8, Essence (Battle) L9, Versus L10, Co-op L12, Gauntlet L14. Career L15 and Campaign L7 are reserved for their own future plans.

**Map unlock levels**: Crossroads L2, Fortress L4, Serpentine L5, Islands L6, Random L6, Gauntlet L8, Spiral L10, Siege L12.

**Cores currency** added (parallel to Shards). Earned in Career mode (Plan 15) — spent on tower-chip upgrades (Plan 16). The hard rule is that Cores are never sold for money. That separation is what keeps the random-chip-token loop from feeling like pay-to-win.

**Level-up modal** — full-screen take-over after each game-end with the new level + the list of unlocks revealed. Same modal handles the one-shot "Welcome back: starting at level X" banner for legacy players migrated from `td_store.gamesPlayed`. Migration is conservative (1 game ≈ 1 level, capped at L20) so nobody feels demoted.

Every analytics event now auto-includes `playerLevel / cores / shards / unlockedFactionsCount` via the player-context hook landed in Plan 1.

**Save format**: new `td_profile` localStorage key, deliberately separate from `td_store`. A Battle Pass season rollover wipes the seasonal slice; the spine of progression survives.

New events: `profile_initialized`, `profile_migrated_from_legacy`, `xp_awarded`, `level_up`, `unlock_revealed`, `menu_locked_tile_tapped`. +30 unit tests on the XP curve + unlock gates.

### Telemetry foundation (Plan 1 of progression roadmap)

Foundation work — every later progression plan depends on being able to measure whether it's working.

Typed analytics catalog (`AnalyticsEvents.ts`) with ~30 event shapes covering game lifecycle, onboarding, mode lifecycle, progression, monetization, encyclopedia, and achievements. New `Analytics.track<E>(name, payload)` typed entry point. Legacy `event(type, data)` preserved for back-compat — existing callsites unchanged.

Every event now carries `platform`, `sessionId`, `ts`, and (after Plan 2) the player-level context. Stripped `undefined` fields before send so the server schema (`string | number | boolean`) stays clean.

New `?debug`-gated `AnalyticsDebugPanel` — fixed bottom-left ring buffer of the last 200 events with filter + copy-as-JSON. Works even when network analytics are opted out, useful for verifying telemetry without a backend dashboard.

Wired the high-leverage events that don't need later plans: tutorial track start/complete + step seen/completed/skipped + quit, Battle Pass XP awards + level-ups + premium purchase + reward claims, `mode_entered` / `mode_exited` with `durationMs`, cold-boot `app_boot`, `menu_view`. Future plans wire their own events at landing time.

**Server side** (`server/src/index.ts`): schema docstring rewritten as a comprehensive event catalog, per-event dimension list extended with `trackId`, `stepId`, `factionId`, `route`, `unlockType`, `category`, `id`, `currency`. The summary + history endpoints now surface 17+ new event types and break down tutorial funnels by track, faction unlocks by route, achievements by id, and purchase mix by currency. Per-event KV cost stays approximately flat — events skip cheaply when they don't carry the dimension field.

## 2026-04-28

### Faction picker: Random renamed to Chaos, new "roll a real faction" Random added

The old `random` faction (rotating tower + frontier pool, 6 random towers each wave from all factions) is renamed to **Chaos**. The new `random` is a UI-only picker token — clicking it on the faction-select screen rolls one of the 11 real factions uniformly (Arcane / Mechanical / Nature / Void / Military / Spawn Aliens / Cypherpunk / Infernal / Celestial / Psionic / Harmonic, excluding Chaos itself) and substitutes the resolved id before any downstream screen sees it.

The motivation: `random` previously meant "play the rotating-pool meta-faction" with no way to ask the game to pick a real coherent faction for you — useful when capturing training data across factions you don't want to choose between, or just for variety.

Single-source resolution lives in `FactionSelectScreen.selectFaction` via the new `rollRandomRealFaction()` helper and the `REAL_FACTIONS` constant on `Factions.ts`. Every place that previously special-cased `=== 'random'` for the rotating-pool mechanic now special-cases `=== 'chaos'` instead — `~30 call sites updated across GameScene, FrontierManager, FrontierBuildings, TowerTypes, PlayerInventory, StoreDefinitions, LobbyScene, CircleLobbyScreen, EncyclopediaScreen, HeroSelectScreen, TutorialTracks, SkinEditorApp, and the matching test fixtures. Map-side `'random'` (for randomly-generated maps) is unrelated and untouched.

For training-data captures the resolution happens before the match starts, so each capture file is tagged with the real resolved faction (e.g. cypherpunk, harmonic) — distribution stays clean against the bot harness.

### Human captures v3: dropped modifier-tainted data, banked one clean Cypherpunk match

User flagged that the previous captures (`mech_games_human.jsonl`, `mixed_2026-04-26_human.jsonl`) predate the modifier-lock fix landed yesterday, so they may have been recorded with a DraftModifier active — distribution-tainted relative to the bot harness which always runs `modifier=null`. Dropped both files.

First clean capture: `cypherpunk_2026-04-28_human.jsonl` — one Cypherpunk match (normal, win at W20). 408 rows, decision mix `place:206 / send:198 / sell:4`. The play was distinctive: send-spam economy in W5–W10 (peaked at 59 standard sends in one wave) followed by a 100+ tower flood in W16–W20 (mostly Pings).

**Did not retrain on it.** Both `--human-weight=200` (CLAUDE.md's <500-rows tier) and `--human-weight=50` produced bit-identical regressions of -7 net cells against the prior committed model:

| faction | best of existing | prior LearningBrain | retrain attempt | Δ vs prior |
|---|---|---|---|---|
| arcane | greedy 50/50 | 50/50 | 49/50 | -1 |
| infernal | synergy 50/50 | 50/50 | 48/50 | -2 |
| cypherpunk | aoe_focus 41/50 | 41/50 | 39/50 | -2 |
| psionic | psionic 18/50 | 2/50 | 0/50 | -2 |
| harmonic | harmonic 47/50 | 45/50 | 45/50 | 0 |
| (other 6 cells unchanged at 50/50 or 0/50) | | | | |

xgboost hit the same local minimum at both weights — the captured strategy is too narrow (single game, single faction, single send type, no frontier) to act as good gradient. Notably it regressed *cypherpunk itself* by 2 cells, which is the canary that the model isn't generalising from this data.

Capture is checked in for the next ingest pass once we have ≥4–5 matches across different factions / strategies. Model on disk is the prior baseline, untouched.

## 2026-04-27

### Balance: Firewall slow 0.35 → 0.50

Firewall's `slowFactor` was 0.35 (creep at 35% speed = 65% slow), one of the heaviest single-source slows in the game. Combined with 35 dps, the beam scales bimodally: a perpendicular crossing deals ~21 damage (fine), but routing the path *along* the beam corridor turns the segment into a 280-damage death zone — broken with clever placement.

Bumped `slowFactor` to 0.50 (50% slow). Beam-along-path damage drops from ~280 → ~196; perpendicular crossing barely changes (~21 → ~17). Still tactically meaningful, no longer a path eraser. DPS untouched for now — re-evaluate after a few sessions.

### Capture-aware Draft: modifiers suppressed when training capture is on

Headless harness runs `modifier: null` for every match in the bot dataset (~515k turns). If a player records gameplay with capture enabled and picks a DraftModifier (Gold Rush +50g, Glass Cannon, Discount, etc.), those rows show up in human captures with state distributions the bot half can't match — the model gradient gets dominated by the no-modifier majority and the modifier dimension carries almost no signal.

Cleanest fix: gate the Draft screen on `isCaptureEnabled()`. When capture is on, replace the modifier picker with a single explanatory card ("Modifiers disabled — toggle capture off in Settings to pick a modifier") and a Continue button that picks `null`. The user can always disable capture if they want to play with a modifier; we just don't pretend those games are useful training data.

If/when the harness grows DraftModifier support and the bot dataset is regenerated 9× to cover each bucket, lift this gate in lockstep. Documented in CLAUDE.md alongside the existing capture-ingest playbook.

### Fix: Firewall (and any tick-based DoT) no-op on high-refresh-rate displays

`Creep.takeDamage` rounded the incoming amount via `Math.round(amount × amp)` and bailed if the result was ≤ 0. On a 60 Hz display the Firewall beam's per-frame damage `35 × 16/1000 ≈ 0.56` rounded to 1 every frame and worked. On a 144/180/240 Hz display, delta drops to ~5–7 ms, per-frame damage drops below 0.5, `Math.round` floors it to 0, and the early-return wiped the entire beam. Same shape would have also hit any direct-fire path that ever fed fractional damage in.

Replaced the `Math.round` step with a per-creep `_dmgDebt` accumulator that flushes only the integer portion each call and carries the fractional remainder forward. Sub-1-hp slivers now accumulate to real damage matching the requested DPS regardless of frame cadence, integer-damage callers are unaffected (debt is already empty so `floor(N + 0) === N`), and displayed HP stays integer-clean. The DoT path (`StatusEffects.getDotDamage`) was already doing this — `takeDamage` is now consistent.

Stripped the temporary `[firewall] hit/tick/linked/no partner` console traces; they did their job.

### Perf: shared creep overlay graphics

Spawning 10–15 sends at once dropped a lot of frames, and the lag persisted while the creeps were just walking — i.e. before any tower was firing at them. The cause was per-creep `Phaser.GameObjects.Graphics` objects: every creep ran `this.graphics.clear()` plus a stack of `fillRect` / `strokeCircle` / `fillEllipse` calls each frame. Phaser's WebGL batcher batches shapes within one Graphics, but each Graphics is its own render entry — 100+ creeps meant 100+ separate draw entries.

Now there's a single shared overlay owned by `CreepManager` (`setOverlay`), cleared once per frame and painted by every living creep via the new `Creep.drawInto(g)` method. Per-creep `graphics` field is gone, along with the `graphics.destroy()` calls in `Creep.update` / `takeDamage` / `killCreepForRevive` / scene-reset paths. Sprite handling is unchanged (Phaser already batches sprites by texture). All 307 tests pass; the headless `_isHeadless` short-circuit still skips draw work entirely outside the browser.

### Non-stacking auras: best contribution wins

`faction_speed_aura` (Aliens Spawner), `commander_aura` (Aliens Swarm Commander), and `overclock_buff` (Cypherpunk Quickener) were applying their buffs via `addOrRefreshTrait`, which is last-write-wins — two overlapping sources would arbitrarily pick whichever ran last in the update loop. Added a `setBestBuff` helper alongside the existing `accumulateBuff`: same per-frame `_setAt = ctx.time` tag, but each subsequent same-frame source keeps the higher `score` instead of accumulating. So a Lv3 Spawner adjacent to a Lv1 Spawner now wins the rate buff for the shared neighbour rather than depending on iteration order.

Left the Conduit `shareAura` / re-emit paths on the old helper — they write to the same trait IDs as the *stacking* direct Resonator/Quickener auras, and converting them in isolation would trigger the per-frame reset mid-frame and clobber stacked direct contributions. Worth a separate cleanup pass on the harmonic-aura plumbing before flipping that.

### Tower dock + info panel UI polish

- **Unaffordable cost text was nearly invisible** (`#664422` on the dim slot). Brightened to `#c89a44` so the player can still read the price tag while the slot itself stays desaturated.
- **Upgrade button always rendered green** even when the player couldn't afford it, leading to mis-clicks that did nothing. Now reads current gold, sets `disabled` plus a new `.action-disabled` style (grey, `cursor: not-allowed`), and the click is gated.
- **Selected tower wouldn't deselect** when the user pressed × on the mobile floating card or collapsed the tower section / opened Economy on desktop — a 250ms info-refresh in `GameScene.update` re-pushed the snapshot every tick and reopened the panel. Added `GameUIStore.requestDeselectTower()` plus an `onDeselectTower` callback that GameScene wires to `enterNoneMode()`, so the inspect mode tears down (range circle clears, selection clears) the moment the user dismisses the panel.

## 2026-04-26

### Live capture: sends, frontier purchases, frontier post-purchase actions

Discovered that `LiveCapture` only recorded tower place / upgrade / sell — sends and frontier buildings were silently dropped, so every human-recorded match was missing entire categories of strategic decisions. Fixed end-to-end:

- **T1 — purchases**: `GameScene` now subscribes to `sendPurchased` and `frontierPurchased` events and forwards them to `LiveCapture.recordAction`. `HumanReplayBrain` translates the captured `decisionRaw` back into `send` / `frontier` decisions when replaying.
- **T2 — frontier management**: New `BotDecision` kind `frontierManage` for post-purchase actions (overcharge / dig / harvest, single-target via `idx` or batch via `defId`). `BotAI` driver dispatches via a new `frontierActionCallback`; `BaseFrontierMode` emits a `frontierActionPerformed` event after each human or bot action; `GameScene` captures it; `HumanReplayBrain` and `HeadlessMatch.applyDecision` both replay it. So the same decision shape now flows through human capture, bot inference, and the headless harness.

Existing recorded data (everything before this commit) is missing these rows — re-record after this lands.

### Sends ROI on Game Over screen + per-wave attribution

Mirror of the Frontier ROI work — sends now have a `Sends Earned` cumulative-gold stat alongside the existing per-wave-rate `Send Income` line, plus a `Sends ROI` percentage. ROI is `(sendsEarned / sendsSpent) × 100`, coloured teal when ≥100% and red when below.

Required adding `sendsEarned: number` to `GameStats`, a `recordSendsEarned()` method on `StatsTracker`, and a per-wave hook in each mode's `onWaveCleared` that reads `incomeMgr.getBreakdown().sends` and accumulates it. `IncomeManager.collectWaveIncome()` also tracks `totalSendsRealized` / `totalFrontierRealized` so future surfaces (mid-match income readouts, leaderboard feeds) can read realised gold per channel without rewiring callers.

### Adjacency auras stack instead of replace

Two Blossoms next to one Resonator now contribute *both* their damage / fire-rate buffs instead of the second one overwriting the first. Same fix for Mana Drain's `spell_amp`. Implementation: per-frame tag (`_setAt = ctx.time`) on the buff trait — first call each frame resets the bucket, subsequent same-frame calls add. TTL still drops the buff if no aura source is adjacent next frame, so coverage holes still penalise the player.

Affects every `adjacency_buff` and `spell_amp` source in the game (Nature Blossom, Arcane Mana Drain, anything else on the same trait id).

### Spore: flat AoE pulse + 2% / 2.5% / 3% scaling poison

Spore (Nature, 100g) clarified and slightly buffed:

- Each fire pulses 8 / 14 / 22 damage to **all** creeps in range (was 5 / 8 / 12 — under-tuned vs other 100g area towers like Acid 100g 8 dmg + splash + shred).
- Poison persists at 2% HP/s base; upgrades now scale to 2.5% (L2) and 3% (L3) — was 2% / 2.3% / 2.6% under default per-level scaling.
- Description rewritten: was "Poisons ALL creeps near tower. 2% HP/s." → "8 dmg pulse to ALL creeps in range every 1.5s + 2% HP/s poison. Upgrades scale poison to 2.5% / 3% HP/s."

Implementation hung an optional `scalePerLevel` field on the `poison_dot` trait (default 0.15 — preserves existing scaling for nature_viper, alien_stinger, alien_acid). Spore overrides to 0.25 to land the 2/2.5/3 cadence cleanly.

### Bug fix: Game Over screen "Frontier Returned" / ROI showed 0g even with steady income

`StatsTracker.recordFrontierEarned()` was only being called for the *bonus* slice (dig-depth, grow-stacks, gamble rolls) returned from `FrontierManager.onWaveEnd()`. Steady-income buildings (Manor, Vault, Sacred Grove pre-harvest, etc.) flow through `IncomeManager.frontierIncome` → `collectWaveIncome()`, which only logged it under generic `goldEarned`. Result: a player could invest 2,250g in steady frontier buildings, earn thousands back over the match, and the stats screen still showed `Frontier Returned: 0g` and `Frontier ROI: 0%`.

Fix: `BaseFrontierMode.onWaveCleared` now reads the `frontier` slice from `incomeMgr.getBreakdown()` before `collectWaveIncome()` and records it as `frontierEarned` separately. ROI calculations now match the gold the player actually earned from frontier holdings.


### LearningBrain v2: one brain, 9/11 normal cells matched (action-value regression)

First end-to-end run of the learning-brain pipeline. Trains a gradient-boosted-tree regressor offline (Python / xgboost) on per-decision (state, action, outcome) tuples captured from the headless harness, then walks the JSON model in pure TS at inference. Single brain that pilots all 11 factions.

**Pipeline:**
- `src/systems/bots/learning/RecorderBrain.ts` — wraps any brain, captures features per decide() without side effects on decisions.
- `scripts/generate-training-data.mjs` — runs each of 10 brains × 11 factions × 20 seeds = 2200 matches, writes ~515k turn rows to `ml/training-data/turns.jsonl` (~17 min wall, sequential).
- `ml/train.py` — xgboost binary-logistic, max_depth=6, eta=0.1, scale_pos_weight (~1.83) for class balance, group-by-match train/val split. Early-stops at ~150 trees. Final val AUC ~0.998.
- `models/brain-q-model.json` (committed, ~585KB) — xgboost JSON dump wrapped in our trainingMeta header.
- `src/systems/bots/learning/TreeInference.ts` — pure-TS recursive walker, ~50 LoC, microseconds per prediction. Handles xgboost ≥3.0's stringified-array `base_score` format.
- `src/systems/bots/brains/LearningBrain.ts` — at decide() time, asks 10 sub-brains for proposals, scores each `(state || action || proposer-id)` through the model, returns argmax-Q.

**v2 validation (n=50 per cell):**

| faction | best of existing | LearningBrain | Δ |
|---|---|---|---|
| arcane | greedy 50/50 | 50/50 | 0 |
| nature | rush 50/50 | 50/50 | 0 |
| void | greedy 50/50 | 50/50 | 0 |
| military | rush 50/50 | 50/50 | 0 |
| infernal | synergy 50/50 | 50/50 | 0 |
| celestial | greedy 50/50 | 50/50 | 0 |
| cypherpunk | aoe_focus 41/50 | 41/50 | 0 |
| harmonic | harmonic 47/50 | 45/50 | -2 |
| psionic | psionic 18/50 | 2/50 | -16 |
| mechanical | balanced 0/50 | 0/50 | 0 |
| aliens | balanced 0/50 | 0/50 | 0 |

**9/11 cells match-or-near best-of-existing.** Net Δ = -18 across all cells, driven entirely by psionic.

**v1 → v2 gap was caused by missing proposer-id feature.** v1 action features encoded WHAT decision was emitted but not WHO proposed it, so identical "place Resonator on harmonic" decisions from BalancedBrain (loss) and HarmonicBrain (win) had identical features and got averaged-down Q. Adding a 10-dim proposer-brain one-hot (action features 19→29) let the model differentiate. Cypherpunk recovered 13→41, harmonic 0→45.

**Why psionic still drops:** PsionicBrain itself only wins 18/50 in training data, so the model's signal for psionic-specialist proposals is noisier than for harmonic (45/50). Better: oversample winning brain×faction pairs in next data generation, or train a per-faction sub-model for psionic.

**Operational notes:**
- Retrain workflow: `node --import tsx scripts/generate-training-data.mjs && python3 ml/train.py ml/training-data/turns.jsonl models/brain-q-model.json` (~30 min wall total).
- Game ships without Python — model JSON is loaded by `TreeInference.compileModel`. The Python training script is dev-only, lives in `ml/`.
- LearningBrain falls through to BalancedBrain if the model file is missing or has the wrong feature shape (e.g. after a feature schema change). Verified with smoke test (1/20 wins with no model = matches BalancedBrain default).

### Brain-tuning session summary (8/11 normal cells solved at ≥80%)

Ran a multi-day exploration to push BalancedBrain (and other brains) past their default win-rates across the 11 factions. Approach evolved through three phases:

**Phase 1 — L1+L2 hyperparameter search.** Refactored BalancedBrain to take 12 numeric tunables, then 3 categorical structural toggles. Built a μ+λ ES search loop with persistence, plateau/drift termination, warm-start support, holdout validation, and survival-depth fitness fallback for all-zero plateaus. Same loop later applied to GreedyBrain (2 params) and AOEFocusBrain (7 params). Lifts: arcane|normal 8% → 100%, void|normal 0% → 98%, infernal|normal default → 98%, celestial|normal 0% → 100% (with greedy).

**Phase 2 — Coverage scan.** Realised we'd been doing duplicate work tuning BalancedBrain on cells where rush/synergy/aoe_focus already win at defaults. Cross-brain × cross-faction default scan revealed nature/military/infernal solved by RushBrain or SynergyBrain at zero-tuning, and cypherpunk near-baseline with default AOEFocus. Lesson: survey first, tune second.

**Phase 3 — L3a specialised brains.** Built per-faction brains (HarmonicBrain, MechanicalBrain, AlienBrain, PsionicBrain) using existing BotDecision kinds + richer internal state. Results validated a clear rule: **specialised brains pay off iff the faction has a unique mechanic the existing primitives can't model.**
- HarmonicBrain (range-based aura stacking): 0% → 93% ✅
- PsionicBrain (slow_aura + true-damage compounding): 1-16% → 35-40% ⚠ partial
- MechanicalBrain (no unique mechanic, just diverse towers): matches Balanced default, no improvement ✗
- AlienBrain (raw-damage shortfall, not strategy fit): worse than greedy default ✗

**Final coverage at normal:** 8/11 cells at ≥80%, 1 partial (psionic 35-40%), 2 stuck (mechanical, aliens). Stuck cells likely need balance work or true driver-level primitives (sell-and-rebuild, expiry-aware-replace) — not more hand-crafted brains.

**Infrastructure committed:**
- `scripts/brain-search.mjs` — multi-brain hyperparameter search CLI
- `scripts/sweep-factions.mjs` — orchestrator for faction × normal sweeps
- `scripts/brain-coverage.mjs` — default-config win-rate matrix scan
- `scripts/ramp-sweep.mjs`, `scripts/all-brains-hard.mjs`, `scripts/all-factions-hard.mjs` — diagnostic tools
- `src/headless/brain-search/BrainSearchManager.ts` — μ+λ ES with persistence + adaptive termination
- `src/headless/brain-search/{Balanced,Greedy,AOEFocus}BrainSchema.ts` — per-brain search schemas
- `src/systems/bots/brains/BrainHelpers.ts` — shared placement utilities (placeAtBestCoverage, placeInBuffZone, placeAtMaxStack, bestUpgradeInBuffZone)
- `src/systems/bots/brains/{HarmonicBrain,PsionicBrain}.ts` — specialised brains
- `brain-baselines/` — winner JSONs for each solved cell (greedy, balanced, rush, synergy, aoe_focus, harmonic), 12 baselines total

**Balance change shipped from this work:** Hard difficulty toughnessPerWave 0.13 → 0.05, after diagnostic sweeps showed the original was 0/11 winnable for any default brain. The 0.05 ramp keeps hard genuinely difficult (still 1/11 winnable at default — celestial with greedy 26%) without being a 0% wall.

**Next direction:** Building a learning-brain architecture (regression-based) rather than continuing to hand-craft per-faction brains. The L3a results have confirmed where specialised brains earn their keep and where they don't; the natural next step is a system that learns the right strategy per cell from training data instead of requiring human-coded decision trees.

### Specialised brain: PsionicBrain — 1%/16% → 35-40% on psionic|normal (partial)

Second specialised brain. Builds on the BrainHelpers utilities introduced with HarmonicBrain.

**Why this works partially:**
Psionic's Terror tower (80g) is a 3.5-tile slow_aura field that halves creep speed AND deals true damage. Probes (20g, true damage) placed inside Terror's range get effectively-doubled DPS (slowed creeps spend twice as long per tile). Generic brains never made this connection — greedy spammed Probes alone (16% / avgWave 19.4); BalancedBrain stalled at 1% / avgWave 15.

**Why not more than 40%:**
The brain reaches avgWave 19.6 — losing on the final wave consistently. To push past 50% likely needs either:
- Balance change (Probe damage bump, Terror cost reduction), OR
- Driver-level primitives like sell-and-rebuild that the brain layer can't access.

Iteration history (commits not retained):
- Mesmer (45g, confuse 1.2s) tested and dropped — underperformed an extra Probe in the slow zone.
- Second Mind Spike + earlier second Terror tested — actively worse (5-10% wins) because they ate Probe-spam budget.
- Overmind lives gate lowered 15→10 — no measurable change (gold gate, not lives, was the binder).
- Mind Spike upgrade priority moved to first — no change (only 1 Mind Spike, levelled fast).

Committed as a documented partial win — meaningful improvement (+19 to +24 percentage points), future iteration target. No baseline file generated since 35-40% is below the 80% threshold.

Cumulative ≥80% normal coverage stays at 8/11. Stuck cells: mechanical, aliens, and now psionic at 35-40% (close but not landed).

### Specialised brain: HarmonicBrain — 0% → 93% on harmonic|normal

First L3-phase specialised brain. Lives entirely in brain code (no driver / BotDecision changes); uses standard `place` and `upgrade` decisions but with strategy-aware internal state.

**Why generic brains failed on harmonic:**
Harmonic auras are RANGE-based (Amplifier range 4, Quickener range 4, etc.) so an aura buffs every tower within ~4 tiles. The existing `auraAdjacencyBonus` heuristic in BalancedBrain checks Chebyshev-1 adjacency only — completely wrong proximity model. Greedy ignores auras entirely. Result: every generic brain got 0% on harmonic|normal at default and at L1+L2 tuning, despite reaching avgWave 18 (close to winning).

**Strategy:**
- Phase 1: place 1–2 Resonators on best path-coverage cells.
- Phase 2: build aura towers (Amplifier → Amplifier → Quickener → …) within AURA RANGE of existing Resonators. Cheap auras outweigh single expensive ones early because effects stack.
- Phase 3: more Resonators, but only inside the existing buff zone.
- Phase 4: Crescendo ult into the densest aura-stack cell.
- Upgrades: prefer the Resonator with the most auras in range (compounded per-level).

**Results (n=100 each, 3 seed ranges for holdout):**
- baseSeed=1:   93%
- baseSeed=999: 89%
- baseSeed=42:  89%

Up from 0% across all 8 generic brains. Real cell unlock.

**Negative result — AlienBrain (built, dropped):**
Tried the same template on aliens (Spitter spam → Swarm Node → Hive Spire → Brood Mother). The brain stalled at avgWave 12.7 (worse than default greedy at 15.9) because Hive Spire (180g) and Brood Mother (80g) ate budget that would otherwise have been Spitter spam. Aliens isn't a composition problem — it's a raw-damage shortfall on a fixed budget. Different factions have genuinely different shapes; a single template won't generalise.

Cumulative ≥80% coverage at normal: 8/11 (arcane, void, infernal, celestial, nature, military, cypherpunk@82%, harmonic). Remaining stuck: mechanical, aliens, psionic.

### Brain coverage scan: 7/11 normal cells already solvable with existing brains

Before building specialised per-faction brains, ran an 8-brain × 11-faction × n=50 coverage scan to find out which cells are *already* winnable by an existing brain at defaults. **Three new wins surfaced from brains we'd been ignoring**:

- **nature|normal:** RushBrain wins 50/50 at defaults (NatureBrain, the faction-specialised one, only manages 45/50).
- **military|normal:** RushBrain wins 50/50. Every other brain 0/50.
- **infernal|normal:** SynergyBrain wins 50/50 at defaults. Also AOEFocusBrain 50/50. (Balanced needed L1+L2 tuning to reach 98%.)
- **cypherpunk|normal:** AOEFocusBrain at defaults reaches 82% (41/50). Sub-baseline but very close.

Cumulative ≥80% coverage at normal difficulty:

| faction | best brain | wins | source |
|---|---|---|---|
| arcane | greedy | 100% | default |
| nature | rush | 100% | **default (new)** |
| void | greedy | 100% | default |
| military | rush | 100% | **default (new)** |
| infernal | synergy | 100% | **default (new)** |
| celestial | greedy | 100% | default |
| cypherpunk | aoe_focus | 82% | **default (new)** |

**Total: 7/11 normal cells covered without any tuning.** The remaining four (mechanical, aliens, psionic, harmonic) are the genuine "needs-new-brain" tier — every existing brain at defaults reaches 0–12% on these cells.

This finding reframes the work. Rather than tuning a single chosen brain per cell, the right architecture is a **meta-brain dispatcher** that selects per faction (`{nature: 'rush', military: 'rush', infernal: 'synergy', ...}`). The dispatcher would unlock the seven cells immediately; the four hard cells remain as targets for specialised brain work.

New diagnostic at `scripts/brain-coverage.mjs` — produces the brain × faction default-win matrix in ~1 min.

### Brain tuning: parameterised GreedyBrain unlocks celestial (4/11 solved)

GreedyBrain refactored to take 2 search-tunable params:
- `pickStrategyIdx` (0..3): cheapest-single (legacy) | damage-per-cost | fast-fire | long-range. Determines the single tower the brain spams.
- `allowUpgrade` (0/1): when 1, level up the highest-coverage instance of the spam-tower once placement options are exhausted.

Defaults preserve historical behaviour. Search infrastructure refactored so each brain reads its own env var (`GREEDY_BRAIN_PARAMS` / `BALANCED_BRAIN_PARAMS`); the worker derives the var name from `config.brainId` so adding new parameterised brains needs no worker change.

11-faction × normal sweep with greedy (~10 min wall time) added one new clean win: **celestial 0% → 100%**, the cell BalancedBrain couldn't crack. The winner uses pure defaults (15 evals) — even default greedy beats tuned BalancedBrain on celestial. Confirms that **different brains have different per-faction blind spots**; faction baselines should use whichever brain converges, not a single chosen brain across the board.

Cumulative ≥98% baseline coverage across both brains:
- arcane (balanced 100% / greedy 100%) — pick either
- void (balanced 98% / greedy 100%) — greedy slightly cleaner
- infernal (balanced 98% / greedy 0%, Imps expire) — balanced only
- celestial (balanced 0% / greedy 100%) — **greedy only**

Greedy's `avgWave` data also surfaces "almost-wins": cypherpunk/aliens/harmonic/infernal reach wave 18–19 of 20 with greedy but can't close. They're a single tactical adjustment away — outside greedy's "spam one tower" model but plausibly within reach of specialised per-faction brains.

Bug fix: `scripts/brain-search.mjs` was hardcoding `brainId: 'balanced'` in `makeMatchConfig`, so greedy searches were silently running BalancedBrain for the actual matches. Now propagates `--brain=` through.

### Brain tuning: 11-faction × normal sweep — 3/11 solved, 8 brain-structural

Ran the L1+L2 search across all 11 factions × normal in ~7 min wall time. **Three factions converged to ≥98% with per-faction tuning**: arcane (100%, prior), void (98%, new), infernal (98%, new). The L2 toggles added meaningful value — void's winner uses `towerPickStrategyIdx=damage-per-cost`, infernal's uses `skipUltimateSave=1`, neither reachable from the L1-only param space.

The other 8 factions plateaued at 0–10% wins:
- **mobile-unit / spawn-heavy** (nature 0%, military 0%, aliens 2%) — BalancedBrain's mobile-unit placement logic is weak and L1+L2 can't compensate
- **synergy / status-effect heavy** (cypherpunk 5%, harmonic 5%, psionic 1%) — adjacency planning + status combos + ult timing the brain doesn't model
- **anomaly** (celestial 0%) — greedy wins 100% on celestial|hard with no tuning, but BalancedBrain stalls at 0% on celestial|normal. Different brains pilot it differently; BalancedBrain's choices are actively worse for this faction

This is the **L3 trigger**: the parameterised search has hit a ceiling that new *decisions* (sell-and-rebuild, force-keystone-spam, place-adjacent-to-aura) could clear, but new *parameters* cannot. L3 work would add new BotDecision kinds + corresponding brain-search hyperparameters.

The committed `void` and `infernal` baselines bring the brain-baseline library to 3 (out of 44 cells in the full grid). Sweep tooling lives at `scripts/sweep-factions.mjs`.

## 2026-04-25

### Brain tuning: BalancedBrain on arcane|normal — 8% → 100% via L1 search

First end-to-end run of the new brain-search infrastructure. Hyperparameter sweep over 12 numeric knobs in `BalancedBrain` (panic threshold, wall cap, ultimate-save gates, expensive-bias, frontier/send buy probabilities, aura/coverage weights, wave-lookahead window). Search method: (μ+λ) evolution strategy with auto-validation of any candidate clearing 85% on n=20 search seeds.

- **Result: 100% win rate (n=100 validated)**, up from baseline 8% — confirmed on two holdout seed ranges (99% and 98%) so it's not overfit.
- **Total evaluations:** 135 (112 search + 23 validation), **wall time ~45 sec on 8 workers**.
- **Biggest single lever:** `frontierBuyChance` 0.4 → 0. Default brain was burning 40% of between-wave decisions on income buildings whose payoff doesn't land in 20 waves.
- **Other findings:** `panicLives` 5 → 13 (defend earlier), `minDpsTowersForUlt` 4 → 7 (don't rush the ultimate), `expensiveBias` 1.0 → 0.58 (cheap keystones like Bolt back in rotation).

Winner config saved at `brain-baselines/balanced-arcane-normal.json`. Currently env-driven (`BALANCED_BRAIN_PARAMS`); a runtime auto-loader is a follow-up.

New infrastructure:
- `src/headless/brain-search/BrainSearchManager.ts` — μ+λ ES with persistence, plateau/drift termination, auto-validation gate.
- `src/headless/brain-search/BalancedBrainSchema.ts` — bounds/defaults/step sizes for 12 tunable params.
- `src/headless/brain-search/brain-search-worker.ts` — subprocess match runner; brain reads params per task via env var.
- `scripts/brain-search.mjs` — CLI with `--probe`, `--resume`, `--max-evals`, `--workers`, etc. Append-per-eval `evaluations.jsonl` for crash recovery (mirrors the harness pattern).
- `BalancedBrain` refactor: hardcoded constants → `BalancedBrainParams` interface with env-loaded fallback. Behaviour-preserving when no env override is set.

### Balance: harness-validated buffs (nature × 3, psionic × 1)

Four data-driven balance tweaks landed from the 2026-04-25T14-34-23 harness run (231 changes × 44 cells × 100 seeds). Each one moved its target faction by ≥+16% target-cell win rate without hurting any other cell — i.e. low-risk universal buffs.

- **Grove Viper cost 40 → 30** (`nature.5`, +95% nature target). Viper was the keystone DPS already shown by prior nature-tuning work; this lowers the spend gate to land it in the early-mid game.
- **Root cost 35 → 25** (`nature.7`, +24% nature target). Strongest slow in the game was overpriced relative to its impact.
- **Sunroot range 3 → 4 + splash radius 56 → 72** (`nature.12`, +23% nature target). Mid-tier splash tower now actually reaches the lanes it's meant to cover.
- **Probe range 3 → 4** (`psi.2`, +16% psionic target). True-damage staple gets the same range as its L3 upgrade so initial placement isn't wasted.

Faction docs updated. Larger run notes saved to `harness-runs/2026-04-25T14-34-23/report.md`.

## 2026-04-24

### Balance harness: cluster-dedup score + combo catalog generator

Two follow-up additions to address the report-quality issues from the
earlier brain-roster commit.

**Cluster-dedup score (`HarnessReport.ts`)** — the ranking now uses

```
score = (targetΔ × 2 + netΔ) × (1 / √clusterSize) × max(0, 1 − brainSpread × 2)
```

`clusterSize` counts how many other changes within the same faction
produced the same per-cell delta signature (cells rounded to 0.5%
buckets). 19 sibling-cluster mech.* nerfs that all read identical
"+86% mech easy" now divide by √19, dropping their score from
the top of the table. `brainSpread` is the stdev of per-brain mean
deltas; a change that moved one brain by 50% while three didn't
budge has high spread and gets shrunk toward zero. New ranking
columns: `raw`, `cluster (1/N)`, `spread (%)`. Single distinct
effects with low brain spread now bubble above 19-sibling echoes.

**Combo catalog generator (`ComboGenerator.ts` + `--combos=N` CLI)**
— the catalog can now be expanded to test combinations of changes:

```
node --import tsx scripts/run-harness.mjs --combos=2  # singles + disjoint pairs
node --import tsx scripts/run-harness.mjs --combos=3  # singles + pairs + triples
```

Combos only span members of the same faction. Two changes are
"disjoint" iff they touch different `(entity.field)` keys, derived
by running each `apply()` against a tracking-shim PatchEngine.
Triples are capped at 100 per faction so the run stays bounded
(default catalog: 234 singles, +2167 pairs, +1200 triples).

The "empty third slot" the user asked for falls out of always
including singles + pairs alongside triples — any subset of
size 1, 2, or 3 has a catalog entry.

Combo apply() runs each member's apply() in sequence. Composite
ids look like `combo.mech.mech.1+mech.2`; descriptions prefix
`[combo:N]` so they're scannable in the ranking.

### Balance harness: brain roster expansion + per-brain + build-hash diagnostics

The previous run's biggest weakness was sibling-cluster artifacts: 19
unrelated mech.* changes all read identical "+86% mech easy" because
the only brain that could clear the cell shifted into a slightly
different MCTS path on each patch. Two changes here address that.

**Four new brains** — bringing the matrix from 4 to 8 brains:
- `greedy` — strict T1 single-target spam, no upgrades / frontier /
  ultimates / mazing. Deterministic stat-baseline anchor: when
  greedy moves, it's a real arithmetic effect, not roulette.
- `ultimate` — saves for the faction's ultimate while keeping a
  scaling DPS floor (2 + wave/4, max 6) on the board. Panic-spends
  on lives below 10. Tests whether ultimates are pickable / useful.
- `econ` — frontier-first IF survival floor met. Same survival gate
  as Ultimate; below floor it behaves like Greedy. Validates
  Frontier balance, which the existing 4 brains barely register.
- `aoe_focus` — splash + chain + aura specialist. Min cheap-DPS
  survival floor, then biggest-affordable AOE at chokepoints, then
  upgrades on existing AOEs. Counterpart to Rush.

The shipped 5th option (`wave_reactive`) was dropped — too
dependent on upcoming-wave data quality to give a strong signal.

**Per-brain delta in the report** — `formatChange` now appends a
"per-brain Δ" column. A delta concentrated in one brain is
brain-roulette; a delta spread across all brains is real.
Surfaces the 19-mech-clones artifact directly.

**Build-hash fingerprint** — `MatchResult.buildHash` is a 32-bit
FNV-1a fold of the sorted `id@Llevel` multiset of placed towers
at sim end. Two runs with identical builds produce identical
hashes. Lets future analysis distinguish "same build, different
winrate = brain noise" from "different build = real placement
shift". Added to `MatchResult`; not yet surfaced in the report.

### Balance ship from harness run 2026-04-24T16-55-42

Acted on the strongest signals from the latest 1000-seed sweep, plus a difficulty-curve softening guided by the report's headline finding that hard mode was unwinnable across half the matrix.

**Difficulty re-anchor (`Difficulty.ts`)** — pulled the *base* values closer together while leaving the strong per-wave ramps alone (the ramps are doing the late-game work; it was the wave-1 cliff that was unwinnable):
- normal toughness 1.0 → 0.95
- hard count 1.5 → 1.3, speed 1.1 → 1.05
- insane toughness 1.3 → 1.15, count 1.8 → 1.5, speed 1.2 → 1.1

**Tower stat tweaks (`TowerTypes.ts`)** — single-stat levers that registered cleanly above their faction's cluster floor:
- Tesla range 3 → 3.5 (mech)
- Grove Viper damage 8 → 12 (nature)
- Ping fireRate 900 → 700ms (cyber) — fire-rate over damage so the cheap tower stays cheap
- Soul Drain cost 70 → 90 (infernal) — counter-intuitive nerf-helps signal from the harness; the tower is over-bought
- Acolyte damage 10 → 14 + range 3.5 → 4.5 (celestial) — celestial|normal was 0% baseline, two-stat lift to crack it
- Gambler damage 25 → 20 (void) — precautionary nerf

**Infernal Frontier nerf (`FrontierBuildings.ts`)** — small precautionary cost bump in case Infernal stays too strong after the Soul Drain nerf:
- Soul Well cost 25 → 32g
- Blood Pact cost 175 → 185g

### Balance harness: default seedsPerCell 1000 → 100

Iteration default is now ±4.5% CI (still meaningful for ±10%-class deltas). Final-validation runs use `--seeds=1000` for ±1.5% CI. Wall time on the default config drops ~10× — turns "overnight sweep" into "lunch sweep".

## 2026-04-23

### Balance harness: full catalog (232 changes) + absurd-confidence defaults
Expanded `ChangeCatalog.ts` from the seeded 32 (Nature + Void + Infernal only) to **232 changes covering every faction**:
- **Arcane** 20 nerfs
- **Mechanical** 20 mixed
- **Nature** 20 buffs
- **Void** 20 nerfs
- **Military** 20 mixed
- **Aliens** 20 nerfs
- **Cypherpunk** 20 mixed
- **Infernal** 20 nerfs
- **Celestial** 20 buffs
- **Psionic** 20 buffs
- **Harmonic** 20 buffs
- **Global** 12 changes (difficulty ramps, toughness, count, gold multipliers)

All tagged `[buff]` / `[nerf]` / `[tune]` / `[big]` in the description so the report reads at a glance.

`seedsPerCell` bumped from 50 → **1,000**. ±1.5% CI on a binary win rate — any observed delta ≥ ±3% is statistically meaningful. Baseline sweep = 176,000 matches; faction-scoped change = 16,000; global change = 176,000. Full catalog = **~5.8 million matches**, ~2 hours on 28 cores. Overnight-friendly.

### Balance harness — scripted A/B testing for numeric tweaks
New `src/headless/harness/` — A/B-tests balance changes by running the tournament once per change and diffing best-brain win rates against a baseline. Pure A/B, no combinatorial explosion.

- `ChangeCatalog.ts` — seed catalog of 32 candidate changes (12 Nature buffs, 10 Void nerfs, 10 Infernal nerfs). Each entry is an `apply(patch)` function that mutates `TOWER_TYPES` / `DIFFICULTIES` via the `PatchEngine` (handles automatic rollback).
- `PatchEngine.ts` — records + reverts mutations on towers, traits, upgrades, and difficulty fields. Per-worker so parallel shards don't cross-contaminate.
- `HarnessRunner.ts` — baseline sweep → one sweep per change → delta computation. Shares the 3,520-match tournament matrix from `batch.test.ts`.
- `Pool.ts` — `worker_threads`-based parallel orchestrator. Each worker is a fresh V8 isolate (no shared heap state), so patches can run independently. Round-robin task split.
- `HarnessReport.ts` — markdown ranking table + per-change breakdown with target-band ✅/❌ flags per (faction, difficulty) cell.
- `scripts/run-harness.mjs` — CLI. Runs the full catalog, emits `harness-results.json` + stdout markdown.

Uses `tsx` (new devDep) as the TS loader for worker threads — Node 24 runs TypeScript natively but can't resolve extensionless imports, which the game systems use pervasively.

Runtime: ~70 s on 28 cores for the 32-change catalog + baseline. Not run yet; catalog seeded for the next balance pass.

### Sunroot damage buff — Nature easy 25% → 50%
Sunroot L1 damage 16 → 22 (L2/L3 scaled similarly). Nature's main splash DPS was under-scaling for the late game; the buff lands the faction in the target "playable on easy" band with a single knob.

### Nature round-2 buffs
Second pass after NatureBrain validated the branch-pivot play was working but the faction still underperformed. Three tweaks:
- Elder Treant: 600g → 450g (ULT now actually reachable mid-match)
- Bramble Hedge L1: damage 2 → 3 (wall is a real pricker now)
- Blossom adjacency: 20%/12% → 25%/15%

Sweep delta was flat (Nature easy 30% → 25%, within 20-seed variance). Signal: small numeric buffs aren't breaking Nature through the wave-20 ceiling. Further work wants structural changes (cheap scaling DPS tower, or re-examine Root's 35g cost for its slow-only role) rather than continued fine-tuning.

### Imp softened + NatureBrain
Partial rollback on Imp: damage 10 → 12 (kept cost 12). Previous nerf stacked with the difficulty ramp crashed Infernal hard from 100% to 0% — overshot. New DPS-per-coin 1.43 (was 2.0 pre-nerf, 1.19 over-nerfed). Middle ground preserves the nerf intent without kneecapping the faction.

Added **NatureBrain** — fourth brain in the tournament. Faction-aware opening: places 2-3 Bramble walls, then **immediately branch-upgrades** each to Razor Bramble as soon as the 15g switch is affordable. Priority 1 in `decide()` so the pivot happens before new placements. Then seeds a Blossom cluster, stacks Viper + DPS adjacent to it, Elder Treant ultimate when budget allows. For non-Nature factions the branch-check is a no-op and the brain falls through to a Rush-style DPS fill — so NatureBrain doubles as a second opinion for every faction.

Sweep deltas (best brain, before → after):
- **Nature easy: 0% → 30%** ✅ NatureBrain works — avg wave 9.1 → 16.4 (of 20). Still underperforming normal/hard/insane though.
- Infernal hard: 0% → 0% (Imp softening wasn't enough alone — hard difficulty is now uniformly impossible across all factions after the ramp)
- Harmonic easy: 90% → 55% (regression — rebalancing hit it sideways)
- Harmonic normal: 30% → 55% ✅
- Mechanical normal: 5% → 5% (stuck)

Nature **still can't reliably win easy** even with a dedicated brain — 30% is borderline. Signal: faction may need further buffs (cheaper Elder Treant? stronger Bramble base DPS?) rather than more brain tuning.

### Balance pass: difficulty ramp + Void/Infernal nerfs + Nature buffs
Validated via the autonomous-play sweep — 2,640 matches before and after, comparing best-brain win rates per (faction, difficulty) cell.

**Difficulty ramp**: `DifficultyHints.toughnessPerWave`. Effective creep HP = `toughness × (1 + wave × toughnessPerWave)`. Easy 0, Normal 0.5%/wave, Hard 1.5%/wave, Insane 2.5%/wave. Applied in `SpawnManager` + `OpponentSimulation` (1v1 shadow sim). The late game had no teeth before — once a player stacked towers, wave 30 creeps died as fast as wave 10.

**Void gold_on_hit → chance-based.** Trait schema extended with optional `chance` (defaults to 1.0 = old behavior). Siphon `amount 2 @ 40%` (0.8 EV vs old 1.0). Oblivion `amount 8 @ 30%` (2.4 EV vs old 3.0). Preserves gambling identity, trims EV, adds variance.

**Infernal Imp nerf.** cost 10→12, damage 14→10. DPS-per-coin 2.0→1.19. Imp was 3× better than anything else in the game.

**Nature buffs.** Bramble L1 damage 1→2, Razor Bramble branch cost 20→15, Grove Viper damage 5→8 / fireRate 950→750 (L2/L3 bumped in proportion), Blossom adjacency buff 15/8 → 20/12 %.

Sweep deltas (best brain, before → after): Void insane 70%→10%, Aliens normal 100%→70%, Cypherpunk normal 90%→60%, Infernal hard 100%→0% (overshot — may soften Imp to damage 12), Mechanical normal 50%→5%, Harmonic easy 80%→90%, Nature still stuck at 0%/0% (avg wave 7.7→9.1 — some survival gain but can't close).

### Autonomous play system — headless match runner for balance testing
New `src/headless/` module runs full game matches outside Phaser so we can play thousands of games faster than realtime and measure faction balance without the render loop in the way. Three pieces:

- **`HeadlessScene`** + **`SimClock`**: Phaser.Scene stub. `add.graphics()` / `add.sprite()` / `add.text()` return callable chaining proxies that no-op every method and property access; `scene.time.delayedCall` / `scene.time.addEvent` route into a priority queue that fires callbacks on sim-time (advanced per tick) rather than wall time. Covers the ~126 Phaser touches in `Tower.ts` / `Creep.ts` without changing either file.
- **`HeadlessMatch`**: composes the real game systems (Grid, SpawnManager, TowerManager, CreepManager, WaveController, EconomyManager, FrontierManager) and runs a tick loop until win / loss / timeout. The "player" is a `BotBrain` instance (default `BalancedBrain`); between-waves the brain places / upgrades / buys frontier until it skips, then the next wave fires immediately. Standard + endless modes supported in v1; Circle Co-op / 1v1 / Hero Defense are future work.
- **`Batch`**: Cartesian matrix expander + serial runner + aggregator. Grouped win-rate / avg-wave / avg-gold reports formatted as markdown tables. A skipped test (`runBalanceSweep — full faction matrix`) is ready to un-skip for ad-hoc sweeps.

Perf: a 5-wave `mechanical` / `normal` / `plains` match runs in **~40-50ms wall time** on a single thread — roughly **1300-1400× realtime**. A 1000-match balance sweep should finish in ~40 seconds serial. `worker_threads` parallelism is a future win; today's bottleneck is pathfinding + trait ticks, which don't benefit from threading until the batch is 10k+ matches.

Determinism: new `systems/Rng.ts` module-level seeded PRNG replaces the 15 scattered `Math.random()` sites in Creep, trait handlers (tower + creep), BalancedBrain, and FrontierManager. `HeadlessMatch` calls `seedRng(config.seed)` at match start — same `(config, seed)` pair now yields identical results across runs, which is what makes before/after balance comparisons honest. Production paths default to `Date.now()` seeding so live play keeps its usual randomness feel.

### Circle Co-op late-game rebalance
Coop started hard on insane but trended *easier* wave after wave — team DPS compounds once zones fill out, while creep HP scaling plateaus. Three coordinated nerfs + one buff:

- **Creep HP ramp**: new per-wave coop multiplier `1 + wave × 0.035` on top of existing difficulty + natural scaling. Wave 10 ≈ 1.35×, wave 25 ≈ 1.88×, wave 40 = 2.4×. Stacks with insane's 3.5× base so wave 40 insane-coop creeps are roughly 8.4× solo-normal HP. Plugs into `SpawnManager` via a new `setHpWaveMultiplier` callback — non-coop modes leave it at the default `() => 1` so solo / 1v1 are untouched.
- **Kill-gold nerf**: `CircleDeathHandler.killGoldMult` now `× 0.7` in coop. Team total drops to 70% of solo per kill; after the 50/50 killer/spawner split each player's share sits at 35%.
- **Frontier income buff**: `FrontierManager.incomeMultiplier = 1.5` in coop. Applies to `baseIncome` (the per-wave passive), the per-wave bonus slice for dig/grow/gamble, overcharge bursts, and grow harvests. Meta-economy stays a strong pivot despite the kill-gold cut.
- **Solo untouched**: every knob defaults to a no-op so standard / gauntlet / 1v1 / endless scaling is identical to before the commit.

### CPU brain: gate meta-economy behind having a fighting tower
`BalancedBrain.decide()` used to run its meta-economy pass (frontier + sends) at the top of every between-waves tick with a 70% commit roll. On wave 0 with an empty board the bot could blow its whole opening budget on a frontier building and enter wave 1 with zero defense. Added a gate: meta is only considered once the bot owns at least one **non-wall tower** — i.e. something with actual damage output. Placing a single wall then buying frontier is still blocked, since a wall-only zone has no DPS. A new `hasFightingTower(ctx)` helper reads from `ctx.placedTowers` so the check is cheap per-tick.

### Jackpot boss resistance tuned: halve → quarter
Follow-up to the earlier Gambler pass. Halving the kill chance against bosses (×0.5) still landed too often in practice — a cluster of Gamblers could still swing a boss wave on a lucky roll. Shifted the boss multiplier to **×0.25**:
- Gambler: 4% regular / **1%** boss (was 2%)
- Oblivion: 15% regular / **3.75%** boss (was 7.5%)

Same quartering mirrored in `OpponentSimulation`'s shadow sim so the 1v1 CPU's jackpot towers respect the same boss floor. Miss chance still untouched.

### Circle Co-op roster → DOM panel
The roster (kills / gold / towers / lives / timer) was Phaser `Text` at a hardcoded 11px font — unreadable on phone where everything else goes through `UIScale`. Moved to a Preact component (`CircleRosterDOM`) driven by a `GameUIStore.circleRoster` snapshot that GameScene rewrites each frame. Font sizes now use `UIScale.fontCapped` so phone scales to ~22–24px. Shallow-equality gate on the store skips re-renders when nothing changed.

Positioning: fixed top-right with a small inset on desktop so it clears the zoom buttons; hugs the right edge on phone (no zoom buttons there).

### Endless mode bug fixes (audit follow-up)
Three real bugs from the Endless audit:

1. **Missing sprite rebind on faction rotation.** After `creepFaction = X` the code didn't call `createCreepAnimations` so creeps on wave 11+ would render with the previous faction's textures (or fall back to the Graphics shape). Now runs `preloadCreepSprites` + `createCreepAnimations` immediately after the rotation.

2. **Faction rotation desynced in multiplayer.** `Math.random()` picked the new creep faction, so host and joiner landed on different factions after wave 10 in 1v1 Versus / Circle Co-op Endless. Now seeded via `versus.sharedSeed ^ (waveNum * 2654435761)` through a mulberry32 one-shot so both sides converge. Solo falls back to `Math.random` — standalone runs stay unpredictable.

3. **UpcomingWaves stale right after an append.** The append fires inside `onWaveCleared` but `upcomingWaves.update(...)` ran *before* the append. Moved the snapshot call to after the append block so newly-generated waves show up on the same tick.

### Gambler balance: 4% kill, quartered vs bosses
Dropped Gambler's `jackpot.killChance` from 8% → 4%. At 15g per tower with ~1s fire rate you could comfortably spam the entire late game — 8% across 8 Gamblers was effectively free wave clears. 4% still feels chunky without trivialising placement choices.

Added universal **boss resistance** to the jackpot handler: kill chance is **quartered** (×0.25) when `target.isBoss`. Gambler reads 4% regular / 1% boss; Oblivion (the void ULT) reads 15% / 3.75%. Keeps jackpot towers valuable without the "I erased the boss wave from one lucky roll" outcome. Miss slice is unchanged — bosses don't get the "please whiff" perk. `HitTarget` interface gained `isBoss: boolean` (phantom splash targets default to false). Matching change in `OpponentSimulation`'s shadow sim so the 1v1 CPU's Gamblers also respect boss resistance.

## 2026-04-22

### Multiplayer + random-faction bug sweep
Six bugs reported + fixed in one pass:

1. **1v1 — send tier unlock gates bypassed on receive.** Sender-side already gated T2/T3 sends behind `unlockWave`, but the receiver blindly queued whatever message landed. `StandardMode.handleSend` now re-checks `unlockWave` against the current wave and drops locked sends. Safe against a bad/modded peer firing `send_flying` at wave 5.

2. **1v1 — flying sends walked the maze for the receiver.** `SendManager` never knew about the flying path — it always used `currentPath`. Added `setFlyingPath` (called by `GameScene` alongside `SpawnManager.setFlyingPath`) and a per-spawn check on `CREEP_TYPES[type].spawnBehavior === 'flying'`. Flying squad sends now bypass the maze as intended.

3. **Circle Co-op — host + client saw divergent kill counts.** Each peer only counted creep deaths on their own local creep list, so a client killing host-zone creeps never updated the host's roster. New `creep_killed` broadcast: sender records locally + broadcasts; receivers apply via `CircleDeathHandler.onRemoteKill`. All peers converge on the same per-player kill count.

4. **Circle Co-op — human peers didn't see CPU players in the roster.** Host-added bots increment the host's `playerCount` but client's `playerCount` only tracked real peer joins. Client now reads `msg.players.length` + `msg.botSlots` from `circle_game_start` and syncs its `playerCount` / `botSlots` state — the roster iterates the right number of slots and labels bots `[CPU]`.

5. **Circle Co-op — shared economy: 50% killer / 50% spawn-owner.** `Creep` gains `spawnOwnerIndex`. Wave creeps carry their spawner's index (zone owner); sent creeps carry the buyer's index via `SendManager.queueSend(opt, senderIndex)`. `CircleDeathHandler` now splits kill gold 50/50 (killer gets the odd-penny half) and routes each share to the right beneficiary on each peer — broadcast on the `creep_killed` message so every peer credits any local economies they host (self + their bots). No spawn-owner = killer takes 100% (legacy solo behaviour).

6. **Random faction — Razor Bramble appeared in Random rolls.** `getAllFactionTowerIds()` iterated `TOWER_TYPES` directly, which picked up branch-only towers like `nature_razor_bramble` even though they're not in any faction's dock list. Switched it to iterate `Factions[*].towerIds` — the authoritative "placeable from the dock" list. Razor can still be reached via Bramble's L2 branch as designed.

### 1v1 Versus — CPU opponent now runs real per-tower combat
Replaced the DPS-smear approximation in `OpponentSimulation` with a full per-tower-per-creep combat loop. The CPU now picks targets, fires on cooldown, applies splash, slow, root, and poison, and routes per-hit / per-kill gold into its `EconomyManager` — so **void siphon, gambler jackpot, damage variance (spike/oblivion), and infernal soul drain finally credit the bot**. Adjacency buffs (Nature Blossom) stack onto neighbour towers' damage and fire rate just like the human side. Tower-aura DoTs (Spore) poison everything in radius each tick.

Branched towers (Bramble → Razor) resolve correctly: `VersusManager.tower_upgraded` now swaps the opponent's tower id when `branch` is set, so the shadow sim keys off the right TowerType's stats.

Simplifications vs. real `TowerManager`/`Tower`: no projectile travel time (hits resolve instantly), targeting is always "first-in-line", no creep armor/shield/mage resistances. Fine — the sim only drives the CPU's economy and the minimap visual; the user never sees the damage numbers.

### Nature hotkeys realigned + Razor Bramble re-coloured
Nature tower dock was scrambled — viper was on `8`, blossom on `3`, sunroot on `9`. Re-mapped to match dock position: bramble 1, root 2, viper 3, blossom 4, spore 5, sunroot 6, vine 7, elder 8. Razor stays unplaceable (reachable only via Bramble's L2 branch).

Razor Bramble's palette shifted from pink/magenta to **blood red + bone white** so it no longer reads as Blossom at game-icon scale. Veins are now `#cc2222` crimson, fangs get bone tips with a blood droplet, base pooling is dark blood red. Bramble's foliage + Blossom's pink petals + Razor's blood-and-bone trunk are now three distinctly coloured silhouettes.

### Grove Viper — thicker body, better contrast against grass
Snake body bumped from 2 cells to 3/4/5 per level, cross-section now orientation-aware (vertical stripe for walk-right, horizontal for walk-up/down) with guaranteed dark outline pixels on both edges. L1 palette shifted from greens to **bark browns** so a juvenile viper reads against a grass-tile backdrop instead of blending in. Denser segment sampling (10/12/14 body cells) prevents visible gaps.

### Debug logs gated behind `?debug` query-string param
Wave-sync diagnostics (`[wave] stuck creeps`, `[wave] wave N cleared`, `[wave] Next Wave ignored`) and endless-mode rotation logs (`[Endless] Creep faction rotated`) now only print when the page URL has `?debug`. New `src/systems/DebugFlags.ts` centralises the check. Normal play no longer spams console.warn — use `localhost:5173/?debug` to get full wave-state diagnostics when investigating a stuck-wave report.

### Mire Dart → Grove Viper (snake)
Swapped the poison-dart frog for a slithering snake — better thematic fit for Nature's ambush/DoT identity and a distinctly different silhouette from any other mobile unit. Id rename: `nature_dartfrog` → `nature_viper`. Display name: "Grove Viper". Sprite file: `dartfrog_mobile.png` → `viper_mobile.png` (old files deleted).

**Stats**: cost 40, 5 dmg, 2.5 range, 950ms fireRate, moveSpeed 100, engageRange 1.8, poison 6%/s over 4.5s. Upgrades to 9 dmg (L2, range 2.8) and 14 dmg (L3, range 3.2). Slower cadence + stronger venom than the frog.

**Mobile sprite** (`viper_mobile.png`): snake body is a sine-wave path of segments with the phase shifted per frame, so it visibly undulates as it moves. Head is a triangular block with single visible eye (slit-pupil at L3), forked tongue flicking at specific frames (L2+), and venom drool on attack retract. L1 slim sage juvenile, L2 diamond-back pattern + forked tongue, L3 dark matriarch with cobra-style hood flare, red diamond accents, fangs, and rattle-tipped tail. Attack row coils tightly on frame 0, lunges forward on frame 2 with fangs extended, retracts with venom splash on frame 3.

**Tower dock icon** (col 2 of `nature_towers.png`) redrawn as a coiled snake on the pedestal: 2-3 coil bands stacked like a ready-to-strike cobra, triangular head raised, visible eye, flicking tongue, diamond-back pattern (L2+), rattle tip, and cobra hood flare (L3).

**Attack visual** (`spawnAttackEffect`): replaced the tongue-lash with a **twin-fang strike lunge** — two parallel bone-white lines from snake to target (the fang trajectory), then a green venom splash with two red puncture dots at the bite site.

Rename touched: `TowerTypes`, `Factions.towerIds`, `Lore`, `SpriteManager` (3 sites), `FactionModules.ts`, `sprite-preview.tsx` MOBILE_FILES, `TowerTraitHandlers.ts` isDartfrog → isViper, autumn regen script, `FACTIONS.md`.

### Thornweaver replaced by Mire Dart — a jumping poison-dart frog
The Nature spider (`nature_spider` / "Thornweaver") is gone; in its place a poison-dart frog named **Mire Dart** (`nature_dartfrog`). Same mobile-unit slot, much better thematic fit for Nature's DoT identity, plus distinct jumping + tongue-lash animations rather than another chitinous bug (Alien already owns that aesthetic).

**Stats rebalance** — cost 45 → 40, damage 8 → 4, range 2 → 2.5, fireRate 700 → 900ms, moveSpeed 130 → 110, engageRange 0.8 → 1.5, poison 3%/s 3s → 5%/s 4s. Net: cheaper, slower cadence, weaker tongue-hit, but the venom now carries the real damage. Upgrades scale poison duration naturally via the existing +15%/level trait ramp.

**Sprite work** (`nature_sprites.tsx` col 2 + `mobile_unit_sprites.tsx` `drawDartfrog`):
- Walk rows use a 4-frame **hop cycle** via Y-offset sprite bobbing (crouch → launch → peak → landing) — the unit visibly jumps while the underlying mobile_unit trait still smooths its position. No engine changes needed.
- Attack row animates a **tongue-lash**: mouth opens → tongue extends → tongue fully out → retract with venom drip.
- L1 hatchling (pale sage, no stripes), L2 striped dart (yellow back stripes, short tongue visible, amber eyes), L3 ancient dart (dark forest body with red dart-frog spots, gnarled long tongue always out, bulging throat sac, four-eye cluster, constant venom drool).

**Attack visual** in `spawnAttackEffect` — replaced the spider's venom-gob arc with a tongue-lash line graphic (pink/magenta, thickness scales with tower level) that extends to the target, holds briefly, then retracts with a green venom-droplet splash at the impact point.

**Rename**: `nature_spider` → `nature_dartfrog` everywhere (`TowerTypes`, `Factions.towerIds`, `Lore`, `SpriteManager` × 4 sites, `FactionModules` skin editor, `sprite-preview.tsx` MOBILE_FILES, `TowerTraitHandlers` isSpider → isDartfrog, `regenerate-nature-autumn.mjs`). Sprite file `spider_mobile.png` replaced with `dartfrog_mobile.png` (old file deleted). `FACTIONS.md` updated.

### Razor Bramble + Thornweaver level art — denser detail, clearer per-level jumps
Razor Bramble's column redrawn from scratch: trunk now has actual bark grain (vertical strokes + knots), a red vein network running down the centre that brightens on charge/fire, serrated blades (2px-thick spine + alternating highlight pixels for the teeth), socketed attachment points, a tooth-like crown of 3/5/7 fangs (by level) with inter-fang shadow so each tooth reads separately, barbed spikes running down the outer edges at L2+, moss + dried blood pooling at the base, and state-specific overlays (charge pulses the vein, fire launches the central fang with a spark trail, cooldown dims). L2 gets a visible capillary branch; L3 adds hooked matriarch barbs, outer-edge thorns, blood pooling, and a bright-white blade tip.

Thornweaver dock icon (`col 2` in `nature_towers.png`) and mobile walk-cycle sheet (`spider_mobile.png`) both rewritten so L1 vs L2 vs L3 read as genuinely different creatures rather than the same sprite at different sizes. Discrete per-level jumps for body width (3/6/8 grid cells), head width, leg pair count (2/4/4), leg length, fang count (0/2/3), thorn crest (0/3/5), eye type (sage/amber/gold-cluster). L2 specifically gains a *stripe pattern* across the abdomen that neither L1 (plain) nor L3 (carapace spine + vine marks) has — so you can tell the juvenile, the striped adolescent, and the matriarch apart from across the board.

### Divergent upgrade paths — Bramble Hedge forks into Hedge or Razor Bramble at L2
First implementation of the engine's **divergent upgrade paths** system, prototyped on Nature's Bramble Hedge. At L1→L2, the tower info panel now shows TWO upgrade buttons side-by-side: `Hedge` (15g — keeps the wall identity, ladder caps at L3) and `Razor Bramble` (20g — swaps the tower into a dedicated DPS TowerType with its own art column, scales L2 → L3 (40g) → L4 (70g) up to 15 dmg @ 220ms, range 2.2). One-way choice; sell-and-rebuild to reset.

**Data model** (`src/data/TowerTypes.ts`): `TowerUpgrade` gains optional `branchLabel` + `branches: UpgradeBranch[]`. A branch points at another TowerType via `transformsTo` — no stat duplication, the target owns everything. Linear towers are unaffected (zero schema bump for them).

**Runtime** (`src/entities/Tower.ts`): new `chosenBranch`, `displayName`, and `_remainingUpgrades` fields. `upgrade(branchId?)` swaps `typeDef` when a branch is picked, destroys + recreates the sprite from the new typeId, and preserves the displayed level (Bramble L2 → Razor L2). `getUpgradeOptions()` returns 0/1/2+ choices; `getSellValue()` unchanged — `totalInvested` accumulates across the branch so refunds are correct either way.

**UI**: `TowerInfoPanelDOM` renders one button per option with an amber/red accent (`.action-upgrade-branch`) on the divergent path. Per-option stat-delta previews stack vertically above the button row. `TowerStats` gains `upgradeOptions: TowerUpgradeOption[]` — legacy `canUpgrade/upgradeCost/upgradePreview` stay populated from the default option for back-compat.

**Multiplayer**: `tower_upgraded` message gained optional `branch?: string`. Missing = linear (back-compat). All 4 broadcast sites + the remote-receive handler updated in GameScene.

**CPU bot**: `BotDecision.upgrade` gained `branch?: string | null`; `PlacedTower` gained `upgradeBranches` + `branchUpgradeCosts` so brains can afford-check per branch. `BalancedBrain.decideUpgrade` now promotes a wall-classified tower to upgrade-candidate if it has a DPS branch available — specifically lets Bramble → Razor happen without the old "skip walls" filter blocking it. Two new tests in `BalancedBrain.test.ts` cover the branch pick.

**Sprite / skin editor — full integration**. Nature sprite sheets expanded **8 → 9 columns**:
- `nature_towers.png` 576×1536, new Razor column at col 8 with 3 levels of blade-fanning art (dark-bark core + red bloodied tips + bright crown blade).
- `nature_projectiles.png` 288×192, matching Razor projectile column (red-edged thorn + bloody droplet impact).
- Both `_autumn` variants regenerated at new dimensions.
- Skin editor (`skin-editor.html`) now lists "Razor Bramble" as its own column — authors can paint a Razor skin independently of Bramble.
- `nature_sprites.tsx` is authoritative; `scripts/export-sprites.mjs` (puppeteer pipeline) baked all PNGs from source.

Skipped: per-skin Razor art (this PR opens the door; new autumn/future skin rolls cover Razor automatically via `SKIN_ASSETS['nature']`).

### Textures baked via TSX source, Thornweaver redesigned per level, unit-specific attack visuals
Ran the full `scripts/export-sprites.mjs` (Vite + puppeteer) pipeline so every PNG in `public/assets/` is a fresh build from the TSX sprite modules. The Nature sheets now match what the skin editor previews — including the detailed Bramble.

Added `drawSpider` to `mobile_unit_sprites.tsx` with genuinely different art per level, not just a scaled-up blob:
- **L1 juvenile** — small pale sage body, short 4-leg stance, no fangs or thorns, duller eyes
- **L2 adolescent** — darker moss body, 6 longer legs, 2 fangs, budding 3-spike thorn ridge, amber eyes, first venom bead
- **L3 matriarch** — massive dark-forest body with bark-brown carapace spine, 8 articulated legs with claw tips, 4-eye cluster (glowing amber), 3 fangs, full 5-spike thorn ridge, vine markings on abdomen, constant venom drip
All stats — body width, head width, leg length, leg pair count, thorn count, fang count — use discrete per-level jumps so the silhouette changes at each upgrade instead of smoothly tweening. Matching `spider_mobile.png` + `spider_mobile_autumn.png` regenerated from the TSX.

Added per-mobile-unit attack visuals to `spawnAttackEffect` in `TowerTraitHandlers.ts` so each unit has a signature attack:
- **Spider**: venom gob arcs from spider to target (scales with `tower.level`), splatters into 5–11 toxic droplets at impact — not a generic star burst
- **Swarmling**: three quick bone-yellow chitin-scratch lines at the target
- Rifleman/Commander/Brawler/Heavy keep their existing yellow trail / star burst / AoE ring
Unit type is detected by `tower.typeId` string so new mobile units can opt in with a single case.

New helper script `scripts/regenerate-nature-autumn.mjs` that re-applies the autumn palette swap to the base Nature PNGs without touching column layouts — safe to re-run any time the base sheets are rebaked.

### Skin editor now shows the new Nature towers
`skin-editor.html` was still rendering the legacy 6-tower Nature preview (Thorn at col 0) because `nature_sprites.tsx` — which the editor imports to draw its preview canvas — hadn't been ported to the 8-tower layout. Rewrote `drawTowers` in the TSX to match the new roster: Bramble (with dense leafy detail — dappled mid-green body over dark branch silhouettes, clustered leaf sprites, top-ridge highlight, side thorns, lv5 berries), Thornweaver dock icon, and Sunroot. Dropped the legacy Thorn draw function, renumbered the remaining towers, bumped `T_LEVELS`/`T_NAMES`/`baseYs`/`baseWidths` to the 8-col arrays, and updated all the hardcoded 6-col canvas widths in the App component. `drawProjectiles` got matching Bramble/Thornweaver (empty — mobile melee)/Sunroot slots. The Node regen script (`scripts/regenerate-nature-sprites.mjs`) now also produces the denser Bramble art and gained a dimension-check to fail loudly if re-run against an already-reshuffled 8-col source.

### Nature sprites regenerated: new tower + projectile + spider mobile sheets + autumn variants
Rebuilt `nature_towers.png` (512×1536, 8 cols × 24 rows) and `nature_projectiles.png` (256×192, 8 cols × 6 rows) to match the new post-Thorn roster. Kept columns (Root, Blossom, Spore, Vine, Elder) were copied out of the old sheet and remapped to new indices; the three new columns (Bramble Hedge at col 0, Thornweaver dock-icon at col 2, Sunroot at col 5) are drawn programmatically in Nature-palette pixel art. Thornweaver's actual animated sprite lives in the new `spider_mobile.png` (128×384 — 3 levels × walk-down/right/up + attack). `_autumn` skin variants regenerated for all three sheets via a pixel-by-pixel palette swap using the existing `skin_sources/nature_skin_autumn_nature.json`. New `scripts/regenerate-nature-sprites.mjs` drives the whole pipeline from Node using the `canvas` package — no browser needed. `SpriteManager.ts` updated to register the new 8-tower column mapping + the `nature_spider` mobile config (adds `nature` branch to the mobile faction-detection), and `FactionModules.ts` + `sprite-preview.tsx` pick up Thornweaver as a new mobile unit. The in-file TODO comments on `nature_sprites.tsx` and `FactionModules.ts` about a deferred regen pass have been resolved.

### Nature faction reshuffled: Thorn → Bramble, added Thornweaver + Sunroot, classifier fix
Nature's identity was fine on paper but the Balanced CPU brain played it badly for two reasons. First, `getTowerRole` was mis-classifying Blossom as a `wall` because its `adjacency_buff` trait didn't match the aura-naming convention the classifier checked for — so the bot was happily spending 60g per maze slot on a flower that doesn't attack. Extended `hasAnyAura` in `src/data/TowerRoles.ts` to cover `adjacency_buff`, `spell_amp`, `overclock_buff`, and `commander_aura`; Blossom is now correctly `aura`, and the same fix cleans up Arcane/Harmonic synergy towers. Second, Nature had real kit gaps and a redundant cheap-DPS slot.

**Thorn removed.** Its "cheap scaling DPS" role is now carried by the new **Bramble Hedge** (12g, 1 dmg @ 400ms fire rate, tiny 1.2 range, explicit `role: 'wall'` override; 5 upgrade levels scaling to 8 dmg @ 220ms range 2.0 at L5). Bramble is a thornbrush that doubles as Nature's maze piece — short range keeps it from soloing kill zones, but its fast fire rate + 5-level ladder carries the role Thorn used to. Faction lore paragraph in `Lore.ts` updated to reference brambles instead of thorns.

**Thornweaver** (45g mobile spider that crawls to creeps and bites with 3%/s poison — Nature's first `mobile_unit`, carrying the faction's DoT identity onto the mobile system, 3 upgrade levels to 18 dmg + 5%/s poison).

**Sunroot** (140g splash DPS with 56-radius fire-flower AoE — *"The Grove turned its face to the sun. It turned back burning."* 3 levels to 34 dmg radius 72).

All three reuse existing traits — no new engine code. Registered in `Factions.ts`, lore + `FACTIONS.md` updated (Nature now 8 towers: Bramble, Root, Thornweaver, Blossom, Spore, Sunroot, Vine, Elder). Spritesheet regeneration (current `nature_towers.png` still has Thorn at col 0 as a ghost slot, and Bramble/Thornweaver/Sunroot fall back to graphics diamonds until the PNG is rebuilt) is a follow-up — the skin editor (`src/skin-editor/FactionModules.ts`) and sprite generator (`nature_sprites.tsx`) both carry TODO comments for that work.

### Void Rift now deals a little damage on top of the teleport
`void_rift` was 0 damage across all three levels, which made the tower read as "only teleport" and left the Damage stat blank on the info panel. Bumped to 2 / 3 / 4 damage per level and added `direct_damage` alongside the existing `teleport_delivery` trait. Since `teleport_delivery` is the first-match delivery handler, the damage was silently getting dropped — patched the delivery handler (`src/systems/traits/TowerTraitHandlers.ts`) to apply `ctx.damage` via `calculateDamage` before shunting the creep backward. Now the Rift bites a little as it opens.

### Fixed: "Next Wave" button permanently greyed after a rejected placement
Root cause of a silent bug where the Next Wave button could stay unstartable for the rest of the match. When `TowerManager.placeTower` detected that a placement would block all paths, it correctly rolled back the grid (`removeTower`) and returned null — but the `recalcPaths` callback had *already mutated the scene's cached `allPaths` / `currentPath` to reflect the would-have-been-blocked state*. On the next `canStartWave() → !!currentPath` check, `currentPath` was null even though the grid was back to valid. A rejected **bot** placement was the most common trigger in Circle Co-op, but a rejected human placement could hit the same path. Fix: re-run `recalcPaths()` after the rollback so the cache matches reality.

### Bots now get credit for per-hit gold from their own towers
Fixed a silent leak in Circle Co-op where a bot's Void Market Tower (or anything else with `gold_on_hit` / `jackpot`) would fire all match and dump its +1g-per-hit into the **human's** shared economy. `TowerManager.updateTowers` was sweeping every tower's `goldEarned` into `this.economy` without looking at ownership. Fix: stamp `ownerIndex` on the `Tower` when a bot places it, then route per-hit gold via a new `TowerManager.botGoldRouter` callback that deposits to the bot's private `EconomyManager`. `BotAI.creditGold(playerIndex, amount)` is the direct deposit method (separate from `creditKill` since hit-gold isn't a kill event). Stats tracking stays intact — the tower-level gold totals still surface on the end-of-match screen. Remote-human tower gold on joiners remains a pre-existing consistency issue, but host-side bot gold now flows to the right place.

### CPU_BRAIN.md — bot decision state machine doc
New `CPU_BRAIN.md` at the repo root walks through how the bots decide what to do each frame. Covers both layers: the `BotAI` driver (cooldown gate, affordability gate, context snapshot) and `BalancedBrain.decide` (meta pass between waves → phase selection by lives/walls → place → upgrade → sell → skip). Also documents the brain registration flow so future brains (e.g. an Aggressive or Wave-Reactive variant) can slot in without touching the driver.

### CPU bots can now use the meta economy (sends + frontier)
Bots got two new decision types — `send` and `frontier` — plus the context + driver plumbing to make them work. In 1v1 Versus the CPU opponent now buys send creep packs at you between waves and invests in its faction's frontier buildings to compound income; in Circle Co-op bots also buy frontier to contribute per-wave income instead of stockpiling idle gold forever. The driver exposes `setMetaCallbacks({ sendCb, frontierCb, sendOpts, frontierOpts, betweenWaves })` so scene-side glue can differ by mode — Circle Co-op passes `sendCb: null` since co-op is PvE — while the brain sees a uniform `BotContext.sendOptions` / `frontierOptions` list and doesn't branch. `BalancedBrain` now runs a "meta pass" first between waves (40% frontier by income/cost, 30% most-expensive-affordable send, 30% fall through to towers) so bots don't freeze at "no placeable cell + no upgrade target". Bot income from frontier + send purchases is tracked via a new per-bot `incomeBonus` paid out at each `creditWaveClear` — no faction-specific frontier mechanic is simulated (flat `baseIncome` is close enough for the CPU).

### Human sends now land on the CPU opponent
Previously any `send_purchased` message in 1v1 CPU mode was dropped because the simulated-peer `send()` is a no-op; the creeps never actually reached the CPU. Added a `cpuSendReceiver` hook on `VersusManager.send()` that routes the id through to a scene-installed handler, plus `OpponentSimulation.enqueueSend()` which pushes the send's creep count into the shadow-sim spawn queue with HP/speed templated from the current wave. Now the human can pressure the CPU with sends exactly like against a remote human, and the CPU can pressure the human back via the new `send` decision — credit goes to the bot's `sendsReceived` stat on the human side so post-match totals stay consistent.

### Circle Co-op end screen breaks out per-player performance
The victory/defeat screen now shows a "Team Performance" table when the match was Circle Co-op — one row per slot (human or CPU) with kills, kill %, towers built, and gold remaining. Rows are sorted by kills so the MVP is at the top; your own slot is tagged "(you)" and bolded, CPU slots tagged "[CPU]". Gold is authoritative for the local player and CPUs (we read their EconomyManagers); remote humans show "—" since their economy isn't synced end-of-match yet. New `CoopPlayerStats` type + `buildCoopPlayerRows()` helper on GameScene assemble the rows from `circleDeathHandler.getKillsByPlayer()`, `towerOwners`, `circleBotAI.getBotGold()`, and the local economy. Threaded through `GameOverData.coopPlayers` and rendered in `GameOverScreen.tsx`.

### CPU opponent in 1v1 Versus (reuses Circle Co-op bot work)
Added a "VS CPU" button to the 1v1 Versus lobby so you can play against a local CPU without signaling, offers, or a second browser. Under the hood: `CircleBotAI` was renamed to `BotAI` (file + class) because it was already brain-driven and faction-agnostic — only the name was Circle-specific. A backwards-compat `CircleBotAI` alias remains. `VersusManager` gained a "simulated peer" mode (`cpuOpponent`, `cpuBrainId`, `cpuFaction`): `send()` is a no-op, `isConnected()` returns true, `startCpuOpponent()` flips the state, and `injectFromCpu()` pipes synthesized `tower_placed` / `tower_upgraded` / `tower_sold` / `lives_update` / `wave_cleared` / `wave_ready` / `game_over` messages through the same `handleMessage` path a real remote peer would hit.

GameScene's new `setupCpuOpponent()` builds the CPU a private `Grid` (derived from the match map) and drives a single-bot `BotAI` on it. Placements feed `versus.opponentTowers` via the injected messages, so `OpponentSimulation` and the opponent minimap treat the CPU's board exactly like a remote human's. `OpponentSimulation` grew a `drainEvents()` method that exposes accumulated leaks + typed kills per tick — GameScene reads them each frame to decrement `versus.opponentLives`, credit the CPU's bot economy (~human-parity gold curve), and synth `game_over` when the CPU runs out of lives. Wave coordination: `wave_ready` is fired once at setup + after each shadow-sim wave clear (guarded by `_cpuLastClearedWave` to avoid per-frame spam), so the human can skip countdowns and waves advance in lockstep.

### CPU bots can now upgrade and sell their towers
`BotBrain` gained two new decision types: `{ kind: 'upgrade'; col; row }` and `{ kind: 'sell'; col; row }`. `BotContext` now carries a `placedTowers: PlacedTower[]` list (with live `upgradeCost` / `sellValue`) so brains can score which of their own towers to level up or tear down. `BotAI` tracks per-bot placement ledgers and wires through new `BotUpgradeCallback` / `BotSellCallback` slots; Circle Co-op + the new 1v1 CPU opponent both register callbacks that mirror the human code path (broadcast, rebuild paths, keep `towerOwners` in sync). `TowerManager.sellTower` picked up a `free: boolean` param (matching the existing pattern on `placeTower`) so a bot selling one of its own towers doesn't dump the refund into the human's shared economy. `BalancedBrain` added `decideUpgrade` (prioritises the non-wall DPS tower with the best path coverage) and `decideSell` (tears down the lowest-coverage wall when the zone is saturated and budget is stuck), so bots don't freeze once their zone is full. New `ok / upgradeCost / sellValue` return shape on the place callback lets the driver track fresh economics without chasing Tower refs.

### Tower info panel shows effective (post-aura) stats + live buffs
The DOM tower info panel now displays **resolved** DMG / RNG / SPD — the values the tower is actually firing at right now, factoring in every aura buff and overclock stacked on top of it. When a buff is active, the number turns green and the base value is shown struck-through underneath (e.g. "36 — was 30"). Buff chips under the stat grid were expanded from just `_adj_damage_buff` / `_adj_rate_buff` to the full set: adjacency (dmg/spd), harmonic (dmg/spd/rng/crit), faction, spell amp, overclock, and ramp-up with live stack count. `TowerStats` gained `effectiveDamage` / `effectiveRange` / `effectiveFireRate`, computed by mirroring the damage-mod pipeline (flat adj → harmonic % → spell amp for magic types) and calling `tower.getEffectiveFireRate()` for rate. And because buff traits refresh every 200ms, the panel now re-publishes its snapshot every 250ms while a tower is selected so the display stays live instead of freezing at click-time.

### Circle Co-op: waves spawn at team-size tempo
Circle Co-op already scales the creep *count* by team size (2p = 3×, 3p/4p = 4×) but left the per-creep spawn interval alone, so waves dragged on for minutes as creeps trickled out one by one. `SpawnManager.startWave` now divides the wave's `spawnInterval` by the same `countMultiplier` (floored at 30ms for readability; `spawnInterval === 0` boss/set-piece waves untouched), keeping wave duration roughly constant across team sizes.

### Circle Co-op: can't spend your gold on other players' towers
Fixed a bug where, in Circle Co-op, clicking another player's (or bot's) tower and hitting Upgrade would deduct gold from your own economy and upgrade *their* tower. Sell was already guarded via `towerOwners`; upgrade was not. Added a `canModifyTower(col, row)` helper on GameScene that returns true only when the local player owns the tile (or it's unowned / not a Circle game), and gated all three upgrade paths (`GameUIStore.onUpgrade`, `TowerInfoPanel.onUpgrade`, inspect-mode click-to-upgrade) plus `handleRightClick` through it. The tower info panel now also hides the Upgrade and Sell buttons entirely for foreign towers via a new `owned` flag on `TowerStats` — you can still inspect stats, just not spend your gold. Also picked up a missing `tower_upgraded` broadcast on the DOM upgrade path so peers stay in sync.


### Random map gen: random tileset theme

`generateRandomMap(seed, difficulty)` now rolls a random tileset theme as part of generation and stamps it into the returned `MapDefinition.theme`. The pool is `Object.keys(THEMES)` — 11 faction themes (`arcane_crystal`, `hellscape`, `circuit`, `ancient_grove`, `factory`, `void_rift`, `urban`, `hive`, `marble`, `neural`, `concert`) + 6 non-faction themes (`forest`, `mountain`, `water`, `stone`, `volcanic`, `generic`) for 17 options total.

Adding a new theme to `TerrainTheme.ts` auto-includes it in the pool. Same seed always yields the same theme (reload-safe — the theme roll is the first RNG draw before any layout work, so map layouts stay stable across random-theme vs fixed-theme runs of the same seed).

API: `generateRandomMap(seed, difficulty, theme?)`. Pass nothing or the `RANDOM_THEME` sentinel to get a random theme. Pass a specific themeId to override (used by a future UI picker — not wired into the menu yet).

A store-equipped terrain still wins on top: the resolver sees the random map's stamped theme as the "map default" and applies the player's equipped override per the standard rules. (Custom maps, by contrast, stay locked to the editor-saved theme.)

### Terrain override: equipped store theme now actually overrides the map tileset

The store had `equipTerrain(themeId)` writing to `state.equippedTerrain` and `SkinManager.getTerrainOverrideFaction()` reading it back, but the getter was never called from the rendering pipeline — equipping a terrain theme did nothing visible.

Single resolver now: **`SkinManager.getActiveTerrainTheme(ctx)`**. Resolution order:

1. **Faction Gauntlet** → ignore override; use the map's authored theme. Overriding here would defeat the unlock-the-look loop.
2. **Custom maps** → ignore override; use the editor-saved theme. Custom maps were authored with intentional theming.
3. **Coop guest** → render the host's broadcast theme (shared grid → single visual; host wins).
4. **Coop host / 1v1 / single-player** → local equipped override; falls back to map default if nothing equipped.

`GameScene.drawGrid` was the only render call site that picked a themeId; it now routes through the resolver. The faction → render-themeId map (e.g. `arcane → arcane_crystal`, `infernal → hellscape`) is centralised in `SkinManager.factionToThemeId`.

**Coop wire piece**: the host's resolved themeId rides on the `circle_game_start` message as a new `hostTerrainOverride?: string | null` field. Joiners read it on receive and stash it on `CircleManager.hostTerrainOverride`; `GameScene` reads from there. Backwards-compat: the field is optional, so older clients still parse the message (they just won't see the host's terrain).

In 1v1 Versus each peer renders their own grid, so each applies their own equipped override independently — no host concept needed for that mode.

### GameScene: sync DOM lives/gold at end of create()

Push the correct lives + gold + income into the store explicitly at the end of `create()`. Uses the same `displayLives` selection as the update loop (`arenaManager.baseHp` for hero defence, else `this.lives`) so Hero Defence matches start with the right number.

## 2026-04-17 (cross-platform, cont.)

### Phase 5 — real native plugin integrations (Android)
Capacitor bridges stop being no-op stubs and start routing to real native plugins on Android. Every surface in `PlatformBridge` now has a working implementation behind it.

- **AdBridge** via `@capacitor-community/admob` (v8). `src/systems/platform/capacitor/CapacitorAdBridge.ts` wires `AdMob.initialize` on bootstrap, prepare+show for interstitial and rewarded, adaptive banner at the bottom, and a `Rewarded` event listener so `showRewarded()` correctly returns `'skipped'` when the user dismisses before the reward point. Preloads the next ad of each full-screen type after every show to minimise visible latency. Honors `PlayerInventory.isAdFree()` for short-circuiting every method.
- **IAPBridge** via `cordova-plugin-purchase` (v13). `CapacitorIAPBridge.ts` registers every SKU from our catalogue (ads-off + shard packs + every tower-faction skin-pack SKU generated from `SKIN_DEFS`) against the matching platform, hooks `when().approved` to track owned non-consumables + resolve pending purchase promises, auto-finishes transactions (server verification deferred), and waits out a 1.5s grace window on `restorePurchases()` so approved events flow in before we return. Consumables are deliberately not cached.
- **ProfileBridge** via `@osmanraifgunes/capacitor-game-connect` (v8, covers both Android Play Games Services v2 and iOS Game Center). `CapacitorProfileBridge.ts` implements `signIn`, `submitLeaderboard`, `unlockAchievement`; cloud-save falls back to localStorage scoped per-player-id until either the plugin grows Snapshots support or we bridge directly — contract is unchanged for callers.

Native-side plumbing landed alongside:
- `android/app/src/main/AndroidManifest.xml` — added `<meta-data>` for `com.google.android.gms.ads.APPLICATION_ID` + `com.google.android.gms.games.APP_ID`, both reading from string resources so real IDs drop into `strings.xml`.
- `android/app/src/main/res/values/strings.xml` — `admob_app_id` (Google's public test id, safe to commit) + `game_services_project_id` (000000000000 placeholder, must be swapped before PGS sign-in works).
- `MainActivity.java` — registers `CapacitorGameConnectPlugin` in `onCreate`.
- `ios/App/App/Info.plist` — `GADApplicationIdentifier` (iOS test id) + `NSUserTrackingUsageDescription` for App Tracking Transparency.

Docs (`admob-setup.md`, `play-games-services-setup.md`) updated to reflect the actual plugin choices and native-config edits required.

Verified: `tsc --noEmit` clean, 229 Vitest tests pass, production build succeeds (CapacitorPlatformBridge chunk lands at 160 KB — only loaded when a Capacitor runtime is detected, so web builds don't pay for it).

### Restore Purchases flow
User-facing "Restore Purchases" button in the Store header (native builds only — the web bridge returns `[]`, so the button would be a no-op there). Behind it, `restorePurchases()` in `src/systems/monetization/` asks `platformBridge().iap.restorePurchases()` for the user's owned non-consumable SKUs and re-applies them to `PlayerInventory`: `ads_off` flips the ad-free flag, `skin_pack_<faction>_<name>` SKUs are translated back to their internal skin id via a reverse map built at module load from `SKIN_DEFS`, then granted along with the bundled hero skin. Required by Apple App Store Guideline 3.1.1 for apps selling non-consumables. Consumable shard packs are intentionally excluded — the store won't re-emit them, and granting them again would enable reinstall-to-double-dip.

## 2026-04-18

### Lobby screens migrated to Preact DOM
Versus 1v1 and Circle Co-Op lobbies now render as DOM screens instead of Phaser scenes. New files:
- `src/ui/screens/LobbyScreen.tsx` — 1v1 with Host / Join / Manual phases, room code input, map + difficulty selector (host), faction picker.
- `src/ui/screens/CircleLobbyScreen.tsx` — 2-4 player co-op with roster, Setup Game gate (host, unlocks at ≥2 connected), difficulty + faction picker; keeps the same circle_Np auto-selection by player count.

Managers (`VersusManager` / `CircleManager`) created in the screen's effect scope, stashed into `game.registry` immediately before `UIBridge.startScene('DraftScene', ...)` so GameScene picks them up unchanged. A `launchedRef` flag skips the unmount `.close()` on successful handoff.

`ScreenId` gained `'lobby'` + `'circle-lobby'`; `MenuScreen.tsx` and `MenuScene.ts` now call `UIBridge.show(...)` instead of `scene.start(...)`. The two Phaser scenes (`LobbyScene`, `CircleLobbyScene`) are kept registered in `main.ts` as a fallback while the new screens bake in — remove once end-to-end multiplayer is verified.

### Two new 4-player circle maps
Authored via the new `/circle-editor.html` tool:
- `circle_4p` (Quadrants) — forest theme, 113 blocked cells, cross-divided quadrant zones.
- `circle_4p_hell_circle` — volcanic theme, 104 blocked / 184 animated / 232 no-build, inspired by Hell Circle TD.

Both registered in `Maps.ts` (`MapId` union + `MAPS` record + `CIRCLE_MAP_ORDER`) and `CircleMaps.ts` (`ALL_CIRCLE_MAPS`). The map editor's built-in dropdown lists all four so you can re-open and tweak any of them.

### Circle Co-Op map editor (5c)
New authoring tool at `/circle-editor.html` for building circumnavigation maps. Separate entry from the gauntlet editor so neither grows a mode switch. Round-tripped against the three existing JSON maps (82 blocked / 416×2 zone cells / all spawner waypoints preserved).

Editor features:
- Terrain brushes (Empty / Blocked / Animated / NoBuild) with drag-paint.
- Per-player zone painter with color-pickable overlays.
- Spawner list: each has Set Entry / Set Exit / Append Waypoint click-modes; waypoints reorder via ↑/↓ and delete; spawners add/remove on the fly.
- Player count toggle (2P/3P/4P) that resizes the spawner + zone-color arrays and demotes out-of-range zone assignments.
- Load JSON / Download JSON round-trip. Schema matches `src/data/maps/circle/*.json` exactly, so export → drop into the folder → `CircleMaps.ts` picks it up automatically.

Wired into `vite.config.ts` alongside `editor` and `skin-editor` so `npm run build` emits `dist/circle-editor.html`.

### Play Console achievement bulk-import — format fixes
`scripts/build-achievements-zip.mjs` now emits CSVs that pass Play Console's validator. Fixes discovered over two upload attempts:
- Removed `README.txt` from the ZIP root — Play Console rejects any non-CSV/PNG at the archive root.
- Column order in `AchievementsMetadata.csv` corrected: `Number of Steps` precedes `Points` (the importer is positional despite accepting headers).
- `Incremental` column takes `True`/`False` (not STANDARD/INCREMENTAL).
- `Initial State` is title-case `Revealed`/`Hidden` (not uppercase).
- Locale code in Localizations is BCP-47 `en-US` (not `en_US`).
- All three CSVs share the `Name` cross-reference column so Play Console can match rows across files.

### Review-pass cleanup
Tidy pass after `/review` on the tutorial branch: fixed `panCameraToStep` so it now handles `canvas-dynamic` targets (the three "place more towers" / "place frost" steps used dynamic rects that the pan was silently skipping); guarded `checkForSkipHintAfterDelay` so dismissing the skip-hint track doesn't immediately re-queue another check; collapsed the scene-lookup `as unknown as { allPaths }` casts into a single typed helper in `TutorialTargets`; dropped the `cam.pan` typeof guard in favour of the typed Phaser API; pulled the scattered animation delays (200/250/350/500/750 ms and 10 s TTL) into a `TIMING` constants block at the top of `TutorialManager`; added a TTL to `pendingAfterMatchLoad` so a stale queued trackId can't survive a 10s-abandoned match-load; removed the unused `econFrontierContent`/`econSendsContent` selectors and the now-redundant `data-tutorial-target="econ-content-*"` wrappers from `EconomyPanelDOM`; collapsed `gridCellRect`/`gridCellWorldRect` into a single source-of-truth using the shared `WorldRect` type; fixed a stapled comment block in `TutorialManager.init`.

### Tutorial match: comprehensive feedback pass
Large round of polish from actual play-testing on mobile + desktop, in rough chronological order:

- **Gold-init ordering bug** — tutorial was starting with 0 gold, 0 lives, empty map because the `this.economy.addGold(150)` line ran before `this.economy` was constructed, throwing a ReferenceError that aborted GameScene.create. Moved the bump to right after `EconomyManager` init.
- **Canvas spotlight camera-aware** — `resolveTarget` for canvas targets used to assume `zoom=1, scroll=0, DPR=1`, which was only true on desktop. Rewrote against `camera.worldView` (Phaser's own ground truth for "which world rect is currently visible") + the canvas bounding rect — linear interpolation, no assumptions about buffer size.
- **Scrimless tutorial match** — the 9999px spread-shadow scrim made the live gameplay unreadable. New track-level `scrimless: true` drops the scrim and the scrim click-catcher; only the pulsing gold ring remains. Applied to `tutorial_match`; other tracks keep the scrim since they sit over static menus.
- **Victory screen suppression** — wave 3 clear was firing `gameWon` → `GameOverScene` over the tutorial's closing popover. Now gated: `if (matchMode === 'tutorial') return;` before `goToGameOver(true)`. Player stays on the live board with their towers visible while reading the "You've got it" CTA.
- **Help modal portaled to `document.body`** — `.ui-screen > *` stacking context was scoping the modal's `z-index: 500` inside `.ui-header`, letting later `.ui-section` siblings paint on top. Switched to `preact/compat` `createPortal` so the modal lives at the document root. Also bumped backdrop to a near-opaque `rgba(10, 8, 15, 0.92)` with `backdrop-filter: blur(8px)` and added fade/rise animations.
- **Event-gated tap-through** — `ScrimClickCatcher` was rendering unconditionally whenever a spotlight had a rect, even when `onClickScrim` was undefined. For towerPlaced-gated steps, the four invisible `pointer-events: auto` divs swallowed every tap outside the tiny highlight and blocked the canvas. Now only rendered when `onClickScrim` is defined.
- **Loose-placement hints + pulse animation** — widened placement highlights to 5–7 cell strips (up from single cells) and added a 1.4s pulsing glow on the gold ring so the target draws the eye at mobile scale.
- **Dynamic path-aware hints** — new `canvas-dynamic` TutorialTarget kind with a `compute()` evaluated every frame. `nextMazeExtensionTarget()` inspects `GameScene.allPaths`, finds the current creep path's biggest deviation from row 13, and highlights the strip one row past that bulge — so the "place more towers" hints follow wherever the player is actually mazing (up, down, or both).
- **Frost tower introduction** — restructured the placement arc so the player runs wave 1 with two basic Bolts (core loop: maze → kill → collect), then meets Frost right before wave 2 (where the newly-boosted fast-creep count visibly demonstrates the slow effect). New `data-tutorial-tower-id` on each dock slot lets the tutorial point at the Frost slot specifically. Copy on `start_wave_2` / `watch_wave_2` calls out the synergy.
- **Mobile target offscreen** — first several mobile screenshots had the spotlight at wrong coords because of the camera-aware rewrite interacting with DPR / aspect-fit scaling. `worldView` rewrite fixed it permanently.
- **Camera unlocked during tutorial + auto-pan** — `setLocked(true)` was collapsing the grid into the top 16% of the mobile canvas. Removed; `TutorialManager.panCameraToStep` now smoothly pans (Sine.InOut, 350ms) to each canvas-target's world centre on step change. Player can also pan freely.
- **Top-banner popover placement** — new `Placement: 'top-banner'` pins the popover to viewport top-center, overlapping the WAVES/ECONOMY panels (less critical than the game board + tower dock on mobile). Applied to placement and wave-running steps.
- **Animated mobile zoom intro** — `DEFAULT_PHONE_ZOOM` bumped 1.8x → 2.4x and every mobile match now tweens `camera.zoom` from 1.0 → 2.4 over 750ms with `onUpdate` calling `centerOn` each tick (Phaser's `zoomTo` preserves scroll, which would drift the grid toward a corner). Gives a sense of scale on entry.
- **Scroll offscreen DOM targets into view** — new `useScrollIntoViewOnStepChange` hook inside `TutorialOverlay` calls `scrollIntoView({ behavior: 'smooth', block: 'center' })` if the resolved rect falls outside the viewport. Canvas targets skip this; they use the camera pan.
- **Pick-tower gating** — `pick_tower` step was click-through on mobile. New `dockTowerSelected(index, towerId)` EventBus event (emitted only on actual selection, not deselect) gates the step.
- **Auto-deselect dock on non-placement steps** — `TutorialManager.runStepEnter` now dispatches `requestSelectDockTower(-1)` whenever a non-placement step in `tutorial_match` activates. Prevents accidental tower drops during wave-watching or explainer steps.
- **Economy-panel auto-close on wave start** — `openSidebarPanel` now accepts `null` to collapse whichever panel is open; `start_wave_2` / `start_wave_3` onEnter close the ECONOMY panel left open by the preceding send/frontier steps.
- **Econ-tab switch + frontier/sends targeting** — new `tutorial-switch-econ-tab` window event flips the internal Economy tab. Tab switch is deferred with `setTimeout(0)` so React finishes mounting `EconomyPanelDOM` (conditional on `open=true`) before the listener registers. `buy_frontier` / `buy_send` now target the tab headers rather than the whole panel so the spotlight lands on the right section even if the switch lags.
- **Skip-hint mini-track + Quit label** — one-step `skip_hint` points at the `?` help button and fires the first time the player completes or skips any other track while on the menu. Gated on "at least one other track completed" so it doesn't surface on first launch. Plus a new track-level `skipLabel` option — the tutorial match overrides to `"Quit"` because dismissing there kicks back to menu, not just the overlay.

## 2026-04-17

### Tutorial match: scripted Arcane sandbox round
New `'tutorial'` MatchMode running inside GameScene via a thin TutorialMode subclass of StandardMode. Three hand-tuned waves (5 standards / 8 std + 2 fast / 12 std + 1 armored), a new dedicated map (`tutorial` MapId — single straight east-west path with zero obstacles, excluded from MAP_ORDER so it never shows in the picker), 250g starting gold and 99 lives so the player literally cannot lose. The match is gated: `canStartWave()` returns false until the player has placed at least one tower, so they can't punch through the Start Wave button without understanding what towers do.

Scripted as a 15-step TutorialTrack. Tower-placement steps use a new `gridCellRect` helper that produces `{ kind: 'canvas' }` targets so the spotlight lands on an actual grid cell; event-gated `advanceOn: { event: 'towerPlaced'/'waveStarted'/'waveCleared'/'sendPurchased'/'frontierPurchased' }` advances as the player performs the real action. Two new EventBus events (`sendPurchased` / `frontierPurchased`) emitted from StandardMode's send handler and BaseFrontierMode's purchase handlers — hooks the tutorial needs but which are also useful for future analytics.

Step content walks through: pick Arcane Bolt → place it in the path → see mazing bend the route → place a second tower → start wave 1 → watch kills drop gold → notice +10/w income → buy a send (economy panel auto-opens via the `onEnter` hook we already had) → start wave 2 → buy an Arcane Leyline Nexus (copy calls out its Overcharge ability and notes other factions have different frontier mechanics — Mechanical digs, Nature harvests, Void gambles) → start wave 3 → "You've got it" with a CTA back to menu.

New `TutorialStep.cta?: { label, action }` field surfaced in the Popover. On terminal steps, the CTA button replaces Next and runs the supplied action before completing the track. Basics' final step now has a "Play Tutorial Match" CTA that dispatches `tutorial-launch-match` (TutorialManager listens and calls `launchTutorialMatch` — starts GameScene with the right params and queues the scripted track for after the match-load splash dismisses). Tutorial match's final step has "Back to Menu" → `tutorial-go-menu`. Window-event dispatch rather than direct imports keeps TutorialTracks (content) free of a circular dependency on TutorialManager / UIBridge.

Menu `?` help list's replay path for `tutorial_match` routes through `launchTutorialMatch` so the scene actually exists when the spotlights try to resolve. Skipping the tutorial track mid-match also navigates back to the menu so the player doesn't get stranded in the 99-lives sandbox.

CameraController gets a `setLocked(flag)` method that disables pan/zoom/pinch and forces zoom=1, scroll=0 when locking. Tutorial engages it in GameScene post-`CameraController` creation — required because phones default to `DEFAULT_PHONE_ZOOM = 1.8`, which would misalign the canvas-rect spotlights against the grid cells.

### Pause menu visibility fix
The pause menu was invisible. The cause: GameScene's UI-camera setup installs an `addedtoscene` listener that auto-ignores every new game object on the UI camera. `showPauseMenu` explicitly told the main camera to ignore the overlay too — so both cameras ignored it and nothing rendered. Replaced the `cameras.main.ignore()` pattern with `uiLayer.register()` on the container and every child; UILayer.register correctly sets the cameraFilter bitmask to hide from main and show on UI. Side-effect: the Exit-to-Menu button in the pause menu is now reachable (it was always there, just on an invisible overlay).

### In-game tutorial primers wait for match-load splash
Same timing race as the app-startup splash, different splash. In-match primers (`income_standard`, `income_hero`, `income_battle`) fired on `GameScene.create()`, which runs well before the LoadingScreen (5s min display + 200ms fade) dismisses — so the first popover appeared over the faction splash. LoadingScreen now emits `match-loading-dismissed` when it fully unmounts; `TutorialManager.onGameSceneCreated` queues the trackId into `pendingAfterMatchLoad` and the dismissal event drains the queue. Same pattern as the `app-splash-dismissed` wiring for the first-launch basics track.

### Pause button wired, path indicator redesigned, faction tagline on load

Three tutorial-follow-ups ahead of the tutorial game scene work.

**Pause button fixed.** The DOM status bar's pause button called `GameUIStore.requestPause()`, which in turn called the registered `onPause` callback — except `GameScene` never registered one. So the button quietly did nothing. Added the callback (`onPause: () => this.togglePause()` in `registerCallbacks`), which dispatches to the existing `togglePause` that shows the in-game pause menu with Resume and Exit to Menu buttons. Fixes both "pause doesn't work" and "I can't quit a game" in one stroke — the exit path was always there, just unreachable without the P keybinding.

**Path flow indicator replaces the yellow pip.** The old single-`Arc` pip that lerped from entry to exit kept reading as a creep. Replaced with a `PathFlowIndicator` that samples each path every ~14 px, renders all samples via a single `Graphics` per path, and animates alpha + radius along a traveling sine wave so bright bands march from start to end. Always-on between waves, dims to 0.12 alpha during live waves (stays as a reference but doesn't compete with creeps), flashes bright for ~550 ms when `drawPath` rebuilds (tower placed or sold). Cool blue palette (`0x88bbff`) means it's unambiguously not a gold creep. Phase is preserved across path recomputes so the wave keeps flowing without resetting. New file `src/systems/PathFlowIndicator.ts`; the three old `pathPip*` methods and five state fields in `GameScene` collapse to one indicator array and two small methods.

**Faction identity tagline on the match-load screen.** The `FACTIONS[id].description` text ("Precision magic. Crits, AoE, and spell amplification.") existed only on the FactionSelect card, which players skip past. Slotted a non-italic, body-text line between the faction-name divider and the flavour quote on the LoadingScreen so every match starts by telling the player what their faction does. Random faction gets a sensible fallback since there's no dedicated description for it.

### Tutorial polish pass
First-pass feedback from playing through the tour. A grab-bag of fixes:

- **Splash timing race** — tutorial was popping over the AppLoadingScreen because I'd used a 3s timer after `app-preload-complete` to approximate "splash gone". Replaced with an explicit `app-splash-dismissed` window event fired from AppLoadingScreen's fade-out completion handler; TutorialManager listens for that with a 200ms buffer for DOM to settle.
- **Encyclopedia + Store split** — were one combined step; now two discrete popovers pointing at the respective buttons.
- **Final basics step now highlights Standard mode** — last "You're ready" step spotlights the Standard card instead of floating center, pointing the player directly at the recommended first-run mode. Required a per-card `data-tutorial-target="menu-mode-standard"` tag on the Standard mode card.
- **Drop `mode:standard` auto-primer** — redundant with basics, which already explains Standard.
- **Faction primers trimmed to the tip** — removed the "Arcane: Precision magic — crits and AoE" identity blurb; each faction track is now a single-step practical tip (e.g. "Stack crit towers on high-HP chokes"). Faction identity content will land as an in-game overlay in a later pass.
- **Income step wording** — "+N/w" → "+10/w" (concrete example, the early-game income the player will actually see). Also retargeted that step at the new `status-income` selector specifically rather than the whole status bar.
- **Economy panel step auto-opens the panel** — new `onEnter` hook on `TutorialStep`; the economy-panel step dispatches a `tutorial-open-sidebar-panel` window event, `GameSidebar` listens and sets its local `openPanel` state. Spotlight lands on the panel's actual content instead of a collapsed header.
- **Hero Defense income primer rewritten as shop walkthrough** — was two steps, now eight: intro (with corrected "returns as interest between waves" wording, the old "carries over" was flat wrong), shop overview (auto-opens economy panel), Items, Tomes, Accessories, Abilities, and a start-wave outro. Required wrapping each section of `HeroItemsDOM` in a `data-tutorial-target` div (hero-items / hero-tomes / hero-accessories / hero-abilities) so each step has a discrete spotlight target.

### In-game tutorial system
New players were bouncing off the game because several of its load-bearing mechanics (mazing, income from sends, Frontier buildings, per-faction asymmetry) aren't obvious from the UI. Added a joyride-style overlay that introduces each of these at the moment they become relevant — not all up-front — so the tutorial stays short even though it covers a lot of ground.

Everything is a **track**: `basics`, `income_standard/battle/hero`, `multiplayer`, per-faction primers (×11), per-mode primers (×5). Tracks are self-contained sequences of steps, triggered independently the first time their context is encountered. `basics` auto-starts 3s after the splash dismisses on first load. Mode primers fire on FactionSelect entry, faction primers on the subsequent screens (HeroSelect/CreepFactionSelect/Draft), income primers on GameScene create, the MP primer on LobbyScene/CircleLobbyScene open. Each track fires at most once per player — completion persists in `localStorage` under `td_tutorial_state`. A new `?` button in the menu header opens a list of every track with ✓ badges for completed ones, so anything can be replayed on demand.

Steps can advance by click (next/skip buttons on the popover) or by game event — step schema supports `advanceOn: { event: keyof GameEvents }`, which the TutorialManager wires to GameScene's per-match `EventBus` via `setGameEventBus(bus)` push/clear. GameScene now calls this in `create()` and again with `null` in `shutdown()`. Event-gated steps hide their Next button and don't advance on scrim click — forces the user to actually place the tower / start the wave.

Implementation: `src/systems/Tutorial/` (Manager, Tracks, Targets, Persistence) + `src/ui/tutorial/` (Overlay, Spotlight, Popover, MenuButton, `useTutorial` hook mirroring the `useGameUI` pattern). Spotlight uses a box-shadow cutout with a four-rect click-catcher so the highlighted element stays interactive but the dim scrim is clickable. Popover has auto-flipping placement with viewport clamping. Targets are either CSS selectors (`data-tutorial-target` on TowerDockDOM, StatusBarDOM, GameSidebar, MenuScreen) or Phaser canvas rects converted via the canvas bounding box + internal scale. No third-party tour library — all custom Preact, ~500 lines total.

### Celestial: life gain + Sanctuary actually work now
Both of Celestial's signature defensive mechanics were silently broken.

**`life_on_kill` (Acolyte, Absolution)** never fired. The handler scanned dead creeps for an `hp <= -900` sentinel, but `CreepManager` set the sentinel *after* tower updates and immediately filtered those creeps out of the array — so the proc window never existed. `CreepManager` now exposes a `justDiedCreeps` list populated in `processKills` before the filter, and `life_on_kill` iterates that explicit list instead of scanning for sentinels.

**`leak_absorb` (Sanctuary)** had no consumer. Charges would recharge every 10 waves, but nothing on the leak path ever checked them. `StandardLeakHandler` now queries for Sanctuary towers with charges and consumes one per leak, returning 0 damage (with an event log line).

**Hero Defense mode** gets both adapted to the mode's HP pool: `life_on_kill` heals the base for 5% of max HP per proc (parallels +1 life = 5% of the 20-life pool in Standard); Sanctuary runs a damage shield pool (5% of max base HP per charge) drained by `ArenaManager` before base HP falls, refilled on the 10-wave recharge cadence. New `GameMode.onLifeGain` / `GameMode.absorbDamage` hooks keep the Standard / HD branching clean.

### Destroyed frontier buildings actually go away
Previously, when a mine collapsed from digging too deep it stayed as a red "DESTROYED" row in the frontier panel and its doodad persisted on the map forever. Now:
- `OwnedBuilding` carries a `_doodad` handle (just an object with a `destroy()` method — keeps `FrontierManager` Phaser-free).
- `GameScene.placeFrontierDoodad` returns the Phaser image; `BaseFrontierMode` stashes it on the owned building.
- `FrontierManager.destroyBuilding` tears down the doodad when a dig collapses.
- `syncFrontierToDOM` no longer emits a destroyed entry at all, and the dead "destroyed" styling was removed from `EconomyPanelDOM`.

### Creep inspector migrated from Phaser to DOM
The creep info panel (shown when you click a creep) was the last major in-game UI still rendered by Phaser — a Container with Graphics + 3 Text objects, manually positioned each frame. Now lives in `CreepInfoPanelDOM.tsx` subscribing to a new `selectedCreep: CreepStats` state in `GameUIStore`.

`GameScene` publishes a fresh snapshot each frame while a creep is inspected (~60Hz); `updateSelectedCreep` does a shallow-equal check and skips `notify()` when nothing changed — which is most frames while the creep is just walking. Preact only re-renders on real deltas (HP ticks, armor shred, effect expiry), so the cadence is effectively free.

Desktop: inline collapsible panel in the left sidebar, faction-colored title, boss badge. Phone: floating card above the status bar, sharing the slot with the tower info panel (they're already mutually exclusive). HP gets its own gradient bar on top of the panel — green→amber→red shading based on percent remaining.

Deleted `src/ui/CreepInfoPanel.ts` (149 lines) and its 6 touch points in `GameScene`.

## 2026-04-16

### Project renamed: Tower Defence → Factions
The game is now called **Factions**. User-facing titles updated across HTML, PWA manifest, in-game headers, and server dashboards. Genre phrases like "tower defence" stay as descriptive text. Repo name, directory, `package.json` name, and Vite base path `/tower_defence/` are unchanged — those are tied to the GitHub Pages URL.

### App-startup splash + background icon preheat
New `AppLoadingScreen` shown on first page load: "FACTIONS by Running Man Games" title card with progress bar driven by Phaser's Loader events (0-80%) and an icon preheat phase (80-100%). Minimum 2.5s display so it always feels intentional.

The real win is the preheat: `IconPreheat` walks every tower + hero id via `requestIdleCallback` after BootScene finishes, extracting each idle frame into the DOM data-URL cache. Opening the Store for the first time used to block the main thread for hundreds of ms while `canvas.toDataURL` ran synchronously per icon — now the cache is warm before the splash even dismisses (smoke test: Store opens in ~325ms with 153 cached icons). `SkinPreview` also falls back to a faction-tinted placeholder if an icon isn't ready yet, so the edge case of opening Store faster than the preheat never visibly hangs.

### Mobile tower info no longer hides behind the status bar
On phones, the floating tower-info card had a fixed `bottom: 120px` that only cleared the tower dock — the status bar wraps to 2-3 rows on narrow viewports (~107px on a 400px-wide phone), so its top edge pushed up past the card and painted over the Upgrade/Sell buttons. `GameSidebar` now measures the status bar with a ResizeObserver and positions the card dynamically above it with an 8px gap, regardless of wrap count.

### In-game changelog migrated to DOM, re-keyed by date
The 435-line Phaser `ChangelogScene` is gone. All 24 entries (v1-5 through v28) live in `ChangelogScreen.tsx` as structured DOM, now headed by **date** (derived from the shipping commit of each feature) instead of version number. Phaser scene registration removed, legacy `MenuScene` button rerouted through `UIBridge.show('changelog')`.

### Phaser 4 upgrade
Bumped the engine from **Phaser 3.90 → Phaser 4.0 ("Caladan")**. Two behavioural changes in v4's ESM bundle required code adjustments:

- **Default export removed.** All 21 files that did `import Phaser from 'phaser'` now use `import * as Phaser from 'phaser'`.
- **No more `window.Phaser` global.** v3's UMD wrapper installed Phaser as a side-effect when the module loaded; v4's ESM bundle doesn't. 36 files referenced `Phaser.Math.Clamp`, `Phaser.Textures.FilterMode.NEAREST`, `Phaser.Geom.Rectangle` etc. at runtime via ambient types without importing phaser. Each now imports the namespace explicitly — no load-order dependencies, no magic global.

Everything else was transparent: no custom pipelines, shaders, preFX/postFX, `Phaser.Geom.Point`, `Phaser.Structs.*`, `Math.PI2`, `DynamicTexture`/`RenderTexture`, TileSprite cropping, or removed plugins in the codebase. End-to-end smoke test (Menu → faction select → enemy select → Draft → GameScene) is clean.

### Bug fix: Infernal fiend mobile sprite
The Infernal "Fiend" (`infernal_bomber`) mobile spritesheet had been 404ing for a while — the filename derivation stripped the `infernal_` prefix from the towerId to get `bomber`, but the asset on disk is `fiend_mobile.png` (matching the display name). `SpriteManager` now derives the filename from the sheetKey, which already encodes the correct asset name for every mobile unit.

## 2026-04-15

### UI/UX Rework — Pixel-Indie Clean
Major visual refresh across the entire DOM UI layer. Warm dark plum palette replaces the old pure-black look, with three typefaces (Silkscreen for titles, DM Sans for body, VT323 for stats/data) and a consistent design token system.

- **PWA support** — installable as a standalone app on mobile and desktop. Service worker caches assets for offline play after first load. Tower icon on plum background.
- **Design token system** — new `tokens.css` with full palette (backgrounds, borders, text, jewel-tone accents, faction colors, rarity tiers), spacing scale, and type scale. All shared classes (`.btn`, `.card`, `.ui-section`) auto-updated.
- **Phone gameplay fixes** — floating tower info card above dock instead of full-width sidebar takeover. Status bar wraps on narrow screens. Tower dock scrolls horizontally with snap inertia. 44px minimum tap targets on all interactive elements. Fixed mobile touch passthrough (scrollable overflow no longer blocks Phaser canvas). Canvas now resizes on every viewport change, not just breakpoint crossings.
- **Menu screens refreshed** — GameOverScreen with big VT323 hero numerals for shards/score/level. HeroSelectScreen and DraftScreen cards responsive with `min(260px, 100%)`. Wave count modal capped to viewport. Leaderboard with right-aligned VT323 columns.
- **Contrast pass** — 75% of hardcoded hex colors migrated to semantic tokens. VT323 data font applied to all game panels (waves, economy, sends, essence, hero items). Tablet CSS (601-1200px) fleshed out.
- **BAR_HEIGHT extracted** to config.ts — ResponsiveManager no longer imports Phaser UI files. EventLog stripped to DOM-only facade.
- **4K/ultra-wide** — `.ui-screen` max-width 1800px centered, padding scales with clamp(). Font bumps at 2000px+ and 2800px+.
- **Store roll animation** — strip padding scales with viewport (50vw), reveal synced to CSS `transitionend` instead of drifty setTimeout.
- **Utility CSS classes** — `.row-wrap`, `.row-center`, `.stack`, `.stat-value-lg/md/sm`, `.font-pixel`, `.font-data` for inline-style reduction.
- **Noise/film-grain overlay** on all screen backgrounds for texture.

## 2026-04-14

### Gauntlet Map Updates
- **All 11 gauntlet maps re-imported** from the map editor with expanded structure placements.
- **Iron Foundry (Mechanical)**: 5 → 32 structures — full factory floor build-out.
- **Ancient Grove (Nature)**: 10 → 22 structures.
- **Data Grid (Cypherpunk)**: 11 → 20 structures.
- **Warzone Outpost (Military)**: 11 → 16 structures.
- **Hellscape (Infernal)**: 11 → 15 structures.
- **Hive Tunnels (Aliens)**: 6 → 10 structures.
- **Rift Dimension (Void)**, **Concert Hall (Harmonic)**, **Mind Palace (Psionic)** also expanded.
- Descriptions preserved across the re-import (editor doesn't export them).

### Hero Skins (20 new)
- **Runtime palette-swap system** in `src/systems/PaletteSwap.ts` — generates skinned hero spritesheets on demand from the base hero PNG using HSL transforms (and/or exact hex swaps). Editor-output-compatible for when the skin editor gains hero support.
- **One hero skin per existing tower-skin theme** (20 total): Corrupted/Sandstone/Moonstone/Blood Magic Arcanist · Gilded/Factory Fresh Engineer · Autumn Druid · Whiteout Shadow · Desert Storm/Arctic Warden · Albino Necromancer · Cyber Sakura/Redline/Offline Duelist · Frostfire Berserker · Fallen Paladin · Emerald Monk · Heavy Metal/Neon Rave/Synthwave Ranger.
- **Cost tiering**: common 200 / rare 400 / epic 600 shards (half the tower-pack price since one character vs full faction).
- **Hero skin equipping**: Inventory + Store screens already supported `target: 'hero'` — the new defs slot in automatically.
- **Bug fix**: `Hero.ts` was importing `getHeroSheetKey` from SpriteManager (skin-unaware) instead of resolving the equipped skin. Now uses `ensureHeroSkinTexture()` which lazily generates the palette-swapped spritesheet on first use.

### Test button
- **+5000 Shards (test)** button on main menu for development.

### Bug fixes
- **Mobile unit skins now apply correctly when placed.** Anim frames in `createSpriteAnimations` were always bound to the BASE sheet key, so playing any animation on a skinned mobile unit would reset its texture to the base. Affected every mobile unit skin (rifleman/brawler/heavy/commander Arctic+Desert Storm, alien_swarmling, infernal_bomber). Fix: parallel anim sets per loaded skin variant + per-sprite suffix lookup.
- **Creep sprites no longer linger when killed by DoT effects** (burn, poison). The DoT death branch in `Creep.update()` was destroying graphics but skipping the sprite cleanup that the regular `takeDamage()` path runs.
- **Selecting a tower in Hero Defense no longer throws** `ReferenceError: require is not defined`. Replaced two CommonJS `require()` calls in `GameScene.towerToStats` with proper ESM imports.

### Hero skin pack bundles + rolls
- **Tower-faction packs now bundle the matching hero skin.** Buying e.g. `Gilded Mechanical Pack` also grants `Gilded Engineer`. Pack prices bumped ~50% (common 400→600, rare 800→1200, epic 1200→1800).
- **Hero skins added to the roll pool** at one rarity tier above their tower-pack equivalent (common→rare, rare→epic, epic→legendary). Direct-purchase prices match the bumped tier.
- New `SkinDef.bundles` field in StoreDefinitions; `PlayerInventory.purchaseSkin` grants bundled IDs alongside the main purchase.

### Tower dock skin labels
- **Dock card tooltips now prefix the tower name with the equipped skin theme** — e.g. "Gilded Flame ($100g)" instead of just "Flame ($100g)". New `getThemeLabelFromSuffix(faction, suffix)` helper looks up the human-readable theme label.

### Selected tower range stays visible
- **The range circle now persists for the entire duration a tower is selected** (inspect mode), instead of being wiped any time the pointer moved. `handleHover()` no longer clears `rangeGraphics` when in inspect mode, and the range is redrawn each frame so it tracks moving mobile units.

### Sprite previews on store/inventory/roll cards
- **Store skin cards now show sprite previews.** Tower-faction packs render all of the faction's towers in a row (so you see the whole pack at a glance), per-tower skins show the single tower icon, and hero skins show a hero portrait — all rendered with the skin's palette applied.
- **Roll strip + result reveal show sprites too.** The casino strip cards each preview the skin they represent, and the "NEW SKIN!" reveal card shows a larger preview of what you won.
- **Inventory cards show the same previews.**
- New `SkinPreview` Preact component (`src/ui/components/SkinPreview.tsx`). `getTowerIconUrl` extended with an `overrideSuffix` arg; new `getHeroIconUrl` companion. Hero skin textures are generated lazily via `ensureHeroSkinTextureBySuffix` so previews work even for unowned skins.

## 2026-04-11

### Endless Mode + Streamlined Menu
- **NEW MODE: Endless** — infinite wave scaling, play until you lose. Random creep faction every 10 waves, boss every 10 waves. HP scales cubically beyond wave 50, speed caps at 3x.
- **Merged Sprint/Standard/Marathon** into a single "Standard" mode with wave count picker overlay (Quick 15 / Standard 30 / Extended 100).
- **Menu streamlined** from 8 mode cards to 7. Endless card in orange.
- GameOver shows "Survived X waves" for Endless instead of "Wave X/Y".
- Endless skips creep faction select (auto-random since factions rotate).

### Custom Maps
- **Custom Maps menu**: browse, import, and play user-created maps from the main menu.
- **Map editor integration**: "Open Map Editor" button opens `/editor.html` in a new tab for visual map design.
- **Import from clipboard**: paste a Full Map JSON from the editor to save a custom map.
- **localStorage persistence**: custom maps saved in browser storage, persist between sessions.
- **Multiplayer sync**: host's custom map auto-sent to all peers via WebRTC — works in Versus 1v1 and Circle Co-op.
- **Scene data flow**: `customMapDef` threaded through FactionSelect → Draft → HeroSelect → GameScene.

### Structure Art Rework
- **93 structures** (up from 90) with detailed pixel art across all 11 factions.
- Resized: mushroom ring, tank hangar, landing pad, server farm, speaker stack, music stand, colossus, altar of light, steam boiler, smokestack.
- Replaced: motor pool → military tents, lava font → pentagram, DJ booth → conductor podium.
- Added: infernal skull small (1×1), cyber cable H/V runs.
- All alien structures repainted from purple to green/organic palette.
- 36 structures fully redrawn with 2-4x more detail (batch 3).
- Automated sprite export via Puppeteer (`node scripts/export-sprites.mjs`).

### Terrain Tile Fixes
- Void terrain brightness toned down ~30-40% across all palettes.
- Infernal terrain intensity reduced ~25%, lava pool center tiles merge seamlessly.
- Celestial holy water center tiles merge seamlessly.
- Psionic thought pool center tiles merge seamlessly.
- Harmonic stage block redesigned as 3/4 angle orchestra chairs.
- Harmonic sound pool redesigned as concentric bass wave ripples.

### Map Editor & JSON Maps
- Standalone map editor at `/editor.html` — deployed alongside the game.
- Maps stored as JSON files in `src/data/maps/` (replaced procedural builder functions).
- Editor features: terrain painting with real tileset tiles, structure placement with textures, drag to move, import/export JSON, save to file.
- Structure sprites bake faction ground tiles as background.

## 2026-04-10

### Animated Large Structures
- **90 large multi-tile structures** across all 11 factions (up from 22). Each faction now has 8-10 structures ranging from 2x2 to 12x2 cells.
- **3-4 frame animation** on every structure: brazier flames flicker, radar dishes rotate, neural threads pulse, lava overflows, crystal nexuses refract light, pipe organs play, roulette wheels spin, and dozens more.
- **TerrainManager animation support**: Structures load as spritesheets when animated, with per-structure Phaser animation keys (`struct_anim_{id}`) at 1.5 fps.
- **108 structure placements** across gauntlet maps — every faction homeworld now features 6-11 animated structures woven into the terrain.
- **New structures by faction**: Military (guard tower, ammo bunker, radar dish, tank hangar, landing pad), Psionic (neural loom, stasis pod, synapse hub, psychic beacon, dream chamber), Infernal (bone cage, lava font, demon gate, skull pile, torture rack), Arcane (crystal nexus, rune circle, scrying pool, spell forge, crystal cluster, enchanting table, mana well), Mechanical (gear assembly, steam boiler, conveyor terminal, crane arm, scrap heap, smokestack), Nature (sacred pond, mushroom ring, hollow log, berry bush, stone shrine, waterfall, bee hive), Cypherpunk (server farm, hologram table, cable nest, crypto miner, neon sign, hacker station, firewall node), Celestial (oracle fountain, marble colossus, cloud throne, sun dial, altar of light, angelic statue), Aliens (egg cluster, acid pool, chitin wall, spore vent, cocoon cluster, feeding pit, tunnel mouth), Harmonic (pipe organ, DJ booth, speaker stack, harp, music stand, spotlight rig), Void (rift portal, chaos obelisk, dice altar, roulette wheel, void crystal, card table, fortune teller).

## 2026-04-09

### Faction Gauntlet Mode
- **NEW GAME MODE**: Faction Gauntlet — fight all 10 enemy factions in 10-wave stages across unique homeworld maps. 100 waves total.
- **10 faction homeworld maps**: Crystal Caverns (Arcane), Iron Foundry (Mechanical), Ancient Grove (Nature), Rift Dimension (Void), Warzone Outpost (Military), Hive Tunnels (Aliens), Data Grid (Cypherpunk), Hellscape (Infernal), Sky Citadel (Celestial), Mind Palace (Psionic), Concert Hall (Harmonic).
- **10 custom terrain sprite generators**: Every faction homeworld has unique pixel art terrain with auto-tiled edges (16 NESW variants), animated blocked tiles (lava flow, acid bubbles, scan lines, rune swirls, thought ripples, sound waves, steam vents, enchanted sparkles, burning rubble, void rift energy), and 8 faction-specific ground doodads.
- **Preview screen**: Shows full randomized stage order with faction names, map names, and wave ranges before starting.
- **Stage transitions**: Fade to black → "Stage N: [Faction Name]" banner → fade in new map. Towers destroyed, lives reset to 10, gold reset, frontier persists.
- **Stage scaling**: HP 1x-4x, speed 1x-1.5x, extra count ramp across 10 stages.
- **HUD**: Shows "Stage N/10: [Faction Name]" during gauntlet gameplay.

### Creep Sprites
- **176 unique creature sprites** across all 11 factions — each creep type gets a faction-specific creature design with 4-frame walk cycle + 3-frame death animation.
- **Creep Faction Select**: New screen after faction select lets you choose which enemy faction's creatures you face.
- **Art feedback applied**: Non-directional designs (spiders, embers), gambling motifs (void dice), blood priest, speaker bass drop, brain-dome mages, angel wings, floating musical pips, and more.
- **Hero Defense**: Arena creeps now use faction sprites too.

### Terrain System
- **Themed terrain**: 6 terrain themes (forest, mountain, water, stone, volcanic, generic) with auto-tiled sprites.
- **10 faction terrain themes** for gauntlet maps (circuit, hellscape, arcane_crystal, void_rift, urban, hive, marble, neural, concert).
- **Ground doodads**: ~13% of walkable tiles get scattered decorations (bushes, flowers, pebbles, mushrooms).
- **Animated water + lava**: 3-frame ripple/flow animations.

### Tower Targeting Priority
- **5 targeting modes**: first (closest to exit), closest (to tower), strongest (highest HP), weakest (lowest HP), fastest.
- **17 towers** assigned thematic targeting: snipers → strongest, frost → fastest, chain → closest, gamblers → weakest.
- Targeting mode shown in tower dock tooltip.

### Desktop Zoom + Pan
- **Scroll wheel zoom** toward cursor position, **+/-/⊙ buttons**, max 8x zoom.
- **Middle-click drag** or **left-click drag** (no tower selected) to pan.
- **Dual camera**: UI stays at 1x while game zooms.

### Mobile Improvements
- **Responsive tower bar**: Buttons size to fill available width.
- **Camera fixes**: Viewport clipped above UI bars, elastic bounds, bottom safe margin.
- **Larger tooltips**, encyclopedia text ~25% bigger, gold/lives visible.

### Multiplayer
- **Signaling server** (Cloudflare Workers): Room codes replace clipboard SDP exchange. Host creates room → 4-letter code → joiner types code → auto-connects.
- **Analytics dashboard** at signal.streamingsplats.com: Line charts, faction popularity, world map, game mode tracking.
- **Versus fixes**: Sends go to opponent (not self), wave sync, minimap fades during build, opponent tower sprites.

### Code Quality
- **UILayer**: Centralized UI object factory, eliminated per-frame camera filter hack.
- **PanelBase**: Reusable sidebar panel class with dynamic item management.
- **BaseFrontierMode**: Shared frontier logic, eliminated ~120 lines of duplication.
- **Proper shutdown**: destroy() on all modes/panels, event bus cleared, camera removed.
- **UIScale**: 11 new centralized properties replacing scattered isPhone ternaries.

## 2026-04-07

### Sprite Art System
- **Hybrid sprite rendering**: Factions with pixel art use Phaser Sprites; others use Graphics primitives. Clean migration path per faction.
- **All 11 factions** have complete spritesheets: towers (with per-level upgrade art), projectiles (travel + impact animations), and heroes (directional walk/attack/ability frames).
- **6 mobile unit walk-cycle sheets**: Rifleman, Brawler, Tank, Commander, Swarmling, Fiend — each with 4-direction walk + attack animations.
- **Tower picker icons**: Tower select bar shows sprite icons instead of truncated text labels.
- **Hero select portraits**: Hero picker shows sprite idle frame instead of colored diamond (desktop + phone).
- **Encyclopedia icons**: Tower and hero detail pages display sprite art.
- **Per-level tower art**: Towers visually progress as they upgrade (more detail, glow, particles per level). Extended tower sheets with 4 rows × maxLevels per faction.
- **Sprite preview tool**: `sprites.html` page renders all generators with "Download All (ZIP)" button for batch export.

### Gameplay Balance
- **Heavy Gunner → Tank**: Renamed, rethemed as armored vehicle. Slower (moveSpeed 45), longer range (4.5-6 tiles), fires AoE explosive shells.
- **Brood Mother**: New `commander_aura` — +20% damage, +15% attack speed to Swarmlings within 6 tiles.
- **Firewall buff**: DPS increased to 35, adds 65% slow to creeps crossing the beam.
- **Hero Defense Tomes**: Three new purchasable tomes in the item shop:
  - XP Tome (100g): Grants 50 + level×5 XP
  - Stat Tome (250g+): +5 DMG, +30 HP, +0.1 AS (cost scales +50g per purchase)
  - Interest Tome (200/400/800g): Upgrades interest rate from 2% → 3% → 4% → 5%

### Visual Polish
- **Meteor ground-targeting**: Splash projectiles lock destination at fire time (don't track moving targets). No rotation on splash projectiles.
- **AoE impact scaling**: Splash impacts scale to match AoE radius with NEAREST filtering for crisp pixel art.
- **Flamethrower**: Larger projectile sprite (38px) for visible flame burst.
- **Tower rotation disabled**: Whole-tower rotation looked bad; will revisit with directional sprite art.
- **Mobile unit attack effects**: Melee impact bursts, bullet trails, AoE flash rings for military units.

### UI Fixes
- **Mobile zoom/pan**: Elastic bounds scale properly with zoom level. Pinch anchors to touch midpoint via getWorldPoint().
- **Pause menu**: Centers on screen (not world) — works at any zoom level.
- **Tower tooltip**: Positioned relative to actual bar Y on mobile (not hardcoded desktop value).
- **Send panel**: Expanded to 190px on desktop for T2 sends. Sizing moved to UIScale.
- **Event log**: Text bottom-anchored so newest entries always visible.
- **Creep info panel**: Height now accounts for all stat lines + effects (shield/slow no longer clipped).
- **Scene cleanup**: GameScene shutdown handler destroys towers/creeps/listeners on exit.

## 2026-03-21

### Mobile Phone Support
- **Phone breakpoint** (<600px): New `phone` layout mode in ResponsiveManager. Full 36-col grid preserved (maps require it), Phaser Scale.FIT handles scaling.
- **Pinch-to-zoom**: Two-finger gesture zooms the camera 1x–3x. Phone starts at 1.8x zoom so grid details and text are readable.
- **Drag to pan**: Single-finger drag pans the camera when zoomed. 8px threshold distinguishes taps from pans — no accidental tower placements.
- **Touch input rework**: Clicks deferred to pointerup on touch (after pan detection). Uses `pointer.worldX/worldY` for accurate grid coords at any zoom level.
- **GameControlBar**: Touch buttons for wave start, speed, pause + hero ability buttons (Q/W/E/R/T) with cooldown overlays. Placed below the tower bar.
- **SidebarOverlay full-screen on phone**: Full canvas overlay instead of side panel, larger close button, darker scrim.
- **TowerSelectBar phone sizing**: Smaller buttons (42px vs 52px), tighter padding, no hotkey numbers on phone.
- **HeroSelectScene carousel**: Single-card view on phone with prev/next navigation and dot indicators instead of 3-across.
- **MenuScene responsive**: Map buttons in multi-row grid, 2-column mode cards, smaller difficulty buttons, dynamic Y offsets.
- **FactionSelectScene responsive**: 3-column layout (vs 6), smaller cards (90px vs 140px), condensed text, tower list hidden on phone.
- **Dynamic grid**: Grid, Pathfinding, and InputManager use dynamic `grid.cols` for bounds checking.

### Hero Defense Polish
- **2% interest** on gold at end of each wave — rewards saving for bigger purchases.
- **Stat accessories**: War Gauntlet (+15 dmg, 800g), Heart of Iron (+200 HP, 900g), Rapid Quiver (+25% AS, 1000g), Hawk Eye (+60px range, 1100g).
- **Removed Phase Boots** accessory.
- **Sidebar shows attack speed** (AS: X.XX/s) instead of move speed.
- **In-game changelog** updated to v21 with all Hero Defense changes.

## 2026-03-20

### Hero Defense Enhancement — 8 Features

Major overhaul of Hero Defense mode. Combat is deeper, more responsive, and has real progression now.

**Foundation:**
- **Tower Assists**: Leaked creeps now enter the arena with their current HP instead of full HP. Tower damage finally matters — a half-dead creep is a half-dead arena creep.
- **Floating Damage Numbers**: Pool of 30 text objects that float up and fade. Every hit, heal, crit, ability, and level-up shows colored text (white=normal, yellow=crit, purple=ability, red=hero damage, green=heal, orange=level up). Dodge shows "DODGE" text.

**Progression:**
- **Hero Leveling (1-15)**: Arena kills grant XP (10 normal, 50 boss, 100 elite). Each level gives +15 maxHP, +3 damage, +0.02 attack speed. Milestones: Level 5 = Q cooldown -20%, Level 10 = W effect +30%, Level 15 = E damage +50%. XP bar shown in sidebar.

**Combat Depth:**
- **Ultimate Abilities (R key)**: Warden gets Fortress (invuln 5s + taunt all creeps, 90s CD), Mage gets Meteor Storm (3 meteors × 150 dmg AoE, 120s CD), Shadow gets Death Mark (mark all → 30% bonus damage after 3s, 100s CD). Cooldowns shown in sidebar.
- **Visual Indicators**: Ground-targeted abilities (Blink) enter targeting mode with preview circles. Range ring around hero, crosshair at cursor. Click to cast, same key or ESC to cancel. Death Mark shows purple rings on marked targets. Fortress shows golden invulnerability ring.
- **Arena Creep Waves**: Each TD wave now also spawns 3-6 arena creeps matching the wave composition, independent of leaks. The arena always has action. Count scales with wave number.

**Content & Economy:**
- **Elite Arena Events**: Special enemies at wave milestones. Shield Guardian (wave 10, 8x HP, shields nearby creeps every 8s), Base Charger (wave 20, 12x HP, ignores hero and rushes base), Necromancer (wave 30, 6x HP, resurrects dead creeps every 5s). Orange indicator, 100 XP each.
- **Accessories with Rotating Shop**: 1 accessory slot, 12 accessories total. 3 random offers rotate every 5 waves. Actives use T key (Healing Potion, Phase Boots, Battle Horn). Passives include lifesteal, frost slow, chain lightning, berserker scaling, guardian angel revive, thorns reflect, bonus gold per kill. Buying replaces current accessory.

### Faction Heroes & Melee Balance
- **Each hero belongs to a faction**: Warden=Military, Mage=Arcane, Shadow=Void, Paladin=Celestial, Ranger=Harmonic, Berserker=Infernal, Necromancer=Aliens, Monk=Psionic, Engineer=Mechanical, Duelist=Cypherpunk, Druid=Nature.
- **Faction hero guaranteed**: If you pick a non-random faction, your faction's hero is always one of the 3 offered. Faction name shown on hero cards (highlighted gold for your faction's hero).
- **Melee heroes buffed**: All 6 melee heroes got significant HP increases (+100-150) and innate base armor (2-8). Warden is the tankiest (650 HP, 8 armor), Shadow the lightest melee (420 HP, 3 armor).
- **Hero descriptions updated** to reflect faction identity (e.g. "Void assassin", "Celestial champion", "Psionic adept").

### Hero Level Cap Removed & AoE Accessories
- **No max hero level**: Heroes can now level indefinitely past 15. Each level still queues an upgrade point.
- **3 new splash accessories**: Cleave Axe (900g, 40% splash in 50px), Inferno Blade (1400g, 60% in 70px), Tempest Hammer (2000g, 80% in 90px). Attacks deal % of damage as AoE around the target with an expanding ring VFX.
- **Arena kill gold**: All arena kills now give 0.33x base kill gold (unified for leaked and wave-spawned creeps).

### Ability Visual Effects
- **Full VFX system** for hero abilities: expanding rings for AoE, dash trails, teleport flashes, stun impacts, meteor impacts with shockwaves, chain lightning bolts, execute flashes, buff rings, and death mark detonation effects.
- New `ArenaEffects.ts` module with 7 effect types (circle_expand, circle_pulse, flash, dash_trail, ring, lightning, shockwave), each with proper fade-out and animation.
- Meteor Storm now shows fiery impact circles and shockwaves at each landing zone.
- Chain lightning shows jagged lightning bolts between targets.

### Ability Upgrades via [+] Buttons
- Each level-up point can now be spent on upgrading a specific ability instead of just stats.
- `[+]` buttons appear inline next to each ability (Q/W/E/R) when upgrade points are available.
- Each ability upgrade: +20% damage/effects, -5% cooldown, +10% AoE radius. Upgrade count shown as `+N`.
- Ultimate (R) can be upgraded once unlocked at level 6.

### Healer Creep Balancing
- **Diminishing returns on heal stacking**: Each additional heal source on the same creep per tick is halved (1st=100%, 2nd=50%, 3rd=25%...). 5 stacked healers now give ~194% instead of 500%.
- **Healers receive only 10% healing**: Creeps with heal_aura or flat_heal_aura traits get 90% reduced incoming heals, preventing healer balls from being unkillable.

### Hero Defense Economy Nerf
- TD kill gold reduced to 30% (was 100%) — 10x creep count was generating too much income.
- Wave income halved.
- Arena kill gold reduced to 5% of base (was 10%).
- Boss waves spawn half as many arena creeps.

### Heroes Encyclopedia Page
- New "Heroes" tab in the Encyclopedia with a carousel browser for all 11 heroes.
- Shows hero icon, stats, all abilities (Q/W/E), ultimate (R), cooldowns, and playstyle tags (Melee/Ranged, Fast/Slow, Tanky/Squishy).

### Accessory & Leveling Rework
- **3 accessory slots** (up from 1). No duplicates. Costs increased ~10x (600-2000g) to make them meaningful investments.
- **Skill upgrades on level-up**: Instead of auto-applying stats, each level queues an upgrade choice: +30 HP, +5 damage, +0.05 attack speed, or -10% ability cooldowns. Multiple pending upgrades stack.
- **Ultimate locked until level 6**: R ability grayed out in sidebar until hero reaches level 6, then shows "[R] UNLOCKED!".
- **XP rebalance**: 1 XP per normal kill, 5 per boss, 10 per elite. XP curve = level × 15.

### 8 New Heroes + Random Draft
- **11 heroes total** (up from 3): Warden, Mage, Shadow, Paladin, Ranger, Berserker, Necromancer, Monk, Engineer, Duelist, Druid.
- **Random draft**: Each game offers 3 random heroes to choose from. Reroll button available.
- Hero cards now show ultimate ability (R) in purple alongside Q/W/E abilities.
- New heroes cover all playstyles: tanks (Paladin, Berserker), ranged (Ranger, Engineer), melee DPS (Monk, Duelist), casters (Necromancer, Druid).

### Procedural Random Map Generator
- **New "Random" map option** in the map picker (menu, lobby, versus). Generates a unique map from a seed using chunk-based terrain features.
- **6 layout templates** (classic, dual_entry, siege, gauntlet, diagonal, corridor) define entry/exit positions. The generator picks one randomly and fills terrain procedurally.
- **Terrain feature library**: Lakes (circles), ridges (vertical walls with gaps), pillars (clusters), walls (horizontal with gaps), islands (blocked core + NoBuild ring), and boulder clusters. Features are randomly placed and validated via A* to guarantee all paths remain passable.
- **Difficulty-linked terrain**: Easy maps are open (8-10% blocked), Insane maps are cramped (18-22% blocked) with more NoBuild zones and longer minimum paths. Each difficulty level feels structurally different.
- **Daily seed toggle**: When Random is selected, a "Daily" toggle appears. ON = everyone gets the same map that day (seed = YYYYMMDD). OFF = fresh random seed each game.
- **Versus integration**: Random maps in 1v1 use the existing shared seed mechanism — both players generate identical maps from the same seed.
- **Seed display**: The active seed is shown in the top-right corner during gameplay so players can share/compare maps.
- **Seeded PRNG**: Uses mulberry32 for fast, deterministic generation. Same seed + same difficulty = identical map every time.

## 2026-03-18

### Send Scaling & Tier 2 Sends
- **Send cost scaling**: Send costs now increase +10% per 5 waves (rounded to nearest 5g). Income rewards also scale slightly (+0.5 per 10 waves) to compensate.
- **Tier 2 sends**: 4 new send types that unlock as the game progresses:
  - **Healer Pack** (70g, wave 10+): +2 healers that sustain nearby creeps
  - **Shielded Pack** (80g, wave 10+): +2 shielded creeps (1 dmg/hit cap)
  - **Flying Squad** (90g, wave 15+): +3 flying creeps that bypass the maze
  - **Regen Pack** (100g, wave 20+): +2 regenerators with 2% HP/s regen
- Send panel now shows locked tier 2 sends with unlock wave, and updates costs/availability each wave.
- Hotkeys 1-4 mapped to tier 2 sends (Z/X/C/V remain for tier 1).

### Difficulty Scaling Overhaul
- **Quadratic HP scaling**: Creep HP now scales as `20 + wave*8 + wave²*0.4`. Waves 1-10 feel nearly the same, but wave 20+ creeps have roughly double the old HP (340 vs 180 at wave 20, 620 vs 260 at wave 30). Late game is no longer trivially won.
- **Late-wave themed compositions**: Waves 21+ now have synergistic themes instead of "everything at once" — healer+armored packs (21-22), speed+swarm rushes (23-24), shielded+regen DPS checks (25-26), flying+evasion maze bypasses (27-28), and full mixed chaos (29+).
- **Kill gold decay**: Kill gold decreases by 1 per 10 waves (5g→4g→3g→2g floor). Prevents infinite income snowball in late waves.
- **Hard difficulty tuned up**: Toughness 1.5→2.0, count 1.4→1.6, speed 1.15→1.2, gold mult 0.75→0.6. Hard mode wave 25+ is now genuinely punishing.
- **New Insane difficulty**: Toughness 3.5×, count 2.0×, speed 1.35×, gold 0.4×. Probably not winnable. Bosses get damage-cap shields (40 hits). Armored creeps regenerate. Evasive creeps dodge 45%. Shielded creeps have 40-hit shields. Regenerators heal 5%/s. Good luck.
- **Faster late spawns**: Spawn interval floor lowered from 200ms to 150ms, scaling steeper (wave 30: 240ms vs old 300ms).

### New Creep Type: Regenerator
- **Regenerator**: Heavy armor, 1.8× HP, 0.85× speed, regenerates 2% max HP/s. Appears in waves 25+. On hard mode (toughness ≥ 2.0), regen increases to 3%. Forces sustained DPS rather than burst.
- **Boss regen on hard**: Hard-mode bosses gain 1% HP/s regeneration, making them much more threatening.
- New `regeneration` creep trait with green pulse visual effect when healing.

### Bug Fix: DoT/Beam Rounding
- **Fixed zero-damage DoTs**: At 60fps, per-frame DoT damage (e.g. Virus 10 DPS × 0.016s = 0.16) was rounded to 0 by `Math.round()`. Added accumulator pattern — fractional damage carries between frames, only applied when ≥1 HP. Virus, burn, and poison effects now deal correct damage.
- **Fixed Firewall beam zero damage**: Same rounding bug caused `Math.round(20 * 0.016) = 0`. Removed rounding — beam now applies raw float damage. HP checks (`<= 0`) work fine with floats.

### Responsive Scaling & Tablet Support
- **Dynamic grid offset**: `GRID_OFFSET_X` and `CANVAS_WIDTH` are now dynamic functions (`getGridOffsetX()`, `getCanvasWidth()`) that read from `ResponsiveManager`. On desktop (window >= 1200px), layout is unchanged. On tablet, grid offset is 0 and canvas shrinks to game area only.
- **ResponsiveManager** (`src/systems/ResponsiveManager.ts`): Singleton that detects layout mode from `window.innerWidth`, fires resize events, exposes `isTablet()`, `canvasWidth()`, `gridOffsetX()`.
- **Collapsible sidebar overlay** (`src/ui/SidebarOverlay.ts`): On tablet, sidebar panels (UpcomingWaves, SendPanel, FrontierPanel, EssencePanel, EventLog) slide in/out from the left via a hamburger toggle button. Desktop layout unchanged.
- **Touch input**: Long-press (500ms) triggers right-click callback (sell/upgrade). Added tappable Sell/Upgrade buttons to TowerInfoPanel, tappable Start Wave and Speed buttons to UIOverlay. Works on both desktop and tablet.
- **All scene centering** now uses `getCanvasWidth()` so menus fill the correct canvas size on any layout.
- **GameMode.reparentSidebarPanels()**: Optional method on game modes to move their sidebar panels into the overlay on tablet. All 4 modes (Standard, Battle, HeroDefense, CircleCoop) implement it.
- Added `getContainer()` to UpcomingWaves, EventLog, SendPanel, FrontierPanel, EssencePanel, ItemShopPanel for sidebar reparenting.

### Circle Co-op Fixes
- **Individual gold**: kill credit now tracks which tower dealt the killing blow (`Creep.lastHitCol/Row`). Only the tower owner gets kill gold via `CircleDeathHandler`.
- **Lobby sync fixes**: joiners now correctly receive their player index via targeted messages. Existing joiners are notified when new players connect (P2 knows about P3/P4).
- **3P zone fix**: bottom-half zones now follow Y-shaped diagonal walls correctly instead of dumping all bottom cells into P2's zone.
- **Tower relay fix**: remote tower placements skip economy checks (`TowerManager.placeTower` `free` param) — was silently failing because the host couldn't afford other players' towers.
- **Periodic tower sync**: every 5s each player broadcasts their tower state; other players reconcile any missed placements.
- **Registry cleanup**: stale `circle`/`versus` entries are cleaned from the Phaser registry when switching modes or exiting to menu. Prevents hero defense from thinking it's in co-op.

### Harmonic Conduit Re-emit
- **Conduit-linked aura towers now re-emit inherited buffs to their neighbors.** Previously, if a Quickener's rate aura was shared to an Amplifier via conduit, the Amplifier received the buff but didn't pass it on. Now inherited harmonic buffs re-emit at 50% of received value (35% of original). Linked towers and conduits excluded from re-emit to prevent loops.

## 2026-03-17

### Circle Co-op Mode
- **New multiplayer mode: Circle Co-op** — 2-4 players share one map. Creeps loop through all player zones in a circle. If a creep completes the full loop, shared lives decrease.
- **Zone system**: each player has a colored quadrant/sector where they can build towers. Other zones are visible but not buildable.
- **Shared lives**: all players share a life pool (20). When creeps leak (complete the circle), everyone loses together. Win by surviving all 30 waves.
- **Individual gold**: kill gold goes to the tower owner regardless of which zone the creep was in. Standard frontier buildings available.
- **3 new circle maps**: Circle 2P (left/right halves), Circle 3P (Y-shaped 3 sectors), Circle 4P (4 quadrants with central island).
- **Star topology networking**: host maintains N-1 PeerConnections. All tower operations (place/sell/upgrade) go through host relay to keep all players in sync.
- **Wave sync**: all players must be ready (SPACE) or timer expires before next wave starts. Host is authoritative for shared lives.
- **Player roster UI**: top-right panel shows all players with zone color indicators and ready status.
- **Zone overlay**: your buildable zone is highlighted with a color tint on the grid. Zone colors match player roster.
- **No sends** in co-op (may be added later).
- **New files**: CircleManager, CircleLobbyScene, CircleLeakHandler, CircleCoopMode, CirclePlayerRoster, CircleDeathHandler.
- **Modified files**: Maps (3 circle maps + zone data), WaveDefinitions (circle_coop mode), MessageProtocol (circle messages), GameScene (zone restriction, tower ownership, shared lives sync), MenuScene (co-op button), main.ts (scene registration).

### Hero Defense Mode
- **New game mode: Hero Defense** — split-screen layout with hero arena (top, 400px) and smaller TD grid (bottom, 36×12).
- **3 heroes**: Warden (tank, 500 HP, melee), Mage (mage, 280 HP, ranged), Shadow (assassin, 320 HP, fast melee).
- **Click-to-move hero micro**: click arena to move, click creeps to focus. Q/W/E ability keys with cooldowns.
- **Warden abilities**: Shield Bash (stun 1.5s), War Cry (+40% AS), Ground Slam (AoE 15 dmg + slow).
- **Mage abilities**: Fireball (100+60 splash), Frost Nova (AoE slow), Blink (teleport).
- **Shadow abilities**: Shadow Strike (dash+mark +25% amp), Evasion (100% dodge 2s), Execute (200 dmg if <30% HP).
- **Hero item shop**: 3 slots (Weapon, Armor, Boots) × 3 tiers each. Weapon gives damage/crit, Armor gives flat armor + HP, Boots give speed/dodge.
- **Arena system**: leaked TD creeps spawn at left edge of arena with full HP, walk right toward the Base (10k HP). Hero fights them.
- **Arena creeps fight back**: creeps aggro on the hero (240px range, bosses 360px), chase, and attack in melee. Creeps that reach the base park there and repeatedly attack it.
- **Ranged heroes fire projectiles**: Mage auto-attacks launch visible projectiles that fly to target.
- **10x creep waves**: hero defense spawns 10x the normal creep count with faster spawn intervals for intense arena pressure.
- **Death/Respawn**: hero dies → 10s respawn timer → full HP at arena center. Creeps walk to base unimpeded while dead.
- **Economy**: arena kills award 10% gold (balanced for 10x creep count). Hero heals 20% on wave clear.
- **Hero Select scene**: 3 hero cards with stat breakdowns and ability descriptions. Routes through draft to game.
- **Hero Plains map**: designed for 12-row grid with entry left, exit right. Auto-selected for hero defense mode.
- **Layout system**: `LayoutConfig.ts` returns grid dimensions per mode. Mutable `_gridOffsetY` in config offsets all grid rendering.
- **HeroLeakHandler**: intercepts TD leaks, spawns ArenaCreep with full HP at arena left edge. Returns 0 damage (no life loss).
- **HeroDefenseMode**: GameMode implementation with ItemShopPanel and ArenaManager integration.
- **AbilitySystem**: manages visual effects for hero abilities.
- **Game over screen**: shows hero kills, deaths, K/D ratio, damage dealt, abilities used.
- **Menu**: "Hero Defense" button added to match mode list.
- **Changelog scene**: v16 entry added.
- **11 new files**: LayoutConfig, HeroTypes, HeroItems, Hero, ArenaCreep, ArenaManager, HeroSelectScene, HeroLeakHandler, HeroDefenseMode, ItemShopPanel, AbilitySystem.

### GameMode Interface System
- **Pluggable GameMode interface**: each match mode (Standard, Battle) is a self-contained class implementing `createUI()`, `update()`, `onWaveCleared()`, `canStartWave()`, `handleSend()`.
- **StandardMode**: owns SendPanel, FrontierManager, FrontierPanel, and all frontier actions (overcharge, dig, harvest — both individual and batch).
- **BattleMode**: owns EssencePanel, essence resource registration, generator purchases, and essence sends.
- GameScene delegates to `this.gameMode` instead of inline if/else checks per mode.
- Fixed: `eventLog` was passed to game mode context before being created (was null).
- Fixed: `versus` reference now properly wired into `GameModeContext` after versus initialization.
- Random faction frontier rotation goes through `StandardMode.rotateRandomFrontier()`.
- Removed ~130 lines of mode-specific code from GameScene (now ~1070 lines).

### Dual Economy (Battle) Game Mode
- **New match mode: Battle** — two resources: Gold (towers) + Essence (sends).
- **Essence generators**: buy with gold (Tap 30g/+1/s, Well 80g/+3/s, Conduit 200g/+8/s, Nexus 500g/+20/s). Essence ticks in real-time.
- **Sends cost Essence**: Standard 10e, Fast 15e, Armored 30e, Swarm 8e. Each gives gold income per wave.
- **Compound growth loop**: Gold → Generators → Essence/sec → Sends → Gold income/wave → more Generators or towers.
- EssencePanel replaces Send+Frontier in Battle mode. Shows essence counter, rate, generators, sends.
- Z/X/C/V hotkeys work for essence sends.

### Architecture Decomposition
- **TowerManager** (282 lines): tower placement, selling, upgrades, trait updates, expired cleanup, wave-end processing, brood mother spawning.
- **CreepManager** (120 lines): creep movement, leak/death handling via pluggable interfaces, cleanup, proximity search.
- **WaveController** (88 lines): wave start/clear detection, spawning delegation, callback-driven side effects.
- **Leak/Death handlers**: `LeakHandler` and `DeathHandler` interfaces with `StandardLeakHandler` and `StandardDeathHandler` implementations. Future Hero Defense mode swaps these.
- **ResourceManager** (120 lines): N-resource system with real-time ticking. Gold is default. Battle mode adds Essence.
- GameScene reduced from 1376 to ~1200 lines via extraction.

### Manual Conduit Linking + Encyclopedia + Changelog Viewer
- **Manual Conduit linking**: Conduit no longer auto-links. Click Conduit → press L → click aura towers to link/unlink. Only links different aura types. Max 2-3 links based on level. Visual: colored lines per aura type (red=damage, green=rate, blue=range, magenta=crit). Linked towers show gold outline.
- **Encyclopedia scene**: browse all towers (grouped by faction with traits), creeps (HP/speed/armor/abilities), and frontier buildings. Mouse wheel scrolling, tab switching.
- **In-app Changelog**: scrollable history from v1 to latest on the menu screen.
- **Harmonic aura info**: TowerInfoPanel shows all active Harmonic buffs (+X% DMG, -X% SPD, +X RNG, X% crit) when inspecting a buffed tower.
- **Distinct aura colors**: Amplifier red, Quickener green, Reach blue, Critical Mass magenta. Tower colors and aura circles match.
- **Version SHA** on menu screen (bottom-right, gray).
- Menu has [ Encyclopedia ] and [ Changelog ] buttons.

### Documentation Overhaul
- Updated CLAUDE.md with documentation rules, multiplayer architecture, all current design decisions.
- Updated README.md with 11 factions, 8 maps, multiplayer, all controls.
- Updated FACTIONS.md with all 11 factions including lore quotes, tower tables, and frontier buildings.

### Initial Speed Sync
- Host sends current game speed to joiner on game start (was only synced on TAB press).

### Lobby Faction Grid
- Faction picker in multiplayer lobby now uses a 2-row grid (6 columns) instead of overflowing single row.

### Firewall Beam Visual + Faction Aura Fix
- Firewall towers now draw a cyan beam between linked pairs (redraws each frame).
- Faction speed aura (_faction_rate_buff) shows pink glow on buffed towers.

### 5 New Maps (8 total)
- **Serpentine**: Pre-built snake maze with S-curves. Limited build space.
- **Islands**: 4 build zones separated by no-build rivers.
- **Gauntlet**: 4 entries (all sides), center exit. Hardest map.
- **Spiral**: Concentric walls, entry at corner, exit at center. Long path.
- **Siege**: Mirrored top/bottom halves. Designed for versus.

### Multi-Spawn, Scoreboard Fix, Frontier Rework, Mobile Units, Kamikaze
- Creeps now spawn from ALL entry points (round-robin distribution).
- Scoreboard economy section is now a proper table, positioned dynamically.
- Unique frontier buildings per new faction (Breeding Pool, Crypto Mine, Soul Well, etc.).
- **Alien Swarmling** (15g): cheap mobile melee unit, stackable.
- **Infernal Fiend** (20g): kamikaze — sprints to creep, explodes for 80 AoE, self-destructs.
- Tower lifecycle: expires_after_waves, decay_per_wave, life_on_kill, leak_absorb all wired.

### 5 New Factions (11 total)
- **Spawn Aliens** (7): Spitter, Stinger, Swarm Node, Acid Sprayer, Hive Spire, Swarmling, Overmind. Extreme fire rates, faction speed aura.
- **Cypherpunk** (7): Ping, Firewall (linked beams), Virus (spreading DoT), Backdoor (hack reverse), DDoS (AoE root), Rootkit (mute + shred), Zero Day. Digital warfare.
- **Infernal** (6): Imp (expires), Hellfire (decays), Soul Drain (gold/kill), Fiend (kamikaze), Immolate, Apocalypse. Sacrifice and decay.
- **Celestial** (5): Acolyte (life on kill), Ward (mute mages), Smite (+50% vs boss), Sanctuary (absorb leaks), Absolution. Holy protection.
- **Psionic** (5): Probe (true damage), Mesmer (confusion), Terror (fear aura), Mind Spike (+50% vs mages), Overmind. True damage ignoring armor.
- New traits: true_damage, confuse_on_hit, life_on_kill, mute_mage_aura, leak_absorb, bonus_vs_boss/mage, firewall_link, virus_spread, hack_reverse, expires_after_waves, decay_per_wave, gold_per_kill_range, faction_speed_aura, damage_cap_shield.
- Creep confusion (walk backward), muted (suppress abilities), virus DoT.

### Score Screen Economy Fix
- totalGoldEarned now properly tracked (kill gold, wave income, frontier, tower gold-on-hit).
- totalGoldSpent tracks tower, send, and frontier purchases.

### Resolution + UI Improvements
- 28px tiles, 36x26 grid (1368x808 canvas). Denser playfield.
- Tower bar: 68px tall, 52px buttons. Font sizes +2px across all UI.
- Income display moved to tower bar top-right.

## 2026-03-16

### Multiplayer Polish: Settings, Speed Sync, Chat, Ping, Disconnect, Mirrored Waves
- **Host map/difficulty picker**: host selects map and difficulty in the lobby before faction pick. Joiner sees host's choices via game_start message.
- **Speed sync**: when host changes speed (TAB), a `speed_change` message syncs to joiner. Joiner sees "Host set speed: 2x" in event log.
- **Tower upgrade sync**: `tower_upgraded` message sent when upgrading towers, with new level. Opponent minimap reflects upgrade levels.
- **Opponent wave counter**: `wave_cleared` now includes wave number. Opponent minimap shows accurate wave count.
- **In-game chat**: press ENTER to open a prompt. Messages appear in event log as `[YOU]` and `[OPP]`. Uses `chat` message type.
- **Ping display**: automatic ping/pong every 3 seconds. Latency tracked in VersusManager.
- **Disconnect detection**: if WebRTC connection fails, event log shows "Opponent disconnected!" and game continues as solo. Versus manager detached cleanly.
- **Mirrored waves**: shared seed from host sent via game_start. SpawnManager uses seeded PRNG for deterministic wave shuffle. Both players face identical spawn order.
- Rematch: returns to menu (reconnection via new lobby session).

### Gameplay Fixes: Blossom, Random Frontier, Shielded Creeps, Multiplayer UX
- **Blossom tower** reworked: no damage, no attack. Pure adjacency buff aura. Range 1.5 tiles = adjacent only. Description clarified.
- **Random faction frontier**: 2 random frontier buildings from all faction pools each wave. Rotates on wave clear alongside tower pool. FrontierPanel rebuilds purchase list dynamically.
- **Shielded creep** type: energy shield caps damage to 1 per hit until shield breaks (15 hits, 25 on hard). Mana Drain's strip_shield instantly depletes both HP shields and damage-cap shields. Appears from wave 13+.
- **Meteor** confirmed location-targeted (splash_damage is already location-based — projectile continues to destination if target dies).
- **Multiplayer lobby** reworked: host picks map + difficulty, both players see faction picker after connection. Factions sent via game_start message.
- **Versus wave timer**: 30s countdown auto-starts on game begin and after each wave clear. Status bar shows `[SPACE] Ready (25s)`. Wave starts when both ready OR timer expires.
- **Boss leak** costs 5 lives instead of 1. Event log shows "BOSS leaked! -5 lives".

### Versus Multiplayer (P2P WebRTC)
- **Peer-to-peer multiplayer** — no server required. Uses WebRTC data channels with manual SDP exchange (copy-paste offer/answer codes).
- **Lobby scene**: Host generates offer code (copied to clipboard), Joiner pastes it and generates answer code. Connection established directly between browsers.
- **Sends go to opponent**: in versus mode, your send purchases spawn extra creeps in the opponent's game, not yours. Opponent's sends come to you.
- **30s wave timer**: between waves, both players have 30 seconds to build/send. Press SPACE to vote ready — wave starts when both ready OR timer expires.
- **Opponent minimap**: top-right of game area shows opponent's tower placements, lives, wave count, and ready status with countdown timer.
- **State sync**: tower placed/sold/upgraded, sends purchased, lives updates, wave ready votes. Creep movement is deterministic and simulated locally.
- **VersusManager**: handles connection, message routing, opponent state tracking, wave timing, incoming send queuing.
- Menu has "VERSUS MULTIPLAYER" button leading to the lobby.

### Game Speed Control
- **TAB** cycles through speed: 0x (frozen), 0.5x, **1.0x** (default), 1.5x, 2.0x, 3.0x.
- Speed indicator in bottom-right of HUD: `[TAB] 1.0x`. Red at 0x, yellow at fast speeds.
- Multiplies delta time — all game systems (towers, creeps, spawning, DoTs, traits) scale uniformly.
- Speed 0x acts as a soft pause (UI still responsive, can build/sell).
- Speed logged in event log on change.

### Military Faction, Mobile Unit Towers, Fighter System Removed
- **Military faction** (6 towers): Sandbag (8g wall), Barbed Wire (adjacent slow), Rifleman (mobile ranged), Brawler (mobile melee), Tank (mobile AoE, long range), Commander (750g ultimate, mobile + buff aura).
- **Mobile unit tower trait** (`mobile_unit`): towers that physically move to engage nearby creeps, deal melee/short-range damage, then return to their placement position. Renders as diamond shape with home-position marker when away. Each unit has moveSpeed, engageRange, leashRange, attackCooldown, optional attackSplash.
- **Barbed Wire trait** (`barbed_wire`): passively slows all creeps within 1.5 tiles of the tower.
- **Removed old Fighter system** from all factions. FighterPanel, FighterManager no longer wired in GameScene. Mobile combat is now handled through the tower trait system, giving better UI integration (tooltips, upgrades, stats tracking all work automatically).
- Updated FACTIONS.md with Military faction guide.

### Upcoming Waves, Spore Rework, Score Screen, Heal Mage
- **Upcoming Waves panel** at top of sidebar showing next 3 waves with creep types, counts, and boss markers. Updates on wave start/clear.
- **Spore tower rework**: new `tower_aura_damage` delivery trait — damages all creeps within radius of the tower itself, not the projectile target. True area denial.
- **Score screen** replaces basic game over. Tower performance table (total damage, avg DPS, gold earned, shots, count), economy section (frontier ROI%, send investment, kill efficiency), fun stats (MVP tower, best earner), high scores.
- **Heal Mage** creep: periodic flat heal aura (15 HP/0.8s). Heal scales with difficulty toughness. Rotates into mage pool wave 18+.
- **Difficulty hints in event log**: logs modifier values at game start.
- **StatsTracker** system records per-tower-type damage/gold/shots/time throughout the game.

### Difficulty System, NoBuild Terrain, 7 New Creep Types
- **Difficulty selection** (Easy/Normal/Hard) on menu. Each creep type interprets difficulty individually — armored gets tankier not more numerous, swarms multiply aggressively, bosses get bigger shields on hard.
- **NoBuild terrain**: new cell type — creeps walk through, towers can't build. Visual X pattern. Added to all 3 maps for strategic constraint.
- **7 new creep types** (14 total): Group (burst spawn), Splitter (splits into children on death), Iron Mage (armor aura), Haste Mage (speed aura), Mist Mage (evasion aura), Evasive (25% dodge), Flying (ignores maze).
- New traits: evasion, split_on_death, armor_aura, speed_aura, evasion_aura, flat_heal_aura.
- Flying creeps use direct-line path from entry to exit, bypassing all maze walls.
- SpawnManager handles group burst spawning, flying paths, and split-on-death child spawning.

### Location-Based Projectiles, Ability Scaling, Percentage Modifiers
- **Location-based projectiles**: splash/pierce/aura towers fire at a location, not a unit. If target dies mid-flight, projectile continues to destination and still explodes. Direct damage towers still track.
- **Abilities scale with tower level**: slow duration +15%/lvl, burn DPS +20%/lvl, crit chance +3%/lvl, splash radius +10%/lvl, root chance +3%/lvl, and more.
- **Percentage-based speed modifiers**: adjacency buff and overclock use percentages instead of flat ms values.
- Faction select: removed ultimate markers (gold text, asterisks).

### Major Tower Roster Redesign, Random Faction, Creep Inspection
- **Asymmetric faction sizes**: Mechanical 8, Arcane 7, Nature 6, Void 5 towers. Trimmed towers that didn't fit faction identity.
- **Cost scaling**: 2-3 cheap starters per faction, mid-game towers, 1-2 Ultimates (600-900g). Wide cost variance instead of everything compressed in 20-70g.
- **Per-tower upgrade design**: Thorn has 5 levels, Frost has 0, Gambler has 1. Each path is unique.
- **4 Ultimate towers**: Titan Cannon (800g), Arcane Nova (700g), Elder Treant (600g), Oblivion (900g).
- **Random faction**: replaces Generic. 6 random towers from all factions each wave. Pool rotates on wave clear. Bought towers persist.
- **Creep inspection**: click any creep to see HP, armor, speed, active status effects with durations.
- **Tower tooltips**: hover over tower bar buttons for full stat breakdown.
- Hotkeys expanded to 1-8.

### Tower Expansion (28 Towers), 13 New Traits, Event Log
- Expanded all factions to 7 towers each (later rebalanced to asymmetric).
- 13 new trait handlers: crit_chance, jackpot, pierce_delivery, burn_dot, poison_dot, strip_shield, armor_shred_on_hit, damage_amp_on_hit, root_on_hit, spell_amp, overclock_buff, slow_aura, growth_scaling.
- Extended StatusEffects: burn (flat DPS), poison (% HP DPS), root (full stop), armor_shred (tier reduction), damage_amp (incoming multiplier).
- **Event log** in sidebar: wave starts, clears, tower builds/sells, sends, frontier actions, creep leaks.

### Pause Menu
- Press P for centered pause overlay with Resume and Exit to Menu buttons.

### Tower Inspect Fix, Hover Tooltips
- Fixed tower inspect mode: `enterInspectMode` calling `towerBar.deselect()` no longer triggers `enterNoneMode()`.
- Hover tooltips on tower bar buttons showing name, cost, stats, traits, upgrade count.

### Send System Improvements
- Z/X/C/V hotkeys for send types.
- Adaptive batching: 40 sends clear in ~2.5s instead of 16s.

### Frontier Grouped View
- `[v] Group` toggle: groups same-type buildings with batch action buttons.
- Fixed owned buildings visibility (container rendering order).

### Left Sidebar Layout, Selection Modes, Frontier Fixes
- 300px left sidebar: Sends on top, Frontier below, Event Log at bottom.
- 3-mode selection: Build / Inspect / None. Clicking tower bar toggles selection.
- Frontier: fixed income double-counting, wired overcharge/dig/harvest actions.
- Click-through fix: sidebar clicks don't reach the grid.

### Trait System Refactor
- Core trait architecture: composable behaviors with handler registry and resolution pipeline.
- 5-phase resolution: damage modifiers → delivery → hit effects → fire rate → updates.
- Migrated all tower/creep data to trait arrays.
- Removed all hardcoded `if (ability === ...)` chains from Tower.ts.

### Initial MVP Implementation (Phases 0-7)
- **Phase 0**: Architecture foundation — EventBus, EconomyManager, SpawnManager, InputManager, UIOverlay.
- **Phase 1**: 4 tower types (Arrow/Cannon/Sniper/Slow), 3-level upgrades, status effects, tower selection bar.
- **Phase 2**: 6 creep types, armor/damage type system, data-driven waves, 3 match modes, MenuScene.
- **Phase 3**: 4 factions with unique towers, faction abilities, FactionSelectScene.
- **Phase 4**: Fighter system — autonomous combat units per faction.
- **Phase 5**: Income system, send system, income breakdown display.
- **Phase 6**: Frontier economic side-game with faction-flavored mechanics.
- **Phase 7**: 3 maps, draft modifiers, game over screen, score tracking, pause.
