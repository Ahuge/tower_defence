/**
 * BoardSim — one complete game board running the real systems (Grid,
 * SpawnManager, TowerManager, CreepManager, WaveController, economy,
 * frontier) with no rendering.
 *
 * Shared on purpose by the two places a bot plays:
 *   - `HeadlessMatch`: training, evaluation and the balance harness.
 *   - `CpuBoard`: the opponent's board in a live VS CPU match.
 * Any rule changed here changes in both, so a bot can't be trained for
 * a game that differs from the one it plays live.
 */
import { TILE_SIZE, STARTING_LIVES, pixelToCol } from '../../config';
import { HeadlessScene } from '../../headless/HeadlessScene';
import { PathPoint, findPath, findPathWithWaypoints } from '../Pathfinding';
import { Grid } from '../Grid';
import { EventBus } from '../EventBus';
import { EconomyManager } from '../EconomyManager';
import { IncomeManager } from '../IncomeManager';
import { StatsTracker } from '../StatsTracker';
import { SpawnManager } from '../SpawnManager';
import { SendManager } from '../SendManager';
import { TowerManager } from '../TowerManager';
import { CreepManager, StandardLeakHandler, StandardDeathHandler } from '../CreepManager';
import { WaveController } from '../WaveController';
import { FrontierManager } from '../FrontierManager';
import { MapDefinition } from '../../data/Maps';
import { DifficultyHints } from '../../data/Difficulty';
import { FactionId } from '../../data/Factions';
import { WaveDefinition } from '../../data/WaveDefinitions';
import { TOWER_TYPES, TowerType } from '../../data/TowerTypes';
import { Tower } from '../../entities/Tower';
import { EventLog } from '../../ui/EventLog';
import type { Cell, FrontierOptionInfo, OwnedFrontierBuilding, PlacedTower } from '../bots/BotBrain';

/** The real log writes to the player's on-screen feed; a board nobody
 *  is playing by hand must stay out of it. */
class SilentEventLog extends EventLog {
  log(): void { /* swallow */ }
}

export interface BoardSimOptions {
  faction: FactionId;
  mapDef: MapDefinition;
  difficulty: DifficultyHints;
  /** Spawn-order seed. VS CPU passes the match seed so both boards get
   *  the same waves in the same order. */
  seed: number;
  /** Held by reference: endless mode appends to it. */
  waves: WaveDefinition[];
  /** Run the wave-start/wave-end tower rules the live game runs: Imps
   *  expire, Hellfire decays, Brood Mothers spawn Swarmlings, mobile units
   *  return home, life-on-kill pays out, and a stuck wave force-leaks. */
  waveLifecycle: boolean;
  /** Called after a wave clears and before its gold is paid. */
  onWaveCleared?: (waveNum: number) => void;
}

export class BoardSim {
  readonly scene = new HeadlessScene();
  readonly grid: Grid;
  readonly events = new EventBus();
  readonly stats = new StatsTracker();
  readonly economy: EconomyManager;
  readonly income: IncomeManager;
  readonly frontier: FrontierManager;
  readonly sendMgr: SendManager;
  readonly towerMgr: TowerManager;
  readonly creepMgr: CreepManager;
  readonly waveMgr: WaveController;
  /** Every entry→exit path. One array for the life of the board. */
  readonly allPaths: (PathPoint[] | null)[] = [];
  currentPath: PathPoint[] | null = null;
  currentWave = 0;
  lives = STARTING_LIVES;
  simTime = 0;

  private readonly mapDef: MapDefinition;
  private readonly waveLifecycle: boolean;
  /** Every cell that was buildable on the empty map. */
  private readonly buildable: Cell[] = [];

