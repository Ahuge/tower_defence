# Generalization Plan — Behavior-Preserving Residual Entity/Pointers

Status: implemented and evaluated (2026-12-17); results in experiments/generalization/PHASE_REPORT.md

## Evidence driving the plan

All-faction deterministic endless matrix (80 games/faction, 32 episodes/iter,
10 PPO iters from converted flat policy):

| Faction | Flat baseline | Entity | TopK4 | Grid4 |
|---|---:|---:|---:|---:|
| Arcane | 22.73 | 15.10 | 15.90 | 11.80 |
| Mechanical | 16.65 | 6.30 | 8.40 | 7.90 |
| Nature | 12.38 | 12.30 | 11.70 | 11.80 |
| Void | 39.45 | 21.60 | 23.20 | 23.10 |
| Military | 15.53 | 13.00 | 11.60 | 11.40 |
| Aliens | 13.79 | 11.30 | 13.40 | 17.60 |
| Cypherpunk | 23.76 | 17.50 | 16.50 | 21.10 |
| Infernal | 22.18 | 21.40 | 22.40 | 19.00 |
| Celestial | 20.77 | 15.80 | 20.10 | 18.50 |
| Psionic | 17.31 | 11.30 | 9.60 | 14.40 |
| Harmonic | 31.44 | 11.20 | 11.30 | 8.50 |

Key failures:
- Conversion replaces learned heads with random pointer/token/cell heads and
  destroys baseline behavior.
- 10 iters (and 40 iters on Arcane/Mechanical) do not recover.
- `topk4`/`grid4` mostly do not help; Aliens/grid4 is the single robust win.
- The previous matrix lacked a flat-control trained with the same endless recipe.

## Goals / success criteria

1. **Behavior-preserving conversion**: residual entity/pointer policy produces
   identical deterministic actions and per-episode results to the flat policy at
   initialization across all 11 fixed-roster factions.
2. **Flat-control comparison**: compare against both original flat and flat
   architecture fine-tuned with the same endless PPO budget.
3. **Generalization gate**: residual arm beats flat-control or ties with no
   significant regression across sentinel factions before expanding to all 11.
4. **Placement later**: learned cell placement only after residual heads work;
   keep hand placement during head-parity work.
5. **Cross-faction shared model** only after per-faction residual works.

## Implemented pipeline

### Phase 0 — Controls & benchmark
- Flat-control runs (original flat architecture, same endless PPO recipe and
  budget) on all 11 factions.
- Dev 80-game deterministic endless protocol; paired episode comparisons.

### Phase 1 — Behavior-preserving residual architecture
- New schema-2 arch `entity_pointer_residual`:
  - Base flat trunk, value head and all base linear heads copied exactly.
  - `buildTower`, `upgradeTarget`, `sellTarget`, `manageTarget` and
    `buildZone` logits are `base_logits + pointer_delta`.
  - Pointer query projections are zero-initialized so delta is exactly zero at
    init while retaining nonzero gradients through the query weights.
  - Tokens: build/tower/frontier/zone encoders from state v6.
  - No placement mode (hand cell picker remains active).
- Python/TS forward and export/load support, validation, parity fixture, tests.
- `convert_to_entity_pointer.py --residual` conversion.
- `train_ppo.py --entity-pointer --residual-base [--freeze-base]`.

### Phase 2 — Diagnostics and sentinels
- Offline parity check across all factions: converted residual policy vs flat
  baseline deterministic 80-game endless evaluation must match per episode.
- Sentinel PPO runs (Arcane, Mechanical, Void, Cypherpunk) comparing flat
  control vs residual; then expand to all 11 factions.
- Data logged in `ml/desktop/rl/experiments/generalization/` (or /tmp during
  active runs; summary copied to repo).

### Fallback
If frozen-base residual cannot beat flat-control on sentinels, unfreeze trunk
or pivot to zero-initialized state-feature widening / inference planning rather
than replacing flat heads.


## Results summary (2026-12-17)

