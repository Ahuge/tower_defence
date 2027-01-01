import { existsSync, readFileSync } from 'node:fs';
/**
 * RLBrain state & network contract — v1/v2/v3/v4 are prefix-compatible,
 * and forwardPolicy supports both `shared` and `decoupled_res` architectures.
 */
import { describe, it, expect } from 'vitest';
import { rng, seedRng } from '../../Rng';
import { BotContext } from '../BotBrain';
import { Grid } from '../../Grid';
import {
  extractState, forwardPolicy, computeMazeDelta, computePlacementImpact,
  buildDynamicSerpentineScaffold, PolicyWeights, rankPolicyActions,
  derivePolicyShape, validatePolicyWeights, RLBrain,
  RL_STATE_DIM, RL_STATE_DIM_V3, RL_STATE_DIM_V4, RL_STATE_DIM_V5, RL_STATE_DIM_V6, RL_STATE_DIM_V7, RL_STATE_DIM_V8, RL_ACTION_DIM,
  ARCANE_TOWER_IDS, RL_FACTION_TOWERS, buildSlotsForTowers,
  extractStructuredState, structuredLogProb, sampleStructuredPolicy,
  applyFeatureAblation,
  RL_STRUCTURED_STATE_DIM, RL_STRUCTURED_BASE_DIM, RL_STRUCTURED_STATE_DIM_V2, RL_STRUCTURED_STATE_DIM_V3, RL_STRUCTURED_STATE_DIM_V4, RL_STRUCTURED_STATE_DIM_V5, RL_STRUCTURED_STATE_DIM_V6, RL_STRUCTURED_STATE_DIM_V7, RL_STRUCTURED_STATE_DIM_V8, RL_STRUCTURED_VERSUS_DIM, towerValueFeatures,
  RL_STRUCTURED_STATE_DIM_V9, RL_STRUCTURED_TOWER_DEF_V2_DIM, RL_STRUCTURED_V9_GLOBAL_DIM,
  RL_STRUCTURED_V9_BUILD_START, RL_STRUCTURED_V9_BUILD_TOKEN_DIM,
  RL_STRUCTURED_V9_TOWER_START, RL_STRUCTURED_V9_TOWER_TOKEN_DIM,
  RL_STRUCTURED_V9_ZONE_START, RL_STRUCTURED_V9_ZONE_TOKEN_DIM,
  RL_STRUCTURED_V9_FRONTIER_START, RL_STRUCTURED_V9_FRONTIER_TOKEN_DIM,
  RL_STRUCTURED_V9_BUILD_SLOTS, RL_STRUCTURED_V9_TOWER_SLOTS,
  RL_STRUCTURED_V9_ZONE_SLOTS, RL_STRUCTURED_V9_FRONTIER_SLOTS,
  towerDefinitionFeaturesV2, structuredStateDim,
} from './RLBrain';
import { RL_SHARED_POLICY_FACTIONS, RL_SHARED_POLICY_FILE, rlPolicyFiles } from '../rlPolicyFiles';
import { TOWER_TYPES } from '../../../data/TowerTypes';
import { MAPS, MapId } from '../../../data/Maps';
import {
  SPATIAL_FEATURE_COUNT, ZONE_SPATIAL_FEATURE_COUNT, ZONE_MAZE_FEATURE_COUNT,
  ZONE_EXPOSURE_FEATURE_COUNT, ZONE_TOPOLOGY_FEATURE_COUNT,
  AURA_FEATURE_COUNT, ZONE_SYNERGY_FEATURE_COUNT,
} from '../../learning/BoardEncoder';
import { findPath } from '../../Pathfinding';
import {
  RL_STRUCTURED_HEAD_DIM, RL_HEAD_NAMES, RL_HEAD_SIZES, RL_KIND_HEADS, RL_ACTION_KINDS,
  computeStructuredActionMasks, encodeStructuredAction,
  decodeStructuredAction, RL_POLICY_SCHEMA_STRUCTURED_V2,
} from '../learning/RLActionContract';
import parityFixture from './__fixtures__/structured-parity.json';
import entityParityFixture from './__fixtures__/entity-pointer-parity.json';
import entityTopkParityFixture from './__fixtures__/entity-pointer-topk-parity.json';
import entityGridParityFixture from './__fixtures__/entity-pointer-grid4-parity.json';
import entityResidualParityFixture from './__fixtures__/entity-pointer-residual-parity.json';
import entitySetParityFixture from './__fixtures__/entity-set-parity.json';
import entitySetBenchState from './__fixtures__/entity-set-bench-state.json';

const parity = parityFixture as unknown as {
  headNames: string[]; headSizes: number[]; kindHeads: Record<string, string[]>;
  stateDim: number; policy: unknown;
  cases: { state: number[]; mask: number[]; heads: number[]; logprob: number; value: number }[];
};

function ctx(): BotContext {
  const grid = new Grid(undefined, 8, 12);
  return {
    playerIndex: 0,
    faction: 'arcane',
    candidateCells: [{ col: 3, row: 3 }, { col: 4, row: 4 }],
    towerPool: [],
    budget: 250,
    wave: 5,
    lives: 17,
    grid,
    allPaths: [[{ col: 0, row: 4 }, { col: 1, row: 4 }]],
    placedTowers: [{
      col: 2, row: 4, towerId: 'arcane_bolt', level: 1,
      upgradeCost: 30, upgradeBranches: [], branchUpgradeCosts: {}, sellValue: 10,
    }],
    sendOptions: [],
    frontierOptions: [],
    betweenWaves: true,
  };
}

describe('extractState versions', () => {
  it('v1 and v2 are RL_STATE_DIM long', () => {
    expect(extractState(ctx(), ARCANE_TOWER_IDS, 1)).toHaveLength(RL_STATE_DIM);
    expect(extractState(ctx(), ARCANE_TOWER_IDS, 2)).toHaveLength(RL_STATE_DIM);
  });

  it('v3 is v2 plus the spatial features, dimension declared once', () => {
    const v3 = extractState(ctx(), ARCANE_TOWER_IDS, 3);
    expect(v3).toHaveLength(RL_STATE_DIM_V3);
    expect(RL_STATE_DIM_V3).toBe(RL_STATE_DIM + SPATIAL_FEATURE_COUNT);
  });

  it('v4 is v3 plus per-zone tower & coverage features (46 dims)', () => {
    const v3 = extractState(ctx(), ARCANE_TOWER_IDS, 3);
    const v4 = extractState(ctx(), ARCANE_TOWER_IDS, 4);
    expect(v4).toHaveLength(RL_STATE_DIM_V4);
    expect(RL_STATE_DIM_V4).toBe(RL_STATE_DIM_V3 + ZONE_SPATIAL_FEATURE_COUNT);
    expect(v4.slice(0, RL_STATE_DIM_V3)).toEqual(v3);
  });

  it('v4 reflects per-zone tower density and path coverage', () => {
    const v4 = extractState(ctx(), ARCANE_TOWER_IDS, 4);
    const zoneTowers = v4.slice(RL_STATE_DIM_V3, RL_STATE_DIM_V3 + 12);
    const zoneCover = v4.slice(RL_STATE_DIM_V3 + 12, RL_STATE_DIM_V3 + 24);
    expect(zoneTowers.some(x => x > 0)).toBe(true);
    expect(zoneCover.some(x => x > 0)).toBe(true);
  });

  it('v5 is v4 plus per-zone mazing potential features (58 dims) and computeMazeDelta measures detours', () => {
    const grid = new Grid(undefined, 8, 12);
    const fullPath = findPath(grid, grid.entries[0], grid.exits[0])!;
    const c: BotContext = {
      ...ctx(),
      grid,
      allPaths: [fullPath],
      candidateCells: fullPath.slice(1, fullPath.length - 1).map(p => ({ col: p.col, row: p.row })),
    };
    const v4 = extractState(c, ARCANE_TOWER_IDS, 4);
    const v5 = extractState(c, ARCANE_TOWER_IDS, 5);
    expect(v5).toHaveLength(RL_STATE_DIM_V5);
    expect(RL_STATE_DIM_V5).toBe(RL_STATE_DIM_V4 + ZONE_MAZE_FEATURE_COUNT);
    expect(v5.slice(0, RL_STATE_DIM_V4)).toEqual(v4);
    const zoneMaze = v5.slice(RL_STATE_DIM_V4, RL_STATE_DIM_V5);
    expect(zoneMaze.some(x => x > 0)).toBe(true);

    const midCell = fullPath[Math.floor(fullPath.length / 2)];
    expect(computeMazeDelta(c, midCell.col, midCell.row)).toBeGreaterThan(0);
    expect(computeMazeDelta(c, 3, 0)).toBe(0);
  });

  it('v6 is v5 plus per-zone post-placement Total Army Exposure gain features (70 dims)', () => {
    const grid = new Grid(undefined, 8, 12);
    const fullPath = findPath(grid, grid.entries[0], grid.exits[0])!;
    const c: BotContext = {
      ...ctx(),
      grid,
      allPaths: [fullPath],
      candidateCells: fullPath.slice(1, fullPath.length - 1).map(p => ({ col: p.col, row: p.row })),
    };
    const v5 = extractState(c, ARCANE_TOWER_IDS, 5);
    const v6 = extractState(c, ARCANE_TOWER_IDS, 6);
    expect(v6).toHaveLength(RL_STATE_DIM_V6);
    expect(RL_STATE_DIM_V6).toBe(RL_STATE_DIM_V5 + ZONE_EXPOSURE_FEATURE_COUNT);
    expect(v6.slice(0, RL_STATE_DIM_V5)).toEqual(v5);
    const zoneExp = v6.slice(RL_STATE_DIM_V5, RL_STATE_DIM_V6);
    expect(zoneExp.some(x => x > 0)).toBe(true);

    const midCell = fullPath[Math.floor(fullPath.length / 2)];
    const impact = computePlacementImpact(c, midCell.col, midCell.row);
    expect(impact.mazeDelta).toBeGreaterThan(0);
    expect(impact.exposureDelta).toBeGreaterThan(0);
  });

  it('v7 adds 24 per-zone exit proximity & path traffic features (94 dims) distinguishing map exits', () => {
    const plainsGrid = new Grid(MAPS.plains);
    const plainsPaths = plainsGrid.entries.flatMap(e =>
      plainsGrid.exits.map(x => findPath(plainsGrid, e, x)!),
    );
    const fortressGrid = new Grid(MAPS.fortress);
    const fortressPaths = fortressGrid.entries.flatMap(e =>
      fortressGrid.exits.map(x => findPath(fortressGrid, e, x)!),
    );

    const v6Plains = extractState({ ...ctx(), grid: plainsGrid, allPaths: plainsPaths }, ARCANE_TOWER_IDS, 6);
    const v7Plains = extractState({ ...ctx(), grid: plainsGrid, allPaths: plainsPaths }, ARCANE_TOWER_IDS, 7);
    const v8Plains = extractState({ ...ctx(), grid: plainsGrid, allPaths: plainsPaths }, ARCANE_TOWER_IDS, 8);
    const v7Fortress = extractState({ ...ctx(), grid: fortressGrid, allPaths: fortressPaths }, ARCANE_TOWER_IDS, 7);

    expect(v7Plains).toHaveLength(RL_STATE_DIM_V7);
    expect(RL_STATE_DIM_V7).toBe(RL_STATE_DIM_V6 + ZONE_TOPOLOGY_FEATURE_COUNT);
    expect(v7Plains.slice(0, RL_STATE_DIM_V6)).toEqual(v6Plains);

    // Plains exit is at (35,13) -> zone 11 has exit_prox === 1.0
    const plainsExitProx = v7Plains.slice(RL_STATE_DIM_V6, RL_STATE_DIM_V6 + 12);
    expect(plainsExitProx[11]).toBeCloseTo(1.0, 5);
    expect(plainsExitProx[0]).toBeLessThan(0.5);

    // Fortress exit is at center (18,13) -> zone 9 has exit_prox === 1.0 and 3-lane traffic === 1.0
    const fortExitProx = v7Fortress.slice(RL_STATE_DIM_V6, RL_STATE_DIM_V6 + 12);
    const fortTraffic = v7Fortress.slice(RL_STATE_DIM_V6 + 12, RL_STATE_DIM_V7);
    expect(fortExitProx[9]).toBeCloseTo(1.0, 5);
    expect(fortTraffic[9]).toBeCloseTo(1.0, 5);
    expect(fortExitProx[11]).toBeLessThan(fortExitProx[9]);
  });

  it('v8 is v7 plus aura synergy & short-range coverage features (122 dims)', () => {
    const plainsGrid = new Grid(MAPS.plains);
    const plainsPaths = plainsGrid.entries.flatMap(e =>
      plainsGrid.exits.map(x => findPath(plainsGrid, e, x)!),
    );
    const v7Plains = extractState({ ...ctx(), grid: plainsGrid, allPaths: plainsPaths }, ARCANE_TOWER_IDS, 7);
    const v8Plains = extractState({ ...ctx(), grid: plainsGrid, allPaths: plainsPaths }, ARCANE_TOWER_IDS, 8);

    expect(v8Plains).toHaveLength(RL_STATE_DIM_V8);
    expect(RL_STATE_DIM_V8).toBe(RL_STATE_DIM_V7 + AURA_FEATURE_COUNT + ZONE_SYNERGY_FEATURE_COUNT);
    expect(RL_STATE_DIM_V8).toBe(122);
    expect(v8Plains.slice(0, RL_STATE_DIM_V7)).toEqual(v7Plains);
    // Aura features at indices 94..97, per-zone synergy 98..121.
    expect(v8Plains[94]).toBeGreaterThanOrEqual(0);
    expect(v8Plains.length).toBe(RL_STATE_DIM_V8);
    const zoneShort = v8Plains.slice(RL_STATE_DIM_V7 + AURA_FEATURE_COUNT, v8Plains.length);
    expect(zoneShort).toHaveLength(24);
  });

  it('v3 keeps the first 17 features identical to v2', () => {
    const v2 = extractState(ctx(), ARCANE_TOWER_IDS, 2);
    const v3 = extractState(ctx(), ARCANE_TOWER_IDS, 3);
    expect(v3.slice(0, RL_STATE_DIM)).toEqual(v2);
  });

  it('v1 differs from v2 only at the betweenWaves/occupied-zones slot', () => {
    const v1 = extractState(ctx(), ARCANE_TOWER_IDS, 1);
    const v2 = extractState(ctx(), ARCANE_TOWER_IDS, 2);
    const differing = v1.map((v, i) => (v !== v2[i] ? i : -1)).filter(i => i >= 0);
    expect(differing).toEqual([15]);
  });

  it('every value is clamped to [0, 1]', () => {
    for (const v of extractState(ctx(), ARCANE_TOWER_IDS, 4)) {
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThanOrEqual(1);
    }
  });

  it('is deterministic', () => {
    expect(extractState(ctx(), ARCANE_TOWER_IDS, 4))
      .toEqual(extractState(ctx(), ARCANE_TOWER_IDS, 4));
  });
});

