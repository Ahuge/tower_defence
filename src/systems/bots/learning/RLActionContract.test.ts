import { describe, expect, it } from 'vitest';
import { BotContext } from '../BotBrain';
import { Grid } from '../../Grid';
import { ARCANE_TOWER_IDS } from '../brains/RLBrain';
import {
  RL_ACTION_KINDS, RL_MAX_TOWER_TARGETS, RL_STRUCTURED_HEAD_DIM, RL_ACTION_MASK_NAMES,
  computeBranchMask, computeManageActionMask, computeStructuredActionMasks,
  orderedPlacedTowers, resolveStructuredAction, structuredActionKey, zoneOfCell,
} from './RLActionContract';

function ctx(overrides: Partial<BotContext> = {}): BotContext {
  const grid = new Grid(undefined, 8, 12);
  return {
    playerIndex: 0,
    faction: 'arcane',
    candidateCells: [{ col: 3, row: 3 }, { col: 9, row: 5 }],
    towerPool: [],
    budget: 500,
    wave: 5,
    lives: 20,
    grid,
    allPaths: [[{ col: 0, row: 4 }, { col: 11, row: 4 }]],
    placedTowers: [],
    sendOptions: [
      { id: 'send_standard', cost: 20, income: 2, unlocked: true },
      { id: 'send_armored', cost: 50, income: 5, unlocked: true },
      { id: 'send_flying', cost: 90, income: 8, unlocked: false },
    ],
    frontierOptions: [
      { id: 'leyline_nexus_1', cost: 55, income: 5 },
      { id: 'leyline_nexus_2', cost: 250, income: 28 },
    ],
    frontierOwned: [],
    betweenWaves: true,
    ...overrides,
  };
}

const tower = {
  col: 4, row: 3, towerId: 'mech_turret', level: 1,
  upgradeCost: 35, upgradeBranches: ['piercer'], branchUpgradeCosts: { piercer: 45 },
  sellValue: 26,
};

