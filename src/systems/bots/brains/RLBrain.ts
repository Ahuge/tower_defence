/**
 * RLBrain — policy-network brain for the RL prototype.
 *
 * Two-stage design: the policy (an MLP trained in Python) picks WHAT
 * to do — build one of the faction's towers, save, or upgrade — and
 * WHERE to place a build, at zone granularity. The imitation
 * LearnedScorer then picks the exact cell inside the chosen zone. This
 * brain is the TypeScript half of the shared contract with the Python
 * trainer (see ml/desktop/rl/): the 17-dim state, action space, action
 * masking, reward shaping, and trajectory JSONL format must match
 * exactly.
 *
 * Placement action space (v2): the board is split into 12 zones
 * (6 columns x 2 rows). Build actions are `towerIdx * 12 + zone`, so
 * the policy chooses both the tower and a coarse location. Save and
 * upgrade remain single actions. That is 7*12 + 2 = 86 actions.
 *
 * Faction-parameterized (RL_FACTION_TOWERS): every faction shares one
 * 86-action / 17-dim policy shape. Actions build the faction's towers
 * in cost order; factions with fewer than 7 towers leave the trailing
 * build slots empty (permanently masked, counts always 0).
 * Pass `faction` in RLBrainOptions (default 'arcane').
 *
 * Backward compatibility: v1 policies (action_dim 9) are still
 * loadable. They keep the old 9-action mask/execute path and the old
 * state feature 15 (betweenWaves). New v2 policies use zone actions
 * and state feature 15 = occupied zones / 12.
 *
 * Decision cadence: only between-waves decide() calls act. Mid-wave
 * calls return `skip` without recording — the in-wave decide() the
 * headless runner fires every ~30 ticks is ignored.
 *
 * Reward is computed LAZILY. The reward for a step is only knowable
 * once the next wave resolves (did we clear it? did we leak lives?
 * how much kill gold came in?), so each step is recorded with
 * reward 0 and patched in at the next between-waves decide() call,
 * from the deltas (wave, gold, lives) since that step was recorded.
 * The terminal +1/-1 win/loss bonus is applied by the RUNNER to the
 * last step (see finalize()), not here — the brain never knows when
 * the episode ends.
 *
 * With no policy file the brain acts uniformly at random over valid
 * actions (value 0), for smoke tests.
 */
import { readFileSync } from 'node:fs';
import { BotBrain, BotContext, BotDecision, PlacedTower } from '../BotBrain';
import { TowerType, TOWER_TYPES } from '../../../data/TowerTypes';
import { getTowerRole } from '../../../data/TowerRoles';
import { LearnedScorer } from '../../../../playtest/LearnedScorer';
import { getCachedScorerModel } from './scorerModelLoader';
import { rng } from '../../Rng';

/** Independent mulberry32 stream (same algorithm as systems/Rng) for the
 *  optional private policy RNG. */