  constructor(opts: BoardSimOptions) {
    this.mapDef = opts.mapDef;
    this.waveLifecycle = opts.waveLifecycle;
    this.grid = new Grid(opts.mapDef);
    for (let row = 0; row < this.grid.cells.length; row++) {
      for (let col = 0; col < this.grid.cells[row].length; col++) {
        if (this.grid.canPlaceTower(col, row)) this.buildable.push({ col, row });
      }
    }

    const scene = this.scene.asScene();
    const log = new SilentEventLog(scene, 0);
    this.economy = new EconomyManager(this.events);
    this.income = new IncomeManager(this.events);
    this.frontier = new FrontierManager(this.events, this.income, opts.faction);

    const spawner = new SpawnManager(scene, this.events, opts.difficulty, opts.seed);
    spawner.setSpawners(opts.mapDef.spawners ?? null);
    this.sendMgr = new SendManager(scene, this.events);
    if (this.grid.entries.length > 0 && this.grid.exits.length > 0) {
      spawner.setFlyingPath(this.grid.entries[0], this.grid.exits[0]);
      this.sendMgr.setFlyingPath(this.grid.entries[0], this.grid.exits[0]);
    }

    this.creepMgr = new CreepManager(
      new StandardLeakHandler(log, this.stats, () => this.towerMgr.towers),
      new StandardDeathHandler(this.economy, this.stats, this.events, 1),
    );
    this.towerMgr = new TowerManager(scene, this.grid, this.economy, this.stats, log, this.events, null);
    // Lives access for Celestial Martyr/Prophet traits.
    this.towerMgr.getLives = () => this.lives;
    this.towerMgr.spendLives = (n: number) => { this.lives = Math.max(0, this.lives - n); };

    this.recalcPaths();

    this.waveMgr = new WaveController(opts.waves, spawner, this.sendMgr, {
      canStartWave: () => this.currentPath !== null,
      onWaveStart: (_wave, waveNum) => {
        if (this.waveLifecycle) this.towerMgr.spawnBroodMotherSwarmlings();
        this.currentWave = waveNum;
        this.events.emit('waveStarted', waveNum);
      },
      onWaveCleared: (waveNum) => {
        if (this.waveLifecycle) {
          this.lives += this.towerMgr.onWaveEnd();
          // Now rather than next frame, so expired towers aren't still on
          // the board when the bot starts planning.
          this.towerMgr.cleanupExpired();
        }
        opts.onWaveCleared?.(waveNum);
        // Clear bonus, then frontier bonus, then per-wave income.
        this.events.emit('waveCleared', waveNum);
        this.stats.recordWaveCompleted();
        const bonus = this.frontier.onWaveEnd(waveNum);
        if (bonus > 0) this.economy.addGold(bonus);
        const income = this.income.getWaveIncome();
        if (income > 0) this.economy.addGold(income);
      },
      onStuckForceClear: () => { if (this.waveLifecycle) this.creepMgr.forceLeakAllAlive(); },
    });
  }

  /** Bound: TowerManager takes it as a callback. */
  readonly recalcPaths = (): (PathPoint[] | null)[] => {
    this.allPaths.length = 0;
    if (this.mapDef.spawners && this.mapDef.spawners.length > 0) {
      for (const s of this.mapDef.spawners) {
        this.allPaths.push(findPathWithWaypoints(this.grid, s.entry, s.waypoints, s.exit));
      }
    } else {
      for (const entry of this.grid.entries) {
        for (const exit of this.grid.exits) this.allPaths.push(findPath(this.grid, entry, exit));
      }
    }
    this.currentPath = this.allPaths.find(p => p !== null) ?? null;
    return this.allPaths;
  };

  startWave(): boolean {
    return this.waveMgr.startWave(this.allPaths);
  }

  /** Advance the board. Stops early once lives run out. */
  step(ms: number): void {
    this.scene.tick(ms);
    this.towerMgr.updateTowers(this.simTime, ms, this.creepMgr.creeps, this.creepMgr.justDiedCreeps, () => this.lives);
    this.towerMgr.cleanupExpired();
    this.lives -= this.creepMgr.update(ms).totalLeakDamage;
    if (this.lives <= 0) return;
    this.waveMgr.updateSpawning(ms, this.allPaths, this.currentPath, this.creepMgr.creeps);
    this.waveMgr.checkWaveComplete(this.creepMgr.creeps.length, ms, this.creepMgr.creeps);
    this.simTime += ms;
  }

  // ---- Moves. `prepaid` = the caller handles the gold itself. ----

  placeTower(col: number, row: number, type: TowerType, prepaid = false): Tower | null {
    const result = this.towerMgr.placeTower(col, row, type, this.allPaths, this.recalcPaths, prepaid);
    if (!result) return null;
    if (result.pathsChanged) this.rerouteCreepsAround(col, row);
    return result.tower;
  }

