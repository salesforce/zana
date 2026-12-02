// Run from the Zana checkout: node --test <plugin>/scripts/xterm-mouse.test.mjs
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { afterAll, beforeAll, test as browserTest } from 'vitest';
import { existsSync } from 'node:fs';

const { chromium } = createRequire(join(process.cwd(), 'package.json'))('@playwright/test');
const runtime = await readFile(new URL('../vendor/xterm.js', import.meta.url), 'utf8');
const css = createRequire(import.meta.url).resolve('@xterm/xterm/css/xterm.css');
const clear = '\x1b[?1006l\x1b[?1016l\x1b[?1015l\x1b[?1005l\x1b[?1003l\x1b[?1002l\x1b[?1000l\x1b[?9l';
const enable = '\x1b[?1000h\x1b[?1002h\x1b[?1003h\x1b[?1006h';
const executable = [process.env.HERDR_E2E_CHROMIUM, chromium.executablePath(), '/usr/bin/google-chrome', '/usr/bin/chromium']
  .find(path => path && existsSync(path));
const test = browserTest.skipIf(!executable);
let browser;
beforeAll(async () => { if (executable) browser = await chromium.launch({ executablePath: executable }); });
afterAll(async () => { await browser?.close(); });

async function fixture(t) {
  const page = await browser.newPage();
  t.onTestFinished(() => page.close());
  await page.setContent('<button>Toolbar</button><div id="screen"></div>');
  await page.addStyleTag({ path: css });
  const moduleUrl = 'data:text/javascript;base64,' + Buffer.from(runtime).toString('base64');
  await page.addScriptTag({ type: 'module', content: `
    import { Terminal } from ${JSON.stringify(moduleUrl)};
    window.term = new Terminal({ cols: 50, rows: 12 });
    term.open(document.querySelector('#screen'));
    window.events = [];
    term.onData(data => events.push(data));
  ` });
  await page.waitForFunction(() => !!window.term);
  const write = data => page.evaluate(data => new Promise(resolve => term.write(data, resolve)), data);
  await write('source output' + enable);
  const box = await page.locator('.xterm-screen').boundingBox();
  const cd = await page.context().newCDPSession(page);
  const { result } = await cd.send('Runtime.evaluate', { expression: 'document' });
  return {
    page, write,
    async move(cell, steps = 1) {
      await page.mouse.move(box.x + (cell + 0.5) * box.width / 50, box.y + box.height / 24, { steps });
    },
    async clearEvents() { await page.evaluate(() => { events.length = 0; }); },
    async reports() { return page.evaluate(() => events.filter(data => data.startsWith('\x1b[<'))); },
    async documentHooks() {
      const { listeners } = await cd.send('DOMDebugger.getEventListeners', { objectId: result.objectId });
      return ['mouseup', 'mousemove'].map(type => listeners.filter(l => l.type === type).length);
    },
  };
}

test('the first physical tab drag survives the reset and re-enable from Herdr', async t => {
  const f = await fixture(t);
  await f.page.getByRole('button', { name: 'Toolbar' }).focus();
  await f.move(3);
  await f.clearEvents();
  await f.page.mouse.down();
  await f.write(clear + enable);
  await f.move(16, 5);
  await f.page.mouse.up();
  const events = await f.reports();
  assert.equal(events[0], '\x1b[<0;4;1M');
  assert.ok(events.slice(1, -1).some(data => data.startsWith('\x1b[<32;')));
  assert.equal(events.at(-1), '\x1b[<0;17;1m');
  assert.equal(events.filter(data => data.endsWith('m')).length, 1);
});

test('the application can turn reporting off during a drag and select text normally afterwards', async t => {
  const f = await fixture(t);
  await f.move(2);
  await f.clearEvents();
  const initial = await f.documentHooks();
  await f.page.mouse.down();
  await f.write(clear);
  await f.move(12, 4);
  await f.page.mouse.up();
  assert.deepEqual(await f.reports(), ['\x1b[<0;3;1M']);
  assert.deepEqual(await f.documentHooks(), initial);
  await f.move(0);
  await f.page.mouse.down();
  await f.move(9, 4);
  await f.page.mouse.up();
  assert.match(await f.page.evaluate(() => term.getSelection()), /source/);
});

test('window blur and terminal disposal release document listeners even while a button is held', async t => {
  const f = await fixture(t);
  await f.move(3);
  const initial = await f.documentHooks();
  await f.page.mouse.down();
  const held = await f.documentHooks();
  assert.deepEqual(held, initial.map(count => count + 1));
  await f.page.evaluate(() => window.dispatchEvent(new Event('blur')));
  assert.deepEqual(await f.documentHooks(), initial);
  await f.clearEvents();
  await f.move(9, 3);
  await f.page.mouse.up();
  assert.deepEqual(await f.reports(), []);
  await f.page.mouse.down();
  await f.page.evaluate(() => term.dispose());
  assert.deepEqual(await f.documentHooks(), initial);
  await f.page.mouse.up();
});
