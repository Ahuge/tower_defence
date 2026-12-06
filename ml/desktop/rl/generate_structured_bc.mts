/**
 * generate_structured_bc.mts — distillation data for schema-2 policies.
 *
 * A legacy (schema-1, flat-action) RL policy plays headless matches. At
 * every between-waves decision we record, in the schema-2 contract:
 *   - the structured state (RL_STRUCTURED_STATE_DIM)
 *   - the per-head masks (flat, RL_HEAD_NAMES order), with sell masked
 *     off (the teacher has no sell action) and send masked outside Versus
 *   - the teacher's ARGMAX action mapped onto the structured heads
 *     (build tower/zone, wait, or upgrade of the cheapest upgradable
 *     tower on its linear path), even when the teacher is sampling — so
 *     stochastic episodes widen state coverage while the label is always
 *     what the deterministic teacher would play
 *   - the teacher's shaped reward and done flag (for critic pretraining)
 *   - `soft`: the teacher's FULL action distribution on the structured
 *     heads (kind probs, tower marginal given build, zone conditional
 *     per tower, plus the upgrade target/branch), for soft-target
 *     distillation. Hard argmax labels collapse the student to a
 *     near-deterministic policy and lose the teacher's sampled-play
 *     advantage (Arcane 75% argmax vs 83% sampled).
 *
 * The legacy action space maps 1:1 onto the schema-2 build/upgrade/wait
 * heads, and both executors share pickCellInZone, so a student that
 * reproduces these labels plays the same game as the teacher.
 *
 * Usage:
 *   node --import tsx ml/desktop/rl/generate_structured_bc.mts \
 *     --teacher ml/desktop/rl/policy-v7-arcane-multimap.json \
 *     --faction arcane --map all --seeds 50000,50001 [--stochastic] \
 *     --out ml/desktop/rl/sbc-arcane-part0.jsonl
 *
 * Reward coefficients come from the same RL_REWARD_* env vars as
 * run_episode.mts.
 */

await import('../../../src/headless/harness/jsdom-setup.ts');

const { runMatch } = await import('../../../src/headless/HeadlessMatch.ts');
const {
  RLBrain, RL_FACTION_TOWERS, extractStructuredState,
} = await import('../../../src/systems/bots/brains/RLBrain.ts');
const {
  RL_ACTION_KINDS, RL_HEAD_NAMES, RL_HEAD_SIZES, computeStructuredActionMasks, computeBranchMask,
  encodeStructuredAction, flattenStructuredMasks, orderedPlacedTowers, upgradeChoices,
} = await import('../../../src/systems/bots/learning/RLActionContract.ts');
import type { MapId } from '../../../src/data/Maps.ts';
import type { FactionId } from '../../../src/data/Factions.ts';
import { writeFileSync, appendFileSync } from 'node:fs';

const STANDARD_MAPS: readonly MapId[] = [
  'crossroads', 'fortress', 'gauntlet', 'islands',
  'plains', 'serpentine', 'siege', 'spiral',
];

const args = process.argv.slice(2);
const getArg = (name: string): string | null => {
  const idx = args.indexOf(`--${name}`);
  return idx >= 0 && args[idx + 1] ? args[idx + 1] : null;
};
const TEACHER = getArg('teacher');
const FACTION = getArg('faction') ?? 'arcane';
const MAP_ARG = getArg('map') ?? 'all';
const DIFFICULTY = (getArg('difficulty') ?? 'hard') as 'hard' | 'normal';
const SEEDS = (getArg('seeds') ?? '').split(',').filter(Boolean).map(s => parseInt(s, 10));
const MAP_OFFSET = parseInt(getArg('map-offset') ?? '0', 10);
const STOCHASTIC = args.includes('--stochastic');
const OUT = getArg('out');
if (!TEACHER || !OUT || SEEDS.length === 0 || SEEDS.some(s => !Number.isFinite(s))) {
  console.error('usage: --teacher <legacy policy.json> --seeds a,b,c --out <file> [--faction f] [--map all] [--stochastic]');
  process.exit(1);
}
const towerIds = RL_FACTION_TOWERS[FACTION];
if (!towerIds) {
  console.error(`unknown faction ${FACTION}`);
  process.exit(1);
}
const env = (k: string, d: string) => parseFloat(process.env[k] ?? d);

