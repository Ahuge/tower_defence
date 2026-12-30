/**
 * opening_search.mts — evolutionary search for build plans on one
 * faction+map cell the RL bots lose (next phase, step 1).
 *
 * A plan is a small genome (see plan_teacher.mts): three wave phases (four for 30-wave matches), each
 * splitting gold between towers / upgrades / frontier, a zone preference, and
 * a wave after which the shipped RL policy takes over (or never). It plays
 * through the policy's own masked actions, so results are directly learnable.
 * (An arm with free cell placement was dropped after the 2026-12-25 search;
 * see git 91756bbb.)
 *
 * Seeds: search 2_900_000+, validation 2_950_000+ (training range; no
 * evaluation set uses it). The reported plan is chosen on search seeds only.
 *
 *   node opening_search.bundle.mjs <faction> <map> <policy.json> <out.json> [games] [restart] [seedPlans.json,...] [waves]
 */
import '../../../src/headless/harness/jsdom-setup';
import { existsSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import { runMatch } from '../../../src/headless/HeadlessMatch';
import { RLBrain, RL_FACTION_TOWERS } from '../../../src/systems/bots/brains/RLBrain';
import type { BotBrain, BotContext, BotDecision } from '../../../src/systems/bots/BotBrain';
import {
  computeBranchMask, computeManageActionMask, computeStructuredActionMasks,
  decodeStructuredAction, resolveStructuredAction,
} from '../../../src/systems/bots/learning/RLActionContract';
import { PlanTeacher, type Genome } from './plan_teacher.mts';

const [, , faction, mapId, policyPath, outPath, gamesArg, restart = '0', seedPlans, wavesArg = '20'] = process.argv;
if (!outPath) {
  console.error('usage: opening_search <faction> <map> <policy.json> <out.json> [games] [restart] [seedPlans.json,...] [waves]');
  process.exit(2);
}
console.warn = console.info = console.debug = () => {};
const GAMES = Number(gamesArg ?? 3000);
const WAVES = Number(wavesArg);
const LATE = WAVES > 20;   // one more phase, starting around wave 20
const SEARCH_SEED = 2_900_000, VALID_SEED = 2_950_000, VALID_N = 24;
const towers = RL_FACTION_TOWERS[faction];
const T = towers.length, UP = T;   // phase weight slots

let seedState = [...`${faction}/${mapId}/zone/${restart}`].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7);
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
const PHASES = LATE ? 4 : 3;
const phase = () => {
  const v = sparse(T, 1 + ri(3));
  v.push(rnd() < 0.6 ? rnd() * 1.5 : 0, rnd() < 0.4 ? rnd() * 0.6 : 0);
  return v;
};
const randomGenome = (): Genome => ({
  w: Array.from({ length: PHASES }, phase), split: [2 + ri(5), 7 + ri(8), ...(LATE ? [16 + ri(8)] : [])],
  zone: sparse(12, 1 + ri(4)),
  save: rnd() < 0.5, branch: ri(4), handover: [99, 99, 4, 7, 11][ri(5)],
});
/** One tower only, upgrades on or off: the "only riflemen" family. */
const pureGenome = (t: number, upgrade: boolean): Genome => {
  const g = randomGenome();
  g.w = g.w.map(() => { const v = new Array(T + 2).fill(0); v[t] = 1; if (upgrade) v[UP] = 0.7; return v; });
  g.handover = 99;
  return g;
};
const mutate = (p: Genome): Genome => {
  const g: Genome = structuredClone(p);
  for (let n = 1 + ri(3); n > 0; n--) switch (ri(8)) {
    case 0: case 1: { const v = g.w[ri(PHASES)], i = ri(T + 2); v[i] = v[i] > 0 && rnd() < 0.4 ? 0 : rnd() * 1.5; break; }
    case 2: g.w[ri(PHASES)] = rnd() < 0.5 ? phase() : [...g.w[ri(PHASES)]]; break;
    case 3: { const i = ri(12); g.zone[i] = g.zone[i] > 0 && rnd() < 0.5 ? 0 : rnd() * 1.2; break; }
    case 4: if (rnd() < 0.3) g.zone = sparse(12, 1 + ri(4)); break;
    case 5: g.split = g.split.map((s, i) => Math.max([1, 3, 12][i], s + ri(5 + 2 * i) - 2 - i)); break;
    case 6: if (rnd() < 0.5) g.save = !g.save; else g.branch = ri(4); break;
    case 7: g.handover = (LATE ? [99, 99, 8, 12, 16, 20, 24] : [99, 99, 3, 5, 8, 12])[ri(LATE ? 7 : 6)]; break;
  }
  return g;
};
const cross = (a: Genome, b: Genome): Genome => {
  const c = structuredClone(a), d = structuredClone(b);
  for (let i = 0; i < PHASES; i++) if (rnd() < 0.5) c.w[i] = d.w[i];
  if (rnd() < 0.5) c.zone = d.zone;
  if (rnd() < 0.5) { c.save = d.save; c.branch = d.branch; }
  if (rnd() < 0.5) c.handover = d.handover;
  return c;
};

