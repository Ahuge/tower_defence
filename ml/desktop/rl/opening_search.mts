/**
 * opening_search.mts — evolutionary search for build plans on one
 * faction+map cell the RL bots lose (next phase, step 1).
 *
 * A plan is a small genome: three wave phases, each splitting gold between
 * towers / upgrades / frontier, a zone preference, and a wave after which
 * the shipped RL policy takes over (or never). Two placement arms:
 *   zone — cells come from RLBrain's own zone picker, so every move is one
 *          the network can already express (results are directly learnable)
 *   free — cells nearest a chosen point along the creep path (tells us
 *          whether the 12-zone action space is what limits the bots)
 * Neither arm acts mid-wave or sells, same as the shipped bots.
 *
 * Seeds: search 2_900_000+, validation 2_950_000+ (training range; no
 * evaluation set uses it). The reported plan is chosen on search seeds only.
 *
 *   node opening_search.bundle.mjs <faction> <map> <zone|free> <policy.json> <out.json> [games]
 */
import '../../../src/headless/harness/jsdom-setup';
import { writeFileSync, renameSync } from 'node:fs';
import { runMatch } from '../../../src/headless/HeadlessMatch';
import { RLBrain, RL_FACTION_TOWERS } from '../../../src/systems/bots/brains/RLBrain';
import type { BotBrain, BotContext, BotDecision } from '../../../src/systems/bots/BotBrain';

const [, , faction, mapId, arm, policyPath, outPath, gamesArg] = process.argv;
if (!outPath || !['zone', 'free'].includes(arm)) {
  console.error('usage: opening_search <faction> <map> <zone|free> <policy.json> <out.json> [games]');
  process.exit(2);
}
console.warn = console.info = console.debug = () => {};
const GAMES = Number(gamesArg ?? 3000);
const WAVES = 20;
const SEARCH_SEED = 2_900_000, VALID_SEED = 2_950_000, VALID_N = 24;
const towers = RL_FACTION_TOWERS[faction];
const T = towers.length, UP = T, FR = T + 1;   // phase weight slots

interface Genome {
  w: number[][];          // 3 phases x (towers, upgrade, frontier) gold shares
  split: [number, number];// first wave of phase 2 / phase 3
  zone: number[];         // 12 zone shares (zone arm)
  pos: number[];          // 3 path fractions, one per phase (free arm)
  save: boolean;          // wait for the due item instead of buying what's affordable
  branch: number;         // 0 = default upgrade path, n = nth branch
  handover: number;       // RL takes over from this wave (99 = never)
}