describe('forwardPolicy', () => {
  it('computes decoupled_res forward pass with residual Tanh blocks', () => {
    const d = 4;
    const sDim = 3;
    const aDim = 2;
    const eye = (rows: number, cols: number, val = 0.5) =>
      Array.from({ length: rows }, (_, r) =>
        Array.from({ length: cols }, (_, c) => (r === c ? val : 0)),
      );
    const weights: PolicyWeights = {
      arch: 'decoupled_res',
      state_dim: sDim,
      hidden: [d, d],
      action_dim: aDim,
      layers: {
        actor_in_w: eye(d, sDim, 1.0),
        actor_in_b: new Array(d).fill(0),
        actor_res1_w: eye(d, d, 0.0), // zero res weights -> identity skip
        actor_res1_b: new Array(d).fill(0),
        actor_res2_w: eye(d, d, 0.0),
        actor_res2_b: new Array(d).fill(0),
        critic_in_w: eye(d, sDim, 1.0),
        critic_in_b: new Array(d).fill(0),
        critic_res1_w: eye(d, d, 0.0),
        critic_res1_b: new Array(d).fill(0),
        critic_res2_w: eye(d, d, 0.0),
        critic_res2_b: new Array(d).fill(0),
        policy_w: [[1, 0, 0, 0], [0, 1, 0, 0]],
        policy_b: [0.1, -0.1],
        value_w: [[1, 1, 0, 0]],
        value_b: [0.5],
      },
    };
    const state = [0.5, -0.5, 0.0];
    const { logits, value } = forwardPolicy(weights, state);
    expect(logits[0]).toBeCloseTo(Math.tanh(0.5) + 0.1, 6);
    expect(logits[1]).toBeCloseTo(Math.tanh(-0.5) - 0.1, 6);
    expect(value).toBeCloseTo(Math.tanh(0.5) + Math.tanh(-0.5) + 0.5, 6);
  });
});

describe('rankPolicyActions', () => {
  it('masks invalid actions and ranks the rest by probability', () => {
    // Real 86-action / 94-dim policy shape, zero weights: every valid
    // action gets equal probability, so the ranking is exactly the mask.
    const sDim = RL_STATE_DIM_V7;
    const aDim = RL_ACTION_DIM;
    const d = 4;
    const zeros = (rows: number, cols: number) =>
      Array.from({ length: rows }, () => new Array(cols).fill(0));
    const weights: PolicyWeights = {
      arch: 'decoupled_res',
      state_dim: sDim,
      hidden: [d, d],
      action_dim: aDim,
      layers: {
        actor_in_w: zeros(d, sDim), actor_in_b: new Array(d).fill(0),
        actor_res1_w: zeros(d, d), actor_res1_b: new Array(d).fill(0),
        actor_res2_w: zeros(d, d), actor_res2_b: new Array(d).fill(0),
        critic_in_w: zeros(d, sDim), critic_in_b: new Array(d).fill(0),
        critic_res1_w: zeros(d, d), critic_res1_b: new Array(d).fill(0),
        critic_res2_w: zeros(d, d), critic_res2_b: new Array(d).fill(0),
        policy_w: zeros(aDim, d), policy_b: new Array(aDim).fill(0),
        value_w: zeros(1, d), value_b: [0],
      },
    };
    const state = extractState(ctx(), ARCANE_TOWER_IDS, 7);
    expect(state).toHaveLength(sDim);

    // Mask: one build action (tower 0, zone 5), save, upgrade.
    const mask = new Array<number>(aDim).fill(0);
    mask[0 * 12 + 5] = 1;
    mask[84] = 1;
    mask[85] = 1;

    const ranking = rankPolicyActions(weights, ARCANE_TOWER_IDS, state, mask);
    expect(ranking.builds).toHaveLength(1);
    expect(ranking.builds[0]).toMatchObject({ towerId: ARCANE_TOWER_IDS[0], zone: 5 });
    // Three valid actions share the mass equally; all others are 0.
    expect(ranking.builds[0].prob).toBeCloseTo(1 / 3, 6);
    expect(ranking.saveProb).toBeCloseTo(1 / 3, 6);
    expect(ranking.upgradeProb).toBeCloseTo(1 / 3, 6);
  });
});

describe('buildDynamicSerpentineScaffold', () => {
  it('generates valid empty-cell scaffolds across all 8 standard maps', () => {
    const standardMaps: MapId[] = [
      'plains', 'crossroads', 'fortress', 'serpentine',
      'islands', 'gauntlet', 'spiral', 'siege',
    ];
    for (const mapId of standardMaps) {
      const grid = new Grid(MAPS[mapId]);
      const paths = grid.entries.flatMap(e =>
        grid.exits.map(x => findPath(grid, e, x)).filter((p): p is NonNullable<typeof p> => !!p),
      );
      expect(paths.length).toBeGreaterThan(0);
      const dyn = buildDynamicSerpentineScaffold(grid, paths);
      expect(dyn.scaffolds.size).toBe(12);
      let totalCells = 0;
      for (const cells of dyn.scaffolds.values()) {
        for (const [c, r] of cells) {
          // Every scaffold cell must be in-bounds, buildable, and not an entry/exit
          expect(c).toBeGreaterThanOrEqual(0);
          expect(c).toBeLessThan(grid.cols);
          expect(r).toBeGreaterThanOrEqual(0);
          expect(r).toBeLessThan(grid.rows);
          expect(grid.cells[r][c]).toBe(0); // CellType.Empty
          totalCells++;
        }
      }
      expect(totalCells).toBeGreaterThan(30);
    }
  });
});

