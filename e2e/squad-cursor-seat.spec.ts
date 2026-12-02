/**
 * Cursor Squad seats at the built-Electron boundary (#804). One test per UX item of the manual test plan
 * (Group A, UX-1 .. UX-11), named `UX-<n> ...` so `-g "UX-3"` runs one, each with a screenshot in the run's
 * artifacts directory (`testInfo.outputPath`).
 *
 * The seat runs a STAND-IN `cursor-agent` (e2e/fixtures/cursor-seat-agent.cjs), never the real CLI and never
 * the real `~/.cursor`: the app runs with an isolated HOME. The stand-in records its argv, the plugin
 * directory it was handed and the replies of the plugin's hooks, and it runs the plugin's own `preToolUse`
 * gate against main's real native-tool route. So this proves Zana's side (preflight, refusal text, argv,
 * plugin files and modes, the deny decision), NOT that the real cursor-agent honours the plugin; that is the
 * live run (docs/live-zana-verification.md, scripts/manual/*.sh). Zero model spend.
 *
 * Not drivable here, covered at the highest level possible:
 *  - UX-9 restart: the e2e app has no tmux, so a live seat does not survive an app restart and the restore
 *    path that re-checks a seat is not reached through the UI. The spec restarts the app and asserts that no
 *    seat comes back running without its contract; the per-seat restore refusal text is covered by
 *    apps/host-daemon/src/__tests__/squad-seat-spawn.test.ts and apps/desktop/src/squad-seat-launch.helpers.test.ts.
 *  - UX-10 remote: the install runs the REAL `ssh` against an unresolvable host name, so the failure path
 *    (message names the host, no seat starts, no credential in the text) is exercised without a network. A
 *    refused reverse bind, a missing remote cursor-agent and a squatted tunnel port need a real sshd: those
 *    are the manual checks (MAN-7, scripts/manual/remote-cursor-seat.sh) and the host-daemon unit tests.
 */
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Page, TestInfo } from '@playwright/test';
import { test, expect, launchApp, closeApp } from './fixtures/app.js';

const STAND_IN = readFileSync(fileURLToPath(new URL('./fixtures/cursor-seat-agent.cjs', import.meta.url)), 'utf8');
const SECRET_URL_SEGMENT = /\/mcp\/[^/\s"]+\/[^/\s"]+\/[0-9a-f]{16,}/;

test.use({ e2e: true, initialConfig: { sponsorPromptDismissed: true, teamJobLaunchEnabled: true, tmuxScope: 'off' } });
test.setTimeout(180_000);

interface SeatRecord {
  argv: string[];
  cwd: string;
  pluginDir?: string;
  files: Record<string, string>;
  modes: Record<string, string>;
  persona: string | null;
  grokHome?: string;
  tools: string[];
  calls: Array<{ tool_name: string; verdict: { permission: string; user_message?: string } }>;
}

interface Fixture { projectId: string; projectDir: string; logDir: string }

type PersonaInput = Record<string, unknown> & { id: string; name: string };

const persona = (id: string, name: string, over: Record<string, unknown> = {}): PersonaInput => ({
  id, name, description: name, baseProfile: 'cursor-yolo', permissionMode: 'default', ...over
});

async function savePersonas(page: Page, personas: PersonaInput[]): Promise<void> {
  await page.evaluate(async (list) => {
    for (const item of list) {
      const result = await window.cc.personas.save(item as never);
      if (!result.ok) throw new Error(JSON.stringify(result));
    }
  }, personas);
}

async function saveTeam(page: Page, id: string, name: string, orchestrator: string, workers: string[]): Promise<void> {
  await page.evaluate(async ({ id, name, orchestrator, workers }) => {
    const result = await window.cc.teams.save({
      id, name, description: name, transport: 'CLI', orchestratorPersonaId: orchestrator,
      slots: [{ personaId: orchestrator }, ...workers.map((personaId) => ({ personaId, quantity: 1 }))]
    } as never);
    if (!result.ok) throw new Error(result.message);
  }, { id, name, orchestrator, workers });
}