- Phase 0 flat controls: all 11 factions run with same endless PPO recipe.
- Phase 1 behavior-preserving conversion: 11/11 factions, 880/880 episodes
  exactly match flat baseline at init.
- Phase 3/4 residual-frozen: safe (never below baseline); significant gains on
  Celestial (+0.23 ± 0.13) and Psionic (+1.15 ± 0.54); +0.19 mean over 11.
- Fallback zero-init state widening to v6: +0.69 mean over 11, significant gains
  on Mechanical (+2.21), Military (+3.20), Psionic (+1.07), Harmonic (+1.12),
  no endless regressions; standard-30 guardrail flags Mechanical/Psionic
  regressions, Harmonic improves, Military flat on wins.
- Data files: `experiments/generalization/*.csv`, `*.json`, `phase1_parity.txt`.


## Follow-up execution (guardrail + held-out validation)

- Added standard-30 guardrail metrics/flags to `train_ppo.py`
  (`--eval-guard-avg-frac`, `--eval-guard-waves`, endless-mode guard on
  `--eval-guard-frac`).
- Fresh held-out seeds (50007+) confirmed widen6 gains:
  Mechanical +1.77, Military +2.26, Psionic +1.14, Harmonic +1.30 avg waves.
- Guardrail-aware retraining: Mechanical/Psionic endless gains were rejected by
  standard-30 wins; Military passed binary guard but lost 0.50 avg standard
  wave on paired eval; Harmonic passes both guardrail and fresh-seed validation
  and is the only clean adoption.
- Next: feature expansion phase + standard-anchored/dual-objective training for
  Mechanical/Psionic/Military, then cross-faction shared model.


## Feature expansion results (2026-12-18)

State v7 (81 appended zero-init features: macro economy/board, per-zone
candidate/levels/DPS, next-3-wave composition) implemented and evaluated on
all 11 factions with guardrail selection. Clean/strong results:
Harmonic widen6 (fresh +1.30), Mechanical widen7 (+2.17 fresh; standard wins
20→22), Infernal widen7 (+8.30 fresh; standard wins 36→40), Nature widen7
(+0.54 fresh). Mechanical's widen6 standard regression is fixed by v7.
Psionic still fails guardrail; Military/Aliens/etc remain baseline/hold.
See experiments/generalization/PHASE_REPORT.md and widen7_all_factions_summary.csv.


## Dual-objective / base-KL follow-up (2026-12-18)

Added `--base-kl-coef/--base-kl-final` to `train_ppo.py`. Military/Psionic
widen6 + KL passed binary standard-wins guardrail but still lost ~0.2-0.5
standard avg wave and fresh-endless gain was not significant; Infernal strict
KL suppressed its +8.30 gain. Keep baseline for Military/Psionic, keep
Infernal widen7. Adoption set: Harmonic widen6, Mechanical/Nature/Infernal
widen7. Next: inference-time planning or cross-faction shared model.


## Shared pilot + capacity ablation (2026-12-18)

- `--train-factions` piloted naive shared model from Mechanical widen7 over 4
  factions: no transfer (other factions start 4-9 avg waves, remain far below
  baselines). Next shared effort needs per-faction teacher distillation /
  faction-conditioned tower-token architecture, not one-faction init.
- `expand_flat_width.py` 512-wide ablation on Mechanical/Psionic: no improvement
  over 256-wide under guardrail, ~2.5x larger policy JSON. Stop width scaling.
- Next priority: inference-time planning/reranking on the adopted widen
  policies, plus a proper shared teacher-distillation design.


## Inference planning + mixed-mode training (2026-12-18 evening)

- One-step critic value reranking of top-4 placement cells (`planningCells`)
  hurt all four adopted policies badly (−0.5 to −11.8 avg waves); rejected.
