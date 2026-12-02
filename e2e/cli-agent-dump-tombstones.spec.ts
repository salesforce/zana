/**
 * Dead CLI Agent cards are dumped from the UI. restore-capabilities.json can
 * still hold hours-old Pi/Claude/Cursor ledgers — after reboot they must NOT
 * nest in the project rail the way idle threads do. Resume stays in-RAM only.
 *
 * Two-boot: register a project, stop, seed a uniquely titled exited capability
 * into the isolated Electron userData ledger, boot again. Host IPC still lists
 * the tombstone (the ledger is intact); the project rail and Agents board do
 * not paint it.
 */
import { test, expect, launchApp, dismissConsentOverlays, type AppHandle } from './fixtures/app.js';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { createHmac, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { makeFakeAgentBinary } from './sdk/harness.js';
import { isolateTmuxEnvironment } from './fixtures/tmux-isolation.js';
import { stubNativeDialogs, nativeDialogCalls } from './sdk/native-dialog.js';

test.setTimeout(180_000);

async function stop(handle: AppHandle): Promise<void> {
  let closed = false;
  await Promise.race([
    handle.electron
      .close()
      .then(() => {
        closed = true;
      })
      .catch(() => {
        closed = true;
      }),
    new Promise<void>((resolve) => setTimeout(resolve, 10_000))
  ]);
  if (!closed) {
    try {
      handle.electron.process()?.kill('SIGKILL');
    } catch {
      /* already gone */
    }
  }
}

test('dead CLI ledger cards are not painted after reboot', async ({ home }) => {
  const projectDir = mkdtempSync(join(tmpdir(), 'zcc-dump-cli-'));
  const projectName = basename(projectDir);
  const tombstoneTitle = `DUMP-CLI-${randomUUID().slice(0, 8)}`;
  const hoursAgo = Date.now() - 4 * 60 * 60 * 1000;
  let projectId = '';

  const first = await launchApp(home);
  try {
    projectId = await first.window.evaluate(async (path) => {
      const res = await window.cc.projects.add(path);
      const proj = (res && 'ok' in res ? (res as { value: { id: string } }).value : res) as {
        id: string;
      };
      return proj.id;
    }, projectDir);
    expect(projectId).toBeTruthy();
  } finally {
    await stop(first);
  }

  writeFileSync(
    join(home, 'electron-user-data', 'restore-capabilities.json'),
    JSON.stringify({
      version: 1,
      entries: [
        {
          id: randomUUID(),
          request: {
            projectId,
            profile: 'pi',
            cwd: projectDir,
            cols: 80,
            rows: 24,
            title: tombstoneTitle
          },
          sessionId: randomUUID(),
          sessionProfile: 'pi',
          sessionTitle: tombstoneTitle,
          createdAt: hoursAgo,
          exitedAt: hoursAgo + 1_000
        }
      ]
    })
  );

  const second = await launchApp(home);
  try {
    await expect
      .poll(
        async () => {
          const listed = await second.window.evaluate(() =>
            window.cc.terminals.listRememberedSessions()
          );
          return listed.some(
            (row) => row.title === tombstoneTitle && row.remembered === true && row.status === 'exited'
          );
        },
        { timeout: 20_000 }
      )
      .toBe(true);

    const live = await second.window.evaluate((pid) => window.cc.terminals.list(pid), projectId);
    expect(live.filter((row) => row.title === tombstoneTitle)).toEqual([]);

    const workspaces = second.window.locator('[data-testid="sidebar-projects-heading"]');
    if ((await workspaces.getAttribute('aria-expanded')) === 'false') {
      await workspaces.click();
    }
    const row = second.window.locator('.project-item').filter({ hasText: projectName }).first();
    await expect(row).toBeVisible({ timeout: 15_000 });
    await row.click();

    const rail = second.window.locator('[data-testid="project-session-rail"]');
    await expect(rail).toBeVisible({ timeout: 15_000 });
    // Hydrate used to run right after restoreSessions during init — wait past
    // that window so absence is not a race against a still-running paint.
    await second.window.waitForTimeout(2_000);
    await expect(rail.getByText(tombstoneTitle)).toHaveCount(0);
    await expect(rail.getByText(/exited \d+h ago/)).toHaveCount(0);

    await second.window.locator('[data-testid="project-nav-agents"]').click();
    await expect(second.window.locator('.agents-board')).toBeVisible({ timeout: 15_000 });
    await expect(second.window.getByText('No agents yet')).toBeVisible();
    await expect(second.window.getByText(tombstoneTitle, { exact: true })).toHaveCount(0);
  } finally {
    try {
      await second.window.evaluate(async (pid) => {
        try {
          await window.cc.projects.remove(pid);
        } catch {
          /* best-effort */
        }
      }, projectId);
    } catch {
      /* window may already be gone */
    }
    await stop(second);
    try {
      rmSync(projectDir, { recursive: true, force: true });
    } catch {
      /* best-effort */
    }
  }
});

/**
 * Issue #853 — kept Done cards come back after a relaunch. Two-boot: register a project, stop, seed a
 * `kept` ledger entry (and an unkept one) into the isolated userData, boot again.
 */
for (const modeOn of [true, false]) {
  test(`kept Done card returns after relaunch with the setting ${modeOn ? 'on' : 'off'}; unkept entry stays hidden (#853)`, async ({ home }) => {
    const projectDir = mkdtempSync(join(tmpdir(), 'zcc-kept-relaunch-'));
    const keptTitle = `KEPT-${randomUUID().slice(0, 8)}`;
    const unkeptTitle = `UNKEPT-${randomUUID().slice(0, 8)}`;
    const keptCapId = randomUUID();
    const hoursAgo = Date.now() - 4 * 60 * 60 * 1000;
    let projectId = '';
    const first = await launchApp(home);
    try {
      projectId = await first.window.evaluate(async (path) => {
        const res = await window.cc.projects.add(path);
        const proj = (res && 'ok' in res ? (res as { value: { id: string } }).value : res) as { id: string };
        return proj.id;
      }, projectDir);
      await first.window.evaluate((on) => window.cc.config.set({ cliFriendlyModeEnabled: on } as never), modeOn);
    } finally {
      await stop(first);
    }
    const entry = (id: string, title: string, kept: boolean) => ({
      id,
      request: { projectId, profile: 'pi', cwd: projectDir, cols: 80, rows: 24, title },
      sessionId: randomUUID(),
      sessionProfile: 'pi',
      sessionTitle: title,
      createdAt: hoursAgo,
      exitedAt: hoursAgo + 1_000,
      ...(kept ? { kept: true } : {})
    });
    writeFileSync(
      join(home, 'electron-user-data', 'restore-capabilities.json'),
      JSON.stringify({ version: 1, entries: [entry(keptCapId, keptTitle, true), entry(randomUUID(), unkeptTitle, false)] })
    );
    const second = await launchApp(home);
    try {
      await expect
        .poll(
          async () => second.window.evaluate(async (pid) => (await window.cc.terminals.list(pid)).map((t) => t.title), projectId),
          { timeout: 20_000 }
        )
        .toEqual([]);
      const kept = await second.window.evaluate(() => window.cc.terminals.listKeptFinishedSessions());
      expect(kept.map((s) => s.title)).toEqual([keptTitle]);
      expect(kept[0]).toMatchObject({ status: 'exited', remembered: true });
      const row = second.window.locator('.project-item').filter({ hasText: projectDir.split('/').pop()! }).first();
      await row.click();
      await second.window.locator('[data-testid="project-nav-agents"]').click();
      await expect(second.window.locator('.agents-board')).toBeVisible({ timeout: 15_000 });
      await expect(second.window.locator('.agent-card').filter({ hasText: keptTitle })).toHaveCount(1, { timeout: 15_000 });
      await expect(second.window.getByText(unkeptTitle, { exact: true })).toHaveCount(0);
      // Dismiss forgets the saved entry too.
      await second.window.locator('.agent-card').filter({ hasText: keptTitle }).first().click({ button: 'right' });
      await second.window.locator('.tab-context-menu').getByRole('button', { name: 'Dismiss', exact: true }).click();
      await expect(second.window.locator('.agent-card').filter({ hasText: keptTitle })).toHaveCount(0);
      await expect
        .poll(() => {
          const ledger = JSON.parse(readFileSync(join(home, 'electron-user-data', 'restore-capabilities.json'), 'utf8')).entries as Array<{ id: string }>;
          return ledger.some((e) => e.id === keptCapId);
        })
        .toBe(false);
    } finally {
      await stop(second);
      rmSync(projectDir, { recursive: true, force: true });
    }
  });
}

/**
 * Issue #852 — "Keep finished CLI agents on the board" (`cliFriendlyModeEnabled`, off by default).
 *
 * Built-Electron cases against a real fake CLI pty and the real restore ledger
 * (`<userData>/restore-capabilities.json`). "Close agent" in the application tab context menu is the
 * agent tab close that sends `keepFinished`; Archive / Dismiss on the card send no flag.
 */
const KEEP_STUB = String.raw`
const args = process.argv.slice(2);
if (args.includes('--version')) { console.log('2.1.296 (Claude Code)'); process.exit(0); }
if (args.includes('--print')) { console.log('Probe'); process.exit(0); }
console.log('keep-finished stub ready');
process.stdin.resume();
setInterval(() => {}, 1000);
`;

interface KeepFixture {
  app: AppHandle;
  win: AppHandle['window'];
  projectId: string;
  create: (title: string) => Promise<string>;
  ledger: () => Array<{ id: string; sessionId?: string; sessionTitle?: string; exitedAt?: number }>;
  card: (title: string) => ReturnType<AppHandle['window']['locator']>;
  openBoard: () => Promise<void>;
  cleanup: () => Promise<void>;
}

async function keepFixture(
  home: string,
  enabled: boolean,
  extra: { binary?: string; config?: Record<string, unknown> } = {}
): Promise<KeepFixture> {
  const stubDir = mkdtempSync(join(tmpdir(), 'zcc-keep-finished-'));
  const claude = join(stubDir, 'claude-stub.cjs');
  writeFileSync(claude, `#!${process.execPath}\n${KEEP_STUB}`, { mode: 0o755 });
  const app = await launchApp(home, {
    e2e: true,
    initialConfig: { sponsorPromptDismissed: true, claudeBinary: extra.binary ?? claude, autoRenameTabs: false, agentsBoardView: 'board', ...extra.config }
  });
  const win = app.window;
  // Confirm prompts (Close agent, Archive of a live agent) are accepted.
  win.on('dialog', (dialog) => void dialog.accept());
  await dismissConsentOverlays(win);
  // Normal config path; the renderer mirrors it from the config-changed event.
  await win.evaluate((on) => window.cc.config.set({ cliFriendlyModeEnabled: on } as never), enabled);
  await win.reload();
  await dismissConsentOverlays(win);
  const projectDir = realpathSync(mkdtempSync(join(tmpdir(), 'zcc-keep-finished-project-')));
  const projectId = await win.evaluate(async (path) => {
    const result = await window.cc.projects.add(path);
    if (!result.ok) throw new Error(result.message);
    return result.value.id as string;
  }, projectDir);
  const create = (title: string) =>
    win.evaluate(
      async ({ projectId, title }) => {
        const result = await window.cc.terminals.create({ projectId, profile: 'claude', cols: 100, rows: 32, title });
        if (!result.ok) throw new Error(result.message);
        return result.value.id as string;
      },
      { projectId, title }
    );
  const ledger = () => {
    try {
      return JSON.parse(readFileSync(join(home, 'electron-user-data', 'restore-capabilities.json'), 'utf8')).entries ?? [];
    } catch {
      return [];
    }
  };
  const card = (title: string) => win.locator('.agent-card').filter({ hasText: title });
  // The board (with its view toggle) only renders once an agent exists, so open it after the first create.
  const openBoard = async () => {
    await win.locator('.nav-item').filter({ hasText: 'Agents' }).first().click();
    const toggle = win.getByRole('button', { name: 'Board view', exact: true });
    if (await toggle.isVisible().catch(() => false)) await toggle.click();
  };
  return {
    app, win, projectId, create, ledger, card, openBoard,
    cleanup: async () => {
      await stop(app);
      rmSync(stubDir, { recursive: true, force: true });
      rmSync(projectDir, { recursive: true, force: true });
    }
  };
}

/** The agent tab close: route to the session so its application tab opens, then "Close agent". */
async function closeAgentViaTab(f: KeepFixture, id: string, title: string): Promise<void> {
  await f.win.evaluate((to) => {
    history.pushState({}, '', to);
    dispatchEvent(new PopStateEvent('popstate'));
  }, `/sessions/${id}`);
  const bar = f.win.getByTestId('application-tabs');
  const tab = bar.getByRole('tab', { name: new RegExp(title) });
  await expect(tab).toBeVisible();
  await tab.click({ button: 'right' });
  await f.win.getByRole('menuitem', { name: 'Close agent', exact: true }).click();
  await expect(bar.getByRole('tab', { name: new RegExp(title) })).toHaveCount(0);
  await f.win.locator('.nav-item').filter({ hasText: 'Agents' }).first().click();
}

async function cardMenu(f: KeepFixture, title: string, item: string): Promise<void> {
  await f.card(title).first().click({ button: 'right' });
  await f.win.locator('.tab-context-menu').getByRole('button', { name: item, exact: true }).click();
}

const listed = (f: KeepFixture) =>
  f.win.evaluate((pid) => window.cc.terminals.list(pid), f.projectId);

test.describe('agents running at quit come back as Done cards (#853)', () => {
  test('quit with a live agent and the setting on: dialog line, then a Done card after relaunch', async ({ home }) => {
    // tmuxScope 'off': a tmux-backed agent survives the quit and reattaches, so only plain ptys end at quit.
    const f = await keepFixture(home, true, { config: { confirmQuitOnLiveSessions: true, tmuxScope: 'off' } });
    let second: AppHandle | undefined;
    try {
      await f.create('Quit Keep');
      await f.openBoard();
      await expect(f.card('Quit Keep')).toHaveCount(1);
      await stubNativeDialogs(f.app.electron, [0]);
      // The confirmed quit closes the app before recorded calls can be read, so persist the detail first.
      const detailFile = join(home, 'quit-dialog-detail.txt');
      await f.app.electron.evaluate(({ dialog }, file) => {
        const record = dialog.showMessageBox;
        dialog.showMessageBox = (async (...args: unknown[]) => {
          const options = (args.length === 2 ? args[1] : args[0]) as { detail?: string };
          process.getBuiltinModule('node:fs').writeFileSync(file, options.detail ?? '');
          return (record as (...a: unknown[]) => Promise<unknown>)(...args);
        }) as typeof dialog.showMessageBox;
      }, detailFile);
      const closed = f.app.electron.waitForEvent('close');
      await f.app.electron.evaluate(({ app }) => app.quit());
      await closed;
      expect(readFileSync(detailFile, 'utf8')).toContain('Running agents stay on the board and can be reopened when you relaunch Zana.');
      second = await launchApp(home, { e2e: true, initialConfig: { sponsorPromptDismissed: true, agentsBoardView: 'board' } });
      await dismissConsentOverlays(second.window);
      const kept = await second.window.evaluate(() => window.cc.terminals.listKeptFinishedSessions());
      expect(kept.map((row) => row.title)).toContain('Quit Keep');
      await second.window.locator('.nav-item').filter({ hasText: 'Agents' }).first().click();
      const done = second.window.locator('[data-board-column="done"]');
      await expect(done.locator('.agent-card').filter({ hasText: 'Quit Keep' })).toHaveCount(1, { timeout: 15_000 });
    } finally {
      if (second) await stop(second);
      await f.cleanup();
    }
  });

  test('quit with a live agent and the setting off: no Done card after relaunch', async ({ home }) => {
    const f = await keepFixture(home, false, { config: { confirmQuitOnLiveSessions: true, tmuxScope: 'off' } });
    let second: AppHandle | undefined;
    try {
      await f.create('Quit Off');
      await stubNativeDialogs(f.app.electron, [0]);
      const closed = f.app.electron.waitForEvent('close');
      await f.app.electron.evaluate(({ app }) => app.quit());
      await closed;
      second = await launchApp(home, { e2e: true, initialConfig: { sponsorPromptDismissed: true } });
      const kept = await second.window.evaluate(() => window.cc.terminals.listKeptFinishedSessions());
      expect(kept.map((row) => row.title)).not.toContain('Quit Off');
    } finally {
      if (second) await stop(second);
      await f.cleanup();
    }
  });
});

test.describe('keep finished CLI agents on the board (#852)', () => {
  test('setting off: closing the agent tab removes the card', async ({ home }) => {
    const f = await keepFixture(home, false);
    try {
      const id = await f.create('Keep Off');
      await f.openBoard();
      await expect(f.card('Keep Off')).toHaveCount(1);
      await closeAgentViaTab(f, id, 'Keep Off');
      await expect(f.card('Keep Off')).toHaveCount(0);
      expect(f.ledger().some((e) => e.sessionId === id)).toBe(false);
    } finally {
      await f.cleanup();
    }
  });

  test('setting on: closing the agent tab keeps the card in Done and Resume relaunches through the ledger', async ({ home }) => {
    const f = await keepFixture(home, true);
    try {
      const id = await f.create('Keep On');
      await f.openBoard();
      await expect(f.card('Keep On')).toHaveCount(1);
      await closeAgentViaTab(f, id, 'Keep On');
      const done = f.win.locator('[data-board-column="done"]');
      await expect(done.locator('.agent-card').filter({ hasText: 'Keep On' })).toHaveCount(1);
      const kept = f.ledger().find((e) => e.sessionId === id);
      expect(kept, 'ledger entry survives the close').toBeTruthy();
      expect(typeof kept?.exitedAt).toBe('number');
      // The pty session is gone from main's live list; only the ledger-backed tombstone remains.
      expect((await listed(f)).some((s) => s.id === id)).toBe(false);
      const remembered = await f.win.evaluate(() => window.cc.terminals.listRememberedSessions());
      expect(remembered.some((s) => s.title === 'Keep On' && s.status === 'exited')).toBe(true);

      await cardMenu(f, 'Keep On', 'Open');
      await expect
        .poll(async () => (await listed(f)).filter((s) => s.title === 'Keep On' && s.status !== 'exited').length, { timeout: 20_000 })
        .toBe(1);
    } finally {
      await f.cleanup();
    }
  });

  test('setting on: Archive and Dismiss remove the card and its ledger entry', async ({ home }) => {
    const f = await keepFixture(home, true);
    try {
      const archived = await f.create('Keep Archive');
      const dismissed = await f.create('Keep Dismiss');
      await f.openBoard();
      await expect(f.card('Keep Archive')).toHaveCount(1);

      await cardMenu(f, 'Keep Archive', 'Archive');
      await expect(f.card('Keep Archive')).toHaveCount(0);
      expect(f.ledger().some((e) => e.sessionId === archived)).toBe(false);

      await closeAgentViaTab(f, dismissed, 'Keep Dismiss');
      await expect(f.card('Keep Dismiss')).toHaveCount(1);
      expect(f.ledger().some((e) => e.sessionId === dismissed)).toBe(true);
      await cardMenu(f, 'Keep Dismiss', 'Dismiss');
      await expect(f.card('Keep Dismiss')).toHaveCount(0);
      await expect.poll(() => f.ledger().some((e) => e.sessionId === dismissed)).toBe(false);
    } finally {
      await f.cleanup();
    }
  });

  // Squad worker seat: card stays, ledger entry removed, no Resume. A worker seat needs a real Squad
  // run (execution, slot lease, main-stamped cohort with executionId); the renderer's create path
  // strips `cohort`, so a seat cannot be made without faking the ledger. Covered by a main-side
  // integration test of `terminateSession` / `isKeepableSession` instead.
  test.skip('setting on: a Squad worker seat keeps the card but not the ledger entry', () => {});
});

/**
 * #852 follow-up: a UI-launched (not tagged/headless) CLI agent closed by Auto-close idle or by the
 * agent's own `close_session` MCP tool. Neither path calls `terminateSession`; both go through
 * `ptys.closeExpected` / `ptys.close`. Observed behaviour is recorded per path with the setting on
 * and off; the assertions below are the expectation from the code read, not weakened to fit.
 */
function tmuxAlive(home: string, id: string): boolean {
  try {
    // Same per-home private tmux server the fixture gave the app (never the user's default one).
    execFileSync('tmux', ['has-session', '-t', `cc-${id}`], { stdio: 'ignore', env: isolateTmuxEnvironment(home, process.env) });
    return true;
  } catch {
    return false;
  }
}

async function mcpCall(route: string, name: string): Promise<{ isError?: boolean; text: string }> {
  const response = await fetch(route, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: {} } })
  });
  const body = (await response.text()).trim();
  const frame = body.startsWith('{')
    ? body
    : body.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim()).pop() ?? '{}';
  const rpc = JSON.parse(frame) as { result?: { isError?: boolean; content?: Array<{ text?: string }> }; error?: unknown };
  if (rpc.error) throw new Error(`rpc error: ${JSON.stringify(rpc.error)}`);
  return { isError: rpc.result?.isError, text: rpc.result?.content?.[0]?.text ?? '' };
}