let seedState = [...`${faction}/${mapId}/${arm}`].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7);
const rnd = () => {        // mulberry32
  seedState = (seedState + 0x6D2B79F5) >>> 0;
  let t = seedState;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const ri = (n: number) => Math.floor(rnd() * n);
const sparse = (n: number, k: number) => {
  const v = new Array(n).fill(0);
  for (let i = 0; i < k; i++) v[ri(n)] = 0.2 + rnd();
  return v;
};
const phase = () => {
  const v = sparse(T, 1 + ri(3));
  v.push(rnd() < 0.6 ? rnd() * 1.5 : 0, rnd() < 0.4 ? rnd() * 0.6 : 0);
  return v;
};
const randomGenome = (): Genome => ({
  w: [phase(), phase(), phase()], split: [2 + ri(5), 7 + ri(8)],
  zone: sparse(12, 1 + ri(4)), pos: [rnd(), rnd(), rnd()],
  save: rnd() < 0.5, branch: ri(4), handover: [99, 99, 4, 7, 11][ri(5)],
});
/** One tower only, upgrades on or off: the "only riflemen" family. */
const pureGenome = (t: number, upgrade: boolean): Genome => {
  const g = randomGenome();
  g.w = [0, 1, 2].map(() => { const v = new Array(T + 2).fill(0); v[t] = 1; if (upgrade) v[UP] = 0.7; return v; });
  g.handover = 99;
  return g;
};
const mutate = (p: Genome): Genome => {
  const g: Genome = structuredClone(p);
  for (let n = 1 + ri(3); n > 0; n--) switch (ri(8)) {
    case 0: case 1: { const v = g.w[ri(3)], i = ri(T + 2); v[i] = v[i] > 0 && rnd() < 0.4 ? 0 : rnd() * 1.5; break; }
    case 2: g.w[ri(3)] = rnd() < 0.5 ? phase() : [...g.w[ri(3)]]; break;
    case 3: { const i = ri(12); g.zone[i] = g.zone[i] > 0 && rnd() < 0.5 ? 0 : rnd() * 1.2; break; }
    case 4: if (rnd() < 0.3) g.zone = sparse(12, 1 + ri(4)); g.pos[ri(3)] = rnd(); break;
    case 5: g.split = [Math.max(1, g.split[0] + ri(5) - 2), Math.max(3, g.split[1] + ri(7) - 3)]; break;
    case 6: if (rnd() < 0.5) g.save = !g.save; else g.branch = ri(4); break;
    case 7: g.handover = [99, 99, 3, 5, 8, 12][ri(6)]; break;
  }
  return g;
};
const cross = (a: Genome, b: Genome): Genome => {
  const c = structuredClone(a), d = structuredClone(b);
  for (let i = 0; i < 3; i++) if (rnd() < 0.5) { c.w[i] = d.w[i]; c.pos[i] = d.pos[i]; }
  if (rnd() < 0.5) c.zone = d.zone;
  if (rnd() < 0.5) { c.save = d.save; c.branch = d.branch; }
  if (rnd() < 0.5) c.handover = d.handover;
  return c;
};

/** Index with the largest gap between its target share and what it has had. */
function due(weights: number[], had: number[], skip: Set<number>): number {
  const W = weights.reduce((a, b) => a + b, 0), H = had.reduce((a, b) => a + b, 0) + 1;
  let best = -1, gap = -Infinity;
  weights.forEach((w, i) => {
    if (w <= 0 || skip.has(i)) return;
    const d = w / W - had[i] / H;
    if (d > gap) { gap = d; best = i; }
  });
  return best;
}

class PlanBrain implements BotBrain {
  readonly name = 'opening-search';
  readonly acts: string[] = [];
  private spent: number[][] = [0, 1, 2].map(() => new Array(T + 2).fill(0));
  private zoneHad = new Array(12).fill(0);
  constructor(private g: Genome | null, private rl: RLBrain) {}

  decide(ctx: BotContext): BotDecision {
    if (!ctx.betweenWaves) return { kind: 'skip' };
    const d = !this.g || ctx.wave >= this.g.handover ? this.rl.decide(ctx) : this.plan(ctx, this.g);
    if (d.kind === 'place') this.acts.push(`${ctx.wave}:${d.type.id}@${d.col},${d.row}`);
    else if (d.kind !== 'skip') this.acts.push(`${ctx.wave}:${d.kind}`);
    return d;
  }

  private plan(ctx: BotContext, g: Genome): BotDecision {
    const p = ctx.wave < g.split[0] ? 0 : ctx.wave < g.split[1] ? 1 : 2;
    const skip = new Set<number>();
    for (;;) {
      const i = due(g.w[p], this.spent[p], skip);
      if (i < 0) return { kind: 'skip' };
      const r = i === UP ? this.upgrade(ctx, g) : i === FR ? this.frontier(ctx) : this.build(ctx, g, i, p);
      if (r && r !== 'poor') { this.spent[p][i] += r.cost; return r.d; }
      if (r === 'poor' && g.save) return { kind: 'skip' };
      skip.add(i);
    }
  }

  private build(ctx: BotContext, g: Genome, i: number, p: number): { d: BotDecision; cost: number } | 'poor' | null {
    const type = ctx.towerPool.find(t => t.id === towers[i]);
    if (!type) return null;
    if (type.cost > ctx.budget) return 'poor';
    if (arm === 'free') {
      const path = ctx.allPaths.find(q => q && q.length);
      if (!path) return null;
      const at = path[Math.min(path.length - 1, Math.floor(g.pos[p] * path.length))];
      let best: { col: number; row: number } | null = null, bd = Infinity;
      for (const c of ctx.candidateCells) {
        const d = (c.col - at.col) ** 2 + (c.row - at.row) ** 2;
        if (d < bd) { bd = d; best = c; }
      }
      return best && { d: { kind: 'place', col: best.col, row: best.row, type }, cost: type.cost };
    }
    const tried = new Set<number>();
    for (;;) {
      const z = due(g.zone, this.zoneHad, tried);
      if (z < 0) return null;
      const c = (this.rl as any).pickCellInZone(ctx, type, z) as { col: number; row: number } | null;
      if (c) { this.zoneHad[z]++; return { d: { kind: 'place', col: c.col, row: c.row, type }, cost: type.cost }; }
      tried.add(z);
    }
  }

  private upgrade(ctx: BotContext, g: Genome): { d: BotDecision; cost: number } | 'poor' | null {
    let best: { d: BotDecision; cost: number } | null = null, any = false;
    for (const t of ctx.placedTowers) {
      const branch = g.branch > 0 ? t.upgradeBranches[g.branch - 1] ?? null : null;
      const cost = branch ? t.branchUpgradeCosts[branch] : t.upgradeCost;
      if (!cost) continue;
      any = true;
      if (cost <= ctx.budget && (!best || cost > best.cost)) {
        best = { d: { kind: 'upgrade', col: t.col, row: t.row, branch }, cost };
      }
    }
    return best ?? (any ? 'poor' : null);
  }

  private frontier(ctx: BotContext): { d: BotDecision; cost: number } | null {
    const o = ctx.frontierOptions[ctx.frontierOptions.length - 1];
    return o ? { d: { kind: 'frontier', buildingId: o.id }, cost: o.cost } : null;
  }
}

let games = 0;
async function play(g: Genome | null, seed: number) {
  const rl = new RLBrain({ faction: faction as any, policyPath, policySeed: seed * 31 + 7, recordTrajectory: false });
  const brain = new PlanBrain(g, rl);
  const r = await runMatch({ faction: faction as any, difficulty: 'hard', mapId, brainId: 'opening-search',
    matchMode: 'standard', waveCount: WAVES, seed } as any, brain);
  if (r.outcome === 'error') throw new Error(`${faction}/${mapId} seed ${seed}: ${r.error}`);
  games++;
  const win = r.outcome === 'win';
  return { win, wave: r.waveReached, lives: r.livesRemaining, acts: brain.acts,
    fit: r.waveReached + (win ? 2 + r.livesRemaining / 100 : 0) + r.creepsKilled / 5000 };
}
const summary = (rs: { win: boolean; wave: number; lives: number }[]) => ({
  n: rs.length, wins: rs.filter(r => r.win).length,
  wave: rs.reduce((a, r) => a + r.wave, 0) / rs.length, waves: rs.map(r => r.wave),
});

interface Entry { g: Genome; fits: number[] }
const mean = (e: Entry) => e.fits.reduce((a, b) => a + b, 0) / e.fits.length;
/** Extend an entry to `n` games; every plan sees the same seeds in order. */
async function grow(e: Entry, n: number) {
  while (e.fits.length < n) e.fits.push((await play(e.g, SEARCH_SEED + e.fits.length)).fit);
}

const t0 = Date.now();
let pool: Entry[] = [];
for (let t = 0; t < T; t++) for (const u of [false, true]) for (let k = 0; k < 3; k++) pool.push({ g: pureGenome(t, u), fits: [] });
while (pool.length < 120) pool.push({ g: randomGenome(), fits: [] });
for (const e of pool) await grow(e, 2);
const curve: [number, number][] = [];
const KEEP = 14;
const select = async () => {
  pool.sort((a, b) => mean(b) - mean(a));
  pool = pool.slice(0, KEEP * 2);
  for (const e of pool) await grow(e, 5);          // a lucky pair of seeds is not enough
  pool.sort((a, b) => mean(b) - mean(a));
  for (const e of pool.slice(0, 5)) await grow(e, 12);
  pool.sort((a, b) => mean(b) - mean(a));
  pool = pool.slice(0, KEEP);
  curve.push([games, +mean(pool[0]).toFixed(2)]);
};
await select();
const MAX_MS = 75 * 60_000;   // long matches: stop on time, report games played
while (games < GAMES && Date.now() - t0 < MAX_MS) {
  const kids: Entry[] = [];
  for (let i = 0; i < 40; i++) {
    const a = pool[Math.min(ri(KEEP), ri(KEEP))].g, b = pool[ri(KEEP)].g;
    const g = i < 4 ? randomGenome() : rnd() < 0.35 ? mutate(cross(a, b)) : mutate(a);
    kids.push({ g, fits: [] });
  }
  for (const e of kids) await grow(e, 2);
  pool.push(...kids);
  await select();
}
// Re-test until the leader has 12 games: a plan that led on 5 can drop out.
while (pool[0].fits.length < 12) {
  await grow(pool[0], 12);
  pool.sort((a, b) => mean(b) - mean(a));
}
const top = pool[0];

const best = [], base = [];
for (let i = 0; i < VALID_N; i++) {
  best.push(await play(top.g, VALID_SEED + i));
  base.push(await play(null, VALID_SEED + i));
}
const out = { faction, mapId, arm, games, sec: Math.round((Date.now() - t0) / 1000), towers,
  search: +mean(top).toFixed(2), plan: summary(best), rl: summary(base), genome: top.g,
  runnersUp: pool.slice(1, 6).map(e => ({ fit: +mean(e).toFixed(2), n: e.fits.length, genome: e.g })),
  curve, sample: best[0].acts };
writeFileSync(outPath + '.part', JSON.stringify(out));
renameSync(outPath + '.part', outPath);
console.log(JSON.stringify({ faction, mapId, arm, plan: out.plan.wave, planWins: out.plan.wins, rl: out.rl.wave, rlWins: out.rl.wins, sec: out.sec }));
