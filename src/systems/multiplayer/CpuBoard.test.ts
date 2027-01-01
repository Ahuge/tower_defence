import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { MAPS, MapId } from '../../data/Maps';
import { DIFFICULTIES } from '../../data/Difficulty';
import { FactionId } from '../../data/Factions';
import { SEND_OPTIONS } from '../../data/SendCreepTypes';
import { getTowerType } from '../../data/TowerTypes';
import { getWavesForMode } from '../../data/WaveDefinitions';
import { runMatch } from '../../headless/HeadlessMatch';
import { seedRng } from '../Rng';
import { BotAI } from '../bots/BotAI';
import { BRAIN_REGISTRY } from '../bots/BotBrain';
import { RLBrain } from '../bots/brains/RLBrain';
import { VersusManager } from './VersusManager';
import { CpuBoard } from './CpuBoard';

function makeBoard(faction: FactionId, mapId: MapId, seed: number, waveCount = 10) {
  const versus = {
    opponentTowers: [], opponentLives: 20,
    injectFromCpu: (m: { type: string; lives?: number }) => { if (m.type === 'lives_update') versus.opponentLives = m.lives!; },
  } as unknown as VersusManager;
  const waves = getWavesForMode('standard', waveCount);
  const board = new CpuBoard(versus, {
    faction, mapDef: MAPS[mapId], difficulty: DIFFICULTIES.hard, seed, waves,
  });
  return { board, versus, waves };
}

/** Plays a match the way GameScene does: the bot ticks each frame between
 *  waves, and the next wave starts once it reports ready. */
function playLive(faction: FactionId, mapId: MapId, seed: number, waveCount: number, brainId: string) {
  seedRng(seed);
  const { board, versus, waves } = makeBoard(faction, mapId, seed, waveCount);
  const sim = board.sim;
  let wave = 0;
  const ai = new BotAI(
    sim.grid, (_i, c, r, t) => board.place(c, r, t), () => wave, () => sim.lives, () => sim.allPaths,
    (_i, c, r, b) => board.upgrade(c, r, b ?? null), (_i, c, r) => board.sell(c, r),
  );
  board.onTowersChanged = () => ai.invalidate();
  ai.setMatchContext({ mapId, matchMode: 'standard', waveCap: waveCount });
  ai.addBot(1, faction, sim.candidateCells(), brainId, null, { events: sim.events, economy: sim.economy });
  ai.setMetaCallbacks({
    frontierCb: (_i, id) => sim.buyFrontier(id, true),
    frontierActionCb: (_i, a, t) => sim.manageFrontier(a, t),
    frontierOpts: () => sim.frontierOptions(),
    frontierOwned: () => sim.frontierOwned(),
    placedTowers: () => sim.placedTowers(),
    upcomingWaves: () => waves.slice(wave, wave + 3),
    betweenWaves: () => !board.isWaveActive(),
  });
  for (let frame = 0; frame < 200_000 && versus.opponentLives > 0; frame++) {
    // Training has no time between waves; live, a few cooldowns finish
    // while the bot builds. Stop the clock there so runs compare exactly.
    if (board.isWaveActive()) board.update(32);
    if (!board.isWaveActive() && wave >= waves.length) break;
    ai.tick(32);
    if (!board.isWaveActive() && ai.isReadyForWave(1)) board.startWave(waves[wave], ++wave);
  }
  return {
    wave, lives: Math.max(0, sim.lives), kills: sim.stats.stats.creepsKilled, gold: sim.economy.gold,
    towers: sim.placedTowers().map(t => `${t.towerId}@${t.level}:${t.col},${t.row}`),
    published: versus.opponentTowers.length,
  };
}

describe('CpuBoard', () => {
  // The point of the shared engine: a bot gets the same game live as it
  // gets in training. Compares whole matches move for move.
  it.each([['nature', 'islands'], ['aliens', 'plains'], ['infernal', 'siege'], ['cypherpunk', 'spiral']] as [FactionId, MapId][])(
    'plays %s on %s exactly as the training engine does', async (faction, mapId) => {
      const policy = JSON.parse(readFileSync('public/rl-policies/policy-shared-s2.json', 'utf8'));
      const makeBrain = () => new RLBrain({
        faction, policyJSON: policy, deterministic: false, policySeed: 99, recordTrajectory: false,
      });
      BRAIN_REGISTRY['test-rl'] = makeBrain;
      const seed = 4_920_001;
      let last: { wave: number; lives: number; gold: number; towers: string[] } | null = null;
      const trained = await runMatch(
        { faction, difficulty: 'hard', mapId, brainId: 'test-rl', matchMode: 'standard', waveCount: 10, seed },
        makeBrain(),
        { onFrame: f => { last = { wave: f.wave, lives: Math.max(0, f.lives), gold: f.gold, towers: f.towers.map(t => `${t.typeId}@${t.level}:${t.col},${t.row}`) }; } },
      );
      const live = playLive(faction, mapId, seed, 10, 'test-rl');
      delete BRAIN_REGISTRY['test-rl'];

      expect(trained.error).toBeUndefined();
      expect(live.towers.length).toBeGreaterThan(3);
      expect({ wave: live.wave, lives: live.lives, kills: live.kills })
        .toEqual({ wave: trained.waveReached, lives: trained.livesRemaining, kills: trained.creepsKilled });
      if (trained.outcome === 'win') expect(live).toMatchObject({ gold: last!.gold, towers: last!.towers });
      expect(live.published).toBe(live.towers.length);
    }, 120_000);

  it('adds bought sends to the next wave, once', () => {
    const spawned = (sends: boolean) => {
      const { board, waves } = makeBoard('nature', 'plains', 5);
      const seen = new Set<unknown>();
      const perWave: number[] = [];
      for (const n of [1, 2]) {
        if (sends && n === 1) board.sim.sendMgr.queueSend(SEND_OPTIONS.find(o => o.id === 'send_armored')!);
        board.sim.lives = 9999;
        board.startWave(waves[n - 1], n);
        const before = seen.size;
        while (board.isWaveActive()) { board.update(32); for (const c of board.creeps) seen.add(c); }
        perWave.push(seen.size - before);
      }
      return perWave;
    };
    const [without, withSend] = [spawned(false), spawned(true)];
    expect(withSend[0] - without[0]).toBe(2);
    expect(withSend[1]).toBe(without[1]);
  });

  it('refuses a tower that would seal the path, and lets mobile units fight', () => {
    const { board, waves } = makeBoard('aliens', 'plains', 5);
    const { sim } = board;
    const swarmling = getTowerType('alien_swarmling');
    const spot = sim.allPaths[0]![Math.floor(sim.allPaths[0]!.length / 2)];
    for (let i = 0; i < 12; i++) expect(board.place(spot.col, spot.row, swarmling).ok).toBe(true);
    board.startWave(waves[0], 1);
    while (board.isWaveActive()) board.update(32);
    expect(sim.stats.stats.creepsKilled).toBeGreaterThan(0);

    const wall = getTowerType('alien_spitter');
    for (const { col, row } of sim.candidateCells()) board.place(col, row, wall);
    expect(sim.allPaths.every(p => p !== null)).toBe(true);
  });

  it('caps the work done after a long hitch', () => {
    const { board, waves } = makeBoard('nature', 'plains', 5);
    board.startWave(waves[0], 1);
    board.update(60_000);
    expect(board.sim.simTime).toBeLessThanOrEqual(16 * 32);
  });
});
