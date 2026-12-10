import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ElectronApplication, Page } from '@playwright/test';
import { expect } from '@playwright/test';
import { stubNativeDialogs } from '../sdk/native-dialog.js';
import { waitForThreadProvider } from './thread-providers.js';
import type { FakeThreadSettingsScenario } from '../../apps/host-daemon/src/fake-runtime.js';

// Shared by thread-settings-update.spec.ts and thread-settings-screenshots.spec.ts (zana#772).
export const APPROVAL_ID = 'settings-approval-1';

export function scenarioPath(home: string) { return join(home, '.zcc', 'fake-thread-settings.json'); }
export function logRows(home: string): Array<Record<string, unknown>> {
  const file = join(home, '.zcc', 'fake-thread-settings.log.jsonl');
  return existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
}

/** Create a project + a fake thread started in Edits, open it, and return its id. */
export async function startThread(window: Page, home: string, name: string, firstInput = 'Hello'): Promise<{ id: string; projectPath: string }> {
  await waitForThreadProvider(window, 'fake');
  const projectPath = join(home, name);
  mkdirSync(projectPath, { recursive: true });
  const id = await window.evaluate(async ({ path, input }) => {
    const projectResponse = await fetch('/api/v1/projects', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path })
    });
    const project = await projectResponse.json();
    if (!projectResponse.ok) throw new Error(JSON.stringify(project));
    const response = await fetch('/api/v1/threads', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ projectId: project.project.id, providerId: 'fake', permissionMode: 'accept-edits', input })
    });
    const result = await response.json();
    if (!response.ok) throw new Error(JSON.stringify(result));
    return (result.thread ?? result.value).id as string;
  }, { path: projectPath, input: firstInput });
  await window.evaluate((threadId) => {
    history.pushState({}, '', `/threads/${threadId}`);
    dispatchEvent(new PopStateEvent('popstate'));
  }, id);
  await expect(window.getByTestId('thread-detail').getByTestId('thread-timeline')).toContainText(`Response to: ${firstInput}`);
  return { id, projectPath };
}

/** Seed a canonical pending permission approval, like thread-approval-layout.spec.ts. */
export async function seedApproval(window: Page, home: string, threadId: string, requestId = APPROVAL_ID) {
  const auth = JSON.parse(readFileSync(join(home, '.zcc', 'auth.json'), 'utf8'));
  const response = await fetch(new URL('/internal/hosts/interactive-request', window.url()), {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-zcc-host-id': auth.hostId, authorization: `Bearer ${auth.hostKey}` },
    body: JSON.stringify({
      sessionId: threadId,
      interaction: {
        threadId, turnId: 'turn-1', providerId: 'fake', providerThreadId: 'provider-1', providerRequestId: requestId,
        payload: {
          kind: 'approval', reason: 'Run the build?', availableDecisions: ['allow_once', 'deny'],
          subject: { kind: 'command', itemId: 'item-1', command: 'pnpm build', cwd: '/tmp', actions: [{ type: 'unknown', command: 'pnpm build' }], sessionGrant: null }
        }
      }
    })
  });
  const body = await response.json();
  if (!response.ok || body.outcome === 'rejected') throw new Error(JSON.stringify(body));
  return body.interactionId as string;
}

export const readPolicy = (window: Page, id: string) => window.evaluate(async (threadId) => {
  const { thread } = await (await fetch(`/api/v1/threads/${threadId}`)).json();
  return thread.permissionPolicy as { requested: string; applied: string | null; status: string; revision: number } | null;
}, id);

/** Pick a mode in the composer pill without waiting for it to read as checked: Full waits behind a confirmation and a policy change shows the old mode until acknowledged. */
export async function chooseMode(window: Page, label: string) {
  const composer = window.getByTestId('thread-detail').locator('.thread-command-composer');
  const menu = window.getByTestId('composer-settings-menu');
  if (!(await menu.isVisible())) {
    await expect(composer.getByTestId('composer-settings-pill')).toBeEnabled({ timeout: 30_000 });
    await composer.getByTestId('composer-settings-pill').click();
  }
  await menu.getByRole('radiogroup', { name: 'Permission mode' }).getByRole('radio', { name: label }).click();
  if (await menu.isVisible()) await window.keyboard.press('Escape');
  await expect(menu).toBeHidden();
}

export const policyStatus = (window: Page) => window.getByTestId('permission-policy-status');

/** Full Access is confirmed on a native main-process dialog (zana#772 D7); stub it like other native sheets. */
export async function stubFullAccessDialog(app: { electron: ElectronApplication }, response: 0 | 1) {
  await stubNativeDialogs(app.electron, [response]);
}
export function script(home: string, scenario: FakeThreadSettingsScenario) {
  writeFileSync(scenarioPath(home), JSON.stringify(scenario));
}
