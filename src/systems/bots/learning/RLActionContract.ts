/**
 * Structured RL action contract (policy schema 2).
 *
 * Legacy policies emit one flat action id. Schema 2 factorizes the same
 * decisions into a kind head plus small argument heads. This keeps the
 * policy from wasting most of its softmax mass on impossible combinations
 * (for example "upgrade tower 31 with branch 3" when the board is empty).
 *
 * This module is deliberately pure: no Phaser, no scene, no policy network.
 * Python mirrors these constants, and both sides use the same ordering and
 * mask rules. Exact-cell selection remains the environment's job.
 */
import { BotContext, BotDecision, Cell, OwnedFrontierBuilding, PlacedTower } from '../BotBrain';
import { TowerType, TOWER_TYPES } from '../../../data/TowerTypes';

export const RL_POLICY_SCHEMA_LEGACY = 1 as const;
export const RL_POLICY_SCHEMA_STRUCTURED_V2 = 2 as const;
export type RLPolicySchema = typeof RL_POLICY_SCHEMA_LEGACY | typeof RL_POLICY_SCHEMA_STRUCTURED_V2;

export const RL_ACTION_KINDS = [
  'build', 'upgrade', 'sell', 'send', 'frontierBuy', 'frontierManage', 'wait',
] as const;
export type RLActionKind = typeof RL_ACTION_KINDS[number];

export const RL_MAX_BUILD_SLOTS = 8;
export const RL_ZONE_COLS = 6;
export const RL_ZONE_ROWS = 2;
export const RL_ZONE_DIM = RL_ZONE_COLS * RL_ZONE_ROWS;
export const RL_MAX_TOWER_TARGETS = 32;
export const RL_MAX_BRANCH_CHOICES = 4;
export const RL_SEND_SLOTS = 8;
export const RL_FRONTIER_BUY_SLOTS = 2;
export const RL_MAX_OWNED_FRONTIER = 8;
export const RL_MANAGE_ACTIONS = ['overcharge', 'dig', 'harvest'] as const;
export type RLFrontierManageAction = typeof RL_MANAGE_ACTIONS[number];
export const RL_ACTION_MASK_NAMES = [
  'kind', 'buildTower', 'buildZone', 'upgradeTarget', 'branch',
  'sellTarget', 'send', 'frontierBuy', 'manageTarget', 'manageAction',
] as const;

/** Factorized head names, in canonical order. Masks, recorded head
 *  indices and flat concatenated masks all use this order. Mirrors
 *  STRUCTURED_HEAD_NAMES in ml/desktop/rl/env.py. */
export const RL_HEAD_NAMES = [
  'kind', 'buildTower', 'buildZone', 'upgradeTarget', 'branch',
  'sellTarget', 'send', 'frontierBuy', 'manageTarget', 'manageAction',
] as const;
export type RLHeadName = typeof RL_HEAD_NAMES[number];

export const RL_HEAD_SIZES: Record<RLHeadName, number> = {
  kind: RL_ACTION_KINDS.length,
  buildTower: RL_MAX_BUILD_SLOTS,
  buildZone: RL_ZONE_DIM,
  upgradeTarget: RL_MAX_TOWER_TARGETS,
  branch: RL_MAX_BRANCH_CHOICES,
  sellTarget: RL_MAX_TOWER_TARGETS,
  send: RL_SEND_SLOTS,
  frontierBuy: RL_FRONTIER_BUY_SLOTS,
  manageTarget: RL_MAX_OWNED_FRONTIER,
  manageAction: RL_MANAGE_ACTIONS.length,
};

/** Autoregressive conditioning: a child head also sees a one-hot of its
 *  parent head's chosen index (zone given tower, branch given target,
 *  manage action given building). */
export const RL_HEAD_PARENTS: Partial<Record<RLHeadName, RLHeadName>> = {
  buildZone: 'buildTower',
  branch: 'upgradeTarget',
  manageAction: 'manageTarget',
};

/** Which argument heads each kind samples, in sampling order. The joint
 *  log-probability of an action is log p(kind) plus the masked
 *  log-probability of each listed head. Mirrors KIND_HEADS in env.py. */
export const RL_KIND_HEADS: Record<RLActionKind, readonly RLHeadName[]> = {
  build: ['buildTower', 'buildZone'],
  upgrade: ['upgradeTarget', 'branch'],
  sell: ['sellTarget'],
  send: ['send'],
  frontierBuy: ['frontierBuy'],
  frontierManage: ['manageTarget', 'manageAction'],
  wait: [],
};

