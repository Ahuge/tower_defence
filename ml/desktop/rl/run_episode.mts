/**
 * run_episode.mts — RL episode runner.
 *
 * Runs headless matches with RLBrain and writes the trajectory
 * JSONL + episode summary the Python trainer consumes. Faction-
 * parameterized via --faction (default arcane). All 12 fixed-roster
 * factions are supported (chaos/random have no fixed tower list).
 *
 * Usage:
 *   node --import tsx ml/desktop/rl/run_episode.mts \
 *     [--policy ml/desktop/rl/policy.json] \
 *     [--faction arcane|psionic] \
 *     [--episodes 8] [--difficulty hard|normal] \
 *     [--seeds 100,200,300 | --seed-base 1000] \
 *     [--out ml/desktop/rl/trajectories.jsonl] \
 *     [--summary ml/desktop/rl/summary.json] \
 *     [--placements ml/desktop/rl/placements.jsonl] \
 *     [--deterministic]
 *
 * --placements records every place/upgrade decision the brain
 * returns (same wrap-decide() pattern as eval_set.mts
 * wrapBrainForReplay) as JSONL: {episode, wave, kind, col, row,
 * tower, cost, gold_after, level?, branch?}. The cell recorded is
 * the cell in the returned decision — the cell HeadlessMatch
 * actually places on, not the scorer's internal top candidate.
 * (RLBrain only ever picks from ctx.candidateCells, which are
 * legal by construction, so applyDecision cannot reject one.)
 * rl_to_replay.py converts this file to replay-viewer format.
 *
 * No --policy means uniform-random actions (smoke tests). Seeds
 * default to random when neither --seeds nor --seed-base is given.
 * --seed-base N uses seeds N, N+1, ... (one per episode).
 */

await import('../../../src/headless/harness/jsdom-setup.ts');

const { runMatch } = await import('../../../src/headless/HeadlessMatch.ts');
const { RLBrain, RL_FACTION_TOWERS } = await import('../../../src/systems/bots/brains/RLBrain.ts');
import type { MapId } from '../../../src/data/Maps.ts';
import type { FactionId } from '../../../src/data/Factions.ts';

const STANDARD_MAPS: readonly MapId[] = [
  'plains', 'crossroads', 'fortress', 'serpentine',
  'islands', 'gauntlet', 'spiral', 'siege',
];

