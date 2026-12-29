import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect } from './fixtures/app.js';

test.use({ launchEnv: { ZCC_FAKE_PROVIDER: '1' }, initialConfig: { sponsorPromptDismissed: true } });

test('managed threads receive user guidance and only their own checkout rules', async ({ app, home }) => {
  const win = app.window;
  const project = join(home, 'instructions-project');
  const other = join(home, 'instructions-other');
  mkdirSync(join(project, '.zcc'), { recursive: true });
  mkdirSync(other);
  writeFileSync(join(home, '.zcc', 'AGENTS.md'), 'user-file-marker');
  writeFileSync(join(project, '.zcc', 'AGENTS.md'), 'project-file-marker');
  writeFileSync(join(project, 'AGENTS.md'), 'native-file-marker');
  for (const path of [project, other]) {
    const id = await win.evaluate(async path => {
      const added = await window.cc.projects.add(path);
      if (!added.ok) throw new Error(added.message);
      const result = await (await fetch('/api/v1/threads', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ projectId: added.value.id, providerId: 'fake', input: 'report_execution_snapshot' })
      })).json();
      if (!result.ok) throw new Error(result.message);
      return result.value.id;
    }, path);
    const snapshot = () => win.evaluate(async id => {
      const timeline = await (await fetch(`/api/v1/threads/${id}/timeline`)).json();
      return timeline.rows.find((row: { text?: string }) => row.text?.includes('Execution snapshot:'))?.text ?? '';
    }, id);
    await expect.poll(snapshot, { timeout: 30_000 }).toContain('user-file-marker');
    const answer = await snapshot();
    expect(answer.includes('project-file-marker')).toBe(path === project);
    expect(answer).not.toContain('native-file-marker');
    if (path === project) expect(answer.indexOf('user-file-marker')).toBeLessThan(answer.indexOf('project-file-marker'));
  }
});
