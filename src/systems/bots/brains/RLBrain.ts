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
  armyExposureScorer,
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
  encodeStructuredAction, decodeStructuredAction, flattenStructuredMasks, RLActionKind,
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

/** Structured state v9 — explicit semantic entity token pack used by
 *  EntitySetActorCritic (arch 'entity_set_v2'). Unlike the flat prefixes
 *  above it has no roster-index / slot-index features: every placed tower
 *  carries its own `towerDefinitionFeaturesV2(t.towerId)`, so branch-
 *  transformed towers (mech_piercer, nature_razor_bramble) and arbitrary
 *  Random/Chaos rosters are represented accurately.
 *
 *  Layout (1907 dims), mirrored in ml/desktop/rl/env.py:
 *    global   (75): 34 core + 8 map-topology summary + 3 upcoming waves x9
 *                   + 6 Versus features
 *    8 build  x 32: present, affordable, cost/1000, onboard count/16,
 *                   towerDefinitionFeaturesV2 x28
 *    32 tower x 40: present, level/5, upgrade-affordable, cheapest cost/1000,
 *                   sell value/1000, zone/11, col, row, cells/40,
 *                   log1p(dmgPerCreep)/10, log1p(upgGain)/10, upgValue/10,
 *                   towerDefinitionFeaturesV2 x28
 *    12 zone  x 18: v4 tower-cover, v5 maze, v6 exposure, v7 exit-prox &
 *                   traffic, v8 aura-cover & short-cover, v7 cand/onpath/
 *                   levels/dps, v8 role mix x4, centroid (cx, cy)
 *    8 frontier x10: present, mechanic one-hot x5, actionable, income/100,
 *                   growth stacks/20, dormant waves/10
 */
export const RL_STRUCTURED_V9_GLOBAL_CORE_DIM = 34;
export const RL_STRUCTURED_V9_TOPOLOGY_DIM = 8;
export const RL_STRUCTURED_V9_WAVES = 3;
export const RL_STRUCTURED_V9_WAVE_DETAIL_DIM = 9;
export const RL_STRUCTURED_V9_VERSUS_DIM = 6;
export const RL_STRUCTURED_V9_GLOBAL_DIM =
  RL_STRUCTURED_V9_GLOBAL_CORE_DIM + RL_STRUCTURED_V9_TOPOLOGY_DIM +
  RL_STRUCTURED_V9_WAVES * RL_STRUCTURED_V9_WAVE_DETAIL_DIM +
  RL_STRUCTURED_V9_VERSUS_DIM; // 75
export const RL_STRUCTURED_TOWER_DEF_V2_DIM = 28;
export const RL_STRUCTURED_V9_BUILD_SLOTS = RL_STRUCTURED_BUILD_SLOTS; // 8
export const RL_STRUCTURED_V9_BUILD_TOKEN_DIM = 4 + RL_STRUCTURED_TOWER_DEF_V2_DIM; // 32
export const RL_STRUCTURED_V9_TOWER_SLOTS = RL_MAX_TOWER_TARGETS; // 32
export const RL_STRUCTURED_V9_TOWER_TOKEN_DIM =
  12 + RL_STRUCTURED_TOWER_DEF_V2_DIM; // 40
export const RL_STRUCTURED_V9_ZONE_SLOTS = RL_ZONE_DIM; // 12
export const RL_STRUCTURED_V9_ZONE_TOKEN_DIM = 18;
export const RL_STRUCTURED_V9_FRONTIER_SLOTS = RL_MAX_OWNED_FRONTIER; // 8
export const RL_STRUCTURED_V9_FRONTIER_TOKEN_DIM = 10;
export const RL_STRUCTURED_V9_GLOBAL_START = 0;
export const RL_STRUCTURED_V9_BUILD_START =
  RL_STRUCTURED_V9_GLOBAL_START + RL_STRUCTURED_V9_GLOBAL_DIM; // 75
export const RL_STRUCTURED_V9_TOWER_START =
  RL_STRUCTURED_V9_BUILD_START +
  RL_STRUCTURED_V9_BUILD_SLOTS * RL_STRUCTURED_V9_BUILD_TOKEN_DIM; // 331
export const RL_STRUCTURED_V9_ZONE_START =
  RL_STRUCTURED_V9_TOWER_START +
  RL_STRUCTURED_V9_TOWER_SLOTS * RL_STRUCTURED_V9_TOWER_TOKEN_DIM; // 1611
export const RL_STRUCTURED_V9_FRONTIER_START =
  RL_STRUCTURED_V9_ZONE_START +
  RL_STRUCTURED_V9_ZONE_SLOTS * RL_STRUCTURED_V9_ZONE_TOKEN_DIM; // 1827
export const RL_STRUCTURED_STATE_DIM_V9 =
  RL_STRUCTURED_V9_FRONTIER_START +
  RL_STRUCTURED_V9_FRONTIER_SLOTS * RL_STRUCTURED_V9_FRONTIER_TOKEN_DIM; // 1907

/** Runtime feature-ablation toggles for evaluating whether v7/v8 blocks
 *  actually drive a trained policy. Both default off; set via
 *  RL_ZERO_FEATURES=v7,v8 in the environment or the options below. */
export const RL_FEATURE_ZERO_V6 =
  typeof process !== 'undefined' && /(^|,)v6(,|$)/.test(process.env?.RL_ZERO_FEATURES ?? '');
export const RL_FEATURE_ZERO_V7 =
  typeof process !== 'undefined' && /(^|,)v7(,|$)/.test(process.env?.RL_ZERO_FEATURES ?? '');