const maps: MapId[] = MAP_ARG === 'all'
  ? [...STANDARD_MAPS]
  : MAP_ARG.split(',').map(m => m.trim() as MapId);

const KIND = (k: string) => RL_ACTION_KINDS.indexOf(k as never);
const SELL = KIND('sell');
const SEND = KIND('send');

/** Same rule as RLBrain.cheapestUpgradable (the legacy upgrade target). */
function cheapestUpgradable(ctx: any): any | null {
  let best: any = null;
  for (const t of ctx.placedTowers) {
    if (t.upgradeCost <= 0 || t.upgradeCost > ctx.budget) continue;
    if (!best || t.upgradeCost < best.upgradeCost ||
      (t.upgradeCost === best.upgradeCost && t.level < best.level)) best = t;
  }
  return best;
}

interface Rec {
  episode: number; mapId: string; seed: number; wave: number;
  state: number[]; heads: number[]; mask: number[];
  reward: number; done: boolean; won?: boolean;
  soft: SoftTarget;
}

interface SoftTarget {
  kind: number[];
  tower: number[];
  /** zone[t] = q(zone | tower t); all-zero rows for towers with no mass. */
  zone: number[][];
  upgradeSlot: number;
  branchSlot: number;
}

writeFileSync(OUT, '');
let wins = 0;
const round6 = (v: number) => Math.round(v * 1e6) / 1e6;

