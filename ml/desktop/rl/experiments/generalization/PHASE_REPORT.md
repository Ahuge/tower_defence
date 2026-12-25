# Generalization Experiment Report

Date: 2026-12-17
Status: Phase 0–4 complete; residual architecture implemented and all-faction
data collected. Fallback zero-initialized state widening also tested.

## Phase 0 — Flat control

Original flat schema-2 architecture fine-tuned with the **same endless PPO
recipe and budget** as all new arms (10 iterations, 32 episodes/iter, 80-game
deterministic hard endless eval, waves cap 60), all 11 fixed-roster factions.
Full table: `all_faction_matrix.csv`.

Flat-control best avg waves and delta vs original flat baseline:

| Faction | Flat baseline | Flat-control best | Δ vs baseline |
|---|---:|---:|---:|
| Arcane | 22.73 | 22.73 | 0.00 |
| Mechanical | 16.65 | 17.40 | +0.75 |
| Nature | 12.38 | 12.38 | 0.00 |
| Void | 39.45 | 39.45 | 0.00 |
| Military | 15.53 | 15.70 | +0.17 |
| Aliens | 13.79 | 14.30 | +0.51 |
| Cypherpunk | 23.76 | 23.76 | 0.00 |
| Infernal | 22.18 | 23.40 | +1.22 |
| Celestial | 20.77 | 20.77 | 0.00 |
| Psionic | 17.31 | 18.00 | +0.69 |
| Harmonic | 31.44 | 31.50 | +0.06 |

Flat-control gains are modest and noisy; the mature baseline is already near
a local optimum under this short endless fine-tune recipe.

## Phase 1 — Behavior-preserving residual conversion

Implemented schema-2 architecture `entity_pointer_residual`:

- Flat trunk, value head and all base linear heads copied exactly.
- Additive pointer deltas on top of flat logits for `buildTower`,
  `upgradeTarget`, `sellTarget`, `manageTarget`, `buildZone`.
- Zero-initialized residual query projections → exactly zero delta at init.
- State v6 token encoders: build, tower, frontier, zone.
- Hand placement remains active (no learned cell placement in Phase 1).
- Python/TS parity fixture `entity-pointer-residual-parity.json`.
- Conversion: `convert_to_entity_pointer.py --residual`.
- Training: `train_ppo.py --structured --entity-pointer --residual-base [--freeze-base]`.

### Gate 1 result: **11/11 factions, 880/880 episodes exact**
Converted residual policies match flat baseline deterministic 80-game endless
results episode-for-episode at initialization. See `phase1_parity.txt`.

### Gradient diagnostic
Residual query weights receive nonzero gradients on first backward pass with
zero initialization:
- `res_heads.buildTower.weight` grad norm 0.667
- `res_heads.buildZone.weight` grad norm 0.365

Token encoders receive gradients once the query moves after the first update.

## Phase 3 — Sentinel PPO (residual frozen vs residual full)

| Faction | Flat baseline | Flat-control | Residual frozen | Residual full |
|---|---:|---:|---:|---:|
| Arcane | 22.73 | 22.73 | 22.73 | 22.90 |
| Mechanical | 16.65 | 17.40 | 16.80 | 16.40 |
| Void | 39.45 | 39.45 | 40.50 | 39.45 |
| Cypherpunk | 23.76 | 23.76 | 24.10 | 23.76 |

**Frozen-base residual** is safe and never below baseline; **residual full**
unfreezing regresses on Mechanical/Void/Cypherpunk. Expanded frozen-base arm to
all 11.

## Phase 4 — Residual frozen, all 11 factions

Data: `residual_frozen_all_factions.csv`, `residual_all_paired.json`.

| Faction | Flat baseline | Flat-control | Res-frozen best | Paired Δ (95% CI) | Better/Worse/Tie |
|---|---:|---:|---:|---:|---:|
| Arcane | 22.73 | 22.73 | 22.73 | 0.00 ± 0.00 | 0/0/80 |
| Mechanical | 16.65 | 17.40 | 16.80 | +0.14 ± 0.42 | 14/22/44 |
| Nature | 12.38 | 12.38 | 12.38 | 0.00 ± 0.00 | 0/0/80 |
| Void | 39.45 | 39.45 | 39.50 | +0.06 ± 2.12 | 20/17/43 |
| Military | 15.53 | 15.70 | 15.53 | 0.00 ± 0.00 | 0/0/80 |
| Aliens | 13.79 | 14.30 | 13.80 | +0.05 ± 0.33 | 12/8/60 |
| Cypherpunk | 23.76 | 23.76 | 24.00 | +0.23 ± 0.52 | 5/15/60 |
| Infernal | 22.18 | 23.40 | 22.40 | +0.25 ± 1.39 | 34/14/32 |
| Celestial | 20.77 | 20.77 | 21.00 | **+0.23 ± 0.13** | 10/0/70 |
| Psionic | 17.31 | 18.00 | 18.50 | **+1.15 ± 0.54** | 20/3/57 |
| Harmonic | 31.44 | 31.50 | 31.44 | 0.00 ± 0.00 | 0/0/80 |

- Behavior preservation works: baseline is restored when no checkpoint beats
  it, so no faction regresses.
- Residual frozen gives statistically clear gains on **Celestial** and
  **Psionic**; four other factions show non-significant small gains/ties.
- Mean over 11 factions: 21.64 vs baseline 21.45 (+0.19), slightly below
  flat-control mean 21.76.

## Fallback — zero-initialized flat state widening to v6

Flat policy widened to structured state v6 (`widen_structured_state.py --to 6`)
with new input columns zeroed, so exact baseline parity at init; then same
endless PPO recipe. Data: `widen6_all_factions.csv`,
`widen6_all_paired.json`.

| Faction | Flat baseline | Flat-control | Widen6 best | Paired Δ (95% CI) | Better/Worse/Tie |
|---|---:|---:|---:|---:|---:|
| Arcane | 22.73 | 22.73 | 22.73 | 0.00 ± 0.00 | 0/0/80 |
| Mechanical | 16.65 | 17.40 | **18.90** | **+2.21 ± 0.95** | 50/7/23 |
| Nature | 12.38 | 12.38 | 12.38 | 0.00 ± 0.00 | 0/0/80 |
| Void | 39.45 | 39.45 | 39.45 | 0.00 ± 0.00 | 0/0/80 |
| Military | 15.53 | 15.70 | **18.70** | **+3.20 ± 2.28** | 23/12/45 |
| Aliens | 13.79 | 14.30 | 13.79 | 0.00 ± 0.00 | 0/0/80 |
| Cypherpunk | 23.76 | 23.76 | 23.76 | 0.00 ± 0.00 | 0/0/80 |
| Infernal | 22.18 | 23.40 | 22.18 | 0.00 ± 0.00 | 0/0/80 |
| Celestial | 20.77 | 20.77 | 20.77 | 0.00 ± 0.00 | 0/0/80 |
| Psionic | 17.31 | 18.00 | **18.40** | **+1.07 ± 0.57** | 26/12/42 |
| Harmonic | 31.44 | 31.50 | **32.60** | **+1.12 ± 0.45** | 27/2/51 |

