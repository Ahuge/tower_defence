import { readFileSync } from 'node:fs';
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
  RL_STRUCTURED_STATE_DIM, RL_STRUCTURED_BASE_DIM, RL_STRUCTURED_STATE_DIM_V2, RL_STRUCTURED_STATE_DIM_V3, RL_STRUCTURED_STATE_DIM_V4, RL_STRUCTURED_STATE_DIM_V5, RL_STRUCTURED_STATE_DIM_V6, RL_STRUCTURED_STATE_DIM_V7, RL_STRUCTURED_STATE_DIM_V8, RL_STRUCTURED_VERSUS_DIM, towerValueFeatures,
} from './RLBrain';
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
    const VERSUS_START = RL_STRUCTURED_STATE_DIM - RL_STRUCTURED_VERSUS_DIM;
    for (const f of ['arcane', 'mechanical', 'harmonic', 'infernal', 'aliens', 'military', 'cypherpunk', 'void']) {
      const raw = JSON.parse(readFileSync(`public/rl-policies/policy-${f}-s2.json`, 'utf8'));
      for (const trunk of ['actor_in_w', 'critic_in_w']) {
        for (const row of raw.layers[trunk] as number[][]) {
          for (let c = VERSUS_START; c < RL_STRUCTURED_STATE_DIM; c++) expect(row[c]).toBe(0);
        }
      }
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
