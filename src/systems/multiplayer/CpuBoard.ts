import { BoardSim, BoardSimOptions, describeTower } from '../board/BoardSim';
import { Creep } from '../../entities/Creep';
import { Tower } from '../../entities/Tower';
import { WaveDefinition } from '../../data/WaveDefinitions';
import type { PlaceResult, UpgradeResult } from '../bots/BotAI';
import { VersusManager } from './VersusManager';
import { OpponentBoard, OpponentCreep } from './OpponentBoard';

/** Same fixed step the bots are trained and tested at. */
const STEP_MS = 32;
/** Most steps in one frame. Past this (a long hitch, a backgrounded tab)
 *  the board falls behind instead of freezing the player's game. */
const MAX_STEPS_PER_FRAME = 16;

/**
 * The CPU opponent's board in 1v1 VS CPU: a real second game with no
 * rendering, on the engine the bots train on. Publishes its towers and
 * lives into VersusManager, which the minimap and board view read.
 */
export class CpuBoard implements OpponentBoard {
  readonly sim: BoardSim;
  private readonly versus: VersusManager;
  private pendingMs = 0;
  private towersDirty = false;
  /** Fires when a tower appears, goes or changes for any reason, including
   *  ones the bot didn't choose (Imps expiring, Brood Mother spawns). */
  onTowersChanged: (() => void) | null = null;

  constructor(versus: VersusManager, opts: Omit<BoardSimOptions, 'waveLifecycle'>) {
    this.versus = versus;
    this.sim = new BoardSim({ ...opts, waveLifecycle: true });
    this.sim.economy.captured = false;
    this.sim.lives = versus.opponentLives;
  }

  get grid() { return this.sim.grid; }
  get paths() { return this.sim.allPaths; }
  get creeps(): readonly Creep[] { return this.sim.creepMgr.creeps; }

  creepTypeId(creep: OpponentCreep): string { return (creep as Creep).creepTypeId; }

  creepStatus(creep: OpponentCreep): 'root' | 'slow' | 'poison' | null {
    const fx = (creep as Creep).statusEffects;
    const speed = fx.getSlowFactor();
    if (speed <= 0) return 'root';
    if (speed < 1) return 'slow';
    return fx.has('poison') ? 'poison' : null;
  }

  towerPosition(index: number): { x: number; y: number } | null {
    return this.sim.towerMgr.towers[index] ?? null;
  }

  startWave(_wave: WaveDefinition, waveNum: number): void {
    // Follow the match's wave number rather than counting separately.
    this.sim.waveMgr.currentWave = waveNum - 1;
    this.sim.startWave();
    this.publishTowers();
  }

  isWaveActive(): boolean { return this.sim.waveMgr.waveActive; }

  update(delta: number): void {
    this.pendingMs = Math.min(this.pendingMs + delta, STEP_MS * MAX_STEPS_PER_FRAME);
    while (this.pendingMs >= STEP_MS && this.sim.lives > 0) {
      this.pendingMs -= STEP_MS;
      this.sim.step(STEP_MS);
    }
    if (this.towersDirty || this.sim.towerMgr.towers.length !== this.versus.opponentTowers.length) this.publishTowers();
    const lives = Math.max(0, this.sim.lives);
    if (lives !== this.versus.opponentLives) this.versus.injectFromCpu({ type: 'lives_update', lives });
  }

  // ---- BotAI callbacks. BotAI has already taken the gold (`prepaid`). ----

  place(col: number, row: number, type: Parameters<BoardSim['placeTower']>[2]): PlaceResult {
    const tower = this.sim.placeTower(col, row, type, true);
    if (!tower) return { ok: false, upgradeCost: 0, sellValue: 0 };
    this.towersDirty = true;
    return { ok: true, ...describeTower(tower) };
  }

  upgrade(col: number, row: number, branch: string | null): UpgradeResult {
    const tower: Tower | null = this.sim.upgradeTower(col, row, branch, true);
    if (!tower) return { ok: false, newLevel: 0, nextUpgradeCost: 0, sellValue: 0 };
    this.towersDirty = true;
    const d = describeTower(tower);
    return { ok: true, newLevel: d.level, nextUpgradeCost: d.upgradeCost, ...d };
  }

  sell(col: number, row: number): number {
    const refund = this.sim.sellTower(col, row, true);
    if (refund === null) return 0;
    this.towersDirty = true;
    return refund;
  }

  private publishTowers(): void {
    this.towersDirty = false;
    this.versus.opponentTowers = this.sim.towerMgr.towers.map(t => ({
      towerId: t.typeId, col: t.col, row: t.row, level: t.level,
    }));
    this.onTowersChanged?.();
  }
}
