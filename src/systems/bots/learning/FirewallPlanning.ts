/**
 * Firewall beam planning helpers (Cypherpunk `firewall_link` trait).
 *
 * A firewall has no damage on its own: two firewalls within linkRange
 * pair up and their beam deals DPS + a heavy slow to creeps crossing
 * within 0.6 tile of the segment. The old placement scorer only saw
 * `tower.damage = 0` for a firewall and therefore could never value a
 * beam across the lane, and RL's per-tower value features were also 0.
 *
 * These pure helpers give the scorer, state encoder and potential a
 * shared definition of:
 *   - how placed firewalls pair (in placement order, one partner each)
 *   - how much active path length a beam covers (sampled along the
 *     path edges, in tile units)
 *   - the marginal coverage of adding one more firewall
 */
import { BotContext, PlacedTower } from '../BotBrain';
import { PathPoint } from '../../Pathfinding';
import { TOWER_TYPES } from '../../../data/TowerTypes';

export interface FirewallPoint {
  col: number;
  row: number;
}

export interface FirewallLinkSpec {
  linkRange: number;
  dps: number;
  slowFactor: number;
}

export const DEFAULT_FIREWALL_SPEC: FirewallLinkSpec = {
  linkRange: 8,
  dps: 35,
  slowFactor: 0.5,
};

export const FIREWALL_BEAM_RADIUS = 0.6;
const SAMPLES_PER_EDGE = 4;

export function firewallLinkSpec(towerId: string): FirewallLinkSpec | null {
  const trait = TOWER_TYPES[towerId]?.traits?.find((t: any) => t.id === 'firewall_link') as any;
  if (!trait) return null;
  return {
    linkRange: trait.linkRange ?? DEFAULT_FIREWALL_SPEC.linkRange,
    dps: trait.dps ?? DEFAULT_FIREWALL_SPEC.dps,
    slowFactor: trait.slowFactor ?? DEFAULT_FIREWALL_SPEC.slowFactor,
  };
}

export function isFirewallTowerId(towerId: string): boolean {
  return firewallLinkSpec(towerId) !== null;
}

/** Firewall positions in ctx.placedTowers order (which matches the
 *  order the live game links them in). */
export function placedFirewalls(ctx: Pick<BotContext, 'placedTowers'>): FirewallPoint[] {
  const out: FirewallPoint[] = [];
  for (const t of ctx.placedTowers) {
    if (isFirewallTowerId(t.towerId)) out.push({ col: t.col, row: t.row });
  }
  return out;
}

function sqDist(a: FirewallPoint, b: FirewallPoint): number {
  return (a.col - b.col) ** 2 + (a.row - b.row) ** 2;
}

export interface FirewallPairing {
  pairs: [FirewallPoint, FirewallPoint][];
  unpaired: FirewallPoint[];
}

/** Greedy pairing matching the trait handler: each firewall takes the
 *  first unpaired other firewall within linkRange. */
export function pairFirewalls(points: readonly FirewallPoint[], linkRange: number): FirewallPairing {
  const paired = new Array<boolean>(points.length).fill(false);
  const pairs: [FirewallPoint, FirewallPoint][] = [];
  for (let i = 0; i < points.length; i++) {
    if (paired[i]) continue;
    let partner = -1;
    for (let j = i + 1; j < points.length; j++) {
      if (paired[j]) continue;
      if (sqDist(points[i], points[j]) <= linkRange * linkRange) {
        partner = j;
        break;
      }
    }
    if (partner >= 0) {
      paired[i] = true;
      paired[partner] = true;
      pairs.push([points[i], points[partner]]);
    }
  }
  const unpaired: FirewallPoint[] = [];
  points.forEach((p, i) => { if (!paired[i]) unpaired.push(p); });
  return { pairs, unpaired };
}