for (let ep = 0; ep < SEEDS.length; ep++) {
  const seed = SEEDS[ep];
  const mapId = maps[(ep + MAP_OFFSET) % maps.length];
  const brain = new RLBrain({
    faction: FACTION,
    policyPath: TEACHER,
    deterministic: !STOCHASTIC,
    recordTrajectory: true,
    rewardWave: env('RL_REWARD_WAVE', '0.1'),
    rewardGoldCoef: env('RL_REWARD_GOLD_COEF', '0.002'),
    rewardGoldCap: env('RL_REWARD_GOLD_CAP', '0.2'),
    rewardLifePenalty: env('RL_REWARD_LIFE_PENALTY', '0.5'),
    rewardBuildCoef: env('RL_REWARD_BUILD_COEF', '0.002'),
    rewardMazeCoef: env('RL_REWARD_MAZE_COEF', '0.04'),
    rewardExposureCoef: env('RL_REWARD_EXPOSURE_COEF', '0.005'),
    rewardAuraCoef: env('RL_REWARD_AURA_COEF', '0'),
    rewardCoverageCoef: env('RL_REWARD_COVERAGE_COEF', '0'),
  });

  const recs: Rec[] = [];
  const origDecide = brain.decide.bind(brain);
  brain.decide = (ctx: any) => {
    if (!ctx.betweenWaves) return origDecide(ctx);

    const state = extractStructuredState(ctx, towerIds);
    const masks = computeStructuredActionMasks(ctx, towerIds);
    if (!ctx.versus) masks.send.fill(0);
    masks.kind[SEND] = masks.send.some((v: number) => v === 1) ? 1 : 0;
    masks.sellTarget.fill(0);
    masks.kind[SELL] = 0;

    // Teacher argmax over its flat action space (builds, save, upgrade).
    const rank = brain.rankActions(ctx);
    // Full teacher distribution on the structured heads.
    const nT = RL_HEAD_SIZES.buildTower, nZ = RL_HEAD_SIZES.buildZone;
    const kindP = new Array<number>(RL_ACTION_KINDS.length).fill(0);
    const towerP = new Array<number>(nT).fill(0);
    const zoneP = Array.from({ length: nT }, () => new Array<number>(nZ).fill(0));
    for (const b of rank.builds) {
      const t = towerIds.indexOf(b.towerId);
      if (t < 0 || b.prob <= 0) continue;
      if (masks.buildTower[t] !== 1 || masks.buildZone[b.zone] !== 1) {
        if (b.prob > 1e-4) throw new Error(`teacher build ${b.towerId}/${b.zone} p=${b.prob} illegal for student`);
        continue;
      }
      towerP[t] += b.prob;
      zoneP[t][b.zone] += b.prob;
    }
    const buildMass = towerP.reduce((a, v) => a + v, 0);
    kindP[KIND('build')] = buildMass;
    kindP[KIND('wait')] = rank.saveProb;
    const upTarget = rank.upgradeProb > 0 ? cheapestUpgradable(ctx) : null;
    let upgradeSlot = -1, branchSlot = -1;
    if (upTarget) {
      upgradeSlot = orderedPlacedTowers(ctx).indexOf(upTarget);
      branchSlot = upgradeChoices(upTarget).findIndex((c: any) => c.branchId === null);
      if (upgradeSlot >= 0 && branchSlot >= 0 && masks.kind[KIND('upgrade')] === 1) {
        kindP[KIND('upgrade')] = rank.upgradeProb;
        masks.branch = computeBranchMask(ctx, upgradeSlot);
      } else {
        upgradeSlot = branchSlot = -1;
      }
    }
    const kindMass = kindP.reduce((a, v) => a + v, 0);
    if (!(kindMass > 0)) throw new Error('teacher distribution has no legal mass');
    for (let k = 0; k < kindP.length; k++) kindP[k] /= kindMass;
    for (let t = 0; t < nT; t++) {
      if (towerP[t] > 0) for (let z = 0; z < nZ; z++) zoneP[t][z] /= towerP[t];
      towerP[t] = buildMass > 0 ? towerP[t] / buildMass : 0;
    }
    const soft: SoftTarget = {
      kind: kindP.map(round6), tower: towerP.map(round6),
      zone: zoneP.map(r => r.map(round6)), upgradeSlot, branchSlot,
    };

    let label: any = { kind: 'wait' };
    let best = rank.saveProb;
    const top = rank.builds[0];
    if (top && top.prob > best) {
      best = top.prob;
      label = { kind: 'build', towerSlot: towerIds.indexOf(top.towerId), zone: top.zone };
    }
    if (rank.upgradeProb > best) {
      const target = cheapestUpgradable(ctx);
      if (target) {
        const slot = orderedPlacedTowers(ctx).indexOf(target);
        const branchSlot = upgradeChoices(target).findIndex((c: any) => c.branchId === null);
        if (slot < 0 || branchSlot < 0) throw new Error('teacher upgrade target not encodable');
        label = { kind: 'upgrade', targetSlot: slot, branchSlot };
        masks.branch = computeBranchMask(ctx, slot);
      }
    }
    const heads = encodeStructuredAction(label);
    // Every label must be legal under the student's masks.
    const flat = flattenStructuredMasks(masks);
    let off = 0;
    for (let h = 0; h < RL_HEAD_NAMES.length; h++) {
      const size = (masks as any)[RL_HEAD_NAMES[h]].length;
      if (heads[h] >= 0 && flat[off + heads[h]] !== 1) {
        throw new Error(`label ${JSON.stringify(label)} illegal on head ${RL_HEAD_NAMES[h]}`);
      }
      off += size;
    }

    const decision = origDecide(ctx);
    recs.push({
      episode: ep, mapId, seed, wave: ctx.wave ?? 0,
      state: state.map(round6), heads, mask: flat, reward: 0, done: false, soft,
    });
    return decision;
  };

  const result = await runMatch({
    faction: FACTION as FactionId,
    difficulty: DIFFICULTY,
    mapId,
    brainId: `rl-${FACTION}`,
    matchMode: 'standard',
    waveCount: 20,
    seed,
  }, brain);
  const won = result.outcome === 'win';
  if (won) wins++;
  brain.finalize(won);
  const traj = brain.getTrajectory();
  if (traj.length !== recs.length) {
    throw new Error(`trajectory/record mismatch: ${traj.length} vs ${recs.length}`);
  }
  for (let i = 0; i < recs.length; i++) {
    recs[i].reward = round6(traj[i].reward);
    recs[i].done = traj[i].done;
    recs[i].won = won;
  }
  appendFileSync(OUT, recs.map(r => JSON.stringify(r)).join('\n') + '\n');
  console.log(`ep ${ep} [${mapId}] seed=${seed}: ${won ? 'WON' : 'lost'} wave ${result.waveReached} steps=${recs.length}`);
}
console.log(`teacher wins ${wins}/${SEEDS.length}`);
