/**
 * VS CPU with the schema-2 RL policies (see rlPolicyFiles).
 * Guards the live path: the lobby fetches the s2 file (not the legacy
 * multimap one), the CPU opponent is handed a schema-2 policy, and the
 * bot actually builds towers without throwing.
 */
import { readFileSync } from 'node:fs';
import { test, expect } from './fixtures';
import { rlPolicyFiles } from '../src/systems/bots/rlPolicyFiles';

for (const [faction, label] of [['arcane', 'RL Arcane'], ['mechanical', 'RL Mechanical'], ['harmonic', 'RL Harmonic'], ['infernal', 'RL Infernal'], ['aliens', 'RL Spawn Aliens'], ['military', 'RL Military'], ['cypherpunk', 'RL Cypherpunk'], ['void', 'RL Void'], ['nature', 'RL Nature'], ['celestial', 'RL Celestial'], ['psionic', 'RL Psionic']] as const) {
  test(`VS CPU ${label} plays the schema-2 policy`, async ({ page, gotoFresh }) => {
    test.setTimeout(120_000);
    const errors: string[] = [];
    page.on('pageerror', e => errors.push(e.message));
    const fetched: string[] = [];
    page.on('request', r => { if (r.url().includes('/rl-policies/')) fetched.push(r.url()); });

    await gotoFresh();
    await page.evaluate(() => window.__td_test?.showScreen('lobby'));
    await page.getByRole('button', { name: 'VS CPU' }).click();
    await page.getByRole('button', { name: label, exact: true }).click();
    const scrim = page.locator('.tutorial-scrim');
    await scrim.first().waitFor({ state: 'visible', timeout: 3_000 }).catch(() => {});
    if (await scrim.count() > 0 && await scrim.first().isVisible()) {
      const skip = page.getByRole('button', { name: /skip|got it|continue|next/i }).first();
      if (await skip.count() > 0) await skip.click({ force: true }).catch(() => {});
      await page.keyboard.press('Escape');
      await scrim.first().waitFor({ state: 'detached', timeout: 8_000 }).catch(() => {});
    }
    await page.getByText('Arcane', { exact: true }).first().click();
    // Walk through whatever pre-match screens appear (faction tutorial,
    // modifier pick, ...) until the match is running.
    for (let i = 0; i < 20; i++) {
      if (await page.evaluate(() => window.__td_test?.isGameSceneActive() ?? false)) break;
      for (const name of [/^skip$/i, /no modifier/i, /^start/i, /continue/i]) {
        const b = page.getByRole('button', { name }).first();
        if (await b.isVisible().catch(() => false)) { await b.click({ force: true }).catch(() => {}); break; }
      }
      await page.waitForTimeout(700);
    }
    await page.evaluate(() => window.dispatchEvent(new Event('loading-screen-continue')));

    await expect.poll(
      async () => (await page.evaluate(() => window.__td_test?.getCpuOpponentStatus() ?? null))?.towers ?? 0,
      { timeout: 60_000 },
    ).toBeGreaterThan(0);
    const status = await page.evaluate(() => window.__td_test?.getCpuOpponentStatus() ?? null);
    // Builds at full speed (not one move per 4s), then votes ready, so the
    // player can start wave 1 at once instead of waiting out the 60s.
    await expect.poll(
      async () => (await page.evaluate(() => window.__td_test?.getCpuOpponentStatus() ?? null))?.ready ?? false,
      { timeout: 8_000 },
    ).toBe(true);
    await page.keyboard.press('Space');
    await expect.poll(
      async () => (await page.evaluate(() => window.__td_test?.getCpuOpponentStatus() ?? null))?.wave ?? 0,
      { timeout: 8_000 },
    ).toBe(1);
    expect(status?.brainId).toBe(`rl-${faction}`);
    // The bot really playing, not just what the lobby recorded: this test
    // picks its own faction while the policy is still loading.
    expect(status?.runningBrain).toBe(`RL-${faction}`);
    expect(status?.policySchema).toBe(2);
    // The live CPU feeds the state size the shipped file declares; for
    // state v2+ the per-tower value block must be populated from the live
    // CPU board, not left at zero.
    const stateDim: number = JSON.parse(readFileSync(`public/rl-policies/${rlPolicyFiles(faction)[0]}`, 'utf8')).state_dim;
    if (stateDim > 441) {
      await expect.poll(
        async () => (await page.evaluate(() => window.__td_test?.getCpuOpponentStatus() ?? null))?.towerValueSum ?? 0,
        { timeout: 60_000 },
      ).toBeGreaterThan(0);
    }
    const st2 = await page.evaluate(() => window.__td_test?.getCpuOpponentStatus() ?? null);
    expect(st2?.stateDim).toBe(stateDim);
    expect(fetched.some(u => u.endsWith(rlPolicyFiles(faction)[0]))).toBe(true);
    expect(errors).toEqual([]);
  });
}