Mean over 11 factions: 22.14 vs baseline 21.45 (+0.69), beating flat-control
on average and on Mechanical/Military/Psionic/Harmonic. Zero-init widening is
strictly safer than replacing heads and is the first structural result that
clearly outperforms flat-control on multiple factions.

### Standard 30-wave guardrail (80 deterministic games)

Data: `widen6_std30_guardrail.csv`.

- No change: Arcane, Nature, Void, Aliens, Cypherpunk, Infernal, Celestial.
- **Harmonic improves**: 43 → 49 wins, avg 20.44 → 20.62.
- **Mechanical regresses**: 20 → 10 wins (avg 22.32 → 21.69).
- **Psionic regresses**: 6 → 0 wins (avg 18.77 → 18.38).
- **Military**: wins 20 → 20, avg 13.49 → 12.76 (slight wave regression).

Conclusion: widen6 is not yet safe to ship blindly on every faction; it needs a
per-faction guardrail/dual-objective check. Harmonic passes the guardrail and
improves endless; Mechanical/Psionic improve endless but fail the 30-wave
guardrail; Military trades a small standard avg-wave change for a large endless
gain.

## Conclusions

1. Conversion shock is solved: residual conversion matches flat baseline on
   880/880 episodes across all factions.
2. Freezing the flat base yields safe small improvements (Celestial/Psionic),
   but replacing heads even with frozen residual gives only +0.19 average
   waves.
3. Zero-init state-feature widening (v6) is the clear winner so far:
   +0.69 average waves, significant gains on 4/11 factions, no endless
   regressions.
4. Guardrail needed: Mechanical and Psionic fail the standard-30 guardrail under
   widen6; Harmonic passes and improves both; Military is near-neutral on
   standard wins with large endless gain.
5. Recommended next steps: add standard-30 guardrail selection to endless
   fine-tuning (or train with multi-objective selection) and select per-faction
   policies; keep residual architecture as optional structural add-on for
   tower/zone/upgrade heads, but prioritize state-feature widening for practical
   gains.

## Follow-up: fresh held-out seed validation (widen6)

Evaluated widen6 winners vs baseline on a disjoint fresh seed set
(`seed-start 50007`, 25 seeds, 80 deterministic endless games/faction):

| Faction | Base avg | Widen6 avg | Paired Δ (95% CI) | Base wins | Widen6 wins | Better/Worse/Tie |
|---|---:|---:|---:|---:|---:|---:|
| Mechanical | 16.55 | 18.32 | **+1.77 ± 0.97** | 0 | 0 | 47/11/22 |
| Military | 15.15 | 17.41 | **+2.26 ± 1.45** | 8 | 10 | 18/10/52 |
| Psionic | 17.26 | 18.40 | **+1.14 ± 0.51** | 0 | 0 | 26/8/46 |
| Harmonic | 31.26 | 32.56 | **+1.30 ± 0.47** | 10 | 10 | 30/3/47 |

All four gains replicate on held-out seeds. Data:
`widen6_fresh_seed_validation.csv/json`.

## Follow-up: standard-30 guardrail selection

Added `--eval-guard-avg-frac` and `--eval-guard-waves` to `train_ppo.py` and
extended `--eval-guard-frac` so endless-mode checkpoint selection evaluates
the standard 30-wave protocol and rejects checkpoints that regress guard wins
or guard avg wave. Guard retraining for Mechanical/Psionic/Military is running
with 0.95 thresholds. Results appended below when complete.

### Guardrail-aware retraining results

Guard thresholds: standard-30 wins ≥ 0.95× baseline and average standard wave
≥ 0.95× baseline (80 deterministic games, seeds 100..).

| Faction | Start endless | Iter5 | Iter10 | Guard failures | Selected |
|---|---:|---:|---:|---|---|
| Mechanical | 16.65 | 16.40 | 16.70 | iter10 standard wins 10 < 0.95×20 | start 16.65 |
| Military | 15.53 | 15.70 | 16.60 | none | iter10 16.60 |
| Psionic | 17.31 | 17.50 | 17.80 | iter5 0/6, iter10 3/6 std wins | start 17.31 |

- **Mechanical**: unguarded widen6 (+2.21 endless) is rejected by the guardrail
  (standard wins collapse 20→10). Retrained guard-compliant selection stays at
  baseline 16.65.
- **Psionic**: unguarded widen6 (+1.07 endless) is rejected (standard wins
  6→0/3). Guard-compliant selection stays at baseline 17.31.
- **Military**: guard-compliant checkpoint reaches 16.60 endless (vs baseline
  15.53, control 15.70). Fresh-seed endless: 16.94 vs baseline 15.15, paired
  +1.79 ± 3.09 (not significant in fresh 80). Standard-30 wins stayed 20→20,
  but average standard wave dropped 13.49→12.99 (paired −0.50 ± 0.14), so it is
  not a clean guardrail pass under a strict average-wave criterion.
- **Harmonic**: unguarded widen6 already passes standard guardrail (43→49 wins,
  avg 20.44→20.62) and fresh-seed endless (+1.30 ± 0.47). This is the only
  fully guardrail-safe, held-out-confirmed adoption right now.

Recommended shipping decision: **Harmonic widen6 is ready; Mechanical/Psionic
stay on flat baseline; Military needs dual-objective/standard-anchored training
if we want to capture its large endless gain without standard avg-wave loss.**

## Feature expansion — structured state v7 (81 new zero-init inputs)

Added a v7 state block appended after v6 (81 dims, state_dim 868):
- 6 macro: tower count, summed levels, sell value, base cost, candidate cells,
  on-path candidate count.
- 12 zones × 4: candidate count, on-path candidates, placed level sum, placed
  tower DPS.
- Next 3 waves × 9: count, HP, flying, armored, shielded, swarm, evasive,
  splitter, boss.
Flat policies widened from v1/v2 to v7 (`widen_structured_state.py --to 7`)
keep exact baseline behavior at init (all new columns zero). Trained 10 iters
with the guardrail selector (standard-30 wins ≥0.95× and avg-wave ≥0.95×).

### Widen7 candidate results (guardrail-selected)

| Faction | Dev endless best | Guardrail | Fresh-seed endless (Δ ±CI) | Standard-30 wins | Standard-30 avg wave |
|---|---:|---|---:|---|---:|
| Mechanical | 18.40 | pass at iter10 (iter5 rejected wins18<19) | 18.73 vs 16.55 **+2.17 ±0.76** | 20→22 | 22.32→22.51 (+0.19±0.16) |
| Military | 15.80 | pass | 16.51 vs 15.15 +1.36 ±1.99 (n.s.) | 20→20 | 13.49→13.31 (−0.17±0.13) |
| Harmonic | 32.10 | pass | 32.09 vs 31.26 +0.82 ±0.49 | 43→46 | 20.44→20.48 (+0.04±0.05) |
| Psionic | 17.31 (restored start) | rejected iter5/iter10 (std wins 0/6) | baseline | 6→6 | unchanged |

