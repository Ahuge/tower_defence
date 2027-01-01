import { Grid } from '../Grid';
import { PathPoint } from '../Pathfinding';
import { WaveDefinition } from '../../data/WaveDefinitions';

/** One creep on the opponent's board, as the board view draws it. The
 *  object is stable for the creep's life, so sprites can be keyed on it. */
export interface OpponentCreep {
  x: number; y: number;
  hp: number; maxHp: number;
  alive: boolean;
  reached: boolean;
  color: number;
  size: number;
  isBoss: boolean;
}

/** What GameScene needs from the other player's board. Two kinds:
 *  `OpponentSimulation` guesses a remote human's board from their tower
 *  messages; `CpuBoard` is the CPU's actual game. */
export interface OpponentBoard {
  readonly grid: Grid;
  readonly paths: (PathPoint[] | null)[];
  readonly creeps: readonly OpponentCreep[];
  creepTypeId(creep: OpponentCreep): string;
  creepStatus(creep: OpponentCreep): 'root' | 'slow' | 'poison' | null;
  /** Live pixel position of `opponentTowers[index]`, or null when towers
   *  are simply drawn on their cell. */
  towerPosition(index: number): { x: number; y: number } | null;
  startWave(wave: WaveDefinition, waveNum: number): void;
  update(delta: number): void;
  isWaveActive(): boolean;
}