describe('policy schema negotiation', () => {
  function legacyPolicy(): PolicyWeights {
    const d = 4;
    const sDim = RL_STATE_DIM_V7;
    const aDim = RL_ACTION_DIM;
    const zeros = (rows: number, cols: number) =>
      Array.from({ length: rows }, () => new Array(cols).fill(0));
    return {
      arch: 'decoupled_res',
      state_dim: sDim,
      hidden: [d, d],
      action_dim: aDim,
      layers: {
        actor_in_w: zeros(d, sDim), actor_in_b: new Array(d).fill(0),
        actor_res1_w: zeros(d, d), actor_res1_b: new Array(d).fill(0),
        actor_res2_w: zeros(d, d), actor_res2_b: new Array(d).fill(0),
        critic_in_w: zeros(d, sDim), critic_in_b: new Array(d).fill(0),
        critic_res1_w: zeros(d, d), critic_res1_b: new Array(d).fill(0),
        critic_res2_w: zeros(d, d), critic_res2_b: new Array(d).fill(0),
        policy_w: zeros(aDim, d), policy_b: new Array(aDim).fill(0),
        value_w: zeros(1, d), value_b: [0],
      },
    };
  }

  it('treats missing schema metadata as the unchanged legacy contract', () => {
    const policy = legacyPolicy();
    expect(validatePolicyWeights(policy, 'legacy')).toBe(policy);
    expect(derivePolicyShape(policy)).toEqual({
      policySchema: 1,
      policyVersion: 2,
      buildSlots: 7,
      stateVersion: 7,
      actionDim: RL_ACTION_DIM,
    });
  });

  it('does not change legacy state features when new optional context fields are present', () => {
    const base = ctx();
    const enriched: BotContext = {
      ...base,
      frontierOwned: [{
        id: 'leyline_nexus_1', cost: 55, income: 5, mechanic: 'overcharge',
        growthStacks: 2, digLevel: 0, dormantWaves: 1,
      }],
      versus: {
        opponentLives: 11,
        opponentWave: 9,
        incomingSends: [{ id: 'send_armored', count: 2 }],
        sendIncome: 7,
      },
    };
    expect(extractState(enriched, ARCANE_TOWER_IDS, 8))
      .toEqual(extractState(base, ARCANE_TOWER_IDS, 8));
  });

  it('recognises schema-2 metadata and validates structured shape', () => {
    const structured = parity.policy as PolicyWeights;
    expect(validatePolicyWeights(structured, 'structured')).toBe(structured);
    expect(derivePolicyShape(structured)).toEqual({
      policySchema: 2,
      policyVersion: 2,
      buildSlots: 8,
      stateVersion: 8,
      actionDim: RL_STRUCTURED_HEAD_DIM,
    });
    const broken = JSON.parse(JSON.stringify(structured)) as PolicyWeights;
    (broken.layers as unknown as Record<string, number[][]>).head_build_zone_w =
      structured.layers.head_build_tower_w!;
    expect(() => validatePolicyWeights(broken, 'broken')).toThrow(/head_build_zone/);
  });

  it('rejects schema-2 files without an explicit action contract', () => {
    const structured = {
      ...legacyPolicy(),
      policySchema: 2 as const,
      action_dim: RL_STRUCTURED_HEAD_DIM,
      build_slots: 7,
      base_state_version: 8 as const,
    };
    expect(() => validatePolicyWeights(structured, 'bad-structured'))
      .toThrow(/factorized-v2/);
  });
});

describe('faction action/state contracts', () => {
  it('keeps arcane at 7 slots / 86 actions / 94-dim v7 state', () => {
    expect(buildSlotsForTowers(ARCANE_TOWER_IDS)).toBe(7);
    expect(RL_ACTION_DIM).toBe(86);
    expect(extractState(ctx(), ARCANE_TOWER_IDS, 7)).toHaveLength(RL_STATE_DIM_V7);
  });

  it('gives 8-tower factions 8 slots and one extra base state feature', () => {
    for (const faction of ['mechanical', 'nature', 'aliens'] as const) {
      const towers = RL_FACTION_TOWERS[faction];
      expect(towers).toHaveLength(8);
      expect(buildSlotsForTowers(towers)).toBe(8);
      // 7-slot v7 is 94 dims; the 8th count feature adds one.
      expect(extractState(ctx(), towers, 7)).toHaveLength(RL_STATE_DIM_V7 + 1);
    }
  });

  it('covers every fixed-roster faction with a consistent roster', () => {
    const factions = Object.keys(RL_FACTION_TOWERS);
    expect(factions.length).toBeGreaterThanOrEqual(11);
    for (const faction of factions) {
      const towers = RL_FACTION_TOWERS[faction];
      const slots = buildSlotsForTowers(towers);
      expect(slots).toBeGreaterThanOrEqual(7);
      expect(towers.length).toBeLessThanOrEqual(slots);
      expect(extractState(ctx(), towers, 7)).toHaveLength(
        RL_STATE_DIM_V7 + (slots - 7),
      );
    }
  });
});


const entityParity = entityParityFixture as unknown as {
  headNames: string[]; headSizes: number[]; kindHeads: Record<string, string[]>;
  stateDim: number; policy: unknown;
  cases: { state: number[]; mask: number[]; heads: number[]; logprob: number; value: number }[];
};

const entitySetParity = entitySetParityFixture as unknown as {
  headNames: string[]; headSizes: number[]; kindHeads: Record<string, string[]>;
  stateDim: number; policy: unknown; exportedPolicyBytes: number;
  cases: { state: number[]; mask: number[]; heads: number[]; logprob: number; value: number }[];
};

describe('entity_set_v2 schema-2 policy', () => {
  it('shares the factorized head contract and state-v9 layout', () => {
    expect(entitySetParity.headNames).toEqual([...RL_HEAD_NAMES]);
    expect(entitySetParity.headSizes).toEqual(RL_HEAD_NAMES.map(h => RL_HEAD_SIZES[h]));
    expect(entitySetParity.stateDim).toBe(RL_STRUCTURED_STATE_DIM_V9);
    expect(entitySetParity.exportedPolicyBytes).toBeLessThan(5_000_000);
  });

  it('validates metadata and rejects incompatible fields', () => {
    const policy = entitySetParity.policy as PolicyWeights;
    expect(policy.arch).toBe('entity_set_v2');
    expect(policy.structured_state_version).toBe(9);
    expect(validatePolicyWeights(policy, 'entity-set')).toBe(policy);
    expect(() => validatePolicyWeights(
      { ...policy, placement: 'topk4' } as PolicyWeights, 'entity-set',
    )).toThrow(/placement/);
    expect(() => validatePolicyWeights(
      { ...policy, value_bins: 21 } as PolicyWeights, 'entity-set',
    )).toThrow(/value bins/);
    expect(() => validatePolicyWeights(
      { ...policy, structured_state_version: 8, state_dim: 928 } as PolicyWeights,
      'entity-set',
    )).toThrow(/structured_state_version 9/);
  });

  it('matches Python joint log-prob and value on every kind (parity fixture)', () => {
    const policy = entitySetParity.policy as PolicyWeights;
    let worstLp = 0;
    let worstV = 0;
    for (const c of entitySetParity.cases) {
      const got = structuredLogProb(policy, c.state, c.mask, c.heads);
      worstLp = Math.max(worstLp, Math.abs(got.logprob - c.logprob));
      worstV = Math.max(worstV, Math.abs(got.value - c.value));
      expect(Math.abs(got.logprob - c.logprob)).toBeLessThan(1e-4);
      expect(Math.abs(got.value - c.value)).toBeLessThan(1e-4);
    }
    expect(entitySetParity.cases).toHaveLength(14);
    expect(worstLp).toBeLessThan(1e-4);
    expect(worstV).toBeLessThan(1e-4);
    console.log(`[entity_set_v2] parity max |dlogprob|=${worstLp.toExponential(2)} max |dvalue|=${worstV.toExponential(2)}; policy export ${entitySetParity.exportedPolicyBytes} bytes`);
  });

  it('runs end-to-end in RLBrain, replays the exact log-prob/value, and records soft targets', () => {
    const policy = entitySetParity.policy as PolicyWeights;
    const brain = new RLBrain({
      policyJSON: policy, useLearnedScorer: false, recordTrajectory: true,
      policySeed: 7,
    });
    for (let i = 0; i < 12; i++) brain.decide(ctx());
    const steps = brain.getTrajectory();
    expect(steps).toHaveLength(12);
    for (const step of steps) {
      expect(step.state).toHaveLength(RL_STRUCTURED_STATE_DIM_V9);
      expect(step.mask).toHaveLength(RL_STRUCTURED_HEAD_DIM);
      expect(step.structuredHeads).toHaveLength(RL_HEAD_NAMES.length);
      const replay = structuredLogProb(policy, step.state, step.mask, step.structuredHeads!);
      expect(step.logprob).toBeCloseTo(replay.logprob, 7);
      expect(step.value).toBeCloseTo(replay.value, 7);
    }
    expect(brain.getStructuredStats().decisions).toBe(12);

    const softBrain = new RLBrain({
      policyJSON: policy, useLearnedScorer: false, recordTrajectory: true,
      recordSoftTargets: true, policySeed: 11, deterministic: true,
    });
    for (let i = 0; i < 3; i++) softBrain.decide(ctx());
    for (const step of softBrain.getTrajectory()) {
      expect(step.soft).toBeDefined();
      expect(step.soft!.kind.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 6);
      for (const p of step.soft!.buildZone) {
        if (p.length > 0) expect(p.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 6);
      }
    }
  });

  it('benchmarks single-decision latency on a 61-token board', () => {
    const policy = entitySetParity.policy as PolicyWeights;
    const state = entitySetBenchState as unknown as number[];
    expect(state).toHaveLength(RL_STRUCTURED_STATE_DIM_V9);
    const mask = new Array<number>(RL_STRUCTURED_HEAD_DIM).fill(0);
    // A legal upgrade decision path exercises kind + target + branch heads.
    const kindIdx = RL_ACTION_KINDS.indexOf('upgrade');
    let off = 0;
    for (const h of RL_HEAD_NAMES) {
      const size = RL_HEAD_SIZES[h];
      if (h === 'kind') mask[off + kindIdx] = 1;
      else if (h === 'upgradeTarget') mask.fill(1, off, off + size);
      else if (h === 'branch') mask.fill(1, off, off + size);
      off += size;
    }
    const heads = new Array<number>(RL_HEAD_NAMES.length).fill(-1);
    heads[0] = kindIdx;
    heads[RL_HEAD_NAMES.indexOf('upgradeTarget')] = 0;
    heads[RL_HEAD_NAMES.indexOf('branch')] = 0;
    for (let i = 0; i < 20; i++) structuredLogProb(policy, state, mask, heads);
    const iters = 100;
    const t0 = performance.now();
    for (let i = 0; i < iters; i++) structuredLogProb(policy, state, mask, heads);
    const avgMs = (performance.now() - t0) / iters;
    expect(Number.isFinite(avgMs)).toBe(true);
    expect(avgMs).toBeLessThan(100);
    console.log(`[entity_set_v2] single-decision latency on 61 tokens: ${avgMs.toFixed(2)} ms`);
  });
});

