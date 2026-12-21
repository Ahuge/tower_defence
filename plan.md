# Plan: Redesign & Upgrade the RL Model for Generic Cross-Faction Play

Created: 2026-12-21

This plan is designed to be passed directly to an implementation agent. It targets the exact structural bottlenecks uncovered by the 2026-12-20 code audit and the 2026-12-20/21 fresh-seed evaluations (`310007` and `750029`) rather than repeating incremental flat-MLP tweaks.

---

## 1. Root-Cause Diagnosis (Why the Current Model Plateaus)

1. **Slot-bound flat trunk (`StructuredActorCritic`) cannot generalize across factions.**
   In `ml/desktop/rl/policy.py` (`StructuredActorCritic`), the actor/critic trunks take a flat 928-dim vector and emit fixed linear logits over `buildTower` (8), `upgradeTarget` (32), `sellTarget` (32), and `buildZone` (12). Build slot 0 means *Bolt* for Arcane, *Wall* for Mechanical, and *Bramble* for Nature. A shared flat MLP has to memorize 11 conflicting slot meanings without permutation invariance—and loses to specialists on hard factions (Void, Military, Infernal).
2. **Existing `EntityPointerActorCritic` is only half-semantic.**
   In `ml/desktop/rl/policy.py` (`EntityPointerActorCritic`), it still feeds the flat v6 state into `actor_in`/`critic_in`, has **zero cross-entity interaction** (tokens never attend to each other or to zones/upcoming waves), hardcodes v6 (`787` dims, missing v7/v8 features), and its **critic ignores tokens completely**. Earlier pointer failures came from head-replacement conversion shock (swapping trained flat heads for random pointers), not because pointers are weak.
3. **Tower definitions are too impoverished to play generically.**
   `towerDefinitionFeatures` in `src/systems/bots/brains/RLBrain.ts` (16 dims) duplicates `aura` (indices 11 and 15) and omits splash radius, chain/bounce, armor/shield shred, DoT, econ/gold-on-hit, anti-air, damage type, and upgrade scaling. Branch-transformed towers (`mech_piercer`, `nature_razor_bramble`) also have no roster definition slot and currently zero out.
4. **Critic scale & reward mismatch between standard-30 and endless-60.**
   A single scalar `value_head` trained with raw MSE spans returns across factions averaging wave 12 (Nature) vs wave 39 (Void) and across modes where standard-30 gives `+1.0` at wave 30 while endless-60 gives `-1.0` for dying at wave 35.
5. **Offline distillation suffers covariate shift.**
   Static teacher rollouts (`ml/desktop/rl/distill_shared.py`) never teach the student how to recover once it drifts slightly off the teacher's trajectory, and hard-vs-soft distillation was bottlenecked by the conflicting flat slot weights.

---

## 2. Target Architecture: `EntitySetActorCritic` (`arch = "entity_set_v2"`)

Keep the existing **Schema-2 factorized action contract** (`src/systems/bots/learning/RLActionContract.ts`) so masks, logging, replay, and live execution stay compatible, while replacing the flat MLP with a compact, truly faction-agnostic entity/zone attention network:

### Semantic Inputs (no slot-memorized weights)
- **Global context vector (`g_dim`)**: wave progress (`log1p(wave)/6`), mode flags (`endless`, `waveCap/100`, `modeKnown`), gold/lives/income/frontier aggregates, upcoming 3 waves (count, HP, flying, armored, shielded, swarm, evasive, splitter, boss), and map topology summary—**no faction-specific slot counts in raw index order**.
- **Build-option tokens (8 × `build_dim`)**: affordability, cost, current count of this tower on board, and an upgraded **28-dim semantic `towerDefinitionFeaturesV2`** (cost, dmg, range, fireRate, DPS, DPS/cost, ultimate, role one-hot [6], splash radius, chain count, slow strength, armor shred, shield bonus, DoT DPS, gold-on-hit/econ, anti-air flag, mobile flag, firewall_link flag, aura strength, expiry/decay flag, best-upgrade DPS gain ratio, has-branch flag, damage-type encoding).
- **Placed-tower tokens (32 × `tower_dim`)**: present mask, level, position `(col, row)`, zone id/features, path cells covered, `dmgPerCreep`, `upgGain`, `upgValue`, cheapest upgrade cost, affordable flag, sell value, and **the tower's own `towerDefinitionFeaturesV2(t.towerId)` computed directly** (so branch-transformed towers and Random/Chaos rosters have exact semantic features, never roster-index lookups).
- **Zone tokens (12 × `zone_dim`)**: existing 8 spatial/maze/exposure/topology/aura features + v7/v8 per-zone features (candidate count, on-path candidates, placed level sum, placed DPS, wall/dmg/slow/other role counts) + normalized zone centroid `(cx, cy)` and exit proximity.
- **Frontier tokens (8 × `frontier_dim`)**: present, mechanic one-hot (5), actionable, income, growth stacks, dormant waves.

