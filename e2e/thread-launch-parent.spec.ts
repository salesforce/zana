import { chromium, type Page } from '@playwright/test';
import { startMobileGateway } from '../apps/server/src/mobile/gateway.js';
import { test, expect } from './fixtures/app.js';
import { phonePortEnv } from './fixtures/phone-port.js';

test.use({
  e2e: true,
  launchEnv: { ZCC_FAKE_PROVIDER: '1' },
  initialConfig: { threadTabsEnabled: false, classicSessionViewEnabled: false }
});

const parentTitle = 'Plan the repository integration';
const childTitle = 'Verify the archive endpoint';

function createAttributedThreads(window: Page) {
  return window.evaluate(async ({ parentTitle, childTitle }) => {
    const [project] = (await fetch('/api/v1/projects').then(response => response.json())).projects;
    async function start(title: string, parent?: { id: string; environmentId: string }) {
      const response = await fetch('/api/v1/threads', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ projectId: project.id, providerId: 'fake', title, prompt: title,
          ...(parent ? { origin: 'sdk', fromThreadId: parent.id,
            environment: { kind: 'reuse', environmentId: parent.environmentId } } : {}) })
      });
      if (!response.ok) throw new Error(await response.text());
      return (await response.json()).thread as { id: string; environmentId: string };
    }
    const parent = await start(parentTitle);
    const child = await start(childTitle, parent);
    return { parentId: parent.id, childId: child.id };
  }, { parentTitle, childTitle });
}

test('the thread header and Kanban card open the thread that launched it', async ({ app }) => {
  const { window } = app;
  const { parentId, childId } = await createAttributedThreads(window);
  await window.evaluate(id => {
    history.pushState({}, '', `/threads/${id}`);
    dispatchEvent(new PopStateEvent('popstate'));
  }, childId);
  const detail = window.getByTestId('thread-detail');
  const parentLink = detail.getByRole('link', { name: `Parent: ${parentTitle}`, exact: true });
  await expect(detail.locator('header').locator('.thread-parent-link')).toBeVisible();
  const source = detail.getByTestId('thread-message-source');
  await expect(source).toContainText('started this thread');
  const header = detail.locator('.thread-detail-header');
  await header.evaluate(element => { element.style.width = '480px'; });
  await expect(parentLink).toBeVisible();
  const headerBox = (await header.boundingBox())!;
  const linkBox = (await parentLink.boundingBox())!;
  expect(linkBox.x).toBeGreaterThanOrEqual(headerBox.x);
  expect(linkBox.x + linkBox.width).toBeLessThanOrEqual(headerBox.x + headerBox.width);
  await header.evaluate(element => { element.style.removeProperty('width'); });
  await parentLink.focus();
  await window.keyboard.press('Enter');
  await expect(window).toHaveURL(new RegExp(`/threads/${parentId}$`));
  await expect(detail.getByRole('heading', { name: parentTitle, exact: true })).toBeVisible();
  await expect(detail.locator('header .thread-parent-link')).toHaveCount(0);

  await window.getByTestId('nav-agents').click();
  const childCard = window.locator('.agent-thread-card-with-parent').filter({ has: window.getByRole('button', { name: new RegExp(childTitle) }) });
  const boardParent = childCard.getByRole('link', { name: `Parent: ${parentTitle}`, exact: true });
  await expect(boardParent).toBeVisible();
  const renamedParent = `${parentTitle} and write the rollout checklist`;
  const renamed = await window.evaluate(async ({ parentId, renamedParent }) => (await fetch(`/api/v1/threads/${parentId}`, {
    method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title: renamedParent })
  })).ok, { parentId, renamedParent });
  expect(renamed).toBe(true);
  await childCard.getByRole('link', { name: `Parent: ${renamedParent}`, exact: true }).click();
  const inspector = window.getByTestId('thread-modal');
  await expect(inspector.getByRole('heading', { name: renamedParent, exact: true })).toBeVisible();
  await inspector.getByTestId('thread-modal-close').click();
  await expect(childCard).toBeVisible();
});

test('the phone thread shows a tappable parent link below the title', async ({ app }) => {
  const { parentId, childId } = await createAttributedThreads(app.window);
  const { ZCC_E2E_MOBILE_PORT } = await phonePortEnv();
  const publicUrl = `http://127.0.0.1:${ZCC_E2E_MOBILE_PORT}`;
  const browser = await chromium.launch();
  try {
    const gateway = await startMobileGateway({
      upstream: new URL(app.window.url()).origin, publicUrl, port: Number(ZCC_E2E_MOBILE_PORT)
    });
    try {
      const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
      const pair = await context.request.post(`${publicUrl}/_mobile/pair`, { data: { code: gateway.pair().code, label: 'Thread parent test' } });
      expect(pair.ok()).toBe(true);
      const { credential } = await pair.json();
      const session = await context.request.post(`${publicUrl}/_mobile/session`, { headers: { authorization: `Bearer ${credential}` } });
      expect(session.ok()).toBe(true);
      const phone = await context.newPage();
      await phone.goto(`${publicUrl}/threads/${childId}`);
      await expect(phone.locator('.mobile-thread-title-slot h1')).toHaveText(childTitle);
      const link = phone.locator('.thread-detail-mobile-parent').getByRole('link', { name: `Parent: ${parentTitle}`, exact: true });
      await expect(link).toBeVisible();
      await link.tap();
      await expect(phone).toHaveURL(`${publicUrl}/threads/${parentId}`);
      await expect(phone.locator('.mobile-thread-title-slot h1')).toHaveText(parentTitle);
    } finally {
      await gateway.close();
    }
  } finally {
    await browser.close();
  }
});
