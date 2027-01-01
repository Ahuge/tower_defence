import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Grid } from '../Grid';
import { WAVE_CLEAR_BONUS } from '../../config';
import { BotAI } from './BotAI';
import { BotBrain, BotContext, registerBrain } from './BotBrain';

function makeDriver(brain: BotBrain) {
  registerBrain('test-context-brain', () => brain);
  const grid = new Grid(undefined, 8, 12);
  const driver = new BotAI(
    grid,
    () => ({ ok: false, upgradeCost: 0, sellValue: 0 }),
    () => 4,
    () => 20,
    () => [[{ col: 0, row: 4 }, { col: 11, row: 4 }]],
  );
  driver.addBot(0, 'arcane', [{ col: 3, row: 3 }], 'test-context-brain');
  return driver;
}

beforeEach(() => {
  vi.restoreAllMocks();
});

describe('BotAI context parity', () => {
  it('passes upcoming waves, owned frontier and public Versus state to the brain', () => {
    let seen: BotContext | null = null;
    const brain: BotBrain = {
      name: 'capture',
      decide(ctx) { seen = ctx; return { kind: 'skip' }; },
    };
    const driver = makeDriver(brain);
    const upcomingWaves = [{ wave: 5, groups: [], isBoss: false }] as any;
    const frontierOwned = [{
      id: 'leyline_nexus_1', cost: 55, income: 5, mechanic: 'overcharge' as const,
      growthStacks: 0, digLevel: 0, dormantWaves: 0,
    }];
    const versus = {
      opponentLives: 13,
      opponentWave: 4,
      incomingSends: [{ id: 'send_armored', count: 2 }],
      sendIncome: 6,
    };
    driver.setMetaCallbacks({
      upcomingWaves: () => upcomingWaves,
      frontierOwned: () => frontierOwned,
      versusState: () => versus,
      betweenWaves: () => true,
    });

    driver.tick(4000);
    expect(seen).not.toBeNull();
    expect(seen!.upcomingWaves).toBe(upcomingWaves);
    expect(seen!.frontierOwned).toBe(frontierOwned);
    expect(seen!.versus).toBe(versus);
  });

  it('tracks send income separately and pays it on wave clear', () => {
    const driver = makeDriver({ name: 'skip', decide: () => ({ kind: 'skip' }) });
    const before = driver.getBotGold().get(0)!;
    driver.addSendIncome(0, 7);
    expect(driver.getSendIncome(0)).toBe(7);
    driver.creditWaveClear(1);
    expect(driver.getBotGold().get(0)).toBe(before + WAVE_CLEAR_BONUS + 7);
  });

  it('forwards frontier manage intent to the scene callback', () => {
    const callback = vi.fn(() => true);
    const driver = makeDriver({
      name: 'manage',
      decide: () => ({ kind: 'frontierManage', action: 'harvest', idx: 2 }),
    });
    driver.setMetaCallbacks({ frontierActionCb: callback });
    driver.tick(4000);
    expect(callback).toHaveBeenCalledWith(0, 'harvest', { idx: 2 });
  });

  it('lets a fastBuild brain move every frame until it skips, then waits for the next phase', () => {
    let calls = 0;
    let building = true;
    const driver = makeDriver({
      name: 'fast', fastBuild: true,
      // Three moves, then done; a fourth call would mean the phase re-opened.
      decide: () => (++calls % 4 === 0 ? { kind: 'skip' } : { kind: 'frontierManage', action: 'harvest', idx: 0 }),
    });
    driver.setMetaCallbacks({
      frontierActionCb: () => true, betweenWaves: () => true, buildPhase: () => building,
    });
    expect(driver.isReadyForWave(0)).toBe(false);
    for (let i = 0; i < 60; i++) driver.tick(16);
    expect(calls).toBe(4);
    expect(driver.isReadyForWave(0)).toBe(true);
    building = false;
    driver.tick(16);
    building = true;
    expect(driver.isReadyForWave(0)).toBe(false);
    for (let i = 0; i < 60; i++) driver.tick(16);
    expect(calls).toBe(8);
  });

  it('ends a fast build phase when a move cannot be carried out', () => {
    let calls = 0;
    const driver = makeDriver({
      name: 'stuck', fastBuild: true,
      decide: ctx => { calls++; return { kind: 'place', col: 3, row: 3, type: ctx.towerPool[0] }; },
    });
    driver.setMetaCallbacks({ betweenWaves: () => true });
    for (let i = 0; i < 60; i++) driver.tick(16); // the driver's place callback always refuses
    expect(calls).toBe(1);
    expect(driver.isReadyForWave(0)).toBe(true);
  });

  it('keeps other brains on the 4s cadence and never holds the wave for them', () => {
    let calls = 0;
    const driver = makeDriver({ name: 'slow', decide: () => { calls++; return { kind: 'skip' }; } });
    driver.setMetaCallbacks({ betweenWaves: () => true });
    expect(driver.isReadyForWave(0)).toBe(true);
    for (let i = 0; i < 80; i++) driver.tick(100);
    expect(calls).toBe(2);
  });
});