describe('entity-pointer schema-2 policy', () => {
  it('shares the factorized head contract and state v6 layout', () => {
    expect(entityParity.headNames).toEqual([...RL_HEAD_NAMES]);
    expect(entityParity.headSizes).toEqual(RL_HEAD_NAMES.map(h => RL_HEAD_SIZES[h]));
    expect(entityParity.stateDim).toBe(RL_STRUCTURED_STATE_DIM_V6);
  });

  it('matches Python joint log-prob and value on every kind (parity fixture)', () => {
    const policy = entityParity.policy as PolicyWeights;
    expect(policy.arch).toBe('entity_pointer');
    expect(validatePolicyWeights(policy, 'entity')).toBe(policy);
    for (const c of entityParity.cases) {
      const got = structuredLogProb(policy, c.state, c.mask, c.heads);
      expect(got.logprob).toBeCloseTo(c.logprob, 4);
      expect(got.value).toBeCloseTo(c.value, 4);
    }
  });
});

const entityTopkParity = entityTopkParityFixture as unknown as {
  headNames: string[]; headSizes: number[]; kindHeads: Record<string, string[]>;
  stateDim: number; policy: unknown;
  cases: { state: number[]; mask: number[]; heads: number[]; logprob: number; value: number }[];
};

describe('entity-pointer topk4 placement contract', () => {
  it('matches Python joint log-prob and value for build cell-head cases', () => {
    const policy = entityTopkParity.policy as PolicyWeights;
    expect(policy.arch).toBe('entity_pointer');
    expect(policy.placement).toBe('topk4');
    expect(validatePolicyWeights(policy, 'entity-topk')).toBe(policy);
    for (const c of entityTopkParity.cases) {
      const got = structuredLogProb(policy, c.state, c.mask, c.heads);
      expect(got.logprob).toBeCloseTo(c.logprob, 4);
      expect(got.value).toBeCloseTo(c.value, 4);
    }
  });
});

const entityGridParity = entityGridParityFixture as unknown as {
  headNames: string[]; headSizes: number[]; kindHeads: Record<string, string[]>;
  stateDim: number; policy: unknown;
  cases: { state: number[]; mask: number[]; heads: number[]; logprob: number; value: number; cellFeatures?: number[] }[];
};

describe('entity-pointer grid4 placement contract', () => {
  const policy = entityGridParity.policy as PolicyWeights;

  it('validates as state-v6 entity_pointer grid4', () => {
    expect(policy.arch).toBe('entity_pointer');
    expect(policy.placement).toBe('grid4');
    expect(policy.structured_state_version).toBe(6);
    expect(policy.state_dim).toBe(RL_STRUCTURED_STATE_DIM_V6);
    expect(validatePolicyWeights(policy, 'entity-grid4')).toBe(policy);
  });

  it('matches Python joint log-prob and value for build cell-pointer cases', () => {
    for (const c of entityGridParity.cases) {
      const got = structuredLogProb(policy, c.state, c.mask, c.heads, c.cellFeatures);
      expect(got.logprob).toBeCloseTo(c.logprob, 4);
      expect(got.value).toBeCloseTo(c.value, 4);
    }
  });

  it('samples shortlist cells and replays the same log-prob in RLBrain', () => {
    // Force kind=build (index 0) so the grid4 cell head path is exercised
    // regardless of the random fixture trunk's kind preference.
    const buildPolicy = JSON.parse(JSON.stringify(policy)) as PolicyWeights;
    buildPolicy.layers.head_kind_b = [20, -5, -5, -5, -5, -5, -5];
    const brain = new RLBrain({
      policyJSON: buildPolicy, useLearnedScorer: false, recordTrajectory: true,
      policySeed: 1, temperature: 1,
    });
    for (let i = 0; i < 8; i++) brain.decide(ctx());
    const steps = brain.getTrajectory();
    expect(steps.length).toBe(8);
    let builds = 0;
    for (const step of steps) {
      expect(step.state).toHaveLength(RL_STRUCTURED_STATE_DIM_V6);
      const replay = structuredLogProb(
        buildPolicy, step.state, step.mask, step.structuredHeads!, step.cellFeatures,
      );
      expect(step.logprob).toBeCloseTo(replay.logprob, 7);
      expect(step.value).toBeCloseTo(replay.value, 7);
      if (RL_ACTION_KINDS[step.structuredHeads![0]] === 'build') {
        builds++;
        expect(step.cellFeatures).toHaveLength(36);
        const branchIdx = RL_HEAD_NAMES.indexOf('branch');
        expect(step.structuredHeads![branchIdx]).toBeLessThan(4);
      }
    }
    expect(builds).toBeGreaterThan(0);
  });
});


const entityResidualParity = entityResidualParityFixture as unknown as {
  headNames: string[]; headSizes: number[]; kindHeads: Record<string, string[]>;
  stateDim: number; policy: unknown;
  cases: { state: number[]; mask: number[]; heads: number[]; logprob: number; value: number }[];
};

describe('entity-pointer residual placement contract', () => {
  it('validates as state-v6 entity_pointer_residual', () => {
    const policy = entityResidualParity.policy as PolicyWeights;
    expect(policy.arch).toBe('entity_pointer_residual');
    expect(policy.structured_state_version).toBe(6);
    expect(policy.state_dim).toBe(RL_STRUCTURED_STATE_DIM_V6);
    expect(validatePolicyWeights(policy, 'entity-residual')).toBe(policy);
  });

  it('matches Python joint log-prob and value with additive pointer deltas', () => {
    const policy = entityResidualParity.policy as PolicyWeights;
    for (const c of entityResidualParity.cases) {
      const got = structuredLogProb(policy, c.state, c.mask, c.heads);
      expect(got.logprob).toBeCloseTo(c.logprob, 4);
      expect(got.value).toBeCloseTo(c.value, 4);
    }
  });
});