describe('structured RL action contract', () => {
  it('declares a fixed factorized head shape', () => {
    expect(RL_ACTION_KINDS).toEqual([
      'build', 'upgrade', 'sell', 'send', 'frontierBuy', 'frontierManage', 'wait',
    ]);
    expect(RL_MAX_TOWER_TARGETS).toBe(32);
    expect(RL_ACTION_MASK_NAMES).toEqual([
      'kind', 'buildTower', 'buildZone', 'upgradeTarget', 'branch',
      'sellTarget', 'send', 'frontierBuy', 'manageTarget', 'manageAction',
    ]);
    expect(RL_STRUCTURED_HEAD_DIM).toBe(116);
  });

  it('uses one canonical tower ordering for state, masks and execution', () => {
    const c = ctx({
      placedTowers: [
        { ...tower, col: 9, row: 2 },
        { ...tower, col: 2, row: 6 },
        { ...tower, col: 2, row: 1 },
      ],
    });
    expect(orderedPlacedTowers(c).map(t => [t.col, t.row])).toEqual([[2, 1], [2, 6], [9, 2]]);
    const masks = computeStructuredActionMasks(c, ARCANE_TOWER_IDS);
    expect(masks.upgradeTarget.slice(0, 3)).toEqual([1, 1, 1]);
    const decision = resolveStructuredAction(c, { kind: 'upgrade', targetSlot: 0, branchSlot: 1 }, {
      towerIds: ARCANE_TOWER_IDS,
      pickBuildCell: () => null,
    });
    expect(decision).toEqual({ kind: 'upgrade', col: 2, row: 1, branch: 'piercer' });
  });

  it('enables all supported kinds between waves and masks mid-wave meta actions', () => {
    const c = ctx({
      placedTowers: [tower],
      frontierOwned: [{
        id: 'leyline_nexus_1', cost: 55, income: 5, mechanic: 'overcharge',
        growthStacks: 0, digLevel: 0, dormantWaves: 0,
      }],
    });
    const between = computeStructuredActionMasks(c, ARCANE_TOWER_IDS);
    expect(between.kind).toEqual([1, 1, 1, 1, 1, 1, 1]);

    const midWave = computeStructuredActionMasks({ ...c, betweenWaves: false }, ARCANE_TOWER_IDS);
    expect(midWave.kind).toEqual([1, 1, 1, 0, 0, 0, 1]);
    expect(midWave.send.every(v => v === 0)).toBe(true);
    expect(midWave.frontierBuy.every(v => v === 0)).toBe(true);
    expect(midWave.manageTarget.every(v => v === 0)).toBe(true);
  });

  it('masks unaffordable, locked and unavailable choices', () => {
    const c = ctx({
      budget: 10,
      placedTowers: [{ ...tower, upgradeCost: 35, branchUpgradeCosts: { piercer: 45 } }],
    });
    const masks = computeStructuredActionMasks(c, ARCANE_TOWER_IDS);
    expect(masks.buildTower.every(v => v === 0)).toBe(true);
    expect(masks.upgradeTarget[0]).toBe(0);
    expect(masks.send.every(v => v === 0)).toBe(true);
    expect(masks.frontierBuy.every(v => v === 0)).toBe(true);
    expect(masks.kind).toEqual([0, 0, 1, 0, 0, 0, 1]);
  });

  it('computes branch choices as default plus named branches', () => {
    const c = ctx({ placedTowers: [tower] });
    expect(computeBranchMask(c, 0)).toEqual([1, 1, 0, 0]);
    expect(computeBranchMask(c, 0, 40)).toEqual([1, 0, 0, 0]);
    expect(computeBranchMask(c, 99)).toEqual([0, 0, 0, 0]);
  });

  it('computes frontier manage actions from live building state', () => {
    const c = ctx({
      frontierOwned: [
        { id: 'nexus', cost: 55, income: 5, mechanic: 'overcharge', growthStacks: 0, digLevel: 0, dormantWaves: 0 },
        { id: 'grove', cost: 55, income: 3, mechanic: 'grow', growthStacks: 3, digLevel: 0, dormantWaves: 0 },
        { id: 'mine', cost: 44, income: 4, mechanic: 'dig', growthStacks: 0, digLevel: 2, dormantWaves: 0 },
      ],
    });
    expect(computeManageActionMask(c, 0)).toEqual([1, 0, 0]);
    expect(computeManageActionMask(c, 1)).toEqual([0, 0, 1]);
    expect(computeManageActionMask(c, 2)).toEqual([0, 1, 0]);
    expect(computeManageActionMask({ ...c, betweenWaves: false }, 0)).toEqual([0, 0, 0]);
  });

  it('resolves build, send, frontier and manage actions into BotDecision', () => {
    const c = ctx({
      frontierOwned: [{
        id: 'leyline_nexus_1', cost: 55, income: 5, mechanic: 'overcharge',
        growthStacks: 0, digLevel: 0, dormantWaves: 0,
      }],
    });
    const opts = {
      towerIds: ARCANE_TOWER_IDS,
      pickBuildCell: (_ctx: BotContext, _tower: unknown, zone: number) => zone === 1 ? { col: 3, row: 3 } : null,
    };
    expect(resolveStructuredAction(c, { kind: 'build', towerSlot: 0, zone: 1 }, opts))
      .toMatchObject({ kind: 'place', col: 3, row: 3 });
    expect(resolveStructuredAction(c, { kind: 'send', sendSlot: 0 }, opts))
      .toEqual({ kind: 'send', sendOptionId: 'send_standard' });
    expect(resolveStructuredAction(c, { kind: 'frontierBuy', frontierSlot: 0 }, opts))
      .toEqual({ kind: 'frontier', buildingId: 'leyline_nexus_1' });
    expect(resolveStructuredAction(c, { kind: 'frontierManage', targetSlot: 0, actionSlot: 0 }, opts))
      .toEqual({ kind: 'frontierManage', action: 'overcharge', idx: 0 });
    expect(resolveStructuredAction(c, { kind: 'wait' }, opts)).toEqual({ kind: 'skip' });
  });

  it('rejects stale or illegal structured actions instead of executing them', () => {
    const c = ctx({ placedTowers: [tower], betweenWaves: false });
    const opts = { towerIds: ARCANE_TOWER_IDS, pickBuildCell: () => ({ col: 3, row: 3 }) };
    expect(resolveStructuredAction(c, { kind: 'send', sendSlot: 0 }, opts)).toBeNull();
    expect(resolveStructuredAction(c, { kind: 'frontierBuy', frontierSlot: 0 }, opts)).toBeNull();
    expect(resolveStructuredAction(c, { kind: 'upgrade', targetSlot: 99, branchSlot: 0 }, opts)).toBeNull();
    expect(resolveStructuredAction(c, { kind: 'build', towerSlot: 0, zone: 99 }, opts)).toBeNull();
    expect(resolveStructuredAction(c, { kind: 'build', towerSlot: 0, zone: 1 }, {
      ...opts,
      pickBuildCell: () => ({ col: 9, row: 5 }), // zone 5, not the sampled zone 1
    })).toBeNull();
  });

  it('has stable zone and trajectory serialization helpers', () => {
    expect(zoneOfCell(0, 0, 36, 26)).toBe(0);
    expect(zoneOfCell(35, 25, 36, 26)).toBe(11);
    expect(zoneOfCell(18, 13, 36, 26)).toBe(9);
    expect(structuredActionKey({ kind: 'upgrade', targetSlot: 2, branchSlot: 1 }))
      .toBe('{"kind":"upgrade","targetSlot":2,"branchSlot":1}');
  });
});
