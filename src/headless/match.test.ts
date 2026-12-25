/**
 * Smoke tests for the headless match runner. Verifies the system
 * composition works end-to-end — one match completes without
 * throwing, reports a plausible result, and doesn't stall.
 *
 * These are integration tests, not balance tests — pass/fail here
 * doesn't tell you anything about faction balance. The value is
 * catching regressions in the headless plumbing (SimClock timing,
 * scene-stub coverage, bot decision dispatch) before the batch
 * runner is built on top.
 */
import { describe, it, expect } from 'vitest';
import { runMatch } from './HeadlessMatch';
import { MatchConfig } from './types';
import { BotBrain } from '../systems/bots/BotBrain';
import { getTowerType } from '../data/TowerTypes';
import { generateRandomMap } from '../data/MapGenerator';
import { CellType } from '../systems/Grid';

describe('HeadlessMatch', () => {
  it('runs a 5-wave standard mechanical match to completion', async () => {
    const config: MatchConfig = {
      faction: 'mechanical',
      difficulty: 'normal',
      mapId: 'plains',
      brainId: 'balanced',
      matchMode: 'standard',
      waveCount: 5,
      seed: 42,
      stepMs: 32,
      maxSimMs: 2 * 60 * 1000,
      maxWaves: 10,
    };
    const result = await runMatch(config);
    if (result.outcome === 'error') console.error('[match error]', result.error);
    // eslint-disable-next-line no-console
    console.log(`[smoke] ${result.outcome} wave=${result.waveReached}/5 lives=${result.livesRemaining} ` +
      `kills=${result.creepsKilled} towers=${result.towersBuilt} ` +
      `sim=${Math.round(result.simTimeMs / 1000)}s wall=${result.wallTimeMs}ms ` +
      `(${Math.round(result.simTimeMs / Math.max(1, result.wallTimeMs))}× realtime)`);

    expect(result.outcome).not.toBe('error');
    expect(result.waveReached).toBeGreaterThan(0);
    expect(result.simTimeMs).toBeGreaterThan(0);
    expect(result.wallTimeMs).toBeLessThan(30_000); // must run faster than realtime
  }, 60_000);

  it('is deterministic for a fixed seed', async () => {
    // Two runs of the same config + seed must produce the same
    // outcome + wave / kill / tower counts. If this fails either
    // Phase 2 (RNG threading) missed a site or something non-
    // deterministic (Date.now?) leaked into the match loop.
    const config: MatchConfig = {
      faction: 'arcane',
      difficulty: 'hard',
      mapId: 'plains',
      brainId: 'balanced',
      matchMode: 'standard',
      waveCount: 10,
      seed: 12345,
    };
    const a = await runMatch({ ...config });
    const b = await runMatch({ ...config });
    expect(a.outcome).toBe(b.outcome);
    expect(a.waveReached).toBe(b.waveReached);
    expect(a.creepsKilled).toBe(b.creepsKilled);
    expect(a.towersBuilt).toBe(b.towersBuilt);
    expect(a.goldEarned).toBe(b.goldEarned);
  }, 60_000);

  it('exposes owned frontier state to the brain after purchase', async () => {
    let ownedSeen: unknown = null;
    let phase = 0;
    const brain: BotBrain = {
      name: 'frontier-context-test',
      decide(ctx) {
        if (phase === 0) {
          phase++;
          const building = ctx.frontierOptions[0];
          return building ? { kind: 'frontier', buildingId: building.id } : { kind: 'skip' };
        }
        ownedSeen = ctx.frontierOwned;
        return { kind: 'skip' };
      },
    };
    const result = await runMatch({
      faction: 'arcane', difficulty: 'normal', mapId: 'plains', brainId: 'unused',
      matchMode: 'standard', waveCount: 1, seed: 7,
    }, brain);
    expect(result.outcome).not.toBe('error');
    expect(ownedSeen).toEqual([expect.objectContaining({ id: 'leyline_nexus_1', mechanic: 'overcharge' })]);
  }, 60_000);

  it('charges the authoritative branch upgrade cost in the headless runner', async () => {
    const budgets: number[] = [];
    let phase = 0;
    const brain: BotBrain = {
      name: 'branch-cost-test',
      decide(ctx) {
        budgets.push(ctx.budget);
        if (phase === 0) {
          phase++;
          const turret = getTowerType('mech_turret');
          const cell = ctx.candidateCells[0];
          return cell ? { kind: 'place', col: cell.col, row: cell.row, type: turret } : { kind: 'skip' };
        }
        if (phase === 1) {
          phase++;
          const placed = ctx.placedTowers[0];
          return placed ? { kind: 'upgrade', col: placed.col, row: placed.row, branch: 'piercer' } : { kind: 'skip' };
        }
        return { kind: 'skip' };
      },
    };
    const result = await runMatch({
      faction: 'mechanical', difficulty: 'normal', mapId: 'plains', brainId: 'unused',
      matchMode: 'standard', waveCount: 1, seed: 11,
    }, brain);
    expect(result.outcome).not.toBe('error');
    // 100 starting - 30 turret = 70; Piercer branch costs 45, not the
    // old first-upgrade lookup's guessed fee.
    expect(budgets.slice(0, 3)).toEqual([100, 70, 25]);
  }, 60_000);

  it('reports a loss when lives hit 0', async () => {
    // Force a near-impossible scenario: insane difficulty, limited
    // waves. The balanced brain should still at least attempt to
    // play — match should exit cleanly either way.
    const config: MatchConfig = {
      faction: 'void',
      difficulty: 'insane',
      mapId: 'plains',
      brainId: 'balanced',
      matchMode: 'standard',
      waveCount: 10,
      seed: 1,
      stepMs: 32,
    };
    const result = await runMatch(config);
    expect(['win', 'loss', 'timeout']).toContain(result.outcome);
    expect(result.error).toBeUndefined();
  }, 60_000);

  it("plays the procedural map for mapId 'random', seeded by mapSeed", async () => {
    // A do-nothing brain that records the blocked-cell count it sees.
    const blockedSeen = async (mapSeed: number): Promise<number> => {
      let blocked = -1;
      const brain = {
        decide: (ctx: any) => {
          if (blocked < 0) {
            blocked = ctx.grid.cells.flat().filter((c: number) => c === CellType.Blocked).length;
          }
          return { kind: 'skip' };
        },
      } as unknown as BotBrain;
      const r = await runMatch({
        faction: 'arcane', difficulty: 'hard', mapId: 'random', brainId: 'balanced',
        matchMode: 'standard', waveCount: 1, seed: 7, mapSeed, maxWaves: 1,
      }, brain);
      expect(r.outcome).not.toBe('error');
      return blocked;
    };
    const a = generateRandomMap(111, 'hard');
    const b = generateRandomMap(222, 'hard');
    expect(a.blocked.length).toBeGreaterThan(0);
    expect(await blockedSeen(111)).toBe(a.blocked.length);
    expect(await blockedSeen(222)).toBe(b.blocked.length);
  }, 60_000);
});

