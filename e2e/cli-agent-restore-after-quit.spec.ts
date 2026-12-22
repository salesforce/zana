/**
 * Issue #855 — CLI agents open at quit are relaunched on the same conversations at the next start.
 *
 * Two-boot, built Electron, real restore ledger. A stub Claude binary appends its argv to a log file,
 * so a relaunch is asserted by `--resume <id>` in the second boot's launch lines. The conversation id
 * reaches the ledger naturally: the agent is created pinned with `extraArgs: ['--resume', id]`
 * (`capabilityConversationKey` reads it from the stored request).
 */
import { test, expect, launchApp, dismissConsentOverlays, type AppHandle } from './fixtures/app.js';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { isolateTmuxEnvironment, cleanupTmuxEnvironment } from './fixtures/tmux-isolation.js';
import { stubNativeDialogs } from './sdk/native-dialog.js';

test.setTimeout(240_000);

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

const STUB = (logFile: string) => String.raw`
const { appendFileSync } = require('node:fs');
const args = process.argv.slice(2);
if (args.includes('--version')) { console.log('2.1.296 (Claude Code)'); process.exit(0); }
if (args.includes('--print')) { console.log('Probe'); process.exit(0); }
appendFileSync(${JSON.stringify(logFile)}, JSON.stringify({ cwd: process.cwd(), args }) + '\n');
console.log('restore stub ready');
process.stdin.resume();
setInterval(() => {}, 1000);
`;

interface Fixture {
  dirs: string[];
  logFile: string;
  config: Record<string, unknown>;
  launches: () => Array<{ cwd: string; args: string[] }>;
  resumeLaunches: (id: string) => number;
}

function fixture(tmuxScope: 'off' | 'all'): Fixture {
  const dir = mkdtempSync(join(tmpdir(), 'zcc-restore-quit-'));
  const logFile = join(dir, 'argv.log');
  const claude = join(dir, 'claude-stub.cjs');
  writeFileSync(claude, `#!${process.execPath}\n${STUB(logFile)}`, { mode: 0o755 });
  const launches = () =>
    existsSync(logFile)
      ? readFileSync(logFile, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line) as { cwd: string; args: string[] })
        // Model-list probes run in the app's thread-storage; only agent launches count.
        .filter((launch) => !launch.cwd.includes('thread-storage'))
      : [];
  return {
    dirs: [dir],
    logFile,
    launches,
    resumeLaunches: (id) => launches().filter((l) => l.args.join(' ').includes(`--resume ${id}`)).length,
    config: {
      sponsorPromptDismissed: true,
      claudeBinary: claude,
      autoRenameTabs: false,
      agentsBoardView: 'board',
      cliFriendlyModeEnabled: true,
      confirmQuitOnLiveSessions: true,
      tmuxScope
    }
  };
}

async function addProject(app: AppHandle, prefix: string, f: Fixture): Promise<{ id: string; dir: string }> {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  f.dirs.push(dir);
  const id = await app.window.evaluate(async (path) => {
    const result = await window.cc.projects.add(path);
    if (!result.ok) throw new Error(result.message);
    return result.value.id as string;
  }, dir);
  return { id, dir };
}

async function createAgent(
  app: AppHandle,
  req: { projectId: string; title: string; conversation?: string; cwd?: string }
): Promise<string> {
  return app.window.evaluate(async (r) => {
    const result = await window.cc.terminals.create({
      projectId: r.projectId,
      profile: 'claude',
      cols: 100,
      rows: 32,
      title: r.title,
      cwd: r.cwd,
      extraArgs: r.conversation ? ['--resume', r.conversation] : undefined
    });
    if (!result.ok) throw new Error(result.message);
    return result.value.id as string;
  }, req);
}

async function quit(app: AppHandle): Promise<void> {
  await stubNativeDialogs(app.electron, [0]);
  const closed = app.electron.waitForEvent('close');
  await app.electron.evaluate(({ app: electronApp }) => electronApp.quit());
  await closed;
}

// The first launch persists tutorial dismissal. On restart the fixture's
// extra reload can interrupt the renderer between two sequential restores.
// Main deliberately issues the candidate list only once per process.
const boot = (home: string, f: Fixture, phase: 'first' | 'restart') =>
  launchApp(home, { e2e: true, initialConfig: f.config, tutorialDiscovery: phase === 'restart' });

/** Records every chip/banner appearance in the renderer so the transient restore UI can be asserted. */
async function watchRestoreUi(app: AppHandle): Promise<void> {
  await app.window.evaluate(() => {
    const seen = { chip: false, banner: false };
    (window as unknown as { __restoreSeen: typeof seen }).__restoreSeen = seen;
    const scan = () => {
      if (document.querySelector('[data-testid="restore-chip"]')) seen.chip = true;
      if (document.querySelector('[data-testid="restore-banner"]')) seen.banner = true;
    };
    scan();
    new MutationObserver(scan).observe(document.documentElement, { childList: true, subtree: true });
  });
}