/** A scratch Project, the stand-in cursor-agent wired as `cursorBinary`, and a log directory for it. */
async function setup(page: Page, home: string, actions: Array<{ tool_name: string; tool_input: Record<string, unknown> }> = []): Promise<Fixture> {
  const root = mkdtempSync(join(home, 'cursor-seat-'));
  const projectDir = join(root, 'project');
  const logDir = join(root, 'log');
  mkdirSync(projectDir);
  mkdirSync(logDir);
  const binary = join(root, 'cursor-agent');
  writeFileSync(binary, `#!${process.execPath}\nconst LOG_DIR = ${JSON.stringify(logDir)};\n${STAND_IN}`);
  chmodSync(binary, 0o755);
  writeFileSync(join(logDir, 'actions.json'), JSON.stringify(actions));
  const projectId = await page.evaluate(async (path) => {
    const result = await window.cc.projects.add(path);
    if (!result.ok) throw new Error(result.message);
    return result.value.id;
  }, projectDir);
  await page.evaluate((b) => window.cc.config.set({ cursorBinary: b }), binary);
  return { projectId, projectDir, logDir };
}

/** Records of agent runs; the `create-chat` helper call Zana makes before a Cursor launch is not a seat. */
const seatRecords = (fixture: Fixture): SeatRecord[] =>
  readdirSync(fixture.logDir).filter((f) => f.startsWith('seat-'))
    .map((f) => JSON.parse(readFileSync(join(fixture.logDir, f), 'utf8')) as SeatRecord)
    .filter((record) => !['create-chat', 'acp', 'status', 'login'].includes(record.argv[0] ?? ''));

async function waitForSeats(fixture: Fixture, count: number): Promise<SeatRecord[]> {
  await expect.poll(() => {
    try { return seatRecords(fixture).length; } catch { return 0; }
  }, { timeout: 60_000 }).toBeGreaterThanOrEqual(count);
  return seatRecords(fixture);
}

/** Screenshots are for human review, never an assertion: a headless CI runner can stall the capture, so it is best-effort and short. */
async function shot(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  await page.screenshot({ path: testInfo.outputPath(`${name}.png`), timeout: 8_000 }).catch(() => undefined);
}

/** Settings > Squads > Launch <team> > goal > Launch squad, through the real composer. */
async function launchFromComposer(page: Page, teamName: string, goal = 'Seat check goal'): Promise<void> {
  if (!(await page.getByTestId('settings-nav-squads').isVisible())) await page.getByRole('link', { name: 'Settings' }).first().click();
  // DOM click: at 900px the persona editor's footer overlaps the Settings nav under setViewportSize (reported in the commit).
  await page.getByTestId('settings-nav-squads').dispatchEvent('click');
  await page.getByRole('button', { name: `Launch ${teamName}`, exact: true }).click();
  const projects = await page.evaluate(async () => (await window.cc.projects.list()).length);
  if (projects > 1) await page.getByRole('menuitem').first().click();
  const dialog = page.getByRole('dialog', { name: 'New squad' });
  await expect(dialog).toBeVisible({ timeout: 15_000 });
  await dialog.getByTestId('team-command-input').fill(goal);
  const send = dialog.getByTestId('team-command-send');
  await expect(send).toBeEnabled({ timeout: 15_000 });
  await send.click();
}

async function refusalText(page: Page): Promise<string> {
  const error = page.getByTestId('team-command-error');
  await expect(error).toBeVisible({ timeout: 30_000 });
  return (await error.textContent()) ?? '';
}

async function openPersonaEditor(page: Page, name: string): Promise<void> {
  if (!(await page.locator('.settings-section-item').first().isVisible())) await page.getByRole('link', { name: 'Settings' }).first().click();
  await page.locator('.settings-section-item').filter({ hasText: 'Personas' }).dispatchEvent('click');
  await page.locator('.skills-row-open').filter({ hasText: name }).click();
}