**Mechanical widen7 is a clean guardrail-safe win**: it fixes the widen6
standard regression while retaining a large, fresh-seed-significant endless
gain (+2.17 ±0.76) and improves standard avg wave. Harmonic widen6 remains
stronger than widen7 (fresh +1.30 vs +0.82), so keep widen6 for Harmonic.
Military/Psionic still need better standard-anchored training; Psionic widens
still fail the guard.

Remaining 7 factions are being evaluated with widen7 + guardrail.

### Widen7 remaining 7 factions

| Faction | Guard-selected dev endless | Fresh-seed Δ ± CI | Standard-30 wins | Standard-30 avg wave | Decision |
|---|---:|---:|---|---|---|
| Arcane | 22.73 (restored) | 0.00 | 1→1 | 26.21→26.21 | baseline |
| Nature | 12.60 | **+0.54 ±0.41** | 0→0 | 15.34→15.60 | **adopt widen7** |
| Void | 39.45 (restored) | 0.00 | 29→29 | 25.98→25.98 | baseline |
| Aliens | 13.79 (restored) | 0.00 | 0→0 | 11.94→11.94 | baseline |
| Cypherpunk | 23.76 (restored) | 0.00 | 0→0 | 22.51→22.51 | baseline |
| Infernal | **31.20** | **+8.30 ±2.81** | **36→40** | 27.07→26.04 | **adopt widen7** (large win; std wins improved) |
| Celestial | 20.80 | +0.10 ±0.08 | 0→0 | 22.50→22.40 | hold (negligible/mixed) |

### Widen7 overall decision

Clean adoption candidates now:
- **Harmonic widen6** (fresh +1.30 ±0.47; std wins 43→49, avg +0.18)
- **Mechanical widen7** (fresh +2.17 ±0.76; std wins 20→22, avg +0.19)
- **Nature widen7** (fresh +0.54 ±0.41; std avg +0.26, wins flat at 0)
- **Infernal widen7** (fresh +8.30 ±2.81; std wins 36→40; caveat std avg
  -1.04 even though wins improved)

Still baseline: Arcane, Void, Aliens, Cypherpunk, Psionic, Celestial; Military and
Psionic held pending standard-anchored/dual-objective work. Feature expansion
v7 fixed Mechanical's guardrail regression and unlocked huge Infernal gain.
Data: `widen7_all_factions_summary.csv`, `widen7_candidate_validation.csv`.


## Dual-objective / standard-anchored training (base-KL)

Added `--base-kl-coef` / `--base-kl-final` to `train_ppo.py`: keeps a frozen
copy of the initial policy and adds a penalty on
`(logprob - base_policy_logprob)` during PPO updates. Tested with 0.05 -> 0.02
schedule plus standard guardrail selection:

| Faction/arm | Guard-selected dev endless | Fresh-seed endless Δ | Standard wins | Standard avg wave Δ | Decision |
|---|---:|---:|---|---:|---|
| Military widen6 + KL | 16.8 (iter5) | 16.01 vs 15.15: +0.86 ±0.68 | 20→20 | 13.49→13.31: −0.17±0.15 | hold (not clean; n.s. fresh) |
| Psionic widen6 + KL | 18.04 (iter5; iter10 rejected) | 17.91 vs 17.26: +0.65 ±0.55 | 6→6 | 18.77→18.25: −0.53±0.25 | hold (std avg regression) |
| Infernal widen7 + KL (strict avg 0.98 guard) | 22.18 (restored baseline; KL suppressed gain) | 0.00 | unchanged | unchanged | KL too strong; keep unguarded widen7 candidate |

Base-KL lets Psionic/Military land a guard-compliant checkpoint (binary wins
okay) but standard avg wave still drops significantly and fresh-endless gain is
not statistically clear; keep flat baseline for those two. Infernal widen7
remains the adopted candidate (standard wins improved, endless +8.30 fresh).

Current adoption set: Harmonic widen6, Mechanical widen7, Nature widen7,
Infernal widen7. Baseline retained for Arcane, Void, Aliens, Cypherpunk,
Psionic, Celestial; Military held.

## Cross-faction shared model pilot (naive transfer from one faction)

Added `train_ppo.py --train-factions f1,f2,...` to collect rollouts across
multiple factions per iteration into one shared flat policy. First pilot:
initialize a shared state-v7 flat policy from Mechanical's widen7 policy and
train 10 iters (8 eps/faction/iter) on Arcane, Mechanical, Harmonic, Psionic
(no in-training eval; post-hoc 80-game dev eval):

| Faction | Flat baseline | Shared init zero-shot | Shared after 4-faction 10it |
|---|---:|---:|---:|
| Arcane | 22.73 | 8.80 | 11.44 |
| Mechanical | 16.65 | 18.40 | 16.76 |
| Harmonic | 31.44 | 4.00 | 4.00 |
| Psionic | 17.31 | 8.41 | 9.46 |

Naive single-faction initialization does not transfer across rosters: other
factions start far below their baselines and 320 mixed episodes across four
factions are far too little to adapt. Better shared-model approaches need
distillation from per-faction teachers / faction-conditioned representations
or much more mixed rollout budget. Data: `shared_model_pilot.csv`.

## Capacity ablation: 512-wide vs 256-wide (sentinels)

Added `expand_flat_width.py` to widen a flat schema-2 policy while keeping
exact initial logits/value parity (old channels preserved; extra channels have
zero outgoing head/value weights but nonzero activations so they can learn).
Expanded 256-wide widen7 init policies to 512-wide and ran the same 10-iter
guardrail-selected recipe:

| Run | Start | Iter5 | Iter10 | Guard result | Selected |
|---|---:|---:|---:|---|---|
| Mechanical 512-wide | 16.65 | 15.3 | 16.6 | no guard fail | start 16.65 (restored) |
| Psionic 512-wide | 17.31 | 17.5 | 18.9 | iter10 rejected std wins 1<6 | iter5 17.51 |

Comparison: 256-wide Mechanical widen7 reached 18.40 dev / +2.17 fresh;
256-wide Psionic guard rejected both widen runs. **512-wide did not improve
either sentinel** and doubles policy JSON size (~13MB→32MB) and inference
cost. Conclusion: raw width is not the bottleneck; do not scale width as a
primary path. Data: `capacity_ablation_512.csv`.

## Current recommendation status

- Done: state v7 feature expansion (adopted Mechanical/Nature/Infernal widen7,
  keep Harmonic widen6), guardrail selection, base-KL dual-objective tests.
