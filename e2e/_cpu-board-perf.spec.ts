/**
 * Frame cost of the CPU opponent's real board (`CpuBoard`), with the
 * browser's CPU slowed to stand in for a phone. Not a pass/fail check:
 *   npx playwright test e2e/_cpu-board-perf.spec.ts --project=mobile
 * THROTTLE=6 (default) is roughly a mid-range phone. BOT and WAVES pick the
 * CPU's lobby button and how far to play. Ends with two screenshots of the
 * opponent's board, a second apart, in e2e/_screenshots/.
 */
import { test } from './fixtures';

test('CPU board frame cost', async ({ page, gotoFresh }) => {
  test.skip(!!process.env.CI, 'a 5-minute measurement with nothing to pass or fail');
  test.setTimeout(400_000);
  await gotoFresh();
  await page.evaluate(() => window.__td_test?.showScreen('lobby'));
  await page.getByRole('button', { name: 'VS CPU' }).click();
  await page.getByRole('button', { name: process.env.BOT ?? 'RL Nature', exact: true }).click();
  const scrim = page.locator('.tutorial-scrim');
  await scrim.first().waitFor({ state: 'visible', timeout: 3_000 }).catch(() => {});
  if (await scrim.count() > 0) {
    await page.getByRole('button', { name: /skip|got it|continue|next/i }).first().click({ force: true }).catch(() => {});
    await page.keyboard.press('Escape');
    await scrim.first().waitFor({ state: 'detached', timeout: 8_000 }).catch(() => {});
  }
  await page.getByText('Arcane', { exact: true }).first().click();
  for (let i = 0; i < 20; i++) {
    if (await page.evaluate(() => window.__td_test?.isGameSceneActive() ?? false)) break;
    for (const name of [/^skip$/i, /no modifier/i, /^start/i, /continue/i]) {
      const b = page.getByRole('button', { name }).first();
      if (await b.isVisible().catch(() => false)) { await b.click({ force: true }).catch(() => {}); break; }
    }
    await page.waitForTimeout(700);
  }
  await page.evaluate(() => window.dispatchEvent(new Event('loading-screen-continue')));
  await page.waitForTimeout(1_000);

  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: Number(process.env.THROTTLE ?? 6) });

  // Play on with the human kept alive; time the board and the bot apart
  // from the rest of the frame.
  const rows = await page.evaluate(async (waves) => {
    const scene = window.__td_test!.getGameScene() as any;
    const cost = { board: [] as number[], bot: [] as number[] };
    const wrap = (obj: any, key: string, into: number[]) => {
      const f = obj[key].bind(obj);
      obj[key] = (...a: unknown[]) => { const t = performance.now(); const r = f(...a); into.push(performance.now() - t); return r; };
    };
    wrap(scene.cpuBoard, 'update', cost.board);
    wrap(scene.cpuOpponentAI, 'tick', cost.bot);
    const out: string[] = [];
    const q = (a: number[], p: number) => a.length ? [...a].sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(a.length * p))].toFixed(1) : '-';
    const end = performance.now() + 300_000;
    let wave = scene.currentWave, creeps = 0;
    scene.gameSpeed = 4;
    while (performance.now() < end && scene.currentWave < waves && scene.scene.isActive()) {
      await new Promise(r => setTimeout(r, 100));
      scene.lives = 20;
      creeps = Math.max(creeps, scene.cpuBoard?.creeps.length ?? 0);
      if (scene.versus?.waveTimerActive && scene.versus.opponentReady) scene.versus.voteReady();
      if (scene.currentWave !== wave) {
        out.push(`w${wave} towers=${scene.versus?.opponentTowers.length} creeps<=${creeps} lives=${scene.versus?.opponentLives} | board p50=${q(cost.board, .5)} p99=${q(cost.board, .99)} | bot p50=${q(cost.bot, .5)} max=${q(cost.bot, 1)}`);
        cost.board.length = cost.bot.length = 0; creeps = 0; wave = scene.currentWave;
      }
    }
    scene.gameSpeed = 1;
    scene.setViewingOpponent(true);
    return out;
  }, Number(process.env.WAVES ?? 20));
  console.log(rows.join('\n'));
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
  for (const n of [1, 2]) {
    await page.waitForTimeout(n === 1 ? 4_000 : 1_000);
    await page.screenshot({ path: `e2e/_screenshots/cpu-board-${n}.png` });
  }
});