async function pickProfile(page: Page, label: RegExp): Promise<void> {
  await page.getByRole('button', { name: 'Harness profile' }).click();
  await page.getByRole('option', { name: label }).click();
}

test('UX-1 persona editor shows the Cursor profile hint only for a profile that cannot be a seat', async ({ app }, testInfo) => {
  const { window: page, home } = app;
  await setup(page, home);
  await savePersonas(page, [persona('ux1', 'UX One', { baseProfile: 'claude' })]);
  await openPersonaEditor(page, 'UX One');
  await pickProfile(page, /^Cursor$/);
  const hint = page.getByTestId('persona-cursor-seat-hint');
  await expect(hint).toBeVisible();
  await expect(hint).toContainText('Cannot run as a Squad seat');
  await expect(hint).toContainText('asks for approval on every tool call');
  await expect(hint).not.toContainText(/UNSUPPORTED|error/i);
  await shot(page, testInfo, 'ux-1-hint-cursor');
  await pickProfile(page, /^Cursor YOLO$/);
  await expect(hint).toHaveCount(0);
  await shot(page, testInfo, 'ux-1-hint-gone-on-yolo');
});

test('UX-2 persona help lists every profile the picker offers', async ({ app }, testInfo) => {
  const { window: page, home } = app;
  await setup(page, home);
  await savePersonas(page, [persona('ux2', 'UX Two', { baseProfile: 'claude' })]);
  // The README the app writes next to the persona files is the help text the plan names.
  await expect.poll(() => findPersonaReadme(home), { timeout: 15_000 }).not.toBe('');
  const readme = readFileSync(findPersonaReadme(home), 'utf8');
  for (const profile of ['cursor', 'cursor-resume', 'cursor-yolo', 'claude', 'claude-yolo', 'codex', 'opencode']) {
    expect(readme, `README lists ${profile}`).toContain(`\`${profile}\``);
  }
  // And the picker offers the same Cursor profiles.
  await openPersonaEditor(page, 'UX Two');
  await page.getByRole('button', { name: 'Harness profile' }).click();
  const options = await page.getByRole('option').allTextContents();
  // The picker offers the two Cursor profiles a user can choose; `cursor-resume` is README-only.
  expect(options.filter((text) => /cursor/i.test(text)).length).toBeGreaterThanOrEqual(2);
  await shot(page, testInfo, 'ux-2-profile-picker');
});

function findPersonaReadme(home: string): string {
  const stack = [join(home, '.zcc')];
  let seen = 0;
  while (stack.length && seen++ < 400) {
    const dir = stack.pop()!;
    let entries: import('node:fs').Dirent[];
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const entry of entries) {
      const full = join(dir, entry.name);
      if (entry.isDirectory() && !entry.name.startsWith('.') && entry.name !== 'node_modules') stack.push(full);
      else if (entry.name === 'README.md' && /personas/.test(dir)) return full;
    }
  }
  return '';
}

test('UX-3 a non-yolo Cursor profile refuses the Squad launch and starts no seat', async ({ app }, testInfo) => {
  const { window: page, home } = app;
  const fixture = await setup(page, home);
  await savePersonas(page, [persona('ux3-lead', 'Lead Yolo'), persona('ux3-w', 'Reviewer Plain', { baseProfile: 'cursor' })]);
  await saveTeam(page, 'ux3-team', 'UX3 Squad', 'ux3-lead', ['ux3-w']);
  await launchFromComposer(page, 'UX3 Squad');
  const text = await refusalText(page);
  expect(text).toContain('Reviewer Plain');
  expect(text).toContain('cursor');
  expect(text).toContain('use cursor-yolo instead');
  expect(text).toMatch(/cannot run unattended/);
  expect(text).toMatch(/Change the profile|choose another harness/);
  expect(text).not.toMatch(/UNSUPPORTED/);
  await shot(page, testInfo, 'ux-3-refusal');
  expect(seatRecords(fixture)).toHaveLength(0);
  expect(await page.evaluate(async (id) => (await window.cc.terminals.list(id)).length, fixture.projectId)).toBe(0);
});

