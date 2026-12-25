import { describe, expect, it } from 'vitest';
import { MAPS } from '../../data/Maps';
import { DIFFICULTIES } from '../../data/Difficulty';
import { SEND_OPTIONS } from '../../data/SendCreepTypes';
import { WaveDefinition } from '../../data/WaveDefinitions';
import { VersusManager } from './VersusManager';
import { OpponentSimulation } from './OpponentSimulation';

const wave: WaveDefinition = {
  wave: 1,
  groups: [{ creepType: 'standard', count: 1, hpScale: 1, speedScale: 1 }],
  spawnInterval: 500,
  isBoss: false,
};

function makeSim(): OpponentSimulation {
  const versus = { opponentTowers: [], opponentLives: 20 } as unknown as VersusManager;
  return new OpponentSimulation(versus, MAPS.plains, DIFFICULTIES.normal);
}

describe('OpponentSimulation sends', () => {
  it('preserves sends bought between waves when the next wave starts', () => {
    const sim = makeSim();
    sim.enqueueSend(SEND_OPTIONS.find(o => o.id === 'send_armored')!);
    sim.startWave(wave);

    const queue = (sim as unknown as { spawnQueue: { typeId: string }[] }).spawnQueue;
    expect(queue.filter(e => e.typeId === 'armored')).toHaveLength(2);
    expect(queue.filter(e => e.typeId === 'standard')).toHaveLength(1);
  });

  it('consumes pending sends once instead of replaying them every wave', () => {
    const sim = makeSim();
    sim.enqueueSend(SEND_OPTIONS.find(o => o.id === 'send_armored')!);
    sim.startWave(wave);
    sim.startWave({ ...wave, wave: 2 });

    const queue = (sim as unknown as { spawnQueue: { typeId: string }[] }).spawnQueue;
    expect(queue.filter(e => e.typeId === 'armored')).toHaveLength(0);
  });
});
