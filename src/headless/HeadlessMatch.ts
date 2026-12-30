/**
 * HeadlessMatch — runs one full game-match in-process, no Phaser
 * rendering, no UI. Drives the same system layer GameScene drives
 * (via `BoardSim`, which the live VS CPU opponent also runs on) but
 * replaces the scene with a stub and the human player with a BotBrain.
 *
 * The "player" is a `BotBrain` instance (defaults to BalancedBrain).
 * Each between-waves tick the brain picks a place/upgrade/sell/skip
 * and the match applies it; once the brain skips, the next wave
 * fires immediately so match sim runs as fast as the CPU allows.
 *
 * Scope: standard + endless modes only for v1. Circle Co-op /
 * Versus / Hero Defense need extra setup (opponent sim, arena,
 * shared-economy routing) and are intentionally deferred.
 */
import { MAPS } from '../data/Maps';
import { generateRandomMap } from '../data/MapGenerator';
import { DIFFICULTIES } from '../data/Difficulty';
import { FACTIONS } from '../data/Factions';
import { getWavesForMode, generateEndlessWaves } from '../data/WaveDefinitions';
import { getTowerType } from '../data/TowerTypes';
import { BoardSim } from '../systems/board/BoardSim';
import { BotBrain, BotContext } from '../systems/bots/BotBrain';
import { BRAIN_REGISTRY } from '../systems/bots/BotBrain';
// Side-effect imports so trait handlers and brain factories
// register themselves — same pattern `main.ts` uses in the real
// game boot. Without the brain side-effects BRAIN_REGISTRY is
// empty when the match runner looks up the id.
import '../systems/traits/TowerTraitHandlers';
import '../systems/traits/CreepTraitHandlers';
import '../systems/bots/brains/BalancedBrain';
import '../systems/bots/brains/RushBrain';
import '../systems/bots/brains/SynergyBrain';
import '../systems/bots/brains/NatureBrain';
import '../systems/bots/brains/GreedyBrain';
import '../systems/bots/brains/UltimateBrain';
import '../systems/bots/brains/EconBrain';
import '../systems/bots/brains/AOEFocusBrain';
import { MatchConfig, MatchResult } from './types';
import { seedRng } from '../systems/Rng';

/** Optional observers for tooling (timelapse recorders etc.). Called
 *  synchronously with live objects; must not mutate the sim. */
export interface MatchHooks {
  onFrame?: (frame: {
    simTime: number; wave: number; lives: number; gold: number; betweenWaves: boolean;
    towers: readonly any[]; creeps: readonly any[];
  }) => void;
}

export async function runMatch(
  config: MatchConfig,
  brainOverride?: BotBrain | null,
  hooks?: MatchHooks,
): Promise<MatchResult> {
  const wallStart = Date.now();
  const stepMs = config.stepMs ?? 32;
  const maxSimMs = config.maxSimMs ?? 30 * 60 * 1000;
  const maxWaves = config.maxWaves ?? 60;

  try {
    return await runMatchInner(config, wallStart, stepMs, maxSimMs, maxWaves, brainOverride ?? null, hooks);
  } catch (err) {
    return {
      config,
      outcome: 'error',
      capReached: false,
      waveReached: 0,
      livesRemaining: 0,
      goldEarned: 0,
      goldSpent: 0,
      creepsKilled: 0,
      towersBuilt: 0,
      simTimeMs: 0,
      wallTimeMs: Date.now() - wallStart,
      buildHash: '00000000',
      error: (err as Error).message,
    };
  }
}