/** Encode an action as one index per head (-1 = head unused). */
export function encodeStructuredAction(action: StructuredRLAction): number[] {
  const out = new Array<number>(RL_HEAD_NAMES.length).fill(-1);
  const set = (h: RLHeadName, v: number) => { out[RL_HEAD_NAMES.indexOf(h)] = v; };
  set('kind', RL_ACTION_KINDS.indexOf(action.kind));
  switch (action.kind) {
    case 'build': set('buildTower', action.towerSlot); set('buildZone', action.zone); break;
    case 'upgrade': set('upgradeTarget', action.targetSlot); set('branch', action.branchSlot); break;
    case 'sell': set('sellTarget', action.targetSlot); break;
    case 'send': set('send', action.sendSlot); break;
    case 'frontierBuy': set('frontierBuy', action.frontierSlot); break;
    case 'frontierManage': set('manageTarget', action.targetSlot); set('manageAction', action.actionSlot); break;
    case 'wait': break;
  }
  return out;
}

/** Inverse of encodeStructuredAction. */
export function decodeStructuredAction(heads: readonly number[]): StructuredRLAction {
  const get = (h: RLHeadName) => heads[RL_HEAD_NAMES.indexOf(h)];
  const kind = RL_ACTION_KINDS[get('kind')];
  switch (kind) {
    case 'build': return { kind, towerSlot: get('buildTower'), zone: get('buildZone') };
    case 'upgrade': return { kind, targetSlot: get('upgradeTarget'), branchSlot: get('branch') };
    case 'sell': return { kind, targetSlot: get('sellTarget') };
    case 'send': return { kind, sendSlot: get('send') };
    case 'frontierBuy': return { kind, frontierSlot: get('frontierBuy') };
    case 'frontierManage': return { kind, targetSlot: get('manageTarget'), actionSlot: get('manageAction') };
    default: return { kind: 'wait' };
  }
}

/** Concatenate masks in RL_HEAD_NAMES order (length RL_STRUCTURED_HEAD_DIM). */
export function flattenStructuredMasks(masks: RLActionMasks): number[] {
  const out: number[] = [];
  for (const h of RL_HEAD_NAMES) out.push(...masks[h]);
  return out;
}

/** Total scalar outputs across all factorized heads. Useful for policy
 *  metadata / shape validation; it is not a flat action dimension. */
export const RL_STRUCTURED_HEAD_DIM =
  RL_ACTION_KINDS.length +
  RL_MAX_BUILD_SLOTS + RL_ZONE_DIM +
  RL_MAX_TOWER_TARGETS + RL_MAX_BRANCH_CHOICES +
  RL_MAX_TOWER_TARGETS +
  RL_SEND_SLOTS + RL_FRONTIER_BUY_SLOTS +
  RL_MAX_OWNED_FRONTIER + RL_MANAGE_ACTIONS.length;

export type StructuredRLAction =
  | { kind: 'build'; towerSlot: number; zone: number }
  | { kind: 'upgrade'; targetSlot: number; branchSlot: number }
  | { kind: 'sell'; targetSlot: number }
  | { kind: 'send'; sendSlot: number }
  | { kind: 'frontierBuy'; frontierSlot: number }
  | { kind: 'frontierManage'; targetSlot: number; actionSlot: number }
  | { kind: 'wait' };

export interface RLActionMasks {
  kind: number[];
  buildTower: number[];
  buildZone: number[];
  upgradeTarget: number[];
  branch: number[];
  sellTarget: number[];
  send: number[];
  frontierBuy: number[];
  manageTarget: number[];
  manageAction: number[];
}

export interface UpgradeChoice {
  /** null is the default linear path. */
  branchId: string | null;
  cost: number;
}

function zeros(n: number): number[] {
  return new Array<number>(n).fill(0);
}

export function emptyStructuredActionMasks(): RLActionMasks {
  const masks: RLActionMasks = {
    kind: zeros(RL_ACTION_KINDS.length),
    buildTower: zeros(RL_MAX_BUILD_SLOTS),
    buildZone: zeros(RL_ZONE_DIM),
    upgradeTarget: zeros(RL_MAX_TOWER_TARGETS),
    branch: zeros(RL_MAX_BRANCH_CHOICES),
    sellTarget: zeros(RL_MAX_TOWER_TARGETS),
    send: zeros(RL_SEND_SLOTS),
    frontierBuy: zeros(RL_FRONTIER_BUY_SLOTS),
    manageTarget: zeros(RL_MAX_OWNED_FRONTIER),
    manageAction: zeros(RL_MANAGE_ACTIONS.length),
  };
  masks.kind[RL_ACTION_KINDS.indexOf('wait')] = 1;
  return masks;
}

/** Canonical target ordering. The state encoder, mask builder and action
 *  executor all call this, so slot N always means the same tower. */