for (const enabled of [false, true]) {
  const label = enabled ? 'on' : 'off';
  test.describe(`CLI-friendly mode ${label}: agent-initiated close of a UI-launched agent (#852)`, () => {
    for (const path of ['auto-close-idle', 'agent-self-close'] as const) {
      test(`${path}: ledger, tmux, card and Resume`, async ({ home }) => {
        test.setTimeout(240_000);
        const agent = makeFakeAgentBinary({ profile: 'claude', sequence: 'work-then-idle' });
        const f = await keepFixture(home, enabled, {
          binary: agent.path,
          config: {
            tmuxScope: 'all',
            ...(path === 'auto-close-idle'
              ? { autoCloseIdleEnabled: true, autoCloseIdleMinutes: 1 }
              : { agentSelfCloseEnabled: true })
          }
        });
        const title = `AgentClose ${path} ${label}`;
        // The fake CLI's OSC title replaces the card title with 'ready'; one agent per test, so match the only card.
        const one = f.win.locator('.agent-card');
        try {
          const id = await f.create(title);
          await expect.poll(() => tmuxAlive(home, id), { timeout: 15_000, message: 'local tmux session cc-<id> exists while live' }).toBe(true);
          await f.openBoard();
          await expect(one).toHaveCount(1);
          // Not the foreground session, no favorites: nothing spares it.
          await f.win.evaluate(() => window.cc.terminals.setActiveSession('e2e-no-foreground'));
          await f.win.evaluate(() => window.cc.terminals.setFavorites([]));
          await expect
            .poll(async () => f.win.evaluate(async (sid) => {
              const pairs = (await window.cc.terminals.agentStatusSnapshot()) as Array<[string, string]>;
              return new Map(pairs).get(sid);
            }, id), { timeout: 30_000 })
            .toBe('idle');
          const before = f.ledger().find((e) => e.sessionId === id);
          expect(before, 'ledger entry exists while live').toBeTruthy();
          expect(before?.exitedAt).toBeUndefined();

          if (path === 'auto-close-idle') {
            await expect
              .poll(async () => {
                await f.win.evaluate(() => window.cc.terminals.setActiveSession('e2e-no-foreground'));
                const s = (await listed(f)).find((x) => x.id === id);
                return !s || s.status === 'exited';
              }, { timeout: 120_000, intervals: [2_000] })
              .toBe(true);
          } else {
            const { port } = JSON.parse(readFileSync(join(home, 'electron-user-data', 'mcp-port-dev.json'), 'utf8')) as { port: number };
            const key = readFileSync(join(home, '.zcc', 'control-signing.key'));
            const cred = createHmac('sha256', key).update(id, 'utf8').digest('hex');
            const route = `http://127.0.0.1:${port}/mcp/${encodeURIComponent(f.projectId)}/${encodeURIComponent(id)}/${cred}`;
            const res = await mcpCall(route, 'close_session');
            expect(res.isError, res.text).toBeFalsy();
            await expect
              .poll(async () => {
                const s = (await listed(f)).find((x) => x.id === id);
                return !s || s.status === 'exited';
              }, { timeout: 20_000 })
              .toBe(true);
          }

          // tmux: killed
          await expect.poll(() => tmuxAlive(home, id), { timeout: 10_000 }).toBe(false);
          // ledger: survives, marked exited
          const after = f.ledger().find((e) => e.sessionId === id);
          console.log(`[${path}/${label}] ledger after close: ${JSON.stringify(after && { exitedAt: after.exitedAt })}`);
          expect(after, 'ledger entry survives the agent-initiated close').toBeTruthy();
          expect(typeof after?.exitedAt).toBe('number');
          // card
          const cols = await f.win.evaluate(() =>
            Array.from(document.querySelectorAll('[data-board-column]')).map((c) => ({
              col: c.getAttribute('data-board-column'),
              cards: Array.from(c.querySelectorAll('.agent-card')).map((a) => a.textContent?.slice(0, 40))
            }))
          );
          console.log(`[${path}/${label}] board: ${JSON.stringify(cols)}`);
          await expect(one).toHaveCount(1);
          const remembered = await f.win.evaluate(() => window.cc.terminals.listRememberedSessions());
          console.log(`[${path}/${label}] remembered: ${JSON.stringify(remembered.map((s) => ({ id: s.id === id, title: s.title, status: s.status })))}`);
          expect(remembered.some((s) => s.id === id && s.status === 'exited')).toBe(true);
          // Resume
          await cardMenu(f, 'ready', enabled ? 'Open' : 'Restart');
          await expect
            .poll(async () => (await listed(f)).filter((s) => s.status !== 'exited').length, { timeout: 20_000 })
            .toBe(1);
        } finally {
          await f.cleanup();
          agent.cleanup();
        }
      });
    }
  });
}