async function runMatchInner(
  config: MatchConfig, wallStart: number, stepMs: number, maxSimMs: number, maxWaves: number,
  brainOverride: BotBrain | null,
  hooks?: MatchHooks,
): Promise<MatchResult> {
  // Seed every Math.random equivalent that flows through
  // `systems/Rng` — same (config, seed) pair now gives the same
  // match outcome. Not all variance is captured yet (SpawnManager
  // has its own seeded RNG that takes the seed independently, and
  // Grid / Pathfinding are deterministic by construction), but the
  // trait rolls, brain meta-economy roll, frontier gamble, and
  // evasion dodge all route through this one source now.
  seedRng(config.seed);

  // ---- Map + grid ----
  // 'random' is the game's procedural map: generate it from the seed the
  // same way GameScene does, instead of the empty placeholder in MAPS.
  const mapDef = config.mapId === 'random'
    ? generateRandomMap(config.mapSeed ?? config.seed, config.difficulty)
    : MAPS[config.mapId];
  if (!mapDef) throw new Error(`unknown map: ${config.mapId}`);

  // ---- Board: the same real systems the live VS CPU opponent runs on ----
  const board = new BoardSim({
    faction: config.faction,
    mapDef,
    difficulty: DIFFICULTIES[config.difficulty],
    seed: config.seed,
    waves: getWavesForMode(config.matchMode, config.waveCount),
    waveLifecycle: config.waveLifecycle ?? true,
    onWaveCleared: () => {
      // Endless: append more waves as we run low.
      if (config.matchMode === 'endless' && waveMgr.currentWave >= waveMgr.waves.length - 5) {
        const nextStart = waveMgr.waves.length + 1;
        waveMgr.waves.push(...generateEndlessWaves(nextStart, 10));
      }
    },
  });
  const { grid, economy, stats: statsTracker, towerMgr, creepMgr, waveMgr, allPaths } = board;

  // ---- Brain ----
  // brainOverride lets the data-gen pipeline supply a wrapper
  // (RecorderBrain, etc.) that captures decisions; production paths
  // skip it and resolve via the registry.
  let brain: BotBrain;
  if (brainOverride) {
    brain = brainOverride;
  } else {
    const brainFactory = BRAIN_REGISTRY[config.brainId];
    if (!brainFactory) throw new Error(`unknown brain: ${config.brainId}`);
    brain = brainFactory();
  }

  const towerPool = FACTIONS[config.faction].towerIds.map(id => getTowerType(id)).sort((a, b) => a.cost - b.cost);
  brain.init?.(makeCtx());

  function makeCtx(): BotContext {
    return {
      playerIndex: 0,
      faction: config.faction,
      candidateCells: board.candidateCells(),
      towerPool,
      budget: economy.gold,
      wave: board.currentWave,
      lives: board.lives,
      grid,
      allPaths,
      placedTowers: board.placedTowers(),
      sendOptions: [],
      frontierOptions: board.frontierOptions(),
      frontierOwned: board.frontierOwned(),
      betweenWaves: waveMgr.betweenWaves,
      // Surface the next 3 waves so wave-lookahead brains can pick
      // counter towers. The `waveMgr.currentWave` is already
      // 1-indexed past the current wave, so `waves[currentWave]`
      // is wave N+1 — exactly what we want as "upcoming".
      upcomingWaves: waveMgr.waves.slice(waveMgr.currentWave, waveMgr.currentWave + 3),
      matchMode: config.matchMode,
      mapId: config.mapId,
      waveCap: config.matchMode === 'endless'
        ? maxWaves
        : (config.waveCount ?? 30),
    };
  }

  // ---- Main loop ----
  let outcome: MatchResult['outcome'] = 'timeout';
  // Per-tick between-wave budget — once the brain skips, start the
  // next wave immediately instead of burning cycles waiting. A small
  // "give the brain 1 tick to commit" window is enough because the
  // BotAI cooldown infra doesn't apply here (we call decide directly).
  let brainTicksSinceProgress = 0;

  let capReached = false;
  while (board.simTime < maxSimMs && board.currentWave <= maxWaves) {
    // Stop at the match's wave limit before opening another build
    // phase. Without this the loop would let the brain place/upgrade
    // for wave maxWaves+1 (and endless's waveReached would become
    // maxWaves+1) even though that wave is never simulated.
    const endlessCapHere = config.matchMode === 'endless'
      && board.currentWave >= maxWaves;
    if (waveMgr.betweenWaves && creepMgr.creeps.length === 0
        && (!waveMgr.hasMoreWaves() || endlessCapHere)) {
      if (endlessCapHere) {
        // Clearing the endless cap is a successful time-limit
        // truncation, not a wall-clock timeout. Keep the distinct
        // outcome 'timeout' but mark capReached so scoring doesn't
        // confuse it with a mid-wave maxSimMs timeout.
        capReached = true;
        outcome = 'timeout';
      } else {
        outcome = 'win';
      }
      break;
    }
    // Between-waves brain loop — let the brain spend its budget
    // until it skips, then advance to the next wave.
    while (waveMgr.betweenWaves) {
      const decision = brain.decide(makeCtx());
      if (decision.kind === 'skip') break;
      const applied = applyDecision(decision);
      if (!applied) break;
      brainTicksSinceProgress = 0;
    }
    const emitFrame = (betweenWaves: boolean) => hooks?.onFrame?.({
      simTime: board.simTime, wave: board.currentWave, lives: board.lives, gold: economy.gold, betweenWaves,
      towers: towerMgr.towers, creeps: creepMgr.creeps,
    });
    if (waveMgr.betweenWaves) emitFrame(true);

    // Advance the wave.
    if (waveMgr.betweenWaves) {
      if (!board.startWave()) {
        // Couldn't start (no valid path) — recompute once, retry next tick.
        board.recalcPaths();
        if (!board.currentPath) { outcome = 'error'; break; }
      }
    }

    board.step(stepMs);
    if (board.lives <= 0) { outcome = 'loss'; break; }
    brainTicksSinceProgress++;
    emitFrame(false);

    // In-wave brain upgrades — occasionally let the brain spend
    // kill gold mid-wave (on upgrades). Cheap: one decide() every 30
    // ticks (~1s sim time). Not on the tick that ends the wave: the brain
    // would plan its build phase here and have the move thrown away.
    if (brainTicksSinceProgress % 30 === 0 && !waveMgr.betweenWaves) {
      const decision = brain.decide(makeCtx());
      if (decision.kind === 'upgrade' || decision.kind === 'sell') {
        applyDecision(decision);
      }
    }
  }

  if (outcome === 'timeout' && board.simTime >= maxSimMs) outcome = 'timeout';

  return {
    config,
    outcome,
    capReached,
    waveReached: board.currentWave,
    livesRemaining: Math.max(0, board.lives),
    goldEarned: statsTracker.stats.totalGoldEarned,
    goldSpent: statsTracker.stats.totalGoldSpent,
    creepsKilled: statsTracker.stats.creepsKilled,
    towersBuilt: towerMgr.totalTowersBuilt,
    simTimeMs: board.simTime,
    wallTimeMs: Date.now() - wallStart,
    buildHash: hashBuild(towerMgr.towers),
  };

  // ---- Decision dispatch ----
  function applyDecision(d: ReturnType<BotBrain['decide']>): boolean {
    switch (d.kind) {
      case 'place':
        return board.placeTower(d.col, d.row, d.type) !== null;
      case 'upgrade':
        return board.upgradeTower(d.col, d.row, d.branch ?? null) !== null;
      case 'sell':
        return board.sellTower(d.col, d.row) !== null;
      case 'frontier':
        return board.buyFrontier(d.buildingId);
      case 'frontierManage':
        return board.manageFrontier(d.action, { idx: d.idx, defId: d.defId });
      case 'send':
        // Standard mode doesn't have a real send target — skip.
        return false;
      case 'skip':
        return false;
    }
    return false;
  }
}

/** Compact fingerprint of the final tower build: sorted multiset of
 *  `id@Llevel` joined by `,` then run through a 32-bit FNV-1a fold so
 *  the result is short and easy to compare. Two runs with identical
 *  builds produce identical hashes; any tower id/level/count
 *  difference flips it. Used by the harness to diagnose brain-noise
 *  (same build, moved winrate) vs. real signal (different build). */
function hashBuild(towers: { typeDef: { id: string }; level: number }[]): string {
  const counts = new Map<string, number>();
  for (const t of towers) {
    const key = `${t.typeDef.id}@L${t.level}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const sorted = [...counts.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  const joined = sorted.map(([k, n]) => `${k}x${n}`).join(',');
  let h = 0x811c9dc5;
  for (let i = 0; i < joined.length; i++) {
    h ^= joined.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}