export function orderedPlacedTowers(ctx: BotContext): PlacedTower[] {
  return [...ctx.placedTowers]
    .sort((a, b) =>
      a.col - b.col || a.row - b.row ||
      a.towerId.localeCompare(b.towerId) || a.level - b.level,
    )
    .slice(0, RL_MAX_TOWER_TARGETS);
}

export function orderedOwnedFrontier(ctx: BotContext): OwnedFrontierBuilding[] {
  return (ctx.frontierOwned ?? []).slice(0, RL_MAX_OWNED_FRONTIER);
}

export function zoneOfCell(col: number, row: number, gridCols = 36, gridRows = 26): number {
  const colWidth = gridCols / RL_ZONE_COLS;
  const rowHeight = gridRows / RL_ZONE_ROWS;
  const cb = Math.max(0, Math.min(RL_ZONE_COLS - 1, Math.floor(col / colWidth)));
  const rb = Math.max(0, Math.min(RL_ZONE_ROWS - 1, Math.floor(row / rowHeight)));
  return rb * RL_ZONE_COLS + cb;
}

export function upgradeChoices(tower: PlacedTower): UpgradeChoice[] {
  const choices: UpgradeChoice[] = [];
  if (tower.upgradeCost > 0) choices.push({ branchId: null, cost: tower.upgradeCost });
  for (const branchId of tower.upgradeBranches) {
    const cost = tower.branchUpgradeCosts[branchId];
    if (cost !== undefined && cost > 0) choices.push({ branchId, cost });
  }
  return choices.slice(0, RL_MAX_BRANCH_CHOICES);
}

export function frontierManageActions(building: OwnedFrontierBuilding): RLFrontierManageAction[] {
  const out: RLFrontierManageAction[] = [];
  if (building.mechanic === 'overcharge' && building.dormantWaves === 0) out.push('overcharge');
  if (building.mechanic === 'dig') out.push('dig');
  if (building.mechanic === 'grow' && building.growthStacks > 0) out.push('harvest');
  return out;
}

/** Build the initial masks. Branch and manage-action masks depend on the
 *  selected target and are therefore filled by the two helpers below after
 *  the policy samples its target head. */
export function computeStructuredActionMasks(
  ctx: BotContext,
  towerIds: readonly string[],
): RLActionMasks {
  const masks = emptyStructuredActionMasks();
  const towers = orderedPlacedTowers(ctx);
  const owned = orderedOwnedFrontier(ctx);
  const gridCols = ctx.grid?.cols ?? 36;
  const gridRows = ctx.grid?.rows ?? 26;

  const populatedZones = new Set<number>();
  for (const cell of ctx.candidateCells) populatedZones.add(zoneOfCell(cell.col, cell.row, gridCols, gridRows));
  for (const zone of populatedZones) masks.buildZone[zone] = 1;

  for (let i = 0; i < Math.min(towerIds.length, RL_MAX_BUILD_SLOTS); i++) {
    const tower = towerIds[i] ? TOWER_TYPES[towerIds[i]] : undefined;
    if (tower && ctx.budget >= tower.cost && populatedZones.size > 0) masks.buildTower[i] = 1;
  }

  for (let i = 0; i < towers.length; i++) {
    const tower = towers[i];
    if (upgradeChoices(tower).some(c => c.cost <= ctx.budget)) masks.upgradeTarget[i] = 1;
    masks.sellTarget[i] = 1;
  }

  if (ctx.betweenWaves) {
    for (let i = 0; i < Math.min(ctx.sendOptions.length, RL_SEND_SLOTS); i++) {
      const opt = ctx.sendOptions[i];
      if (opt.unlocked && opt.cost <= ctx.budget) masks.send[i] = 1;
    }
    for (let i = 0; i < Math.min(ctx.frontierOptions.length, RL_FRONTIER_BUY_SLOTS); i++) {
      const opt = ctx.frontierOptions[i];
      if (opt.cost <= ctx.budget) masks.frontierBuy[i] = 1;
    }
    for (let i = 0; i < owned.length; i++) {
      const actions = frontierManageActions(owned[i]);
      if (actions.length === 0) continue;
      masks.manageTarget[i] = 1;
      for (const action of actions) masks.manageAction[RL_MANAGE_ACTIONS.indexOf(action)] = 1;
    }
  }

  const has = (a: number[]) => a.some(v => v === 1);
  masks.kind[RL_ACTION_KINDS.indexOf('build')] = has(masks.buildTower) && has(masks.buildZone) ? 1 : 0;
  masks.kind[RL_ACTION_KINDS.indexOf('upgrade')] = has(masks.upgradeTarget) ? 1 : 0;
  masks.kind[RL_ACTION_KINDS.indexOf('sell')] = has(masks.sellTarget) ? 1 : 0;
  masks.kind[RL_ACTION_KINDS.indexOf('send')] = has(masks.send) ? 1 : 0;
  masks.kind[RL_ACTION_KINDS.indexOf('frontierBuy')] = has(masks.frontierBuy) ? 1 : 0;
  masks.kind[RL_ACTION_KINDS.indexOf('frontierManage')] = has(masks.manageTarget) && has(masks.manageAction) ? 1 : 0;
  return masks;
}