const restoreSeen = (app: AppHandle) =>
  app.window.evaluate(() => (window as unknown as { __restoreSeen: { chip: boolean; banner: boolean } }).__restoreSeen);

const liveTitles = (app: AppHandle, projectId: string) =>
  app.window.evaluate(async (pid) => (await window.cc.terminals.list(pid)).filter((s) => s.status !== 'exited').map((s) => s.title), projectId);

function tmuxAlive(home: string, id: string): boolean {
  try {
    execFileSync('tmux', ['has-session', '-t', `cc-${id}`], { stdio: 'ignore', env: isolateTmuxEnvironment(home, process.env) });
    return true;
  } catch {
    return false;
  }
}

async function openBoard(app: AppHandle): Promise<void> {
  await app.window.locator('.nav-item').filter({ hasText: 'Agents' }).first().click();
}

test.describe('open CLI agents come back after quit (#855)', () => {
  test('two agents in two projects relaunch on the same conversations without Done duplicates', async ({ home }) => {
    const f = fixture('off');
    const convA = randomUUID();
    const convB = randomUUID();
    let first: AppHandle | undefined;
    let second: AppHandle | undefined;
    try {
      first = await boot(home, f, 'first');
      first.window.on('dialog', (d) => void d.accept());
      await dismissConsentOverlays(first.window);
      const projA = await addProject(first, 'zcc-restore-a-', f);
      const projB = await addProject(first, 'zcc-restore-b-', f);
      await createAgent(first, { projectId: projA.id, title: 'Restore Alpha', conversation: convA });
      await createAgent(first, { projectId: projB.id, title: 'Restore Beta', conversation: convB });
      await expect.poll(() => f.launches().length).toBe(2);
      await quit(first);
      first = undefined;

      second = await boot(home, f, 'restart');
      await watchRestoreUi(second);
      const selectedBefore = await second.window.evaluate(() => location.pathname);
      await expect.poll(() => [f.resumeLaunches(convA), f.resumeLaunches(convB)], { timeout: 45_000 }).toEqual([2, 2]);
      await expect.poll(() => liveTitles(second!, projA.id), { timeout: 30_000 }).toEqual(['Restore Alpha']);
      await expect.poll(() => liveTitles(second!, projB.id)).toEqual(['Restore Beta']);

      await openBoard(second);
      const banner = second.window.getByTestId('restore-banner');
      await expect(banner).toHaveAttribute('data-phase', 'done', { timeout: 30_000 });
      await expect(second.window.getByTestId('restore-chip')).toHaveCount(0);
      const seen = await restoreSeen(second);
      expect(seen.chip || seen.banner, 'restore UI showed during the run').toBe(true);

      // One card per conversation: the Done card was swapped for the live session.
      for (const title of ['Restore Alpha', 'Restore Beta']) {
        await expect(second.window.locator('.agent-card').filter({ hasText: title })).toHaveCount(1);
      }
      await expect(second.window.locator('[data-board-column="done"] .agent-card').filter({ hasText: 'Restore' })).toHaveCount(0);
      // The relaunch never navigated the user.
      expect(selectedBefore).not.toMatch(/\/sessions\//);
    } finally {
      if (first) await stop(first);
      if (second) await stop(second);
      for (const dir of f.dirs) rmSync(dir, { recursive: true, force: true });
    }
  });

  test('an agent whose working folder is gone stays Done with a reason while the other restores', async ({ home }) => {
    const f = fixture('off');
    const convOk = randomUUID();
    const convGone = randomUUID();
    let first: AppHandle | undefined;
    let second: AppHandle | undefined;
    try {
      first = await boot(home, f, 'first');
      first.window.on('dialog', (d) => void d.accept());
      await dismissConsentOverlays(first.window);
      const proj = await addProject(first, 'zcc-restore-gone-', f);
      const goneDir = join(proj.dir, 'will-vanish');
      mkdirSync(goneDir);
      await createAgent(first, { projectId: proj.id, title: 'Restore Fine', conversation: convOk });
      await createAgent(first, { projectId: proj.id, title: 'Restore Vanished', conversation: convGone, cwd: goneDir });
      await expect.poll(() => f.launches().length).toBe(2);
      await quit(first);
      first = undefined;
      rmSync(goneDir, { recursive: true, force: true });

      second = await boot(home, f, 'restart');
      await expect.poll(() => f.resumeLaunches(convOk), { timeout: 45_000 }).toBe(2);
      await expect.poll(() => liveTitles(second!, proj.id), { timeout: 30_000 }).toEqual(['Restore Fine']);
      expect(f.resumeLaunches(convGone)).toBe(1);

      await openBoard(second);
      await expect(second.window.getByTestId('restore-banner')).toHaveAttribute('data-phase', 'done', { timeout: 30_000 });
      const doneCard = second.window.locator('[data-board-column="done"] .agent-card').filter({ hasText: 'Restore Vanished' });
      await expect(doneCard).toHaveCount(1);
      await expect(doneCard).toContainText(/folder/i);
      await expect(second.window.locator('[data-board-column="done"] .agent-card').filter({ hasText: 'Restore Fine' })).toHaveCount(0);
    } finally {
      if (first) await stop(first);
      if (second) await stop(second);
      for (const dir of f.dirs) rmSync(dir, { recursive: true, force: true });
    }
  });

  test('an agent without a saved conversation stays Done', async ({ home }) => {
    const f = fixture('off');
    const conv = randomUUID();
    let first: AppHandle | undefined;
    let second: AppHandle | undefined;
    try {
      first = await boot(home, f, 'first');
      first.window.on('dialog', (d) => void d.accept());
      await dismissConsentOverlays(first.window);
      const proj = await addProject(first, 'zcc-restore-noid-', f);
      await createAgent(first, { projectId: proj.id, title: 'Restore Pinned', conversation: conv });
      await createAgent(first, { projectId: proj.id, title: 'Restore NoId' });
      await expect.poll(() => f.launches().length).toBe(2);
      await quit(first);
      first = undefined;
      // Claude launches mint their own conversation id into the ledger request, so an agent with no id
      // is made by stripping it from the ledger (what a harness that never reports one leaves behind).
      const ledgerFile = join(home, 'electron-user-data', 'restore-capabilities.json');
      const ledger = JSON.parse(readFileSync(ledgerFile, 'utf8')) as { entries: Array<{ sessionTitle?: string; request: Record<string, unknown> }> };
      const target = ledger.entries.find((entry) => entry.sessionTitle === 'Restore NoId');
      expect(target, 'ledger entry for the agent without an id').toBeTruthy();
      delete target!.request.resumeSessionId;
      target!.request.extraArgs = [];
      writeFileSync(ledgerFile, JSON.stringify(ledger));

      second = await boot(home, f, 'restart');
      await expect.poll(() => f.resumeLaunches(conv), { timeout: 45_000 }).toBe(2);
      await openBoard(second);
      await expect(second.window.getByTestId('restore-banner')).toHaveAttribute('data-phase', 'done', { timeout: 30_000 });
      const done = second.window.locator('[data-board-column="done"] .agent-card').filter({ hasText: 'Restore NoId' });
      await expect(done).toHaveCount(1);
      expect(await liveTitles(second, proj.id)).toEqual(['Restore Pinned']);
      // Exactly one more launch (the pinned agent); nothing was started for the agent with no id.
      expect(f.launches()).toHaveLength(3);
    } finally {
      if (first) await stop(first);
      if (second) await stop(second);
      for (const dir of f.dirs) rmSync(dir, { recursive: true, force: true });
    }
  });

  test('tmuxScope all: a tmux survivor reattaches and is not relaunched', async ({ home }) => {
    test.skip(process.platform === 'win32', 'tmux is not available on Windows');
    const f = fixture('all');
    const conv = randomUUID();
    let first: AppHandle | undefined;
    let second: AppHandle | undefined;
    try {
      first = await boot(home, f, 'first');
      first.window.on('dialog', (d) => void d.accept());
      await dismissConsentOverlays(first.window);
      const proj = await addProject(first, 'zcc-restore-tmux-', f);
      const id = await createAgent(first, { projectId: proj.id, title: 'Restore Survivor', conversation: conv });
      await expect.poll(() => tmuxAlive(home, id), { timeout: 15_000 }).toBe(true);
      await expect.poll(() => f.launches().length).toBe(1);
      await quit(first);
      first = undefined;
      expect(tmuxAlive(home, id), 'tmux session survives the quit').toBe(true);

      second = await boot(home, f, 'restart');
      await expect.poll(() => liveTitles(second!, proj.id), { timeout: 30_000 }).toEqual(['Restore Survivor']);
      await second.window.waitForTimeout(3_000);
      expect(f.launches()).toHaveLength(1);
      expect(await liveTitles(second, proj.id)).toEqual(['Restore Survivor']);
    } finally {
      if (first) await stop(first);
      if (second) await stop(second);
      await cleanupTmuxEnvironment(home);
      for (const dir of f.dirs) rmSync(dir, { recursive: true, force: true });
    }
  });
});
