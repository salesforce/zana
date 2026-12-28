import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, realpathSync, symlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { test, expect, dismissConsentOverlays } from './fixtures/app.js';
import { selectTitlebarControl } from './fixtures/titlebar-controls.js';

const exec = promisify(execFile);
test.use({ initialConfig: { sponsorPromptDismissed: true, pluginFolderInstallEnabled: true } });

test('a fresh cockpit plugin reuses canvas and agenda interactions', async ({ app, home }) => {
  test.setTimeout(100_000);
  const root = resolve(process.env.ZCC_E2E_APP_ROOT ?? '.');
  const id = 'delivery-cockpit';
  const title = 'Delivery cockpit';
  const project = join(home, id);
  const resources = await app.electron.evaluate(() => process.resourcesPath);
  const shippedSkill = join(resources, 'builtin-skills/create-cockpit/scripts/scaffold.mjs');
  const sourceSkill = join(root, 'apps/server/src/plugins/builtin-skills/create-cockpit/scripts/scaffold.mjs');
  await exec(process.execPath, [existsSync(shippedSkill) ? shippedSkill : sourceSkill, project, title]);

  // Use the workspace's pinned dependencies inside the isolated fixture.
  const modules = join(project, 'node_modules');
  mkdirSync(join(modules, '@zana-ai'), { recursive: true });
  for (const pkg of ['react', 'react-dom', 'lucide-react']) {
    symlinkSync(realpathSync(join(root, 'packages/ui/node_modules', pkg)), join(modules, pkg), 'junction');
  }
  symlinkSync(join(project, 'vendor/zcc-ui'), join(modules, '@zana-ai/zcc-ui'), 'junction');
  const shippedCli = join(resources, 'zcc-cli/bin/zcc');
  const cli = existsSync(shippedCli) ? shippedCli : join(root, 'packages/cli/dist/bin/zcc');
  const page = app.window;
  const env = {
    ...process.env, HOME: home, ZCC_DATA_DIR: join(home, '.zcc'), ZCC_SERVER_URL: new URL(page.url()).origin,
    ZCC_SESSION_ID: undefined, ZCC_SESSION_TOKEN: undefined,
    ZCC_SKIP_PLUGIN_NPM: '1', NODE_PATH: '', ESBUILD_BINARY_PATH: '',
  };
  await exec(process.execPath, [cli, 'plugin', 'build'], { cwd: project, env });
  await exec(process.execPath, [cli, 'plugin', 'install', '.'], { cwd: project, env });

  await page.setViewportSize({ width: 1440, height: 900 });
  const openCockpit = () => page.locator('.nav-item', { hasText: title }).first().click();
  await openCockpit();
  const canvas = page.getByRole('region', { name: 'Delivery canvas' });
  const agenda = canvas.getByRole('region', { name: 'Demo calendar' });
  const event = agenda.getByRole('button', { name: /^Release handoff/ });

  async function openEvent() {
    await event.click();
    const detail = page.getByRole('dialog', { name: 'Release handoff' });
    await expect(detail.getByRole('link', { name: 'Join meeting' })).toHaveAttribute('href', 'https://example.com/meeting');
    await expect(detail.getByText(/Confirm rollout owners/)).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(detail).toBeHidden();
  }

  const work = canvas.locator('[data-block="work"]');
  const calendar = canvas.locator('[data-block="agenda"]');
  const size = () => calendar.evaluate(node => parseFloat((node as HTMLElement).style.height));
  const moveGrip = canvas.getByRole('button', { name: 'Move Work queue' });
  const resizeGrip = canvas.getByRole('button', { name: 'Resize from bottom Agenda' });
  const plane = canvas.locator('.zcc-canvas-plane');
  const camera = () => plane.evaluate(node => (node as HTMLElement).style.transform);
  const transform = () => work.evaluate(node => (node as HTMLElement).style.transform);
  const controls = page.getByRole('button', { name: 'Canvas controls' });
  const select = page.getByRole('button', { name: 'Select tool' });
  const hand = page.getByRole('button', { name: 'Hand tool' });
  const fit = page.getByRole('button', { name: 'Fit visible cards' });
  const cards = page.getByRole('button', { name: 'Cards', exact: true });

  await expect(controls).toHaveAttribute('aria-expanded', 'false');
  await expect(select).toHaveAttribute('aria-pressed', 'true');
  await expect(hand).toBeVisible();
  await expect(fit).toBeHidden();
  await expect(cards).toBeHidden();
  // A trackpad pinch reaches the renderer as a modified wheel event.
  await canvas.evaluate(node => node.dispatchEvent(new WheelEvent('wheel', {
    bubbles: true, cancelable: true, ctrlKey: true, deltaY: -45, clientX: 360, clientY: 210,
  })));
  await expect(controls).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByRole('button', { name: 'Zoom 109%, reset to 100%' })).toBeVisible();
  await expect(cards).toBeHidden();
  await fit.click();
  await expect(fit).toBeHidden();
  await expect(controls).toBeFocused();
  await controls.click();
  await expect(fit).toHaveAttribute('aria-pressed', 'true');
  await fit.click();
  await page.getByRole('button', { name: 'Zoom 109%, reset to 100%' }).click();
  await controls.click();
  await expect(agenda.getByRole('region', { name: 'Day timeline' })).toBeVisible();
  await openEvent();
  const items = work.getByRole('list', { name: 'Work queue items' });
  const workHeading = work.getByRole('heading', { name: 'Work queue' });
  const filters = work.getByRole('navigation', { name: 'Work status' });
  const startY = (await workHeading.boundingBox())!.y;
  const filterY = (await filters.boundingBox())!.y;
  await expect(work.getByRole('region', { name: 'Work queue' })).toHaveCSS('overflow', 'clip');
  await expect(items).toHaveCSS('scrollbar-width', 'none');
  await expect(agenda.getByRole('region', { name: 'Day timeline' })).toHaveCSS('scrollbar-width', 'none');
  await items.focus();
  await items.press('End');
  await expect.poll(() => items.evaluate(node => node.scrollTop)).toBeGreaterThan(0);
  expect((await workHeading.boundingBox())!.y).toBe(startY);
  expect((await filters.boundingBox())!.y).toBe(filterY);
  await items.press('Home');
  await expect.poll(() => items.evaluate(node => node.scrollTop)).toBe(0);
  await work.hover();
  await expect(moveGrip).toHaveCount(0);
  await expect(resizeGrip).toHaveCount(0);
  const originalWork = await transform();
  const originalHeight = await size();

  async function drag(grip: typeof moveGrip, dx: number, dy: number) {
    await grip.hover();
    const bounds = (await grip.boundingBox())!;
    const x = bounds.x + bounds.width / 2;
    const y = bounds.y + bounds.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + dx, y + dy, { steps: 5 });
    await page.mouse.up();
  }

  await controls.focus();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: 'Zoom out' })).toBeFocused();
  const summary = canvas.locator('[data-block="summary"]');
  const original = (await summary.boundingBox())!;
  await page.getByRole('button', { name: 'Zoom out' }).click();
  const smaller = (await summary.boundingBox())!;
  expect(smaller.x).toBeCloseTo(original.x, 0);
  expect(smaller.y).toBeCloseTo(original.y, 0);
  expect(smaller.width).toBeCloseTo(original.width / 1.2, 0);
  await page.getByRole('button', { name: 'Zoom 83%, reset to 100%' }).click();
  expect(await summary.boundingBox()).toEqual(original);
  await hand.click();
  await drag(moveGrip, 24, 20);
  await expect.poll(transform).not.toBe(originalWork);
  const movedWork = await transform();
  await drag(resizeGrip, 0, -155);
  await expect.poll(size).toBe(originalHeight - 155);
  await expect(agenda.getByRole('region', { name: 'Day agenda list' })).toBeVisible();
  await openEvent();

  const beforePan = await camera();
  const panKey = process.platform === 'darwin' ? 'Meta' : 'Control';
  await page.keyboard.down(panKey);
  try {
    await drag(resizeGrip, 40, 24);
  } finally {
    await page.keyboard.up(panKey);
  }
  await expect.poll(camera).not.toBe(beforePan);
  expect(await size()).toBe(originalHeight - 155);
  await controls.click();
  await expect(hand).toHaveAttribute('aria-pressed', 'true');
  await select.click();
  await work.hover();
  await expect(moveGrip).toHaveCount(0);

  await controls.click();
  await expect(select).toHaveAttribute('aria-pressed', 'true');
  await fit.click();
  await expect(fit).toHaveAttribute('aria-pressed', 'true');
  const choices = page.getByRole('region', { name: 'Cards', exact: true });
  await cards.click();
  await choices.getByRole('checkbox', { name: 'Work queue' }).uncheck();
  await expect(work).toHaveCount(0);
  expect(await size()).toBe(originalHeight - 155);
  await page.keyboard.press('Escape');
  await expect(cards).toBeFocused();
  await page.reload();
  if (!await canvas.isVisible()) await openCockpit();
  await expect(fit).toBeHidden();
  await controls.click();
  await expect(fit).toHaveAttribute('aria-pressed', 'true');
  await expect(work).toHaveCount(0);
  await cards.click();
  await expect(choices.getByRole('checkbox', { name: 'Work queue' })).not.toBeChecked();
  await choices.getByRole('button', { name: 'Show all cards' }).click();
  expect(await transform()).toBe(movedWork);
  expect(await size()).toBe(originalHeight - 155);
  await expect(agenda.getByRole('region', { name: 'Day agenda list' })).toBeVisible();
});

