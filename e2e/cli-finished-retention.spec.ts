/**
 * Issue #854 — retention of finished (Done) CLI agent cards.
 *
 * Policy lives in AppConfig.cliFinishedRetention {maxCount, maxAgeDays?}. Main trims kept ledger entries in
 * `<userData>/restore-capabilities.json` (on close, on config change, at startup and on a sweep); the
 * renderer trims the board to match. Built-Electron, two boots per case: finish agents with "Close agent"
 * (the keepFinished path), stop, optionally back-date the ledger, relaunch and read the board and ledger.
 */
import { test, expect, launchApp, dismissConsentOverlays, type AppHandle } from './fixtures/app.js';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test.setTimeout(180_000);

const STUB = String.raw`
const args = process.argv.slice(2);
if (args.includes('--version')) { console.log('2.1.296 (Claude Code)'); process.exit(0); }
if (args.includes('--print')) { console.log('Probe'); process.exit(0); }
console.log('retention stub ready');
process.stdin.resume();
setInterval(() => {}, 1000);
`;

const DAY_MS = 86_400_000;

type LedgerEntry = { id: string; sessionId?: string; sessionTitle?: string; exitedAt?: number; kept?: boolean };

async function stop(handle: AppHandle): Promise<void> {
  let closed = false;
  await Promise.race([
    handle.electron.close().then(() => { closed = true; }).catch(() => { closed = true; }),
    new Promise<void>((resolve) => setTimeout(resolve, 10_000))
  ]);
  if (!closed) {
    try { handle.electron.process()?.kill('SIGKILL'); } catch { /* already gone */ }
  }
}

function ledgerPath(home: string): string {
  return join(home, 'electron-user-data', 'restore-capabilities.json');
}

function readLedger(home: string): LedgerEntry[] {
  try {
    return JSON.parse(readFileSync(ledgerPath(home), 'utf8')).entries ?? [];
  } catch {
    return [];
  }
}

function keptTitles(home: string): string[] {
  return readLedger(home).filter((e) => e.kept === true).map((e) => e.sessionTitle ?? '').sort();
}

interface Ctx {
  home: string;
  stubDir: string;
  projectDir: string;
  projectId: string;
  app: AppHandle;
}

/** First boot: stub CLI, Keep-finished on, the given policy set through window.cc.config.set. */
async function boot(home: string, policy: Record<string, unknown> | undefined): Promise<Ctx> {
  const stubDir = mkdtempSync(join(tmpdir(), 'zcc-retention-'));
  const claude = join(stubDir, 'claude-stub.cjs');
  writeFileSync(claude, `#!${process.execPath}\n${STUB}`, { mode: 0o755 });
  const app = await launchApp(home, {
    e2e: true,
    initialConfig: {
      sponsorPromptDismissed: true,
      claudeBinary: claude,
      autoRenameTabs: false,
      agentsBoardView: 'board',
      cliFriendlyModeEnabled: true,
      tmuxScope: 'off'
    }
  });
  app.window.on('dialog', (dialog) => void dialog.accept());
  await dismissConsentOverlays(app.window);
  const projectDir = realpathSync(mkdtempSync(join(tmpdir(), 'zcc-retention-project-')));
  const projectId = await app.window.evaluate(async (path) => {
    const result = await window.cc.projects.add(path);
    if (!result.ok) throw new Error(result.message);
    return result.value.id as string;
  }, projectDir);
  if (policy) {
    await app.window.evaluate((p) => window.cc.config.set({ cliFinishedRetention: p } as never), policy);
  }
  return { home, stubDir, projectDir, projectId, app };
}

async function createAgent(c: Ctx, title: string): Promise<string> {
  return c.app.window.evaluate(
    async ({ projectId, title }) => {
      const result = await window.cc.terminals.create({ projectId, profile: 'claude', cols: 100, rows: 32, title });
      if (!result.ok) throw new Error(result.message);
      return result.value.id as string;
    },
    { projectId: c.projectId, title }
  );
}

async function openBoard(c: Ctx): Promise<void> {
  await c.app.window.reload();
  await c.app.window.getByTestId('nav-agents').click();
}

/** The agent tab close ("Close agent" sends keepFinished), then back to the board. */
async function closeAgent(c: Ctx, id: string, title: string): Promise<void> {
  const win = c.app.window;
  await win.evaluate((to) => {
    history.pushState({}, '', to);
    dispatchEvent(new PopStateEvent('popstate'));
  }, `/sessions/${id}`);
  const bar = win.getByTestId('application-tabs');
  const tab = bar.getByRole('tab', { name: new RegExp(title) });
  await expect(tab).toBeVisible();
  await tab.click({ button: 'right' });
  await win.getByRole('menuitem', { name: 'Close agent', exact: true }).click();
  await expect(bar.getByRole('tab', { name: new RegExp(title) })).toHaveCount(0);
  await win.locator('.nav-item').filter({ hasText: 'Agents' }).first().click();
}