function mulberry32(seed: number): () => number {
  let st = seed >>> 0;
  return () => {
    st = (st + 0x6D2B79F5) | 0;
    let t = Math.imul(st ^ (st >>> 15), 1 | st);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
import { CellType } from '../../Grid';
import { findPath, PathPoint } from '../../Pathfinding';
import { scoreMazeCells, pathCellsWithinRange } from '../MazePlanner';
import {
  extractSpatialFeatures, SPATIAL_FEATURE_COUNT,
  extractZoneSpatialFeatures, ZONE_SPATIAL_FEATURE_COUNT,
  extractZoneMazeFeatures, ZONE_MAZE_FEATURE_COUNT,
  extractZoneExposureFeatures, ZONE_EXPOSURE_FEATURE_COUNT,
  extractZoneTopologyFeatures, ZONE_TOPOLOGY_FEATURE_COUNT,
  extractAuraFeatures, AURA_FEATURE_COUNT,
  extractZoneSynergyFeatures, ZONE_SYNERGY_FEATURE_COUNT,
  computeArmyExposure,
} from '../../learning/BoardEncoder';
import {
  DEFAULT_FIREWALL_SPEC, firewallBoardFeatures,
  firewallCandidateCoverage, firewallLinkSpec,
  isFirewallTowerId, placedFirewalls,
} from '../learning/FirewallPlanning';
import {
  cellFeatureVectorForCells,
  PLACEMENT_CELL_FEATURES, PLACEMENT_CELL_SLOTS,
} from '../learning/PlacementFeatures';
import {
  RL_POLICY_SCHEMA_LEGACY, RL_POLICY_SCHEMA_STRUCTURED_V2,
  RL_STRUCTURED_HEAD_DIM, RLPolicySchema,
  RL_ACTION_KINDS, RL_MAX_BUILD_SLOTS, RL_ZONE_DIM as RL_CONTRACT_ZONE_DIM,
  RL_MAX_TOWER_TARGETS, RL_MAX_BRANCH_CHOICES, RL_SEND_SLOTS, RL_FRONTIER_BUY_SLOTS,
  RL_MAX_OWNED_FRONTIER, RL_MANAGE_ACTIONS,
  computeStructuredActionMasks, computeBranchMask, computeManageActionMask,
  orderedPlacedTowers, orderedOwnedFrontier, resolveStructuredAction,
  StructuredRLAction, RLActionMasks, RLFrontierManageAction,
  upgradeChoices, frontierManageActions,
  RL_HEAD_NAMES, RL_HEAD_SIZES, RL_HEAD_PARENTS, RL_KIND_HEADS, RLHeadName,
  decodeStructuredAction, RLActionKind,
} from '../learning/RLActionContract';

/** Arcane tower ids in action order (actions 0-6). Costs from
 *  TowerTypes: bolt 25, frost 35, storm 55, focus 90, drain 120,
 *  meteor 200, nova 700. */
export const ARCANE_TOWER_IDS = [
  'arcane_bolt',
  'arcane_frost',
  'arcane_storm',
  'arcane_focus',
  'arcane_drain',
  'arcane_meteor',
  'arcane_nova',
] as const;

/** Psionic tower ids in action order (actions 0-4; actions 5-6 are
 *  permanently masked — the faction has no 6th/7th tower). Costs:
 *  probe 20, mesmer 45, terror 80, mind_spike 150, overmind 750. */
export const PSIONIC_TOWER_IDS = [
  'psi_probe',
  'psi_mesmer',
  'psi_terror',
  'psi_mind_spike',
  'psi_overmind',
] as const;

/** Build-action tower ids per faction, in action order (matching
 *  FACTIONS[id].towerIds in src/data/Factions.ts). MUST match
 *  the Python side (ml/desktop/rl/env.py FACTION_TOWERS) exactly —
 *  action i builds RL_FACTION_TOWERS[faction][i]. */
export const RL_FACTION_TOWERS: Record<string, readonly string[]> = {
  arcane: ARCANE_TOWER_IDS,
  psionic: PSIONIC_TOWER_IDS,
  mechanical: [
    'mech_wall', 'mech_turret', 'mech_flamethrower', 'mech_tesla',
    'mech_mortar', 'mech_shredder', 'mech_railgun', 'mech_titan',
  ],
  nature: [
    'nature_bramble', 'nature_root', 'nature_viper', 'nature_blossom',
    'nature_spore', 'nature_sunroot', 'nature_vine', 'nature_elder',
  ],
  void: [
    'void_gambler', 'void_spike', 'void_siphon', 'void_rift', 'void_oblivion',
  ],
  military: [
    'mil_sandbag', 'mil_wire', 'mil_rifleman', 'mil_sniper',
    'mil_heavy', 'mil_artillery', 'mil_commander',
  ],
  aliens: [
    'alien_spitter', 'alien_stinger', 'alien_swarm_node', 'alien_acid',
    'alien_hive_spire', 'alien_brood_mother', 'alien_swarmling', 'alien_overmind',
  ],
  cypherpunk: [
    'cyber_ping', 'cyber_firewall', 'cyber_virus', 'cyber_backdoor',
    'cyber_ddos', 'cyber_rootkit', 'cyber_zeroday',
  ],
  infernal: [
    'infernal_imp', 'infernal_hellfire', 'infernal_soul_drain',
    'infernal_bomber', 'infernal_immolate', 'infernal_apocalypse',
  ],
  celestial: [
    'celestial_acolyte', 'celestial_ward', 'celestial_smite',
    'celestial_martyr', 'celestial_prophet', 'celestial_absolution',
  ],
  harmonic: [
    'harmonic_resonator', 'harmonic_amplifier', 'harmonic_quickener',
    'harmonic_reach', 'harmonic_critical_mass', 'harmonic_conduit',
    'harmonic_crescendo',
  ],
};

/** Build slots for a faction's tower roster: 7 for <=7-tower factions
 *  (action_dim 86, backwards-compatible with all existing policies),
 *  8 for 8-tower factions (mechanical, nature, aliens: action_dim 98). */
export function buildSlotsForTowers(towerIds: readonly string[]): number {
  return Math.max(RL_MAX_BUILD_ACTIONS, towerIds.length);
}

/** True when a tower spawns a non-blocking mobile unit (does not alter
 *  grid pathfinding or build maze walls). */
export function isMobileTower(tower?: TowerType): boolean {
  return !!tower?.traits?.some(tr => tr.id === 'mobile_unit');
}

const AURA_TOWER_TOKENS = [
  'focus', 'aura', 'amp', 'blossom', 'ward', 'quickener',
  'reach', 'critical_mass', 'conduit', 'swarm_node', 'backdoor', 'commander',
];
function isAuraTowerId(towerId: string): boolean {
  return AURA_TOWER_TOKENS.some(tok => towerId.includes(tok));
}

/** A tower that actually deals damage — walls and pure support excluded. */
function isDamageTowerId(towerId: string): boolean {
  const def = TOWER_TYPES[towerId];
  if (!def || def.damage <= 0) return false;
  const role = getTowerRole(def);
  return role !== 'aura' && role !== 'wall';
}

/** Action ids for the v2 (zone) action space.
 *
 *  Build actions occupy [0, RL_MAX_BUILD_ACTIONS * RL_ZONE_DIM):
 *  `towerIdx * RL_ZONE_DIM + zone`, where zone is
 *  `rowBucket * RL_ZONE_COLS + colBucket` on a 6x2 grid over the
 *  board. Save and upgrade are the final two actions.
 *
 *  v1 policies (action_dim 9) use the legacy ids RL_ACTION_SAVE_V1 /
 *  RL_ACTION_UPGRADE_V1 instead. */
export const RL_GRID_COLS = 36;
export const RL_GRID_ROWS = 26;
export const RL_ZONE_COLS = 6;
export const RL_ZONE_ROWS = 2;
export const RL_ZONE_DIM = RL_ZONE_COLS * RL_ZONE_ROWS; // 12
export const RL_MAX_BUILD_ACTIONS = 7;
export const RL_ACTION_SAVE = RL_MAX_BUILD_ACTIONS * RL_ZONE_DIM; // 84
export const RL_ACTION_UPGRADE = RL_ACTION_SAVE + 1; // 85
export const RL_ACTION_DIM = RL_ACTION_UPGRADE + 1; // 86
export const RL_STATE_DIM = 17;
/** v3: v2's 17 features + the decision-relevant spatial aggregates
 *  from BoardEncoder (path coverage, maze potential, best-cell
 *  coverage, tower-to-lane distance, exit coverage). Policies pin
 *  their version via state_dim: 17 → v1/v2, RL_STATE_DIM_V3 → v3. */
export const RL_STATE_DIM_V3 = RL_STATE_DIM + SPATIAL_FEATURE_COUNT; // 22
/** v4: v3's 22 features + 24 per-zone spatial features (12 zone tower
 *  densities + 12 zone path-coverage potentials). Gives the policy explicit
 *  awareness of which zones are saturated or cover the lane. */
export const RL_STATE_DIM_V4 = RL_STATE_DIM_V3 + ZONE_SPATIAL_FEATURE_COUNT; // 46
/** v5: v4's 46 features + 12 per-zone mazing potential features (max ΔL
 *  path-length gain achievable in each zone). Lets the policy see which
 *  zones have open choke points that will lengthen the creep path. */
export const RL_STATE_DIM_V5 = RL_STATE_DIM_V4 + ZONE_MAZE_FEATURE_COUNT; // 58
/** v6: v5's 58 features + 12 per-zone post-placement Total Army Exposure
 *  gain features (max ΔE = existing towers' gained path coverage on the
 *  simulated new path P_new plus the new tower's coverage on P_new). */
export const RL_STATE_DIM_V6 = RL_STATE_DIM_V5 + ZONE_EXPOSURE_FEATURE_COUNT; // 70
/** v7: v6's 70 features + 24 per-zone map topology features (12 zone exit
 *  proximity + 12 zone multi-lane path traffic fraction). Enables a single
 *  policy to read exit location & lane convergence across all maps. */
export const RL_STATE_DIM_V7 = RL_STATE_DIM_V6 + ZONE_TOPOLOGY_FEATURE_COUNT; // 94
/** v8: v7's 94 features + aura-synergy & short-range coverage features
 *  (4 global aura-network aggregates + 12 per-zone aura coverage + 12
 *  per-zone short-range coverage potentials). Lets the policy model
 *  aura-stacking factions (Harmonic) and corner flamethrower play. */
export const RL_STATE_DIM_V8 = RL_STATE_DIM_V7 + AURA_FEATURE_COUNT +
  ZONE_SYNERGY_FEATURE_COUNT; // 122
/** Schema-2 (factorized-v2) fixed state. Keep in sync with
 *  STRUCTURED_* in ml/desktop/rl/env.py. Layout:
 *   base       v8 state at 8 build slots (RL_STATE_DIM_V8 + 1 = 123) — a
 *              strict superset of what the legacy v8 policies see
 *   buildSlots 8 x (available, affordable, cost/1000)
 *   towers     32 x (present, roster slot, level, upgrade affordable,
 *              cheapest upgrade cost, sell value, zone), canonical order
 *   frontier   8 x (present, mechanic one-hot x5, actionable, income)
 *   versus     (present, opp lives, opp wave, send income, incoming
 *              creeps, wave lead)
 */
export const RL_STRUCTURED_BUILD_SLOTS = RL_MAX_BUILD_SLOTS;
export const RL_STRUCTURED_BASE_DIM =
  RL_STATE_DIM_V8 + (RL_STRUCTURED_BUILD_SLOTS - RL_MAX_BUILD_ACTIONS);
export const RL_STRUCTURED_BUILD_SLOT_DIM = 3;
export const RL_STRUCTURED_TOWER_SLOT_DIM = 7;
export const RL_FRONTIER_MECHANICS = ['steady', 'overcharge', 'dig', 'grow', 'gamble'] as const;
export const RL_STRUCTURED_FRONTIER_SLOT_DIM = 1 + RL_FRONTIER_MECHANICS.length + 2;
export const RL_STRUCTURED_VERSUS_DIM = 6;
export const RL_STRUCTURED_STATE_DIM =
  RL_STRUCTURED_BASE_DIM +
  RL_STRUCTURED_BUILD_SLOTS * RL_STRUCTURED_BUILD_SLOT_DIM +
  RL_MAX_TOWER_TARGETS * RL_STRUCTURED_TOWER_SLOT_DIM +
  RL_MAX_OWNED_FRONTIER * RL_STRUCTURED_FRONTIER_SLOT_DIM +
  RL_STRUCTURED_VERSUS_DIM; // 441
/** Structured state v2 appends, per tower slot (same canonical order),
 *  the tower's value in its spot in the maze, so the upgrade-target head
 *  can tell a tower on a switchback from one in a corner:
 *    cells       path cells within range (all lanes) / 40
 *    dmgPerCreep log1p(dps x cells) / 10 at the current level: the damage
 *                each passing creep is expected to take from it
 *    upgGain     log1p(extra dmgPerCreep of its best upgrade) / 10
 *    upgValue    log1p(100 x upgGain-raw / cheapest upgrade cost) / 10
 *  Appended at the end so v1 policies widen with zero input weights. */
export const RL_STRUCTURED_TOWER_VALUE_DIM = 4;
export const RL_STRUCTURED_STATE_DIM_V2 =
  RL_STRUCTURED_STATE_DIM + RL_MAX_TOWER_TARGETS * RL_STRUCTURED_TOWER_VALUE_DIM; // 569
/** Structured state v3: v2 plus a wave-horizon block, so long matches are
 *  visible past wave 20 (v1's wave input is wave/20, clamped):
 *    wave/40
 *    for each of the next two upcoming waves (zeros when there is none,
 *    which also marks the end of the match):
 *      log1p(sum of count x hpScale) / 12, flying count / 10, boss 0/1,
 *      creep count / 60
 *  Appended at the end so v2 policies widen with zero input weights. */
export const RL_STRUCTURED_WAVE_DIM = 9;
export const RL_STRUCTURED_STATE_DIM_V3 = RL_STRUCTURED_STATE_DIM_V2 + RL_STRUCTURED_WAVE_DIM; // 578
/** Structured state v4: v3 plus wave/mode/map context for endless and
 *  map-specialised policies. Appended at the end so v3 policies widen
 *  with zero input weights.
 *    log1p(wave) / 6                 unclamped wave (endless past 40)
 *    endless 0/1                     ctx.matchMode === 'endless'
 *    waveCap / 100                   standard total waves or endless cap
 *    modeKnown 0/1                   ctx.matchMode was supplied
 *    map one-hot x 9                 MAP_IDS order (last = 'random')
 */
export const RL_STRUCTURED_MAP_IDS = [
  'crossroads', 'fortress', 'gauntlet', 'islands', 'plains',
  'serpentine', 'siege', 'spiral', 'random',
] as const;
export const RL_STRUCTURED_V4_DIM = 4 + RL_STRUCTURED_MAP_IDS.length; // 13
export const RL_STRUCTURED_STATE_DIM_V4 = RL_STRUCTURED_STATE_DIM_V3 + RL_STRUCTURED_V4_DIM; // 591
/** Structured state v5: v4 plus firewall beam state (Cypherpunk):
 *    linkedPairs / 8, unpairedFirewalls / 8, beamCoverageTiles / 20,
 *    log1p(beamCoverageTiles x firewallDps) / 10
 *  Firewall itself has damage 0 so its v2 tower-value entries are all
 *  zero; these let the policy see when a pair is live and how much of
 *  the lane its beam covers. */
export const RL_STRUCTURED_FIREWALL_DIM = 4;
export const RL_STRUCTURED_STATE_DIM_V5 = RL_STRUCTURED_STATE_DIM_V4 + RL_STRUCTURED_FIREWALL_DIM; // 595
/** Structured state v6: v5 plus raw tower-definition features for the
 *  8 build slots (8 x 16) and exact tower positions for the 32 tower
 *  slots (32 x 2). The entity/pointer policy consumes these directly:
 *  tower tokens carry a definition embedding (cost, damage, range,
 *  fire rate, DPS, ultimate, role one-hot, firewall/mobile/slow/aura
 *  flags) and column/row; build tokens carry their roster definition.
 *  Order of a definition vector (16):
 *    0 cost/1000, 1 damage/200, 2 range/20, 3 fireRate/3000,
 *    4 dps/200, 5 ultimate 0/1,
 *    6..11 role one-hot [wall, dps-single, dps-splash, slow, aura, utility],
 *    12 firewall_link, 13 mobile_unit, 14 slow_on_hit, 15 aura role.
 */
export const RL_TOWER_ROLES = [
  'wall', 'dps-single', 'dps-splash', 'slow', 'aura', 'utility',
] as const;
export const RL_STRUCTURED_TOWER_DEF_DIM = 16;
export const RL_STRUCTURED_TOWER_POS_DIM = 2;
export const RL_STRUCTURED_DEF_BLOCK_DIM =
  RL_STRUCTURED_BUILD_SLOTS * RL_STRUCTURED_TOWER_DEF_DIM; // 128
export const RL_STRUCTURED_POS_BLOCK_DIM =
  RL_MAX_TOWER_TARGETS * RL_STRUCTURED_TOWER_POS_DIM; // 64
export const RL_STRUCTURED_STATE_DIM_V6 =
  RL_STRUCTURED_STATE_DIM_V5 +
  RL_STRUCTURED_DEF_BLOCK_DIM +
  RL_STRUCTURED_POS_BLOCK_DIM; // 787
/** Structured state v7: v6 plus a zero-initialized-widen-friendly block
 *  of economy/board/wave-composition features for endless and standard
 *  policies (81 dims):
 *    macro (6): tower count/32, total levels/160, total sell value/5000,
 *      total base tower cost/10000, candidate cells/200, on-path candidates/40
 *    per zone x12: candidate cells/50 (12), on-path candidates/10 (12),
 *      placed level sum/30 (12), placed tower DPS/400 (12)
 *    next 3 waves x9: count/60, log1p(total HP)/12, flying/20, armored/10,
 *      shielded/10, swarm/10, evasive/10, splitter/10, boss 0/1
 *  Appended at the end so v6 policies widen with zero input weights. */
export const RL_STRUCTURED_V7_MACRO_DIM = 6;
export const RL_STRUCTURED_V7_ZONE_CAND_DIM = RL_ZONE_DIM; // 12
export const RL_STRUCTURED_V7_ZONE_ONPATH_DIM = RL_ZONE_DIM; // 12
export const RL_STRUCTURED_V7_ZONE_LEVELS_DIM = RL_ZONE_DIM; // 12
export const RL_STRUCTURED_V7_ZONE_DPS_DIM = RL_ZONE_DIM; // 12
export const RL_STRUCTURED_V7_WAVES = 3;
export const RL_STRUCTURED_V7_WAVE_DETAIL_DIM = 9;
export const RL_STRUCTURED_V7_DIM =
  RL_STRUCTURED_V7_MACRO_DIM + RL_STRUCTURED_V7_ZONE_CAND_DIM +
  RL_STRUCTURED_V7_ZONE_ONPATH_DIM + RL_STRUCTURED_V7_ZONE_LEVELS_DIM +
  RL_STRUCTURED_V7_ZONE_DPS_DIM +
  RL_STRUCTURED_V7_WAVES * RL_STRUCTURED_V7_WAVE_DETAIL_DIM; // 81
export const RL_STRUCTURED_STATE_DIM_V7 =
  RL_STRUCTURED_STATE_DIM_V6 + RL_STRUCTURED_V7_DIM; // 868
/** Structured state v8: v7 plus global readiness/economy (12) and per-zone
 *  placed tower role mix (12 zones x 4 roles = 48) -> 60 dims:
 *    global: total tower DPS/1000, affordable upgrades/32, cheapest
 *      upgrade cost/1000, max-level towers/32, total upgrade cost/5000,
 *      total placed tower path coverage/400, average level/5, mobile
 *      count/8, aura count/8, frontier owned/8, frontier income/100,
 *      frontier growth stacks/20
 *    per zone: wall, damage, slow, other role counts / 8.
 *  Appended at the end so v7 policies widen with zero input weights. */
export const RL_STRUCTURED_V8_GLOBAL_DIM = 12;
export const RL_STRUCTURED_V8_ZONE_ROLES = 4;
export const RL_STRUCTURED_V8_DIM =
  RL_STRUCTURED_V8_GLOBAL_DIM + RL_ZONE_DIM * RL_STRUCTURED_V8_ZONE_ROLES; // 60
export const RL_STRUCTURED_STATE_DIM_V8 =
  RL_STRUCTURED_STATE_DIM_V7 + RL_STRUCTURED_V8_DIM; // 928
/** Candidate-cell feature bank used by the grid4 placement head. */
export const RL_STRUCTURED_CELL_TOKEN_DIM = PLACEMENT_CELL_FEATURES; // 9
export const RL_STRUCTURED_BUILD_TOKEN_DIM =
  RL_STRUCTURED_BUILD_SLOT_DIM + RL_STRUCTURED_TOWER_DEF_DIM; // 19
export const RL_STRUCTURED_TOWER_TOKEN_DIM =
  RL_STRUCTURED_TOWER_SLOT_DIM + RL_STRUCTURED_TOWER_VALUE_DIM +
  RL_STRUCTURED_TOWER_POS_DIM + RL_STRUCTURED_TOWER_DEF_DIM; // 29
export const RL_STRUCTURED_FRONTIER_TOKEN_DIM = RL_STRUCTURED_FRONTIER_SLOT_DIM; // 8
export const RL_STRUCTURED_ZONE_TOKEN_DIM = 8;
/** Heads that become pointer/query heads in the entity_pointer arch. */
export const ENTITY_POINTER_HEADS: ReadonlySet<RLHeadName> = new Set<RLHeadName>([
  'buildTower', 'upgradeTarget', 'sellTarget', 'manageTarget',
]);
export type RLStructuredStateVersion = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;
export function structuredStateDim(version: RLStructuredStateVersion): number {
  if (version === 8) return RL_STRUCTURED_STATE_DIM_V8;
  if (version === 7) return RL_STRUCTURED_STATE_DIM_V7;
  if (version === 6) return RL_STRUCTURED_STATE_DIM_V6;
  if (version === 5) return RL_STRUCTURED_STATE_DIM_V5;
  if (version === 4) return RL_STRUCTURED_STATE_DIM_V4;
  if (version === 3) return RL_STRUCTURED_STATE_DIM_V3;
  return version === 2 ? RL_STRUCTURED_STATE_DIM_V2 : RL_STRUCTURED_STATE_DIM;
}

/** Fixed tower-definition feature vector for the state v6 build block.
 *  Shared by the TS policy and mirrored dimensionally in Python. */
export function towerDefinitionFeatures(towerId?: string): number[] {
  const zeros = new Array<number>(RL_STRUCTURED_TOWER_DEF_DIM).fill(0);
  if (!towerId) return zeros;
  const def = TOWER_TYPES[towerId];
  if (!def) return zeros;
  const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
  const dps = def.damage > 0
    ? def.damage / Math.max(0.05, (def.fireRate || 1000) / 1000)
    : 0;
  const role = getTowerRole(def);
  const traits = def.traits ?? [];
  const hasTraitId = (id: string) => traits.some((tr: any) => tr.id === id) ? 1 : 0;
  return [
    clamp01(def.cost / 1000),
    clamp01(def.damage / 200),
    clamp01(def.range / 20),
    clamp01((def.fireRate || 0) / 3000),
    clamp01(dps / 200),
    def.ultimate ? 1 : 0,
    ...RL_TOWER_ROLES.map(r => r === role ? 1 : 0),
    hasTraitId('firewall_link'),
    hasTraitId('mobile_unit'),
    hasTraitId('slow_on_hit'),
    role === 'aura' ? 1 : 0,
  ];
}
/** Legacy 9-action space: actions 0-6 build, 7 save, 8 upgrade. */
export const RL_ACTION_DIM_V1 = 9;
export const RL_ACTION_SAVE_V1 = 7;
export const RL_ACTION_UPGRADE_V1 = 8;

/** Geometry-derived per-zone serpentine scaffold computed once per match
 *  from the map's grid dimensions, entries, exits, obstacles, and initial
 *  creep paths. Works on ANY map topology (open horizontal, multi-lane,
 *  center-exit fortress/gauntlet, pre-walled serpentine/spiral, random).
 *
 *  Why a scaffold prior is needed alongside single-step A* (ΔL, ΔE):
 *  On open maps, single-step A* pathfinding cannot discover a multi-tower
 *  U-turn until the entire boundary rail sealing one side to a map edge or
 *  obstacle is complete — the first 5 towers of a 6-tower U-turn have
 *  single-step ΔL = 0, and only the 6th tower unlocks ΔL = +14. Generating
 *  1-tile-separated switchback rails & alternating perpendicular baffles
 *  along each zone's actual local creep-path flow gives single-step
 *  evaluation a progressive gradient toward multi-pass corridors without
 *  hardcoding coordinates to a single map. */
export interface DynamicZoneScaffold {
  /** Ordered preferred mazing cells per zone (0..RL_ZONE_DIM-1). */
  scaffolds: Map<number, (readonly [number, number])[]>;
  /** True when the local creep path through zone z flows predominantly
   *  horizontally (dx >= dy); false when predominantly vertical. */
  horizontalByZone: Map<number, boolean>;
  /** Column sectors (0..RL_ZONE_COLS-1) where an active path runs directly
   *  along the horizontal zone seam (rows midRow-1..midRow), so switchbacks
   *  may include the 2-row seam strip without bleeding into distant lanes. */
  seamCrossedByColSector: Set<number>;
}

export function buildDynamicSerpentineScaffold(
  grid: NonNullable<BotContext['grid']>,
  paths: readonly PathPoint[][],
): DynamicZoneScaffold {
  const cols = grid.cols ?? RL_GRID_COLS;
  const rows = grid.rows ?? RL_GRID_ROWS;
  const midRow = Math.floor(rows / 2);
  const zoneW = cols / RL_ZONE_COLS;
  const zoneH = rows / RL_ZONE_ROWS;

  const terminalSet = new Set<string>();
  const terminals: { col: number; row: number }[] = [];
  for (const e of grid.entries ?? []) {
    terminalSet.add(`${e.col},${e.row}`);
    terminals.push(e);
  }
  for (const x of grid.exits ?? []) {
    terminalSet.add(`${x.col},${x.row}`);
    terminals.push(x);
  }

  // Detect column sectors whose initial path directly hugs the horizontal
  // zone seam (rows midRow-1 .. midRow).
  const seamCrossedByColSector = new Set<number>();
  for (const p of paths) {
    for (const pt of p) {
      if (pt.row === midRow - 1 || pt.row === midRow) {
        seamCrossedByColSector.add(zoneOfCell(pt.col, pt.row, cols, rows) % RL_ZONE_COLS);
      }
    }
  }

  const scaffolds = new Map<number, (readonly [number, number])[]>();
  const horizontalByZone = new Map<number, boolean>();

  for (let z = 0; z < RL_ZONE_DIM; z++) {
    const colSector = z % RL_ZONE_COLS;
    const rowBucket = Math.floor(z / RL_ZONE_COLS);
    const cMin = Math.floor(colSector * zoneW);
    const cMax = Math.min(cols - 1, Math.floor((colSector + 1) * zoneW) - 1);
    const rMin = Math.floor(rowBucket * zoneH);
    const rMax = Math.min(rows - 1, Math.floor((rowBucket + 1) * zoneH) - 1);

    // Measure local path flow direction and anchor coordinate inside/near z.
    let sumDx = 0;
    let sumDy = 0;
    const localRows: number[] = [];
    const localCols: number[] = [];
    for (const p of paths) {
      for (let i = 0; i < p.length; i++) {
        const pt = p[i];
        if (
          pt.col >= cMin - 1 && pt.col <= cMax + 1 &&
          pt.row >= rMin - 1 && pt.row <= rMax + 1
        ) {
          localRows.push(pt.row);
          localCols.push(pt.col);
          if (i + 1 < p.length) {
            sumDx += Math.abs(p[i + 1].col - pt.col);
            sumDy += Math.abs(p[i + 1].row - pt.row);
          }
        }
      }
    }

    // Fallback orientation from global path span if no path enters this zone.
    if (sumDx === 0 && sumDy === 0 && paths.length > 0) {
      for (const p of paths) {
        sumDx += Math.abs(p[p.length - 1].col - p[0].col);
        sumDy += Math.abs(p[p.length - 1].row - p[0].row);
      }
    }
    const horizontal = sumDx >= sumDy;
    horizontalByZone.set(z, horizontal);

    const median = (arr: number[], fallback: number): number => {
      if (arr.length === 0) return fallback;
      const sorted = arr.slice().sort((a, b) => a - b);
      return sorted[Math.floor(sorted.length / 2)];
    };
    const rMid = median(localRows, Math.floor((rMin + rMax) / 2));
    const cMid = median(localCols, Math.floor((cMin + cMax) / 2));

    const cells: [number, number][] = [];
    const seen = new Set<string>();
    const add = (c: number, r: number): void => {
      if (c < 0 || c >= cols || r < 0 || r >= rows) return;
      const k = `${c},${r}`;
      if (seen.has(k) || terminalSet.has(k)) return;
      if (grid.cells[r]?.[c] !== CellType.Empty) return;
      seen.add(k);
      cells.push([c, r]);
    };

    // Check if an edge entry/exit sits inside or on the border of this zone.
    const edgeTerm = terminals.find(t =>
      t.col >= cMin && t.col <= cMax &&
      t.row >= Math.max(0, rMin - 1) && t.row <= Math.min(rows - 1, rMax + 1) &&
      (t.col === 0 || t.col === cols - 1 || t.row === 0 || t.row === rows - 1),
    );

    if (edgeTerm && (edgeTerm.col === 0 || edgeTerm.col === cols - 1)) {
      // 3-pass horizontal switchback pocket anchored to a left/right edge terminal.
      const ec = edgeTerm.col;
      const er = edgeTerm.row;
      const inDir = ec === 0 ? 1 : -1;
      const span = Math.max(3, Math.min(5, cMax - cMin));
      const farC = ec + inDir * span;
      // Expand into this zone's half if there is room, else toward the more open side.
      const preferUp = rowBucket === 0;
      const roomUp = er;
      const roomDown = rows - 1 - er;
      const vDir = preferUp
        ? (roomUp >= 5 ? -1 : 1)
        : (roomDown >= 5 ? 1 : -1);

      // Seal the straight-line bypass on the opposite side + 1st rail on er + vDir
      // (or er itself from ec + inDir inward) to force an immediate U-turn.
      add(ec, er - vDir);
      for (let s = 1; s <= span; s++) add(ec + inDir * s, er);
      for (let s = 1; s <= span; s++) add(ec + inDir * s, er + vDir);
      // Far-end vertical cap stepping 2 rows deeper
      add(farC, er + vDir * 2);
      add(farC, er + vDir * 3);
      // 2nd rail returning toward edge (leaving 1-tile U-turn gap at farC - inDir)
      for (let s = 0; s <= span - 2; s++) add(ec + inDir * s, er + vDir * 3);
      // Near-edge vertical cap stepping 2 rows deeper
      add(ec, er + vDir * 4);
      add(ec, er + vDir * 5);
      // 3rd rail heading back inward (leaving 1-tile U-turn gap at ec + inDir)
      for (let s = 2; s <= span; s++) add(ec + inDir * s, er + vDir * 5);
      // Outer containment rail
      for (let s = 1; s <= span; s++) add(ec + inDir * s, er + vDir * 7);
    } else if (edgeTerm && (edgeTerm.row === 0 || edgeTerm.row === rows - 1)) {
      // 3-pass vertical switchback pocket anchored to a top/bottom edge terminal.
      const ec = edgeTerm.col;
      const er = edgeTerm.row;
      const inDir = er === 0 ? 1 : -1;
      const span = Math.max(3, Math.min(5, rMax - rMin));
      const farR = er + inDir * span;
      const hDir = ec >= Math.floor(cols / 2) ? -1 : 1;

      add(ec - hDir, er);
      for (let s = 1; s <= span; s++) add(ec, er + inDir * s);
      for (let s = 1; s <= span; s++) add(ec + hDir, er + inDir * s);
      add(ec + hDir * 2, farR);
      add(ec + hDir * 3, farR);
      for (let s = 0; s <= span - 2; s++) add(ec + hDir * 3, er + inDir * s);
      add(ec + hDir * 4, er);
      add(ec + hDir * 5, er);
      for (let s = 2; s <= span; s++) add(ec + hDir * 5, er + inDir * s);
    } else if (horizontal) {
      // Interior horizontal corridor: alternating 1-tile-thick vertical baffles
      // every 2 columns + top/bottom containment rails.
      let baffleIdx = 0;
      for (let c = cMin + 1; c <= cMax; c += 2) {
        const upBias = baffleIdx % 2 === 0;
        const offsets = upBias ? [0, -1, -2, -3, 1] : [0, 1, 2, 3, -1];
        for (const dr of offsets) add(c, rMid + dr);
        baffleIdx++;
      }
      const railRow = rowBucket === 0 ? rMid - 4 : rMid + 4;
      const oppRailRow = rowBucket === 0 ? rMid + 3 : rMid - 3;
      for (let c = cMin; c <= cMax; c++) add(c, railRow);
      for (let c = cMin; c <= cMax; c++) add(c, oppRailRow);
    } else {
      // Interior vertical corridor: alternating 1-tile-thick horizontal baffles
      // every 2 rows + left/right containment rails.
      let baffleIdx = 0;
      for (let r = rMin + 1; r <= rMax; r += 2) {
        const leftBias = baffleIdx % 2 === 0;
        const offsets = leftBias ? [0, -1, -2, -3, 1] : [0, 1, 2, 3, -1];
        for (const dc of offsets) add(cMid + dc, r);
        baffleIdx++;
      }
      for (let r = rMin; r <= rMax; r++) add(cMid - 4, r);
      for (let r = rMin; r <= rMax; r++) add(cMid + 4, r);
    }

    scaffolds.set(z, cells);
  }

  return { scaffolds, horizontalByZone, seamCrossedByColSector };
}

/** Zone index of a board cell: rowBucket * ZONE_COLS + colBucket. */
export function zoneOfCell(
  col: number,
  row: number,
  cols: number = RL_GRID_COLS,
  rows: number = RL_GRID_ROWS,
): number {
  const zoneColWidth = cols / RL_ZONE_COLS;
  const zoneRowHeight = rows / RL_ZONE_ROWS;
  const colBucket = Math.min(
    RL_ZONE_COLS - 1,
    Math.max(0, Math.floor(col / zoneColWidth)),
  );
  const rowBucket = Math.min(
    RL_ZONE_ROWS - 1,
    Math.max(0, Math.floor(row / zoneRowHeight)),
  );
  return rowBucket * RL_ZONE_COLS + colBucket;
}

/** One recorded decision step. Serialized by the runner as a JSONL
 *  line with `episode` added (the brain doesn't know its episode). */
export interface TrajectoryStep {
  /** Index within the episode, 0-based. */
  step: number;
  /** Game wave at decision time. Lets the trainer discount per wave
   *  instead of per decision (decisions per wave vary a lot). */
  wave?: number;
  /** State vector. Legacy 17+; schema-2 uses RL_STRUCTURED_STATE_DIM. */
  state: number[];
  /** Legacy flat action id. Schema-2 records 0 and uses structuredHeads. */
  action: number;
  /** log P(action) under the masked policy. */
  logprob: number;
  /** Value-head estimate for the state. 0 under the random policy. */
  value: number;
  /** Shaped reward, patched in lazily at the next decide() call. */
  reward: number;
  /** Action mask at decision time (1 = valid). Legacy: flat, length
   *  action_dim. Schema-2: per-head masks concatenated in RL_HEAD_NAMES
   *  order (length RL_STRUCTURED_HEAD_DIM); the branch / manageAction
   *  segments are the masks conditioned on the target actually chosen. */
  mask: number[];
  /** True only on the last step of the episode (set by finalize). */
  done: boolean;
  /** Schema-2: chosen index per head in RL_HEAD_NAMES order, -1 when the
   *  sampled kind does not use that head. */
  structuredHeads?: number[];
  /** Schema-2: decoded action (debug only; structuredHeads is canonical). */
  structuredAction?: StructuredRLAction;
  /** Schema-2 grid4: 4 x 9 candidate-cell feature bank for a build step. */
  cellFeatures?: number[];
}

export interface RLBrainOptions {
  /** Faction to play (default 'arcane'). Must have an entry in
   *  RL_FACTION_TOWERS. */
  faction?: string;
  /** Run the schema-2 structured contract with no weights (uniform over
   *  each masked head). Ignored when a policy is supplied — the policy's
   *  own policySchema wins. */
  policySchema?: RLPolicySchema;
  /** Schema-2 only: action kinds masked off entirely (e.g. ['sell'] to
   *  compare against legacy policies, which cannot sell). */
  disabledKinds?: readonly RLActionKind[];
  /** Schema-2 state layout when running without a policy (the policy's
   *  own structured_state_version wins otherwise). Default 1. */
  structuredStateVersion?: RLStructuredStateVersion;
  /** Path to a policy weights JSON (see PolicyWeights below). Omit
   *  for uniform-random actions. */
  policyPath?: string;
  /** In-memory policy weights (browser/game path). Takes precedence
   *  over `policyPath` when both are supplied. */
  policyJSON?: PolicyWeights;
  /** Use the Node-only LearnedScorer placement model. Default true;
   *  set false in the browser bundle (no fs access). */
  useLearnedScorer?: boolean;
  /** Argmax over valid actions instead of sampling. */
  deterministic?: boolean;
  /** Optional inference-time placement planning: for flat policies, rerank
   *  the hand picker's top candidate cells by simulating a placement and
   *  choosing the cell maximizing the learned value head. */
  planningCells?: boolean;
  /** Softmax temperature for sampled (non-deterministic) play. 1 is the
   *  trained distribution; <1 sharpens toward argmax. Ignored when
   *  deterministic. Default 1. */
  temperature?: number;
  /** Seed for a private policy RNG. When set, action sampling draws
   *  from it instead of the shared game RNG, so sampled play neither
   *  perturbs the match's own randomness nor repeats identically on
   *  the same match seed. Default: shared game RNG (legacy behaviour). */
  policySeed?: number;
  /** Record trajectory steps. Default true. */
  recordTrajectory?: boolean;
  /** Reward shaping coefficients. Defaults match the originals.
   *  Override via env vars in run_episode.mts for sweeps. */
  rewardWave?: number;
  /** Per-wave reward for waves past `rewardLateFrom` (default: same as
   *  rewardWave). Raising it makes surviving deep into a long match worth
   *  clearly more than dying early, even where the match can't be won. */
  rewardWaveLate?: number;
  /** Last wave paid at rewardWave; later waves pay rewardWaveLate. Default 20. */
  rewardLateFrom?: number;
  rewardGoldCoef?: number;
  rewardGoldCap?: number;
  rewardLifePenalty?: number;
  /** Immediate reward per gold spent on a build/upgrade. Gives the
   *  agent a positive signal for investing in its board so a leak
   *  penalty cannot teach it to hoard. Default 0.002 (a 20-gold
   *  probe = +0.04, a 200-gold meteor = +0.4). */
  rewardBuildCoef?: number;
  /** Immediate reward per tile of creep-path extension (ΔL > 0) caused
   *  by a placement. Directly reinforces multi-step zig-zag mazing.
   *  Default 0.04 (+2 tile detour = +0.08, +6 tile switchback = +0.24). */
  rewardMazeCoef?: number;
  /** Immediate reward per unit of post-placement Total Army Exposure gain
   *  (ΔE > 0: how many additional path tiles existing towers + the new tower
   *  can fire upon along the simulated post-placement path P_new).
   *  Default 0.005 (+10 tower-tile exposure = +0.05). */
  rewardExposureCoef?: number;
  /** Immediate reward per new in-range (damage tower, aura tower) pair
   *  created by a placement. Teaches aura-stacking factions (Harmonic)
   *  to cluster Resonators inside a stacked aura field. Default 0. */
  rewardAuraCoef?: number;
  /** Immediate reward for placing a damage tower on a high-coverage cell,
   *  weighted by its DPS (damage / fire interval) so short-range
   *  flamethrowers on corners outscore cheap walls. Normalized to
   *  ~1.0 for 200 DPS-tiles. Default 0. */
  rewardCoverageCoef?: number;
  /** State feature version: 2 (default, 17 dims), 3 (22 dims, adds
   *  the spatial aggregates), 4 (46 dims, adds per-zone spatial
   *  features), 5 (58 dims, adds per-zone mazing potential),
   *  6 (70 dims, adds per-zone post-placement Total Army Exposure gain),
   *  7 (94 dims, adds per-zone exit proximity & lane traffic), or
   *  8 (122 dims, adds aura synergy & short-range coverage).
   *  A loaded policy's own state_dim wins over this — an
   *  old policy must keep seeing its old inputs. */
  stateVersion?: 2 | 3 | 4 | 5 | 6 | 7 | 8;
}

/** Policy weights JSON, produced by the Python trainer.
 *  All weight matrices are [out][in] row-major.
 *  Supports both legacy shared-trunk (`shared` or omitted) and
 *  decoupled actor-critic with residual blocks (`decoupled_res`). */
export interface PolicyWeights {
  /** Missing = legacy schema 1. Schema 2 uses factorized action heads;
   *  it is never silently interpreted as a legacy flat policy. */
  policySchema?: RLPolicySchema;
  actionContract?: 'legacy-zone' | 'factorized-v2';
  /** Optional play settings that travel with the weights (written by
   *  export_live_policy.py): the temperature and disabled action kinds
   *  the policy was scored with. Explicit RLBrainOptions win. */
  play?: { temperature?: number; disabledKinds?: RLActionKind[] };
  /** Schema-2 state layout version (missing = 1, 441 dims; 2 adds the
   *  per-tower value block, 569 dims). */
  structured_state_version?: RLStructuredStateVersion;
  /** Entity-pointer placement mode. 'topk4' reuses the 4-wide branch
   *  head as a cell shortlist choice after buildTower + buildZone;
   *  'grid4' scores the chosen shortlist cells' geometry features with a
   *  learned cell pointer head conditioned on tower + zone. */
  placement?: 'topk4' | 'grid4';
  /** Schema 2 metadata. Legacy files continue to derive these from dims. */
  build_slots?: number;
  base_state_version?: 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;
  arch?: 'shared' | 'decoupled_res' | 'decoupled_res_factorized' | 'entity_pointer' | 'entity_pointer_residual';
  state_dim: number;
  hidden: number[];
  action_dim: number;
  layers: {
    // Legacy shared trunk
    trunk1_w?: number[][];
    trunk1_b?: number[];
    trunk2_w?: number[][];
    trunk2_b?: number[];
    // Decoupled actor-critic + residual blocks
    actor_in_w?: number[][];
    actor_in_b?: number[];
    actor_res1_w?: number[][];
    actor_res1_b?: number[];
    actor_res2_w?: number[][];
    actor_res2_b?: number[];
    critic_in_w?: number[][];
    critic_in_b?: number[];
    critic_res1_w?: number[][];
    critic_res1_b?: number[];
    critic_res2_w?: number[][];
    critic_res2_b?: number[];
    // Legacy flat head
    policy_w?: number[][];
    policy_b?: number[];
    // Schema-2 factorized heads (state-conditioned; target-conditioned masks applied at sample time)
    head_kind_w?: number[][]; head_kind_b?: number[];
    head_build_tower_w?: number[][]; head_build_tower_b?: number[];
    head_build_zone_w?: number[][]; head_build_zone_b?: number[];
    head_upgrade_target_w?: number[][]; head_upgrade_target_b?: number[];
    head_branch_w?: number[][]; head_branch_b?: number[];
    head_sell_target_w?: number[][]; head_sell_target_b?: number[];
    head_send_w?: number[][]; head_send_b?: number[];
    head_frontier_buy_w?: number[][]; head_frontier_buy_b?: number[];
    head_manage_target_w?: number[][]; head_manage_target_b?: number[];
    head_manage_action_w?: number[][]; head_manage_action_b?: number[];
    // Entity/pointer token encoders (schema-2 entity_pointer architecture)
    build_token_w?: number[][]; build_token_b?: number[];
    tower_token_w?: number[][]; tower_token_b?: number[];
    frontier_token_w?: number[][]; frontier_token_b?: number[];
    zone_token_w?: number[][]; zone_token_b?: number[];
    // grid4 cell-placement encoder + query head
    cell_token_w?: number[][]; cell_token_b?: number[];
    cell_head_w?: number[][]; cell_head_b?: number[];
    cell_bias?: number[];
    // Residual entity/pointer query heads (additive over flat base heads)
    res_head_build_zone_w?: number[][]; res_head_build_zone_b?: number[];
    res_head_build_tower_w?: number[][]; res_head_build_tower_b?: number[];
    res_head_upgrade_target_w?: number[][]; res_head_upgrade_target_b?: number[];
    res_head_sell_target_w?: number[][]; res_head_sell_target_b?: number[];
    res_head_manage_target_w?: number[][]; res_head_manage_target_b?: number[];
    value_w: number[][];
    value_b: number[];
  };
}

/** Process-wide caches. The episode runner constructs a fresh RLBrain
 *  per episode; without these it would re-read + JSON.parse the 240 KB
 *  policy file and the 210 KB scorer model every episode (a large
 *  fraction of per-episode wall time on a slow filesystem). Both are
 *  immutable after load, so sharing is safe. */
const policyCache = new Map<string, PolicyWeights>();
const scorerCache = new Map<string, LearnedScorer>();

function loadPolicyCached(path: string): PolicyWeights {
  const hit = policyCache.get(path);
  if (hit) return hit;
  const loaded = loadPolicy(path);
  policyCache.set(path, loaded);
  return loaded;
}

function getScorer(faction: string): PlacementScorer {
  // Browser/game path: a model preloaded via scorerModelLoader.
  const cached = getCachedScorerModel(faction);
  if (cached) return new LearnedScorer([faction], [cached]);
  // Node/headless path: read playtest/models/scorer-<faction>.json.
  if (typeof process !== 'undefined' && process.versions?.node) {
    const hit = scorerCache.get(faction);
    if (hit) return hit;
    const scorer = new LearnedScorer([faction]);
    scorerCache.set(faction, scorer);
    return scorer;
  }
  // Browser without a preloaded model — never construct the fs-backed
  // LearnedScorer (it would throw on node:fs).
  return new NullScorer();
}

/** Minimal scorer contract used by RLBrain placement. */
interface PlacementScorer {
  hasModel(faction: string): boolean;
  score(ctx: BotContext, cell: { col: number; row: number }, tower: TowerType): number;
  /** Optional learned-model best-cell picker (LearnedScorer only). */
  scorerFn?(
    ctx: BotContext,
    tower: TowerType,
    threshold?: number,
    filter?: (cell: { col: number; row: number }) => boolean,
  ): { col: number; row: number } | null;
}

/** Browser-safe no-op scorer: no learned placement model, neutral
 *  scores. Used when `useLearnedScorer: false` (the game bundles
 *  RLBrain without Node's fs-based LearnedScorer models). */
class NullScorer implements PlacementScorer {
  hasModel(_faction: string): boolean { return false; }
  score(_ctx: BotContext, _cell: { col: number; row: number }, _tower: TowerType): number {
    return 0.5;
  }
}

/** One decision in the current between-wave window. `spent` is the
 *  gold this decision committed (0 for save/skip); it weights how much
 *  of the wave outcome this step is credited with.
 *
 *  Why a window and not a single pending step: a between-wave period is
 *  usually several decisions (build, build, upgrade, ... save starts the
 *  wave). The wave outcome only becomes known at the NEXT wave boundary.
 *  The old code credited the last decision only — which is almost always
 *  a *forced* save (mask `000000010`). A forced action has zero policy
 *  gradient, so the wave reward taught the policy nothing, while every
 *  build got exactly 0. Crediting the whole window (weighted by gold
 *  spent) gives the build decisions the signal they need to learn WHICH
 *  tower to build. */
interface PendingStep {
  step: TrajectoryStep;
  spent: number;
}

export class RLBrain implements BotBrain {
  readonly name: string;
  /** Faction this brain plays (its roster drives the action space). */
  readonly faction: string;
  private towerIds: readonly string[];
  private policy: PolicyWeights | null = null;
  /** 1 = legacy 9-action policy, 2 = zone placement (86 actions). */
  private policyVersion: 1 | 2 = 2;
  /** Policy file contract. Missing metadata is legacy schema 1. */
  private policySchema: RLPolicySchema = RL_POLICY_SCHEMA_LEGACY;
  /** State feature version: 1/2 are the 17-dim state, 3 adds the
   *  spatial aggregates (22 dims), 4 adds per-zone spatial features
   *  (46 dims), 5 adds per-zone mazing potential (58 dims), 6 adds
   *  per-zone post-placement Total Army Exposure gain (70 dims), 7 adds
   *  map topology (94 dims), 8 adds aura synergy & short-range coverage
   *  (122 dims). Derived from the policy's state_dim so an old policy
   *  keeps its old inputs. */
  private stateVersion: 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 = 2;
  /** Build slots for this faction (7 for <=7-tower factions, 8 for 8-tower). */
  private buildSlots: number = RL_MAX_BUILD_ACTIONS;
  /** Action-space size for this brain (86 for 7-slot, 98 for 8-slot, 9 for v1). */
  private actionDim: number = RL_ACTION_DIM;
  private deterministic: boolean;
  private planningCells: boolean;
  private temperature: number;
  private policyRng: () => number;
  private recordTrajectory: boolean;
  private scorer: PlacementScorer;
  private warnedNoScorer = false;
  /** Lazily computed once per match from the map's grid & initial creep paths. */
  private dynamicScaffold: DynamicZoneScaffold | null = null;
  /** Top cell candidates from the most recent pickCellInZone call. */
  private lastCellCandidates: { col: number; row: number }[] = [];
  private rewardWave: number;
  private rewardWaveLate: number;
  private rewardLateFrom: number;
  private rewardGoldCoef: number;
  private rewardGoldCap: number;
  private rewardLifePenalty: number;
  private rewardBuildCoef: number;
  private rewardMazeCoef: number;
  private rewardExposureCoef: number;
  private rewardAuraCoef: number;
  private rewardCoverageCoef: number;

  private trajectory: TrajectoryStep[] = [];
  private structuredStats = { decisions: 0, downgraded: 0 };
  private disabledKinds: readonly RLActionKind[] = [];
  private structuredStateVersion: RLStructuredStateVersion = 1;
  /** Last schema-2 state vector fed to the policy (read by the e2e test hook). */
  lastStructuredState: number[] | null = null;
  /** Schema-2: immediate shaping reward credited to each standing tower
   *  (placement + upgrades), keyed by "col,row". Selling a tower claws it
   *  back, so a sell→rebuild loop nets zero shaping instead of farming
   *  the per-placement bonus. */
  private shapingByCell = new Map<string, number>();
  /** Decisions since the last observed wave boundary (see PendingStep). */
  private window: PendingStep[] = [];
  private windowStartWave = 0;
  private windowStartGold = 0;
  private windowStartLives = 0;

  constructor(options: RLBrainOptions = {}) {
    this.faction = options.faction ?? 'arcane';
    const towerIds = RL_FACTION_TOWERS[this.faction];
    if (!towerIds) {
      throw new Error(
        `RLBrain: no tower table for faction ${this.faction} ` +
        `(known: ${Object.keys(RL_FACTION_TOWERS).join(', ')})`,
      );
    }
    this.towerIds = towerIds;
    this.buildSlots = buildSlotsForTowers(towerIds);
    this.actionDim = this.buildSlots * RL_ZONE_DIM + 2;
    this.name = `RL-${this.faction}`;
    this.deterministic = options.deterministic ?? false;
    this.planningCells = options.planningCells === true;
    this.policyRng = options.policySeed === undefined ? rng : mulberry32(options.policySeed);
    this.recordTrajectory = options.recordTrajectory ?? true;
    this.rewardWave = options.rewardWave ?? 0.1;
    this.rewardWaveLate = options.rewardWaveLate ?? this.rewardWave;
    this.rewardLateFrom = options.rewardLateFrom ?? 20;
    this.rewardGoldCoef = options.rewardGoldCoef ?? 0.002;
    this.rewardGoldCap = options.rewardGoldCap ?? 0.2;
    this.rewardLifePenalty = options.rewardLifePenalty ?? 0.5;
    this.rewardBuildCoef = options.rewardBuildCoef ?? 0.002;
    this.rewardMazeCoef = options.rewardMazeCoef ?? 0.04;
    this.rewardExposureCoef = options.rewardExposureCoef ?? 0.005;
    this.rewardAuraCoef = options.rewardAuraCoef ?? 0;
    this.rewardCoverageCoef = options.rewardCoverageCoef ?? 0;
    this.stateVersion = options.stateVersion ?? 2;
    if (options.policySchema !== undefined) this.policySchema = options.policySchema;
    this.structuredStateVersion = options.structuredStateVersion ?? 1;
    if (options.policyJSON) {
      this.policy = validatePolicyWeights(options.policyJSON, 'policyJSON');
      this.applyPolicyShape();
    } else if (options.policyPath) {
      this.policy = loadPolicyCached(options.policyPath);
      this.applyPolicyShape();
    }
    // Play settings: explicit options, else the policy file's own, else defaults.
    const play = this.policy?.play;
    this.temperature = options.temperature ?? play?.temperature ?? 1;
    if (!(this.temperature > 0) || !Number.isFinite(this.temperature)) {
      throw new Error(`RLBrain: temperature must be a positive number, got ${this.temperature}`);
    }
    this.disabledKinds = options.disabledKinds ?? play?.disabledKinds ?? [];
    for (const k of this.disabledKinds) {
      if (!RL_ACTION_KINDS.includes(k)) {
        throw new Error(`RLBrain: unknown disabled kind ${k} (known: ${RL_ACTION_KINDS.join(', ')})`);
      }
      if (k === 'wait') throw new Error('RLBrain: wait cannot be disabled (it ends the build phase)');
    }
    this.scorer = options.useLearnedScorer === false
      ? new NullScorer()
      : getScorer(this.faction);
    if (!this.scorer.hasModel(this.faction) && !this.warnedNoScorer) {
      this.warnedNoScorer = true;
      console.warn(
        `RLBrain: no LearnedScorer model for ${this.faction} — using closest-to-path fallback cells.`,
      );
    }
  }

  /** Derive policy version, build slots, and state feature version
   *  from a loaded policy's declared dimensions. */
  private applyPolicyShape(): void {
    const policy = this.policy;
    if (!policy) return;
    this.structuredStateVersion = policy.structured_state_version ?? 1;
    const shape = derivePolicyShape(policy);
    this.policySchema = shape.policySchema;
    this.policyVersion = shape.policyVersion;
    this.buildSlots = shape.buildSlots;
    this.stateVersion = shape.stateVersion;
    this.actionDim = shape.actionDim;
  }

  decide(ctx: BotContext): BotDecision {
    // Only between-waves decisions. Mid-wave calls return skip
    // without recording — and without settling the window reward,
    // which is only knowable once the wave resolves.
    if (!ctx.betweenWaves) return { kind: 'skip' };

    // If a wave resolved since the last decision, credit the decisions
    // that produced it (wave cleared? gold gained? lives lost?).
    this.settleWindow(ctx);
    if (this.window.length === 0) {
      this.windowStartWave = ctx.wave ?? 0;
      this.windowStartGold = ctx.budget ?? 0;
      this.windowStartLives = ctx.lives ?? 0;
    }

    if (this.policySchema === RL_POLICY_SCHEMA_STRUCTURED_V2) {
      return this.decideStructured(ctx);
    }

    const state = extractState(
      ctx, this.towerIds, this.stateVersion, this.buildSlots,
    );
    const mask = this.computeMask(ctx);
    const { action, logprob, value, probs } = this.chooseAction(state, mask);

    const decision = this.executeAction(ctx, action);
    // executeAction may downgrade a build/upgrade to a save when it
    // can't be carried out (no cell, no upgradable tower); record
    // the action actually executed so the trajectory stays truthful,
    // with the logprob of THAT action under the decision-time policy.
    const executedAction = decision.kind === 'place'
      ? action
      : decision.kind === 'upgrade'
        ? this.upgradeAction
        : this.saveAction;
    const executedLogprob = executedAction === action
      ? logprob
      : Math.log(Math.max(probs[executedAction], 1e-12));

    // Gold this decision will commit — used to weight wave credit.
    let spent = 0;
    let mazeDelta = 0;
    let exposureDelta = 0;
    let auraDelta = 0;
    let dpsCoverage = 0;
    if (decision.kind === 'place') {
      spent = decision.type.cost;
      const impact = computePlacementImpact(ctx, decision.col, decision.row, decision.type);
      mazeDelta = impact.mazeDelta;
      exposureDelta = impact.exposureDelta;
      if (this.rewardAuraCoef !== 0) {
        auraDelta = computeAuraSynergyDelta(
          ctx, decision.col, decision.row, decision.type,
        );
      }
      if (this.rewardCoverageCoef !== 0) {
        dpsCoverage = computeDpsCoverage(
          ctx, decision.col, decision.row, decision.type,
        );
      }
    } else if (decision.kind === 'upgrade') {
      const target = ctx.placedTowers.find(
        t => t.col === decision.col && t.row === decision.row,
      );
      spent = target ? target.upgradeCost : 0;
    }

    if (this.recordTrajectory) {
      const step: TrajectoryStep = {
        step: this.trajectory.length,
        wave: ctx.wave ?? 0,
        state,
        action: executedAction,
        logprob: executedLogprob,
        value,
        // Intrinsic reward for investing in the board + immediate bonus
        // for placements that extend the active creep path (ΔL > 0) and
        // increase Total Army Exposure along the new path (ΔE > 0).
        reward:
          this.rewardBuildCoef * spent +
          this.rewardMazeCoef * mazeDelta +
          this.rewardExposureCoef * exposureDelta +
          (this.rewardAuraCoef !== 0 ? this.rewardAuraCoef * auraDelta : 0) +
          (this.rewardCoverageCoef !== 0 ? this.rewardCoverageCoef *
            Math.min(1, dpsCoverage / 200) : 0),
        mask,
        done: false,
      };
      this.trajectory.push(step);
      this.window.push({ step, spent });
    }

    return decision;
  }

  /** All steps recorded this episode (live references — the runner
   *  patches the terminal reward / done flag onto the last one). */
  getTrajectory(): TrajectoryStep[] {
    return this.trajectory;
  }

  resetTrajectory(): void {
    this.trajectory = [];
    this.shapingByCell.clear();
    this.window = [];
    this.windowStartWave = 0;
    this.windowStartGold = 0;
    this.windowStartLives = 0;
  }

  /**
   * End-of-episode finalization, called by the runner after
   * runMatch returns. Credits the terminal +1 (win) / -1 (loss) to
   * the decisions that led to the final wave (same weighting as the
   * shaped reward), then marks the last step done. The final wave's
   * shaped reward is intentionally left unsettled — the terminal
   * bonus stands in for it.
   */
  finalize(won: boolean): void {
    const last = this.trajectory[this.trajectory.length - 1];
    if (!last) return;
    this.creditWindow(won ? 1.0 : -1.0);
    this.window = [];
    last.done = true;
  }

  // ===== State / mask / policy =====

  /** Save/upgrade action id for the active policy version. */
  private get saveAction(): number {
    return this.policyVersion === 1
      ? RL_ACTION_SAVE_V1
      : this.buildSlots * RL_ZONE_DIM;
  }

  private get upgradeAction(): number {
    return this.policyVersion === 1
      ? RL_ACTION_UPGRADE_V1
      : this.buildSlots * RL_ZONE_DIM + 1;
  }

  // ===== Schema-2 (structured, factorized) path =====

  private decideStructured(ctx: BotContext): BotDecision {
    const state = extractStructuredState(ctx, this.towerIds, this.structuredStateVersion);
    this.lastStructuredState = state;
    const masks = computeStructuredActionMasks(ctx, this.towerIds);
    if (!ctx.versus) masks.send.fill(0);
    masks.kind[RL_ACTION_KINDS.indexOf('send')] = masks.send.some(v => v === 1) ? 1 : 0;
    for (const k of this.disabledKinds) {
      masks.kind[RL_ACTION_KINDS.indexOf(k)] = 0;
      if (k === 'sell') masks.sellTarget.fill(0);
      if (k === 'send') masks.send.fill(0);
    }

    const policy = this.policy as PolicyWeights | null;
    const gridCell = policy?.placement === 'grid4';
    const topkCell = policy?.placement === 'topk4';
    const cellPlacement = gridCell || topkCell;
    const shortlistCache = new Map<string, { col: number; row: number }[]>();
    const cellFeatureCache = new Map<string, number[]>();
    const cellInfoFor = (towerSlot: number, zone: number): { col: number; row: number }[] => {
      const key = `${towerSlot},${zone}`;
      let list = shortlistCache.get(key);
      if (!list) {
        const towerId = this.towerIds[towerSlot];
        const tower = towerId ? TOWER_TYPES[towerId] : undefined;
        list = tower ? this.pickCellCandidatesInZone(ctx, tower, zone) : [];
        shortlistCache.set(key, list);
      }
      return list;
    };
    const cellFeaturesFor = (towerSlot: number, zone: number): number[] => {
      const key = `${towerSlot},${zone}`;
      let feats = cellFeatureCache.get(key);
      if (!feats) {
        feats = cellFeatureVectorForCells(ctx, cellInfoFor(towerSlot, zone));
        cellFeatureCache.set(key, feats);
      }
      return feats;
    };
    const sample = sampleStructuredPolicy(
      policy, state, masks,
      (head, parentIdx) => {
        if (head === 'branch') return computeBranchMask(ctx, parentIdx);
        if (head === 'manageAction') return computeManageActionMask(ctx, parentIdx);
        return masks[head];
      },
      this.deterministic,
      this.temperature,
      this.policyRng,
      cellPlacement
        ? {
            cellMaskFor: (towerSlot, zone) => {
              const list = cellInfoFor(towerSlot, zone);
              return [0, 1, 2, 3].map(i => (i < list.length ? 1 : 0));
            },
            gridCellFeaturesFor: gridCell ? cellFeaturesFor : undefined,
          }
        : undefined,
    );
    const action = decodeStructuredAction(sample.heads);
    const buildCellFeatures = gridCell && action.kind === 'build'
      ? cellFeaturesFor(action.towerSlot, action.zone)
      : undefined;
    let resolved: BotDecision | null;
    if (cellPlacement && action.kind === 'build') {
      const towerId = this.towerIds[action.towerSlot];
      const tower = towerId ? TOWER_TYPES[towerId] : undefined;
      const list = cellInfoFor(action.towerSlot, action.zone);
      const cellSlot = sample.heads[RL_HEAD_NAMES.indexOf('branch')];
      const cell = list[cellSlot];
      resolved = tower && ctx.budget >= tower.cost && cell
        ? { kind: 'place', col: cell.col, row: cell.row, type: tower }
        : null;
    } else if (this.planningCells && policy && action.kind === 'build') {
      const towerId = this.towerIds[action.towerSlot];
      const tower = towerId ? TOWER_TYPES[towerId] : undefined;
      if (tower && ctx.budget >= tower.cost) {
        const cells = this.pickCellCandidatesInZone(ctx, tower, action.zone);
        let best: { col: number; row: number } | null = null;
        let bestVal = -Infinity;
        for (const cell of cells) {
          const simState = simulatePlacementState(
            ctx, cell.col, cell.row, tower, this.towerIds, this.structuredStateVersion,
          );
          if (!simState) continue;
          const v = forwardStructuredTrunk(policy, simState).value;
          if (v > bestVal) { bestVal = v; best = cell; }
        }
        resolved = best
          ? { kind: 'place', col: best.col, row: best.row, type: tower }
          : resolveStructuredAction(ctx, action, {
              towerIds: this.towerIds,
              pickBuildCell: (c, tower2, zone) => this.pickCellInZone(c, tower2, zone),
            });
      } else {
        resolved = resolveStructuredAction(ctx, action, {
          towerIds: this.towerIds,
          pickBuildCell: (c, tower2, zone) => this.pickCellInZone(c, tower2, zone),
        });
      }
    } else {
      resolved = resolveStructuredAction(ctx, action, {
        towerIds: this.towerIds,
        pickBuildCell: (c, tower, zone) => this.pickCellInZone(c, tower, zone),
      });
    }
    this.structuredStats.decisions++;
    if (!resolved) this.structuredStats.downgraded++;
    const decision: BotDecision = resolved ?? { kind: 'skip' };

    let spent = 0;
    let mazeDelta = 0;
    let exposureDelta = 0;
    let auraDelta = 0;
    let dpsCoverage = 0;
    if (decision.kind === 'place') {
      spent = decision.type.cost;
      const impact = computePlacementImpact(ctx, decision.col, decision.row, decision.type);
      mazeDelta = impact.mazeDelta;
      exposureDelta = impact.exposureDelta;
      if (this.rewardAuraCoef !== 0) auraDelta = computeAuraSynergyDelta(ctx, decision.col, decision.row, decision.type);
      if (this.rewardCoverageCoef !== 0) dpsCoverage = computeDpsCoverage(ctx, decision.col, decision.row, decision.type);
    } else if (decision.kind === 'upgrade') {
      const target = ctx.placedTowers.find(t => t.col === decision.col && t.row === decision.row);
      spent = target
        ? (decision.branch ? (target.branchUpgradeCosts[decision.branch] ?? target.upgradeCost) : target.upgradeCost)
        : 0;
    } else if (decision.kind === 'send') {
      spent = ctx.sendOptions.find(o => o.id === decision.sendOptionId)?.cost ?? 0;
    } else if (decision.kind === 'frontier') {
      spent = ctx.frontierOptions.find(o => o.id === decision.buildingId)?.cost ?? 0;
    }

    let shaping =
      this.rewardBuildCoef * spent +
      this.rewardMazeCoef * mazeDelta +
      this.rewardExposureCoef * exposureDelta +
      (this.rewardAuraCoef !== 0 ? this.rewardAuraCoef * auraDelta : 0) +
      (this.rewardCoverageCoef !== 0 ? this.rewardCoverageCoef * Math.min(1, dpsCoverage / 200) : 0);
    if (decision.kind === 'place' || decision.kind === 'upgrade') {
      const key = `${decision.col},${decision.row}`;
      this.shapingByCell.set(key, (this.shapingByCell.get(key) ?? 0) + shaping);
    } else if (decision.kind === 'sell') {
      const key = `${decision.col},${decision.row}`;
      shaping = -(this.shapingByCell.get(key) ?? 0);
      this.shapingByCell.delete(key);
    }

    if (this.recordTrajectory) {
      const step: TrajectoryStep = {
        step: this.trajectory.length,
        wave: ctx.wave ?? 0,
        state,
        action: 0,
        logprob: sample.logprob,
        value: sample.value,
        reward: shaping,
        mask: sample.flatMask,
        done: false,
        structuredHeads: sample.heads,
        structuredAction: action,
        ...(buildCellFeatures ? { cellFeatures: buildCellFeatures } : {}),
      };
      this.trajectory.push(step);
      this.window.push({ step, spent });
    }
    return decision;
  }

  /** Schema-2 decision counters: `downgraded` counts sampled actions the
   *  environment could not execute (e.g. no legal cell in the zone) and
   *  replaced with a skip. Read by the episode runner for eval reports. */
  getStructuredStats(): { decisions: number; downgraded: number } {
    return { ...this.structuredStats };
  }


  /**
   * 17-dim state, canonical order (shared with the Python trainer):
   *   0  wave / 20
   *   1  gold / 1000
   *   2  lives / 100
   *   3  tower_count / 100
   *   4-10  per-tower counts / 20, in the faction's tower order
   *         (trailing slots pad with 0 for factions with < 7 towers)
   *   11 next wave total creep count / 50 (0 if unknown)
   *   12 next wave has armored 0/1
   *   13 next wave has flying 0/1 (creepType contains 'fly')
   *   14 next wave has shielded 0/1
   *   15 v2: occupied zones / 12; v1: betweenWaves 0/1
   *   16 candidate cells / 936 (36x26 grid)
   * Every dim is clamped to [0, 1] — late-game gold / creep counts
   * can exceed their denominators, and the trainer consumes these
   * values as-is.
   */
  private chooseAction(
    state: number[],
    mask: number[],
  ): { action: number; logprob: number; value: number; probs: number[] } {
    const valid = mask.map((m, i) => (m === 1 ? i : -1)).filter(i => i >= 0);
    if (valid.length === 0) {
      // Unreachable in practice (save is always valid), but never
      // crash the match over it.
      const probs = new Array<number>(this.actionDim).fill(0);
      probs[this.saveAction] = 1;
      return { action: this.saveAction, logprob: 0, value: 0, probs };
    }

    if (!this.policy) {
      const action = valid[Math.floor(this.policyRng() * valid.length)];
      const probs = new Array<number>(this.actionDim).fill(0);
      for (const i of valid) probs[i] = 1 / valid.length;
      return { action, logprob: Math.log(1 / valid.length), value: 0, probs };
    }

    const { logits, value } = this.forward(state);
    const masked = logits.map((l, i) => (mask[i] === 1 ? l : -1e9));
    const probs = softmax(masked);
    if (this.deterministic) {
      let best = valid[0];
      for (const i of valid) {
        if (probs[i] > probs[best]) best = i;
      }
      return { action: best, logprob: Math.log(Math.max(probs[best], 1e-12)), value, probs };
    }
    const drawProbs = this.temperature === 1
      ? probs
      : softmax(masked.map(l => l / this.temperature));
    let r = this.policyRng();
    let action = valid[valid.length - 1];
    for (const i of valid) {
      r -= drawProbs[i];
      if (r <= 0) { action = i; break; }
    }
    return { action, logprob: Math.log(Math.max(probs[action], 1e-12)), value, probs };
  }

  private forward(state: number[]): { logits: number[]; value: number } {
    return forwardPolicy(this.policy as PolicyWeights, state);
  }

  /** Public ranking of this brain's action space for one context: the
   *  masked policy probabilities per build action, save, and upgrade.
   *  Used by the in-game PlacementAdvisor so its top picks match what
   *  this brain would actually play. Random policy (no weights) yields
   *  a uniform ranking over the masked actions. */
  rankActions(ctx: BotContext): PolicyRanking {
    const state = extractState(ctx, this.towerIds, this.stateVersion, this.buildSlots);
    const mask = this.computeMask(ctx);
    if (this.policy) {
      return rankPolicyActions(this.policy, this.towerIds, state, mask);
    }
    const valid = mask.map((m, i) => (m === 1 ? i : -1)).filter(i => i >= 0);
    const p = valid.length > 0 ? 1 / valid.length : 0;
    const builds: { towerId: string; zone: number; prob: number }[] = [];
    for (const a of valid) {
      if (a >= this.saveAction) continue;
      const towerIdx = Math.floor(a / RL_ZONE_DIM);
      const towerId = this.towerIds[towerIdx];
      if (towerId) builds.push({ towerId, zone: a % RL_ZONE_DIM, prob: p });
    }
    return {
      builds, saveProb: p, upgradeProb: p,
      buildSlots: this.buildSlots, stateVersion: this.stateVersion,
    };
  }

  /**
   * v2: a build action `tower*ZONE_DIM+zone` is valid iff the tower
   * is affordable AND that zone contains at least one candidate cell.
   * v1: build i is valid iff affordable. Save is always valid;
   * upgrade is valid iff an upgradable affordable tower exists.
   * Trailing build slots beyond the faction's roster are always
   * invalid.
   */
  private computeMask(ctx: BotContext): number[] {
    const mask = new Array<number>(this.actionDim).fill(0);

    if (this.policyVersion === 1) {
      for (let i = 0; i < RL_MAX_BUILD_ACTIONS; i++) {
        const towerId = this.towerIds[i];
        const tower = towerId ? TOWER_TYPES[towerId] : undefined;
        mask[i] = tower && ctx.budget >= tower.cost ? 1 : 0;
      }
      mask[RL_ACTION_SAVE_V1] = 1;
      mask[RL_ACTION_UPGRADE_V1] = this.cheapestUpgradable(ctx) ? 1 : 0;
      return mask;
    }

    // Zones that currently have at least one legal candidate cell.
    const cols = ctx.grid?.cols ?? RL_GRID_COLS;
    const rows = ctx.grid?.rows ?? RL_GRID_ROWS;
    const populatedZones = new Set<number>();
    for (const c of ctx.candidateCells) {
      populatedZones.add(zoneOfCell(c.col, c.row, cols, rows));
    }
    for (let i = 0; i < this.buildSlots; i++) {
      const towerId = this.towerIds[i];
      const tower = towerId ? TOWER_TYPES[towerId] : undefined;
      if (!tower || ctx.budget < tower.cost) continue;
      for (const z of populatedZones) {
        mask[i * RL_ZONE_DIM + z] = 1;
      }
    }
    mask[this.saveAction] = 1;
    mask[this.upgradeAction] = this.cheapestUpgradable(ctx) ? 1 : 0;
    return mask;
  }

  // ===== Action execution =====

  private executeAction(ctx: BotContext, action: number): BotDecision {
    if (action === this.saveAction) return { kind: 'skip' };
    if (action === this.upgradeAction) {
      const target = this.cheapestUpgradable(ctx);
      if (!target) return { kind: 'skip' };
      return { kind: 'upgrade', col: target.col, row: target.row };
    }
    // Build action. v2 packs tower and zone; v1 is tower-only.
    const towerIdx = this.policyVersion === 1
      ? action
      : Math.floor(action / RL_ZONE_DIM);
    const zone = this.policyVersion === 1 ? null : action % RL_ZONE_DIM;
    const towerId = this.towerIds[towerIdx];
    const tower = towerId ? TOWER_TYPES[towerId] : undefined;
    if (!tower) return { kind: 'skip' };
    if (ctx.budget < tower.cost) return { kind: 'skip' };
    const cell = zone === null
      ? this.pickCell(ctx, tower)
      : this.pickCellInZone(ctx, tower, zone);
    if (!cell) return { kind: 'skip' };
    return { kind: 'place', col: cell.col, row: cell.row, type: tower };
  }

  /** Learned scorer first (threshold 0.0 — any positive score
   *  wins); fall back to the candidate cell closest to the path. */
  private pickCell(
    ctx: BotContext,
    tower: TowerType,
  ): { col: number; row: number } | null {
    if (this.scorer.hasModel(this.faction)) {
      const learned = this.scorer.scorerFn?.(ctx, tower, 0.0);
      if (learned) return learned;
    }
    return closestCellToPath(ctx);
  }

  /** Same as pickCell, but only cells inside `zone`. The RL policy
   *  chose the zone; our v6 post-placement path simulator & corridor
   *  mazing scorer evaluates every candidate cell in the zone by:
   *    1. Simulating the exact post-placement path P_new if the cell sits
   *       on an active creep path (filtering out illegal exit-blocking cells).
   *    2. ΔL: exact path-length extension (|P_new| - |P_old|).
   *    3. ΔArmyExposure: how many ADDITIONAL path tiles existing towers can
   *       fire upon along P_new vs P_old (rewards forcing creeps to loop
   *       around existing towers instead of pushing the path away from them).
   *    4. SelfCoverage(P_new): how many tiles of the NEW path P_new fall
   *       within this new tower's range.
   *    5. Anti-Blob & Corridor Geometry: penalizes 2x2 solid tower blocks
   *       and 3+ orthogonal neighbor clumping (which create dead interior
   *       towers and seal off corridors), while rewarding 1-tile corridor
   *       gaps (tower 2 tiles away with an open channel between) and
   *       perpendicular wall extensions.
   *    6. Aura synergy & LearnedScorer prior. */
  private pickCellInZone(
    ctx: BotContext,
    tower: TowerType,
    zone: number,
  ): { col: number; row: number } | null {
    this.lastCellCandidates = [];
    if (isFirewallTowerId(tower.id)) {
      return this.pickFirewallCellInZone(ctx, tower, zone);
    }
    const cols = ctx.grid?.cols ?? RL_GRID_COLS;
    const rows = ctx.grid?.rows ?? RL_GRID_ROWS;
    const midRow = Math.floor(rows / 2);
    const colSector = zone % RL_ZONE_COLS;

    const paths = (ctx.allPaths ?? []).filter(
      (p): p is PathPoint[] => !!p && p.length > 0,
    );
    if (!ctx.grid || paths.length === 0) {
      if (this.scorer.hasModel(this.faction)) {
        const learned = this.scorer.scorerFn?.(
          ctx, tower, 0.0, c => zoneOfCell(c.col, c.row, cols, rows) === zone,
        );
        if (learned) { this.lastCellCandidates = [learned]; return learned; }
      }
      const fallback = closestCellToPath(ctx, zone);
      this.lastCellCandidates = fallback ? [fallback] : [];
      return fallback;
    }

    // Lazily derive the geometry-aware serpentine scaffold once per match from
    // this map's entries, exits, obstacles, and initial creep paths.
    if (!this.dynamicScaffold) {
      this.dynamicScaffold = buildDynamicSerpentineScaffold(ctx.grid, paths);
    }

    // Search cells strictly inside `zone`. If a creep path runs directly along
    // the horizontal zone seam (rows midRow-1..midRow) in this column sector
    // (e.g. Plains / Empty / Islands row 13), also allow the 2-row seam strip
    // so switchbacks can seal across the seam without hijacking distant lanes
    // on multi-lane maps like Crossroads, Fortress, or Gauntlet.
    const allowSeamStrip = this.dynamicScaffold.seamCrossedByColSector.has(colSector);
    const zoneCells = ctx.candidateCells.filter(c => {
      const cz = zoneOfCell(c.col, c.row, cols, rows);
      if (cz === zone) return true;
      if (allowSeamStrip && cz % RL_ZONE_COLS === colSector) {
        return c.row >= midRow - 1 && c.row <= midRow;
      }
      return false;
    });
    if (zoneCells.length === 0) {
      this.lastCellCandidates = [];
      return null;
    }

    const baseLen = paths.reduce((s, p) => s + p.length, 0);
    const baseArmyExp = computeArmyExposure(ctx, paths);

    const perPathSets: Set<string>[] = paths.map(p => {
      const s = new Set<string>();
      for (const pt of p) s.add(`${pt.col},${pt.row}`);
      return s;
    });
    const pathSet = new Set<string>();
    for (const s of perPathSets) {
      for (const k of s) pathSet.add(k);
    }

    const towerSet = new Set<string>();
    for (const t of ctx.placedTowers) {
      towerSet.add(`${t.col},${t.row}`);
    }

    const isMobile = isMobileTower(tower);

    // 1. For static towers, simulate blocking each on-path candidate cell
    //    (re-pathing only paths that actually traverse the cell) to obtain
    //    the exact post-placement path P_new, ΔL, and ΔArmyExp, and filter
    //    out illegal path-blocking cells. Mobile units don't block the grid.
    const simResultMap = new Map<string, { gain: number; armyDelta: number; newPaths: PathPoint[][] }>();
    const illegalBlockSet = new Set<string>();
    if (!isMobile) {
      for (const c of zoneCells) {
        const k = `${c.col},${c.row}`;
        if (!pathSet.has(k)) continue;
        const rowArr = ctx.grid.cells[c.row];
        if (!rowArr) continue;
        const orig = rowArr[c.col];
        rowArr[c.col] = CellType.Blocked;
        let newPaths: PathPoint[][] | null = [];
        let newLen = 0;
        try {
          for (let pi = 0; pi < paths.length; pi++) {
            const p = paths[pi];
            if (!perPathSets[pi].has(k)) {
              newPaths.push(p);
              newLen += p.length;
              continue;
            }
            const np = findPath(ctx.grid, p[0], p[p.length - 1]);
            if (!np) {
              newPaths = null;
              break;
            }
            newPaths.push(np);
            newLen += np.length;
          }
        } finally {
          rowArr[c.col] = orig;
        }
        if (!newPaths) {
          illegalBlockSet.add(k);
          continue;
        }
        const newArmyExp = computeArmyExposure(ctx, newPaths);
        simResultMap.set(k, {
          gain: Math.max(0, newLen - baseLen),
          armyDelta: newArmyExp - baseArmyExp,
          newPaths,
        });
      }
    }

    const isWallTier = !isMobile && tower.cost <= 45;
    const isMidTier = !isMobile && tower.cost <= 90;
    const mazeWeight = isMobile ? 0 : isWallTier ? 1.15 : isMidTier ? 0.90 : 0.45;
    const armyExpWeight = isMobile ? 0 : isWallTier ? 0.18 : isMidTier ? 0.15 : 0.12;
    const coverWeight = isMobile ? 1.50 : isWallTier ? 0.85 : 1.25;
    const hasLearned = this.scorer.hasModel(this.faction);
    const effRange = Math.max(2, tower.range || 3);

    const auraTowers = ctx.placedTowers.filter(t => isAuraTowerId(t.towerId));
    const isThisAura = isAuraTowerId(tower.id);

    // Geometry-derived serpentine scaffold for this zone (static towers only):
    const primaryList = isMobile ? [] : (this.dynamicScaffold.scaffolds.get(zone) ?? []);
    const zoneHorizontal = this.dynamicScaffold.horizontalByZone.get(zone) ?? true;

    const scaffoldBonusMap = new Map<string, number>();
    let openRank = 0;
    for (const [sc, sr] of primaryList) {
      const sk = `${sc},${sr}`;
      if (scaffoldBonusMap.has(sk) || towerSet.has(sk) || illegalBlockSet.has(sk)) continue;
      // Earlier unplaced scaffold cells get the highest priority so walls
      // complete in coherent U-turn order before starting outer rails.
      scaffoldBonusMap.set(sk, Math.max(0.60, 4.20 - openRank * 0.22));
      openRank++;
    }

    let bestCell: { col: number; row: number } | null = null;
    let bestScore = -Infinity;
    const rankedCells: { cell: { col: number; row: number }; score: number }[] = [];

    for (const c of zoneCells) {
      const key = `${c.col},${c.row}`;
      if (illegalBlockSet.has(key)) continue; // would block the exit!

      const sim = simResultMap.get(key);
      const gain = sim ? sim.gain : 0;
      const armyDelta = sim ? sim.armyDelta : 0;
      const evalPaths = sim ? sim.newPaths : paths;

      // Self path coverage evaluated on the POST-PLACEMENT path P_new
      let covered = 0;
      for (const p of evalPaths) {
        covered += pathCellsWithinRange(c, p, effRange);
      }
      const coverNorm = Math.min(1.6, covered / Math.max(4, effRange * 2.2));

      // Anti-Blob & Corridor Mazing Geometry:
      // 1) Count 2x2 solid squares created by placing at (c.col, c.row).
      //    Solid 2x2 blocks waste interior range and prevent switchback channels.
      let squares2x2 = 0;
      for (const dc of [-1, 1]) {
        for (const dr of [-1, 1]) {
          if (
            towerSet.has(`${c.col + dc},${c.row}`) &&
            towerSet.has(`${c.col},${c.row + dr}`) &&
            towerSet.has(`${c.col + dc},${c.row + dr}`)
          ) {
            squares2x2++;
          }
        }
      }

      // 2) Orthogonal neighbors: 1 orthogonal neighbor extends a 1-tile-thick
      //    wall segment; 2 in a line bridges a wall; 3 or 4 buries the tower in a blob.
      const nUp = towerSet.has(`${c.col},${c.row - 1}`);
      const nDown = towerSet.has(`${c.col},${c.row + 1}`);
      const nLeft = towerSet.has(`${c.col - 1},${c.row}`);
      const nRight = towerSet.has(`${c.col + 1},${c.row}`);
      const orthoCount = (nUp ? 1 : 0) + (nDown ? 1 : 0) + (nLeft ? 1 : 0) + (nRight ? 1 : 0);

      // 3) 1-tile corridor spacing bonus: a tower at distance 2 with an empty
      //    walkable path tile at distance 1 between them forms a 1-tile gauntlet
      //    channel where creeps get shot from both sides!
      let corridorBonus = 0;
      for (const [dc, dr] of [[0, -2], [0, 2], [-2, 0], [2, 0]] as const) {
        const midKey = `${c.col + dc / 2},${c.row + dr / 2}`;
        const farKey = `${c.col + dc},${c.row + dr}`;
        if (towerSet.has(farKey) && !towerSet.has(midKey)) {
          corridorBonus += pathSet.has(midKey) ? 0.45 : 0.22;
        }
      }

      // 4) Wall-extension bonus: extending a 1-tile tooth/baffle perpendicular
      //    to the local creep flow (vertical teeth for horizontal lanes,
      //    horizontal teeth for vertical lanes).
      let finBonus = 0;
      if (squares2x2 === 0) {
        const extendsPerp = zoneHorizontal
          ? (nUp || nDown) && !nLeft && !nRight
          : (nLeft || nRight) && !nUp && !nDown;
        if (extendsPerp && gain > 0) {
          // Stepping ON the path right at the tip of an existing perpendicular
          // wall tooth! This is the classic TD switchback extension move.
          finBonus = 0.85;
        } else if (extendsPerp) {
          finBonus = 0.35;
        }
      }

      const scaffoldBonus = scaffoldBonusMap.get(key) ?? 0;

      const blobPenalty = isMobile
        ? 0
        : squares2x2 * 1.65 + (orthoCount >= 3 ? (orthoCount - 2) * 0.85 : 0);

      // Aura synergy: DPS towers want to sit near an aura tower; aura
      // towers want to sit near existing damage towers (cluster the
      // buff field). Auras stack multiplicatively within their range,
      // so each covering damage tower deepens the field — count damage
      // pairs rather than raw neighbours.
      let synergy = 0;
      if (isThisAura) {
        let damageInRange = 0;
        let auraNeighbours = 0;
        const r2 = effRange * effRange;
        for (const pt of ctx.placedTowers) {
          const dx = pt.col - c.col, dy = pt.row - c.row;
          if (dx * dx + dy * dy > r2) continue;
          if (isDamageTowerId(pt.towerId)) damageInRange++;
          else if (isAuraTowerId(pt.towerId)) auraNeighbours++;
        }
        synergy = Math.min(1.2, damageInRange * 0.22) + Math.min(0.4, auraNeighbours * 0.08);
      } else if (isDamageTowerId(tower.id) && auraTowers.length > 0) {
        for (const a of auraTowers) {
          const aDef = TOWER_TYPES[a.towerId];
          const ar = aDef?.range ?? 3;
          const dx = a.col - c.col, dy = a.row - c.row;
          if (dx * dx + dy * dy <= ar * ar) {
            synergy += 0.22;
          }
        }
        synergy = Math.min(1.1, synergy);
      }

      const learnedScore = hasLearned ? this.scorer.score(ctx, c, tower) : 0.5;

      const totalScore =
        mazeWeight * gain +
        armyExpWeight * armyDelta +
        coverWeight * coverNorm +
        scaffoldBonus +
        corridorBonus +
        finBonus -
        blobPenalty +
        synergy +
        0.25 * learnedScore;

      rankedCells.push({ cell: { col: c.col, row: c.row }, score: totalScore });
      if (totalScore > bestScore) {
        bestScore = totalScore;
        bestCell = c;
      }
    }

    rankedCells.sort((a, b) => b.score - a.score);
    this.lastCellCandidates = rankedCells.slice(0, 4).map(r => r.cell);
    if (bestCell) return bestCell;
    const fallback = closestCellToPath(ctx, zone);
    this.lastCellCandidates = fallback ? [fallback] : [];
    return fallback;
  }

  /** Up to four ranked candidate cells for the chosen (tower, zone).
   *  Slot 0 is the hand-scorer's best cell; the learned placement head
   *  may choose any of the shortlist. */
  private pickCellCandidatesInZone(
    ctx: BotContext,
    tower: TowerType,
    zone: number,
  ): { col: number; row: number }[] {
    this.pickCellInZone(ctx, tower, zone);
    return this.lastCellCandidates.slice();
  }

  /** Firewall placement: prefer a cell that completes a link whose
   *  beam covers as much active path as possible. A firewall may sit
   *  on the lane (it also serves as a maze wall): when the candidate
   *  blocks a path we reroute and score the beam against the new path,
   *  rejecting cells that would seal the exit. If there is no unpaired
   *  partner in range, place the first firewall near the lane so the
   *  second has a good partner cell to link to. */
  private pickFirewallCellInZone(
    ctx: BotContext,
    tower: TowerType,
    zone: number,
  ): { col: number; row: number } | null {
    const cols = ctx.grid?.cols ?? RL_GRID_COLS;
    const rows = ctx.grid?.rows ?? RL_GRID_ROWS;
    const paths = (ctx.allPaths ?? []).filter(
      (p): p is PathPoint[] => !!p && p.length > 0,
    );
    const allCandidates = ctx.candidateCells.filter(c => {
      const z = zoneOfCell(c.col, c.row, cols, rows);
      return z === zone;
    });
    if (allCandidates.length === 0) return null;

    const perPathSets = paths.map(p => {
      const s = new Set<string>();
      for (const pt of p) s.add(`${pt.col},${pt.row}`);
      return s;
    });
    const pathSet = new Set<string>();
    for (const s of perPathSets) for (const k of s) pathSet.add(k);

    const evalPathsFor = (col: number, row: number): PathPoint[][] | null => {
      const key = `${col},${row}`;
      if (!pathSet.has(key) || !ctx.grid) return paths;
      const rowArr = ctx.grid.cells[row];
      if (!rowArr) return paths;
      const orig = rowArr[col];
      rowArr[col] = CellType.Blocked;
      try {
        const out: PathPoint[][] = [];
        for (let i = 0; i < paths.length; i++) {
          const p = paths[i];
          if (!perPathSets[i].has(key)) { out.push(p); continue; }
          const np = findPath(ctx.grid, p[0], p[p.length - 1]);
          if (!np) return null;
          out.push(np);
        }
        return out;
      } finally {
        rowArr[col] = orig;
      }
    };

    const spec = firewallLinkSpec(tower.id) ?? DEFAULT_FIREWALL_SPEC;
    const existing = placedFirewalls(ctx);
    let best: { col: number; row: number } = allCandidates[0];
    let bestScore = -Infinity;
    const rankedCells: { cell: { col: number; row: number }; score: number }[] = [];

    for (const c of allCandidates) {
      const evalPaths = evalPathsFor(c.col, c.row);
      if (!evalPaths) continue; // would seal the exit
      const cand = { col: c.col, row: c.row };
      const { partner, coverage } = firewallCandidateCoverage(
        existing, cand, spec, evalPaths,
      );
      let score: number;
      if (partner) {
        // Active link: coverage is what matters most; tiny tie-break
        // toward the shorter beam so other cells stay free.
        score = coverage * 10 - Math.hypot(c.col - partner.col, c.row - partner.row) * 0.01;
      } else {
        // First firewall of a pair: sit next to the (new) lane so the
        // second firewall can find a high-coverage partner across it.
        let d = Infinity;
        for (const p of evalPaths) {
          for (const pt of p) {
            d = Math.min(d, (pt.col - c.col) ** 2 + (pt.row - c.row) ** 2);
          }
        }
        score = -d;
      }
      rankedCells.push({ cell: { col: c.col, row: c.row }, score });
      if (score > bestScore) {
        bestScore = score;
        best = c;
      }
    }
    rankedCells.sort((a, b) => b.score - a.score);
    this.lastCellCandidates = rankedCells.slice(0, 4).map(r => r.cell);
    if (this.lastCellCandidates.length === 0) this.lastCellCandidates = [best];
    return best;
  }

  /** Cheapest upgradable tower: lowest upgradeCost, tie-break
   *  lowest level. upgradeCost 0 means max level — not upgradable. */
  private cheapestUpgradable(ctx: BotContext): PlacedTower | null {
    let best: PlacedTower | null = null;
    for (const t of ctx.placedTowers) {
      if (t.upgradeCost <= 0 || t.upgradeCost > ctx.budget) continue;
      if (
        !best ||
        t.upgradeCost < best.upgradeCost ||
        (t.upgradeCost === best.upgradeCost && t.level < best.level)
      ) {
        best = t;
      }
    }
    return best;
  }

  // ===== Lazy reward =====

  /**
   * If a wave boundary has been crossed, compute the outcome of the
   * wave(s) just resolved and credit it to the decisions in the
   * window that produced it:
   *   +rewardWave per wave cleared (rewardWaveLate past rewardLateFrom)
   *   +rewardGoldCoef per gold EARNED (income = budget delta + gold
   *     spent, floored at 0 — spending must not be punished, otherwise
   *     the agent learns to never build; capped at rewardGoldCap per
   *     wave so hoarding cannot farm it)
   *   -rewardLifePenalty per life lost
   *
   * Credit is weighted by (1 + gold spent), so build/upgrade decisions
   * receive most of the outcome and the save that starts the wave gets
   * a small share. Without this the outcome lands on the (usually
   * forced) save and every build gets 0 — see PendingStep.
   */
  private settleWindow(ctx: BotContext): void {
    if (this.window.length === 0) return;
    const wavesCleared = Math.max(0, (ctx.wave ?? 0) - this.windowStartWave);
    if (wavesCleared === 0) return;
    const livesLost = Math.max(0, this.windowStartLives - (ctx.lives ?? 0));
    const totalSpent = this.window.reduce((sum, p) => sum + p.spent, 0);
    const goldIncome = Math.max(
      0,
      (ctx.budget ?? 0) - this.windowStartGold + totalSpent,
    );
    const goldReward = Math.min(
      this.rewardGoldCoef * goldIncome,
      this.rewardGoldCap * Math.max(1, wavesCleared),
    );
    // Waves (windowStartWave, ctx.wave] were cleared; those past
    // rewardLateFrom pay the late rate.
    const endWave = this.windowStartWave + wavesCleared;
    const late = Math.max(0, endWave - Math.max(this.windowStartWave, this.rewardLateFrom));
    const total =
      this.rewardWave * (wavesCleared - late) + this.rewardWaveLate * late -
      this.rewardLifePenalty * livesLost +
      goldReward;
    this.creditWindow(total);
    this.window = [];
  }

  /** Distribute `total` across the window's decisions, weighted by
   *  (1 + gold spent). Falls back to the last step when the window is
   *  empty (e.g. a terminal bonus after no recorded decision). */
  private creditWindow(total: number): void {
    if (this.window.length === 0) {
      const last = this.trajectory[this.trajectory.length - 1];
      if (last) last.reward += total;
      return;
    }
    const weights = this.window.map(p => 1 + p.spent);
    const wsum = weights.reduce((a, b) => a + b, 0);
    this.window.forEach((p, i) => {
      p.step.reward += total * (weights[i] / wsum);
    });
  }
}

/** Validate a policy weights object. Throws on wrong action/state
 *  dims or layer shapes — a silently-random policy would corrupt
 *  training data, so fail fast instead. Accepts the v1 9-action
 *  space, the v2 86-action zone space, the v3 22-dim state, and the
 *  v4 46-dim per-zone state, as well as both `shared` and
 *  `decoupled_res` network architectures. */
export function validatePolicyWeights(raw: PolicyWeights, source: string): PolicyWeights {
  const policySchema = raw.policySchema ?? RL_POLICY_SCHEMA_LEGACY;
  if (policySchema === RL_POLICY_SCHEMA_STRUCTURED_V2) {
    if (raw.actionContract !== 'factorized-v2') {
      throw new Error(`RLBrain: schema-2 policy ${source} must declare actionContract 'factorized-v2'`);
    }
    if (raw.action_dim !== RL_STRUCTURED_HEAD_DIM) {
      throw new Error(
        `RLBrain: schema-2 policy ${source} has action_dim ${raw.action_dim}, ` +
        `expected structured head total ${RL_STRUCTURED_HEAD_DIM}`,
      );
    }
    if (raw.build_slots !== RL_STRUCTURED_BUILD_SLOTS) {
      throw new Error(`RLBrain: schema-2 policy ${source} must declare build_slots ${RL_STRUCTURED_BUILD_SLOTS}`);
    }
    if (raw.base_state_version !== 8) {
      throw new Error(`RLBrain: schema-2 policy ${source} must declare base_state_version 8`);
    }
    const ssv = raw.structured_state_version ?? 1;
    if (ssv !== 1 && ssv !== 2 && ssv !== 3 && ssv !== 4 && ssv !== 5 && ssv !== 6 && ssv !== 7 && ssv !== 8) {
      throw new Error(`RLBrain: schema-2 policy ${source} has unknown structured_state_version ${String(ssv)}`);
    }
    const stateDim = structuredStateDim(ssv);
    if (raw.state_dim !== stateDim) {
      throw new Error(
        `RLBrain: schema-2 policy ${source} has state_dim ${raw.state_dim}, ` +
        `expected ${stateDim} (structured_state_version ${ssv})`,
      );
    }
    const isEntityPointer = raw.arch === 'entity_pointer';
    const isResidual = raw.arch === 'entity_pointer_residual';
    const isTokenArch = isEntityPointer || isResidual;
    if (!isTokenArch && raw.arch !== 'decoupled_res_factorized') {
      throw new Error(
        `RLBrain: schema-2 policy ${source} must use arch 'decoupled_res_factorized', ` +
        `'entity_pointer' or 'entity_pointer_residual'`,
      );
    }
    if (isTokenArch && ssv !== 6) {
      throw new Error(`RLBrain: ${String(raw.arch)} policy ${source} must use structured_state_version 6`);
    }
    // Flat factorized policies may also be widened to state v6 (zero-init
    // feature columns) without adopting the entity/pointer head architecture.

    if (raw.placement !== undefined && raw.placement !== 'topk4' && raw.placement !== 'grid4') {
      throw new Error(`RLBrain: policy ${source} has unknown placement ${String(raw.placement)}`);
    }
    if (raw.placement !== undefined && !isEntityPointer) {
      throw new Error(`RLBrain: placement '${raw.placement}' requires arch 'entity_pointer'`);
    }
    if (!raw.layers) throw new Error(`RLBrain: policy ${source} missing layers`);
    const L = raw.layers as unknown as Record<string, number[][] | number[] | undefined>;
    const H = raw.hidden?.[0];
    if (!H || H < 1) throw new Error(`RLBrain: schema-2 policy ${source} missing hidden size`);
    const check = (name: string, out: number, inp: number) => {
      const w = L[`${name}_w`] as number[][] | undefined;
      const b = L[`${name}_b`] as number[] | undefined;
      if (!w || !b || w.length !== out || b.length !== out || w.some(r => r.length !== inp)) {
        throw new Error(`RLBrain: schema-2 policy ${source} has invalid ${name} (want ${out}x${inp})`);
      }
    };
    for (const trunk of ['actor', 'critic']) {
      check(`${trunk}_in`, H, stateDim);
      check(`${trunk}_res1`, H, H);
      check(`${trunk}_res2`, H, H);
    }
    check('value', 1, H);
    if (isTokenArch) {
      check('build_token', H, RL_STRUCTURED_BUILD_TOKEN_DIM);
      check('tower_token', H, RL_STRUCTURED_TOWER_TOKEN_DIM);
      check('frontier_token', H, RL_STRUCTURED_FRONTIER_TOKEN_DIM);
      check('zone_token', H, RL_STRUCTURED_ZONE_TOKEN_DIM);
    }
    if (isEntityPointer) {
      if (raw.placement === 'grid4') {
        check('cell_token', H, RL_STRUCTURED_CELL_TOKEN_DIM);
        check('cell_head', H, 3 * H);
        const cb = L.cell_bias;
        if (!Array.isArray(cb) || cb.length !== PLACEMENT_CELL_SLOTS) {
          throw new Error(`RLBrain: policy ${source} has invalid cell_bias (want ${PLACEMENT_CELL_SLOTS})`);
        }
      }
      for (const head of RL_HEAD_NAMES) {
        if (head === 'buildZone') {
          check(structuredHeadLayer(head), H, 2 * H); // [global, tower-token] query
        } else if (ENTITY_POINTER_HEADS.has(head)) {
          check(structuredHeadLayer(head), H, H); // query projection
        } else {
          check(structuredHeadLayer(head), RL_HEAD_SIZES[head], structuredHeadInputDim(head, H));
        }
      }
    } else if (isResidual) {
      // Base heads keep exact flat shapes; residual query projections are
      // additive deltas on top of them.
      for (const head of RL_HEAD_NAMES) {
        check(structuredHeadLayer(head), RL_HEAD_SIZES[head], structuredHeadInputDim(head, H));
      }
      for (const head of RL_HEAD_NAMES) {
        if (head === 'buildZone') {
          check(`res_${structuredHeadLayer(head)}`, H, 2 * H);
        } else if (ENTITY_POINTER_HEADS.has(head)) {
          check(`res_${structuredHeadLayer(head)}`, H, H);
        }
      }
    } else {
      for (const head of RL_HEAD_NAMES) {
        check(structuredHeadLayer(head), RL_HEAD_SIZES[head], structuredHeadInputDim(head, H));
      }
    }
    return raw;
  }
  if (policySchema !== RL_POLICY_SCHEMA_LEGACY) {
    throw new Error(`RLBrain: policy ${source} has unknown policySchema ${String(policySchema)}`);
  }
  const isV1 = raw.action_dim === RL_ACTION_DIM_V1;
  const isValidZoneActionDim =
    raw.action_dim === RL_ACTION_DIM ||
    raw.action_dim === (RL_MAX_BUILD_ACTIONS + 1) * RL_ZONE_DIM + 2; // 98 (8-tower factions)
  if (!isV1 && !isValidZoneActionDim) {
    throw new Error(
      `RLBrain: policy ${source} has action_dim ${raw.action_dim}, expected ` +
      `${RL_ACTION_DIM} (7-slot), ${(RL_MAX_BUILD_ACTIONS + 1) * RL_ZONE_DIM + 2} (8-slot), or ${RL_ACTION_DIM_V1} (v1)`,
    );
  }
  const slots = isV1 ? RL_MAX_BUILD_ACTIONS : Math.floor((raw.action_dim - 2) / RL_ZONE_DIM);
  const extra = slots - RL_MAX_BUILD_ACTIONS;
  const baseStateDim = raw.state_dim - extra;
  if (
    baseStateDim !== RL_STATE_DIM &&
    baseStateDim !== RL_STATE_DIM_V3 &&
    baseStateDim !== RL_STATE_DIM_V4 &&
    baseStateDim !== RL_STATE_DIM_V5 &&
    baseStateDim !== RL_STATE_DIM_V6 &&
    baseStateDim !== RL_STATE_DIM_V7 &&
    baseStateDim !== RL_STATE_DIM_V8
  ) {
    throw new Error(
      `RLBrain: policy ${source} has state_dim ${raw.state_dim} (slots=${slots}), expected base dim in ` +
      `{${RL_STATE_DIM}, ${RL_STATE_DIM_V3}, ${RL_STATE_DIM_V4}, ${RL_STATE_DIM_V5}, ${RL_STATE_DIM_V6}, ${RL_STATE_DIM_V7}, ${RL_STATE_DIM_V8}}`,
    );
  }
  const arch = raw.arch ?? 'shared';
  const L = raw.layers;
  if (!L) {
    throw new Error(`RLBrain: policy ${source} missing layers`);
  }
  if (arch === 'decoupled_res') {
    const d = raw.hidden?.[0] ?? 128;
    if (
      !L.actor_in_w || L.actor_in_w.length !== d || L.actor_in_b?.length !== d ||
      !L.actor_res1_w || L.actor_res1_w.length !== d ||
      !L.actor_res2_w || L.actor_res2_w.length !== d ||
      !L.critic_in_w || L.critic_in_w.length !== d || L.critic_in_b?.length !== d ||
      !L.critic_res1_w || L.critic_res1_w.length !== d ||
      !L.critic_res2_w || L.critic_res2_w.length !== d ||
      (L.policy_w?.length ?? 0) !== raw.action_dim || (L.policy_b?.length ?? 0) !== raw.action_dim ||
      L.value_w.length !== 1 || L.value_b.length !== 1
    ) {
      throw new Error(`RLBrain: decoupled_res policy ${source} has wrong layer shapes`);
    }
    return raw;
  }
  if (!raw.hidden || raw.hidden[0] !== 128 || raw.hidden[1] !== 64) {
    throw new Error(
      `RLBrain: policy ${source} has hidden ${JSON.stringify(raw.hidden)}, expected [128, 64]`,
    );
  }
  if (
    !L.trunk1_w || !L.trunk1_b || !L.trunk2_w || !L.trunk2_b ||
    L.trunk1_w.length !== 128 || L.trunk1_b.length !== 128 ||
    L.trunk2_w.length !== 64 || L.trunk2_b.length !== 64 ||
    (L.policy_w?.length ?? 0) !== raw.action_dim || (L.policy_b?.length ?? 0) !== raw.action_dim ||
    L.value_w.length !== 1 || L.value_b.length !== 1
  ) {
    throw new Error(`RLBrain: policy ${source} has wrong layer shapes`);
  }
  return raw;
}

/** Shape of a policy, derived from its declared dimensions. The file
 *  is authoritative: a v8/v7/...-shaped policy gets its matching state
 *  version, and a 17-dim one keeps 17. Shared by RLBrain and the
 *  in-game PlacementAdvisor (which runs the same policy). */
export function derivePolicyShape(policy: PolicyWeights): {
  policySchema: RLPolicySchema;
  policyVersion: 1 | 2;
  buildSlots: number;
  stateVersion: 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;
  actionDim: number;
} {
  const policySchema = policy.policySchema ?? RL_POLICY_SCHEMA_LEGACY;
  if (policySchema === RL_POLICY_SCHEMA_STRUCTURED_V2) {
    return {
      policySchema,
      policyVersion: 2,
      buildSlots: RL_STRUCTURED_BUILD_SLOTS,
      stateVersion: 8,
      actionDim: policy.action_dim,
    };
  }
  const policyVersion: 1 | 2 = policy.action_dim === RL_ACTION_DIM_V1 ? 1 : 2;
  const buildSlots = policyVersion === 2
    ? Math.floor((policy.action_dim - 2) / RL_ZONE_DIM)
    : RL_MAX_BUILD_ACTIONS;
  const extraSlots = buildSlots - RL_MAX_BUILD_ACTIONS;
  const baseStateDim = policy.state_dim - extraSlots;
  const stateVersion: 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 = baseStateDim === RL_STATE_DIM_V8
    ? 8
    : baseStateDim === RL_STATE_DIM_V7
    ? 7
    : baseStateDim === RL_STATE_DIM_V6
      ? 6
      : baseStateDim === RL_STATE_DIM_V5
        ? 5
        : baseStateDim === RL_STATE_DIM_V4
          ? 4
          : baseStateDim === RL_STATE_DIM_V3
            ? 3
            : policyVersion === 1 ? 1 : 2;
  return { policySchema, policyVersion, buildSlots, stateVersion, actionDim: policy.action_dim };
}

/** Action mask for a policy-driven decision, same rules as
 *  RLBrain.computeMask: a build action is valid iff the tower is
 *  affordable AND its zone has a legal candidate cell; save is always
 *  valid; upgrade is valid iff some affordable tower can upgrade.
 *  Exported so the in-game advisor masks exactly like the bot. */
export function computePolicyMask(
  policy: PolicyWeights,
  towerIds: readonly string[],
  budget: number,
  populatedZones: ReadonlySet<number>,
  hasUpgradable: boolean,
): number[] {
  const shape = derivePolicyShape(policy);
  if (shape.policySchema === RL_POLICY_SCHEMA_STRUCTURED_V2) {
    throw new Error('computePolicyMask: schema-2 masks use computeStructuredActionMasks');
  }
  const { policyVersion, buildSlots, actionDim } = shape;
  const mask = new Array<number>(actionDim).fill(0);
  if (policyVersion === 1) {
    for (let i = 0; i < RL_MAX_BUILD_ACTIONS; i++) {
      const towerId = towerIds[i];
      const tower = towerId ? TOWER_TYPES[towerId] : undefined;
      mask[i] = tower && budget >= tower.cost ? 1 : 0;
    }
    mask[RL_ACTION_SAVE_V1] = 1;
    mask[RL_ACTION_UPGRADE_V1] = hasUpgradable ? 1 : 0;
    return mask;
  }
  for (let i = 0; i < buildSlots; i++) {
    const towerId = towerIds[i];
    const tower = towerId ? TOWER_TYPES[towerId] : undefined;
    if (!tower || budget < tower.cost) continue;
    for (const z of populatedZones) mask[i * RL_ZONE_DIM + z] = 1;
  }
  mask[buildSlots * RL_ZONE_DIM] = 1;
  mask[buildSlots * RL_ZONE_DIM + 1] = hasUpgradable ? 1 : 0;
  return mask;
}

/** Softmax of raw logits (with a max-shift for numerical stability). */
export function policySoftmax(logits: number[]): number[] {
  return softmax(logits);
}

/** Load + validate a policy weights JSON from disk (Node/headless). */
export function loadPolicy(path: string): PolicyWeights {
  const raw = JSON.parse(readFileSync(path, 'utf-8')) as PolicyWeights;
  return validatePolicyWeights(raw, path);
}

/** Run forward pass for either `shared` or `decoupled_res` policy.
 *  Exported so unit tests can verify exact numerical parity with Python. */
export function forwardPolicy(
  p: PolicyWeights,
  state: number[],
): { logits: number[]; value: number } {
  if ((p.policySchema ?? RL_POLICY_SCHEMA_LEGACY) === RL_POLICY_SCHEMA_STRUCTURED_V2) {
    throw new Error('forwardPolicy: schema-2 requires the factorized forward pass');
  }
  const L = p.layers;
  if (p.arch === 'decoupled_res') {
    const a0 = matvecTanh(L.actor_in_w!, L.actor_in_b!, state);
    const a1 = vecAdd(a0, matvecTanh(L.actor_res1_w!, L.actor_res1_b!, a0));
    const a2 = vecAdd(a1, matvecTanh(L.actor_res2_w!, L.actor_res2_b!, a1));
    const logits = matvec(L.policy_w!, L.policy_b!, a2);

    const c0 = matvecTanh(L.critic_in_w!, L.critic_in_b!, state);
    const c1 = vecAdd(c0, matvecTanh(L.critic_res1_w!, L.critic_res1_b!, c0));
    const c2 = vecAdd(c1, matvecTanh(L.critic_res2_w!, L.critic_res2_b!, c1));
    const value = matvec(L.value_w, L.value_b, c2)[0];
    return { logits, value };
  }
  const h1 = matvecRelu(L.trunk1_w!, L.trunk1_b!, state);
  const h2 = matvecRelu(L.trunk2_w!, L.trunk2_b!, h1);
  const logits = matvec(L.policy_w!, L.policy_b!, h2);
  const value = matvec(L.value_w, L.value_b, h2)[0];
  return { logits, value };
}

/**
 * Extract the state vector from a BotContext. Exported for tests
 * and for the runner's sanity checks. towerIds defaults to the
 * arcane roster; pass the faction's tower list for other factions.
 *
 * `version` selects the state layout:
 *   - 1: 17 dims (legacy feature 15 = betweenWaves 0/1)
 *   - 2: 17 dims (feature 15 = occupied zones / 12)
 *   - 3: 22 dims (v2 + 5 global spatial aggregates from BoardEncoder)
 *   - 4: 46 dims (v3 + 24 per-zone tower density & coverage features)
 *   - 5: 58 dims (v4 + 12 per-zone mazing potential features)
 *   - 6: 70 dims (v5 + 12 per-zone post-placement Total Army Exposure gain features)
 *   - 7: 94 dims (v6 + 24 per-zone exit proximity & multi-lane path traffic features)
 *   - 8: 122 dims (v7 + 4 global aura-network features + 24 per-zone aura
 *        coverage & short-range coverage features)
 * Each version is strictly prefix-compatible with the previous version.
 */
export function extractState(
  ctx: BotContext,
  towerIds: readonly string[] = ARCANE_TOWER_IDS,
  version: 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 = 2,
  slots: number = buildSlotsForTowers(towerIds),
): number[] {
  const base = extractStateBase(ctx, towerIds, version === 1 ? 1 : 2, slots);
  if (version <= 2) return base;
  const v3 = [...base, ...extractSpatialFeatures(ctx)];
  if (version === 3) return v3;
  const v4 = [...v3, ...extractZoneSpatialFeatures(ctx)];
  if (version === 4) return v4;
  const v5 = [...v4, ...extractZoneMazeFeatures(ctx)];
  if (version === 5) return v5;
  const v6 = [...v5, ...extractZoneExposureFeatures(ctx)];
  if (version === 6) return v6;
  const v7 = [...v6, ...extractZoneTopologyFeatures(ctx)];
  if (version === 7) return v7;
  return [
    ...v7,
    ...extractAuraFeatures(ctx),
    ...extractZoneSynergyFeatures(ctx),
  ];
}

/** Measure exact path-length gain (ΔL >= 0) and Total Army Exposure gain
 *  (ΔE >= 0: existing towers' gained path coverage on the simulated post-placement
 *  path P_new plus the new tower's own coverage on P_new) produced by placing
 *  `tower` at `(col, row)`. */
export function computePlacementImpact(
  ctx: BotContext,
  col: number,
  row: number,
  tower?: TowerType,
): { mazeDelta: number; exposureDelta: number } {
  const paths = (ctx.allPaths ?? []).filter(
    (p): p is PathPoint[] => !!p && p.length > 0,
  );
  if (!ctx.grid || paths.length === 0) return { mazeDelta: 0, exposureDelta: 0 };

  const effRange = Math.max(2, tower?.range ?? 3);
  if (isMobileTower(tower)) {
    let selfCov = 0;
    for (const p of paths) {
      selfCov += pathCellsWithinRange({ col, row }, p, effRange);
    }
    return { mazeDelta: 0, exposureDelta: selfCov };
  }
  let onPath = false;
  for (const p of paths) {
    for (const pt of p) {
      if (pt.col === col && pt.row === row) {
        onPath = true;
        break;
      }
    }
    if (onPath) break;
  }

  if (!onPath) {
    let selfCov = 0;
    for (const p of paths) {
      selfCov += pathCellsWithinRange({ col, row }, p, effRange);
    }
    return { mazeDelta: 0, exposureDelta: selfCov };
  }

  const baseArmyExp = computeArmyExposure(ctx, paths);
  const rowArr = ctx.grid.cells[row];
  if (!rowArr) return { mazeDelta: 0, exposureDelta: 0 };
  const original = rowArr[col];
  rowArr[col] = CellType.Blocked;
  try {
    let oldTotal = 0;
    let newTotal = 0;
    const newPaths: PathPoint[][] = [];
    for (const p of paths) {
      oldTotal += p.length;
      const start = p[0];
      const end = p[p.length - 1];
      const newP = findPath(ctx.grid, start, end);
      if (!newP) return { mazeDelta: 0, exposureDelta: 0 };
      newTotal += newP.length;
      newPaths.push(newP);
    }
    const mazeDelta = Math.max(0, newTotal - oldTotal);
    const newArmyExp = computeArmyExposure(ctx, newPaths);
    let selfCov = 0;
    for (const np of newPaths) {
      selfCov += pathCellsWithinRange({ col, row }, np, effRange);
    }
    const exposureDelta = Math.max(0, (newArmyExp - baseArmyExp) + selfCov);
    return { mazeDelta, exposureDelta };
  } finally {
    rowArr[col] = original;
  }
}

/** Measure exact path-length gain (ΔL >= 0) produced by blocking `(col, row)`. */
export function computeMazeDelta(
  ctx: BotContext,
  col: number,
  row: number,
): number {
  return computePlacementImpact(ctx, col, row).mazeDelta;
}

/** Count the new in-range (damage tower, aura tower) pairs created by
 *  placing `tower` at `(col, row)`. A new aura counts every damage tower
 *  inside its range; a new damage tower counts every aura whose range
 *  covers it. Used by the optional `rewardAuraCoef` shaping term. */
export function computeAuraSynergyDelta(
  ctx: BotContext,
  col: number,
  row: number,
  tower: TowerType,
): number {
  const newIsAura = isAuraTowerId(tower.id);
  const newIsDamage = isDamageTowerId(tower.id);
  if (!newIsAura && !newIsDamage) return 0;
  let pairs = 0;
  for (const pt of ctx.placedTowers) {
    const ptIsAura = isAuraTowerId(pt.towerId);
    if (newIsAura && isDamageTowerId(pt.towerId)) {
      const r = Math.max(1, tower.range ?? 3);
      const dx = pt.col - col;
      const dy = pt.row - row;
      if (dx * dx + dy * dy <= r * r) pairs++;
    } else if (newIsDamage && ptIsAura) {
      const r = Math.max(1, TOWER_TYPES[pt.towerId]?.range ?? 3);
      const dx = pt.col - col;
      const dy = pt.row - row;
      if (dx * dx + dy * dy <= r * r) pairs++;
    }
  }
  return pairs;
}

/** DPS-weighted path coverage of a placement: damage-per-second times
 *  the number of active path cells inside the tower's range. Rewards
 *  efficient damage towers on high-traffic cells (a flamethrower on a
 *  switchback) and ignores walls / zero-damage support. */
export function computeDpsCoverage(
  ctx: BotContext,
  col: number,
  row: number,
  tower: TowerType,
): number {
  if (tower.damage <= 0) return 0;
  const fireSeconds = Math.max(0.05, (tower.fireRate || 1000) / 1000);
  const dps = tower.damage / fireSeconds;
  const range = Math.max(1, tower.range || 3);
  let cells = 0;
  for (const p of ctx.allPaths ?? []) {
    if (!p || p.length === 0) continue;
    cells += pathCellsWithinRange({ col, row }, p, range);
  }
  return dps * cells;
}

/** One-step placement simulator for inference-time cell reranking.
 *  Blocks the cell (unless mobile), reroutes affected active paths, adds the
 *  placed tower, and extracts the structured next state. Returns null if the
 *  placement seals a path or is otherwise illegal. */
export function simulatePlacementState(
  ctx: BotContext,
  col: number,
  row: number,
  tower: TowerType,
  towerIds: readonly string[],
  stateVersion: RLStructuredStateVersion,
): number[] | null {
  if (!ctx.grid) return null;
  const mobile = isMobileTower(tower);
  const newPaths: (PathPoint[] | null)[] = [];
  if (!mobile) {
    const rowArr = ctx.grid.cells[row];
    if (!rowArr) return null;
    const orig = rowArr[col];
    rowArr[col] = CellType.Blocked;
    try {
      for (const p of ctx.allPaths ?? []) {
        if (!p || p.length === 0) { newPaths.push(p); continue; }
        if (!p.some(pt => pt.col === col && pt.row === row)) {
          newPaths.push(p);
          continue;
        }
        const np = findPath(ctx.grid, p[0], p[p.length - 1]);
        if (!np) return null;
        newPaths.push(np);
      }
    } finally {
      rowArr[col] = orig;
    }
  } else {
    for (const p of ctx.allPaths ?? []) newPaths.push(p);
  }
  const nextUp = tower.upgrades?.find(u => u.level > 1);
  const branches = nextUp?.branches ?? [];
  const branchUpgradeCosts: Record<string, number> = {};
  for (const b of branches) {
    const target = TOWER_TYPES[b.transformsTo];
    if (target) branchUpgradeCosts[b.id] = target.cost;
  }
  const placed: PlacedTower = {
    col, row, towerId: tower.id, level: 1,
    upgradeCost: nextUp?.cost ?? 0,
    upgradeBranches: branches.map(b => b.id),
    branchUpgradeCosts,
    sellValue: Math.floor(tower.cost * (tower.sellRefundRatio ?? 0.5)),
  };
  const simCtx: BotContext = {
    ...ctx,
    budget: Math.max(0, ctx.budget - tower.cost),
    allPaths: newPaths,
    candidateCells: ctx.candidateCells.filter(c => !(c.col === col && c.row === row)),
    placedTowers: [...ctx.placedTowers, placed],
  };
  return extractStructuredState(simCtx, towerIds, stateVersion);
}

/** Schema-2 state (RL_STRUCTURED_STATE_DIM). See the layout comment on
 *  RL_STRUCTURED_STATE_DIM. Mirrored only by dimension in Python — the
 *  trainer consumes it as an opaque vector. */
export function extractStructuredState(
  ctx: BotContext,
  towerIds: readonly string[] = ARCANE_TOWER_IDS,
  stateVersion: RLStructuredStateVersion = 1,
): number[] {
  const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
  const gridCols = ctx.grid?.cols ?? RL_GRID_COLS;
  const gridRows = ctx.grid?.rows ?? RL_GRID_ROWS;
  const state = extractState(ctx, towerIds, 8, RL_STRUCTURED_BUILD_SLOTS);

  // Build slots: which roster entry each build-head index means.
  for (let i = 0; i < RL_STRUCTURED_BUILD_SLOTS; i++) {
    const def = towerIds[i] ? TOWER_TYPES[towerIds[i]] : undefined;
    if (!def) { state.push(0, 0, 0); continue; }
    state.push(1, ctx.budget >= def.cost ? 1 : 0, clamp01(def.cost / 1000));
  }

  // Tower slots, canonical order shared with the target heads.
  const towers = orderedPlacedTowers(ctx);
  for (let i = 0; i < RL_MAX_TOWER_TARGETS; i++) {
    const t = towers[i];
    if (!t) { state.push(0, 0, 0, 0, 0, 0, 0); continue; }
    const rosterIdx = towerIds.indexOf(t.towerId);
    const choices = upgradeChoices(t);
    const cheapest = choices.length > 0 ? Math.min(...choices.map(c => c.cost)) : 0;
    state.push(
      1,
      (rosterIdx + 1) / RL_STRUCTURED_BUILD_SLOTS,
      clamp01(t.level / 5),
      choices.some(c => c.cost <= ctx.budget) ? 1 : 0,
      clamp01(cheapest / 1000),
      clamp01(t.sellValue / 1000),
      zoneOfCell(t.col, t.row, gridCols, gridRows) / (RL_ZONE_DIM - 1),
    );
  }

  // Owned frontier buildings, in the manage-target order.
  const owned = orderedOwnedFrontier(ctx);
  for (let i = 0; i < RL_MAX_OWNED_FRONTIER; i++) {
    const b = owned[i];
    if (!b) { state.push(...new Array<number>(RL_STRUCTURED_FRONTIER_SLOT_DIM).fill(0)); continue; }
    const mech = RL_FRONTIER_MECHANICS.indexOf(b.mechanic);
    if (mech < 0) throw new Error(`extractStructuredState: unknown frontier mechanic ${b.mechanic}`);
    state.push(
      1,
      ...RL_FRONTIER_MECHANICS.map((_, j) => (j === mech ? 1 : 0)),
      frontierManageActions(b).length > 0 ? 1 : 0,
      clamp01(b.income / 100),
    );
  }

  // Public Versus state (all zeros in PvE).
  const v = ctx.versus;
  if (!v) {
    state.push(0, 0, 0, 0, 0, 0);
  } else {
    const incoming = v.incomingSends.reduce((s, x) => s + x.count, 0);
    state.push(
      1,
      clamp01(v.opponentLives / 100),
      clamp01(v.opponentWave / 20),
      clamp01(v.sendIncome / 100),
      clamp01(incoming / 50),
      clamp01(((ctx.wave ?? 0) - v.opponentWave + 20) / 40),
    );
  }
  if (stateVersion >= 2) {
    for (let i = 0; i < RL_MAX_TOWER_TARGETS; i++) {
      const t = towers[i];
      if (!t) { state.push(0, 0, 0, 0); continue; }
      const v2 = towerValueFeatures(ctx, t);
      state.push(
        clamp01(v2.cells / 40),
        clamp01(Math.log1p(v2.dmgPerCreep) / 10),
        clamp01(Math.log1p(v2.upgGain) / 10),
        clamp01(Math.log1p(v2.upgCost > 0 ? 100 * v2.upgGain / v2.upgCost : 0) / 10),
      );
    }
  }
  if (stateVersion >= 3) {
    state.push(clamp01((ctx.wave ?? 0) / 40));
    for (let k = 0; k < 2; k++) {
      const wd = ctx.upcomingWaves?.[k];
      if (!wd) { state.push(0, 0, 0, 0); continue; }
      let hp = 0, flying = 0, count = 0;
      for (const g of wd.groups) {
        hp += g.count * g.hpScale;
        count += g.count;
        if (g.creepType.includes('fly')) flying += g.count;
      }
      state.push(clamp01(Math.log1p(hp) / 12), clamp01(flying / 10), wd.isBoss ? 1 : 0, clamp01(count / 60));
    }
  }
  if (stateVersion >= 4) {
    const modeKnown = ctx.matchMode !== undefined ? 1 : 0;
    const endless = ctx.matchMode === 'endless' ? 1 : 0;
    state.push(
      clamp01(Math.log1p(Math.max(0, ctx.wave ?? 0)) / 6),
      endless,
      clamp01((ctx.waveCap ?? 0) / 100),
      modeKnown,
    );
    const mapIdx = RL_STRUCTURED_MAP_IDS.indexOf(
      (ctx.mapId ?? '') as typeof RL_STRUCTURED_MAP_IDS[number],
    );
    for (let i = 0; i < RL_STRUCTURED_MAP_IDS.length; i++) {
      state.push(i === mapIdx ? 1 : 0);
    }
  }
  if (stateVersion >= 5) {
    const fw = firewallBoardFeatures(ctx);
    state.push(
      clamp01(fw.pairs / 8),
      clamp01(fw.unpaired / 8),
      clamp01(fw.coverage / 20),
      clamp01(Math.log1p(fw.dpsValue) / 10),
    );
  }
  if (stateVersion >= 6) {
    for (let i = 0; i < RL_STRUCTURED_BUILD_SLOTS; i++) {
      state.push(...towerDefinitionFeatures(towerIds[i]));
    }
    for (let i = 0; i < RL_MAX_TOWER_TARGETS; i++) {
      const t = towers[i];
      if (!t) { state.push(0, 0); continue; }
      state.push(
        clamp01(t.col / Math.max(1, gridCols - 1)),
        clamp01(t.row / Math.max(1, gridRows - 1)),
      );
    }
  }
  if (stateVersion >= 7) {
    const paths = (ctx.allPaths ?? []).filter(
      (p): p is PathPoint[] => !!p && p.length > 0,
    );
    const pathSet = new Set<string>();
    for (const p of paths) for (const pt of p) pathSet.add(`${pt.col},${pt.row}`);
    const zoneCand = new Array<number>(RL_ZONE_DIM).fill(0);
    const zoneOnPath = new Array<number>(RL_ZONE_DIM).fill(0);
    let onPathTotal = 0;
    for (const c of ctx.candidateCells) {
      const z = zoneOfCell(c.col, c.row, gridCols, gridRows);
      zoneCand[z]++;
      if (pathSet.has(`${c.col},${c.row}`)) { zoneOnPath[z]++; onPathTotal++; }
    }
    const zoneLevels = new Array<number>(RL_ZONE_DIM).fill(0);
    const zoneDps = new Array<number>(RL_ZONE_DIM).fill(0);
    let totalLevels = 0;
    let totalSell = 0;
    let totalCost = 0;
    for (const t of ctx.placedTowers) {
      const z = zoneOfCell(t.col, t.row, gridCols, gridRows);
      zoneLevels[z] += t.level;
      totalLevels += t.level;
      totalSell += t.sellValue ?? 0;
      totalCost += TOWER_TYPES[t.towerId]?.cost ?? 0;
      zoneDps[z] += towerStatsAtLevel(t.towerId, t.level)?.dps ?? 0;
    }
    state.push(
      clamp01(ctx.placedTowers.length / 32),
      clamp01(totalLevels / 160),
      clamp01(totalSell / 5000),
      clamp01(totalCost / 10000),
      clamp01(ctx.candidateCells.length / 200),
      clamp01(onPathTotal / 40),
    );
    for (let z = 0; z < RL_ZONE_DIM; z++) state.push(clamp01(zoneCand[z] / 50));
    for (let z = 0; z < RL_ZONE_DIM; z++) state.push(clamp01(zoneOnPath[z] / 10));
    for (let z = 0; z < RL_ZONE_DIM; z++) state.push(clamp01(zoneLevels[z] / 30));
    for (let z = 0; z < RL_ZONE_DIM; z++) state.push(clamp01(zoneDps[z] / 400));
    for (let k = 0; k < RL_STRUCTURED_V7_WAVES; k++) {
      const wd = ctx.upcomingWaves?.[k];
      if (!wd) { state.push(...new Array<number>(RL_STRUCTURED_V7_WAVE_DETAIL_DIM).fill(0)); continue; }
      let hp = 0, count = 0, flying = 0, armored = 0, shielded = 0;
      let swarm = 0, evasive = 0, splitter = 0;
      for (const g of wd.groups) {
        hp += g.count * g.hpScale;
        count += g.count;
        const ct = g.creepType;
        if (ct.includes('fly')) flying += g.count;
        if (ct.includes('armor')) armored += g.count;
        if (ct.includes('shield')) shielded += g.count;
        if (ct.includes('swarm')) swarm += g.count;
        if (ct.includes('evasive')) evasive += g.count;
        if (ct.includes('splitter')) splitter += g.count;
      }
      state.push(
        clamp01(count / 60),
        clamp01(Math.log1p(hp) / 12),
        clamp01(flying / 20),
        clamp01(armored / 10),
        clamp01(shielded / 10),
        clamp01(swarm / 10),
        clamp01(evasive / 10),
        clamp01(splitter / 10),
        wd.isBoss ? 1 : 0,
      );
    }
  }
  if (stateVersion >= 8) {
    let totalDps = 0, affordable = 0, cheapestUpg = Infinity, maxed = 0;
    let totalUpgCost = 0, totalCoverage = 0, mobile = 0, auras = 0, levelSumV8 = 0;
    const zoneRoles = Array.from({ length: RL_ZONE_DIM }, () => [0, 0, 0, 0]);
    for (const t of ctx.placedTowers) {
      levelSumV8 += t.level;
      const def = TOWER_TYPES[t.towerId];
      const st = towerStatsAtLevel(t.towerId, t.level);
      const dps = st?.dps ?? 0;
      totalDps += dps;
      if (t.upgradeCost > 0) {
        totalUpgCost += t.upgradeCost;
        if (t.upgradeCost <= ctx.budget) affordable++;
        if (t.upgradeCost < cheapestUpg) cheapestUpg = t.upgradeCost;
      } else {
        maxed++;
      }
      if (isMobileTower(def)) mobile++;
      const role = def ? getTowerRole(def) : 'utility';
      if (role === 'aura') auras++;
      const z = zoneOfCell(t.col, t.row, gridCols, gridRows);
      if (role === 'wall') zoneRoles[z][0]++;
      else if (role === 'dps-single' || role === 'dps-splash') zoneRoles[z][1]++;
      else if (role === 'slow') zoneRoles[z][2]++;
      else zoneRoles[z][3]++;
    }
    const pathsForCoverage = (ctx.allPaths ?? []).filter(
      (p): p is PathPoint[] => !!p && p.length > 0,
    );
    for (const p of pathsForCoverage) {
      for (const t of ctx.placedTowers) {
        const st = towerStatsAtLevel(t.towerId, t.level);
        if (!st) continue;
        totalCoverage += pathCellsWithinRange({ col: t.col, row: t.row }, p, st.range);
      }
    }
    const owned = ctx.frontierOwned ?? [];
    let fIncome = 0, fStacks = 0;
    for (const b of owned) { fIncome += b.income; fStacks += b.growthStacks ?? 0; }
    state.push(
      clamp01(totalDps / 1000),
      clamp01(affordable / 32),
      clamp01((Number.isFinite(cheapestUpg) ? cheapestUpg : 0) / 1000),
      clamp01(maxed / 32),
      clamp01(totalUpgCost / 5000),
      clamp01(totalCoverage / 400),
      clamp01((ctx.placedTowers.length > 0 ? levelSumV8 / ctx.placedTowers.length : 0) / 5),
      clamp01(mobile / 8),
      clamp01(auras / 8),
      clamp01(owned.length / 8),
      clamp01(fIncome / 100),
      clamp01(fStacks / 20),
    );
    for (let z = 0; z < RL_ZONE_DIM; z++) {
      state.push(clamp01(zoneRoles[z][0] / 8), clamp01(zoneRoles[z][1] / 8),
                 clamp01(zoneRoles[z][2] / 8), clamp01(zoneRoles[z][3] / 8));
    }
  }
  return state;
}

/** Damage per second and range (cells) of `towerId` at upgrade `level`,
 *  walking the upgrade ladder like OpponentSimulation does. */
export function towerStatsAtLevel(towerId: string, level: number): { dps: number; range: number } | null {
  const def = TOWER_TYPES[towerId];
  if (!def) return null;
  let dmg = def.damage, rng = def.range, fr = def.fireRate;
  for (const up of def.upgrades ?? []) {
    if (up.level <= level) { dmg = up.damage; rng = up.range; fr = up.fireRate; }
  }
  const dps = dmg > 0 ? dmg / Math.max(0.05, (fr || 1000) / 1000) : 0;
  return { dps, range: Math.max(1, rng || 3) };
}

/** A placed tower's value in its spot: path cells in range, expected
 *  damage per passing creep (dps x cells in range), and the best upgrade's
 *  extra damage per creep and its cost. Pure function of the board, so the
 *  live game and the headless trainer compute it identically. */
export function towerValueFeatures(ctx: BotContext, t: PlacedTower): {
  cells: number; dmgPerCreep: number; upgGain: number; upgCost: number;
} {
  const cellsFor = (range: number) => {
    let n = 0;
    for (const p of ctx.allPaths ?? []) {
      if (p && p.length > 0) n += pathCellsWithinRange({ col: t.col, row: t.row }, p, range);
    }
    return n;
  };
  const now = towerStatsAtLevel(t.towerId, t.level);
  if (!now) return { cells: 0, dmgPerCreep: 0, upgGain: 0, upgCost: 0 };
  const cells = cellsFor(now.range);
  const dmgPerCreep = now.dps * cells;
  let upgGain = 0;
  let upgCost = 0;
  const def = TOWER_TYPES[t.towerId];
  const next = def?.upgrades?.find(u => u.level === t.level + 1);
  for (const c of upgradeChoices(t)) {
    let after: { dps: number; range: number } | null = null;
    if (c.branchId === null) {
      after = towerStatsAtLevel(t.towerId, t.level + 1);
    } else {
      const br = next?.branches?.find(b => b.id === c.branchId);
      if (br) after = towerStatsAtLevel(br.transformsTo, next!.level);
    }
    if (!after) continue;
    const gain = Math.max(0, after.dps * cellsFor(after.range) - dmgPerCreep);
    if (upgCost === 0 || gain > upgGain) { upgGain = gain; upgCost = c.cost; }
  }
  return { cells, dmgPerCreep, upgGain, upgCost };
}

/** JSON layer name prefix for a factorized head (camelCase → snake). */
export function structuredHeadLayer(head: RLHeadName): string {
  return 'head_' + head.replace(/[A-Z]/g, c => '_' + c.toLowerCase());
}

/** Input width of a head: the actor trunk output, plus a one-hot of the
 *  parent head's choice for conditioned heads. */
export function structuredHeadInputDim(head: RLHeadName, hidden: number): number {
  const parent = RL_HEAD_PARENTS[head];
  return hidden + (parent ? RL_HEAD_SIZES[parent] : 0);
}

export interface EntityPointerTokens {
  build: number[][];
  tower: number[][];
  frontier: number[][];
  zone: number[][];
}

const V6_BUILD_START = RL_STRUCTURED_BASE_DIM;
const V6_TOWER_START =
  V6_BUILD_START + RL_STRUCTURED_BUILD_SLOTS * RL_STRUCTURED_BUILD_SLOT_DIM;
const V6_FRONTIER_START =
  V6_TOWER_START + RL_MAX_TOWER_TARGETS * RL_STRUCTURED_TOWER_SLOT_DIM;
const V6_VALUE_START =
  V6_FRONTIER_START + RL_MAX_OWNED_FRONTIER * RL_STRUCTURED_FRONTIER_SLOT_DIM +
  RL_STRUCTURED_VERSUS_DIM;
const V6_DEF_START = RL_STRUCTURED_STATE_DIM_V5;
const V6_POS_START =
  V6_DEF_START + RL_STRUCTURED_BUILD_SLOTS * RL_STRUCTURED_TOWER_DEF_DIM;

function encodeEntityPointerTokens(
  L: PolicyWeights['layers'],
  state: number[],
): EntityPointerTokens {
  const build: number[][] = [];
  const bw = L.build_token_w!;
  const bb = L.build_token_b!;
  for (let i = 0; i < RL_STRUCTURED_BUILD_SLOTS; i++) {
    const x: number[] = [];
    const bs = V6_BUILD_START + i * RL_STRUCTURED_BUILD_SLOT_DIM;
    for (let k = 0; k < RL_STRUCTURED_BUILD_SLOT_DIM; k++) x.push(state[bs + k] ?? 0);
    const ds = V6_DEF_START + i * RL_STRUCTURED_TOWER_DEF_DIM;
    for (let k = 0; k < RL_STRUCTURED_TOWER_DEF_DIM; k++) x.push(state[ds + k] ?? 0);
    build.push(matvecTanh(bw, bb, x));
  }

  const tower: number[][] = [];
  const tw = L.tower_token_w!;
  const tb = L.tower_token_b!;
  for (let i = 0; i < RL_MAX_TOWER_TARGETS; i++) {
    const x: number[] = [];
    const ts = V6_TOWER_START + i * RL_STRUCTURED_TOWER_SLOT_DIM;
    for (let k = 0; k < RL_STRUCTURED_TOWER_SLOT_DIM; k++) x.push(state[ts + k] ?? 0);
    const rosterRaw = Math.round((state[ts + 1] ?? 0) * RL_STRUCTURED_BUILD_SLOTS) - 1;
    const roster = Math.max(0, Math.min(RL_STRUCTURED_BUILD_SLOTS - 1, rosterRaw));
    const vs = V6_VALUE_START + i * RL_STRUCTURED_TOWER_VALUE_DIM;
    for (let k = 0; k < RL_STRUCTURED_TOWER_VALUE_DIM; k++) x.push(state[vs + k] ?? 0);
    const ps = V6_POS_START + i * RL_STRUCTURED_TOWER_POS_DIM;
    for (let k = 0; k < RL_STRUCTURED_TOWER_POS_DIM; k++) x.push(state[ps + k] ?? 0);
    const ds = V6_DEF_START + roster * RL_STRUCTURED_TOWER_DEF_DIM;
    for (let k = 0; k < RL_STRUCTURED_TOWER_DEF_DIM; k++) x.push(state[ds + k] ?? 0);
    tower.push(matvecTanh(tw, tb, x));
  }

  const frontier: number[][] = [];
  const fw = L.frontier_token_w!;
  const fb = L.frontier_token_b!;
  for (let i = 0; i < RL_MAX_OWNED_FRONTIER; i++) {
    const x: number[] = [];
    const fs = V6_FRONTIER_START + i * RL_STRUCTURED_FRONTIER_SLOT_DIM;
    for (let k = 0; k < RL_STRUCTURED_FRONTIER_SLOT_DIM; k++) x.push(state[fs + k] ?? 0);
    frontier.push(matvecTanh(fw, fb, x));
  }

  const zone: number[][] = [];
  const zw = L.zone_token_w!;
  const zb = L.zone_token_b!;
  const zoneSlices = [23, 35, 47, 59, 71, 83, 99, 111];
  for (let z = 0; z < RL_ZONE_DIM; z++) {
    const x = zoneSlices.map(lo => state[lo + z] ?? 0);
    zone.push(matvecTanh(zw, zb, x));
  }
  return { build, tower, frontier, zone };
}

/** Actor trunk features and critic value for a schema-2 policy. */
export function forwardStructuredTrunk(
  p: PolicyWeights,
  state: number[],
): { features: number[]; value: number; tokens?: EntityPointerTokens } {
  const L = p.layers;
  const a0 = matvecTanh(L.actor_in_w!, L.actor_in_b!, state);
  const a1 = vecAdd(a0, matvecTanh(L.actor_res1_w!, L.actor_res1_b!, a0));
  const a2 = vecAdd(a1, matvecTanh(L.actor_res2_w!, L.actor_res2_b!, a1));
  const c0 = matvecTanh(L.critic_in_w!, L.critic_in_b!, state);
  const c1 = vecAdd(c0, matvecTanh(L.critic_res1_w!, L.critic_res1_b!, c0));
  const c2 = vecAdd(c1, matvecTanh(L.critic_res2_w!, L.critic_res2_b!, c1));
  const tokens = (p.arch === 'entity_pointer' || p.arch === 'entity_pointer_residual')
    ? encodeEntityPointerTokens(L, state)
    : undefined;
  return {
    features: a2,
    value: matvec(L.value_w, L.value_b, c2)[0],
    ...(tokens ? { tokens } : {}),
  };
}

/** Raw (unmasked) logits of one head. `parentIdx` is the parent head's
 *  chosen index for conditioned heads (ignored otherwise). For the
 *  entity_pointer architecture the four entity heads are pointer queries
 *  over token encodings instead of linear layers over state. */
export function structuredHeadLogits(
  p: PolicyWeights,
  head: RLHeadName,
  features: number[],
  parentIdx = -1,
  tokens?: EntityPointerTokens,
): number[] {
  const L = p.layers as unknown as Record<string, number[][] | number[]>;
  const name = structuredHeadLayer(head);
  if (p.arch === 'entity_pointer' && head === 'buildZone') {
    if (!tokens) throw new Error('structuredHeadLogits: buildZone needs entity tokens');
    const parentTok = parentIdx >= 0 && parentIdx < tokens.build.length
      ? tokens.build[parentIdx]
      : new Array<number>(features.length).fill(0);
    const q = matvecTanh(
      L[`${name}_w`] as number[][], L[`${name}_b`] as number[],
      [...features, ...parentTok],
    );
    const invRoot = 1 / Math.sqrt(features.length);
    return tokens.zone.map(k => {
      let s = 0;
      for (let i = 0; i < q.length; i++) s += q[i] * k[i];
      return s * invRoot;
    });
  }
  if (p.arch === 'entity_pointer' && ENTITY_POINTER_HEADS.has(head)) {
    if (!tokens) throw new Error(`structuredHeadLogits: ${head} needs entity tokens`);
    const q = matvecTanh(L[`${name}_w`] as number[][], L[`${name}_b`] as number[], features);
    const keys = head === 'buildTower'
      ? tokens.build
      : head === 'manageTarget' ? tokens.frontier : tokens.tower;
    const invRoot = 1 / Math.sqrt(features.length);
    return keys.map(k => {
      let s = 0;
      for (let i = 0; i < q.length; i++) s += q[i] * k[i];
      return s * invRoot;
    });
  }
  const parent = RL_HEAD_PARENTS[head];
  let input = features;
  if (parent) {
    const oneHot = new Array<number>(RL_HEAD_SIZES[parent]).fill(0);
    if (parentIdx >= 0) oneHot[parentIdx] = 1;
    input = [...features, ...oneHot];
  }
  const baseLogits = matvec(
    L[`${name}_w`] as number[][], L[`${name}_b`] as number[], input,
  );
  if (p.arch !== 'entity_pointer_residual') return baseLogits;
  if (head !== 'buildZone' && !ENTITY_POINTER_HEADS.has(head)) return baseLogits;
  if (!tokens) throw new Error(`structuredHeadLogits: ${head} needs entity tokens`);
  const resName = `res_${name}`;
  const rw = L[`${resName}_w`] as number[][] | undefined;
  const rb = L[`${resName}_b`] as number[] | undefined;
  if (!rw || !rb) throw new Error(`structuredHeadLogits: missing ${resName} layers`);
  const invRoot = 1 / Math.sqrt(features.length);
  if (head === 'buildZone') {
    const parentTok = parentIdx >= 0 && parentIdx < tokens.build.length
      ? tokens.build[parentIdx]
      : new Array<number>(features.length).fill(0);
    const q = matvecTanh(rw, rb, [...features, ...parentTok]);
    return baseLogits.map((v, j) => {
      const k = tokens!.zone[j];
      let s = 0;
      for (let i = 0; i < q.length; i++) s += q[i] * k[i];
      return v + s * invRoot;
    });
  }
  const q = matvecTanh(rw, rb, features);
  const keys = head === 'buildTower'
    ? tokens.build
    : head === 'manageTarget' ? tokens.frontier : tokens.tower;
  return baseLogits.map((v, j) => {
    const k = keys[j];
    let s = 0;
    for (let i = 0; i < q.length; i++) s += q[i] * k[i];
    return v + s * invRoot;
  });
}

/** grid4 placement head logits: four candidate-cell feature vectors
 *  (4 x 9) scored by a query from [global features, build-tower token,
 *  zone token] plus the learned per-slot cell bias. Mirrors
 *  EntityPointerActorCritic.cell_logits in policy.py. */
export function structuredGridCellLogits(
  p: PolicyWeights,
  features: number[],
  tokens: EntityPointerTokens,
  towerSlot: number,
  zoneIdx: number,
  cellFeatures: readonly number[],
): number[] {
  const L = p.layers as unknown as Record<string, number[][] | number[]>;
  const cw = L.cell_token_w as number[][];
  const cbf = L.cell_token_b as number[];
  if (!cw || !cbf) throw new Error('structuredGridCellLogits: missing cell_token layers');
  const zero = new Array<number>(features.length).fill(0);
  const towerTok = towerSlot >= 0 && towerSlot < tokens.build.length
    ? tokens.build[towerSlot] : zero;
  const zoneTok = zoneIdx >= 0 && zoneIdx < tokens.zone.length
    ? tokens.zone[zoneIdx] : zero;
  const q = matvecTanh(
    L.cell_head_w as number[][], L.cell_head_b as number[],
    [...features, ...towerTok, ...zoneTok],
  );
  const invRoot = 1 / Math.sqrt(features.length);
  const bias = (L.cell_bias as number[]) ?? [0, 0, 0, 0];
  return [0, 1, 2, 3].map(s => {
    const feat: number[] = [];
    const base = s * PLACEMENT_CELL_FEATURES;
    for (let k = 0; k < PLACEMENT_CELL_FEATURES; k++) {
      feat.push(cellFeatures[base + k] ?? 0);
    }
    const key = matvecTanh(cw, cbf, feat);
    let sum = 0;
    for (let i = 0; i < q.length; i++) sum += q[i] * key[i];
    return sum * invRoot + (bias[s] ?? 0);
  });
}

function maskedLogSoftmax(logits: number[], mask: readonly number[]): number[] {
  let max = -Infinity;
  for (let i = 0; i < logits.length; i++) if (mask[i] === 1 && logits[i] > max) max = logits[i];
  let sum = 0;
  for (let i = 0; i < logits.length; i++) if (mask[i] === 1) sum += Math.exp(logits[i] - max);
  const lse = max + Math.log(sum);
  return logits.map((l, i) => (mask[i] === 1 ? l - lse : -Infinity));
}

/** Sample (or argmax) one structured action autoregressively: kind first,
 *  then each argument head listed in RL_KIND_HEADS for that kind, each
 *  under its own mask. `maskFor(head, parentIdx)` supplies the mask for
 *  a head given its parent's choice, so branch / manage-action masks are
 *  exact for the chosen target. A null policy samples uniformly over each
 *  masked head (random-policy smoke runs).
 *
 *  Returns per-head indices, the exact joint log-probability, the critic
 *  value, and the masks actually used (flattened in RL_HEAD_NAMES order). */
export function sampleStructuredPolicy(
  policy: PolicyWeights | null,
  state: number[],
  masks: RLActionMasks,
  maskFor: (head: RLHeadName, parentIdx: number) => number[],
  deterministic: boolean,
  temperature = 1,
  rand: () => number = rng,
  opts?: {
    cellMaskFor?: (towerSlot: number, zone: number) => number[];
    gridCellFeaturesFor?: (towerSlot: number, zone: number) => number[];
  },
): { heads: number[]; logprob: number; value: number; flatMask: number[] } {
  const trunk = policy ? forwardStructuredTrunk(policy, state) : null;
  const heads = new Array<number>(RL_HEAD_NAMES.length).fill(-1);
  const used: Record<RLHeadName, number[]> = { ...masks };
  const useCell = policy?.placement === 'topk4' || policy?.placement === 'grid4';
  const useGrid = policy?.placement === 'grid4';
  let logprob = 0;

  const pick = (
    head: RLHeadName,
    mask: number[],
    parentIdx: number,
    logitsOverride?: number[],
  ): number => {
    if (!mask.some(m => m === 1)) {
      throw new Error(`sampleStructuredPolicy: head ${head} has an empty mask`);
    }
    const logits = logitsOverride ?? (trunk
      ? structuredHeadLogits(policy!, head, trunk.features, parentIdx, trunk.tokens)
      : new Array<number>(RL_HEAD_SIZES[head]).fill(0));
    const logp = maskedLogSoftmax(logits, mask);
    let idx = -1;
    if (deterministic) {
      for (let i = 0; i < logp.length; i++) if (mask[i] === 1 && (idx < 0 || logp[i] > logp[idx])) idx = i;
    } else {
      const drawLogp = temperature === 1 ? logp : maskedLogSoftmax(logits.map(l => l / temperature), mask);
      let r = rand();
      for (let i = 0; i < drawLogp.length; i++) {
        if (mask[i] !== 1) continue;
        idx = i;
        r -= Math.exp(drawLogp[i]);
        if (r <= 0) break;
      }
    }
    logprob += logp[idx];
    heads[RL_HEAD_NAMES.indexOf(head)] = idx;
    used[head] = mask;
    return idx;
  };

  const kindIdx = pick('kind', masks.kind, -1);
  const kind = RL_ACTION_KINDS[kindIdx];
  if (useCell && kind === 'build') {
    const towerIdx = pick('buildTower', maskFor('buildTower', -1), -1);
    const zoneIdx = pick('buildZone', maskFor('buildZone', towerIdx), towerIdx);
    const cellMask = opts?.cellMaskFor
      ? opts.cellMaskFor(towerIdx, zoneIdx)
      : masks.branch;
    const cellFeatures = useGrid
      ? (opts?.gridCellFeaturesFor?.(towerIdx, zoneIdx)
        ?? new Array<number>(PLACEMENT_CELL_SLOTS * PLACEMENT_CELL_FEATURES).fill(0))
      : [];
    const cellLogits = useGrid && trunk && trunk.tokens
      ? structuredGridCellLogits(
          policy!, trunk.features, trunk.tokens, towerIdx, zoneIdx, cellFeatures,
        )
      : undefined;
    pick('branch', cellMask, zoneIdx, cellLogits);
  } else {
    for (const head of RL_KIND_HEADS[kind]) {
      const parent = RL_HEAD_PARENTS[head];
      const parentIdx = parent ? heads[RL_HEAD_NAMES.indexOf(parent)] : -1;
      pick(head, maskFor(head, parentIdx), parentIdx);
    }
  }

  const flatMask: number[] = [];
  for (const head of RL_HEAD_NAMES) flatMask.push(...used[head]);
  return { heads, logprob, value: trunk ? trunk.value : 0, flatMask };
}

function extractStateBase(
  ctx: BotContext,
  towerIds: readonly string[],
  version: 1 | 2,
  slots: number,
): number[] {
  const clamp01 = (v: number): number => Math.min(1, Math.max(0, v));
  const counts = new Array<number>(slots).fill(0);
  const occupiedZones = new Set<number>();
  for (const t of ctx.placedTowers) {
    const idx = towerIds.indexOf(t.towerId);
    if (idx >= 0) counts[idx]++;
    occupiedZones.add(zoneOfCell(t.col, t.row));
  }

  const next = ctx.upcomingWaves?.[0];
  let nextCount = 0;
  let hasArmored = 0;
  let hasFlying = 0;
  let hasShielded = 0;
  if (next) {
    for (const g of next.groups) {
      nextCount += g.count;
      if (g.creepType === 'armored') hasArmored = 1;
      if (g.creepType.includes('fly')) hasFlying = 1;
      if (g.creepType === 'shielded') hasShielded = 1;
    }
  }

  return [
    clamp01((ctx.wave ?? 0) / 20),
    clamp01((ctx.budget ?? 0) / 1000),
    clamp01((ctx.lives ?? 0) / 100),
    clamp01(ctx.placedTowers.length / 100),
    ...counts.map(c => clamp01(c / 20)),
    clamp01(nextCount / 50),
    hasArmored,
    hasFlying,
    hasShielded,
    version === 1
      ? (ctx.betweenWaves ? 1 : 0)
      : clamp01(occupiedZones.size / RL_ZONE_DIM),
    clamp01(ctx.candidateCells.length / 936),
  ];
}

/** Candidate cell closest to any path point (squared distance).
 *  When `zone` is given, only cells in that zone are considered.
 *  Null when there are no candidates or no known path. */
export function closestCellToPath(
  ctx: BotContext,
  zone?: number,
): { col: number; row: number } | null {
  const cells = zone === undefined
    ? ctx.candidateCells
    : ctx.candidateCells.filter(c => zoneOfCell(c.col, c.row) === zone);
  if (cells.length === 0) return null;
  const paths = (ctx.allPaths ?? []).filter(
    (p): p is { col: number; row: number }[] => !!p && p.length > 0,
  );
  if (paths.length === 0) return cells[0];
  let best: { col: number; row: number } | null = null;
  let bestDist = Infinity;
  for (const c of cells) {
    for (const path of paths) {
      for (const p of path) {
        const dx = p.col - c.col;
        const dy = p.row - c.row;
        const d = dx * dx + dy * dy;
        if (d < bestDist) {
          bestDist = d;
          best = c;
        }
      }
    }
  }
  return best;
}

function matvec(w: number[][], b: number[], x: number[]): number[] {
  const out: number[] = new Array(w.length);
  for (let j = 0; j < w.length; j++) {
    let sum = b[j];
    const row = w[j];
    for (let k = 0; k < x.length; k++) sum += row[k] * x[k];
    out[j] = sum;
  }
  return out;
}

function matvecRelu(w: number[][], b: number[], x: number[]): number[] {
  return matvec(w, b, x).map(v => Math.max(0, v));
}

function matvecTanh(w: number[][], b: number[], x: number[]): number[] {
  return matvec(w, b, x).map(v => Math.tanh(v));
}

function vecAdd(a: number[], b: number[]): number[] {
  const out: number[] = new Array(a.length);
  for (let i = 0; i < a.length; i++) out[i] = a[i] + b[i];
  return out;
}

function softmax(logits: number[]): number[] {
  const max = Math.max(...logits);
  const exps = logits.map(l => Math.exp(l - max));
  const sum = exps.reduce((s, e) => s + e, 0);
  return exps.map(e => e / sum);
}

/** The RL policy's action ranking for one decision, as the advisor
 *  needs it: per build action a (tower, zone) pair, plus save and
 *  upgrade. Masked exactly like the bot (see computePolicyMask), so
 *  the advisor can never recommend an action the CPU couldn't take. */
export interface PolicyRanking {
  /** Ranked build actions (probability desc) that pass the mask. */
  builds: { towerId: string; zone: number; prob: number }[];
  /** Probability the policy saves its gold. */
  saveProb: number;
  /** Probability the policy upgrades an existing tower. */
  upgradeProb: number;
  /** Slots the policy was trained with (for state extraction). */
  buildSlots: number;
  /** State feature version the policy expects. */
  stateVersion: 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;
}

/** Run a policy over a state + mask and return its ranking. Pure;
 *  exported for tests and the PlacementAdvisor. */
export function rankPolicyActions(
  policy: PolicyWeights,
  towerIds: readonly string[],
  state: number[],
  mask: number[],
): PolicyRanking {
  const shape = derivePolicyShape(policy);
  if (shape.policySchema === RL_POLICY_SCHEMA_STRUCTURED_V2) {
    throw new Error('rankPolicyActions: schema-2 ranking requires the factorized executor');
  }
  const { buildSlots, stateVersion } = shape;
  const { logits } = forwardPolicy(policy, state);
  const masked = logits.map((l, i) => (mask[i] === 1 ? l : -1e9));
  const probs = softmax(masked);
  const builds: { towerId: string; zone: number; prob: number }[] = [];
  for (let i = 0; i < buildSlots; i++) {
    const towerId = towerIds[i];
    if (!towerId) continue;
    for (let z = 0; z < RL_ZONE_DIM; z++) {
      const a = i * RL_ZONE_DIM + z;
      if (mask[a] === 1) builds.push({ towerId, zone: z, prob: probs[a] });
    }
  }
  builds.sort((a, b) => b.prob - a.prob);
  const saveAction = buildSlots * RL_ZONE_DIM;
  return {
    builds,
    saveProb: probs[saveAction] ?? 0,
    upgradeProb: probs[saveAction + 1] ?? 0,
    buildSlots,
    stateVersion,
  };
}

/** Joint log-probability of a recorded structured action under a schema-2
 *  policy: log p(kind) plus the masked log-prob of each argument head the
 *  kind uses. `flatMask` is the per-head masks in RL_HEAD_NAMES order (as
 *  recorded in trajectories). Mirrors StructuredActorCritic.evaluate in
 *  ml/desktop/rl/policy.py; pinned by the parity fixture test. */
export function structuredLogProb(
  policy: PolicyWeights,
  state: number[],
  flatMask: readonly number[],
  heads: readonly number[],
  cellFeatures?: readonly number[],
): { logprob: number; value: number } {
  const { features, value, tokens } = forwardStructuredTrunk(policy, state);
  let offset = 0;
  let logprob = 0;
  const kind = RL_ACTION_KINDS[heads[0]];
  const useCell = policy.placement === 'topk4' || policy.placement === 'grid4';
  const used = new Set<RLHeadName>(['kind', ...RL_KIND_HEADS[kind]]);
  if (useCell && kind === 'build') used.add('branch');
  for (let j = 0; j < RL_HEAD_NAMES.length; j++) {
    const head = RL_HEAD_NAMES[j];
    const size = RL_HEAD_SIZES[head];
    if (used.has(head)) {
      const parent = RL_HEAD_PARENTS[head];
      let parentIdx = parent ? heads[RL_HEAD_NAMES.indexOf(parent)] : -1;
      let logits: number[];
      if (policy.placement === 'grid4' && head === 'branch' && kind === 'build') {
        if (!cellFeatures) {
          throw new Error('structuredLogProb: grid4 build log-prob needs cellFeatures');
        }
        const towerIdx = heads[RL_HEAD_NAMES.indexOf('buildTower')];
        const zoneIdx = heads[RL_HEAD_NAMES.indexOf('buildZone')];
        logits = structuredGridCellLogits(
          policy, features, tokens!, towerIdx, zoneIdx, cellFeatures,
        );
      } else {
        if (policy.placement === 'topk4' && head === 'branch') {
          parentIdx = kind === 'build'
            ? heads[RL_HEAD_NAMES.indexOf('buildZone')]
            : heads[RL_HEAD_NAMES.indexOf('upgradeTarget')];
        }
        logits = structuredHeadLogits(policy, head, features, parentIdx, tokens);
      }
      logprob += maskedLogSoftmax(logits, flatMask.slice(offset, offset + size))[heads[j]];
    }
    offset += size;
  }
  return { logprob, value };
}