test('UX-4 an unmappable persona deny refuses the seat and quotes the entry', async ({ app }, testInfo) => {
  const { window: page, home } = app;
  const fixture = await setup(page, home);
  await savePersonas(page, [persona('ux4-lead', 'Lead Four'), persona('ux4-w', 'Github Denier', { deniedTools: ['mcp__github'] })]);
  await saveTeam(page, 'ux4-team', 'UX4 Squad', 'ux4-lead', ['ux4-w']);
  await launchFromComposer(page, 'UX4 Squad');
  const text = await refusalText(page);
  expect(text).toContain('Github Denier');
  expect(text).toContain('"mcp__github"');
  expect(text).toMatch(/cannot enforce that/);
  await shot(page, testInfo, 'ux-4-refusal');
  expect(seatRecords(fixture)).toHaveLength(0);
});

test('UX-5 a mixed roster lists every refused seat once and starts none', async ({ app }, testInfo) => {
  const { window: page, home } = app;
  const fixture = await setup(page, home);
  await savePersonas(page, [
    persona('ux5-lead', 'Lead Five'),
    persona('ux5-a', 'Plain Seat', { baseProfile: 'cursor' }),
    persona('ux5-b', 'Resume Seat', { baseProfile: 'cursor-resume' }),
    persona('ux5-good', 'Good Seat')
  ]);
  await saveTeam(page, 'ux5-team', 'UX5 Squad', 'ux5-lead', ['ux5-a', 'ux5-b', 'ux5-good']);
  await launchFromComposer(page, 'UX5 Squad');
  const text = await refusalText(page);
  expect(text).toContain('Plain Seat');
  expect(text).toContain('Resume Seat');
  expect(text).not.toContain('Good Seat');
  expect(text).not.toContain('Lead Five');
  expect(text.match(/Change the profile named above/g)).toHaveLength(1);
  await shot(page, testInfo, 'ux-5-mixed-refusal');
  expect(seatRecords(fixture)).toHaveLength(0);
});

test('UX-6 a cursor-yolo seat launches with the plugin, trust and force flags', async ({ app }, testInfo) => {
  const { window: page, home } = app;
  const fixture = await setup(page, home);
  await savePersonas(page, [persona('ux6', 'Seat Six', {
    appendSystemPrompt: 'You are SEAT-SIX-TAG.',
    harnessRouting: { schemaVersion: 1, byAdapter: { cursor: { modelTargetId: 'auto' } } }
  })]);
  await saveTeam(page, 'ux6-team', 'UX6 Squad', 'ux6', []);
  const result = await page.evaluate(([team, project]) => window.cc.teams.launch(team!, project!), ['ux6-team', fixture.projectId]);
  expect((result as { ok: boolean }).ok, JSON.stringify(result)).toBe(true);
  const [seat] = await waitForSeats(fixture, 1);
  expect(seat!.argv).toContain('--plugin-dir');
  expect(seat!.argv).toContain('--trust');
  expect(seat!.argv).toContain('--force');
  expect(seat!.argv).not.toContain('--model');
  expect(seat!.argv).not.toContain('--approve-mcps');
  expect(seat!.argv.join(' ')).not.toMatch(SECRET_URL_SEGMENT);
  expect(seat!.pluginDir).toMatch(/zcc-seat-[^/]+\/zcc-seat$/);
  // Files 0400, directories 0500: the seat cannot edit its own gate.
  for (const [rel, mode] of Object.entries(seat!.modes)) {
    expect(mode, rel).toBe(rel in seat!.files ? '400' : '500');
  }
  const sessions = await page.evaluate(async (id) => window.cc.terminals.list(id), fixture.projectId);
  expect(sessions).toHaveLength(1);
  await expect.poll(() => page.evaluate((id) => window.cc.terminals.backlog(id), sessions[0]!.id), { timeout: 15_000 }).toContain('cursor-agent stand-in ready');
  const backlog = await page.evaluate((id) => window.cc.terminals.backlog(id), sessions[0]!.id);
  expect(backlog).not.toMatch(SECRET_URL_SEGMENT);
  expect(backlog).not.toContain('--approve-mcps');
  await shot(page, testInfo, 'ux-6-seat-running');
});

