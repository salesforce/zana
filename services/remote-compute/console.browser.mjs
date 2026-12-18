import { chromium } from '@playwright/test';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { strict as assert } from 'node:assert';
import { Targets } from './contracts.ts';
import { consoleServer } from './http.ts';
import { RemoteWorker } from './worker.ts';

const targets = new Targets();
const key = randomBytes(32).toString('hex');
let machine = 'ready';
let attempts = 0;
targets.add({ id: 'fixture', project: 'storefront', provider: 'sandbox', account: 'example', settings: {} }, {
  identity: 'fixture', description: 'Fixture only', submit: async () => 'task',
  observe: async () => ({ state: 'succeeded', summary: 'Done' }),
  machine: {
    leaseMinutes: 10, create: async () => 'box', inspect: async () => machine, reconcile: async () => 'box',
    suspend: async () => { machine = 'paused'; }, resume: async () => { machine = 'ready'; },
    release: async () => {
      if (++attempts === 1) throw new Error('Provider temporarily offline');
      machine = 'released';
    }
  }
});
const worker = new RemoteWorker(':memory:', targets, 2, 24, undefined, [{ account: 'example', capacity: 1, dailyLimit: 3 }]);
const server = consoleServer(worker, key, { propose: async () => [{ target: 'fixture', prompt: 'Run a test' }] });
const browser = await chromium.launch();
try {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  await page.fill('#key', key);
  await page.getByText('Connect', { exact: true }).click();
  await page.fill('#prompt', 'Review this project');
  await page.click('#plan');
  await page.getByText('Use draft').click();
  await page.click('#pairing summary');
  await page.fill('#label', 'Test device');
  page.once('dialog', dialog => dialog.accept());
  await page.click('#pair');
  await page.locator('#secret').waitFor();
  const deviceKey = await page.inputValue('#secret');
  assert.equal(worker.device(deviceKey).access, 'monitor');
  await page.click('#forget');
  assert.equal(await page.inputValue('#secret'), '');
  await page.getByText('Revoke', { exact: true }).click();
  await page.getByText('No paired devices.').waitFor();
  assert.throws(() => worker.device(deviceKey));
  await page.check('#agent');
  page.once('dialog', dialog => dialog.accept());
  await page.click('#pair');
  await page.locator('#secret').waitFor();
  assert.equal(worker.device(await page.inputValue('#secret')).access, 'agent');
  assert.equal(await page.isChecked('#monitor'), true);
  await page.click('#forget');
  await page.check('#compute');
  page.once('dialog', dialog => dialog.accept());
  await page.click('#pair');
  await page.locator('#secret').waitFor();
  assert.equal(worker.device(await page.inputValue('#secret')).access, 'compute');
  await page.click('#forget');
  await page.click('#review');
  await page.click('#back');
  assert.equal(worker.status().runs.length, 0);
  await page.click('#review');
  await page.click('#confirm');
  await page.getByText('fixture · queued').waitFor();
  await worker.tick();
  await worker.tick();
  await page.click('#refresh');
  await page.getByText('Done', { exact: true }).waitFor();
  await page.getByText('example · 0/1 slots · 1/3 today').waitFor();
  const remove = page.getByRole('button', { name: 'Delete machine' });
  page.once('dialog', dialog => dialog.dismiss());
  await remove.click();
  assert.equal(attempts, 0);
  page.once('dialog', async dialog => {
    assert.match(dialog.message(), /retry up to three times/);
    await dialog.accept();
  });
  await remove.click();
  await page.getByText(/outcome uncertain/).waitFor();
  await page.click('#refresh');
  await page.getByText(/release · attempt 1 of 4 · retry after/).waitFor();
  assert.equal(await page.getByRole('button', { name: 'Reconcile' }).count(), 0);
  await worker.tick(worker.status().runs[0].cleanup.next);
  await page.click('#refresh');
  await page.getByText('fixture · succeeded · released').waitFor();
  assert.equal(attempts, 2);
  await page.fill('#prompt', 'Daily checks');
  await page.check('[value=cron]');
  await page.click('#review');
  await page.click('#confirm');
  await page.getByText('Pause', { exact: true }).click();
  await page.getByText('Paused', { exact: true }).waitFor();
  assert.equal(worker.status().schedules[0].paused, true);
  assert.equal(await page.evaluate(() => document.body.scrollWidth), 390);
  await page.click('#freeze');
  await page.getByText('Resume admission').waitFor();
  assert.equal(worker.frozen, true);
  await page.click('#logout');
  await page.locator('#key').waitFor();
  assert.deepEqual(errors, []);
  console.log('Remote console private-browser smoke passed');
} finally {
  await browser.close();
  server.close();
  worker.close();
}