### Network Body (compact for browser TS inference: `d = 128`, ~350–500k params, ~2–3 MB JSON)
1. **Per-type linear + LayerNorm + GELU/Tanh encoders** mapping global (`1` token), build (`8`), tower (`32`), zone (`12`), and frontier (`8`) into a shared `d = 128` space, plus a learned type embedding per entity group.
2. **2-layer Pre-LN Multi-Head Self-Attention (`4 heads`, `d = 128`, FFN `2d`)** over the masked entity set (`~61` tokens max, masked to only present tokens so empty tower/frontier slots never pollute attention).
   - *Why this works*: build options attend directly to upcoming wave threats, existing placed towers, and zone gaps; towers attend to their zone and neighbors; global CLS token pools full board state.
   - *Runtime budget*: 61 tokens × `d=128` × 2 layers is ~1.5M FLOPs → **< 1.5 ms per decision in pure TS** (and can skip empty slots dynamically, making early waves ~20 tokens / < 0.3 ms).
3. **Decoupled Critic** (no gradient interference with actor):
   - Separate lightweight encoder + 1-layer attention/mean-max pooling over the same entity tokens (so the critic actually *sees* the board entities, unlike `EntityPointerActorCritic`).
   - **Symlog Two-Hot distributional value head** (DreamerV3-style, e.g. 41 bins over symlog `[-10, +10]`) **or** separate `(v_std, v_endless)` heads selected by the mode flag—eliminating raw-return MSE scale distortion across Nature (12 waves) vs Void (39 waves) and standard vs endless.
4. **Semantic Pointer / Bilinear Heads** (preserving `RL_HEAD_NAMES`):
   - `kind`: MLP on `[global_ctx, pooled_build, pooled_tower, pooled_zone]`.
   - `buildTower`, `upgradeTarget`, `sellTarget`, `manageTarget`: scaled dot-product pointer over their respective post-attention entity tokens.
   - `buildZone`: bilinear / cross-attention query from `[global_ctx, chosen_build_token]` over the 12 post-attention `zone_tokens` (explicitly modeling *where this specific tower belongs*).
   - `branch`, `send`, `frontierBuy`, `manageAction`: conditioned on `[global_ctx, chosen_parent_token]`.
5. **Optional Per-Faction Adaptation (Phase 3 only, if needed)**:
   - Lightweight **rank-8 LoRA or FiLM adapters** per faction on the shared trunk/FFN, **merged into standard weights at export (`W' = W + alpha * B @ A`)** so `RLBrain.ts` needs zero adapter runtime complexity if per-faction JSONs are exported, OR a single shared JSON if zero-shot wins.

---

## 3. Phased Execution Plan & Hard Go/No-Go Gates

### Phase 0 — Semantic Feature Upgrade & Parity Plumbing
**Files:**
- `src/systems/bots/brains/RLBrain.ts`
- `ml/desktop/rl/env.py`
- `src/systems/bots/brains/RLBrain.test.ts`
- `ml/desktop/rl/test_rl.py`

**Tasks:**
1. Implement `towerDefinitionFeaturesV2(towerId)` (28 dims, fixing the duplicate `aura` slot and covering splash/chain/shred/DoT/econ/anti-air/expiry/upgrade-scaling/branches/damage-type).
2. Add structured state **v9** (or an explicit structured token-pack extractor shared by TS & Python) that emits:
   - Global context + upcoming 3 waves
   - 8 build tokens (with `towerDefinitionFeaturesV2`)
   - 32 placed-tower tokens (each with its own `towerDefinitionFeaturesV2(t.towerId)`—eliminating the roster-index lookup completely)
   - 12 enriched zone tokens (v1–v8 per-zone features unified)
   - 8 frontier tokens