  upgradeTower(col: number, row: number, branch: string | null, prepaid = false): Tower | null {
    const tower = this.towerMgr.getTowerAt(col, row);
    if (!tower || !tower.canUpgrade()) return null;
    const option = tower.getUpgradeOptions().find(o => o.branchId === branch);
    if (!option) return null;
    if (!prepaid && !this.economy.spend(option.cost)) return null;
    tower.upgrade(branch);
    return tower;
  }

  /** Returns the refund, or null if there was nothing to sell. */
  sellTower(col: number, row: number, prepaid = false): number | null {
    const result = this.towerMgr.sellTower(col, row, prepaid);
    if (!result) return null;
    this.recalcPaths();
    return result.refund;
  }

  buyFrontier(buildingId: string, prepaid = false): boolean {
    const building = this.frontier.availableBuildings.find(b => b.id === buildingId);
    if (!building) return false;
    if (!prepaid && !this.economy.spend(building.cost)) return false;
    this.frontier.purchaseBuilding(building);
    return true;
  }

  manageFrontier(action: 'overcharge' | 'dig' | 'harvest', target: { idx?: number; defId?: string }): boolean {
    const f = this.frontier;
    let gold = 0;
    if (target.defId) {
      if (action === 'overcharge') gold = f.overchargeAllOfType(target.defId);
      else if (action === 'dig') f.digAllOfType(target.defId);
      else gold = f.harvestAllOfType(target.defId);
    } else if (target.idx !== undefined) {
      if (action === 'overcharge') gold = f.overchargeBuilding(target.idx);
      else if (action === 'dig') f.digDeeper(target.idx);
      else gold = f.harvestGrowth(target.idx);
    } else {
      return false;
    }
    if (gold > 0) this.economy.addGold(gold);
    return true;
  }

  // ---- What a bot sees ----

  candidateCells(): Cell[] {
    return this.buildable.filter(c => this.grid.canPlaceTower(c.col, c.row));
  }

  placedTowers(): PlacedTower[] {
    return this.towerMgr.towers.map(describeTower);
  }

  frontierOptions(): FrontierOptionInfo[] {
    return this.frontier.availableBuildings
      .filter(b => b.cost <= this.economy.gold)
      .map(b => ({ id: b.id, cost: b.cost, income: b.baseIncome }))
      .sort((a, b) => a.cost - b.cost);
  }

  frontierOwned(): OwnedFrontierBuilding[] {
    return this.frontier.getActiveBuildings().map(b => ({
      id: b.def.id,
      cost: b.def.cost,
      income: b.def.baseIncome,
      mechanic: b.def.mechanic,
      growthStacks: b.growthStacks,
      digLevel: b.digLevel,
      dormantWaves: b.dormantWaves,
    }));
  }

  /** Same as GameScene.rerouteCreepsAroundTower: slow-cadence bots can
   *  build mid-wave, in front of creeps already walking. */
  private rerouteCreepsAround(col: number, row: number): void {
    for (const creep of this.creepMgr.creeps) {
      if (!creep.alive || creep.reached) continue;
      if (!creep.path.slice(creep.pathIndex).some(p => p.col === col && p.row === row)) continue;
      const current = { col: pixelToCol(creep.x), row: Math.round((creep.y - TILE_SIZE / 2) / TILE_SIZE) };
      if (creep.rerouteViaWaypoints(this.grid, current)) continue;
      const path = findPath(this.grid, current, creep.path[creep.path.length - 1]);
      if (path) { creep.path = path; creep.pathIndex = 1; }
    }
  }
}

export function describeTower(t: Tower): PlacedTower {
  const nextUpgrade = t.typeDef.upgrades.find(u => u.level > t.level);
  const branchCosts: Record<string, number> = {};
  for (const b of nextUpgrade?.branches ?? []) {
    const target = TOWER_TYPES[b.transformsTo];
    if (target) branchCosts[b.id] = target.cost;
  }
  return {
    col: t.col,
    row: t.row,
    towerId: t.typeId,
    level: t.level,
    upgradeCost: nextUpgrade?.cost ?? 0,
    upgradeBranches: nextUpgrade?.branches?.map(b => b.id) ?? [],
    branchUpgradeCosts: branchCosts,
    sellValue: t.getSellValue(),
  };
}