- Mixed endless+standard-30 rollout training added; guardrail-clean fresh-seed
  wins on Arcane (+0.33±0.24), Celestial (+0.28±0.12, std avg +0.25), Psionic
  (+0.74±0.54); Cypherpunk held (std avg −0.57), Military held, Aliens/Void
  baseline. Current candidate adopters: Arcane, Celestial, Psionic (mixed);
  Harmonic (widen6); Mechanical, Nature, Infernal (widen7). Remaining baseline:
  Void, Aliens, Military, Cypherpunk.


## Mixed ratio follow-up (2026-12-18 late)

Repeated `--train-modes` entries supported as weights (unique tags). 1:2
endless:standard mixed training on Military/Cypherpunk passed binary guard but
regressed standard avg wave and fresh endless gains were n.s.; hold baseline.
Current adopters remain: Harmonic (widen6), Mechanical/Nature/Infernal
(widen7), Arcane/Celestial/Psionic (1:1 mixed). Baseline: Void, Aliens,
Military, Cypherpunk.


## Feature expansion v8 + Military rescue variants (2026-12-19)

State v8 (928 dims, 60 new zero-init features: global readiness/economy + zone
role mix) implemented. Guardrail results on remaining baseline factions:
Military raw +2.27±1.87 fresh endless but std avg -0.39; mixed no gain; KL0.01
guard0.98 fresh+0.62 n.s. std avg -0.05 n.s. -> held strict gate. Aliens std avg
+0.54 significant, endless +0.21 n.s. (safe optional). Void/Cypher baseline.
Adoption set remains Harmonic(w6), Mechanical/Nature/Infernal(w7),
Arcane/Celestial/Psionic(mixed).


## Proper shared model distillation (2026-12-19)

Distilled 11 per-faction state-v8-widened teachers (220 trajectories / 24,741
steps) into one shared state-v8 flat policy. Zero-shot 80-game endless:
Harmonic 31.10 (base31.44), Infernal 23.40 (22.18), Celestial20.96 (20.77),
Cypherpunk22.00 (23.76), Arcane21.05 (22.73), Void27.16 (39.45), Military11.16
(15.53). Shared init far better than naive Mechanical init; still below
specialists on hard factions. Next: more mixed episodes/longer distill or
faction-conditioned tower-token architecture + per-faction fine-tune from
shared init.


## Scaled shared distillation (2026-12-19)

Scale to 660 teacher trajectories (30+30/faction) trained shared state-v8
policy. Zero-shot fresh endless significant gains on Mechanical +0.89,
Military +3.12, Infernal +3.21, Celestial +0.23, but standard guardrails fail
on some factions (Mechanical/Psionic). Next: fine-tune shared init per faction
with guardrails or add faction-conditioned tower-token encoders.


## Shared-init fine-tune (2026-12-19)

Fine-tuning shared_big state-v8 per faction with mixed endless+standard:
Military strong fresh endless +3.52±2.71 (std wins ->20; avg -0.96), Void
improves over shared init 35.4 dev but below 39.45 baseline, Aliens/Cypherpunk
no gain. Shared model remains useful as a prior/initialization, not a drop-in
replacement; standard-avg tradeoffs persist. Next: faction-conditioned
adapters or standard-anchored fine-tuning from shared init.


## Audit reset (2026-12-20) — previous "next steps" are not valid as written

A three-way code audit (policy/critic, experiments/eval, env/features) found
confirmed bugs that invalidate the conclusions of several recent sections
above. Until the fixes in the 2026-12-20 CHANGELOG entry are validated, treat
the following as **reopened**, not adopted:

- **Base-KL results** (Military/Psionic widen6+KL, Infernal widen7+KL,
  Military widen8 KL0.01): `--base-kl-coef` was detached and trained in the
  wrong direction. The KL-anchored experiments have never actually tested KL
  anchoring. Re-run only after the exact-KL fix.
- **Mixed-mode conclusions** (1:1 and 1:2): advantage normalization pooled
  endless-60 with standard-30 return scales, and value clipping (0.2 on raw
  returns) throttled the critic. Re-run with per-group normalization.