/** Finish agents one after another so each has a distinct, increasing exitedAt. */
async function finishAgents(c: Ctx, titles: string[]): Promise<void> {
  const ids = new Map<string, string>();
  for (const title of titles) ids.set(title, await createAgent(c, title));
  await openBoard(c);
  for (const title of titles) {
    await expect(c.app.window.locator('.agent-card').filter({ hasText: title })).toHaveCount(1);
  }
  for (const title of titles) {
    await closeAgent(c, ids.get(title)!, title);
    // maxCount 0 keeps nothing, so only wait for the ledger entry when the policy can keep it.
    await c.app.window.waitForTimeout(150);
  }
}

async function relaunch(c: Ctx): Promise<AppHandle> {
  const next = await launchApp(c.home, { e2e: true, initialConfig: { sponsorPromptDismissed: true, agentsBoardView: 'board' } });
  await dismissConsentOverlays(next.window);
  c.app = next;
  return next;
}

async function openAgents(app: AppHandle): Promise<void> {
  await app.window.getByTestId('nav-agents').click();
}

function doneCards(app: AppHandle) {
  return app.window.locator('[data-board-column="done"] .agent-card');
}

async function doneTitles(app: AppHandle): Promise<string[]> {
  await app.window.getByTestId('nav-agents').click();
  // Let hydrate and the startup trim settle before reading the column.
  await app.window.waitForTimeout(2_000);
  const texts = await doneCards(app).allInnerTexts();
  return texts.map((t) => t.trim());
}

async function cleanup(c: Ctx): Promise<void> {
  await stop(c.app);
  rmSync(c.stubDir, { recursive: true, force: true });
  rmSync(c.projectDir, { recursive: true, force: true });
}

test.describe('finished CLI card retention (#854)', () => {
  test('maxCount 2: three finished agents leave only the two newest Done cards after relaunch', async ({ home }) => {
    const c = await boot(home, { maxCount: 2 });
    try {
      await finishAgents(c, ['Ret Alpha', 'Ret Bravo', 'Ret Charlie']);
      await stop(c.app);
      expect(keptTitles(home)).toEqual(['Ret Bravo', 'Ret Charlie']);

      const next = await relaunch(c);
      const kept = await next.window.evaluate(() => window.cc.terminals.listKeptFinishedSessions());
      expect(kept.map((row) => row.title).sort()).toEqual(['Ret Bravo', 'Ret Charlie']);
      await openAgents(next);
      await expect(doneCards(next)).toHaveCount(2, { timeout: 15_000 });
      const board = (await doneTitles(next)).join('\n');
      expect(board).toContain('Ret Bravo');
      expect(board).toContain('Ret Charlie');
      expect(board).not.toContain('Ret Alpha');
      expect(keptTitles(home)).toEqual(['Ret Bravo', 'Ret Charlie']);
    } finally {
      await cleanup(c);
    }
  });

  test('the policy survives a restart', async ({ home }) => {
    const c = await boot(home, { maxCount: 3, maxAgeDays: 30 });
    try {
      await stop(c.app);
      const next = await relaunch(c);
      const config = await next.window.evaluate(() => window.cc.config.get());
      expect((config as { cliFinishedRetention?: unknown }).cliFinishedRetention).toEqual({ maxCount: 3, maxAgeDays: 30 });
    } finally {
      await cleanup(c);
    }
  });

  test('a card older than maxAgeDays is gone after relaunch; a fresh one stays', async ({ home }) => {
    const c = await boot(home, { maxCount: 10, maxAgeDays: 1 });
    try {
      await finishAgents(c, ['Ret Old', 'Ret Fresh']);
      await stop(c.app);
      expect(keptTitles(home)).toEqual(['Ret Fresh', 'Ret Old']);

      // Back-date one ledger entry past the age limit while the app is stopped.
      const entries = readLedger(home);
      const old = entries.find((e) => e.sessionTitle === 'Ret Old');
      expect(old?.exitedAt).toEqual(expect.any(Number));
      old!.exitedAt = Date.now() - 3 * DAY_MS;
      writeFileSync(ledgerPath(home), JSON.stringify({ version: 1, entries }));

      const next = await relaunch(c);
      await expect.poll(() => keptTitles(home), { timeout: 15_000 }).toEqual(['Ret Fresh']);
      const kept = await next.window.evaluate(() => window.cc.terminals.listKeptFinishedSessions());
      expect(kept.map((row) => row.title)).toEqual(['Ret Fresh']);
      await openAgents(next);
      await expect(doneCards(next)).toHaveCount(1, { timeout: 15_000 });
      const board = (await doneTitles(next)).join('\n');
      expect(board).toContain('Ret Fresh');
      expect(board).not.toContain('Ret Old');
    } finally {
      await cleanup(c);
    }
  });

  test('maxCount 0 keeps no finished cards', async ({ home }) => {
    const c = await boot(home, { maxCount: 0 });
    try {
      await finishAgents(c, ['Ret Zero']);
      await expect(doneCards(c.app)).toHaveCount(0, { timeout: 10_000 });
      await stop(c.app);
      expect(keptTitles(home)).toEqual([]);

      const next = await relaunch(c);
      const kept = await next.window.evaluate(() => window.cc.terminals.listKeptFinishedSessions());
      expect(kept).toEqual([]);
      await openAgents(next);
      await expect(doneCards(next)).toHaveCount(0);
      expect(await doneTitles(next)).toEqual([]);
    } finally {
      await cleanup(c);
    }
  });
});