test('New Chat shows the animated background in Basic and respects reduced motion', async ({ app }) => {
  const page = app.window;
  await dismissConsentOverlays(page);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await selectTitlebarControl(page, page.getByTestId('basic-ui-mode-basic'));
  await expect(page.getByTestId('thread-command-input')).toBeVisible();
  const grid = page.locator('.home-panel > .aurora-grid');
  const beam = grid.locator('.aurora-grid-beam.b1');
  await expect(grid).toBeVisible();
  await expect(beam).toHaveCSS('animation-name', 'basic-new-chat-beam');
  expect(await beam.evaluate(element => {
    const animation = element.getAnimations()[0]!;
    const top = () => element.getBoundingClientRect().top;
    animation.pause();
    animation.currentTime = 0;
    const initialTop = top();
    const immediatelyVisible = getComputedStyle(element).opacity === '1'
      && initialTop >= element.parentElement!.getBoundingClientRect().top;
    animation.currentTime = 2000;
    const moved = top() > initialTop;
    animation.play();
    return { immediatelyVisible, moved };
  })).toEqual({ immediatelyVisible: true, moved: true });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect(grid).toBeVisible();
  await expect(beam).toBeHidden();
  await page.emulateMedia({ reducedMotion: 'no-preference' });

  await selectTitlebarControl(page, page.getByTestId('basic-ui-mode-advanced'));
  await expect(beam).toHaveCSS('animation-name', 'home-aurora-beam-v');
});