test('UX-7 the seat gets its persona text and a stable zcc-inbox tool name, with no credential printed', async ({ app }, testInfo) => {
  const { window: page, home } = app;
  const fixture = await setup(page, home);
  await savePersonas(page, [persona('ux7', 'Seat Seven', { appendSystemPrompt: 'You are SEAT-SEVEN-TAG.' })]);
  await saveTeam(page, 'ux7-team', 'UX7 Squad', 'ux7', []);
  await page.evaluate(([team, project]) => window.cc.teams.launch(team!, project!), ['ux7-team', fixture.projectId]);
  const [seat] = await waitForSeats(fixture, 1);
  expect(seat!.persona).toContain('SEAT-SEVEN-TAG');
  expect(seat!.tools).toEqual(['plugin-zcc-seat-zcc-inbox-*']);
  expect(JSON.parse(seat!.files['mcp.json']!).mcpServers['zcc-inbox'].url).toMatch(SECRET_URL_SEGMENT);
  const [session] = await page.evaluate(async (id) => window.cc.terminals.list(id), fixture.projectId);
  await expect.poll(() => page.evaluate((id) => window.cc.terminals.backlog(id), session!.id)).toContain('SEAT-SEVEN-TAG');
  const backlog = await page.evaluate((id) => window.cc.terminals.backlog(id), session!.id);
  expect(backlog).toContain('plugin-zcc-seat-zcc-inbox-*');
  expect(backlog).not.toMatch(SECRET_URL_SEGMENT);
  await shot(page, testInfo, 'ux-7-persona-and-tools');
});

test('UX-8 a denied call is blocked by main and the reason names the persona entry', async ({ app }, testInfo) => {
  const { window: page, home } = app;
  const fixture = await setup(page, home, [
    { tool_name: 'Shell', tool_input: { command: 'FOO=1 git push origin main' } },
    { tool_name: 'Shell', tool_input: { command: 'git status' } },
    { tool_name: 'Write', tool_input: { file_path: 'x.txt', content: 'x' } }
  ]);
  await savePersonas(page, [persona('ux8', 'Seat Eight', { deniedTools: ['Bash(git push:*)', 'Write'] })]);
  await saveTeam(page, 'ux8-team', 'UX8 Squad', 'ux8', []);
  await page.evaluate(([team, project]) => window.cc.teams.launch(team!, project!), ['ux8-team', fixture.projectId]);
  const [seat] = await waitForSeats(fixture, 1);
  expect(seat!.calls.map((c) => c.verdict.permission === 'deny')).toEqual([true, false, true]);
  expect(seat!.calls[0]!.verdict.user_message).toContain('persona denies Bash(git push:*)');
  expect(seat!.calls[2]!.verdict.user_message).toContain('persona denies Write');
  const [session] = await page.evaluate(async (id) => window.cc.terminals.list(id), fixture.projectId);
  await expect.poll(() => page.evaluate((id) => window.cc.terminals.backlog(id), session!.id)).toContain('DENIED Shell: persona denies Bash(git push:*)');
  await shot(page, testInfo, 'ux-8-denied-call');
});