3. Add unit tests verifying:
   - Exact feature dimensions match TS ↔ Python.
   - Branch-transformed towers (`mech_piercer`, `nature_razor_bramble`) produce non-zero, accurate transformed stats (not base stats or zeros).
   - Shuffling build-slot order permutes build tokens cleanly with no leaked slot-index bias.
4. Rebuild runner bundle via `node ml/desktop/rl/build-runner.mjs`.

**Gate 0:** `npx tsc --noEmit`, Vitest, and `python3 ml/desktop/rl/test_rl.py` all pass.

---

### Phase 1 — `EntitySetActorCritic` Implementation (PyTorch + TypeScript Parity)
**Files:**
- `ml/desktop/rl/policy.py`
- `src/systems/bots/brains/RLBrain.ts`
- `ml/desktop/rl/train_ppo.py`
- `ml/desktop/rl/distill_shared.py`
- `ml/desktop/rl/distill_structured.py`
- New fixture generator `ml/desktop/rl/make_entity_set_fixture.py` + fixture JSON under `src/systems/bots/brains/__fixtures__/`

**Tasks:**
1. Implement `EntitySetActorCritic` (`arch = "entity_set_v2"`) in `ml/desktop/rl/policy.py` with:
   - Masked self-attention over active tokens only (padded slots masked out of attention keys/values).
   - Decoupled critic with symlog two-hot value head (returns scalar expected value in `.evaluate()` and `.act()` so PPO/GAE interfaces stay clean, while training critic with cross-entropy on symlog two-hot targets).
   - Full support for `_structured_log_probs`, `_structured_kl_to_base`, and `soft_loss_full` (all 10 heads).
   - Export/load JSON with float rounding (`export_live_policy.py` compatible).
2. Implement exact matching forward pass in `src/systems/bots/brains/RLBrain.ts` using flat `Float32Array` ops (tight loops, skipping masked empty tokens for speed).
3. Add **permutation equivariance test** in `ml/desktop/rl/test_rl.py`: permuting the order of two build slots or two placed towers must permute their corresponding output logits identically (within `1e-5`) and leave `kind`, `buildZone` (given the same tower), and critic `value` invariant.
4. Add **Python ↔ TS parity fixture test** in `src/systems/bots/brains/RLBrain.test.ts` verifying every action kind's joint `logprob` and `value` match to `< 1e-4`.
5. Benchmark single-decision JS latency on a 32-tower board (`< 2 ms` target) and exported JSON size (`< 5 MB` target).

**Gate 1:** Parity `< 1e-4`, permutation equivariance passes, JS inference `< 2 ms`, JSON `< 5 MB`, all TS + Python tests green.

---

### Phase 2 — Multi-Faction Soft Distillation + Iterative DAgger (No Conversion Shock)
**Files:**
- `ml/desktop/rl/distill_shared.py`
- New helper `ml/desktop/rl/relabel_teacher.mts` (or mode in `ml/desktop/rl/run_episode.mts`) for offline DAgger relabeling of student-visited states using the specialist teacher JSON.