export function computeBranchMask(ctx: BotContext, targetSlot: number, budget = ctx.budget): number[] {
  const mask = zeros(RL_MAX_BRANCH_CHOICES);
  const tower = orderedPlacedTowers(ctx)[targetSlot];
  if (!tower) return mask;
  upgradeChoices(tower).forEach((choice, i) => {
    if (choice.cost <= budget) mask[i] = 1;
  });
  return mask;
}

export function computeManageActionMask(ctx: BotContext, targetSlot: number): number[] {
  const mask = zeros(RL_MANAGE_ACTIONS.length);
  const building = orderedOwnedFrontier(ctx)[targetSlot];
  if (!building || !ctx.betweenWaves) return mask;
  for (const action of frontierManageActions(building)) {
    mask[RL_MANAGE_ACTIONS.indexOf(action)] = 1;
  }
  return mask;
}

export interface StructuredActionResolveOptions {
  towerIds: readonly string[];
  /** Environment-owned exact-cell picker. The policy chooses tower+zone;
   *  this callback applies the existing scorer/path simulation inside it. */
  pickBuildCell: (ctx: BotContext, tower: TowerType, zone: number) => Cell | null;
}

/** Convert a sampled structured action into the existing BotDecision
 *  contract. Returns null when the action is stale or invalid. */
export function resolveStructuredAction(
  ctx: BotContext,
  action: StructuredRLAction,
  opts: StructuredActionResolveOptions,
): BotDecision | null {
  const towers = orderedPlacedTowers(ctx);
  const owned = orderedOwnedFrontier(ctx);

  switch (action.kind) {
    case 'build': {
      const towerId = opts.towerIds[action.towerSlot];
      const tower = towerId ? TOWER_TYPES[towerId] : undefined;
      if (!tower || ctx.budget < tower.cost || action.zone < 0 || action.zone >= RL_ZONE_DIM) return null;
      const cell = opts.pickBuildCell(ctx, tower, action.zone);
      if (!cell) return null;
      // The env's picker may use the 2-row seam strip of the zone's column
      // sector (RLBrain.pickCellInZone does, so switchbacks can seal across
      // the mid-row seam), so accept any cell in the same column sector.
      const cellZone = zoneOfCell(cell.col, cell.row, ctx.grid?.cols ?? 36, ctx.grid?.rows ?? 26);
      const inSector = cellZone % RL_ZONE_COLS === action.zone % RL_ZONE_COLS;
      const inCandidates = ctx.candidateCells.some(c => c.col === cell.col && c.row === cell.row);
      return inSector && inCandidates
        ? { kind: 'place', col: cell.col, row: cell.row, type: tower }
        : null;
    }
    case 'upgrade': {
      const tower = towers[action.targetSlot];
      if (!tower) return null;
      const choice = upgradeChoices(tower)[action.branchSlot];
      if (!choice || choice.cost > ctx.budget) return null;
      return { kind: 'upgrade', col: tower.col, row: tower.row, branch: choice.branchId };
    }
    case 'sell': {
      const tower = towers[action.targetSlot];
      return tower ? { kind: 'sell', col: tower.col, row: tower.row } : null;
    }
    case 'send': {
      if (!ctx.betweenWaves) return null;
      const opt = ctx.sendOptions[action.sendSlot];
      if (!opt || !opt.unlocked || opt.cost > ctx.budget) return null;
      return { kind: 'send', sendOptionId: opt.id };
    }
    case 'frontierBuy': {
      if (!ctx.betweenWaves) return null;
      const opt = ctx.frontierOptions[action.frontierSlot];
      if (!opt || opt.cost > ctx.budget) return null;
      return { kind: 'frontier', buildingId: opt.id };
    }
    case 'frontierManage': {
      if (!ctx.betweenWaves) return null;
      const building = owned[action.targetSlot];
      const manageAction = RL_MANAGE_ACTIONS[action.actionSlot];
      if (!building || !manageAction || !frontierManageActions(building).includes(manageAction)) return null;
      return { kind: 'frontierManage', action: manageAction, idx: action.targetSlot };
    }
    case 'wait':
      return { kind: 'skip' };
  }
}

/** Stable serialization for trajectories and debug logs. */
export function structuredActionKey(action: StructuredRLAction): string {
  return JSON.stringify(action);
}
