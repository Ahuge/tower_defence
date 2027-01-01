/**
 * plan_teacher.mts — a searched build plan ("genome") played through the
 * policy's own masked action space (see ScriptedPlan in RLBrain.ts).
 *
 * Shared by opening_search.mts (which evolves genomes) and run_episode.mts
 * (--plan, which turns them into training labels), so a plan's search score
 * and its labelled games come from the same code. Every move it returns is
 * one the network can express: towers past the 32nd are out of reach, and
 * only the two frontier slots exist.
 */
import type { ScriptedPlan } from '../../../src/systems/bots/brains/RLBrain.ts';
import { RL_FACTION_TOWERS } from '../../../src/systems/bots/brains/RLBrain.ts';
import type { BotContext } from '../../../src/systems/bots/BotBrain.ts';
import { TOWER_TYPES } from '../../../src/data/TowerTypes.ts';
import {
  encodeStructuredAction, orderedPlacedTowers, upgradeChoices,
  type StructuredRLAction,
} from '../../../src/systems/bots/learning/RLActionContract.ts';

export interface Genome {
  w: number[][];           // phases x (towers, upgrade, frontier) gold shares
  split: number[];         // first wave of phase 2, 3, ... (one fewer than w)
  zone: number[];          // 12 zone shares
  pos?: number[];          // unused here (old free-placement arm)
  save: boolean;           // wait for the due item instead of buying what's affordable
  branch: number;          // 0 = default upgrade path, n = nth branch
  handover: number;        // the policy takes over from this wave (99 = never)
}

/** Index with the largest gap between its target share and what it has had. */
export function due(weights: number[], had: number[], skip: Set<number>): number {
  const W = weights.reduce((a, b) => a + b, 0), H = had.reduce((a, b) => a + b, 0) + 1;
  let best = -1, gap = -Infinity;
  weights.forEach((w, i) => {
    if (w <= 0 || skip.has(i)) return;
    const d = w / W - had[i] / H;
    if (d > gap) { gap = d; best = i; }
  });
  return best;
}

export class PlanTeacher implements ScriptedPlan {
  private readonly towers: readonly string[];
  private readonly T: number;
  private spent: number[][];
  private zoneHad = new Array(12).fill(0);

  constructor(private g: Genome, faction: string, readonly acts: boolean) {
    this.towers = RL_FACTION_TOWERS[faction];
    this.T = this.towers.length;
    this.spent = g.w.map(() => new Array(this.T + 2).fill(0));
  }

  private phase(wave: number): number {
    const p = this.g.split.findIndex(s => wave < s);
    return p < 0 ? this.g.w.length - 1 : p;
  }

  played(ctx: BotContext, a: StructuredRLAction, spent: number): void {
    const had = this.spent[this.phase(ctx.wave)];
    if (a.kind === 'build') { had[a.towerSlot] += spent; this.zoneHad[a.zone]++; }
    else if (a.kind === 'upgrade') had[this.T] += spent;
    else if (a.kind === 'frontierBuy') had[this.T + 1] += spent;
  }

  heads: ScriptedPlan['heads'] = (ctx, masks, maskFor, pickCell) => {
    const g = this.g;
    if (ctx.wave >= g.handover) return null;
    const p = this.phase(ctx.wave);
    const skip = new Set<number>();
    for (;;) {
      const i = due(g.w[p], this.spent[p], skip);
      const r = i < 0 ? { kind: 'wait' } as const
        : i === this.T ? this.upgrade(ctx, masks.upgradeTarget, maskFor)
        : i === this.T + 1 ? this.frontier(masks.frontierBuy)
        : this.build(ctx, i, masks.buildTower, masks.buildZone, pickCell);
      if (r && r !== 'poor') return encodeStructuredAction(r);
      if (r === 'poor' && g.save) return encodeStructuredAction({ kind: 'wait' });
      skip.add(i);
    }
  };

  private build(
    ctx: BotContext, i: number, towerMask: number[], zoneMask: number[],
    pickCell: Parameters<ScriptedPlan['heads']>[3],
  ): StructuredRLAction | 'poor' | null {
    const type = TOWER_TYPES[this.towers[i]];
    if (!type) return null;
    if (type.cost > ctx.budget) return 'poor';
    if (towerMask[i] !== 1) return null;
    const tried = new Set<number>();
    for (;;) {
      const zone = due(this.g.zone, this.zoneHad, tried);
      if (zone < 0) return null;
      if (zoneMask[zone] === 1 && pickCell(type, zone)) return { kind: 'build', towerSlot: i, zone };
      tried.add(zone);
    }
  }

  private upgrade(
    ctx: BotContext, mask: number[], maskFor: Parameters<ScriptedPlan['heads']>[2],
  ): StructuredRLAction | 'poor' | null {
    let best: StructuredRLAction | null = null, bestCost = 0, any = false;
    orderedPlacedTowers(ctx).forEach((t, targetSlot) => {
      const choices = upgradeChoices(t);
      const want = this.g.branch > 0 ? t.upgradeBranches[this.g.branch - 1] ?? null : null;
      const branchSlot = choices.findIndex(c => c.branchId === want);
      if (branchSlot < 0) return;
      any = true;
      const cost = choices[branchSlot].cost;
      if (cost > bestCost && mask[targetSlot] === 1 && maskFor('branch', targetSlot)[branchSlot] === 1) {
        best = { kind: 'upgrade', targetSlot, branchSlot };
        bestCost = cost;
      }
    });
    return best ?? (any ? 'poor' : null);
  }

  private frontier(mask: number[]): StructuredRLAction | null {
    const slot = mask.lastIndexOf(1);
    return slot < 0 ? null : { kind: 'frontierBuy', frontierSlot: slot };
  }
}