describe('schema-2 structured policy', () => {
  const policy = parity.policy as PolicyWeights;

  it('shares the head contract with the Python trainer', () => {
    expect(parity.headNames).toEqual([...RL_HEAD_NAMES]);
    expect(parity.headSizes).toEqual(RL_HEAD_NAMES.map(h => RL_HEAD_SIZES[h]));
    expect(parity.kindHeads).toEqual(
      Object.fromEntries(RL_ACTION_KINDS.map(k => [k, [...RL_KIND_HEADS[k]]])),
    );
    expect(parity.stateDim).toBe(RL_STRUCTURED_STATE_DIM);
  });

  it('matches Python joint log-prob and value on every kind (parity fixture)', () => {
    expect(parity.cases.length).toBeGreaterThanOrEqual(RL_ACTION_KINDS.length);
    for (const c of parity.cases) {
      const got = structuredLogProb(policy, c.state, c.mask, c.heads);
      expect(got.logprob).toBeCloseTo(c.logprob, 4);
      expect(got.value).toBeCloseTo(c.value, 4);
    }
  });

  it('records the exact log-prob of the action it samples', () => {
    for (const deterministic of [true, false]) {
      for (const c of parity.cases) {
        const masks = Object.fromEntries(RL_HEAD_NAMES.map((h, j) => {
          const lo = RL_HEAD_NAMES.slice(0, j).reduce((s, x) => s + RL_HEAD_SIZES[x], 0);
          return [h, c.mask.slice(lo, lo + RL_HEAD_SIZES[h])];
        })) as unknown as Parameters<typeof sampleStructuredPolicy>[2];
        const sample = sampleStructuredPolicy(policy, c.state, masks, h => masks[h], deterministic);
        const replay = structuredLogProb(policy, c.state, sample.flatMask, sample.heads);
        expect(sample.logprob).toBeCloseTo(replay.logprob, 9);
        expect(encodeStructuredAction(decodeStructuredAction(sample.heads))).toEqual(sample.heads);
      }
    }
  });


  it('feature ablation zeros only the selected appended block', () => {
    const c = ctx();
    const v7 = extractStructuredState(c, ARCANE_TOWER_IDS, 7);
    const v7z = applyFeatureAblation([...v7], 7, { v7: true });
    // v6 prefix preserved, v7 block zeroed.
    expect(v7z.slice(0, RL_STRUCTURED_STATE_DIM_V6)).toEqual(
      v7.slice(0, RL_STRUCTURED_STATE_DIM_V6));
    expect(v7z.slice(RL_STRUCTURED_STATE_DIM_V6, RL_STRUCTURED_STATE_DIM_V7)
      .every(v => v === 0)).toBe(true);

    const v8 = extractStructuredState(c, ARCANE_TOWER_IDS, 8);
    const v8z = applyFeatureAblation([...v8], 8, { v8: true });
    expect(v8z.slice(0, RL_STRUCTURED_STATE_DIM_V7)).toEqual(
      v8.slice(0, RL_STRUCTURED_STATE_DIM_V7));
    expect(v8z.slice(RL_STRUCTURED_STATE_DIM_V7).every(v => v === 0)).toBe(true);

    const v6 = extractStructuredState(c, ARCANE_TOWER_IDS, 6);
    const v6z = applyFeatureAblation([...v6], 6, { v6: true });
    expect(v6z.slice(0, RL_STRUCTURED_STATE_DIM_V5)).toEqual(
      v6.slice(0, RL_STRUCTURED_STATE_DIM_V5));
    expect(v6z.slice(RL_STRUCTURED_STATE_DIM_V5).every(v => v === 0)).toBe(true);
  });

  it('state is the v8 state followed by fixed slot blocks', () => {
    const c = ctx();
    const s = extractStructuredState(c, ARCANE_TOWER_IDS);
    expect(s).toHaveLength(RL_STRUCTURED_STATE_DIM);
    expect(s.slice(0, RL_STRUCTURED_BASE_DIM)).toEqual(extractState(c, ARCANE_TOWER_IDS, 8, 8));
    for (const v of s) expect(Number.isFinite(v)).toBe(true);
    expect(() => extractStructuredState({
      ...c,
      frontierOwned: [{
        id: 'x', cost: 1, income: 1, mechanic: 'bogus' as never,
        growthStacks: 0, digLevel: 0, dormantWaves: 0,
      }],
    }, ARCANE_TOWER_IDS)).toThrow(/unknown frontier mechanic/);
  });

  it('runs end-to-end and records head indices, conditional masks and log-prob', () => {
    const brain = new RLBrain({
      policyJSON: policy, useLearnedScorer: false, recordTrajectory: true,
    });
    for (let i = 0; i < 20; i++) brain.decide(ctx());
    const steps = brain.getTrajectory();
    expect(steps).toHaveLength(20);
    for (const step of steps) {
      expect(step.state).toHaveLength(RL_STRUCTURED_STATE_DIM);
      expect(step.mask).toHaveLength(RL_STRUCTURED_HEAD_DIM);
      expect(step.structuredHeads).toHaveLength(RL_HEAD_NAMES.length);
      const replay = structuredLogProb(policy, step.state, step.mask, step.structuredHeads!);
      expect(step.logprob).toBeCloseTo(replay.logprob, 9);
      expect(step.value).toBeCloseTo(replay.value, 9);
    }
    const stats = brain.getStructuredStats();
    expect(stats.decisions).toBe(20);
  });

  it('masks sends outside Versus and conditions branch masks on the target', () => {
    const c: BotContext = {
      ...ctx(),
      sendOptions: [{ id: 's', name: 's', cost: 10, unlocked: true } as unknown as BotContext['sendOptions'][number]],
      placedTowers: [{
        col: 2, row: 4, towerId: 'arcane_bolt', level: 2,
        upgradeCost: 30, upgradeBranches: ['a', 'b'], branchUpgradeCosts: { a: 40, b: 9999 }, sellValue: 10,
      }],
    };
    expect(computeStructuredActionMasks(c, ARCANE_TOWER_IDS).send[0]).toBe(1);
    const brain = new RLBrain({
      policySchema: RL_POLICY_SCHEMA_STRUCTURED_V2, useLearnedScorer: false, recordTrajectory: true,
    });
    for (let i = 0; i < 200; i++) brain.decide(c);
    const offsets = (h: string) =>
      RL_HEAD_NAMES.slice(0, RL_HEAD_NAMES.indexOf(h as never)).reduce((s, x) => s + RL_HEAD_SIZES[x], 0);
    let upgrades = 0;
    for (const step of brain.getTrajectory()) {
      const heads = step.structuredHeads!;
      expect(RL_ACTION_KINDS[heads[0]]).not.toBe('send');
      if (RL_ACTION_KINDS[heads[0]] === 'upgrade') {
        upgrades++;
        const branch = step.mask.slice(offsets('branch'), offsets('branch') + 4);
        expect(branch).toEqual([1, 1, 0, 0]); // default + branch a affordable, b not
        expect(heads[RL_HEAD_NAMES.indexOf('branch')]).toBeLessThan(2);
      }
    }
    expect(upgrades).toBeGreaterThan(0);
  });

  it('disabledKinds masks a kind off entirely and rejects unknown kinds', () => {
    const brain = new RLBrain({
      policySchema: RL_POLICY_SCHEMA_STRUCTURED_V2, useLearnedScorer: false,
      recordTrajectory: true, disabledKinds: ['sell'],
    });
    for (let i = 0; i < 200; i++) brain.decide(ctx());
    const sellIdx = RL_ACTION_KINDS.indexOf('sell');
    for (const step of brain.getTrajectory()) {
      expect(step.structuredHeads![0]).not.toBe(sellIdx);
      expect(step.mask[sellIdx]).toBe(0);
    }
    expect(() => new RLBrain({ disabledKinds: ['bogus' as never] })).toThrow(/unknown disabled kind/);
    expect(() => new RLBrain({ disabledKinds: ['wait'] })).toThrow(/cannot be disabled/);
  });

  it('policySeed samples from a private RNG and leaves the game RNG untouched', () => {
    const run = (policySeed?: number) => {
      seedRng(1234);
      const brain = new RLBrain({
        policySchema: RL_POLICY_SCHEMA_STRUCTURED_V2, useLearnedScorer: false,
        recordTrajectory: true, policySeed, temperature: 0.5,
      });
      for (let i = 0; i < 50; i++) brain.decide(ctx());
      return { heads: brain.getTrajectory().map(t => t.structuredHeads!.join(',')), next: rng() };
    };
    seedRng(1234);
    const untouched = rng();
    const a = run(7), b = run(7), c = run(8);
    expect(a.next).toBe(untouched);          // game RNG not consumed by sampling
    expect(a.heads).toEqual(b.heads);         // same policy seed -> same samples
    expect(a.heads).not.toEqual(c.heads);     // different seed -> different samples
    expect(run().next).not.toBe(untouched);   // legacy: shares the game RNG
    expect(() => new RLBrain({ temperature: 0 })).toThrow(/temperature/);
  });

  it('state v2 appends per-tower value features after the v1 state', () => {
    const c: BotContext = {
      ...ctx(),
      allPaths: [Array.from({ length: 8 }, (_, i) => ({ col: i, row: 4 }))],
    };
    const v1 = extractStructuredState(c, ARCANE_TOWER_IDS);
    const v2 = extractStructuredState(c, ARCANE_TOWER_IDS, 2);
    expect(v2).toHaveLength(RL_STRUCTURED_STATE_DIM_V2);
    expect(v2.slice(0, RL_STRUCTURED_STATE_DIM)).toEqual(v1);
    const block = v2.slice(RL_STRUCTURED_STATE_DIM);
    // Slot 0 = the bolt next to the path: cells in range, damage per creep
    // and a positive upgrade gain; empty slots are all zero.
    expect(block[0]).toBeGreaterThan(0);
    expect(block[1]).toBeGreaterThan(0);
    expect(block[2]).toBeGreaterThan(0);
    expect(block[3]).toBeGreaterThan(0);
    expect(block.slice(4).every(v => v === 0)).toBe(true);
    const far = towerValueFeatures(
      { ...c, placedTowers: [{ ...c.placedTowers[0], col: 7, row: 11 }] },
      { ...c.placedTowers[0], col: 7, row: 11 },
    );
    expect(far.cells).toBeLessThan(towerValueFeatures(c, c.placedTowers[0]).cells);
  });

  it('state v4 appends endless/map context after the v3 state', () => {
    const c: BotContext = {
      ...ctx(),
      wave: 55,
      matchMode: 'endless',
      waveCap: 60,
      mapId: 'fortress',
    };
    const v3 = extractStructuredState(c, ARCANE_TOWER_IDS, 3);
    const v4 = extractStructuredState(c, ARCANE_TOWER_IDS, 4);
    expect(v4).toHaveLength(RL_STRUCTURED_STATE_DIM_V4);
    expect(v4.slice(0, RL_STRUCTURED_STATE_DIM_V3)).toEqual(v3);
    const b = v4.slice(RL_STRUCTURED_STATE_DIM_V3);
    expect(b[0]).toBeCloseTo(Math.log1p(55) / 6, 6);
    expect(b[1]).toBe(1);   // endless
    expect(b[2]).toBeCloseTo(0.6, 6);
    expect(b[3]).toBe(1);   // mode supplied
    expect(b[4]).toBe(0);
    expect(b[5]).toBe(1);   // fortress is map index 1
    expect(b.slice(6).every(v => v === 0)).toBe(true);
    // Standard mode knows its total waves; a random map sets the last map bit.
    const std = extractStructuredState(
      { ...c, wave: 20, matchMode: 'standard', waveCap: 30, mapId: 'random' },
      ARCANE_TOWER_IDS, 4,
    ).slice(RL_STRUCTURED_STATE_DIM_V3);
    expect(std[1]).toBe(0);
    expect(std[2]).toBeCloseTo(0.3, 6);
    expect(std[12]).toBe(1);
  });

  it('state v6 appends tower definitions and positions after v5', () => {
    const c: BotContext = {
      ...ctx(),
      faction: 'cypherpunk',
      placedTowers: [{
        col: 2, row: 4, towerId: 'cyber_firewall', level: 1,
        upgradeCost: 40, upgradeBranches: [], branchUpgradeCosts: {}, sellValue: 26,
      }],
    };
    const v5 = extractStructuredState(c, RL_FACTION_TOWERS.cypherpunk, 5);
    const v6 = extractStructuredState(c, RL_FACTION_TOWERS.cypherpunk, 6);
    expect(v6).toHaveLength(RL_STRUCTURED_STATE_DIM_V6);
    expect(v6.slice(0, RL_STRUCTURED_STATE_DIM_V5)).toEqual(v5);
    // Build-slot 1 is Firewall: definition index 12 is the firewall flag.
    const fwDef = v6.slice(
      RL_STRUCTURED_STATE_DIM_V5 + 16,
      RL_STRUCTURED_STATE_DIM_V5 + 32,
    );
    expect(fwDef).toHaveLength(16);
    expect(fwDef[12]).toBe(1);
    // Position block starts after 8*16 definition features (32 slots x 2).
    const pos = v6.slice(RL_STRUCTURED_STATE_DIM_V5 + 8 * 16, RL_STRUCTURED_STATE_DIM_V6);
    expect(pos).toHaveLength(64);
    expect(pos[0]).toBeGreaterThan(0);
    expect(pos[1]).toBeGreaterThan(0);
  });

  it('state v7 appends macro, zone and next-3 wave composition features after v6', () => {
    const c = ctx();
    const v6 = extractStructuredState(c, ARCANE_TOWER_IDS, 6);
    const v7 = extractStructuredState(c, ARCANE_TOWER_IDS, 7);
    expect(v7).toHaveLength(RL_STRUCTURED_STATE_DIM_V7);
    expect(v7.slice(0, RL_STRUCTURED_STATE_DIM_V6)).toEqual(v6);
    const block = v7.slice(RL_STRUCTURED_STATE_DIM_V6);
    expect(block).toHaveLength(81);
    expect(block[0] + block[1]).toBeGreaterThan(0); // tower count/levels
    expect(block.slice(0, 6).every(Number.isFinite)).toBe(true);
    expect(block.slice(6).every(v => v >= 0 && v <= 1)).toBe(true);
  });

  it('state v8 appends global readiness and zone role mix after v7', () => {
    const c = ctx();
    const v7 = extractStructuredState(c, ARCANE_TOWER_IDS, 7);
    const v8 = extractStructuredState(c, ARCANE_TOWER_IDS, 8);
    expect(v8).toHaveLength(RL_STRUCTURED_STATE_DIM_V8);
    expect(v8.slice(0, RL_STRUCTURED_STATE_DIM_V7)).toEqual(v7);
    const block = v8.slice(RL_STRUCTURED_STATE_DIM_V7);
    expect(block).toHaveLength(60);
    expect(block.every(v => Number.isFinite(v) && v >= 0 && v <= 1)).toBe(true);
    expect(block[0]).toBeGreaterThan(0); // total tower DPS
  });

  it('state v5 appends firewall beam features after the v4 state', () => {
    const fw = {
      col: 2, row: 4, towerId: 'cyber_firewall', level: 1,
      upgradeCost: 40, upgradeBranches: [], branchUpgradeCosts: {}, sellValue: 26,
    };
    const c: BotContext = {
      ...ctx(),
      faction: 'cypherpunk',
      allPaths: [Array.from({ length: 11 }, (_, col) => ({ col, row: 4 }))],
      placedTowers: [
        { ...fw, col: 2 },
        { ...fw, col: 8 },
        { ...fw, col: 20, row: 20 },
      ],
    };
    const v4 = extractStructuredState(c, RL_FACTION_TOWERS.cypherpunk, 4);
    const v5 = extractStructuredState(c, RL_FACTION_TOWERS.cypherpunk, 5);
    expect(v5).toHaveLength(RL_STRUCTURED_STATE_DIM_V5);
    expect(v5.slice(0, RL_STRUCTURED_STATE_DIM_V4)).toEqual(v4);
    const b = v5.slice(RL_STRUCTURED_STATE_DIM_V4);
    expect(b[0]).toBeCloseTo(1 / 8, 6); // one linked pair
    expect(b[1]).toBeCloseTo(1 / 8, 6); // one unpaired firewall
    expect(b[2]).toBeGreaterThan(0);
    expect(b[3]).toBeGreaterThan(0);
  });

  it('firewall cell picker links a second firewall across the lane', () => {
    const grid = new Grid(undefined, 36, 26);
    const fw = {
      col: 2, row: 2, towerId: 'cyber_firewall', level: 1,
      upgradeCost: 40, upgradeBranches: [], branchUpgradeCosts: {}, sellValue: 26,
    };
    const c: BotContext = {
      ...ctx(),
      faction: 'cypherpunk',
      grid,
      allPaths: [[
        { col: 0, row: 12 }, { col: 1, row: 12 }, { col: 2, row: 12 },
      ]],
      candidateCells: [{ col: 2, row: 22 }, { col: 4, row: 22 }],
      placedTowers: [fw],
    };
    const brain = new RLBrain({ faction: 'cypherpunk', useLearnedScorer: false });
    // (2,22) is directly below the existing firewall across the lane;
    // (4,22) is in the same zone but its beam misses the short path.
    const cell = (brain as any).pickFirewallCellInZone(
      c, { id: 'cyber_firewall' }, 6,
    );
    expect(cell).toEqual({ col: 2, row: 22 });
  });

  it('state v3 appends a wave-horizon block after the v2 state', () => {
    const wave = (n: number, groups: { creepType: string; count: number; hpScale: number }[], isBoss = false) =>
      ({ wave: n, groups: groups.map(g => ({ ...g, speedScale: 1 })), spawnInterval: 300, isBoss });
    const c: BotContext = {
      ...ctx(), wave: 28,
      upcomingWaves: [
        wave(29, [{ creepType: 'armored', count: 30, hpScale: 600 }, { creepType: 'flying', count: 4, hpScale: 600 }]),
        wave(30, [{ creepType: 'boss', count: 1, hpScale: 620 }], true),
      ] as any,
    };
    const v2 = extractStructuredState(c, ARCANE_TOWER_IDS, 2);
    const v3 = extractStructuredState(c, ARCANE_TOWER_IDS, 3);
    expect(v3).toHaveLength(RL_STRUCTURED_STATE_DIM_V3);
    expect(v3.slice(0, RL_STRUCTURED_STATE_DIM_V2)).toEqual(v2);
    const b = v3.slice(RL_STRUCTURED_STATE_DIM_V2);
    expect(b[0]).toBeCloseTo(28 / 40, 6);
    expect(b[1]).toBeCloseTo(Math.log1p(34 * 600) / 12, 6);
    expect(b[2]).toBeCloseTo(0.4, 6);
    expect(b[3]).toBe(0);
    expect(b[4]).toBeCloseTo(34 / 60, 6);
    expect(b[7]).toBe(1); // next-but-one is the boss
    // Last wave: nothing upcoming, the horizon block is zero past wave/40.
    const end = extractStructuredState({ ...c, wave: 30, upcomingWaves: [] }, ARCANE_TOWER_IDS, 3);
    expect(end.slice(RL_STRUCTURED_STATE_DIM_V2 + 1).every(v => v === 0)).toBe(true);
  });

  it('a v1 policy widened to state v2 plays identically', () => {
    const v1 = JSON.parse(readFileSync('ml/desktop/rl/policy-s2-arcane-mix30-best.json', 'utf8'));
    const v2 = JSON.parse(readFileSync('ml/desktop/rl/policy-s2-arcane-mix30-v2init.json', 'utf8'));
    expect(v2.structured_state_version).toBe(2);
    const run = (policyJSON: any) => {
      const b = new RLBrain({
        faction: 'arcane', policyJSON, useLearnedScorer: false, recordTrajectory: true,
        policySeed: 11, disabledKinds: ['sell'],
      });
      for (let i = 0; i < 30; i++) b.decide(ctx());
      return b.getTrajectory().map(t => [t.structuredHeads!.join(','), t.logprob.toFixed(6)]);
    };
    const a = run(v1);
    expect(a.length).toBeGreaterThan(0);
    expect(run(v2)).toEqual(a);
    expect(() => new RLBrain({ policyJSON: { ...v2, state_dim: 441 } })).toThrow(/state_dim/);
  });

  it('pays rewardWaveLate for waves past rewardLateFrom', () => {
    const total = (rewardWaveLate: number) => {
      const b = new RLBrain({
        policySchema: RL_POLICY_SCHEMA_STRUCTURED_V2, useLearnedScorer: false,
        recordTrajectory: true, policySeed: 5, rewardLateFrom: 21, rewardWaveLate,
      });
      b.decide({ ...ctx(), wave: 20 });
      b.decide({ ...ctx(), wave: 23 }); // waves 21-23 cleared: 1 normal, 2 late
      return b.getTrajectory().reduce((s, t) => s + t.reward, 0);
    };
    expect(total(1.1) - total(0.1)).toBeCloseTo(2 * 1.0, 6);
  });

  it('takes temperature and disabled kinds from the shipped policy play block', () => {
    const raw = JSON.parse(readFileSync('public/rl-policies/policy-arcane-s2.json', 'utf8'));
    expect(raw.play).toEqual({ temperature: 0.7, disabledKinds: ['sell'] });
    const brain = new RLBrain({
      faction: 'arcane', policyJSON: raw, useLearnedScorer: false,
      recordTrajectory: true, policySeed: 3,
    });
    expect((brain as any).temperature).toBe(0.7);
    expect((brain as any).disabledKinds).toEqual(['sell']);
    for (let i = 0; i < 40; i++) expect(brain.decide(ctx()).kind).not.toBe('sell');
    const override = new RLBrain({
      faction: 'arcane', policyJSON: raw, useLearnedScorer: false, temperature: 1, disabledKinds: [],
    });
    expect((override as any).temperature).toBe(1);
    expect((override as any).disabledKinds).toEqual([]);
  });

  it('shipped schema-2 policies ignore the (never-trained) public Versus inputs', () => {
    // Headless training never has Versus state, so those input weights stay
    // at their random init; export_live_policy.py zeroes them so a live VS
    // CPU match feeds the policy exactly what it was trained and scored on.
    // The block ends the v1 state in v1-v8 and the global token in v9.
    for (const f of ['aliens', 'arcane', 'mechanical', 'void', 'cypherpunk', 'shared']) {
      const raw = JSON.parse(readFileSync(`public/rl-policies/policy-${f}-s2.json`, 'utf8'));
      const end = raw.structured_state_version === 9 ? RL_STRUCTURED_V9_GLOBAL_DIM : RL_STRUCTURED_STATE_DIM;
      for (const trunk of ['actor_in_w', 'critic_in_w']) {
        for (const row of raw.layers[trunk] as number[][]) {
          for (let c = end - RL_STRUCTURED_VERSUS_DIM; c < end; c++) expect(row[c]).toBe(0);
        }
      }
    }
  }, 20000);

  it('every faction has a policy file, and the shared one loads for each faction it serves', () => {
    for (const f of Object.keys(RL_FACTION_TOWERS)) {
      expect(rlPolicyFiles(f).some(p => existsSync(`public/rl-policies/${p}`)), f).toBe(true);
    }
    const raw = JSON.parse(readFileSync(`public/rl-policies/${RL_SHARED_POLICY_FILE}`, 'utf8'));
    expect(raw.play).toEqual({ temperature: 0.7, disabledKinds: ['sell'] });
    for (const f of RL_SHARED_POLICY_FACTIONS) {
      expect(rlPolicyFiles(f)[0]).toBe(RL_SHARED_POLICY_FILE);
      expect(() => new RLBrain({ faction: f, policyJSON: raw, useLearnedScorer: false }), f).not.toThrow();
    }
  }, 20000);

  it('selling a tower claws back the shaping reward its placement earned', () => {
    const brain = new RLBrain({
      policySchema: RL_POLICY_SCHEMA_STRUCTURED_V2, useLearnedScorer: false,
      recordTrajectory: true, rewardBuildCoef: 0.01,
    });
    const empty: BotContext = { ...ctx(), placedTowers: [] };
    const kinds = (s: { structuredHeads?: number[] }) => RL_ACTION_KINDS[s.structuredHeads![0]];
    // Phase 1: decide until the random policy places a tower.
    let placed: { col: number; row: number; towerId: string } | null = null;
    let placeReward = 0;
    for (let i = 0; i < 500 && !placed; i++) {
      const d = brain.decide(empty);
      if (d.kind === 'place') {
        placed = { col: d.col, row: d.row, towerId: d.type.id };
        placeReward = brain.getTrajectory()[brain.getTrajectory().length - 1].reward;
      }
    }
    expect(placed).not.toBeNull();
    expect(placeReward).toBeGreaterThan(0);
    // Phase 2: that tower now stands; decide until it is sold.
    const built: BotContext = {
      ...ctx(),
      placedTowers: [{
        col: placed!.col, row: placed!.row, towerId: placed!.towerId, level: 1,
        upgradeCost: 0, upgradeBranches: [], branchUpgradeCosts: {}, sellValue: 10,
      }],
      budget: 0, candidateCells: [],
    };
    let sellReward: number | null = null;
    for (let i = 0; i < 500 && sellReward === null; i++) {
      const d = brain.decide(built);
      if (d.kind === 'sell') sellReward = brain.getTrajectory()[brain.getTrajectory().length - 1].reward;
    }
    expect(sellReward).toBeCloseTo(-placeReward, 9);
    expect(brain.getTrajectory().some(s => kinds(s) === 'sell')).toBe(true);
  });
});