- **widen6/widen7/widen8 adoption claims**: no feature-zeroing ablation was
  performed, and all eval was deterministic argmax on reused dev seeds
  (50007 is no longer held out). Standard-30 has never been evaluated on
  fresh seeds. The adoption list is **not** cleared to ship until these gates
  pass.
- **Shared-init fine-tune headline numbers**: Military's +3.52 was vs the
  specialist baseline, only +0.41 vs shared_big zero-shot while standard avg
  wave regressed. Guardrails compared against the shared start, not the
  specialist. Re-evaluate with the corrected guardrail and fresh standard
  seeds.

### Corrected order of operations

1. **Validate the fixes first (done 2026-12-20, tests green):** exact-KL,
   per-group advantages, value clip, separate grad norms, truncation/GAE,
   endless cap/timeout, branch-tower encoding, sell-income, placement sim,
   downgraded actions, structured state version CLI.
2. **Fix the evaluation gate before any more sweeps:**
   - retire seed 50007; mint a fresh standard-20/standard-30 set from
     `FRESH_SEED_STARTS` (`--require-fresh`); include Random maps.
   - evaluate both deterministic and sampled play (`--stochastic`,
     `--repeats >= 2`) with paired confidence intervals.
   - run `ablate_features.py --zero v7 --zero v8` on Harmonic w6 and
     Mechanical/Infernal w7. If zeroing the new blocks does not erase the
     gain, the features were not the cause.
   - re-publish the corrected adoption list with fresh standard-30 numbers.
3. **Re-test corrected standard-anchored training:** exact KL anchor or
   mixed-ratio training with per-group normalization. This is the first
   valid test of the previously planned "standard-anchored fine-tuning."
4. **Scale soft-target / DAgger distillation:** generate state-v8
   `--soft-targets` teacher rollouts, train with `distill_shared --soft`,
   and compare against hard argmax distillation on sampled play and fresh
   standard-30. Only after this, consider faction-conditioned adapters/LoRA
   (merged into per-faction exports; the live runtime has no adapter
   support).

## Audit verdict on proposed next steps (2026-12-20)

| Proposed | Verdict |
|---|---|
| Standard-anchored mixed/KL fine-tune | Valid only after the exact-KL, value-clip, per-group-normalization and guardrail fixes; previous evidence invalid. |
| Soft-target / DAgger distillation | Valid and highest-merit; now implemented (`--soft-targets`, `--soft`, full 10-head soft loss + .pt export). Needs teacher rollout generation + fresh eval. |
| Faction-conditioned adapters / LoRA | Conceptually valid but premature; no runtime support, must merge into per-faction JSON. Do after distillation + normalization are proven. |
| Ship current adoption list | Not ready. Requires sampled-play + fresh standard-30 + Random-map eval and feature-zeroing ablations. |


## Corrected gate results (2026-12-21) — supersedes earlier adoption list

Fresh-seed (310007+), paired standard-30/endless-60, sampled-play,
Random-map and feature-zeroing evaluation is complete. Full data in
`experiments/generalization/corrected_gate/` and PHASE_REPORT.md.

- **Mechanical widen7**: clean candidate (std +0.35±0.30, endless
  +1.55±0.62; v7 zeroing removes ~44% of endless gain). Adopt candidate.
- **Harmonic widen6**: endless +1.27±0.46, std +0.12±0.07; v6 zeroing
  *improves* the gain, so the features are not the cause. Endless-only
  trained-policy win.
- **Infernal widen7**: endless +9.30±3.14 but std −1.14±0.56. Optional
  endless specialist, not a default.
- **Nature widen7**: marginal deterministic, sampled worse than
  baseline; hold.
- **Harmonic widen7**: reject (worse than widen6).
- **Arcane mixed**: hold (no change). **Celestial mixed**: reject
  (sampled std −0.62±0.26). **Psionic mixed**: hold (std wins 9→4).

Next: standard-anchored training for Mechanical/Infernal/Nature with
the fixed exact-KL/per-group-normalization/value-clip/truncation stack,
then re-run this same gate before any adoption. No candidate is cleared
as a universal production default.