test('UX-9 after an app restart no seat comes back running without its contract', async ({ app, home }, testInfo) => {
  const { window: page } = app;
  const fixture = await setup(page, home);
  await savePersonas(page, [persona('ux9', 'Seat Nine', { appendSystemPrompt: 'You are SEAT-NINE-TAG.', deniedTools: ['Bash(git push:*)'] })]);
  await saveTeam(page, 'ux9-team', 'UX9 Squad', 'ux9', []);
  await page.evaluate(([team, project]) => window.cc.teams.launch(team!, project!), ['ux9-team', fixture.projectId]);
  await waitForSeats(fixture, 1);
  await closeApp(app.electron);
  const before = seatRecords(fixture).length;
  const second = await launchApp(home, { e2e: true, initialConfig: { sponsorPromptDismissed: true, teamJobLaunchEnabled: true, tmuxScope: 'off' } });
  try {
    await expect(second.window.locator('body')).toBeVisible();
    // Give restore time to act, then judge: any seat that restarted carries its plugin, gate and trust flags.
    await second.window.waitForTimeout(5_000);
    const after = seatRecords(fixture);
    for (const record of after.slice(before)) {
      expect(record.argv).toContain('--plugin-dir');
      expect(record.files['hooks/hooks.json']).toContain('preToolUse');
      expect(record.persona).toContain('SEAT-NINE-TAG');
    }
    await shot(second.window, testInfo, 'ux-9-after-restart');
  } finally {
    await closeApp(second.electron);
  }
});

test('UX-10 a remote seat whose install cannot reach the host fails with the host named and starts nothing', async ({ app }, testInfo) => {
  const { window: page, home } = app;
  const fixture = await setup(page, home);
  await savePersonas(page, [persona('ux10', 'Seat Ten')]);
  await saveTeam(page, 'ux10-team', 'UX10 Squad', 'ux10', []);
  const remote = await page.evaluate(async () => window.cc.projects.addRemote({ host: 'ux10-box', remotePath: '/home/e2e/project', name: 'UX10 remote' }));
  const remoteId = (remote as { ok: boolean; value?: { id: string } }).value?.id;
  expect(remoteId, JSON.stringify(remote)).toBeTruthy();
  const result = await page.evaluate(([team, project]) => window.cc.teams.launch(team!, project!), ['ux10-team', remoteId!]);
  await shot(page, testInfo, 'ux-10-remote-launch');
  // Whatever the outcome, nothing may have started a seat on THIS machine for the remote Project.
  expect(seatRecords(fixture)).toHaveLength(0);
  const value = (result as { ok: boolean; value?: { launched: number; failedSlots: Array<{ reason: string }> } }).value;
  expect(value?.launched, JSON.stringify(result)).toBe(0);
  const reason = value?.failedSlots[0]?.reason ?? '';
  expect(reason).toContain('ux10-box');
  expect(reason).toContain('seat plugin');
  expect(reason).not.toMatch(SECRET_URL_SEGMENT);
});

test('UX-11 the hint and the refusal stay readable in light and dark at a narrow width', async ({ app }, testInfo) => {
  const { window: page, home } = app;
  await setup(page, home);
  await savePersonas(page, [persona('ux11-lead', 'Lead Eleven'), persona('ux11-w', 'Narrow Seat', { baseProfile: 'cursor' })]);
  await saveTeam(page, 'ux11-team', 'UX11 Squad', 'ux11-lead', ['ux11-w']);
  const size = page.viewportSize();
  await page.setViewportSize({ width: 900, height: 800 });
  try {
    for (const theme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: theme });
      await page.evaluate((value) => document.documentElement.setAttribute('data-theme', value), theme);
      await openPersonaEditor(page, 'Narrow Seat');
      const hint = page.getByTestId('persona-cursor-seat-hint');
      await expect(hint).toBeVisible();
      await expectNoClipping(page, hint);
      await shot(page, testInfo, `ux-11-hint-${theme}`);
      await launchFromComposer(page, 'UX11 Squad');
      await refusalText(page);
      await expectNoClipping(page, page.getByTestId('team-command-error'));
      await shot(page, testInfo, `ux-11-refusal-${theme}`);
      // The composer has no close control; a reload returns to a clean shell for the next theme.
      await page.reload();
      await page.setViewportSize({ width: 900, height: 800 });
    }
  } finally {
    if (size) await page.setViewportSize(size);
  }
});