**Tasks:**
1. **Round 0 (Teacher dataset)**: Collect balanced state-v9 trajectories across all 11 fixed-roster factions (both standard-30 and endless-60, plus **Random maps** included in teacher rollouts) with `--soft-targets` and a mix of deterministic + low-temperature (`T=0.7`) teacher play so state coverage is broad.
   - Add per-faction balanced minibatch sampling in `distill_shared.py` (so long-episode factions like Void don't drown out short-episode factions like Nature).
   - Add cosine LR decay, validation **greedy full-action agreement** + **top-1 kind/tower/zone accuracy** + **soft KL** logging.
2. **Train shared `entity_set_v2` from scratch** on Round 0 data (both `--soft` and hard-label ablation on the exact same dataset so we measure soft vs hard cleanly on a non-slot-bound architecture).
3. **Rounds 1–2 (DAgger)**: Roll out the trained student across all 11 factions (standard + endless + Random maps), relabel every visited state with the corresponding faction's specialist teacher soft distribution, aggregate into the replay dataset, and retrain.
4. **True Generality Test — Leave-One-Faction-Out (LOFO)**:
   - Hold out **2 factions** (e.g., `celestial` and `mechanical`) completely from distillation, train on the other 9, and evaluate zero-shot on the 2 held-out factions (plus Random/Chaos-style mixed towers if supported).
   - Compare against flat `shared_big` and random policy.

**Gate 2 (Go/No-Go):**
- Full 11-faction shared `entity_set_v2` must **beat the previous flat `shared_big` on >= 8/11 factions** on fresh pristine seeds (both deterministic and sampled play) AND recover within **95% of specialist baselines** on average across all 11 factions—without standard-30 collapse.
- LOFO zero-shot must substantially beat naive/random transfer, proving the architecture genuinely reads tower/board semantics rather than memorizing faction IDs.
- *If Gate 2 fails*: inspect per-head agreement & attention weights; do NOT move to PPO until distillation cleanly beats flat `shared_big`.

---

### Phase 3 — Multi-Task PPO Fine-Tuning & Reward Alignment
**Files:**
- `ml/desktop/rl/train_ppo.py`
- `ml/desktop/rl/run_episode.mts`
- `src/systems/bots/brains/RLBrain.ts`

**Tasks:**
1. **Fix endless-vs-standard terminal reward contradiction**:
   - In endless mode, remove the `-1.0` death penalty past wave 30 (or use survival-progress rewards + truncation bootstrapping without punishing wave-35 survival worse than wave-30 win), so endless optimization stops fighting standard-30 play. Keep standard-30 win/loss terminal intact.
2. **Multi-faction + mixed-mode PPO** starting from the Gate-2 DAgger checkpoint:
   - Use the fixed stack: exact masked per-head KL (`--base-kl-coef` anchored to the DAgger checkpoint), per-`(faction, mode)` advantage normalization, symlog two-hot critic, decoupled actor/critic grad clipping, `--eval-require-fresh`, and `--checkpoint-evals`.
   - Include **Random maps** in the training map pool (`--map all,random,random`) so the model stops overfitting to the 8 fixed maps.
3. **Controlled comparison of two specialization strategies (only if pure-shared trails specialists on specific factions like Void/Infernal/Cypherpunk):**
   - Arm A: Pure single shared `entity_set_v2` policy across all 11 factions.
   - Arm B: Shared `entity_set_v2` + per-faction rank-8 LoRA adapters (fine-tuned with exact KL anchor + fresh standard-30 guardrail, merged into per-faction JSONs on export).

**Gate 3 (Go/No-Go):**
- Must improve over the Gate-2 DAgger init on fresh held-out seeds without regressing standard-30 avg wave or wins by more than noise on any faction.
- Compare against specialist baselines AND `Mechanical KL iter-10` on both deterministic and sampled play.

---

### Phase 4 — Final Promotion Gate & Ship Checklist
1. Mint a **brand-new untouched seed start** (append to `FRESH_SEED_STARTS` in `ml/desktop/rl/eval_protocol.py`; never reuse `50007`, `310007`, `420011`, or `750029`).
2. Run full matrix across all 11 factions:
   - Standard-30 deterministic + sampled (`T=0.7` and `T=1.0`, `repeats >= 2`)
   - Endless-60 deterministic + sampled
   - Random procedural maps (80 unique map seeds)
   - Paired 95% bootstrap CIs vs shipped `public/rl-policies/policy-*-s2.json`
3. Run feature-block ablation (`RL_ZERO_FEATURES`) to verify the new semantic features actually drive the gain.
4. Verify live browser / mobile performance & bundle size (`npm run build`), then update `CHANGELOG.md`, `ml/desktop/rl/README.md`, `ml/desktop/rl/GENERALIZATION_PLAN.md`, and `ml/desktop/rl/experiments/generalization/PHASE_REPORT.md` + regenerate `ml/desktop/rl/experiments/generalization/graphs/rl_progress_dashboard.html` via `scripts/build_rl_progress_dashboard.py`.

---

## 4. Non-Negotiable Rules for the Implementation Agent

- **Never do flat-to-pointer head replacement.** Always train `entity_set_v2` from scratch via multi-faction distillation/DAgger first.
- **Always rebuild `run_episode.bundle.mjs`** (`node ml/desktop/rl/build-runner.mjs`) after *any* TypeScript change before running Python training or eval.
- **Never evaluate only deterministic argmax** or reuse training/selection seeds for final reporting. Every gate needs fresh seeds, sampled play, standard-30, endless-60, and Random maps.
- **Inspect actual trained checkpoints**, not just restored `policy-best.json` (which silently reverts to start when guardrails reject).
- **Keep `npx tsc --noEmit`, Vitest, and `python3 ml/desktop/rl/test_rl.py` green at every phase boundary**, and commit working changes phase-by-phase.
- **Before starting Phase 1**, confirm the exact architecture choice (`d=128`, 2 attention layers, symlog two-hot critic, pure-TS runtime vs WASM) with the user in 2–3 sentences per `CLAUDE.md`.

---

## 5. Ready-to-Paste Prompt for the Implementation Agent

```text
Implement the `entity_set_v2` RL model redesign in `plan.md` to make our policy genuinely cross-faction generic and stronger across standard-30, endless-60, and Random maps.

Context to read first:
- plan.md
- ml/desktop/rl/policy.py
- ml/desktop/rl/env.py
- ml/desktop/rl/train_ppo.py
- ml/desktop/rl/distill_shared.py
- ml/desktop/rl/distill_structured.py
- ml/desktop/rl/eval_protocol.py
- src/systems/bots/brains/RLBrain.ts
- src/systems/bots/learning/RLActionContract.ts
- ml/desktop/rl/experiments/generalization/PHASE_REPORT.md (end sections from 2026-12-20/21)

Execute in strict gated phases — stop and report metrics at each gate before continuing:

Phase 0 (Semantic Features):
- Upgrade `towerDefinitionFeatures` -> `towerDefinitionFeaturesV2` (28 dims: remove duplicate aura; add splash, chain, armor/shield shred, DoT, econ/gold-on-hit, anti-air, expiry/decay, upgrade scaling, branch flag, damage type).
- Add structured state v9 where every placed tower carries its own `towerDefinitionFeaturesV2(t.towerId)` directly (fixing branch-transformed towers and arbitrary rosters) and zone tokens unify v1–v8 per-zone features.
- Keep TS <-> Python constants mirrored, rebuild `run_episode.bundle.mjs`, add unit tests, pass `npx tsc --noEmit`, Vitest, and `test_rl.py`.

Phase 1 (EntitySetActorCritic + TS Parity):
- Build `EntitySetActorCritic` (`arch="entity_set_v2"`) in `policy.py` and pure-TS inference in `RLBrain.ts`:
  - `d=128`, per-type encoders (global, 8 build, 32 placed towers, 12 zones, 8 frontier), 2-layer Pre-LN 4-head masked self-attention over active tokens only.
  - Decoupled critic reading pooled entity tokens + symlog two-hot distributional value head.
  - Pointer heads for buildTower/upgradeTarget/sellTarget/manageTarget, cross-attention query `[global, chosen_build_token] -> zone_tokens` for `buildZone`.
  - Support exact masked per-head KL (`_structured_kl_to_base`) and `soft_loss_full`.
- Gate 1: add permutation-equivariance test, Python<->TS parity fixture (<1e-4 diff), verify JS inference <2ms/decision and JSON <5MB.

Phase 2 (Multi-Faction Soft Distillation + DAgger + LOFO):
- Train `entity_set_v2` from scratch (NEVER head-swap from flat) using balanced per-faction sampling, cosine LR, and full 10-head soft targets across all 11 factions (standard-30 + endless-60 + Random maps).
- Add offline specialist-teacher relabeling and run 2 DAgger rounds on student rollouts.
- Run a Leave-One-Faction-Out (hold out 2 factions) zero-shot check to prove semantic generality.
- Gate 2: must beat flat `shared_big` on >=8/11 factions on fresh held-out seeds (deterministic + sampled) without standard-30 collapse before moving to PPO.

Phase 3 (Multi-Task PPO + Optional Merged LoRA):
- Align endless terminal reward so surviving past wave 30 isn't penalized worse than winning standard-30.
- Fine-tune with exact KL anchor, per-(faction, mode) advantage normalization, symlog critic, Random maps in training, fresh guardrail seeds (`--eval-require-fresh`), and `--checkpoint-evals`.
- If pure shared trails specialists on outlier factions (Void/Infernal/Cypherpunk), test rank-8 per-faction LoRA adapters merged into weights on export.

Phase 4 (Pristine Gate & Docs):
- Mint a brand-new unused seed start in `eval_protocol.py` (never reuse 50007/310007/420011/750029).
- Report paired 95% CIs on standard-30, endless-60, Random maps, deterministic + sampled play, and feature-zeroing ablation.
- Update CHANGELOG.md, ml/desktop/rl/README.md, GENERALIZATION_PLAN.md, PHASE_REPORT.md, and regenerate the dashboard via `scripts/build_rl_progress_dashboard.py`.

Confirm the Phase 1 architectural choices with me in 2–3 sentences before editing code.
```
