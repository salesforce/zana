/**
 * Built-Electron: with "Keep finished CLI agents on the board" on, the board's
 * single-card Close with follow-up stops the process but leaves the card listed
 * (finished). With the setting off the same click removes it (salesforce/zana#852).
 */
import { test, expect } from './fixtures/app.js';
import { makeFakeAgentBinary } from './sdk/harness.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test.use({ e2e: true, initialConfig: { agentsBoardView: 'board' } });
test.setTimeout(120_000);

for (const keep of [true, false]) {
  test(`board Close with follow-up ${keep ? 'keeps' : 'removes'} the card (setting ${keep ? 'on' : 'off'})`, async ({ app }) => {
    const { window } = app;
    const agent = makeFakeAgentBinary({ profile: 'claude', sequence: 'blocked-hold', workingTitle: 'Board close probe' });
    const projectDir = mkdtempSync(join(tmpdir(), 'zcc-board-close-'));
    const title = `Board Close ${keep ? 'On' : 'Off'}`;
    const projectId = await window.evaluate(async (path) => {
      const res = await window.cc.projects.add(path);
      return ((res && 'ok' in res ? (res as { value: { id: string } }).value : res) as { id: string }).id;
    }, projectDir);
    let sessionId: string | null = null;
    try {
      await window.evaluate(([bin, on]) => window.cc.config.set({ claudeBinary: bin as string, cliFriendlyModeEnabled: on as boolean }), [agent.path, keep]);
      sessionId = await window.evaluate(async (args) => {
        const { pid, t } = args as { pid: string; t: string };
        const res = await window.cc.terminals.create({ projectId: pid, profile: 'claude', cols: 80, rows: 24, title: t });
        return ((res && 'ok' in res ? (res as { value: { id: string } }).value : res) as { id: string }).id;
      }, { pid: projectId, t: title });
      await expect.poll(() => window.evaluate(async (sid) => {
        const pairs = (await window.cc.terminals.agentStatusSnapshot()) as Array<[string, string]>;
        return pairs.find(([id]) => id === sid)?.[1] ?? null;
      }, sessionId), { timeout: 30_000 }).toBe('blocked');

      // Hydrate the IPC-created Project and terminal from main before using the board.
      await window.reload();
      await window.getByTestId('nav-agents').click();
      const card = window.locator('.agent-card').filter({ hasText: title });
      await expect(card).toBeVisible({ timeout: 15_000 });
      await card.first().click({ button: 'right' });
      window.once('dialog', (d) => void d.accept());
      await window.locator('.tab-context-menu').getByRole('button', { name: /Close with follow-up/ }).click();

      await expect.poll(() => window.evaluate(async (args) => {
        const { pid, sid } = args as { pid: string; sid: string };
        const list = (await window.cc.terminals.list(pid)) as Array<{ id: string; status?: string }>;
        return list.some((s) => s.id === sid && s.status !== 'exited');
      }, { pid: projectId, sid: sessionId }), { timeout: 20_000 }).toBe(false);

      if (keep) await expect(window.locator('[data-board-column="done"]').locator('.agent-card').filter({ hasText: title })).toHaveCount(1, { timeout: 10_000 });
      if (keep) {
        // Opening the kept card continues it (a new live session in the same Project), as a Modern thread does.
        await window.locator('[data-board-column="done"] .agent-card').filter({ hasText: title }).first().click();
        await expect.poll(() => window.evaluate(async (pid) => {
          const list = (await window.cc.terminals.list(pid)) as Array<{ status?: string }>;
          return list.filter((s) => s.status !== 'exited').length;
        }, projectId), { timeout: 20_000 }).toBeGreaterThan(0);
      }
      else await expect(card).toHaveCount(0, { timeout: 10_000 });
    } finally {
      await window.evaluate(async (args) => {
        const { pid, sid } = args as { pid: string; sid: string | null };
        try { if (sid) await window.cc.terminals.close(sid); } catch { /* closed */ }
        try { await window.cc.projects.remove(pid); } catch { /* best-effort */ }
      }, { pid: projectId, sid: sessionId });
      agent.cleanup();
      rmSync(projectDir, { recursive: true, force: true });
    }
  });
}
