/**
 * Candidate-cell features for the learned grid4 placement head.
 *
 * For a build action the hand placement scorer produces a short list of
 * up to four legal cells in the chosen zone. `cellFeatureVectorForCells`
 * turns those exact cells into a fixed 4 x 9 feature bank that the
 * entity/pointer cell head scores against the chosen tower + zone:
 *
 * Feature order per candidate cell (9):
 *   0 present 0/1
 *   1 col / (cols-1)
 *   2 row / (rows-1)
 *   3 path proximity = 1 / (1 + min_distance_to_path)
 *   4 path cells in range 3 / 40
 *   5 path cells in range 6 / 80
 *   6 nearby placed towers (within 2 cells) / 8
 *   7 Firewall beam coverage with an unpaired Firewall / 20
 *   8 on an active path 0/1
 */
import { BotContext, Cell } from '../BotBrain';
import { PathPoint } from '../../Pathfinding';
import {
  DEFAULT_FIREWALL_SPEC, beamPathCoverage, pairFirewalls, placedFirewalls,
} from './FirewallPlanning';

export const PLACEMENT_CELL_FEATURES = 9;
export const PLACEMENT_CELL_SLOTS = 4;

function clamp01(v: number): number {
  return Math.min(1, Math.max(0, v));
}

interface PlacementFeatureContext {
  cols: number;
  rows: number;
  paths: PathPoint[][];
  pathPoints: { col: number; row: number }[];
  pathSet: Set<string>;
  unpairedFirewalls: { col: number; row: number }[];
}

function buildContext(ctx: BotContext): PlacementFeatureContext {
  const cols = ctx.grid?.cols ?? 36;
  const rows = ctx.grid?.rows ?? 26;
  const paths = (ctx.allPaths ?? []).filter(
    (p): p is PathPoint[] => !!p && p.length > 0,
  );
  const pathPoints: { col: number; row: number }[] = [];
  const pathSet = new Set<string>();
  for (const p of paths) {
    for (const pt of p) {
      pathPoints.push(pt);
      pathSet.add(`${pt.col},${pt.row}`);
    }
  }
  const unpairedFirewalls = pairFirewalls(
    placedFirewalls(ctx), DEFAULT_FIREWALL_SPEC.linkRange,
  ).unpaired;
  return { cols, rows, paths, pathPoints, pathSet, unpairedFirewalls };
}

function computeCellFeatures(
  ctx: BotContext,
  cell: Cell,
  fc: PlacementFeatureContext,
): number[] {
  let minD2 = Infinity;
  let cov3 = 0;
  let cov6 = 0;
  for (const p of fc.pathPoints) {
    const dc = p.col - cell.col;
    const dr = p.row - cell.row;
    const d2 = dc * dc + dr * dr;
    if (d2 < minD2) minD2 = d2;
    if (d2 <= 9) cov3++;
    if (d2 <= 36) cov6++;
  }
  const proximity = Number.isFinite(minD2) ? 1 / (1 + Math.sqrt(minD2)) : 0;
  let neighbors = 0;
  for (const t of ctx.placedTowers) {
    if ((t.col - cell.col) ** 2 + (t.row - cell.row) ** 2 <= 4) neighbors++;
  }
  let beam = 0;
  for (const fw of fc.unpairedFirewalls) {
    const d2 = (fw.col - cell.col) ** 2 + (fw.row - cell.row) ** 2;
    if (d2 > DEFAULT_FIREWALL_SPEC.linkRange ** 2) continue;
    beam = Math.max(beam, beamPathCoverage(cell, fw, fc.paths));
  }
  return [
    1,
    clamp01(cell.col / Math.max(1, fc.cols - 1)),
    clamp01(cell.row / Math.max(1, fc.rows - 1)),
    clamp01(proximity),
    clamp01(cov3 / 40),
    clamp01(cov6 / 80),
    clamp01(neighbors / 8),
    clamp01(beam / 20),
    fc.pathSet.has(`${cell.col},${cell.row}`) ? 1 : 0,
  ];
}

/** Fixed 4*9 block of candidate-cell features for the chosen build
 *  shortlist (missing slots padded with zeros). */
export function cellFeatureVectorForCells(
  ctx: BotContext,
  cells: readonly { col: number; row: number }[],
): number[] {
  const out = new Array<number>(PLACEMENT_CELL_SLOTS * PLACEMENT_CELL_FEATURES).fill(0);
  if (cells.length === 0) return out;
  const fc = buildContext(ctx);
  const n = Math.min(cells.length, PLACEMENT_CELL_SLOTS);
  for (let i = 0; i < n; i++) {
    const f = computeCellFeatures(ctx, cells[i], fc);
    const base = i * PLACEMENT_CELL_FEATURES;
    for (let k = 0; k < PLACEMENT_CELL_FEATURES; k++) out[base + k] = f[k];
  }
  return out;
}