/** The element lies inside the viewport horizontally and its text is not cut off by its own box. */
async function expectNoClipping(page: Page, locator: ReturnType<Page['locator']>): Promise<void> {
  // The window has a minimum width, so the page can be wider than the size requested; judge against the real one.
  // A modal can still be scaling in when it first reports visible; wait for the box to settle inside the page.
  await expect.poll(async () => {
    const box = await locator.boundingBox();
    const width = await page.evaluate(() => window.innerWidth);
    return box !== null && box.x >= 0 && box.x + box.width <= width + 1;
  }, { message: 'element lies inside the page' }).toBe(true);
  const clipped = await locator.evaluate((el) => el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1);
  expect(clipped, 'text is clipped by its own box').toBe(false);
}

test('UX-12 cursor-agent on the Grok Build engine gets a per-seat Grok home, persona on --rules and the same gate', async ({ app }, testInfo) => {
  const { window: page, home } = app;
  const fixture = await setup(page, home, [
    { tool_name: 'run_terminal_command', tool_input: { command: 'FOO=1 git push origin main' } },
    { tool_name: 'run_terminal_command', tool_input: { command: 'ls' } },
    { tool_name: 'write', tool_input: { file_path: 'x.txt', content: 'x' } }
  ]);
  writeFileSync(join(fixture.logDir, 'engine'), 'grok');
  // The seat links the signed-in Grok login; the app's isolated HOME stands in for the user's.
  mkdirSync(join(home, '.grok'), { recursive: true });
  writeFileSync(join(home, '.grok', 'auth.json'), JSON.stringify({ 'cursor::session': { expires_at: new Date(Date.now() + 30 * 86_400_000).toISOString() } }));
  await savePersonas(page, [persona('ux12', 'Seat Twelve', { appendSystemPrompt: 'You are SEAT-TWELVE-TAG.', deniedTools: ['Bash(git push:*)', 'Write'] })]);
  await saveTeam(page, 'ux12-team', 'UX12 Squad', 'ux12', []);
  const result = await page.evaluate(([team, project]) => window.cc.teams.launch(team!, project!), ['ux12-team', fixture.projectId]);
  expect((result as { ok: boolean }).ok, JSON.stringify(result)).toBe(true);
  const [seat] = await waitForSeats(fixture, 1);
  expect(seat!.argv).toContain('--rules');
  expect(seat!.argv).toContain('--plugin-dir');
  expect(seat!.argv).toContain('--trust');
  expect(seat!.argv.join(' ')).not.toMatch(SECRET_URL_SEGMENT);
  expect(seat!.persona).toBe('You are SEAT-TWELVE-TAG.');
  expect(seat!.grokHome).toMatch(/zcc-seat-[^/]+\/grok-home$/);
  expect(seat!.files['@grok-home/config.toml']).toMatch(/^\[mcp_servers\.zcc-inbox\]\nurl = "http:\/\/127\.0\.0\.1:\d+\/mcp\//);
  expect(seat!.modes['@grok-home/auth.json']).toBe('symlink');
  expect(seat!.files['.claude-plugin/plugin.json']).toBeTruthy();
  expect(seat!.files['mcp.json']).toBeUndefined();
  expect(seat!.calls.map((c) => c.verdict.permission === 'deny')).toEqual([true, false, true]);
  expect(seat!.calls[0]!.verdict.user_message).toContain('persona denies Bash(git push:*)');
  expect(seat!.calls[2]!.verdict.user_message).toContain('persona denies Write');
  const [session] = await page.evaluate(async (id) => window.cc.terminals.list(id), fixture.projectId);
  await expect.poll(() => page.evaluate((id) => window.cc.terminals.backlog(id), session!.id)).toContain('DENIED run_terminal_command: persona denies Bash(git push:*)');
  const backlog = await page.evaluate((id) => window.cc.terminals.backlog(id), session!.id);
  expect(backlog).not.toMatch(SECRET_URL_SEGMENT);
  await shot(page, testInfo, 'ux-12-grok-engine-seat');
});