function pointToSegmentDist2(
  px: number, py: number,
  ax: number, ay: number, bx: number, by: number,
): number {
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  if (len2 === 0) return (px - ax) ** 2 + (py - ay) ** 2;
  let t = ((px - ax) * dx + (py - ay) * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  const qx = ax + t * dx;
  const qy = ay + t * dy;
  return (px - qx) ** 2 + (py - qy) ** 2;
}

/** Approximate active-path tile length lying within the beam's hit
 *  radius (0.6 tile), summed over every path. Path edges are sampled
 *  at four points each, so a perpendicular crossing contributes ~a
 *  tile of exposure rather than zero simply because no cell centre
 *  happened to sit on the segment. */
export function beamPathCoverage(
  a: FirewallPoint,
  b: FirewallPoint,
  paths: readonly (PathPoint[] | null | undefined)[],
): number {
  const r2 = FIREWALL_BEAM_RADIUS * FIREWALL_BEAM_RADIUS;
  let coverage = 0;
  for (const path of paths) {
    if (!path || path.length < 2) continue;
    for (let k = 0; k < path.length - 1; k++) {
      const p0 = path[k];
      const p1 = path[k + 1];
      for (let s = 0; s < SAMPLES_PER_EDGE; s++) {
        const t = (s + 0.5) / SAMPLES_PER_EDGE;
        const px = p0.col + (p1.col - p0.col) * t;
        const py = p0.row + (p1.row - p0.row) * t;
        if (pointToSegmentDist2(px, py, a.col, a.row, b.col, b.row) <= r2) {
          coverage += 1 / SAMPLES_PER_EDGE;
        }
      }
    }
  }
  return coverage;
}

export interface FirewallLayoutValue {
  pairs: number;
  unpaired: number;
  coverage: number;
  dps: number;
  slowFactor: number;
}

/** Current linked-pair coverage over the active paths. */
export function firewallLayoutValue(
  points: readonly FirewallPoint[],
  spec: FirewallLinkSpec,
  paths: readonly (PathPoint[] | null | undefined)[],
): FirewallLayoutValue {
  const { pairs, unpaired } = pairFirewalls(points, spec.linkRange);
  let coverage = 0;
  for (const [a, b] of pairs) coverage += beamPathCoverage(a, b, paths);
  return {
    pairs: pairs.length,
    unpaired: unpaired.length,
    coverage,
    dps: spec.dps,
    slowFactor: spec.slowFactor,
  };
}

/** Marginal beam coverage if `candidate` is added to the existing
 *  firewalls. In the live game a new firewall links to the first
 *  unpaired firewall within range (or remains unpaired), so only that
 *  partner is considered. */
export function firewallCandidateCoverage(
  existing: readonly FirewallPoint[],
  candidate: FirewallPoint,
  spec: FirewallLinkSpec,
  paths: readonly (PathPoint[] | null | undefined)[],
): { partner: FirewallPoint | null; coverage: number } {
  const { unpaired } = pairFirewalls(existing, spec.linkRange);
  for (const other of unpaired) {
    if (sqDist(candidate, other) <= spec.linkRange * spec.linkRange) {
      return { partner: other, coverage: beamPathCoverage(candidate, other, paths) };
    }
  }
  return { partner: null, coverage: 0 };
}

/** Best coverage a *future* partner could add if `candidate` is the
 *  first firewall of a pair. Used to place the first firewall well
 *  instead of only rewarding the second one. */
export function futurePartnerCoverage(
  candidate: FirewallPoint,
  cells: readonly FirewallPoint[],
  spec: FirewallLinkSpec,
  paths: readonly (PathPoint[] | null | undefined)[],
  maxCells = 160,
): number {
  let best = 0;
  let checked = 0;
  for (const c of cells) {
    if (c.col === candidate.col && c.row === candidate.row) continue;
    if (sqDist(candidate, c) > spec.linkRange * spec.linkRange) continue;
    if (checked++ >= maxCells) break;
    const cov = beamPathCoverage(candidate, c, paths);
    if (cov > best) best = cov;
  }
  return best;
}

/** State/potential summary for a board: [linked pairs, unpaired,
 *  beam coverage tiles] plus the spec's regularised DPS. */
export function firewallBoardFeatures(ctx: Pick<BotContext, 'placedTowers' | 'allPaths'>): {
  pairs: number;
  unpaired: number;
  coverage: number;
  dpsValue: number;
} {
  const sample = ctx.placedTowers.find(t => isFirewallTowerId(t.towerId));
  const spec = sample
    ? (firewallLinkSpec(sample.towerId) ?? DEFAULT_FIREWALL_SPEC)
    : DEFAULT_FIREWALL_SPEC;
  const points = placedFirewalls(ctx);
  const lay = firewallLayoutValue(points, spec, ctx.allPaths ?? []);
  return {
    pairs: lay.pairs,
    unpaired: lay.unpaired,
    coverage: lay.coverage,
    dpsValue: lay.coverage * lay.dps,
  };
}
