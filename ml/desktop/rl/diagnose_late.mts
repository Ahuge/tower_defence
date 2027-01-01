/**
 * diagnose_late.mts — why does a policy lose late in long matches?
 *
 * Plays one headless match per seed (maps cycled from --maps) and writes
 * one JSON line per match with a per-wave record taken at the first
 * decision of each wave: lives, unspent budget, tower count and total
 * levels, buildable cells left, how many towers have an affordable
 * upgrade, the peak budget seen during the wave, and the decision kinds
 * the policy chose in that wave. Losing with gold in the bank points at
 * decision-making; losing broke points at an economy/DPS ceiling.
 *
 * Usage:
 *   RL_DISABLED_KINDS=sell node --import tsx ml/desktop/rl/diagnose_late.mts \
 *     --policy ml/desktop/rl/policy-s2-arcane-v2w30-best.json --faction arcane \
 *     --temperature 0.7 --waves 30 --maps islands,plains --seeds 7,8,9 --out diag.jsonl
 */

await import('../../../src/headless/harness/jsdom-setup.ts');

const { runMatch } = await import('../../../src/headless/HeadlessMatch.ts');
const { RLBrain, towerValueFeatures, towerStatsAtLevel } = await import('../../../src/systems/bots/brains/RLBrain.ts');
import type { MapId } from '../../../src/data/Maps.ts';
import type { FactionId } from '../../../src/data/Factions.ts';
import { appendFileSync, writeFileSync } from 'node:fs';

const args = process.argv.slice(2);
const getArg = (name: string): string | null => {
  const idx = args.indexOf(`--${name}`);
  return idx >= 0 && args[idx + 1] ? args[idx + 1] : null;
};
const POLICY = getArg('policy');
const FACTION = getArg('faction') ?? 'arcane';
const MAPS = (getArg('maps') ?? 'islands').split(',') as MapId[];
const SEEDS = (getArg('seeds') ?? '7').split(',').map(s => parseInt(s, 10));
const WAVES = parseInt(getArg('waves') ?? '30', 10);
const TEMPERATURE = parseFloat(getArg('temperature') ?? '1');
const MAP_OFFSET = parseInt(getArg('map-offset') ?? '0', 10);
const OUT = getArg('out');
// Counterfactual: from this wave on, a between-wave 'skip' with gold for an
// upgrade becomes the linear upgrade with the best damage-per-creep gain per
// gold. If that rescues games, the late losses are decision-making.
const FORCE_FROM = parseInt(getArg('force-spend-from') ?? '0', 10);
// Counterfactual: from this wave on, a between-wave 'place' becomes the best
// affordable upgrade (same scoring) when one exists. Tests whether the late
// losses come from spreading gold over level-1 towers instead of upgrading.
const UPGRADE_FROM = parseInt(getArg('upgrade-instead-from') ?? '0', 10);
if (!POLICY || !OUT) {
  console.error('usage: --policy p.json --faction f --maps a,b --seeds 1,2 --out diag.jsonl');
  process.exit(1);
}
const DISABLED = (process.env.RL_DISABLED_KINDS ?? '').split(',').map(s => s.trim()).filter(Boolean);
writeFileSync(OUT, '');

interface WaveRec {
  wave: number; lives: number; budget: number; peakBudget: number;
  towers: number; levels: number; candidates: number;
  affordableUpgrades: number; cheapestUpgrade: number;
  kinds: Record<string, number>;
  byType: Record<string, [number, number]>;  // towerId -> [count, total levels]
  upcoming?: string;  // the next wave's groups as seen by the bot
}

for (let i = 0; i < SEEDS.length; i++) {
  const seed = SEEDS[i];
  const mapId = MAPS[(i + MAP_OFFSET) % MAPS.length];
  const brain = new RLBrain({
    faction: FACTION, policyPath: POLICY, deterministic: false,
    temperature: TEMPERATURE, policySeed: seed * 7919 + 1,
    recordTrajectory: false, disabledKinds: DISABLED as never,
  });
  const waves: WaveRec[] = [];
  let cur: WaveRec | null = null;
  const orig = brain.decide.bind(brain);
  brain.decide = (ctx: any) => {
    const w = ctx.wave ?? 0;
    if (!cur || cur.wave !== w) {
      const ups = ctx.placedTowers.map((t: any) => t.upgradeCost).filter((c: number) => c > 0);
      cur = {
        wave: w, lives: ctx.lives, budget: ctx.budget, peakBudget: ctx.budget,
        towers: ctx.placedTowers.length,
        levels: ctx.placedTowers.reduce((s: number, t: any) => s + t.level, 0),
        candidates: ctx.candidateCells.length,
        affordableUpgrades: ups.filter((c: number) => c <= ctx.budget).length,
        cheapestUpgrade: ups.length ? Math.min(...ups) : 0,
        kinds: {},
        byType: {},
        upcoming: (ctx.upcomingWaves?.[0]?.groups ?? [])
          .map((g: any) => `${g.count}x${g.creepType}@${(+g.hpScale).toFixed(2)}`).join(' ')
          + (ctx.upcomingWaves?.[0]?.isBoss ? ' BOSS' : ''),
      };
      for (const t of ctx.placedTowers) {
        const e = cur.byType[t.towerId] ?? (cur.byType[t.towerId] = [0, 0]);
        e[0] += 1; e[1] += t.level;
      }
      waves.push(cur);
    }
    cur.peakBudget = Math.max(cur.peakBudget, ctx.budget);
    let d = orig(ctx);
    const forceSkip = FORCE_FROM > 0 && w >= FORCE_FROM && d.kind === 'skip';
    const forcePlace = UPGRADE_FROM > 0 && w >= UPGRADE_FROM && d.kind === 'place';
    if (ctx.betweenWaves && (forceSkip || forcePlace)) {
      let best: any = null; let bestScore = -1;
      for (const t of ctx.placedTowers) {
        if (!(t.upgradeCost > 0 && t.upgradeCost <= ctx.budget)) continue;
        const v = towerValueFeatures(ctx, t);
        const after = towerStatsAtLevel(t.towerId, t.level + 1);
        const gain = after ? Math.max(0, after.dps * v.cells - v.dmgPerCreep) : 0;
        const score = gain / t.upgradeCost;
        if (score > bestScore) { bestScore = score; best = t; }
      }
      if (best) { d = { kind: 'upgrade', col: best.col, row: best.row }; cur.kinds.forced = (cur.kinds.forced ?? 0) + 1; }
    }
    cur.kinds[d.kind] = (cur.kinds[d.kind] ?? 0) + 1;
    return d;
  };
  const result = await runMatch({
    faction: FACTION as FactionId, difficulty: 'hard', mapId,
    brainId: `rl-${FACTION}`, matchMode: 'standard', waveCount: WAVES,
    maxSimMs: WAVES > 20 ? 6 * 60 * 60 * 1000 : undefined, seed,
  }, brain);
  appendFileSync(OUT, JSON.stringify({
    seed, mapId, outcome: result.outcome, waveReached: result.waveReached,
    livesRemaining: result.livesRemaining, goldEarned: result.goldEarned,
    goldSpent: result.goldSpent, waves,
  }) + '\n');
  console.log(`${mapId} seed=${seed}: ${result.outcome} wave ${result.waveReached}`);
}