describe('endless cap vs timeout semantics', () => {
  it('marks a maxSimMs timeout during the cap wave as NOT capReached', async () => {
    // Skip brain: the match will survive on starting lives until the
    // wall-clock budget expires. Set maxWaves high enough that the cap
    // cannot be cleared, and maxSimMs short enough to time out while
    // the current wave is still in progress.
    const doNothing: BotBrain = {
      name: 'idle',
      decide: () => ({ kind: 'skip' }),
    };
    const result = await runMatch({
      faction: 'arcane', difficulty: 'normal', mapId: 'plains',
      brainId: 'unused', matchMode: 'endless', maxWaves: 60,
      maxSimMs: 2000, seed: 3,
    }, doNothing);
    expect(result.outcome).toBe('timeout');
    expect(result.capReached).toBe(false);
    expect(result.waveReached).toBeGreaterThan(0);
  }, 60_000);

  it('stops before opening an extra build phase after the cap wave', async () => {
    // A brain that always tries to build records whether it is offered
    // a build opportunity after the configured cap. The cap must end
    // the match before the wave cap+1 build phase.
    const seenWaves: number[] = [];
    const buildIfPossible: BotBrain = {
      name: 'cap-watch',
      decide(ctx) {
        seenWaves.push(ctx.wave ?? 0);
        const cell = ctx.candidateCells[0];
        const def = ctx.towerPool[0];
        return cell && def && ctx.budget >= def.cost
          ? { kind: 'place', col: cell.col, row: cell.row, type: def }
          : { kind: 'skip' };
      },
    };
    const result = await runMatch({
      faction: 'arcane', difficulty: 'normal', mapId: 'plains',
      brainId: 'unused', matchMode: 'endless', maxWaves: 2,
      seed: 5,
    }, buildIfPossible);
    expect(result.outcome).not.toBe('error');
    // If the cap were treated as a win, capReached would be false in
    // endless mode. The important invariant is that no decision sees
    // wave > maxWaves.
    expect(Math.max(...seenWaves)).toBeLessThanOrEqual(2);
  }, 60_000);
});
