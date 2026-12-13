/**
 * capture_mazes.mts — record the mazes an RL policy builds, wave by wave.
 *
 * Plays one headless match per (map, seed) and writes a JSON document with
 * the static map (cell types, entries, exits) and, at the first decision of
 * every wave, a snapshot of the placed towers and every creep path. The
 * maze viewer (ml/desktop/rl/maze_viewer.html, built by build_maze_viewer.py)
 * renders these.
 *
 * Modes:
 *   standard  the 20-wave match the policies are trained and scored on
 *   endless   the game's Endless mode (its own wave curve: bosses at 2x HP
 *             every 10 waves, a different creep mix), until the policy loses
 *   survival  "modified endless": the standard wave curve the policies were
 *             trained on, simply continued past wave 20 (HP and speed keep
 *             rising, the full creep mix from wave 29) until the policy loses
 * --max-waves caps endless/survival (default 300).
 *
 * Usage:
 *   RL_DISABLED_KINDS=sell node --import tsx ml/desktop/rl/capture_mazes.mts \
 *     --policy ml/desktop/rl/policy-s2-arcane-soft.json --faction arcane \
 *     --map plains --seed 100 [--mode endless --max-waves 300] \
 *     [--deterministic | --temperature 0.7 --policy-seed 1] --out maze.json
 */

await import('../../../src/headless/harness/jsdom-setup.ts');

const { runMatch } = await import('../../../src/headless/HeadlessMatch.ts');
const { RLBrain } = await import('../../../src/systems/bots/brains/RLBrain.ts');
const { CellType } = await import('../../../src/systems/Grid.ts');
const { TOWER_TYPES } = await import('../../../src/data/TowerTypes.ts');
import type { MapId } from '../../../src/data/Maps.ts';
import type { FactionId } from '../../../src/data/Factions.ts';
import { writeFileSync } from 'node:fs';

const args = process.argv.slice(2);
const getArg = (name: string): string | null => {
  const idx = args.indexOf(`--${name}`);
  return idx >= 0 && args[idx + 1] ? args[idx + 1] : null;
};
const POLICY = getArg('policy');
const FACTION = getArg('faction') ?? 'arcane';
const MAP = getArg('map') as MapId | null;
const SEED = parseInt(getArg('seed') ?? '100', 10);
const MODE = (getArg('mode') ?? 'standard') as 'standard' | 'endless' | 'survival';
const MAX_WAVES = parseInt(getArg('max-waves') ?? (MODE === 'standard' ? '20' : '300'), 10);
const DIFFICULTY = (getArg('difficulty') ?? 'hard') as 'hard' | 'normal';
const DETERMINISTIC = args.includes('--deterministic');
const TEMPERATURE = parseFloat(getArg('temperature') ?? '1');
const POLICY_SEED = parseInt(getArg('policy-seed') ?? '1', 10);
const OUT = getArg('out');
if (!POLICY || !MAP || !OUT || !Number.isFinite(SEED) || !['standard', 'endless', 'survival'].includes(MODE)) {
  console.error('usage: --policy p.json --faction f --map m --seed n --out f.json [--mode endless --max-waves N]');
  process.exit(1);
}
const DISABLED = (process.env.RL_DISABLED_KINDS ?? '').split(',').map(s => s.trim()).filter(Boolean);

const CELL_CODE: Record<number, string> = {
  [CellType.Empty]: '.', [CellType.Tower]: '.', [CellType.Entry]: 'E',
  [CellType.Exit]: 'X', [CellType.Blocked]: '#', [CellType.NoBuild]: '~',
};

interface Snapshot {
  wave: number; lives: number; budget: number;
  towers: { col: number; row: number; towerId: string; level: number }[];
  paths: [number, number][][];
}

const brain = new RLBrain({
  faction: FACTION,
  policyPath: POLICY,
  deterministic: DETERMINISTIC,
  temperature: TEMPERATURE,
  policySeed: DETERMINISTIC ? undefined : POLICY_SEED,
  recordTrajectory: false,
  disabledKinds: DISABLED as never,
});

let layout: string[] | null = null;
const snapshots: Snapshot[] = [];
let lastWave = -1;
const snap = (ctx: any): Snapshot => ({
  wave: ctx.wave ?? 0,
  lives: ctx.lives,
  budget: ctx.budget,
  towers: ctx.placedTowers.map((t: any) => ({ col: t.col, row: t.row, towerId: t.towerId, level: t.level })),
  paths: (ctx.allPaths ?? []).filter((p: any) => p).map((p: any) => p.map((q: any) => [q.col, q.row])),
});
const origDecide = brain.decide.bind(brain);
let lastCtx: any = null;
brain.decide = (ctx: any) => {
  if (!layout) {
    const g = ctx.grid;
    // Static terrain only: towers are drawn from snapshots.
    layout = g.cells.map((row: number[]) => row.map(c => CELL_CODE[c] ?? '?').join(''));
  }
  if (ctx.betweenWaves && ctx.wave !== lastWave) {
    lastWave = ctx.wave;
    snapshots.push(snap(ctx));
  }
  lastCtx = ctx;
  return origDecide(ctx);
};

const result = await runMatch({
  faction: FACTION as FactionId,
  difficulty: DIFFICULTY,
  mapId: MAP,
  brainId: `rl-${FACTION}`,
  matchMode: MODE === 'endless' ? 'endless' : 'standard',
  waveCount: MODE === 'endless' ? undefined : MAX_WAVES,
  maxWaves: MAX_WAVES,
  // Endless/survival can run hundreds of waves; give them the sim time.
  maxSimMs: MODE === 'standard' ? undefined : 24 * 60 * 60 * 1000,
  seed: SEED,
}, brain);
if (result.outcome === 'error') {
  console.error(`match error: ${result.error}`);
  process.exit(1);
}
// Final board as of the last decision the policy saw.
if (lastCtx && (snapshots.length === 0 || snapshots[snapshots.length - 1].towers.length !== lastCtx.placedTowers.length)) {
  snapshots.push({ ...snap(lastCtx), wave: result.waveReached });
}

const towerInfo: Record<string, { name: string; cost: number }> = {};
for (const s of snapshots) for (const t of s.towers) {
  const def = (TOWER_TYPES as any)[t.towerId];
  towerInfo[t.towerId] ??= { name: def?.name ?? t.towerId, cost: def?.cost ?? 0 };
}

writeFileSync(OUT, JSON.stringify({
  faction: FACTION, map: MAP, seed: SEED, mode: MODE, difficulty: DIFFICULTY,
  policy: POLICY, deterministic: DETERMINISTIC, temperature: DETERMINISTIC ? null : TEMPERATURE,
  outcome: result.outcome, waveReached: result.waveReached, livesRemaining: result.livesRemaining,
  creepsKilled: result.creepsKilled, towersBuilt: result.towersBuilt,
  layout, towerInfo, snapshots,
}));
console.log(`${FACTION} ${MAP} seed=${SEED} ${MODE}: ${result.outcome} wave ${result.waveReached} towers=${snapshots.at(-1)?.towers.length ?? 0} wall=${(result.wallTimeMs / 1000).toFixed(1)}s`);
