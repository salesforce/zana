import { existsSync, mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Locator, Page } from '@playwright/test';
import { renderAtlasWeekends } from './fixtures/atlas-weekends/render.mjs';
import { test, expect } from './fixtures/app.js';

const recording = process.env.ZCC_E2E_RECORD_VIDEO;
const data = mkdtempSync(join(tmpdir(), 'zcc-atlas-weekends-'));
const scriptFile = join(data, 'agent-script.json');
const bins = fileURLToPath(new URL('./fixtures/bin/', import.meta.url));
const file = 'atlas-weekends.html';
const request = 'Build a mobile app for Atlas Weekends. Show three weekend trips and let travelers save one.';
const followup = 'Add a three-day itinerary for Lisbon.';

test.use({
  e2e: true,
  initialConfig: {
    theme: 'light',
    sponsorPromptDismissed: true,
    autoRenameTabs: false,
    harnessOpenCodeEnabled: true
  },
  launchEnv: {
    PATH: `${bins}${delimiter}${process.env.PATH ?? ''}`,
    FAKE_ACP_MODE_CONFIG: '1',
    FAKE_ACP_SCRIPT: scriptFile,
    ZCC_OFFICIAL_MARKETPLACE_URL: 'off',
    ZCC_COMMUNITY_MARKETPLACE_SOURCE: 'off',
    ZCC_INTERNAL_MARKETPLACE_SOURCE: 'off'
  }
});
test.setTimeout(120_000);
test.afterAll(() => rmSync(data, { recursive: true, force: true }));

function script(match: string, includeItinerary: boolean) {
  writeFileSync(scriptFile, JSON.stringify({
    match,
    steps: [
      { say: includeItinerary ? 'I’ll add a day-by-day plan to Lisbon.' : 'I’ll build a mobile guide for Lisbon, Porto, and Seville.', wordMs: 45 },
      { write: { path: file, content: renderAtlasWeekends({ includeItinerary }), title: includeItinerary ? 'Add the Lisbon itinerary' : 'Build Atlas Weekends' } },
      { say: includeItinerary ? 'Lisbon now has a three-day itinerary in the preview.' : 'Atlas Weekends is ready. You can explore a trip and save it.', wordMs: 42 }
    ]
  }));
}

async function tap(page: Page, locator: Locator, timeout?: number) {
  if (recording) {
    await locator.scrollIntoViewIfNeeded();
    const box = await locator.boundingBox();
    if (box) await page.evaluate(({ x, y, width, height }) => {
      const cursor = document.createElement('div');
      cursor.style.cssText = `position:fixed;left:${x + width / 2}px;top:${y + height / 2}px;width:22px;height:22px;z-index:10001;pointer-events:none;border:2px solid #086eae;border-radius:50%;background:#c7edff95;`;
      document.body.append(cursor);
      cursor.animate([
        { transform: 'translate(-50%, -50%) scale(.85)', opacity: 1 },
        { transform: 'translate(-50%, -50%) scale(1.3)', opacity: 0 }
      ], { duration: 520, fill: 'forwards' }).finished.then(() => cursor.remove());
    }, box);
  }
  await locator.click({ timeout });
}

async function tapInPreview(page: Page, target: Locator, result: Locator) {
  // Under Xvfb the first click can arrive before Chromium routes input into the sandboxed frame.
  await expect(async () => {
    if (!(await result.isVisible())) await tap(page, target, 2_000);
    await expect(result).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 15_000 });
}