describe('RL training-bug regressions (2026-12-20)', () => {
  it('encodes branch-transformed towers as unknown roster, not slot 0', () => {
    const c: BotContext = {
      ...ctx(),
      placedTowers: [{
        col: 2, row: 4, towerId: 'mech_piercer', level: 2,
        upgradeCost: 0, upgradeBranches: [], branchUpgradeCosts: {}, sellValue: 10,
      }],
    };
    const s = extractStructuredState(c, RL_FACTION_TOWERS.mechanical, 8);
    const towerStart = RL_STRUCTURED_BASE_DIM
      + 8 * 3; // build-slot block
    // First tower slot: present=1, roster feature 0 for unknown.
    expect(s[towerStart]).toBe(1);
    expect(s[towerStart + 1]).toBe(0);
    // A normal roster tower encodes its 1-based roster slot.
    const normal = extractStructuredState(ctx(), ARCANE_TOWER_IDS, 8);
    expect(normal[towerStart + 1]).toBeGreaterThan(0);
  });

  it('v8 readiness does not count branch-only upgrade points as maxed', () => {
    const branchOnly = {
      ...ctx(),
      budget: 100,
      placedTowers: [{
        col: 2, row: 4, towerId: 'arcane_bolt', level: 2,
        upgradeCost: 0, upgradeBranches: ['b1'],
        branchUpgradeCosts: { b1: 50 }, sellValue: 10,
      }],
    };
    const linear = {
      ...ctx(),
      budget: 100,
      placedTowers: [{
        col: 2, row: 4, towerId: 'arcane_bolt', level: 2,
        upgradeCost: 50, upgradeBranches: [], branchUpgradeCosts: {}, sellValue: 10,
      }],
    };
    const maxed = {
      ...ctx(),
      budget: 100,
      placedTowers: [{
        col: 2, row: 4, towerId: 'arcane_bolt', level: 5,
        upgradeCost: 0, upgradeBranches: [], branchUpgradeCosts: {}, sellValue: 10,
      }],
    };
    const b = extractStructuredState(branchOnly, ARCANE_TOWER_IDS, 8)
      .slice(RL_STRUCTURED_STATE_DIM_V7);
    const l = extractStructuredState(linear, ARCANE_TOWER_IDS, 8)
      .slice(RL_STRUCTURED_STATE_DIM_V7);
    const m = extractStructuredState(maxed, ARCANE_TOWER_IDS, 8)
      .slice(RL_STRUCTURED_STATE_DIM_V7);
    // global readiness layout: dps, affordable, cheapest, maxed, ...
    expect(b[1]).toBe(l[1]); // both affordable
    expect(b[2]).toBe(l[2]); // both cheapest 50/1000
    expect(b[3]).toBe(0);    // branch-only is NOT maxed
    expect(m[3]).toBe(1 / 32); // truly maxed is
  });

  it('records full soft targets and conditional masks when enabled', () => {
    const brain = new RLBrain({
      policyJSON: parity.policy as PolicyWeights,
      useLearnedScorer: false, recordTrajectory: true,
      recordSoftTargets: true, deterministic: true,
    });
    brain.decide(ctx());
    const step = brain.getTrajectory()[0];
    expect(step.soft).toBeDefined();
    const s = step.soft!;
    expect(s.kind).toHaveLength(RL_HEAD_SIZES.kind);
    expect(s.kind.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 5);
    expect(s.buildTower).toHaveLength(RL_HEAD_SIZES.buildTower);
    // Every legal tower has a zone distribution and matching mask.
    for (let t = 0; t < RL_HEAD_SIZES.buildTower; t++) {
      if (s.buildZoneMasks?.[t]?.some(v => v === 1)) {
        expect(s.buildZone[t]).toHaveLength(RL_HEAD_SIZES.buildZone);
        expect(s.buildZone[t].reduce((a, b) => a + b, 0)).toBeCloseTo(1, 5);
      }
    }
    // Recorded soft distributions recover the sampled joint logprob.
    const replay = structuredLogProb(
      parity.policy as PolicyWeights, step.state, step.mask,
      step.structuredHeads!,
    );
    expect(replay.logprob).toBeCloseTo(step.logprob, 9);
  });

  it('teacher labelling records the teacher on v9 states without changing play', async () => {
    const { mkdtempSync, writeFileSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const file = join(mkdtempSync(join(tmpdir(), 'rl-teacher-')), 'teacher.json');
    writeFileSync(file, JSON.stringify(parity.policy));
    const student = entitySetParity.policy as PolicyWeights;
    const base = {
      useLearnedScorer: false, recordTrajectory: true, recordSoftTargets: true, policySeed: 3,
    };
    const plain = new RLBrain({ ...base, policyJSON: student });
    const labelled = new RLBrain({ ...base, policyJSON: student, teacherPolicyPath: file });
    const teacher = new RLBrain({ ...base, policyPath: file, deterministic: true });
    const teacherV9 = new RLBrain({ ...base, policyPath: file, recordStateVersion: 9 });
    for (let i = 0; i < 4; i++) {
      expect(labelled.decide(ctx())).toEqual(plain.decide(ctx()));
      teacher.decide(ctx());
      teacherV9.decide(ctx());
      const l = labelled.getTrajectory()[i], t = teacher.getTrajectory()[i];
      expect(l.state).toHaveLength(RL_STRUCTURED_STATE_DIM_V9);
      expect(teacherV9.getTrajectory()[i].state).toHaveLength(RL_STRUCTURED_STATE_DIM_V9);
      expect(l.structuredHeads).toEqual(t.structuredHeads);
      expect(l.soft!.kind).toEqual(t.soft!.kind);
      expect(l.mask).toEqual(t.mask);
    }
  });

  it('a scripted plan labels every decision, and plays only when told to', () => {
    const student = entitySetParity.policy as PolicyWeights;
    const base = {
      useLearnedScorer: false, recordTrajectory: true, recordSoftTargets: true,
      policySeed: 3, policyJSON: student,
    };
    const played: string[] = [];
    const script = (acts: boolean) => ({
      acts,
      heads: () => encodeStructuredAction({ kind: 'wait' }),
      played: (_c: BotContext, a: { kind: string }) => { if (acts) played.push(a.kind); },
    });
    const plain = new RLBrain(base);
    const labelled = new RLBrain({ ...base, scripted: script(false) });
    const driven = new RLBrain({ ...base, scripted: script(true) });
    for (let i = 0; i < 4; i++) {
      expect(labelled.decide(ctx())).toEqual(plain.decide(ctx()));
      expect(driven.decide(ctx())).toEqual({ kind: 'skip' });
      for (const b of [labelled, driven]) {
        const s = b.getTrajectory()[i];
        expect(s.structuredAction).toEqual({ kind: 'wait' });
        expect(s.soft!.kind).toEqual(RL_ACTION_KINDS.map(k => (k === 'wait' ? 1 : 0)));
        expect(s.mask).toHaveLength(plain.getTrajectory()[i].mask.length);
      }
    }
    expect(played).toEqual(['wait', 'wait', 'wait', 'wait']);
    expect(() => new RLBrain({ scripted: script(true) })).toThrow(/schema-2/);
  });

  it('marks downgraded actions as executed waits with a wait logprob', () => {
    // A policy that always builds in an empty-candidate context: the
    // action cannot resolve, so the env must record a wait instead.
    const p = {
      ...(parity.policy as any),
      layers: { ...(parity.policy as any).layers },
    };
    const kindIdx = RL_ACTION_KINDS.indexOf('build');
    p.layers.head_kind_b = RL_ACTION_KINDS.map((_, i) => (i === kindIdx ? 50 : -50));
    const brain = new RLBrain({
      policyJSON: p, useLearnedScorer: false, recordTrajectory: true,
      deterministic: true, disabledKinds: ['sell', 'send'],
    });
    // One-cell corridor: blocking the only path cell is illegal, so the
    // sampled build mask is legal but the env cannot execute it.
    const grid = new Grid(undefined, 8, 12);
    for (let c = 0; c < 8; c++) grid.cells[4][c] = c === 3 ? 0 : 1;
    const chokepoint: BotContext = {
      ...ctx(), grid, candidateCells: [{ col: 3, row: 4 }],
      allPaths: [[{ col: 0, row: 4 }, { col: 3, row: 4 }, { col: 7, row: 4 }]],
      budget: 500, placedTowers: [], betweenWaves: true,
    };
    brain.decide(chokepoint);
    const step = brain.getTrajectory()[0];
    expect(step.downgraded).toBe(true);
    expect(step.structuredHeads![0]).toBe(RL_ACTION_KINDS.indexOf('wait'));
    expect(step.structuredAction).toEqual({ kind: 'wait' });
    const replay = structuredLogProb(p, step.state, step.mask, step.structuredHeads!);
    expect(step.logprob).toBeCloseTo(replay.logprob, 9);
  });


  it('finalize pays terminalReward in place of the default +1/-1', () => {
    const run = (terminalReward?: number) => {
      const b = new RLBrain({ policy: null } as any);
      const step = { reward: 0, done: false } as any;
      (b as any).trajectory.push(step);
      b.finalize(false, { terminalReward });
      return step.reward;
    };
    expect(run()).toBe(-1);
    expect(run(1)).toBe(1);
    expect(run(0)).toBe(0);
  });

  it('does not count sell refunds as earned gold income', () => {
    const brain = new RLBrain({
      policySchema: RL_POLICY_SCHEMA_STRUCTURED_V2,
      useLearnedScorer: false, recordTrajectory: true,
      rewardWave: 0, rewardLifePenalty: 0, rewardGoldCoef: 1,
      rewardGoldCap: 1000,
    });
    const step = {
      step: 0, wave: 1, state: [], action: 0, logprob: 0, value: 0,
      reward: 0, mask: [], done: false,
    };
    (brain as any).trajectory = [step];
    (brain as any).window = [{ step, spent: 0 }];
    (brain as any).windowStartWave = 1;
    (brain as any).windowStartGold = 100;
    (brain as any).windowStartLives = 20;
    (brain as any).windowSellRefunds = 200;
    // Budget is 300 only because of the 200 refund; with no real
    // income the wave credit must be 0, not 200.
    (brain as any).settleWindow({
      ...ctx(), wave: 2, budget: 300, lives: 20,
    });
    expect(step.reward).toBeCloseTo(0, 9);

    // Control: without a sell refund, a genuine +200 budget delta is
    // still rewarded as income.
    step.reward = 0;
    (brain as any).window = [{ step, spent: 0 }];
    (brain as any).windowStartGold = 100;
    (brain as any).windowSellRefunds = 0;
    (brain as any).settleWindow({
      ...ctx(), wave: 2, budget: 300, lives: 20,
    });
    expect(step.reward).toBeCloseTo(200, 9);
  });

  it('simulatePlacementState evaluates a blocked-cell post-placement state', async () => {
    const { simulatePlacementState } = await import('./RLBrain');
    const grid = new Grid(undefined, 8, 12);
    const tower = { id: 'arcane_bolt', cost: 25, upgrades: [], sellRefundRatio: 0.5 } as any;
    const c: BotContext = {
      ...ctx(), grid, candidateCells: [{ col: 3, row: 3 }],
      placedTowers: [], allPaths: [[{ col: 0, row: 4 }, { col: 1, row: 4 }]],
    };
    const state = simulatePlacementState(c, 3, 3, tower, ARCANE_TOWER_IDS, 8)!;
    expect(state).not.toBeNull();
    // state v8 global tower-count at the start of the v7 block sees the
    // candidate; the cell is restored afterward (not leaked).
    expect(grid.cells[3][3]).not.toBe(2); // CellType.Tower === 2
    const towerStart = RL_STRUCTURED_BASE_DIM + 8 * 3;
    expect(state[towerStart]).toBe(1);
  });
});

describe('structured state v9 — semantic entity tokens', () => {
  it('towerDefinitionFeaturesV2 is 28-dim, normalized and populated for every tower', () => {
    expect(RL_STRUCTURED_TOWER_DEF_V2_DIM).toBe(28);
    for (const id of Object.keys(TOWER_TYPES)) {
      const f = towerDefinitionFeaturesV2(id);
      expect(f, id).toHaveLength(28);
      for (const v of f) {
        expect(Number.isFinite(v), `${id} finite`).toBe(true);
        expect(v, `${id} range`).toBeGreaterThanOrEqual(0);
        expect(v, `${id} range`).toBeLessThanOrEqual(1);
      }
      // Exactly one role one-hot (slots 7..12).
      expect(f.slice(7, 13).reduce((a, b) => a + b, 0), id).toBeCloseTo(1, 6);
    }
    expect(towerDefinitionFeaturesV2(undefined)).toEqual(new Array(28).fill(0));
    expect(towerDefinitionFeaturesV2('not_a_tower')).toEqual(new Array(28).fill(0));
  });

  it('captures trait families and branch-transformed towers distinctly', () => {
    const f = (id: string) => towerDefinitionFeaturesV2(id);
    // Nature root: slow strength 1 - 0.3 = 0.7.
    expect(f('nature_root')[15]).toBeCloseTo(0.7, 5);
    // Mech shredder: armor shred.
    expect(f('mech_shredder')[16]).toBeGreaterThan(0);
    // Mech flamethrower: splash radius + burn DoT.
    expect(f('mech_flamethrower')[13]).toBeGreaterThan(0);
    expect(f('mech_flamethrower')[18]).toBeGreaterThan(0);
    // Mech tesla: chain lightning.
    expect(f('mech_tesla')[14]).toBeGreaterThan(0);
    // Nature spore: percent-HP poison dot + area aura delivery.
    expect(f('nature_spore')[18]).toBeGreaterThan(0);
    expect(f('nature_spore')[23]).toBeGreaterThan(0);
    // Void gambler: jackpot econ signal.
    expect(f('void_gambler')[19]).toBeGreaterThan(0);
    // Cypherpunk firewall link.
    expect(f('cyber_firewall')[22]).toBe(1);
    // Celestial Acolyte: life-on-kill econ signal.
    expect(f('celestial_acolyte')[19]).toBeGreaterThan(0);
    // Infernal imp: expiring tower; Viper: mobile unit.
    expect(f('infernal_imp')[24]).toBe(1);
    expect(f('nature_viper')[21]).toBe(1);
    // Branch transforms carry their own definition features.
    const turret = f('mech_turret');
    const piercer = f('mech_piercer');
    expect(turret[26]).toBe(1);   // Turret has the L2 branch
    expect(piercer[26]).toBe(0);  // Piercer is a branch terminus
    expect(turret[27]).toBe(0);   // physical
    expect(piercer[27]).toBe(1);  // true_damage
    expect(piercer[4]).toBeGreaterThan(turret[4]); // Piercer base DPS higher
    const bramble = f('nature_bramble');
    const razor = f('nature_razor_bramble');
    expect(bramble[26]).toBe(1);
    expect(razor[26]).toBe(0);
    expect(razor[4]).toBeGreaterThan(bramble[4]);
  });

  it('extractStructuredState v9 emits the 1907-dim token pack with direct per-tower defs', () => {
    expect(structuredStateDim(9)).toBe(RL_STRUCTURED_STATE_DIM_V9);
    expect(RL_STRUCTURED_STATE_DIM_V9).toBe(1907);
    expect(RL_STRUCTURED_V9_GLOBAL_DIM).toBe(75);
    expect(RL_STRUCTURED_V9_BUILD_START).toBe(75);
    expect(RL_STRUCTURED_V9_TOWER_START).toBe(331);
    expect(RL_STRUCTURED_V9_ZONE_START).toBe(1611);
    expect(RL_STRUCTURED_V9_FRONTIER_START).toBe(1827);
    expect(RL_STRUCTURED_V9_ZONE_START + RL_STRUCTURED_V9_ZONE_SLOTS * RL_STRUCTURED_V9_ZONE_TOKEN_DIM)
      .toBe(RL_STRUCTURED_V9_FRONTIER_START);
    expect(RL_STRUCTURED_V9_FRONTIER_START + RL_STRUCTURED_V9_FRONTIER_SLOTS * RL_STRUCTURED_V9_FRONTIER_TOKEN_DIM)
      .toBe(RL_STRUCTURED_STATE_DIM_V9);

    const ids = RL_FACTION_TOWERS.mechanical;
    const grid = new Grid(undefined, 8, 12);
    const makePlaced = (col: number, towerId: string, level: number) => ({
      col, row: 4, towerId, level, upgradeCost: 60,
      upgradeBranches: [] as string[], branchUpgradeCosts: {} as Record<string, number>,
      sellValue: 25,
    });
    const c: BotContext = {
      ...ctx(),
      faction: 'mechanical',
      grid,
      placedTowers: [
        makePlaced(2, 'mech_turret', 2),
        makePlaced(5, 'mech_piercer', 2),
        makePlaced(7, 'mech_wall', 1),
      ],
    };
    const s = extractStructuredState(c, ids, 9);
    expect(s).toHaveLength(RL_STRUCTURED_STATE_DIM_V9);
    for (const v of s) {
      expect(Number.isFinite(v)).toBe(true);
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThanOrEqual(1);
    }

    // Build tokens: one per roster slot, carrying the same def v2 vector.
    const buildToken = (i: number) => s.slice(
      RL_STRUCTURED_V9_BUILD_START + i * RL_STRUCTURED_V9_BUILD_TOKEN_DIM,
      RL_STRUCTURED_V9_BUILD_START + (i + 1) * RL_STRUCTURED_V9_BUILD_TOKEN_DIM,
    );
    for (let i = 0; i < RL_STRUCTURED_V9_BUILD_SLOTS; i++) {
      const tok = buildToken(i);
      if (i < ids.length) {
        expect(tok[0]).toBe(1); // present
        expect(tok.slice(4)).toEqual(towerDefinitionFeaturesV2(ids[i]));
      } else {
        expect(tok.every(v => v === 0)).toBe(true);
      }
    }

    // Placed-tower tokens: 3 present, each with its own towerDefinitionFeaturesV2.
    const towerTokens: number[][] = [];
    for (let i = 0; i < RL_STRUCTURED_V9_TOWER_SLOTS; i++) {
      const tok = s.slice(
        RL_STRUCTURED_V9_TOWER_START + i * RL_STRUCTURED_V9_TOWER_TOKEN_DIM,
        RL_STRUCTURED_V9_TOWER_START + (i + 1) * RL_STRUCTURED_V9_TOWER_TOKEN_DIM,
      );
      if (tok[0] === 1) {
        towerTokens.push(tok);
      } else {
        expect(tok.every(v => v === 0)).toBe(true);
      }
    }
    expect(towerTokens).toHaveLength(3);
    // Level feature (slot 1) is level / 5: two L2 towers and one L1 wall.
    expect(towerTokens.map(tok => tok[1]).sort()).toEqual([0.2, 0.4, 0.4]);
    const defs = towerTokens.map(tok => tok.slice(12));
    const hasDef = (id: string) => defs.some(d => JSON.stringify(d) === JSON.stringify(towerDefinitionFeaturesV2(id)));
    expect(hasDef('mech_turret')).toBe(true);
    // mech_piercer is NOT in the mechanical build roster, yet its placed
    // token still carries its own (true-damage) branch definition.
    expect(ids).not.toContain('mech_piercer');
    expect(hasDef('mech_piercer')).toBe(true);
    expect(hasDef('mech_wall')).toBe(true);
    expect(defs.find(d => JSON.stringify(d) === JSON.stringify(towerDefinitionFeaturesV2('mech_piercer')))![27]).toBe(1);
    expect(defs.find(d => JSON.stringify(d) === JSON.stringify(towerDefinitionFeaturesV2('mech_turret')))![27]).toBe(0);

    // Zone tokens present; no frontier -> zero block.
    expect(s.slice(RL_STRUCTURED_V9_FRONTIER_START).every(v => v === 0)).toBe(true);
    const zoneBlock = s.slice(RL_STRUCTURED_V9_ZONE_START, RL_STRUCTURED_V9_FRONTIER_START);
    expect(zoneBlock.some(v => v > 0)).toBe(true);
  });

  it('build-slot permutation changes only build tokens, never tower tokens', () => {
    const ids = RL_FACTION_TOWERS.mechanical;
    const c: BotContext = {
      ...ctx(),
      faction: 'mechanical',
      grid: new Grid(undefined, 8, 12),
      placedTowers: [
        { col: 2, row: 4, towerId: 'mech_turret', level: 2, upgradeCost: 60,
          upgradeBranches: [], branchUpgradeCosts: {}, sellValue: 25 },
        { col: 5, row: 4, towerId: 'mech_piercer', level: 2, upgradeCost: 70,
          upgradeBranches: [], branchUpgradeCosts: {}, sellValue: 20 },
      ],
    };
    const reversed = [...ids].reverse();
    const a = extractStructuredState(c, ids, 9);
    const b = extractStructuredState(c, reversed, 9);
    const towerBlock = (st: number[]) => st.slice(
      RL_STRUCTURED_V9_TOWER_START,
      RL_STRUCTURED_V9_ZONE_START,
    );
    expect(towerBlock(a)).toEqual(towerBlock(b));
    // Build slot 0 now names the last tower of the original roster.
    expect(a.slice(RL_STRUCTURED_V9_BUILD_START + 4, RL_STRUCTURED_V9_BUILD_START + 4 + 28))
      .toEqual(towerDefinitionFeaturesV2(ids[0]));
    expect(b.slice(RL_STRUCTURED_V9_BUILD_START + 4, RL_STRUCTURED_V9_BUILD_START + 4 + 28))
      .toEqual(towerDefinitionFeaturesV2(ids[ids.length - 1]));
  });
});