import { writeFileSync, appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { PlanTeacher } from './plan_teacher.mts';

const args = process.argv.slice(2);
const getArg = (name: string): string | null => {
  const idx = args.indexOf(`--${name}`);
  return idx >= 0 && args[idx + 1] ? args[idx + 1] : null;
};

const POLICY = getArg('policy') ?? undefined;
const FACTION = getArg('faction') ?? 'arcane';
const MAP_ARG = getArg('map') ?? 'plains';
// --map-sample: draw each episode's map uniformly from the --map list
// (repeat an id to weight it) instead of cycling it. Cycling restarts at
// the first map in every worker, so a long weighted list would never
// reach its tail.
const MAP_SAMPLE = args.includes('--map-sample');
// Waves per match (RL_WAVE_COUNT, default 20 = the scored match length).
const WAVE_COUNT = parseInt(process.env.RL_WAVE_COUNT ?? '20', 10);
// Match mode: standard (fixed wave count) or endless (generated scaling
// waves until death, capped at MAX_WAVES for training/eval).
const MATCH_MODE = (getArg('match-mode') ?? process.env.RL_MATCH_MODE ?? 'standard') as 'standard' | 'endless';
const MAX_WAVES = parseInt(getArg('max-waves') ?? process.env.RL_MAX_WAVES ?? '60', 10);
const EPISODES = parseInt(getArg('episodes') ?? '8', 10);
const DIFFICULTY = (getArg('difficulty') ?? 'hard') as 'hard' | 'normal';
const OUT = getArg('out') ?? 'ml/desktop/rl/trajectories.jsonl';
const SUMMARY = getArg('summary') ?? 'ml/desktop/rl/summary.json';
const PLACEMENTS = getArg('placements') ?? undefined;
const DETERMINISTIC = args.includes('--deterministic');
const PLANNING_CELLS = process.env.RL_PLANNING_CELLS === '1';
// DAgger labelling: --policy plays, --teacher labels every visited state
// (heads / mask / soft / value in the output are the teacher's).
const TEACHER = getArg('teacher') ?? undefined;
// Plan labelling: --plan <json> holds one build plan ({genome}); it labels
// every decision, and with --plan-acts it plays the match too.
const PLAN = getArg('plan') ?? undefined;
const PLAN_ACTS = args.includes('--plan-acts');
// Record states in this schema-2 layout instead of the acting policy's own.
const RECORD_STATE_VERSION = getArg('record-state-version') !== null
  ? parseInt(getArg('record-state-version')!, 10) as 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9
  : undefined;
// Record per-head masked teacher distributions for soft distillation.
const RECORD_SOFT = args.includes('--soft-targets')
  || process.env.RL_SOFT_TARGETS === '1';
// 2 = the 17-dim state all existing policies use; 3 = 22-dim
// (adds spatial aggregates); 4 = 46-dim (adds per-zone tower & coverage);
// 5 = 58-dim (adds per-zone mazing potential); 6 = 70-dim (adds per-zone
// post-placement Total Army Exposure gain).
// Must match --state-version in train_ppo.py.
const STATE_VERSION = parseInt(getArg('state-version') ?? '2', 10) as 2 | 3 | 4 | 5 | 6 | 7 | 8;

// Reward shaping overrides for sweeps (env vars, defaults = originals).
const REWARD_WAVE = parseFloat(process.env.RL_REWARD_WAVE ?? '0.1');
const REWARD_WAVE_LATE = parseFloat(process.env.RL_REWARD_WAVE_LATE ?? String(REWARD_WAVE));
const REWARD_LATE_FROM = parseInt(process.env.RL_REWARD_LATE_FROM ?? '20', 10);
// Endless terminal reward. Default (unset): +1 only at the wave cap, else -1,
// so dying on wave 45 is punished like dying on wave 12 while a standard
// match pays +1 for clearing wave 30. Set to a wave count (e.g. 30) to pay
// +1 for getting past that wave and -1 for dying before, as standard does.
const ENDLESS_WIN_WAVE = parseInt(process.env.RL_ENDLESS_WIN_WAVE ?? '0', 10);
// Scale on the terminal +1/-1 (both modes).
const REWARD_TERMINAL = parseFloat(process.env.RL_REWARD_TERMINAL ?? '1');
// Schema-2 state layout for policy-less runs (a policy's own version wins).
const STRUCTURED_STATE_VERSION = parseInt(process.env.RL_STRUCTURED_STATE_VERSION ?? '1', 10) as 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9;
const REWARD_GOLD_COEF = parseFloat(process.env.RL_REWARD_GOLD_COEF ?? '0.002');
const REWARD_GOLD_CAP = parseFloat(process.env.RL_REWARD_GOLD_CAP ?? '0.2');
const REWARD_LIFE_PENALTY = parseFloat(process.env.RL_REWARD_LIFE_PENALTY ?? '0.5');
const REWARD_BUILD_COEF = parseFloat(process.env.RL_REWARD_BUILD_COEF ?? '0.002');
const REWARD_MAZE_COEF = parseFloat(process.env.RL_REWARD_MAZE_COEF ?? '0.04');
const REWARD_EXPOSURE_COEF = parseFloat(process.env.RL_REWARD_EXPOSURE_COEF ?? '0.005');
const REWARD_AURA_COEF = parseFloat(process.env.RL_REWARD_AURA_COEF ?? '0');
const REWARD_COVERAGE_COEF = parseFloat(process.env.RL_REWARD_COVERAGE_COEF ?? '0');
// Schema-2: comma-separated action kinds to mask off (e.g. "sell").
// Sampled-play decoding (eval only): softmax temperature, and an optional
// private policy-RNG seed (offset by episode index) so sampling does not
// share the game's seeded RNG.
const TEMPERATURE = parseFloat(process.env.RL_TEMPERATURE ?? '1');
const POLICY_SEED = process.env.RL_POLICY_SEED !== undefined
  ? parseInt(process.env.RL_POLICY_SEED, 10) : undefined;
// Unset means "use the policy's own play.disabledKinds" (exported live
// policies usually disable sell). Set RL_DISABLED_KINDS='' to force none,
// or a comma list to override.
const DISABLED_KINDS_ENV = process.env.RL_DISABLED_KINDS;
const DISABLED_KINDS_OVERRIDE = DISABLED_KINDS_ENV === undefined
  ? undefined
  : DISABLED_KINDS_ENV.split(',').map(k => k.trim()).filter(Boolean) as any[];
const DISABLED_KINDS = DISABLED_KINDS_OVERRIDE ?? [];

if (!(FACTION in RL_FACTION_TOWERS)) {
  console.error(`--faction must be one of ${Object.keys(RL_FACTION_TOWERS).join(', ')}, got ${FACTION}`);
  process.exit(1);
}

if (DIFFICULTY !== 'hard' && DIFFICULTY !== 'normal') {
  console.error(`--difficulty must be hard|normal, got ${DIFFICULTY}`);
  process.exit(1);
}
if (MATCH_MODE !== 'standard' && MATCH_MODE !== 'endless') {
  console.error(`--match-mode must be standard|endless, got ${MATCH_MODE}`);
  process.exit(1);
}
if (MATCH_MODE === 'endless' && (!Number.isFinite(MAX_WAVES) || MAX_WAVES < 1)) {
  console.error(`--max-waves must be >= 1 for endless, got ${MAX_WAVES}`);
  process.exit(1);
}
if (!Number.isFinite(EPISODES) || EPISODES < 1) {
  console.error(`--episodes must be >= 1, got ${getArg('episodes')}`);
  process.exit(1);
}

function resolveSeeds(): number[] {
  const seedsArg = getArg('seeds');
  if (seedsArg) {
    const seeds = seedsArg.split(',').map(s => parseInt(s.trim(), 10));
    if (seeds.some(s => !Number.isFinite(s))) {
      console.error(`--seeds must be a comma-separated list of integers, got ${seedsArg}`);
      process.exit(1);
    }
    return seeds;
  }
  const baseArg = getArg('seed-base');
  if (baseArg) {
    const base = parseInt(baseArg, 10);
    if (!Number.isFinite(base)) {
      console.error(`--seed-base must be an integer, got ${baseArg}`);
      process.exit(1);
    }
    return Array.from({ length: EPISODES }, (_, i) => base + i);
  }
  return Array.from({ length: EPISODES }, () => Math.floor(Math.random() * 100000));
}

interface PlacementRecord {
  episode: number;
  wave: number;
  kind: 'place' | 'upgrade';
  col: number;
  row: number;
  tower: string;
  cost?: number;
  gold_after?: number;
  level?: number;
  branch?: string | null;
}

/**
 * Wrap a brain's decide() to record every place/upgrade decision
 * it returns — same pattern as eval_set.mts wrapBrainForReplay.
 * The recorded cell is the cell in the returned decision, i.e.
 * the cell HeadlessMatch places the tower on. gold_after is the
 * decision-time budget minus the decision's cost (exactly what
 * HeadlessMatch spends via economy.spend).
 */
function wrapBrainForPlacements(
  brain: { decide: (ctx: any) => any },
  episode: number,
  outPath: string,
): void {
  const origDecide = brain.decide.bind(brain);
  brain.decide = (ctx: any) => {
    const d = origDecide(ctx);
    if (!d || d.kind === 'skip' || d.kind === 'send' || d.kind === 'frontier' || d.kind === 'frontierManage' || d.kind === 'sell') {
      return d;
    }
    // HeadlessMatch mid-wave decide() calls (betweenWaves === false) only
    // apply 'upgrade' and 'sell'; a mid-wave 'place' decision is ignored.
    if (!ctx.betweenWaves && d.kind === 'place') {
      return d;
    }
    let rec: PlacementRecord | null = null;
    if (d.kind === 'place' && d.type) {
      rec = {
        episode,
        wave: ctx.wave,
        kind: 'place',
        col: d.col,
        row: d.row,
        tower: d.type.id,
        cost: d.type.cost,
        gold_after: ctx.budget - d.type.cost,
      };
    } else if (d.kind === 'upgrade') {
      const existing = ctx.placedTowers?.find((t: any) => t.col === d.col && t.row === d.row);
      const cost = d.branch ? existing?.branchUpgradeCosts?.[d.branch] : existing?.upgradeCost;
      rec = {
        episode,
        wave: ctx.wave,
        kind: 'upgrade',
        col: d.col,
        row: d.row,
        tower: existing?.towerId ?? 'unknown',
        cost,
        gold_after: typeof cost === 'number' ? ctx.budget - cost : undefined,
        level: (existing?.level ?? 0) + 1,
        branch: d.branch ?? null,
      };
    }
    if (rec) appendFileSync(outPath, JSON.stringify(rec) + '\n');
    return d;
  };
}

const round6 = (v: number): number => Math.round(v * 1e6) / 1e6;

function resolveMaps(nEpisodes: number): MapId[] {
  const raw = MAP_ARG.trim();
  const list: MapId[] = raw === 'all'
    ? [...STANDARD_MAPS]
    : raw.split(',').map(m => m.trim() as MapId).filter(Boolean);
  if (list.length === 0) return Array.from({ length: nEpisodes }, () => 'plains' as MapId);
  if (MAP_SAMPLE) {
    return Array.from({ length: nEpisodes }, () => list[Math.floor(Math.random() * list.length)]);
  }
  return Array.from({ length: nEpisodes }, (_, i) => list[i % list.length]);
}

interface EpisodeSummary {
  episode: number;
  mapId: MapId;
  faction: string;
  matchMode: 'standard' | 'endless';
  total_reward: number;
  waveReached: number;
  won: boolean;
  capReached: boolean;
  steps: number;
  /** Schema-2 only: sampled actions the env could not execute. */
  downgradedActions?: number;
}

async function main(): Promise<void> {
  const seeds = resolveSeeds();
  const episodes = Math.min(EPISODES, seeds.length);
  if (seeds.length < EPISODES) {
    console.warn(
      `--seeds gave ${seeds.length} seeds but --episodes is ${EPISODES}; running ${episodes} episodes.`,
    );
  }

  mkdirSync(dirname(OUT), { recursive: true });
  mkdirSync(dirname(SUMMARY), { recursive: true });
  // Fresh run: truncate the trajectory file up front, then append
  // per episode so a crash mid-run keeps what finished.
  writeFileSync(OUT, '');
  if (PLACEMENTS) {
    mkdirSync(dirname(PLACEMENTS), { recursive: true });
    writeFileSync(PLACEMENTS, '');
  }

  const maps = resolveMaps(episodes);
  console.log(
    `RL run: ${episodes} episode(s), ${FACTION}/${DIFFICULTY}, mode=${MATCH_MODE}, ` +
    `map=${MAP_ARG}, policy=${POLICY ?? 'random'}, deterministic=${DETERMINISTIC}` +
    (MATCH_MODE === 'endless' ? `, maxWaves=${MAX_WAVES}` : ''),
  );

  const summaries: EpisodeSummary[] = [];
  let wins = 0;

  for (let ep = 0; ep < episodes; ep++) {
    const seed = seeds[ep];
    const mapId = maps[ep];
    const brain = new RLBrain({
      faction: FACTION,
      policyPath: POLICY,
      deterministic: DETERMINISTIC,
      planningCells: PLANNING_CELLS,
      recordTrajectory: true,
      recordSoftTargets: RECORD_SOFT,
      teacherPolicyPath: TEACHER,
      ...(PLAN ? { scripted: new PlanTeacher(
        JSON.parse(readFileSync(PLAN, 'utf8')).genome, FACTION, PLAN_ACTS) } : {}),
      recordStateVersion: RECORD_STATE_VERSION,
      stateVersion: STATE_VERSION,
      rewardWave: REWARD_WAVE,
      rewardWaveLate: REWARD_WAVE_LATE,
      rewardLateFrom: REWARD_LATE_FROM,
      structuredStateVersion: STRUCTURED_STATE_VERSION,
      rewardGoldCoef: REWARD_GOLD_COEF,
      rewardGoldCap: REWARD_GOLD_CAP,
      rewardLifePenalty: REWARD_LIFE_PENALTY,
      rewardBuildCoef: REWARD_BUILD_COEF,
      rewardMazeCoef: REWARD_MAZE_COEF,
      rewardExposureCoef: REWARD_EXPOSURE_COEF,
      rewardAuraCoef: REWARD_AURA_COEF,
      rewardCoverageCoef: REWARD_COVERAGE_COEF,
      // Only pass disabledKinds when the env explicitly overrides;
      // otherwise RLBrain falls back to policy.play.disabledKinds.
      ...(DISABLED_KINDS_OVERRIDE !== undefined
        ? { disabledKinds: DISABLED_KINDS }
        : {}),
      temperature: TEMPERATURE,
      policySeed: POLICY_SEED === undefined ? undefined : POLICY_SEED + ep,
    });
    if (PLACEMENTS) wrapBrainForPlacements(brain, ep, PLACEMENTS);
    const result = await runMatch(
      {
        faction: FACTION as FactionId,
        difficulty: DIFFICULTY,
        mapId,
        // brainId is unused when a brain override is supplied, but
        // MatchConfig requires it.
        brainId: `rl-${FACTION}`,
        matchMode: MATCH_MODE,
        ...(MATCH_MODE === 'endless'
          ? { maxWaves: MAX_WAVES }
          : { waveCount: WAVE_COUNT }),
        // Survival-length matches need more sim time than the 30 min default.
        maxSimMs: MATCH_MODE === 'endless'
          ? (process.env.RL_MAX_SIM_MS !== undefined
            ? parseInt(process.env.RL_MAX_SIM_MS, 10)
            : 12 * 60 * 60 * 1000)
          : (WAVE_COUNT > 20 ? 6 * 60 * 60 * 1000 : undefined),
        seed,
      },
      brain,
    );

    // Endless has no win condition: reaching the safety cap is a
    // successful truncation; dying before it is a loss. A bare
    // `outcome === 'timeout'` is NOT enough: it also covers a
    // maxSimMs wall-clock timeout mid-wave, which is a truncated
    // survival episode rather than a cap-hit win.
    const hitCap = MATCH_MODE === 'endless' && result.capReached === true;
    const simTimedOut = result.outcome === 'timeout' && !hitCap;
    const won = MATCH_MODE === 'endless' ? hitCap : result.outcome === 'win';
    // Only time/wave-limit endings are truncations. An ordinary death
    // (outcome 'loss') is a true terminal with zero bootstrap. For
    // standard mode a wall-clock timeout is also a survival truncation.
    const truncated = hitCap || simTimedOut;
    const reportedWave = MATCH_MODE === 'endless'
      ? Math.min(result.waveReached, MAX_WAVES)
      : result.waveReached;
    if (won) wins++;
    // Terminal +1/-1 on the last step, mark it done. Truncated endless
    // episodes (cap reached OR sim-time limit) bootstrap the value of
    // the next state so GAE doesn't learn "survival = absorbing zero".
    const goodEnd = MATCH_MODE === 'endless' && ENDLESS_WIN_WAVE > 0
      ? result.waveReached > ENDLESS_WIN_WAVE || hitCap : won;
    brain.finalize(won, {
      terminalReward: goodEnd ? REWARD_TERMINAL : -REWARD_TERMINAL,
      truncated,
      bootstrapValue: truncated
        ? brain.getTrajectory().at(-1)?.value : undefined,
    });

    const steps = brain.getTrajectory();
    let totalReward = 0;
    // Batch the whole episode into one append. A synchronous append per
    // step is ~60 syscalls/episode; on a slow filesystem (WSL /mnt/d)
    // that was ~0.4 s/episode of blocked I/O. One write per episode
    // keeps the crash-resilience (finished episodes are on disk).
    const lines: string[] = [];
    for (const s of steps) {
      totalReward += s.reward;
      lines.push(
        JSON.stringify({
          episode: ep,
          step: s.step,
          ...(s.wave !== undefined ? { wave: s.wave } : {}),
          state: s.state.map(round6),
          action: s.action,
          logprob: round6(s.logprob),
          value: round6(s.value),
          reward: round6(s.reward),
          mask: s.mask,
          done: s.done,
          ...(s.truncated ? { truncated: true } : {}),
          ...(s.bootstrap_value !== undefined
            ? { bootstrap_value: round6(s.bootstrap_value) } : {}),
          ...(s.structuredHeads ? { heads: s.structuredHeads } : {}),
          ...(s.cellFeatures ? { cellFeatures: s.cellFeatures.map(round6) } : {}),
          ...(s.soft
            ? {
                soft: {
                  kind: s.soft.kind.map(round6),
                  buildTower: s.soft.buildTower.map(round6),
                  buildZone: s.soft.buildZone.map(r => r.map(round6)),
                  upgradeTarget: s.soft.upgradeTarget.map(round6),
                  branch: s.soft.branch.map(r => r.map(round6)),
                  sellTarget: s.soft.sellTarget.map(round6),
                  send: s.soft.send.map(round6),
                  frontierBuy: s.soft.frontierBuy.map(round6),
                  manageTarget: s.soft.manageTarget.map(round6),
                  manageAction: s.soft.manageAction.map(r => r.map(round6)),
                  ...(s.soft.cell ? { cell: s.soft.cell.map(round6) } : {}),
                  ...(s.soft.buildZoneMasks
                    ? { buildZoneMasks: s.soft.buildZoneMasks }
                    : {}),
                  ...(s.soft.branchMasks
                    ? { branchMasks: s.soft.branchMasks }
                    : {}),
                  ...(s.soft.manageActionMasks
                    ? { manageActionMasks: s.soft.manageActionMasks }
                    : {}),
                },
              }
            : {}),
        }) + '\n',
      );
    }
    appendFileSync(OUT, lines.join(''));
    totalReward = round6(totalReward);

    summaries.push({
      episode: ep,
      mapId,
      faction: FACTION,
      matchMode: MATCH_MODE,
      total_reward: totalReward,
      waveReached: reportedWave,
      livesRemaining: result.livesRemaining,
      outcome: result.outcome,
      won,
      capReached: hitCap,
      steps: steps.length,
      ...(brain.getTrajectory()[0]?.structuredHeads
        ? { downgradedActions: brain.getStructuredStats().downgraded }
        : {}),
    });
    const waveDenom = MATCH_MODE === 'endless' ? MAX_WAVES : WAVE_COUNT;
    console.log(
      `  ep ${ep} [${mapId}] seed=${seed}: ${won ? 'WON' : result.outcome} ` +
      `wave ${reportedWave}/${waveDenom}, lives=${result.livesRemaining}, ` +
      `steps=${steps.length}, total_reward=${totalReward.toFixed(3)}`,
    );
  }

  const avgWave = summaries.reduce((s, e) => s + e.waveReached, 0) / summaries.length;
  const avgReward = summaries.reduce((s, e) => s + e.total_reward, 0) / summaries.length;
  const avgSteps = summaries.reduce((s, e) => s + e.steps, 0) / summaries.length;

  writeFileSync(SUMMARY, JSON.stringify({
    matchMode: MATCH_MODE,
    maxWaves: MATCH_MODE === 'endless' ? MAX_WAVES : WAVE_COUNT,
    episodes: summaries,
  }, null, 2));

  console.log(`\n=== Aggregate (${episodes} episodes) ===`);
  if (MATCH_MODE === 'endless') {
    console.log(`cap reached: ${wins}/${episodes} (${((wins / episodes) * 100).toFixed(1)}%)`);
  } else {
    console.log(`win rate: ${wins}/${episodes} (${((wins / episodes) * 100).toFixed(1)}%)`);
  }
  console.log(`avg wave reached: ${avgWave.toFixed(1)}`);
  console.log(`avg total reward: ${avgReward.toFixed(3)}`);
  console.log(`avg steps/episode: ${avgSteps.toFixed(1)}`);
  console.log(`trajectories: ${OUT}`);
  console.log(`summary: ${SUMMARY}`);
  if (PLACEMENTS) console.log(`placements: ${PLACEMENTS}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