- Done: naive shared 4-faction pilot (does not transfer from one faction's
  init; needs teacher distillation/faction conditioning/large mixed budget).
- Done: 512-wide capacity ablation (negative; stop scaling width).
- Next: inference-time planning/reranking, and a proper shared-model approach
  (distill per-faction teachers or faction-conditioned tower-token model).

## Inference-time planning: one-step value cell reranking (negative)

Implemented optional `planningCells` in `RLBrain.ts` (`RL_PLANNING_CELLS=1`
via `run_episode.mts`): for flat-policy build actions, evaluate the hand
picker's top-4 shortlist cells by simulating placement (path reroute + placed
tower state) and choosing the cell with max learned critic value V(s').

Paired 80-game dev eval vs same policy without planning:

| Faction (policy) | Off avg | On avg | Paired Δ ± 95% CI | Better/Worse/Tie | Wins off→on |
|---|---:|---:|---:|---:|---:|
| Harmonic (widen6) | 32.56 | 20.77 | −11.79 ± 4.02 | 5/46/29 | 10→0 |
| Mechanical (widen7) | 18.40 | 13.46 | −4.94 ± 1.40 | 7/62/11 | 0→0 |
| Nature (widen7) | 12.64 | 12.12 | −0.51 ± 0.32 | 13/29/38 | 0→0 |
| Infernal (widen7) | 31.25 | 23.30 | −7.95 ± 3.32 | 16/50/14 | 8→8 |

**Result:** raw one-step critic reranking over top-4 hand cells strongly
degrades play on adopted policies. The value head is poorly calibrated on
counterfactual cell placements (chooses off-lane/lower maze-quality cells).
Do not adopt this planner; future planning should use rollout/return-based
evaluation or restrict candidate actions with a confidence threshold/maze
potential term. Data: `planning_cell_rerank_eval.csv`.


## Mixed standard+endless rollout training

Added `--train-modes endless,standard --train-standard-waves 30` to
`train_ppo.py`: each iteration splits 32 episodes across endless and standard
30-wave matches in one PPO batch. Guardrail selection still uses endless eval
plus standard-30 wins/avg guard.

Initial guardrail-passing results:

| Faction | Selected dev endless | Fresh-seed endless Δ | Standard wins | Standard avg wave | Assessment |
|---|---:|---:|---|---:|---|
| Psionic (widen7 init) | 17.95 (iter5) | 18.00 vs 17.26: **+0.74 ±0.54** | 6→6 | 18.77→18.69: −0.09 ±0.22 (n.s.) | **clean guard-safe modest win; adopt candidate** |
| Military (widen7 init) | 16.91 (iter5) | 16.40 vs 15.15: +1.25 ±1.45 | 20→20 | 13.49→13.34: −0.15 ±0.13 | hold (fresh n.s.; slight avg regression) |

Remaining baseline-held factions (Arcane, Void, Aliens, Cypherpunk, Celestial)
are running the same mixed-mode recipe.


### Mixed-mode remaining factions

| Faction | Dev endless | Fresh endless Δ (95% CI) | Standard-30 wins | Standard avg wave Δ | Decision |
|---|---:|---:|---|---:|---|
| **Arcane** | 23.10 | **+0.33 ±0.24** | 1→1 | −0.07 ±0.13 (n.s.) | **clean modest win; adopt mixed candidate** |
| **Celestial** | 21.10 | **+0.28 ±0.12** | 0→0 | **+0.25 ±0.16** | **clean win; adopt mixed candidate** |
| **Psionic** | 17.95 | **+0.74 ±0.54** | 6→6 | −0.09 ±0.22 (n.s.) | **clean modest win; adopt mixed candidate** |
| Cypherpunk | 24.20 | +0.65 ±0.56 | 0→0 | −0.57 ±0.46 | hold: standard avg regression |
| Military | 16.90 | +1.25 ±1.45 (n.s.) | 20→20 | −0.15 ±0.13 | hold |
| Aliens | 13.79 restored | 0.00 | 0→0 | 0.00 | baseline |
| Void | 39.45 restored | 0.00 | 29→29 | 0.00 | baseline |

Mixed-mode training (`--train-modes endless,standard`) now gives guardrail-clean
candidates for **Arcane, Celestial, Psionic**, in addition to the widen
wins for Harmonic (widen6), Mechanical/Nature/Infernal (widen7). Remaining
baseline-held: Void, Aliens, Military; Cypherpunk held due standard avg loss.
Data: `mixed_mode_validation.csv`.

## Inference planning negative result

`planningCells` one-step value rerank over top-4 hand cells degraded all four
adopted policies strongly (Harmonic −11.79, Mechanical −4.94, Nature −0.51,
Infernal −7.95 avg waves). Stop raw critic reranking; if planning is revisited,
use return-based rollouts, gating/confidence thresholds, and maze-quality
priors rather than raw V(s') extrapolation.


### Mixed-mode ratio 1:2 (extra standard episodes) — did not rescue

Unique per-task trajectory tags added so repeated modes can be weighted
(`--train-modes endless,standard,standard`, 33 eps/iter). Guardrail-selected:

| Faction | Dev endless | Fresh endless Δ | Std wins | Std avg wave Δ | Decision |
|---|---:|---:|---|---:|---|
| Military | 17.00 | +0.76 ± 1.21 (n.s.) | 20→20 | −0.34 ± 0.13 | hold (worse than 1:1) |
| Cypherpunk | 23.77 | +0.31 ± 0.58 (n.s.) | 0→0 | −0.71 ± 0.48 | hold |

More standard rollout weight did not improve standard-avg preservation and
weakened endless gains; Military/Cypherpunk stay on flat baseline. Data:
`mixed_ratio_validation.csv`.


## Feature expansion v8: global readiness/economy + zone role mix

Added structured state v8 (928 dims = v7 868 + 60): 12 global readiness
features (total DPS, affordable upgrades, cheapest upgrade cost, maxed towers,
total upgrade cost, total tower path coverage, average level, mobile count,
aura count, frontier count/income/growth) and 12 zones x 4 role counts (wall,
damage, slow, other). Zero-init widening preserves baseline at init. Ran
guardrail-selected widen8 on the four remaining baseline factions:

| Faction | Dev endless | Fresh endless Δ ± CI | Standard wins | Standard avg wave | Decision |
|---|---:|---:|---|---:|---|
| Military | 17.60 | **+2.27 ±1.87** | 20→20 | 13.49→13.10 (−0.39±0.14) | significant endless gain; std-avg regression blocks clean adoption |
| Aliens | 14.01 | +0.21 ±0.23 | 0→0 | **11.94→12.47 (+0.54±0.35)** | clean std gain; endless gain n.s. — hold/optional |
| Void | 39.45 restored | 0.00 | 29→29 | unchanged | baseline |
| Cypherpunk | 23.76 restored | 0.00 | 0→0 | unchanged | baseline |

Data: `widen8_remaining_validation.csv`. A v8+mixed endless/standard run is
running for Military to try to keep the fresh endless gain while restoring
standard avg wave.


### Widen8 Military follow-ups

| Run | Guard | Dev endless | Fresh endless Δ ± CI | Std wins | Std avg wave Δ ± CI | Assessment |
|---|---|---:|---:|---|---:|---|
| widen8 raw | 0.95/0.95 | 17.60 | **+2.27 ±1.87** | 20→20 | −0.39 ±0.14 | significant endless; standard avg regression |
| widen8 + 1:1 mixed | 0.95/0.95 | 16.00 | −0.16 ±1.21 | 20→20 | −0.21 ±0.11 | no gain; regression |
| widen8 + base-KL 0.01 | 0.95/0.98 | 16.00 | +0.62 ±0.97 (n.s.) | 20→20 | −0.05 ±0.07 (n.s.) | guard-safe, endless gain n.s. |

Conclusion: v8 gives Military its first statistically significant fresh-seed
endless gain (+2.27 avg waves), but standard average wave regresses; base-KL
buys the standard guardrail back at the cost of a non-significant endless
gain. Under the strict no-regression gate Military remains baseline; raw v8 is
a reasonable candidate if standard-30 win-rate parity (20/80 both) is the only
standard criterion. Data: `widen8_military_options.csv`.


## Proper shared-faction model: per-faction teacher distillation

Generated deterministic rollouts from state-v8-widened per-faction teachers:
10 endless (max30) + 10 standard-30 episodes per faction, 11 factions = 220
trajectories / 24,741 decision steps. Trained one shared flat state-v8
StructuredActorCritic (hidden256) by supervised joint log-prob + value MSE
(`distill_shared.py`); val loss fell 2.16 -> 0.68 over 30 epochs.

Zero-shot 80-game dev endless evaluation of the shared student:

| Faction | Flat baseline | Shared 8ep | Shared 30ep |
|---|---:|---:|---:|
| Arcane | 22.73 | 18.84 | 21.05 |
| Mechanical | 16.65 | 13.04 | 14.91 |
| Nature | 12.38 | 11.61 | 12.91 |
| Void | 39.45 | 18.23 | 27.16 |
| Military | 15.53 | 6.94 | 11.16 |
| Aliens | 13.79 | 12.60 | 12.53 |
| Cypherpunk | 23.76 | 21.69 | 22.00 |
| Infernal | 22.18 | 17.01 | 23.40 |
| Celestial | 20.77 | 16.62 | 20.96 |
| Psionic | 17.31 | 15.56 | 16.59 |
| Harmonic | 31.44 | 22.82 | 31.10 |

The distilled shared model is dramatically better than naive single-faction
initialization (e.g. Harmonic 31.10 vs 4.0, Arcane 21.05 vs 8.8, Cypherpunk
22.00 vs 12.0) and reaches near-baseline zero-shot on several factions
(Harmonic, Infernal, Celestial), but still trails specialized baselines on
hard factions (Void 27 vs 39, Military 11 vs 16). Data:
`shared_distillation_zero_shot.csv`.

Next shared-model step: more mixed episodes / longer distillation (val loss
still falling) and/or faction-conditioned tower-token encoders plus per-faction
fine-tuning from this shared init.


## Scaled shared-faction distillation (220 -> 660 trajectories)

Added 30 endless + 30 standard-30 episodes per faction (660 teacher
trajectories, ~273MB JSONL) with state-v8-widened teachers; trained the shared
flat state-v8 policy for 30 epochs (best val loss 1.01). Evaluated dev,
fresh-seed endless (50007), and paired standard-30 across all 11 factions.

| Faction | Dev base | Dev shared | Fresh Δ ± CI | Std30 wins base→shared | Std30 avg Δ ± CI |
|---|---:|---:|---:|---|---:|
| Arcane | 22.73 | 21.36 | −1.26 ±0.89 | 1→7 | −2.14 ±1.33 |
| Mechanical | 16.65 | 17.34 | **+0.89 ±0.64** | 20→4 | −0.45 ±1.19 |
| Nature | 12.38 | 11.43 | −0.72 ±0.38 | 0→0 | −0.07 ±0.60 |
| Void | 39.45 | 31.76 | −5.80 ±3.18 | 29→24 | −1.12 ±0.79 |
| Military | 15.53 | 17.50 | **+3.12 ±1.82** | 20→20 | −0.36 ±0.14 |
| Aliens | 13.79 | 13.59 | −0.36 ±0.24 | 0→0 | +0.47 ±0.32 |
| Cypherpunk | 23.76 | 23.29 | −0.30 ±0.33 | 0→0 | +0.17 ±0.26 |
| Infernal | 22.18 | **25.60** | **+3.21 ±1.91** | 36→39 | −1.38 ±0.54 |
| Celestial | 20.77 | 20.96 | **+0.23 ±0.15** | 0→0 | −0.49 ±0.59 |
| Psionic | 17.31 | 17.49 | +0.29 ±0.56 | 6→0 | −2.40 ±0.94 |
| Harmonic | 31.44 | 29.65 | −1.45 ±1.18 | 43→44 | +0.20 ±0.11 |

Result: scaling mixed teacher data dramatically strengthens the shared
generalist — zero-shot fresh-endless significant gains on **Mechanical
(+0.89), Military (+3.12), Infernal (+3.21), Celestial (+0.23)** — but it
still suffers standard-30 guardrail regressions on several factions
(especially Mechanical/Psionic wins). Best use: shared initialization +
per-faction guardrailed fine-tuning rather than direct zero-shot deployment.
Data: `shared_distillation_big_validation.csv`.


## Shared initialization + per-faction guardrailed fine-tuning

Fine-tuned the shared_big state-v8 policy for 10 iters with 1:1 mixed
endless+standard-30 rollouts and standard guardrail (relative to shared start),
on the four baseline-held factions:

| Faction | Shared start dev | FT dev | Fresh base | Fresh FT | Δ ± CI | Std wins | Std avg Δ ± CI | Result |
|---|---:|---:|---:|---:|---:|---|---:|---|
| Military | 17.50 | **19.00** | 15.15 | **18.68** | **+3.52 ±2.71** | 20→20 | 13.49→12.53 (−0.96±0.19) | large fresh endless gain; standard avg regression |
| Void | 31.76 | 35.40 | 39.24 | 36.77 | −2.46 ±2.49 | 29→26 | −1.38 ±0.99 | improved over shared init, still below specialist |
| Aliens | 13.59 | 13.59 | 14.19 | 14.19 | 0.00 | 0→0 | 0.00 | no gain; below baseline |
| Cypherpunk | 23.29 | 23.29 | 23.56 | 23.56 | 0.00 | 0→0 | 0.00 | no gain; below baseline |

Shared-init fine-tuning substantially helps **Military** (fresh endless
+3.52 ±2.71 vs baseline, standard wins 20→20) but still trades standard avg
wave; does not recover Void/Aliens/Cypherpunk to their specialist baselines.
Data: `shared_finetune_validation.csv`.


## Audit corrections and invalidated comparisons (2026-12-20)

A code audit of the policy/critic, environment, and evaluation protocol found
bugs that invalidate or weaken several claims above. This section is the
authoritative correction; the historical tables are left intact for
provenance.

### Numerical/documentation corrections

1. **Cypherpunk comparison in "Proper shared model distillation" is wrong.**
   The text compared distilled Cypherpunk `22.00` to `12.0` "naive pilot".
   `shared_model_pilot.csv` contains only Arcane, Mechanical, Harmonic and
   Psionic, so `12.0` is not a Cypherpunk measurement. The correct
   comparisons are flat baseline `23.76` (shared_distillation_zero_shot.csv)
   and shared zero-shot `22.00`; there is no measured Cypherpunk naive-pilot
   number.
2. **Infernal widen7 std-average regression was understated.** The phase
   summary emphasized std wins `36→40` but the paired std avg wave dropped
   about `−1.04` (see the corresponding validation data). Mechanical and
   Cypherpunk were held for smaller regressions, so this needs the same
   explicit gate treatment.
3. **Military shared-init fine-tune headline is not a specialist-relative
   win.** `shared_finetune_validation.csv` shows fresh endless `18.68` vs
   baseline `15.15` (`+3.52 ±2.71`) but shared_big zero-shot was `18.27`,
   so the fine-tune itself contributed only `~+0.41` while std avg fell
   `13.13→12.53` (another `−0.60`). Its guardrail compared against the
   shared start, not the specialist baseline. Treat the "large fresh
   endless gain" as mostly the shared init plus a small, standard-costly
   fine-tune.
4. **512-wide ablation was undertrained.** It is evidence against bloating
   per-faction JSON exports, not evidence about the capacity ceiling of a
   shared model.
5. **Shared distillation val loss got worse with more data** (`0.68` at 220
   trajectories -> `1.01` at 660). This is not the signature of simple
   "more data + longer training"; it needs diagnosis (dataset mix, teacher
   quality, train/val distribution) before scaling again.

### Claims invalidated by code bugs

- **Base-KL experiments** (Military/Psionic widen6+KL, Infernal widen7+KL,
  Military widen8 KL0.01) did not test KL anchoring: the base logprob was
  detached, so the gradient pushed sampled-action logprobs down rather than
  toward the base. All KL conclusions must be re-run.
- **Mixed-mode 1:1 and 1:2 experiments** pooled endless and standard
  advantages and used raw-return value clipping at 0.2. Re-run after
  per-group normalization and the value-clip fix.
- **Standard/endless guardrail resume logic** could compare standard wins to
  endless cap-hit wins. Fixed; prior resumed guardrail runs are suspect.
- **Deterministic-argmax-only eval.** All tables in this report are argmax.
  The README separately documented that sampled play with temperature
  0.7-1.0 produces different rankings. No adoption claim is cleared until
  sampled-play and fresh-seed standard-30 evaluations agree.
- **Seed 50007 is retired.** It has been used for 6+ sequential selection
  rounds and is no longer held out. `eval_protocol.py` now refuses it unless
  `--allow-legacy-seeds` is passed; use `FRESH_SEED_STARTS`.

### Required evidence before the adoption list can change

For each candidate (Harmonic w6, Mechanical w7, Infernal w7, Nature w7,
Arcane/Celestial/Psionic mixed, shared-init variants):

1. Fresh standard-30 deterministic **and** sampled-play results on a
   never-used seed set (fresh seed starts 310007+, Random maps included).
2. `ablate_features.py --zero v7 --zero v8`: the claimed feature gain must
   disappear when the corresponding block is zeroed.
3. Standard guardrail computed against the **specialist baseline**, not the
   shared start, and reported with paired CIs.
4. For shared models: soft-target distillation (`--soft`) versus hard
   argmax, evaluated on sampled play as well as argmax.

Until those rows exist, the adoption list remains experimental and is not
cleared for production deployment.


## Corrected held-out gate results (2026-12-20/21)

Protocol: fresh seed 310007..312407 (25 seeds), 80 games per arm, hard;
paired deltas are mean per-episode wave difference with 95% CI (same seed
and map for both arms). Standard-30 uses `--match-mode standard --waves 30`;
endless uses `--match-mode endless --waves 60`. Sampled arms are 2 repeats
(160 games) at T=1.0 with private policy RNG. Random-map arms use one
procedural map per seed. Baselines are the documented specialists
(arcane v2w30, celestial v2w25, harmonic g30sel, infernal v2w25,
mechanical v2w30, nature v2w25, psionic v2w25). Data:
`corrected_gate/final_gate_summary.json` and per-arm JSONs.

### Deterministic results

| Candidate | Mode | Baseline | Candidate | Δ ± CI | Wins base→cand |
|---|---|---:|---:|---:|---:|
| Harmonic widen6 | std30 | 20.48 | 20.60 | +0.12 ±0.07 | 48→50 |
| Harmonic widen6 | endless60 | 31.41 | 32.69 | **+1.27 ±0.46** | 10→10 |
| Harmonic widen7 | std30 | 20.48 | 20.43 | −0.05 ±0.06 | 48→44 |
| Harmonic widen7 | endless60 | 31.41 | 32.08 | +0.66 ±0.40 | 10→10 |
| Mechanical widen7 | std30 | 22.32 | 22.68 | +0.35 ±0.30 | 21→21 |
| Mechanical widen7 | endless60 | 16.27 | 17.82 | **+1.55 ±0.62** | 0→0 |
| Nature widen7 | std30 | 15.32 | 15.60 | +0.28 ±0.30 | 0→0 |
| Nature widen7 | endless60 | 11.93 | 12.53 | +0.60 ±0.57 | 0→0 |
| Infernal widen7 | std30 | 27.09 | 25.95 | **−1.14 ±0.56** | 36→39 |
| Infernal widen7 | endless60 | 22.81 | 32.11 | **+9.30 ±3.14** | 0→12 |
| Arcane mixed | std30 | 26.20 | 26.14 | −0.06 ±0.13 | 0→4 |
| Arcane mixed | endless60 | 22.71 | 23.00 | +0.29 ±0.26 | 0→0 |
| Celestial mixed | std30 | 22.56 | 22.77 | +0.21 ±0.13 | 0→0 |
| Celestial mixed | endless60 | 20.64 | 21.04 | +0.40 ±0.14 | 0→0 |
| Psionic mixed | std30 | 18.81 | 18.68 | −0.14 ±0.23 | 9→4 |
| Psionic mixed | endless60 | 17.25 | 17.89 | +0.64 ±0.56 | 0→0 |

Key corrections to prior claims:

- **Infernal widen7's standard-30 regression is real and significant**
  (−1.14 ±0.56 on fresh standard seeds). The historical summary's
  "std wins 36→40" hid the avg-wave regression. It is not a clean
  adoption under the standard guardrail, even though its endless gain
  replicates (+9.30 ±3.14) and is the largest in the set.
- **Mechanical widen7 is a clean, modest win**: standard-30 +0.35±0.30
  and endless +1.55±0.62; zeroing v7 removes ~44% of the endless gain
  (+0.68±0.43 remains) and ~all of the standard gain (+0.33±0.29
  remains), so the v7 block accounts for a real part of the gain.
- **Harmonic widen6 replicates** on fresh seeds (+1.27±0.46 endless,
  +0.12±0.07 std). Zeroing v6 *increases* the endless gain to +1.91±0.69,
  so the v6 block is not what causes it — the gain is likely additional
  training, not the new features. This is exactly the pattern the
  v2w30-zeroing concern warned about.
- Harmonic widen7 is strictly worse than widen6 and roughly neutral.
- Nature widen7 is positive but not significant in either mode.
- Arcane/Celestial/Psionic mixed gains are small and mostly within noise;
  Psionic mixed loses standard wins 9→4 and is worse than baseline when
  sampled on standard-30.

### Sampled play (T=1.0, 2 repeats) and Random maps

| Candidate | Mode | Δ sampled vs base | Δ Random-map vs base |
|---|---|---:|---:|
| Harmonic widen6 | std30 | +0.08 ±0.08 | +0.23 ±0.22 |
| Harmonic widen6 | endless60 | +0.34 ±0.67 | +1.79 ±1.73 |
| Harmonic widen7 | std30 | −0.01 ±0.03 | +0.49 ±0.46 |
| Harmonic widen7 | endless60 | +0.76 ±0.65 | +1.14 ±1.29 |
| Mechanical widen7 | std30 | +0.21 ±0.28 | −0.86 ±0.97 |
| Mechanical widen7 | endless60 | +0.50 ±0.68 | +1.05 ±0.81 |
| Nature widen7 | std30 | −0.38 ±0.37 | −0.40 ±0.56 |
| Nature widen7 | endless60 | −0.86 ±0.49 | −0.34 ±0.16 |
| Infernal widen7 | std30 | −0.26 ±0.30 | +1.07 ±0.77 |
| Infernal widen7 | endless60 | **+1.75 ±0.97** | −0.35 ±0.58 |
| Arcane mixed | std30 | −0.08 ±0.13 | 0.00 ±0.38 |
| Arcane mixed | endless60 | −0.05 ±0.26 | −0.40 ±0.28 |
| Celestial mixed | std30 | **−0.62 ±0.26** | +0.89 ±0.86 |
| Celestial mixed | endless60 | −0.17 ±0.24 | +0.23 ±0.36 |
| Psionic mixed | std30 | −0.33 ±0.27 | **+1.82 ±0.80** |
| Psionic mixed | endless60 | +0.49 ±0.42 | +0.96 ±0.62 |

Sampled play generally narrows the endless gains (Infernal +1.75±0.97
is the only sampled endless win that stays clearly positive; Mechanical
+0.50±0.68 and Harmonic w6 +0.34±0.67 are positive but noisy). Celestial
mixed is significantly worse than baseline when sampled on standard-30.
Nature mixed/widen is worse than baseline when sampled in both modes.

### Adoption recommendation (post-gate)

| Candidate | Verdict |
|---|---|
| Harmonic widen6 | **Adopt for endless only.** Fresh endless gain replicates; standard-30 neutral. The v6 features themselves are not the cause (zeroing helps), so treat it as a trained-policy improvement, not evidence for v6. |
| Mechanical widen7 | **Adopt candidate.** Best clean all-around result: std +0.35±0.30, endless +1.55±0.62, sampled positive, and v7 features account for part of the endless gain. |
| Nature widen7 | **Hold / marginal.** Deterministic gains within noise; sampled play is worse than baseline. |
| Infernal widen7 | **Hold for standard, optional endless specialist.** Huge endless gain (+9.30±3.14, sampled +1.75±0.97) but significant standard-30 avg regression (−1.14±0.56). Do not ship as a default; revisit with corrected standard-anchored training. |
| Arcane mixed | **Hold / no improvement.** |
| Celestial mixed | **Reject.** Sampled standard-30 is −0.62±0.26 vs baseline and deterministic std gain is only +0.21. |
| Psionic mixed | **Hold.** Standard wins fall 9→4 and sampled standard is worse; Random-map std gain is intriguing but needs more evidence. |

No candidate is cleared for a universal production default. The gate
also validates the audit concern: deterministic argmax rankings and
fresh-seed rankings differ, and feature gains do not automatically
survive zeroing. Next experiments should target standard-anchored
training for Mechanical/Infernal/Nature and should evaluate with both
sampled and deterministic play on fresh seeds before any adoption.

## Phase 2 gate: shared distillation, DAgger and leave-faction-out (2026-12-23)

One-shot seeds 970019+, 80 games per faction/arm, sell disabled, arms std30 and
end60 on the 8 standard maps plus both on Random maps, greedy and sampled T=1.
Full tables: `phase2/gate2_report.txt`, `phase2/lofo_report.txt`,
`phase2/dev_greedy_report.txt`.

Mean over factions of (avg wave / that faction's specialist):

| Arm | shared_big | flat v9 (flatall) | entity_set_v2 (r2) |
|---|---:|---:|---:|
| std30 greedy / sampled | 97.2 / 91.2 | 99.0 / 99.8 | 99.4 / 99.5 |
| end60 greedy / sampled | 99.3 / 90.7 | 98.6 / 99.3 | 98.1 / 100.2 |
| Random std30 greedy / sampled | 81.1 / 82.6 | 100.5 / 99.1 | 101.2 / 100.2 |
| Random end60 greedy / sampled | 90.5 / 88.3 | 101.1 / 100.7 | 100.7 / 100.7 |

- **Factions beating shared_big, pooled over arms:** 9/11 greedy (not Nature,
  Aliens) and 11/11 sampled, for both students. Arm by arm, greedy play on the
  standard maps misses the 8/11 bar: std30 7/11 (both), end60 6/11 (both).
  The plan did not say whether to pool.
- **>= 95% of specialists:** met in every arm by both students.
- **Regressions vs specialists:** flatall Psionic std30 greedy 18.8 -> 17.2
  (7 -> 0 wins; sampled play is level), Mechanical end60 greedy -1.3.
- **Architecture:** no measurable gain from entity_set_v2. Flat copies the
  teachers better (87.7% vs 83.9% full-action agreement on the same data).
- **Leave-faction-out** (celestial+mechanical, void+psionic): flat transfers at
  67-81% of the specialist, entity_set_v2 at 61-76%, an untrained network at
  29-46%. Flat was level or better in 14 of 16 cells. One training seed per model.
- **Soft vs hard labels** (dev set): hard labels fall to ~90% greedy. The hard
  model was selected on soft NLL, which picked step 1000, so that gap is
  inflated and is not a clean ablation.
- **DAgger:** two rounds did not measurably change play (dev 97-100% before,
  98-100% after).
- shared_big never saw Random maps, so its Random-map gap is mostly data.

## Phase 3 gate: multi-task PPO on the flat v9 policy (2026-12-23)

Run p3b, round 120 of 120, started from `flatall` (user approved the flat model
in place of entity_set_v2). One-shot seeds 1190041+, 80 games per faction/arm.
Full tables: `phase3/gate3_vs_phase2.txt`, `phase3/gate3_vs_specialists.txt`.

**Strict result: FAIL.** The plan allows no standard-30 regression beyond noise
on any faction. Against the Phase 2 policy, sampled play drops on Mechanical
(-0.7) and Psionic (-0.6); greedy drops on Arcane, Mechanical, Void, Infernal,
Celestial and Psionic (-0.5 to -1.2). Those 95% CIs are not corrected for
testing 11 factions.

Mean of (avg wave / baseline) over factions, sampled / greedy:

| Arm | vs Phase 2 | vs specialists |
|---|---:|---:|
| std30 | 100.9 / 100.6 | 100.7 / 99.6 |
| Random std30 | 109.3 / 106.1 | 108.3 / 106.9 |
| end60 | 111.3 / 105.1 | 110.3 / 103.5 |
| Random end60 | 108.4 / 107.2 | 110.5 / 106.0 |

- **Sampled play (how live bots play), all arms vs specialists:** +1.24 waves
  [1.06, 1.43]; wins 397 -> 474 of 3520 (+2.2 points [1.4, 3.0]).
- **Std30 sampled vs specialists:** level (+0.12 [-0.04, 0.28]; wins 216 -> 228).
  Only Void drops significantly (-0.5, wins 65 -> 53). Cypherpunk +2.3 waves,
  wins 8 -> 28.
- Pooled over arms, no faction is worse than its specialist in sampled play.
- Arcane, Aliens, Celestial and Psionic still win almost no 30-wave games.

**Reward defect.** `diagnose_reward.py`: under the reward used for the
specialists, a game that got 3+ waves further scored lower in 10-12% of pairs.
Each lost life costs 0.5, but the fatal wave's lives are never charged. p3b used
terminal 3, life 0.02, gold 0 (0% misordered).

**Not a clean ablation.** The first run (p3a: old life/gold reward, KL 0.03 ->
0.01) plateaued at 103% with sampled std30 drops and was stopped at round 92.
p3b changed the reward AND tripled the KL anchor, so the gain cannot be
attributed to either. One training seed.

**Not done:** the plan's `Mechanical KL iter-10` comparison (model file not
found); 20-wave games; phone latency; comparison with the live bots of factions
whose live bot is not the specialist used here.

## Phase 4: final promotion check (2026-12-24)

Candidate `es2/ppo/p3b/it120.json`, exported with `export_live_policy.py`, vs
the bot files in `public/rl-policies` on this branch. Those files are not on
`develop`, so no RL bot is on the public site yet. Seeds 1300057+ (now
consumed), 160 sampled games per faction and setting, each bot at its own
temperature with its own disabled kinds. The ship rule was committed before the
run (857b524a, `eval_promotion.py`). Void was left out by decision.

| Verdict | Factions |
|---|---|
| SHIP | Nature, Military, Aliens, Cypherpunk |
| ASK (gain plus a significant drop) | Infernal, Harmonic, Psionic, Celestial |
| KEEP (no gain) | Arcane, Mechanical |

- Infernal: endless +9.2 waves, wins 1 -> 33; standard-30 -0.29 waves.
- Harmonic: Random endless +2.2, wins 4 -> 16; standard-20 and -30 -0.1 waves
  with level wins.
- Psionic: Random maps +2.2 to +2.7; standard-20 wins 118 -> 107 (significant).
- Celestial: standard-30 +0.5 with no wins; standard-20 -0.29, wins level.

Top-move play is weaker (`phase4/promotion_top_move.txt`): significant
standard-30 drops on Arcane, Mechanical, Infernal and Psionic. The game samples.
CIs are Bonferroni-corrected only for the gain test within a faction.

**Ablation** (`phase4/ablation_v9.txt`, DEV seeds, 24 sampled games per faction
and setting, ten factions). Zeroing the per-tower semantic features costs 8.6
waves in standard-30 and 6.0 on Random; the zone features cost 7.5 and 3.9. Map
topology, upcoming waves and frontier tokens show no measurable effect. Zeroing
inputs is off-distribution, so it shows reliance, not what retraining without
the block would score.

**Speed** (network forward pass only, desktop Chromium with CPU slowdown; no
real phone): median 0.5 ms, 2.7 ms at 4x, 4.1 ms at 6x (current bots 0.3, 1.1,
1.7). JSON parse 131 ms at 6x (current 72). File 11.9 MB, 4.3 MB gzipped
(current 6.6 and 2.6).

**Known gap:** training never allows creep sends, but a VS CPU match does. On
recorded states of four factions the untrained send choice would take 0.3-2.4%
of moves on Mechanical, Infernal and Military and 8-10% on Arcane, for old and
new bots alike.

**Decision (2026-12-24):** the user approved shipping to Cypherpunk, Nature,
Aliens, Military, Infernal and Harmonic, as one shared file.

## Where the bots still lose (diagnosis, 2026-12-24)

Standard 20-wave promotion games for the ten tested factions, as now shipped:
552 losses in 1,600 games, 323 of them (59%) by wave 8. Results are close to
all-or-nothing per faction and map.

Small probes on scratch seeds 4900000+ (8 games per cell, exploratory):

- **Some losses are learned mistakes.** Military RL dies around wave 8 on
  Islands, Plains and Siege. Buying only riflemen reaches wave 16-17 there.
  The RL bot puts about 40% of its gold into $4 sandbags. Blocking them only
  reaches 9.6-9.8, so the whole opening is wrong, not one purchase.
- Best of 12 scripted bots vs RL, average wave: Nature on Spiral 17.5 vs 8.2,
  Aliens on Spiral 13.8 vs 10.6, Harmonic on Spiral 9.5 vs 7.1, Psionic,
  Harmonic and Mechanical on Gauntlet 7-8 vs 3. "Best of 12" favours the
  scripted side slightly. None of them won a game on the 26 cells tried.
- **RL is far ahead elsewhere:** Mechanical on Crossroads 20.0 vs 9.9, Aliens on
  Fortress 14.4 vs 4.0, Celestial on Spiral 18.0 vs 9.1.
- **Ruled out: spending gold during waves.** RL acts only between waves.
  Letting it act mid-wave changed 20-wave games from 469 to 457 wins of 704 and
  30-wave games from 85 to 69 of 352 (without retraining). Restricting the
  scripted bots to between waves changed nothing.