export const RL_FEATURE_ZERO_V8 =
  typeof process !== 'undefined' && /(^|,)v8(,|$)/.test(process.env?.RL_ZERO_FEATURES ?? '');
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
export type RLStructuredStateVersion = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9;
export function structuredStateDim(version: RLStructuredStateVersion): number {
  if (version === 9) return RL_STRUCTURED_STATE_DIM_V9;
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

/** 28-dim semantic tower-definition vector for state v9 / entity_set_v2.
 *  Fixes the duplicate-aura slot of the v6 16-dim vector and adds splash,
 *  chain, slow strength, armor/shield shred, DoT, econ/gold-on-hit,
 *  anti-air, mobile, firewall-link, aura strength, expiry/decay, best
 *  upgrade DPS gain, branch availability and damage type. Every entry is
 *  normalized to [0, 1] (role one-hot is 0/1). Mirrored dimensionally in
 *  ml/desktop/rl/env.py (STRUCTURED_TOWER_DEF_V2_DIM = 28). */
export function towerDefinitionFeaturesV2(towerId?: string): number[] {
  const zeros = new Array<number>(RL_STRUCTURED_TOWER_DEF_V2_DIM).fill(0);
  if (!towerId) return zeros;
  const def = TOWER_TYPES[towerId];
  if (!def) return zeros;
  const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
  const fireSeconds = Math.max(0.05, (def.fireRate || 1000) / 1000);
  const dps = def.damage > 0 ? def.damage / fireSeconds : 0;
  const role = getTowerRole(def);
  const traits: any[] = def.traits ?? [];
  const trait = (id: string) => traits.find(tr => tr.id === id);
  const hasTraitId = (id: string) => trait(id) ? 1 : 0;

  // AoE / delivery depth.
  const splashRadius = Number(trait('splash_damage')?.radius ?? 0) ||
    Number(trait('mobile_unit')?.attackSplash ?? 0);
  const chainCount = Number(trait('chain_damage')?.chainCount ?? 0);

  // Slow strength (1 - speed factor), from hit slow / slow aura.
  let slow = 0;
  for (const id of ['slow_on_hit', 'slow_aura']) {
    const tr = trait(id);
    if (tr && typeof tr.factor === 'number') slow = Math.max(slow, 1 - tr.factor);
  }

  // Armor shred + shield strip.
  const shred = Number(trait('armor_shred_on_hit')?.shredAmount ?? 0);
  const stripShield = hasTraitId('strip_shield') || hasTraitId('bonus_vs_shield') ? 1 : 0;

  // Damage-over-time strength (burn DPS + percent-HP poison scaled x1000).
  let dot = 0;
  for (const tr of traits) {
    if (tr.id === 'burn_dot' || tr.id === 'virus_spread') dot += Number(tr.dps ?? 0);
    else if (tr.id === 'poison_dot') dot += Number(tr.percentPerSec ?? 0) * 1000;
  }

  // Economy / gold-on-hit.
  let econ = 0;
  for (const tr of traits) {
    if (tr.id === 'gold_on_hit') econ += Number(tr.amount ?? 1) / 10;
    else if (tr.id === 'gold_per_kill_range') econ += Number(tr.goldPerKill ?? 1) / 10;
    else if (tr.id === 'jackpot') econ += Number(tr.killChance ?? 0.04) * 4;
    else if (tr.id === 'life_on_kill') econ += Number(tr.chance ?? 0.02) * 4;
  }

  const antiAir = hasTraitId('anti_air') || hasTraitId('bonus_vs_flying') ||
    hasTraitId('bonus_vs_air') ? 1 : 0;

  // Aura / support strength: largest relevant percent/chance value.
  const AURA_IDS = new Set([
    'damage_aura', 'rate_aura', 'range_aura', 'crit_aura',
    'adjacency_buff', 'faction_speed_aura', 'commander_aura',
    'acolyte_blessing_aura', 'mute_mage_aura', 'slow_aura',
    'tower_aura_damage', 'spell_amp', 'conduit_link',
  ]);
  let aura = 0;
  for (const tr of traits) {
    if (!AURA_IDS.has(tr.id)) continue;
    let v = tr.percent ?? tr.damagePercent ?? tr.ratePercent ?? tr.chance ??
      tr.ampPercent ?? tr.ampAmount ?? tr.blessingChance;
    if (v === undefined && typeof tr.factor === 'number') v = 1 - tr.factor;
    if (v === undefined) v = 0.2;
    aura = Math.max(aura, Number(v));
  }

  const expiry = hasTraitId('expires_after_waves') || hasTraitId('decay_per_wave')
    ? 1 : 0;

  // Best upgrade DPS gain ratio (regular upgrade or branch transform),
  // expressed as fraction of 2x current DPS so it stays in [0, 1].
  let bestUpDps = dps;
  for (const up of def.upgrades ?? []) {
    const uf = Math.max(0.05, (up.fireRate || 1000) / 1000);
    if (up.damage > 0) bestUpDps = Math.max(bestUpDps, up.damage / uf);
    for (const br of up.branches ?? []) {
      const target = TOWER_TYPES[br.transformsTo];
      if (!target || target.damage <= 0) continue;
      const tf = Math.max(0.05, (target.fireRate || 1000) / 1000);
      bestUpDps = Math.max(bestUpDps, target.damage / tf);
    }
  }
  const upgGainRatio = dps > 0 ? clamp01((bestUpDps - dps) / (dps * 2)) : 0;
  const hasBranch = (def.upgrades ?? []).some(up => (up.branches?.length ?? 0) > 0)
    ? 1 : 0;

  const dmgType = hasTraitId('true_damage')
    ? 1
    : def.damageType === 'magic' ? 0.5 : 0;

  return [
    clamp01(def.cost / 1000),      // 0 cost
    clamp01(def.damage / 200),     // 1 damage
    clamp01(def.range / 20),       // 2 range
    clamp01((def.fireRate || 0) / 3000), // 3 fire rate (ms interval)
    clamp01(dps / 200),            // 4 DPS
    clamp01(dps / Math.max(1, def.cost)), // 5 DPS per gold
    def.ultimate ? 1 : 0,          // 6 ultimate
    ...RL_TOWER_ROLES.map(r => r === role ? 1 : 0), // 7..12 role one-hot
    clamp01(splashRadius / 120),   // 13 splash radius
    clamp01(chainCount / 5),       // 14 chain count
    clamp01(slow),                 // 15 slow strength
    clamp01(shred / 5),            // 16 armor shred
    stripShield,                   // 17 shield strip/bonus
    clamp01(dot / 50),             // 18 DoT strength
    clamp01(econ),                 // 19 gold-on-hit / econ
    antiAir,                       // 20 anti-air
    hasTraitId('mobile_unit'),     // 21 mobile unit
    hasTraitId('firewall_link'),   // 22 firewall link
    clamp01(aura * 2),             // 23 aura strength
    expiry,                        // 24 expiry/decay
    upgGainRatio,                  // 25 best-upgrade DPS gain ratio
    hasBranch,                     // 26 has branch
    dmgType,                       // 27 damage type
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
  /** True when the episode stopped on a time/wave limit rather than a
   *  true terminal. The trainer bootstraps the value of the next state
   *  instead of treating it as absorbing. */
  truncated?: boolean;
  /** Optional critic estimate for the state immediately after a
   *  truncated episode (used by GAE instead of 0). */
  bootstrap_value?: number;
  /** Schema-2: chosen index per head in RL_HEAD_NAMES order, -1 when the
   *  sampled kind does not use that head. When the sampled action could
   *  not be executed and the env downgraded to skip, this records the
   *  executed `wait` action instead of the unreachable sampled one. */
  structuredHeads?: number[];
  /** Schema-2: decoded action (debug only; structuredHeads is canonical). */
  structuredAction?: StructuredRLAction;
  /** True when the sampled structured action was replaced by skip. */
  downgraded?: boolean;
  /** Schema-2 grid4: 4 x 9 candidate-cell feature bank for a build step. */
  cellFeatures?: number[];
  /** Optional per-head teacher distributions for soft distillation.
   *  All probabilities are masked and normalized at T=1. Conditional
   *  rows exist only for the heads the sampled kind actually uses;
   *  unused rows are all-zero. Shape matches distill_structured's
   *  soft_tensors() plus the full set of argument heads. */
  soft?: SoftHeadDistributions;
}

/** Per-head masked teacher distributions for one decision. */
export interface SoftHeadDistributions {
  /** p(kind), length 7. */
  kind: number[];
  /** p(buildTower | build), length 8. */
  buildTower: number[];
  /** q(buildZone | build, tower=t), shape [8][12]. */
  buildZone: number[][];
  /** p(upgradeTarget | upgrade), length 32. */
  upgradeTarget: number[];
  /** q(branch | upgrade, target=t), shape [32][4]. For cell-placement
   *  builds, `cell` carries the 4-way shortlist distribution instead. */
  branch: number[][];
  /** p(sellTarget | sell), length 32. */
  sellTarget: number[];
  /** p(send | send), length 8. */
  send: number[];
  /** p(frontierBuy | frontierBuy), length 2. */
  frontierBuy: number[];
  /** p(manageTarget | frontierManage), length 8. */
  manageTarget: number[];
  /** q(manageAction | frontierManage, target=t), shape [8][3]. */
  manageAction: number[][];
  /** q(cell | build, tower, zone), shape [4] for topk4/grid4 builds. */
  cell?: number[];
  /** Conditional masks matching the distributions above. Empty rows
   *  mean "parent not legal". Keeping these makes soft distillation
   *  exact for alternative parents instead of reusing the chosen
  *  parent's mask. */
  buildZoneMasks?: number[][];
  branchMasks?: number[][];
  manageActionMasks?: number[][];
}

/** A hand-written or searched build plan, expressed in the policy's own
 *  masked action space so its games can be used as training labels. */
export interface ScriptedPlan {
  acts: boolean;
  /** Head indices in RL_HEAD_NAMES order, or null to defer to the policy. */
  heads(
    ctx: BotContext, masks: RLActionMasks,
    maskFor: (head: RLHeadName, parentIdx: number) => number[],
    pickCell: (tower: TowerType, zone: number) => { col: number; row: number } | null,
  ): number[] | null;
  /** The action that was really played, whoever chose it. */
  played(ctx: BotContext, action: StructuredRLAction, spent: number): void;
}

/** One-hot SoftHeadDistributions for a scripted action. */
function oneHotSoft(
  heads: readonly number[],
  maskFor: (head: RLHeadName, parentIdx: number) => number[],
): SoftHeadDistributions {
  const at = (h: RLHeadName) => heads[RL_HEAD_NAMES.indexOf(h)];
  const hot = (h: RLHeadName) => Array.from({ length: RL_HEAD_SIZES[h] }, (_, i) => (i === at(h) ? 1 : 0));
  const flat = (h: RLHeadName) => (at(h) < 0 ? [] : hot(h));
  const child = (h: RLHeadName, p: RLHeadName, mask: boolean) =>
    Array.from({ length: RL_HEAD_SIZES[p] }, (_, i) =>
      (at(h) < 0 || i !== at(p) ? [] : mask ? maskFor(h, i) : hot(h)));
  return {
    kind: hot('kind'), buildTower: flat('buildTower'), upgradeTarget: flat('upgradeTarget'),
    sellTarget: flat('sellTarget'), send: flat('send'), frontierBuy: flat('frontierBuy'),
    manageTarget: flat('manageTarget'),
    buildZone: child('buildZone', 'buildTower', false),
    branch: child('branch', 'upgradeTarget', false),
    manageAction: child('manageAction', 'manageTarget', false),
    buildZoneMasks: child('buildZone', 'buildTower', true),
    branchMasks: child('branch', 'upgradeTarget', true),
    manageActionMasks: child('manageAction', 'manageTarget', true),
  };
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
  /** Record per-head masked teacher distributions in each trajectory
   *  step for soft-target distillation. Off by default. */
  recordSoftTargets?: boolean;
  /** Schema-2 DAgger labelling: a second policy that never acts. At every
   *  decision it is queried on the same board (through its own state
   *  version) and the recorded heads / mask / soft / value become ITS
   *  answers, while `policyPath` keeps driving the match. */
  teacherPolicyPath?: string;
  /** Schema-2: a scripted build plan that labels every decision instead of a
   *  teacher network. With `acts` it also plays the match; without, the
   *  policy plays and the plan only answers what it would have done. */
  scripted?: ScriptedPlan;
  /** Schema-2: record trajectory states in this layout instead of the
   *  acting policy's own (e.g. v9 states from a v2 teacher's games). */
  recordStateVersion?: RLStructuredStateVersion;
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
  stateVersion?: 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9;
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
  arch?: 'shared' | 'decoupled_res' | 'decoupled_res_factorized' | 'entity_pointer' | 'entity_pointer_residual' | 'entity_set_v2';
  /** entity_set_v2 metadata (critic width / symlog two-hot value bins). */
  critic_hidden?: number[];
  value_bins?: number;
  value_symlog_min?: number;
  value_symlog_max?: number;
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
  /** Trained with unlimited moves per build phase; play it the same way. */
  readonly fastBuild = true;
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
   *  (122 dims), 9 is the entity_set_v2 token-pack state (1907 dims).
   *  Derived from the policy's state_dim so an old policy keeps its old
   *  inputs. */
  private stateVersion: 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 = 2;
  /** Build slots for this faction (7 for <=7-tower factions, 8 for 8-tower). */
  private buildSlots: number = RL_MAX_BUILD_ACTIONS;
  /** Action-space size for this brain (86 for 7-slot, 98 for 8-slot, 9 for v1). */
  private actionDim: number = RL_ACTION_DIM;
  private deterministic: boolean;
  private planningCells: boolean;
  private temperature: number;
  private policyRng: () => number;
  private recordTrajectory: boolean;
  private recordSoftTargets: boolean;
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
  private teacher: PolicyWeights | null = null;
  private scripted: ScriptedPlan | null = null;
  private recordStateVersion: RLStructuredStateVersion | null = null;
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
  /** Sell proceeds credited to the current reward window. Gold from
   *  selling is a refund of prior investment, not earned income, so it
   *  must be subtracted from the budget-delta income formula. */
  private windowSellRefunds = 0;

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
    this.recordSoftTargets = options.recordSoftTargets ?? false;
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
    this.recordStateVersion = options.recordStateVersion ?? null;
    this.scripted = options.scripted ?? null;
    if (this.scripted && this.policySchema !== RL_POLICY_SCHEMA_STRUCTURED_V2) {
      throw new Error('RLBrain: a scripted plan needs a schema-2 policy (legacy policies would ignore it)');
    }
    if (options.teacherPolicyPath) {
      const teacher = loadPolicyCached(options.teacherPolicyPath);
      if (derivePolicyShape(teacher).policySchema !== RL_POLICY_SCHEMA_STRUCTURED_V2 ||
          this.policySchema !== RL_POLICY_SCHEMA_STRUCTURED_V2) {
        throw new Error('RLBrain: teacherPolicyPath needs schema-2 acting and teacher policies');
      }
      if (teacher.placement || this.policy?.placement) {
        throw new Error('RLBrain: teacher labelling does not support cell-placement policies');
      }
      this.teacher = teacher;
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
    this.windowSellRefunds = 0;
  }

  /**
   * Log-probability of the forced `wait` action under the current
   * policy. Used when a sampled structured action is downgraded so
   * the trajectory records the behavior-policy probability of the
   * action the environment actually executed.
   */
  private waitLogProb(state: number[], flatMask: readonly number[]): number {
    const waitHeads = encodeStructuredAction({ kind: 'wait' });
    if (this.policy) {
      return structuredLogProb(this.policy, state, flatMask, waitHeads).logprob;
    }
    // Uniform random policy: only the kind head is used.
    const legal = flatMask.slice(0, RL_ACTION_KINDS.length)
      .reduce((a, b) => a + (b === 1 ? 1 : 0), 0);
    return legal > 0 ? -Math.log(legal) : 0;
  }

  /**
   * End-of-episode finalization, called by the runner after
   * runMatch returns. Credits the terminal +1 (win) / -1 (loss) to
   * the decisions that led to the final wave (same weighting as the
   * shaped reward), then marks the last step done. The final wave's
   * shaped reward is intentionally left unsettled — the terminal
   * bonus stands in for it.
   *
   * When `truncated` is true the episode ended on a time/wave limit
   * rather than a true terminal (e.g. endless cap reached). We keep
   * the survival bonus but mark the step truncated so GAE bootstraps
   * the next value instead of treating the cap as absorbing.
   *
   * `terminalReward` replaces the +1/-1 (endless training pays by whether
   * the standard match length was cleared, not by whether the cap was hit).
   */
  finalize(won: boolean, opts?: {
    truncated?: boolean; bootstrapValue?: number; terminalReward?: number;
  }): void {
    const last = this.trajectory[this.trajectory.length - 1];
    if (!last) return;
    this.creditWindow(opts?.terminalReward ?? (won ? 1.0 : -1.0));
    this.window = [];
    last.done = true;
    if (opts?.truncated) {
      last.truncated = true;
      if (opts.bootstrapValue !== undefined) {
        last.bootstrap_value = opts.bootstrapValue;
      }
    }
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
    const maskFor = (head: RLHeadName, parentIdx: number): number[] => {
      if (head === 'branch') return computeBranchMask(ctx, parentIdx);
      if (head === 'manageAction') return computeManageActionMask(ctx, parentIdx);
      return masks[head];
    };
    const sample = sampleStructuredPolicy(
      policy, state, masks, maskFor,
      this.deterministic,
      this.temperature,
      this.policyRng,
      {
        ...(cellPlacement
          ? {
              cellMaskFor: (towerSlot: number, zone: number) => {
                const list = cellInfoFor(towerSlot, zone);
                return [0, 1, 2, 3].map(i => (i < list.length ? 1 : 0));
              },
              gridCellFeaturesFor: gridCell ? cellFeaturesFor : undefined,
            }
          : {}),
        soft: this.recordSoftTargets && !this.teacher,
      },
    );
    const planned = this.scripted?.heads(ctx, masks, maskFor,
      (tower, zone) => this.pickCellInZone(ctx, tower, zone)) ?? null;
    if (planned && this.scripted!.acts) sample.heads = planned;
    // Teacher labels are computed before the action is applied, on the
    // same board and masks. Greedy, so no RNG is consumed.
    const label = this.teacher && this.recordTrajectory
      ? sampleStructuredPolicy(
          this.teacher,
          extractStructuredState(ctx, this.towerIds, this.teacher.structured_state_version ?? 1),
          masks, maskFor, true, 1, this.policyRng, { soft: this.recordSoftTargets },
        )
      : null;
    const recordedState = this.recordStateVersion === null ||
        this.recordStateVersion === this.structuredStateVersion || !this.recordTrajectory
      ? state
      : extractStructuredState(ctx, this.towerIds, this.recordStateVersion);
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
    const playedAction: StructuredRLAction = resolved ? action : { kind: 'wait' };

    let spent = 0;
    let refunded = 0;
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
    } else if (decision.kind === 'sell') {
      refunded = ctx.placedTowers.find(
        t => t.col === decision.col && t.row === decision.row,
      )?.sellValue ?? 0;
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

    this.scripted?.played(ctx, playedAction, spent);

    if (this.recordTrajectory) {
      const downgraded = !resolved;
      const executedHeads = downgraded
        ? encodeStructuredAction({ kind: 'wait' })
        : sample.heads;
      const executedAction = downgraded ? ({ kind: 'wait' } as const) : action;
      const step: TrajectoryStep = {
        step: this.trajectory.length,
        wave: ctx.wave ?? 0,
        state: recordedState,
        action: 0,
        logprob: downgraded
          ? this.waitLogProb(state, sample.flatMask)
          : sample.logprob,
        value: sample.value,
        reward: shaping,
        mask: sample.flatMask,
        done: false,
        structuredHeads: executedHeads,
        structuredAction: executedAction,
        ...(downgraded ? { downgraded: true } : {}),
        ...(sample.soft ? { soft: sample.soft } : {}),
        ...(buildCellFeatures && !downgraded
          ? { cellFeatures: buildCellFeatures } : {}),
      };
      if (label) {
        step.logprob = label.logprob;
        step.value = label.value;
        step.mask = label.flatMask;
        step.structuredHeads = label.heads;
        step.structuredAction = decodeStructuredAction(label.heads);
        if (label.soft) step.soft = label.soft;
      }
      if (planned) {
        step.structuredHeads = planned;
        step.structuredAction = decodeStructuredAction(planned);
        // Same convention as the policy path: child segments hold the
        // mask for the parent actually chosen.
        const used = { ...masks };
        for (const h of ['branch', 'manageAction'] as const) {
          const parent = planned[RL_HEAD_NAMES.indexOf(RL_HEAD_PARENTS[h]!)];
          if (parent >= 0) used[h] = maskFor(h, parent);
        }
        step.mask = flattenStructuredMasks(used);
        if (this.recordSoftTargets) step.soft = oneHotSoft(planned, maskFor);
      }
      this.trajectory.push(step);
      this.window.push({ step, spent });
      this.windowSellRefunds += refunded;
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
    const armyExposure = armyExposureScorer(ctx);
    const baseArmyExp = armyExposure(paths);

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
        const newArmyExp = armyExposure(newPaths);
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
      (ctx.budget ?? 0) - this.windowStartGold + totalSpent
        - this.windowSellRefunds,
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
    this.windowSellRefunds = 0;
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
    if (ssv !== 1 && ssv !== 2 && ssv !== 3 && ssv !== 4 && ssv !== 5 &&
        ssv !== 6 && ssv !== 7 && ssv !== 8 && ssv !== 9) {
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
    const isEntitySet = raw.arch === 'entity_set_v2';
    const isTokenArch = isEntityPointer || isResidual;
    if (!isTokenArch && !isEntitySet && raw.arch !== 'decoupled_res_factorized') {
      throw new Error(
        `RLBrain: schema-2 policy ${source} must use arch 'decoupled_res_factorized', ` +
        `'entity_pointer', 'entity_pointer_residual' or 'entity_set_v2'`,
      );
    }
    if (isEntitySet && ssv !== 9) {
      throw new Error(`RLBrain: entity_set_v2 policy ${source} must use structured_state_version 9`);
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
    if (isEntitySet) {
      const D = 128;
      const DC = 64;
      if (raw.hidden?.[0] !== D || (raw.hidden[1] ?? D) !== D) {
        throw new Error(`RLBrain: entity_set_v2 policy ${source} must use hidden [128,128]`);
      }
      if (!raw.critic_hidden || raw.critic_hidden[0] !== DC || raw.critic_hidden[1] !== DC) {
        throw new Error(`RLBrain: entity_set_v2 policy ${source} must use critic_hidden [64,64]`);
      }
      if (raw.value_bins !== 41) {
        throw new Error(`RLBrain: entity_set_v2 policy ${source} must use 41 value bins`);
      }
      if (raw.value_symlog_min !== -10 || raw.value_symlog_max !== 10) {
        throw new Error(`RLBrain: entity_set_v2 policy ${source} must use value_symlog range [-10, 10]`);
      }
      const checkVec = (name: string, len: number) => {
        const v = L[name] as number[] | undefined;
        if (!v || v.length !== len) {
          throw new Error(`RLBrain: schema-2 policy ${source} has invalid ${name} (want ${len})`);
        }
      };
      const checkMatrix = (name: string, rows: number, cols: number) => {
        const v = L[name] as number[][] | undefined;
        if (!v || v.length !== rows || v.some(r => r.length !== cols)) {
          throw new Error(`RLBrain: schema-2 policy ${source} has invalid ${name} (want ${rows}x${cols})`);
        }
      };
      const typeDims: [string, number][] = [
        ['global', RL_STRUCTURED_V9_GLOBAL_DIM],
        ['build', RL_STRUCTURED_V9_BUILD_TOKEN_DIM],
        ['tower', RL_STRUCTURED_V9_TOWER_TOKEN_DIM],
        ['zone', RL_STRUCTURED_V9_ZONE_TOKEN_DIM],
        ['frontier', RL_STRUCTURED_V9_FRONTIER_TOKEN_DIM],
      ];
      for (const [name, inDim] of typeDims) {
        for (const prefix of [`enc_${name}`, `critic_enc_${name}`]) {
          const out = prefix.startsWith('critic_') ? DC : D;
          check(prefix, out, inDim);
          checkVec(`${prefix}_ln_w`, out);
          checkVec(`${prefix}_ln_b`, out);
        }
      }
      checkMatrix('type_emb', 5, D);
      checkMatrix('critic_type_emb', 5, DC);
      for (let i = 0; i < 2; i++) {
        const pre = `layer${i}`;
        checkVec(`${pre}_ln1_w`, D);
        checkVec(`${pre}_ln1_b`, D);
        checkVec(`${pre}_ln2_w`, D);
        checkVec(`${pre}_ln2_b`, D);
        for (const nm of ['q', 'k', 'v', 'o']) check(`${pre}_${nm}`, D, D);
        check(`${pre}_ff1`, 256, D);
        check(`${pre}_ff2`, D, 256);
      }
      check('head_kind1', D, 4 * D);
      check('head_kind2', RL_HEAD_SIZES.kind, D);
      for (const nm of ['build_tower', 'upgrade_target', 'sell_target', 'manage_target']) {
        check(`head_${nm}`, D, D);
      }
      check('head_build_zone', D, 2 * D);
      for (const [nm, size] of [
        ['branch', RL_HEAD_SIZES.branch],
        ['send', RL_HEAD_SIZES.send],
        ['frontier_buy', RL_HEAD_SIZES.frontierBuy],
        ['manage_action', RL_HEAD_SIZES.manageAction],
      ] as [string, number][]) {
        check(`head_${nm}`, size, 2 * D);
      }
      check('critic_fc1', DC, 2 * DC);
      check('critic_out', 41, DC);
      return raw;
    }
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
  stateVersion: 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9;
  actionDim: number;
} {
  const policySchema = policy.policySchema ?? RL_POLICY_SCHEMA_LEGACY;
  if (policySchema === RL_POLICY_SCHEMA_STRUCTURED_V2) {
    return {
      policySchema,
      policyVersion: 2,
      buildSlots: RL_STRUCTURED_BUILD_SLOTS,
      stateVersion: (policy.structured_state_version ?? 1) === 9 ? 9 : 8,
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
  version: 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 = 2,
  slots: number = buildSlotsForTowers(towerIds),
): number[] {
  if (version === 9) return extractStructuredStateV9(ctx, towerIds);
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

  const armyExposure = armyExposureScorer(ctx);
  const baseArmyExp = armyExposure(paths);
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
    const newArmyExp = armyExposure(newPaths);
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
  const rowArr = ctx.grid.cells[row];
  if (!mobile && !rowArr) return null;
  const orig = rowArr?.[col];
  if (!mobile) rowArr![col] = CellType.Tower;
  try {
    if (!mobile) {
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
    // Extract while the candidate cell is still blocked: the state
    // must reflect the post-placement board (path features, density,
    // zone roles), not the pre-placement grid.
    return extractStructuredState(simCtx, towerIds, stateVersion);
  } finally {
    if (!mobile && rowArr) rowArr[col] = orig;
  }
}

/** Per-upcoming-wave 9-dim threat vector used by structured state v9
 *  (same normalization as the legacy v7 wave-detail block). */
function structuredV9WaveDetail(
  wd: NonNullable<BotContext['upcomingWaves']>[number] | undefined,
): number[] {
  if (!wd) return new Array<number>(RL_STRUCTURED_V9_WAVE_DETAIL_DIM).fill(0);
  const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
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
  return [
    clamp01(count / 60),
    clamp01(Math.log1p(hp) / 12),
    clamp01(flying / 20),
    clamp01(armored / 10),
    clamp01(shielded / 10),
    clamp01(swarm / 10),
    clamp01(evasive / 10),
    clamp01(splitter / 10),
    wd.isBoss ? 1 : 0,
  ];
}

/** Structured state v9: explicit semantic entity-token pack (1907 dims).
 *  See the layout comment on RL_STRUCTURED_STATE_DIM_V9. Unlike the
 *  v1..v8 prefix layouts this extractor emits only the token pack, so
 *  placed towers carry towerDefinitionFeaturesV2(t.towerId) directly
 *  (branch-transformed and arbitrary Random/Chaos rosters included). */
export function extractStructuredStateV9(
  ctx: BotContext,
  towerIds: readonly string[] = ARCANE_TOWER_IDS,
): number[] {
  const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
  const gridCols = ctx.grid?.cols ?? RL_GRID_COLS;
  const gridRows = ctx.grid?.rows ?? RL_GRID_ROWS;
  const nGrid = Math.max(1, gridCols * gridRows);
  const towers = orderedPlacedTowers(ctx);
  const paths = (ctx.allPaths ?? []).filter(
    (p): p is PathPoint[] => !!p && p.length > 0,
  );

  // ── Shared board aggregates ──────────────────────────────────
  const pathSet = new Set<string>();
  let meanPathLenSum = 0;
  let maxPathLen = 0;
  for (const p of paths) {
    meanPathLenSum += p.length;
    if (p.length > maxPathLen) maxPathLen = p.length;
    for (const pt of p) pathSet.add(`${pt.col},${pt.row}`);
  }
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
  const zoneRoles = Array.from({ length: RL_ZONE_DIM }, () => [0, 0, 0, 0]);
  let totalLevels = 0;
  let totalDps = 0;
  let affordableUpgrades = 0;
  let cheapestUpg = Infinity;
  let totalUpgCost = 0;
  let mobileCount = 0;
  let auraCount = 0;
  let levelSum = 0;
  for (const t of ctx.placedTowers) {
    levelSum += t.level;
    totalLevels += t.level;
    const def = TOWER_TYPES[t.towerId];
    const st = towerStatsAtLevel(t.towerId, t.level);
    const dps = st?.dps ?? 0;
    totalDps += dps;
    const z = zoneOfCell(t.col, t.row, gridCols, gridRows);
    zoneLevels[z] += t.level;
    zoneDps[z] += dps;
    const choices = upgradeChoices(t);
    if (choices.length > 0) {
      const cheapest = Math.min(...choices.map(c => c.cost));
      totalUpgCost += cheapest;
      if (choices.some(c => c.cost <= ctx.budget)) affordableUpgrades++;
      if (cheapest < cheapestUpg) cheapestUpg = cheapest;
    }
    if (isMobileTower(def)) mobileCount++;
    const role = def ? getTowerRole(def) : 'utility';
    if (role === 'aura') auraCount++;
    if (role === 'wall') zoneRoles[z][0]++;
    else if (role === 'dps-single' || role === 'dps-splash') zoneRoles[z][1]++;
    else if (role === 'slow') zoneRoles[z][2]++;
    else zoneRoles[z][3]++;
  }
  let totalCoverage = 0;
  for (const p of paths) {
    for (const t of ctx.placedTowers) {
      const st = towerStatsAtLevel(t.towerId, t.level);
      if (!st) continue;
      totalCoverage += pathCellsWithinRange({ col: t.col, row: t.row }, p, st.range);
    }
  }
  const owned = ctx.frontierOwned ?? [];
  let frontierIncome = 0;
  let frontierStacks = 0;
  for (const b of owned) {
    frontierIncome += b.income;
    frontierStacks += b.growthStacks ?? 0;
  }
  const spatial = extractSpatialFeatures(ctx);
  const fw = firewallBoardFeatures(ctx);
  const auraFeatures = extractAuraFeatures(ctx);

  // ── Global token (75) ────────────────────────────────────────
  // 34 core: wave/mode/economy/board/readiness/aura-network/synergy.
  const core = [
    clamp01(Math.log1p(Math.max(0, ctx.wave ?? 0)) / 6), // 0 wave progress
    ctx.matchMode === 'endless' ? 1 : 0,                  // 1 endless
    clamp01((ctx.waveCap ?? 0) / 100),                    // 2 wave cap
    ctx.matchMode !== undefined ? 1 : 0,                  // 3 mode known
    clamp01(ctx.budget / 1000),                           // 4 budget
    clamp01(ctx.lives / 100),                             // 5 lives
    clamp01(ctx.placedTowers.length / 32),                // 6 tower count
    clamp01(totalLevels / 160),                           // 7 total levels
    clamp01(totalDps / 1000),                             // 8 total DPS
    clamp01(affordableUpgrades / 32),                     // 9 affordable upgrades
    clamp01((Number.isFinite(cheapestUpg) ? cheapestUpg : 0) / 1000), // 10
    clamp01(totalUpgCost / 5000),                         // 11 upgrade cost sum
    clamp01(totalCoverage / 400),                         // 12 path coverage
    clamp01((ctx.placedTowers.length > 0 ? levelSum / ctx.placedTowers.length : 0) / 5), // 13
    clamp01(mobileCount / 8),                             // 14 mobile towers
    clamp01(auraCount / 8),                               // 15 aura towers
    clamp01(owned.length / 8),                            // 16 owned frontier
    clamp01(frontierIncome / 100),                        // 17 frontier income
    clamp01(frontierStacks / 20),                         // 18 frontier stacks
    clamp01(ctx.candidateCells.length / 200),             // 19 candidates
    clamp01(onPathTotal / 40),                            // 20 on-path candidates
    ...spatial.slice(0, 5).map(clamp01),                  // 21..25 v3 spatial
    clamp01(fw.pairs / 8),                                // 26 firewall pairs
    clamp01(fw.unpaired / 8),                             // 27 unpaired firewalls
    clamp01(fw.coverage / 20),                            // 28 beam coverage
    clamp01(Math.log1p(fw.dpsValue) / 10),                // 29 beam DPS value
    ...auraFeatures.slice(0, 4).map(clamp01),             // 30..33 aura network
  ];
  // 8 topology summary: lanes, path footprint, unwalkable/buildable terrain.
  let unwalkable = 0;
  let buildable = 0;
  if (ctx.grid) {
    for (let r = 0; r < gridRows; r++) {
      for (let c = 0; c < gridCols; c++) {
        if (!ctx.grid.isWalkable(c, r)) unwalkable++;
        if (ctx.grid.canPlaceTower(c, r)) buildable++;
      }
    }
  }
  const topology = [
    clamp01((ctx.grid?.entries?.length ?? 0) / 4),
    clamp01((ctx.grid?.exits?.length ?? 0) / 4),
    clamp01(paths.length / 16),
    clamp01(pathSet.size / nGrid),
    clamp01((paths.length > 0 ? meanPathLenSum / paths.length : 0) / nGrid),
    clamp01(maxPathLen / nGrid),
    clamp01(unwalkable / nGrid),
    clamp01(buildable / nGrid),
  ];
  const state: number[] = [...core, ...topology];
  for (let k = 0; k < RL_STRUCTURED_V9_WAVES; k++) {
    state.push(...structuredV9WaveDetail(ctx.upcomingWaves?.[k]));
  }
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

  // ── Build-option tokens (8 x 32) ─────────────────────────────
  const onboardByTower = new Map<string, number>();
  for (const t of ctx.placedTowers) {
    onboardByTower.set(t.towerId, (onboardByTower.get(t.towerId) ?? 0) + 1);
  }
  for (let i = 0; i < RL_STRUCTURED_V9_BUILD_SLOTS; i++) {
    const towerId = towerIds[i];
    const def = towerId ? TOWER_TYPES[towerId] : undefined;
    if (!def) {
      for (let k = 0; k < RL_STRUCTURED_V9_BUILD_TOKEN_DIM; k++) state.push(0);
      continue;
    }
    state.push(
      1,
      ctx.budget >= def.cost ? 1 : 0,
      clamp01(def.cost / 1000),
      clamp01((onboardByTower.get(towerId!) ?? 0) / 16),
      ...towerDefinitionFeaturesV2(towerId),
    );
  }

  // ── Placed-tower tokens (32 x 40) ────────────────────────────
  for (let i = 0; i < RL_STRUCTURED_V9_TOWER_SLOTS; i++) {
    const t = towers[i];
    if (!t) {
      for (let k = 0; k < RL_STRUCTURED_V9_TOWER_TOKEN_DIM; k++) state.push(0);
      continue;
    }
    const choices = upgradeChoices(t);
    const cheapest = choices.length > 0 ? Math.min(...choices.map(c => c.cost)) : 0;
    const v2 = towerValueFeatures(ctx, t);
    state.push(
      1,
      clamp01(t.level / 5),
      choices.some(c => c.cost <= ctx.budget) ? 1 : 0,
      clamp01(cheapest / 1000),
      clamp01(t.sellValue / 1000),
      zoneOfCell(t.col, t.row, gridCols, gridRows) / (RL_ZONE_DIM - 1),
      clamp01(t.col / Math.max(1, gridCols - 1)),
      clamp01(t.row / Math.max(1, gridRows - 1)),
      clamp01(v2.cells / 40),
      clamp01(Math.log1p(v2.dmgPerCreep) / 10),
      clamp01(Math.log1p(v2.upgGain) / 10),
      clamp01(Math.log1p(v2.upgCost > 0 ? 100 * v2.upgGain / v2.upgCost : 0) / 10),
      ...towerDefinitionFeaturesV2(t.towerId),
    );
  }

  // ── Zone tokens (12 x 18) ────────────────────────────────────
  const zoneSpatial = extractZoneSpatialFeatures(ctx);
  const zoneMaze = extractZoneMazeFeatures(ctx);
  const zoneExposure = extractZoneExposureFeatures(ctx);
  const zoneTopology = extractZoneTopologyFeatures(ctx);
  const zoneSynergy = extractZoneSynergyFeatures(ctx);
  const zoneW = gridCols / RL_ZONE_COLS;
  const zoneH = gridRows / RL_ZONE_ROWS;
  for (let z = 0; z < RL_STRUCTURED_V9_ZONE_SLOTS; z++) {
    const cb = z % RL_ZONE_COLS;
    const rb = Math.floor(z / RL_ZONE_COLS);
    const cx = ((cb + 0.5) * zoneW) / Math.max(1, gridCols - 1);
    const cy = ((rb + 0.5) * zoneH) / Math.max(1, gridRows - 1);
    state.push(
      clamp01(zoneSpatial[z] ?? 0),
      clamp01(zoneSpatial[RL_ZONE_DIM + z] ?? 0),
      clamp01(zoneMaze[z] ?? 0),
      clamp01(zoneExposure[z] ?? 0),
      clamp01(zoneTopology[z] ?? 0),
      clamp01(zoneTopology[RL_ZONE_DIM + z] ?? 0),
      clamp01(zoneSynergy[z] ?? 0),
      clamp01(zoneSynergy[RL_ZONE_DIM + z] ?? 0),
      clamp01(zoneCand[z] / 50),
      clamp01(zoneOnPath[z] / 10),
      clamp01(zoneLevels[z] / 30),
      clamp01(zoneDps[z] / 400),
      clamp01(zoneRoles[z][0] / 8),
      clamp01(zoneRoles[z][1] / 8),
      clamp01(zoneRoles[z][2] / 8),
      clamp01(zoneRoles[z][3] / 8),
      clamp01(cx),
      clamp01(cy),
    );
  }

  // ── Frontier tokens (8 x 10) ─────────────────────────────────
  const ownedOrdered = orderedOwnedFrontier(ctx);
  for (let i = 0; i < RL_STRUCTURED_V9_FRONTIER_SLOTS; i++) {
    const b = ownedOrdered[i];
    if (!b) {
      for (let k = 0; k < RL_STRUCTURED_V9_FRONTIER_TOKEN_DIM; k++) state.push(0);
      continue;
    }
    const mech = RL_FRONTIER_MECHANICS.indexOf(b.mechanic);
    if (mech < 0) throw new Error(`extractStructuredState: unknown frontier mechanic ${b.mechanic}`);
    state.push(
      1,
      ...RL_FRONTIER_MECHANICS.map((_, j) => (j === mech ? 1 : 0)),
      frontierManageActions(b).length > 0 ? 1 : 0,
      clamp01(b.income / 100),
      clamp01((b.growthStacks ?? 0) / 20),
      clamp01((b.dormantWaves ?? 0) / 10),
    );
  }
  return applyFeatureAblation(state, 9);
}

/** Schema-2 state (RL_STRUCTURED_STATE_DIM). See the layout comment on
 *  RL_STRUCTURED_STATE_DIM. Mirrored only by dimension in Python — the
 *  trainer consumes it as an opaque vector. */
export function extractStructuredState(
  ctx: BotContext,
  towerIds: readonly string[] = ARCANE_TOWER_IDS,
  stateVersion: RLStructuredStateVersion = 1,
): number[] {
  if (stateVersion === 9) return extractStructuredStateV9(ctx, towerIds);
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
    let rosterIdx = towerIds.indexOf(t.towerId);
    if (rosterIdx < 0) {
      // A branch-transformed tower's new typeId may not be in the
      // faction's base roster. Don't let it masquerade as slot 0:
      // 0 is the explicit "not in build roster" sentinel. Valid
      // slots encode as 1..8 (see policy.py tower-def gather).
      rosterIdx = -1;
    }
    const choices = upgradeChoices(t);
    const cheapest = choices.length > 0 ? Math.min(...choices.map(c => c.cost)) : 0;
    state.push(
      1,
      rosterIdx < 0 ? 0 : (rosterIdx + 1) / RL_STRUCTURED_BUILD_SLOTS,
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
      // Branch-only upgrade points have upgradeCost 0 with non-empty
      // branchUpgradeCosts; they are not maxed. Use the same canonical
      // choice set as the action masks.
      const choices = upgradeChoices(t);
      if (choices.length > 0) {
        const cheapestChoice = Math.min(...choices.map(c => c.cost));
        totalUpgCost += cheapestChoice;
        if (choices.some(c => c.cost <= ctx.budget)) affordable++;
        if (cheapestChoice < cheapestUpg) cheapestUpg = cheapestChoice;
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
  return applyFeatureAblation(state, stateVersion);
}

/** Zero the requested feature blocks for ablation evaluation.

Only the selected block is zeroed; earlier version prefixes are preserved
(v6 keeps v5, v7 keeps v6, v8 keeps v7). This makes it possible to test
whether a widened policy actually depends on the block that was added.
*/
export function applyFeatureAblation(
  state: number[],
  stateVersion: RLStructuredStateVersion,
  zero: { v6?: boolean; v7?: boolean; v8?: boolean } = {
    v6: RL_FEATURE_ZERO_V6,
    v7: RL_FEATURE_ZERO_V7,
    v8: RL_FEATURE_ZERO_V8,
  },
): number[] {
  // v9 has its own semantic token layout; legacy prefix ranges do not
  // map onto it (see extractStructuredStateV9 for direct block tests).
  if (stateVersion === 9) return state;
  if (stateVersion >= 6 && zero.v6) {
    for (let i = RL_STRUCTURED_STATE_DIM_V5;
      i < Math.min(state.length, RL_STRUCTURED_STATE_DIM_V6); i++) state[i] = 0;
  }
  if (stateVersion >= 7 && zero.v7) {
    for (let i = RL_STRUCTURED_STATE_DIM_V6;
      i < Math.min(state.length, RL_STRUCTURED_STATE_DIM_V7); i++) state[i] = 0;
  }
  if (stateVersion >= 8 && zero.v8) {
    for (let i = RL_STRUCTURED_STATE_DIM_V7;
      i < Math.min(state.length, RL_STRUCTURED_STATE_DIM_V8); i++) state[i] = 0;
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


// ===== entity_set_v2: semantic entity-set transformer (state v9) =====
//
// Mirrors ml/desktop/rl/policy.py EntitySetActorCritic. State v9 is
// parsed into active global / build / tower / zone / frontier tokens
// (inactive padded slots are skipped). Each entity type has a linear +
// LayerNorm + tanh-GELU encoder plus a learned type embedding; two
// Pre-LN 4-head masked self-attention layers attend over active tokens
// only. Heads are pointer queries over the post-attention entity tokens
// (buildTower/upgradeTarget/sellTarget/manageTarget), a bilinear query
// from [global, chosen build token] over zone tokens (buildZone), and
// linear [global, parent token] heads for branch/send/frontierBuy/
// manageAction. The decoupled critic has its own 64-d token encoders,
// mean+max active-token pooling, and a 41-bin symlog two-hot value
// distribution whose expected raw return is exposed as `value`.

const ES_D = 128;
const ES_CRITIC_D = 64;
const ES_HEADS = 4;
const ES_HEAD_DIM = 32;
const ES_FF = 256;
const ES_LAYERS = 2;
const ES_VALUE_BINS = 41;
const ES_VALUE_MIN = -10;
const ES_VALUE_MAX = 10;
const ES_MAX_TOKENS = 61;
const ES_GELU_A = Math.sqrt(2 / Math.PI);
const ES_GELU_B = 0.044715;
const ES_ATTN_SCALE = 1 / Math.sqrt(ES_HEAD_DIM);
const ES_POINTER_SCALE = 1 / Math.sqrt(ES_D);
const ES_ZERO128: Float32Array<ArrayBufferLike> = new Float32Array(ES_D);

type ESGroup = 'global' | 'build' | 'tower' | 'zone' | 'frontier';
const ES_GROUPS: readonly ESGroup[] = ['global', 'build', 'tower', 'zone', 'frontier'];
const ES_IN_DIMS: Record<ESGroup, number> = {
  global: RL_STRUCTURED_V9_GLOBAL_DIM,
  build: RL_STRUCTURED_V9_BUILD_TOKEN_DIM,
  tower: RL_STRUCTURED_V9_TOWER_TOKEN_DIM,
  zone: RL_STRUCTURED_V9_ZONE_TOKEN_DIM,
  frontier: RL_STRUCTURED_V9_FRONTIER_TOKEN_DIM,
};

interface ESMat { w: Float32Array; b: Float32Array; }
interface ESEncoder { fc: ESMat; lnW: Float32Array; lnB: Float32Array; }
interface ESLayer {
  ln1W: Float32Array; ln1B: Float32Array;
  q: ESMat; k: ESMat; v: ESMat; o: ESMat;
  ln2W: Float32Array; ln2B: Float32Array;
  ff1: ESMat; ff2: ESMat;
}
interface ESWorkspace {
  norm1: Float32Array; norm2: Float32Array;
  q: Float32Array; k: Float32Array; v: Float32Array;
  ctx: Float32Array; proj: Float32Array;
  ff1: Float32Array; ff2: Float32Array;
  scores: Float32Array;
  encRaw: Float32Array; encTmp: Float32Array;
  criticX: Float32Array;
}
interface EntitySetWeights {
  enc: Record<ESGroup, ESEncoder>;
  criticEnc: Record<ESGroup, ESEncoder>;
  typeEmb: Float32Array;
  criticTypeEmb: Float32Array;
  layers: ESLayer[];
  kind1: ESMat;
  kind2: ESMat;
  ptrBuildTower: ESMat;
  ptrUpgradeTarget: ESMat;
  ptrSellTarget: ESMat;
  ptrManageTarget: ESMat;
  buildZone: ESMat;
  branch: ESMat;
  send: ESMat;
  frontierBuy: ESMat;
  manageAction: ESMat;
  criticFc1: ESMat;
  criticOut: ESMat;
  ws: ESWorkspace;
}

export interface EntitySetTokens {
  arch: 'entity_set_v2';
  x: Float32Array;
  T: number;
  buildIdx: Int32Array;
  towerIdx: Int32Array;
  zoneIdx: Int32Array;
  frontierIdx: Int32Array;
  buildStart: number;
  buildCount: number;
  towerStart: number;
  towerCount: number;
  zoneStart: number;
  zoneCount: number;
  frontierStart: number;
  frontierCount: number;
}

const esWeightCache = new WeakMap<PolicyWeights, EntitySetWeights>();

function esF32(raw: unknown, len: number, name: string): Float32Array {
  if (!Array.isArray(raw) || raw.length !== len) {
    throw new Error(`RLBrain: entity_set_v2 layer ${name} has invalid length`);
  }
  const out = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    const v = raw[i];
    if (typeof v !== 'number' || !Number.isFinite(v)) {
      throw new Error(`RLBrain: entity_set_v2 layer ${name} has non-numeric entry`);
    }
    out[i] = v;
  }
  return out;
}

function esRowsF32(raw: unknown, rows: number, cols: number, name: string): Float32Array {
  if (!Array.isArray(raw) || raw.length !== rows) {
    throw new Error(`RLBrain: entity_set_v2 layer ${name} has invalid shape`);
  }
  const out = new Float32Array(rows * cols);
  for (let r = 0; r < rows; r++) {
    const row = raw[r];
    if (!Array.isArray(row) || row.length !== cols) {
      throw new Error(`RLBrain: entity_set_v2 layer ${name} has invalid shape`);
    }
    const off = r * cols;
    for (let c = 0; c < cols; c++) {
      const v = row[c];
      if (typeof v !== 'number' || !Number.isFinite(v)) {
        throw new Error(`RLBrain: entity_set_v2 layer ${name} has non-numeric entry`);
      }
      out[off + c] = v;
    }
  }
  return out;
}

function esReadMat(
  L: Record<string, unknown>, name: string, outDim: number, inDim: number,
): ESMat {
  const w = esRowsF32(L[`${name}_w`], outDim, inDim, `${name}_w`);
  const b = esF32(L[`${name}_b`], outDim, `${name}_b`);
  return { w, b };
}

function esReadEncoder(
  L: Record<string, unknown>, prefix: string, outDim: number, inDim: number,
): ESEncoder {
  return {
    fc: esReadMat(L, prefix, outDim, inDim),
    lnW: esF32(L[`${prefix}_ln_w`], outDim, `${prefix}_ln_w`),
    lnB: esF32(L[`${prefix}_ln_b`], outDim, `${prefix}_ln_b`),
  };
}

function getEntitySetWeights(p: PolicyWeights): EntitySetWeights {
  const hit = esWeightCache.get(p);
  if (hit) return hit;
  const L = (p.layers ?? {}) as unknown as Record<string, unknown>;
  const D = ES_D;
  const DC = ES_CRITIC_D;
  const enc = {} as Record<ESGroup, ESEncoder>;
  const criticEnc = {} as Record<ESGroup, ESEncoder>;
  for (const g of ES_GROUPS) {
    enc[g] = esReadEncoder(L, `enc_${g}`, D, ES_IN_DIMS[g]);
    criticEnc[g] = esReadEncoder(L, `critic_enc_${g}`, DC, ES_IN_DIMS[g]);
  }
  const typeEmb = esRowsF32(L.type_emb, 5, D, 'type_emb');
  const criticTypeEmb = esRowsF32(L.critic_type_emb, 5, DC, 'critic_type_emb');
  const layers: ESLayer[] = [];
  for (let i = 0; i < ES_LAYERS; i++) {
    const pre = `layer${i}`;
    layers.push({
      ln1W: esF32(L[`${pre}_ln1_w`], D, `${pre}_ln1_w`),
      ln1B: esF32(L[`${pre}_ln1_b`], D, `${pre}_ln1_b`),
      q: esReadMat(L, `${pre}_q`, D, D),
      k: esReadMat(L, `${pre}_k`, D, D),
      v: esReadMat(L, `${pre}_v`, D, D),
      o: esReadMat(L, `${pre}_o`, D, D),
      ln2W: esF32(L[`${pre}_ln2_w`], D, `${pre}_ln2_w`),
      ln2B: esF32(L[`${pre}_ln2_b`], D, `${pre}_ln2_b`),
      ff1: esReadMat(L, `${pre}_ff1`, ES_FF, D),
      ff2: esReadMat(L, `${pre}_ff2`, D, ES_FF),
    });
  }
  const W: EntitySetWeights = {
    enc,
    criticEnc,
    typeEmb,
    criticTypeEmb,
    layers,
    kind1: esReadMat(L, 'head_kind1', D, 4 * D),
    kind2: esReadMat(L, 'head_kind2', RL_HEAD_SIZES.kind, D),
    ptrBuildTower: esReadMat(L, 'head_build_tower', D, D),
    ptrUpgradeTarget: esReadMat(L, 'head_upgrade_target', D, D),
    ptrSellTarget: esReadMat(L, 'head_sell_target', D, D),
    ptrManageTarget: esReadMat(L, 'head_manage_target', D, D),
    buildZone: esReadMat(L, 'head_build_zone', D, 2 * D),
    branch: esReadMat(L, 'head_branch', RL_HEAD_SIZES.branch, 2 * D),
    send: esReadMat(L, 'head_send', RL_HEAD_SIZES.send, 2 * D),
    frontierBuy: esReadMat(L, 'head_frontier_buy', RL_HEAD_SIZES.frontierBuy, 2 * D),
    manageAction: esReadMat(L, 'head_manage_action', RL_HEAD_SIZES.manageAction, 2 * D),
    criticFc1: esReadMat(L, 'critic_fc1', DC, 2 * DC),
    criticOut: esReadMat(L, 'critic_out', ES_VALUE_BINS, DC),
    ws: {
      norm1: new Float32Array(ES_MAX_TOKENS * D),
      norm2: new Float32Array(ES_MAX_TOKENS * D),
      q: new Float32Array(ES_MAX_TOKENS * D),
      k: new Float32Array(ES_MAX_TOKENS * D),
      v: new Float32Array(ES_MAX_TOKENS * D),
      ctx: new Float32Array(ES_MAX_TOKENS * D),
      proj: new Float32Array(ES_MAX_TOKENS * D),
      ff1: new Float32Array(ES_MAX_TOKENS * ES_FF),
      ff2: new Float32Array(ES_MAX_TOKENS * D),
      scores: new Float32Array(ES_MAX_TOKENS),
      encRaw: new Float32Array(32 * 40),
      encTmp: new Float32Array(32 * D),
      criticX: new Float32Array(ES_MAX_TOKENS * DC),
    },
  };
  esWeightCache.set(p, W);
  return W;
}

function esGelu(x: number): number {
  return 0.5 * x * (1 + Math.tanh(ES_GELU_A * (x + ES_GELU_B * x * x * x)));
}

/** Y[T,N] = X[T,K] * W^T + b, with a 4-token x 4-output register-blocked
 *  kernel for the main 128/256-wide actor projections. All storage is
 *  Float32Array; accumulators are plain JS numbers (f64) and are only
 *  narrowed to f32 when written, matching float32 network outputs. */
function matmulF32(
  input: Float32Array, T: number, K: number,
  w: Float32Array, b: Float32Array,
  N: number, out: Float32Array,
): void {
  let t = 0;
  if (N % 4 === 0) {
    for (; t + 3 < T; t += 4) {
      const x0 = t * K;
      const x1 = x0 + K;
      const x2 = x1 + K;
      const x3 = x2 + K;
      const o0 = t * N;
      const o1 = o0 + N;
      const o2 = o1 + N;
      const o3 = o2 + N;
      for (let j = 0; j < N; j += 4) {
        const w0 = j * K;
        const w1 = w0 + K;
        const w2 = w1 + K;
        const w3 = w2 + K;
        const b0 = b[j];
        const b1 = b[j + 1];
        const b2 = b[j + 2];
        const b3 = b[j + 3];
        let a00 = b0, a01 = b1, a02 = b2, a03 = b3;
        let a10 = b0, a11 = b1, a12 = b2, a13 = b3;
        let a20 = b0, a21 = b1, a22 = b2, a23 = b3;
        let a30 = b0, a31 = b1, a32 = b2, a33 = b3;
        for (let k = 0; k < K; k++) {
          const xa = input[x0 + k];
          const xb = input[x1 + k];
          const xc = input[x2 + k];
          const xd = input[x3 + k];
          const wa = w[w0 + k];
          const wb = w[w1 + k];
          const wc = w[w2 + k];
          const wd = w[w3 + k];
          a00 += wa * xa; a01 += wb * xa; a02 += wc * xa; a03 += wd * xa;
          a10 += wa * xb; a11 += wb * xb; a12 += wc * xb; a13 += wd * xb;
          a20 += wa * xc; a21 += wb * xc; a22 += wc * xc; a23 += wd * xc;
          a30 += wa * xd; a31 += wb * xd; a32 += wc * xd; a33 += wd * xd;
        }
        out[o0 + j] = a00; out[o0 + j + 1] = a01; out[o0 + j + 2] = a02; out[o0 + j + 3] = a03;
        out[o1 + j] = a10; out[o1 + j + 1] = a11; out[o1 + j + 2] = a12; out[o1 + j + 3] = a13;
        out[o2 + j] = a20; out[o2 + j + 1] = a21; out[o2 + j + 2] = a22; out[o2 + j + 3] = a23;
        out[o3 + j] = a30; out[o3 + j + 1] = a31; out[o3 + j + 2] = a32; out[o3 + j + 3] = a33;
      }
    }
  }
  for (; t < T; t++) {
    const xo = t * K;
    const oo = t * N;
    if (N % 4 === 0) {
      for (let j = 0; j < N; j += 4) {
        const w0 = j * K;
        const w1 = w0 + K;
        const w2 = w1 + K;
        const w3 = w2 + K;
        let a0 = b[j], a1 = b[j + 1], a2 = b[j + 2], a3 = b[j + 3];
        for (let k = 0; k < K; k++) {
          const xv = input[xo + k];
          a0 += w[w0 + k] * xv;
          a1 += w[w1 + k] * xv;
          a2 += w[w2 + k] * xv;
          a3 += w[w3 + k] * xv;
        }
        out[oo + j] = a0; out[oo + j + 1] = a1; out[oo + j + 2] = a2; out[oo + j + 3] = a3;
      }
    } else {
      for (let j = 0; j < N; j++) {
        let s = b[j];
        const wo = j * K;
        for (let k = 0; k < K; k++) s += w[wo + k] * input[xo + k];
        out[oo + j] = s;
      }
    }
  }
}

function esEncodeGroup(
  enc: ESEncoder, typeEmb: Float32Array, typeIdx: number, D: number,
  state: ArrayLike<number>, baseStart: number, slotDim: number,
  slots: readonly number[], count: number,
  dst: Float32Array, dstStart: number,
  raw: Float32Array, tmp: Float32Array,
): void {
  if (count === 0) return;
  for (let a = 0; a < count; a++) {
    const src = baseStart + slots[a] * slotDim;
    const off = a * slotDim;
    for (let k = 0; k < slotDim; k++) {
      const v = state[src + k];
      raw[off + k] = v === undefined ? 0 : v;
    }
  }
  matmulF32(raw, count, slotDim, enc.fc.w, enc.fc.b, D, tmp);
  const embBase = typeIdx * D;
  for (let a = 0; a < count; a++) {
    const ro = a * D;
    let mean = 0;
    for (let d = 0; d < D; d++) mean += tmp[ro + d];
    mean /= D;
    let varr = 0;
    for (let d = 0; d < D; d++) {
      const q = tmp[ro + d] - mean;
      varr += q * q;
    }
    varr /= D;
    const inv = 1 / Math.sqrt(varr + 1e-5);
    const doff = (dstStart + a) * D;
    for (let d = 0; d < D; d++) {
      const y = (tmp[ro + d] - mean) * inv * enc.lnW[d] + enc.lnB[d];
      dst[doff + d] = esGelu(y) + typeEmb[embBase + d];
    }
  }
}

function esApplyAttentionLayer(
  layer: ESLayer, x: Float32Array, T: number, ws: ESWorkspace,
): void {
  const D = ES_D;
  for (let t = 0; t < T; t++) {
    esLayerNormRow(x, t * D, D, layer.ln1W, layer.ln1B, ws.norm1, t * D, false);
  }
  matmulF32(ws.norm1, T, D, layer.q.w, layer.q.b, D, ws.q);
  matmulF32(ws.norm1, T, D, layer.k.w, layer.k.b, D, ws.k);
  matmulF32(ws.norm1, T, D, layer.v.w, layer.v.b, D, ws.v);

  const scores = ws.scores;
  for (let t = 0; t < T; t++) {
    const qBase = t * D;
    for (let ho = 0; ho < ES_HEADS; ho++) {
      const seg = ho * ES_HEAD_DIM;
      const qSeg = qBase + seg;
      let max = -Infinity;
      for (let j = 0; j < T; j++) {
        const kSeg = j * D + seg;
        let s = 0;
        for (let d = 0; d < ES_HEAD_DIM; d++) s += ws.q[qSeg + d] * ws.k[kSeg + d];
        s *= ES_ATTN_SCALE;
        scores[j] = s;
        if (s > max) max = s;
      }
      let sum = 0;
      for (let j = 0; j < T; j++) {
        const e = Math.exp(scores[j] - max);
        scores[j] = e;
        sum += e;
      }
      const invSum = 1 / sum;
      const cSeg = qBase + seg;
      for (let d = 0; d < ES_HEAD_DIM; d++) ws.ctx[cSeg + d] = 0;
      for (let j = 0; j < T; j++) {
        const a = scores[j] * invSum;
        const vSeg = j * D + seg;
        for (let d = 0; d < ES_HEAD_DIM; d++) {
          ws.ctx[cSeg + d] += a * ws.v[vSeg + d];
        }
      }
    }
  }
  matmulF32(ws.ctx, T, D, layer.o.w, layer.o.b, D, ws.proj);
  for (let i = 0; i < T * D; i++) x[i] += ws.proj[i];
  for (let t = 0; t < T; t++) {
    esLayerNormRow(x, t * D, D, layer.ln2W, layer.ln2B, ws.norm2, t * D, false);
  }
  matmulF32(ws.norm2, T, D, layer.ff1.w, layer.ff1.b, ES_FF, ws.ff1);
  for (let i = 0; i < T * ES_FF; i++) ws.ff1[i] = esGelu(ws.ff1[i]);
  matmulF32(ws.ff1, T, ES_FF, layer.ff2.w, layer.ff2.b, D, ws.ff2);
  for (let i = 0; i < T * D; i++) x[i] += ws.ff2[i];
}

function esLayerNormRow(
  src: Float32Array, srcOff: number, D: number,
  w: Float32Array, b: Float32Array,
  dst: Float32Array, dstOff: number, gelu: boolean,
): void {
  let mean = 0;
  for (let d = 0; d < D; d++) mean += src[srcOff + d];
  mean /= D;
  let varr = 0;
  for (let d = 0; d < D; d++) {
    const q = src[srcOff + d] - mean;
    varr += q * q;
  }
  varr /= D;
  const inv = 1 / Math.sqrt(varr + 1e-5);
  for (let d = 0; d < D; d++) {
    let y = (src[srcOff + d] - mean) * inv * w[d] + b[d];
    if (gelu) y = esGelu(y);
    dst[dstOff + d] = y;
  }
}

function esLinearVec(mat: ESMat, input: Float32Array, outDim: number, inDim: number): Float32Array {
  const out = new Float32Array(outDim);
  for (let j = 0; j < outDim; j++) {
    let s = mat.b[j];
    const wo = j * inDim;
    for (let k = 0; k < inDim; k++) s += mat.w[wo + k] * input[k];
    out[j] = s;
  }
  return out;
}

function esPoolMean(
  x: Float32Array, start: number, count: number, D: number,
): Float32Array {
  const out = new Float32Array(D);
  if (count <= 0) return out;
  for (let i = 0; i < count; i++) {
    const off = (start + i) * D;
    for (let d = 0; d < D; d++) out[d] += x[off + d];
  }
  const inv = 1 / count;
  for (let d = 0; d < D; d++) out[d] *= inv;
  return out;
}

function entitySetForwardCore(
  p: PolicyWeights, state: ArrayLike<number>,
): { features: number[]; value: number; tokens: EntitySetTokens } {
  const W = getEntitySetWeights(p);
  const ws = W.ws;
  const D = ES_D;
  const DC = ES_CRITIC_D;

  const buildSlots: number[] = [];
  for (let i = 0; i < RL_STRUCTURED_V9_BUILD_SLOTS; i++) {
    if ((state[RL_STRUCTURED_V9_BUILD_START + i * RL_STRUCTURED_V9_BUILD_TOKEN_DIM] ?? 0) > 0.5) {
      buildSlots.push(i);
    }
  }
  const towerSlots: number[] = [];
  for (let i = 0; i < RL_STRUCTURED_V9_TOWER_SLOTS; i++) {
    if ((state[RL_STRUCTURED_V9_TOWER_START + i * RL_STRUCTURED_V9_TOWER_TOKEN_DIM] ?? 0) > 0.5) {
      towerSlots.push(i);
    }
  }
  const zoneSlots: number[] = [];
  for (let i = 0; i < RL_STRUCTURED_V9_ZONE_SLOTS; i++) zoneSlots.push(i);
  const frontierSlots: number[] = [];
  for (let i = 0; i < RL_STRUCTURED_V9_FRONTIER_SLOTS; i++) {
    if ((state[RL_STRUCTURED_V9_FRONTIER_START + i * RL_STRUCTURED_V9_FRONTIER_TOKEN_DIM] ?? 0) > 0.5) {
      frontierSlots.push(i);
    }
  }

  const nB = buildSlots.length;
  const nT = towerSlots.length;
  const nZ = zoneSlots.length;
  const nF = frontierSlots.length;
  const T = 1 + nB + nT + nZ + nF;
  const buildStart = 1;
  const towerStart = buildStart + nB;
  const zoneStart = towerStart + nT;
  const frontierStart = zoneStart + nZ;
  const x = new Float32Array(T * D);

  const globalSlots = [0];
  esEncodeGroup(W.enc.global, W.typeEmb, 0, D, state,
    RL_STRUCTURED_V9_GLOBAL_START, ES_IN_DIMS.global, globalSlots, 1,
    x, 0, ws.encRaw, ws.encTmp);
  esEncodeGroup(W.enc.build, W.typeEmb, 1, D, state,
    RL_STRUCTURED_V9_BUILD_START, ES_IN_DIMS.build, buildSlots, nB,
    x, buildStart, ws.encRaw, ws.encTmp);
  esEncodeGroup(W.enc.tower, W.typeEmb, 2, D, state,
    RL_STRUCTURED_V9_TOWER_START, ES_IN_DIMS.tower, towerSlots, nT,
    x, towerStart, ws.encRaw, ws.encTmp);
  esEncodeGroup(W.enc.zone, W.typeEmb, 3, D, state,
    RL_STRUCTURED_V9_ZONE_START, ES_IN_DIMS.zone, zoneSlots, nZ,
    x, zoneStart, ws.encRaw, ws.encTmp);
  esEncodeGroup(W.enc.frontier, W.typeEmb, 4, D, state,
    RL_STRUCTURED_V9_FRONTIER_START, ES_IN_DIMS.frontier, frontierSlots, nF,
    x, frontierStart, ws.encRaw, ws.encTmp);

  for (const layer of W.layers) esApplyAttentionLayer(layer, x, T, ws);

  const buildIdx = new Int32Array(RL_STRUCTURED_V9_BUILD_SLOTS).fill(-1);
  for (let a = 0; a < nB; a++) buildIdx[buildSlots[a]] = buildStart + a;
  const towerIdx = new Int32Array(RL_STRUCTURED_V9_TOWER_SLOTS).fill(-1);
  for (let a = 0; a < nT; a++) towerIdx[towerSlots[a]] = towerStart + a;
  const zoneIdx = new Int32Array(RL_STRUCTURED_V9_ZONE_SLOTS);
  for (let a = 0; a < nZ; a++) zoneIdx[zoneSlots[a]] = zoneStart + a;
  const frontierIdx = new Int32Array(RL_STRUCTURED_V9_FRONTIER_SLOTS).fill(-1);
  for (let a = 0; a < nF; a++) frontierIdx[frontierSlots[a]] = frontierStart + a;

  // ---- Decoupled critic: own encoders + mean/max pool + two-hot value ----
  const xc = ws.criticX;
  esEncodeGroup(W.criticEnc.global, W.criticTypeEmb, 0, DC, state,
    RL_STRUCTURED_V9_GLOBAL_START, ES_IN_DIMS.global, globalSlots, 1,
    xc, 0, ws.encRaw, ws.encTmp);
  esEncodeGroup(W.criticEnc.build, W.criticTypeEmb, 1, DC, state,
    RL_STRUCTURED_V9_BUILD_START, ES_IN_DIMS.build, buildSlots, nB,
    xc, buildStart, ws.encRaw, ws.encTmp);
  esEncodeGroup(W.criticEnc.tower, W.criticTypeEmb, 2, DC, state,
    RL_STRUCTURED_V9_TOWER_START, ES_IN_DIMS.tower, towerSlots, nT,
    xc, towerStart, ws.encRaw, ws.encTmp);
  esEncodeGroup(W.criticEnc.zone, W.criticTypeEmb, 3, DC, state,
    RL_STRUCTURED_V9_ZONE_START, ES_IN_DIMS.zone, zoneSlots, nZ,
    xc, zoneStart, ws.encRaw, ws.encTmp);
  esEncodeGroup(W.criticEnc.frontier, W.criticTypeEmb, 4, DC, state,
    RL_STRUCTURED_V9_FRONTIER_START, ES_IN_DIMS.frontier, frontierSlots, nF,
    xc, frontierStart, ws.encRaw, ws.encTmp);
  const pooledCritic = new Float32Array(2 * DC);
  for (let t = 0; t < T; t++) {
    const off = t * DC;
    for (let d = 0; d < DC; d++) {
      const v = xc[off + d];
      pooledCritic[d] += v;
      if (t === 0 || v > pooledCritic[DC + d]) pooledCritic[DC + d] = v;
    }
  }
  const invT = 1 / T;
  for (let d = 0; d < DC; d++) pooledCritic[d] *= invT;
  const critH = esLinearVec(W.criticFc1, pooledCritic, DC, 2 * DC);
  for (let i = 0; i < DC; i++) critH[i] = esGelu(critH[i]);
  const critLogits = esLinearVec(W.criticOut, critH, ES_VALUE_BINS, DC);
  let maxLogit = -Infinity;
  for (let i = 0; i < ES_VALUE_BINS; i++) if (critLogits[i] > maxLogit) maxLogit = critLogits[i];
  let sumExp = 0;
  const probs = new Float32Array(ES_VALUE_BINS);
  for (let i = 0; i < ES_VALUE_BINS; i++) {
    const e = Math.exp(critLogits[i] - maxLogit);
    probs[i] = e;
    sumExp += e;
  }
  let value = 0;
  for (let i = 0; i < ES_VALUE_BINS; i++) {
    const c = ES_VALUE_MIN + (ES_VALUE_MAX - ES_VALUE_MIN) * i / (ES_VALUE_BINS - 1);
    const sym = c > 0 ? Math.expm1(c) : c < 0 ? -Math.expm1(-c) : 0;
    value += (probs[i] / sumExp) * sym;
  }

  const tokens: EntitySetTokens = {
    arch: 'entity_set_v2',
    x,
    T,
    buildIdx,
    towerIdx,
    zoneIdx,
    frontierIdx,
    buildStart,
    buildCount: nB,
    towerStart,
    towerCount: nT,
    zoneStart,
    zoneCount: nZ,
    frontierStart,
    frontierCount: nF,
  };
  const features = Array.from(x.subarray(0, D));
  return { features, value, tokens };
}

function esTokenRow(tokens: EntitySetTokens, idx: number): Float32Array<ArrayBufferLike> {
  if (idx < 0) return ES_ZERO128;
  return tokens.x.subarray(idx * ES_D, idx * ES_D + ES_D);
}

function entitySetHeadLogits(
  W: EntitySetWeights, head: RLHeadName, tokens: EntitySetTokens, parentIdx: number,
): number[] {
  const D = ES_D;
  const x = tokens.x;
  const global = x.subarray(0, D);
  if (head === 'kind') {
    const pooledBuild = esPoolMean(x, tokens.buildStart, tokens.buildCount, D);
    const pooledTower = esPoolMean(x, tokens.towerStart, tokens.towerCount, D);
    const pooledZone = esPoolMean(x, tokens.zoneStart, tokens.zoneCount, D);
    const input = new Float32Array(4 * D);
    input.set(global, 0);
    input.set(pooledBuild, D);
    input.set(pooledTower, 2 * D);
    input.set(pooledZone, 3 * D);
    const h = esLinearVec(W.kind1, input, D, 4 * D);
    for (let i = 0; i < D; i++) h[i] = esGelu(h[i]);
    return Array.from(esLinearVec(W.kind2, h, RL_HEAD_SIZES.kind, D));
  }
  if (head === 'buildTower' || head === 'upgradeTarget' ||
      head === 'sellTarget' || head === 'manageTarget') {
    const mat = head === 'buildTower' ? W.ptrBuildTower
      : head === 'upgradeTarget' ? W.ptrUpgradeTarget
      : head === 'sellTarget' ? W.ptrSellTarget : W.ptrManageTarget;
    const q = esLinearVec(mat, global, D, D);
    for (let i = 0; i < D; i++) q[i] = Math.tanh(q[i]);
    const size = RL_HEAD_SIZES[head];
    const map = head === 'buildTower' ? tokens.buildIdx
      : head === 'manageTarget' ? tokens.frontierIdx : tokens.towerIdx;
    const out = new Array<number>(size);
    for (let j = 0; j < size; j++) {
      const idx = map[j];
      if (idx < 0) {
        out[j] = 0;
        continue;
      }
      const off = idx * D;
      let s = 0;
      for (let d = 0; d < D; d++) s += q[d] * x[off + d];
      out[j] = s * ES_POINTER_SCALE;
    }
    return out;
  }
  if (head === 'buildZone') {
    let parentTok = ES_ZERO128;
    if (parentIdx >= 0 && parentIdx < tokens.buildIdx.length) {
      const idx = tokens.buildIdx[parentIdx];
      if (idx >= 0) parentTok = esTokenRow(tokens, idx);
    }
    const input = new Float32Array(2 * D);
    input.set(global, 0);
    input.set(parentTok, D);
    const q = esLinearVec(W.buildZone, input, D, 2 * D);
    for (let i = 0; i < D; i++) q[i] = Math.tanh(q[i]);
    const out = new Array<number>(tokens.zoneIdx.length);
    for (let j = 0; j < tokens.zoneIdx.length; j++) {
      const idx = tokens.zoneIdx[j];
      if (idx < 0) { out[j] = 0; continue; }
      const off = idx * D;
      let s = 0;
      for (let d = 0; d < D; d++) s += q[d] * x[off + d];
      out[j] = s * ES_POINTER_SCALE;
    }
    return out;
  }
  if (head === 'branch' || head === 'send' || head === 'frontierBuy' || head === 'manageAction') {
    let parentTok = ES_ZERO128;
    if (head === 'branch' && parentIdx >= 0 && parentIdx < tokens.towerIdx.length) {
      const idx = tokens.towerIdx[parentIdx];
      if (idx >= 0) parentTok = esTokenRow(tokens, idx);
    } else if (head === 'manageAction' && parentIdx >= 0 && parentIdx < tokens.frontierIdx.length) {
      const idx = tokens.frontierIdx[parentIdx];
      if (idx >= 0) parentTok = esTokenRow(tokens, idx);
    }
    const mat = head === 'branch' ? W.branch
      : head === 'send' ? W.send
      : head === 'frontierBuy' ? W.frontierBuy : W.manageAction;
    const input = new Float32Array(2 * D);
    input.set(global, 0);
    input.set(parentTok, D);
    return Array.from(esLinearVec(mat, input, RL_HEAD_SIZES[head], 2 * D));
  }
  throw new Error(`RLBrain: entity_set_v2 unknown head ${String(head)}`);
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
    const rosterRaw = Math.round((state[ts + 1] ?? 0) * RL_STRUCTURED_BUILD_SLOTS);
    // 0 is the explicit "not in build roster" sentinel (e.g. a
    // branch-transformed tower). Match policy.py: gather slot 0's def
    // but zero it out for unknown slots instead of using slot 0.
    const known = (state[ts] ?? 0) > 0 && rosterRaw > 0;
    const roster = Math.max(0, Math.min(RL_STRUCTURED_BUILD_SLOTS - 1, rosterRaw - 1));
    const vs = V6_VALUE_START + i * RL_STRUCTURED_TOWER_VALUE_DIM;
    for (let k = 0; k < RL_STRUCTURED_TOWER_VALUE_DIM; k++) x.push(state[vs + k] ?? 0);
    const ps = V6_POS_START + i * RL_STRUCTURED_TOWER_POS_DIM;
    for (let k = 0; k < RL_STRUCTURED_TOWER_POS_DIM; k++) x.push(state[ps + k] ?? 0);
    const ds = V6_DEF_START + roster * RL_STRUCTURED_TOWER_DEF_DIM;
    for (let k = 0; k < RL_STRUCTURED_TOWER_DEF_DIM; k++) x.push(known ? (state[ds + k] ?? 0) : 0);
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
): { features: number[]; value: number; tokens?: EntityPointerTokens | EntitySetTokens } {
  if (p.arch === 'entity_set_v2') return entitySetForwardCore(p, state);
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
  tokens?: EntityPointerTokens | EntitySetTokens,
): number[] {
  if (p.arch === 'entity_set_v2') {
    if (!tokens || !('arch' in tokens) || tokens.arch !== 'entity_set_v2') {
      throw new Error(`structuredHeadLogits: ${head} needs entity_set_v2 tokens`);
    }
    return entitySetHeadLogits(getEntitySetWeights(p), head, tokens as EntitySetTokens, parentIdx);
  }
  const entityTokens = tokens as EntityPointerTokens | undefined;
  const L = p.layers as unknown as Record<string, number[][] | number[]>;
  const name = structuredHeadLayer(head);
  if (p.arch === 'entity_pointer' && head === 'buildZone') {
    if (!entityTokens) throw new Error('structuredHeadLogits: buildZone needs entity tokens');
    const parentTok = parentIdx >= 0 && parentIdx < entityTokens.build.length
      ? entityTokens.build[parentIdx]
      : new Array<number>(features.length).fill(0);
    const q = matvecTanh(
      L[`${name}_w`] as number[][], L[`${name}_b`] as number[],
      [...features, ...parentTok],
    );
    const invRoot = 1 / Math.sqrt(features.length);
    return entityTokens.zone.map(k => {
      let s = 0;
      for (let i = 0; i < q.length; i++) s += q[i] * k[i];
      return s * invRoot;
    });
  }
  if (p.arch === 'entity_pointer' && ENTITY_POINTER_HEADS.has(head)) {
    if (!entityTokens) throw new Error(`structuredHeadLogits: ${head} needs entity tokens`);
    const q = matvecTanh(L[`${name}_w`] as number[][], L[`${name}_b`] as number[], features);
    const keys = head === 'buildTower'
      ? entityTokens.build
      : head === 'manageTarget' ? entityTokens.frontier : entityTokens.tower;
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
  if (!entityTokens) throw new Error(`structuredHeadLogits: ${head} needs entity tokens`);
  const resName = `res_${name}`;
  const rw = L[`${resName}_w`] as number[][] | undefined;
  const rb = L[`${resName}_b`] as number[] | undefined;
  if (!rw || !rb) throw new Error(`structuredHeadLogits: missing ${resName} layers`);
  const invRoot = 1 / Math.sqrt(features.length);
  if (head === 'buildZone') {
    const parentTok = parentIdx >= 0 && parentIdx < entityTokens.build.length
      ? entityTokens.build[parentIdx]
      : new Array<number>(features.length).fill(0);
    const q = matvecTanh(rw, rb, [...features, ...parentTok]);
    return baseLogits.map((v, j) => {
      const k = entityTokens!.zone[j];
      let s = 0;
      for (let i = 0; i < q.length; i++) s += q[i] * k[i];
      return v + s * invRoot;
    });
  }
  const q = matvecTanh(rw, rb, features);
  const keys = head === 'buildTower'
    ? entityTokens.build
    : head === 'manageTarget' ? entityTokens.frontier : entityTokens.tower;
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

function maskedProbs(logits: number[], mask: readonly number[]): number[] {
  const logp = maskedLogSoftmax(logits, mask);
  return logp.map(v => (Number.isFinite(v) ? Math.exp(v) : 0));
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
    /** Record full masked T=1 distributions for soft distillation. */
    soft?: boolean;
  },
): {
  heads: number[];
  logprob: number;
  value: number;
  flatMask: number[];
  soft?: SoftHeadDistributions;
} {
  const trunk = policy ? forwardStructuredTrunk(policy, state) : null;
  const heads = new Array<number>(RL_HEAD_NAMES.length).fill(-1);
  const used: Record<RLHeadName, number[]> = { ...masks };
  const useCell = policy?.placement === 'topk4' || policy?.placement === 'grid4';
  const useGrid = policy?.placement === 'grid4';
  let logprob = 0;
  let kindForSoft: RLActionKind | undefined;
  const soft: SoftHeadDistributions | undefined = opts?.soft
    ? {
        kind: [],
        buildTower: [],
        buildZone: Array.from({ length: RL_HEAD_SIZES.buildTower }, () => []),
        upgradeTarget: [],
        branch: Array.from({ length: RL_HEAD_SIZES.upgradeTarget }, () => []),
        sellTarget: [],
        send: [],
        frontierBuy: [],
        manageTarget: [],
        manageAction: Array.from({ length: RL_HEAD_SIZES.manageTarget }, () => []),
        buildZoneMasks: Array.from({ length: RL_HEAD_SIZES.buildTower }, () => []),
        branchMasks: Array.from({ length: RL_HEAD_SIZES.upgradeTarget }, () => []),
        manageActionMasks: Array.from({ length: RL_HEAD_SIZES.manageTarget }, () => []),
      }
    : undefined;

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
    if (soft) {
      const probs = maskedProbs(logits, mask);
      if (head === 'kind') soft.kind = probs;
      else if (head === 'buildTower') soft.buildTower = probs;
      else if (head === 'buildZone') soft.buildZone[parentIdx] = probs;
      else if (head === 'upgradeTarget') soft.upgradeTarget = probs;
      else if (head === 'branch') {
        if (kindForSoft === 'build') soft.cell = probs;
        else soft.branch[parentIdx] = probs;
      } else if (head === 'sellTarget') soft.sellTarget = probs;
      else if (head === 'send') soft.send = probs;
      else if (head === 'frontierBuy') soft.frontierBuy = probs;
      else if (head === 'manageTarget') soft.manageTarget = probs;
      else if (head === 'manageAction') soft.manageAction[parentIdx] = probs;
    }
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
  kindForSoft = kind;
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
    const cellLogits = useGrid && trunk && trunk.tokens &&
        (policy!.arch === 'entity_pointer' || policy!.arch === 'entity_pointer_residual')
      ? structuredGridCellLogits(
          policy!, trunk.features, trunk.tokens as EntityPointerTokens,
          towerIdx, zoneIdx, cellFeatures,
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

  // Complete the distribution over EVERY legal head and every legal
  // parent, not only the sampled path. Soft distillation must teach the
  // student what to do under alternative build towers, upgrade targets
  // and frontier buildings; the chosen-path distributions alone cannot
  // do that (and a build-only sampled action has no upgrade/sell/etc
  // distributions at all).
  if (soft && trunk) {
    const altDist = (head: RLHeadName, parentIdx: number): number[] | null => {
      const mask = maskFor(head, parentIdx);
      if (!mask.some(m => m === 1)) return null;
      const logits = structuredHeadLogits(
        policy!, head, trunk.features, parentIdx, trunk.tokens);
      return maskedProbs(logits, mask);
    };
    const fillFlat = (
      head: RLHeadName,
      legal: number[],
      assign: (probs: number[]) => void,
    ) => {
      if (!legal.some(m => m === 1)) return;
      const probs = altDist(head, -1);
      if (probs) assign(probs);
    };
    if (soft.buildTower.length === 0) {
      fillFlat('buildTower', masks.buildTower, p => { soft.buildTower = p; });
    }
    if (soft.upgradeTarget.length === 0) {
      fillFlat('upgradeTarget', masks.upgradeTarget,
        p => { soft.upgradeTarget = p; });
    }
    if (soft.sellTarget.length === 0) {
      fillFlat('sellTarget', masks.sellTarget, p => { soft.sellTarget = p; });
    }
    if (soft.send.length === 0) {
      fillFlat('send', masks.send, p => { soft.send = p; });
    }
    if (soft.frontierBuy.length === 0) {
      fillFlat('frontierBuy', masks.frontierBuy, p => { soft.frontierBuy = p; });
    }
    if (soft.manageTarget.length === 0) {
      fillFlat('manageTarget', masks.manageTarget,
        p => { soft.manageTarget = p; });
    }
    for (let t = 0; t < RL_HEAD_SIZES.buildTower; t++) {
      if (masks.buildTower[t] !== 1) continue;
      soft.buildZoneMasks![t] = maskFor('buildZone', t);
      const probs = altDist('buildZone', t);
      if (probs) soft.buildZone[t] = probs;
    }
    for (let t = 0; t < RL_HEAD_SIZES.upgradeTarget; t++) {
      if (masks.upgradeTarget[t] !== 1) continue;
      soft.branchMasks![t] = maskFor('branch', t);
      const probs = altDist('branch', t);
      if (probs) soft.branch[t] = probs;
    }
    for (let t = 0; t < RL_HEAD_SIZES.manageTarget; t++) {
      if (masks.manageTarget[t] !== 1) continue;
      soft.manageActionMasks![t] = maskFor('manageAction', t);
      const probs = altDist('manageAction', t);
      if (probs) soft.manageAction[t] = probs;
    }
  }

  const flatMask: number[] = [];
  for (const head of RL_HEAD_NAMES) flatMask.push(...used[head]);
  return { heads, logprob, value: trunk ? trunk.value : 0, flatMask,
    ...(soft ? { soft } : {}) };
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
  stateVersion: 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9;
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
          policy, features, tokens as EntityPointerTokens,
          towerIdx, zoneIdx, cellFeatures,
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