test('demo: build, try and refine Atlas Weekends in Zana Preview', async ({ app }, testInfo) => {
  const page = app.window;
  await app.electron.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1440, 900));
  await page.addStyleTag({ content: '.statusbar { display: none !important; }' });
  const project = join(app.home, 'atlas-weekends');
  mkdirSync(project);
  await page.evaluate(async (path) => {
    const result = await window.cc.projects.add(path);
    if (!result.ok) throw new Error(result.message);
  }, realpathSync(project));

  await page.evaluate(async () => {
    const listing = await fetch('/api/v1/hosts');
    if (!listing.ok) throw new Error(await listing.text());
    const hosts: { id: string; isPrimary?: boolean }[] = await listing.json();
    const primary = hosts.find((host) => host.isPrimary);
    if (!primary) throw new Error('The isolated demo host is missing');
    const rename = await fetch(`/api/v1/hosts/${encodeURIComponent(primary.id)}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Demo Mac' })
    });
    if (!rename.ok) throw new Error(await rename.text());
    localStorage.setItem('zcc.contextualHelp.enabled', '0');
  });
  await page.reload();

  const composer = page.locator('.home-agent-composer');
  if (new URL(page.url()).pathname !== '/') {
    await page.getByRole('link', { name: 'New Chat', exact: true }).click();
  }
  await expect(composer).toBeVisible();
  await composer.getByRole('group', { name: 'Launch mode' }).getByRole('button', { name: /^Modern/ }).click();
  await composer.getByTestId('model-reasoning-picker-trigger').click();
  const provider = page.getByTestId('model-reasoning-provider-acp-opencode');
  await provider.click();
  await expect(provider).toHaveAttribute('aria-selected', 'true');
  await composer.getByTestId('model-reasoning-picker-trigger').click();
  await expect(page.getByTestId('model-reasoning-picker-menu')).toBeHidden();

  const projectPicker = composer.getByRole('button', { name: 'Machine and project', exact: true });
  if (!(await projectPicker.textContent())?.includes('atlas-weekends')) {
    await projectPicker.click();
    await page.getByRole('listbox', { name: 'Machine and project' })
      .getByRole('option', { name: /atlas-weekends/ }).first().click();
  }
  await expect(composer.getByText('Run on Demo Mac', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: /Need a few tips/ })).toBeHidden();
  const prompt = composer.getByTestId('thread-command-input');
  await prompt.focus();
  script('Build a mobile app for Atlas Weekends', false);

  const pause = (ms: number) => recording ? page.waitForTimeout(ms) : Promise.resolve();
  const marks: Record<string, number> = {};
  if (recording) {
    await page.evaluate(() => {
      const marker = Object.assign(document.createElement('div'), { id: 'atlas-recording-start' });
      marker.style.cssText = 'position:fixed;inset:0;background:#000;z-index:10002';
      document.body.append(marker);
    });
    await pause(400);
    await page.locator('#atlas-recording-start').evaluate((node) => node.remove());
  }
  const start = Date.now();
  const mark = (name: string) => { marks[name] = Date.now() - start; };

  await pause(600);
  if (recording) await prompt.pressSequentially(request, { delay: 24 });
  else await prompt.fill(request);
  await pause(2_000);
  await expect(page.getByTestId('launch-modal')).toBeHidden();
  await tap(page, composer.getByTestId('thread-command-send'));
  await expect.poll(() => new URL(page.url()).pathname).toMatch(/^\/threads\/[^/]+$/);
  const threadId = new URL(page.url()).pathname.split('/').pop()!;
  const output = join(project, file);
  await expect.poll(() => existsSync(output) && readFileSync(output, 'utf8').includes('Atlas Weekends'), { timeout: 25_000 }).toBe(true);
  await expect(page.getByText(/Atlas Weekends is ready/)).toBeVisible({ timeout: 20_000 });

  async function openPreview() {
    await page.evaluate(async ({ threadId, file }) => {
      const response = await fetch(`/api/v1/threads/${threadId}/open`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ file: { source: 'workspace', path: file } })
      });
      if (!response.ok) throw new Error(await response.text());
    }, { threadId, file });
  }

  await openPreview();
  const panel = page.getByTestId('thread-secondary-panel');
  const frame = panel.frameLocator('[data-testid="thread-file-preview-html"]');
  await expect(frame.getByRole('heading', { name: 'Find your next escape.' })).toBeVisible();
  const splitter = panel.getByRole('separator', { name: 'Resize right panel' });
  const geometry = await splitter.boundingBox();
  const panelSize = await panel.boundingBox();
  if (geometry && panelSize && panelSize.width < 470) {
    const x = geometry.x + geometry.width / 2;
    await page.mouse.move(x, geometry.y + 150);
    await page.mouse.down();
    await page.mouse.move(x - (470 - panelSize.width), geometry.y + 150, { steps: 10 });
    await page.mouse.up();
  }
  await expect(frame.locator('.trip-card')).toHaveCount(3);
  await frame.locator('body').evaluate(() => document.fonts.ready.then(() => undefined));
  await expect.poll(() => frame.locator('.featured img').evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
  mark('preview');
  await pause(1_700);
  const exploreLisbon = frame.getByRole('link', { name: 'Explore Lisbon' });
  const lisbon = frame.getByRole('heading', { name: 'Lisbon', exact: true });
  await tapInPreview(page, exploreLisbon, lisbon);
  await pause(950);
  await tapInPreview(page, frame.getByRole('button', { name: /Save trip/ }), frame.getByRole('button', { name: /Saved/, pressed: true }));
  const itinerary = frame.getByRole('heading', { name: 'Your 3-day itinerary' });
  await expect(itinerary).toHaveCount(0);
  await pause(1_650);

  script('Add a three-day itinerary', true);
  const input = page.getByTestId('thread-command-input');
  await expect(input).toBeVisible();
  mark('refine');
  await input.fill(followup);
  await pause(2_300);
  await tap(page, page.getByTestId('thread-command-send'));
  await expect(page.getByText(/Lisbon now has a three-day itinerary/)).toBeVisible({ timeout: 25_000 });

  await openPreview();
  await expect.poll(() => frame.locator('script').evaluateAll((scripts) => (
    scripts.some((script) => script.textContent?.includes('A slower Sunday'))
  ))).toBe(true);
  await tapInPreview(page, exploreLisbon, itinerary);
  await expect(frame.locator('.itinerary li')).toHaveCount(3);
  if (recording) {
    await itinerary.evaluate((heading) => heading.scrollIntoView({ behavior: 'smooth', block: 'nearest' }));
    await pause(3_400);
    mark('end');
    await page.screenshot({ path: testInfo.outputPath('atlas-weekends-final.png') });
    writeFileSync(join(recording, 'atlas-timeline.json'), JSON.stringify(marks, null, 2));
  }
});
