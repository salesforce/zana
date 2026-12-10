/**
 * A CLI Agent that starts a Squad itself with execution.start (no proposal, no Inbox card)
 * gets the same [Squad report] push as a proposer: the waiting question with owner wording,
 * which it answers itself with execution.respond, then the completion. Zero model spend.
 */
import { test, expect, launchApp } from './fixtures/app.js';
import { makeJobTeamCoordinatorBinary } from './sdk/harness.js';
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';

test.use({ e2e: true, initialConfig: { teamJobLaunchEnabled: true, sponsorPromptDismissed: true } });
test.setTimeout(240_000);

const JOB = 'CLI Agent reporting job';
const readLog = (projectDir: string) => {
  const path = join(projectDir, '.fake-coordinator.log');
  return existsSync(path) ? readFileSync(path, 'utf8') : '';
};

test('a CLI Agent owner gets [Squad report]s, answers the question itself and hears the completion', async ({ home }) => {
  const catalogDir = mkdtempSync(join(tmpdir(), 'zcc-job-team-catalog-'));
  symlinkSync(fileURLToPath(new URL('./fixtures/claude-model-cli.cjs', import.meta.url)), join(catalogDir, 'claude'));
  // The picker discovers models through the SDK. Its PATH points only at our
  // deterministic catalog fixture; the PTY uses the coordinator configured below.
  const app = await launchApp(home, {
    e2e: true,
    allowLiveClaude: true,
    env: { PATH: `${catalogDir}${delimiter}${process.env.PATH ?? ''}` },
    initialConfig: { teamJobLaunchEnabled: true, sponsorPromptDismissed: true }
  });
  const { window } = app;
  const diagnostics: string[] = [];
  window.on('console', (message) => diagnostics.push(`[renderer:${message.type()}] ${message.text()}`));
  app.electron.process()?.stderr?.on('data', (chunk) => diagnostics.push(`[main] ${String(chunk)}`));
  const agent = makeJobTeamCoordinatorBinary({
    streamJsonFixture: fileURLToPath(new URL('./fixtures/claude-model-cli.cjs', import.meta.url))
  });
  const projectDir = mkdtempSync(join(tmpdir(), 'zcc-cli-job-team-'));
  const projectName = basename(projectDir);
  let projectId: string | null = null;

  try {
    await window.evaluate((bin) => window.cc.config.set({
      teamJobLaunchEnabled: true,
      sponsorPromptDismissed: true,
      claudeBinary: bin,
      defaultHarness: 'claude'
    }), agent.path);
    await window.evaluate(() => window.cc.personas.save({
      id: 'e2e-orchestrator', name: 'E2E Orchestrator', description: 'Durable test coordinator',
      baseProfile: 'claude', permissionMode: 'default', systemPrompt: ''
    }));
    await window.evaluate(() => window.cc.personas.save({
      id: 'e2e-worker', name: 'E2E Worker', description: 'Durable test worker',
      baseProfile: 'claude', permissionMode: 'default', systemPrompt: ''
    }));
    await window.evaluate(() => window.cc.teams.save({
      id: 'e2e-job-team', name: 'E2E Job Team', description: 'CLI owner durable team',
      slots: [{ personaId: 'e2e-worker', quantity: 2 }], orchestratorPersonaId: 'e2e-orchestrator'
    }));

    // Refresh cached harness verification after replacing the Claude binary.
    // CLI Agent hides or rejects an unverified launch even when config is current.
    await window.getByRole('link', { name: 'Settings' }).click();
    await window.locator('.settings-section-item').filter({ hasText: 'AI Harness' }).click();
    const claudeSettings = window.locator('#settings-anchor-harness-claude');
    await expect(claudeSettings.locator('.opener-row-status')).toHaveClass(/opener-row-status--ok/);
    await window.locator('.settings-app-back').click();

    projectId = await window.evaluate(async (path) => {
      const result = await window.cc.projects.add(path);
      if (!result.ok) throw new Error(result.message ?? 'projects.add failed');
      return result.value.id;
    }, projectDir);

    const projectRow = window.locator('.project-item').filter({ hasText: projectName }).first();
    await expect(projectRow).toBeVisible({ timeout: 15_000 });
    await projectRow.hover();
    await window.getByRole('button', { name: `New Chat in ${projectName}` }).click();
    const modal = window.getByTestId('launch-modal');
    await modal.getByRole('button', { name: 'CLI Agent' }).click();
    // Modern startup can remember Codex before this modal mounts. The shared
    // picker deliberately honors that explicit choice over defaultHarness.
    // Select this fixture's provider through the UI instead of relying on timing.
    await modal.getByTestId('model-reasoning-picker-trigger').click();
    const picker = window.getByTestId('model-reasoning-picker-menu');
    await picker.getByRole('tab', { name: 'Claude Code', exact: true }).click();
    await picker.locator('[data-testid^="model-reasoning-model-"]').first().click();
    const instruction = modal.getByTestId('legacy-agent-command-input');
    await instruction.click();
    await instruction.fill('E2E own Squad reports');
    await expect(instruction).toContainText('E2E own Squad reports');
    await expect(modal.getByRole('button', { name: 'Machine and project', exact: true })).toContainText(projectName);
    const send = modal.getByTestId('legacy-agent-command-send');
    await expect(send).toBeEnabled({ timeout: 15_000 });
    await send.click();
    const launched = await expect.poll(async () => window.evaluate(async (projectId) =>
      (await window.cc.terminals.list(projectId)).some((session) => session.profile.startsWith('claude') && session.title.includes('E2E own Squad reports'))
    , projectId!), { timeout: 15_000, intervals: [500] }).toBe(true).then(() => true, () => false);
    if (!launched) throw new Error(`CLI Agent did not launch\n${diagnostics.join('\n')}`);
    await expect(modal).toBeHidden();

    // The owner hears about the waiting question, with owner wording, and answers it itself.
    await expect.poll(() => readLog(projectDir), { timeout: 120_000, intervals: [1_000] })
      .toMatch(/\[Squad report\] .*CLI Agent reporting job.* is waiting for an answer: .*Which label should result\.txt use\?.*\(execution [^,]+, blocker blk-navigation-label\)\. You own this run: answer with execution\.respond/);
    await expect.poll(() => readLog(projectDir), { timeout: 30_000, intervals: [500] }).toMatch(/owner respond \{"ok":true/);
    await expect.poll(() => existsSync(join(projectDir, 'result.txt')), { timeout: 30_000 }).toBe(true);
    expect(readFileSync(join(projectDir, 'result.txt'), 'utf8')).toContain('LABEL: About Atlas');

    // Then the completion report reaches the owner's terminal.
    await expect.poll(() => readLog(projectDir), { timeout: 120_000, intervals: [1_000] })
      .toMatch(/\[Squad report\] .*CLI Agent reporting job.* completed after/);

    // No proposal card and no "Squad completed" result entry: the owner has the run on its board.
    const entries = await window.evaluate(async (id) => (await window.cc.inbox.history({ limit: 200, projectId: id })).entries
      .map((entry) => ({ subject: entry.subject ?? '', squadProposal: !!entry.squadProposal })), projectId!);
    expect(entries.filter((entry) => entry.squadProposal)).toEqual([]);
    expect(entries.filter((entry) => entry.subject.startsWith(`Squad completed: ${JOB}`))).toEqual([]);
  } catch (error) {
    const logPath = join(projectDir, '.fake-coordinator.log');
    const log = existsSync(logPath) ? readFileSync(logPath, 'utf8').slice(-16_384) : 'no fake coordinator log';
    const sessions = projectId ? await window.evaluate(async id => (await window.cc.terminals.list(id)).map(row => ({ id: row.id, profile: row.profile, status: row.status, exitCode: row.exitCode, cwd: row.cwd })), projectId).catch(() => []) : [];
    throw new Error(`${error instanceof Error ? error.message : String(error)}\nSessions: ${JSON.stringify(sessions)}\n${log}\n${diagnostics.join('\n').slice(-16_384)}`);
  } finally {
    if (projectId) {
      await window.evaluate(async (projectId) => {
        for (const session of await window.cc.terminals.list(projectId)) {
          try { await window.cc.terminals.close(session.id); } catch { /* best-effort */ }
        }
        try { await window.cc.projects.remove(projectId); } catch { /* best-effort */ }
      }, projectId).catch(() => undefined);
    }
    rmSync(projectDir, { recursive: true, force: true });
    agent.cleanup();
    await app.electron.close();
    rmSync(catalogDir, { recursive: true, force: true });
  }
});