class PlanBrain implements BotBrain {
  readonly name = 'opening-search';
  readonly acts: string[] = [];
  private plan: PlanTeacher | null;
  constructor(g: Genome | null, private rl: RLBrain) {
    this.plan = g && new PlanTeacher(g, faction, true);
  }

  decide(ctx: BotContext): BotDecision {
    if (!ctx.betweenWaves) return { kind: 'skip' };
    const d = this.planned(ctx) ?? this.rl.decide(ctx);
    if (d.kind === 'place') this.acts.push(`${ctx.wave}:${d.type.id}@${d.col},${d.row}`);
    else if (d.kind !== 'skip') this.acts.push(`${ctx.wave}:${d.kind}`);
    return d;
  }

  /** Same steps as RLBrain's scripted path, without the network forward pass. */
  private planned(ctx: BotContext): BotDecision | null {
    if (!this.plan) return null;
    const pick = (tower: any, zone: number) => (this.rl as any).pickCellInZone(ctx, tower, zone);
    const masks = computeStructuredActionMasks(ctx, towers);
    const heads = this.plan.heads(ctx, masks, (h, p) =>
      h === 'branch' ? computeBranchMask(ctx, p) : h === 'manageAction' ? computeManageActionMask(ctx, p) : masks[h], pick);
    if (!heads) return null;
    const action = decodeStructuredAction(heads);
    const d = resolveStructuredAction(ctx, action, { towerIds: towers, pickBuildCell: (_c, t, z) => pick(t, z) });
    const at = d && (d.kind === 'upgrade') ? ctx.placedTowers.find(t => t.col === d.col && t.row === d.row) : null;
    const spent = !d ? 0 : d.kind === 'place' ? d.type.cost
      : d.kind === 'upgrade' ? (d.branch ? at!.branchUpgradeCosts[d.branch] ?? at!.upgradeCost : at!.upgradeCost)
      : d.kind === 'frontier' ? ctx.frontierOptions.find(o => o.id === d.buildingId)?.cost ?? 0 : 0;
    this.plan.played(ctx, d ? action : { kind: 'wait' }, spent);
    return d ?? { kind: 'skip' };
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
for (const file of (seedPlans ?? '').split(',')) {
  if (!file || !existsSync(file)) continue;
  const d = JSON.parse(readFileSync(file, 'utf8'));
  for (const g of [d.genome, ...(d.runnersUp ?? []).map((r: any) => r.genome)] as Genome[]) {
    while (g.w.length < PHASES) { g.w.push([...g.w[g.w.length - 1]]); g.split.push(20); }
    pool.push({ g, fits: [] });
  }
}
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
const MAX_MS = (LATE ? 95 : 70) * 60_000;   // long matches: stop on time, report games played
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
const out = { faction, mapId, waves: WAVES, restart, games, sec: Math.round((Date.now() - t0) / 1000), towers,
  search: +mean(top).toFixed(2), plan: summary(best), rl: summary(base), genome: top.g,
  runnersUp: pool.slice(1, 6).map(e => ({ fit: +mean(e).toFixed(2), n: e.fits.length, genome: e.g })),
  curve, sample: best[0].acts };
writeFileSync(outPath + '.part', JSON.stringify(out));
renameSync(outPath + '.part', outPath);
console.log(JSON.stringify({ faction, mapId, restart, plan: out.plan.wave, planWins: out.plan.wins, rl: out.rl.wave, rlWins: out.rl.wins, sec: out.sec }));
