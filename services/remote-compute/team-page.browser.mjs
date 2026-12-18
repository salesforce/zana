import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { chromium, webkit } from '@playwright/test';
import { Targets } from './contracts.ts';
import { consoleServer } from './http.ts';
import { RemoteWorker } from './worker.ts';

const targets = new Targets();
const target = 'build';
const project = 'local';
const unsafe = '<img src="https://example.invalid" onerror="alert(1)">';
const revision = targets.add({ id: target, project: 'app', provider: 'fixture', account: 'test', settings: {} }, {
  identity: 'fixture', description: 'In-memory fixture', nativeThread: true,
  submit: async () => 'fixture-run', stop: async () => {}, observe: async () => ({ state: 'running' }),
  previews: async () => [unsafe],
  machine: {
    leaseMinutes: 10, checkpointFork: true, persistentCheckout: true,
    describe: () => ({ hostId: 'private-host', projectId: 'private-project', leaseExpires: Date.now() + 600000 }), create: async () => 'fixture-machine', inspect: async () => 'ready',
    reconcile: async () => 'fixture-machine', suspend: async () => {}, resume: async () => {}, release: async () => {},
    artifact: async () => Buffer.from('')
  }
});
const binding = { projectId: randomUUID(), audience: randomUUID(), revision };
const config = { ...binding, origin: 'https://connect.invalid', target, dailyLimit: 5, execution: true };
const key = () => `zrw_${randomBytes(32).toString('hex')}`;
const hash = token => createHash('sha256').update(token).digest('hex');
const owner = key(), reviewer = key(), teammate = key(), peer = key();
const people = [
  { grantId: randomUUID(), userId: 'driver', name: 'Ari', scope: 'run' },
  { grantId: randomUUID(), userId: 'reader', name: 'Jo', scope: 'review' },
  { grantId: randomUUID(), userId: 'member', name: 'Maya', scope: 'run' },
  { grantId: randomUUID(), userId: 'other', name: 'Leo', scope: 'run' }
];
config.machineGrants = [people[0].grantId, people[2].grantId];
config.peerLimit = 1;
let revoked = false;
const connect = async (url, init) => {
  assert.equal(url, `${config.origin}/api/connect/collaboration/work-check/`);
  const input = JSON.parse(init.body);
  const actor = input.hash === hash(owner) ? people[0] : !revoked && input.hash === hash(reviewer) ? people[1]
    : input.hash === hash(teammate) ? people[2] : input.hash === hash(peer) ? people[3] : null;
  if (!actor) return new Response(null, { status: 403 });
  const { grantId, userId, scope } = actor;
  return Response.json({ grantId, userId, scope, ...binding, clientProject: project, expires: Date.now() + 600000, people });
};
const worker = new RemoteWorker(':memory:', targets, 2, 24, undefined, [], config, connect);
const server = consoleServer(worker, randomBytes(32).toString('hex'));
const id = randomUUID();
const command = command => worker.team.request(owner, { target, project, command });
const edit = (action, version, fields) => command({ action, version, id, requestId: randomUUID(), ...fields });
const browser = await chromium.launch({ headless: true });
try {
  await command({ action: 'create', requestId: randomUUID(), title: 'Not shared' });
  await command({ action: 'create-machine', requestId: id, title: 'Checkout retry policy' });
  await edit('share', 1, { userId: 'reader' });
  await edit('run-machine', 2, { text: 'Check timeouts' });
  await edit('queue-machine', 3, { text: 'Review tests' });
  await edit('queue-machine', 4, { text: 'Summarize' });
  await command({ action: 'open', id });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = `http://127.0.0.1:${server.address().port}`;
  const page = await browser.newPage({ viewport: { width: 320, height: 640 }, isMobile: true, hasTouch: true, serviceWorkers: 'block' });
  page.setDefaultTimeout(6000);
  const errors = [], commands = [];
  let expectedKey, race;
  const accessActions = ['set-controls', 'restrict', 'invite-peer', 'remove-peer'];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== origin || url.search || !['/team', '/team.js', '/device/team'].includes(url.pathname)) {
      errors.push('Unexpected URL');
      return route.abort();
    }
    if (url.pathname === '/device/team') {
      const body = request.postDataJSON();
      assert.equal(request.method(), 'POST');
      assert(request.headers().authorization === `Bearer ${expectedKey}`);
      assert(!request.headers().cookie && !request.postData().includes(expectedKey));
      assert(['list', 'open', 'history', 'watch', 'comment'].includes(body.command.action)
        || (expectedKey === owner && accessActions.includes(body.command.action)));
      if (race && body.command.action === 'set-controls') {
        await race();
        race = undefined;
      }
      commands.push(body.command);
    }
    return route.continue();
  });
  const login = async (token, local = project) => {
    expectedKey = token;
    await page.fill('#project', local);
    await page.fill('#target', target);
    await page.fill('#key', token);
    await page.click('#login button');
    assert.equal(await page.inputValue('#key'), '');
  };
  const fits = async () => assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.coverage.startJSCoverage();
  await page.goto(`${origin}/team`);
  await login('not-a-work-key');
  assert.equal(commands.length, 0);
  await login(reviewer, 'wrong-project');
  await page.locator('#login').waitFor();
  await login(reviewer);
  await page.click('#queued');
  assert.equal(await page.locator('#rooms button').count(), 1);
  assert(!(await page.content()).includes('Not shared'));
  await page.click('#rooms button');
  await page.getByText('2 viewing', { exact: false }).waitFor();
  await page.click('#presence');
  assert.match(await page.innerText('#members'), /Manages sharing · Controls runs/);
  assert.equal(await page.locator('.edit').count(), 0);
  assert.match(await page.innerText('#members'), /Jo \(you\)\s+Read and comment · Review grant/);
  assert.doesNotMatch(await page.innerText('#members'), /reviewer|investigator|helper|decide approvals/);
  assert.equal(await page.locator('#queue li:visible').count(), 2);
  assert.match(await page.innerText('#phase'), /queued/);
  await fits();
  await page.click('#older');
  await page.locator('#latest').waitFor();
  assert.match(await page.innerText('#events'), /create/);
  assert.equal(commands.find(item => item.action === 'history').before, 2);
  await worker.tick();
  await page.locator('#progress').getByText(unsafe).waitFor();
  assert.match(await page.innerText('#phase'), /running/);
  assert.match(await page.innerText('#members'), /Steer · Answer questions · Decide approvals/);
  assert.doesNotMatch(await page.locator('#members li').last().innerText(), /steer|approve|answer questions/i);
  assert.match(await page.innerText('#events'), /create/);
  await page.click('#latest');
  await page.fill('#text', unsafe);
  await page.click('#post');
  await page.getByText('Comment posted.').waitFor();
  assert.match(await page.innerText('#events'), /<img/);
  assert.equal(await page.locator('img').count(), 0);
  assert.equal((await command({ action: 'open', id })).events.at(-1).actor, 'reader');
  await page.fill('#text', 'Race');
  await edit('comment', 6, { text: 'Concurrent edit' });
  await page.locator('#events').getByText('Concurrent edit').waitFor();
  await page.click('#post');
  await page.getByText(/Not posted/).waitFor();
  assert.equal(await page.inputValue('#text'), 'Race');
  assert.match(await page.innerText('#events'), /Concurrent edit/);
  assert.deepEqual(commands.filter(item => item.action === 'comment').map(item => item.version), [5, 6]);
  assert(commands.some(item => item.action === 'watch' && item.cursor > 0));
  assert.deepEqual(await page.evaluate(() => [localStorage.length, sessionStorage.length, document.cookie]), [0, 0, '']);
  assert(!(await page.content()).includes(reviewer));
  await fits();
  await page.click('#back');
  await page.click('#all');
  await page.setViewportSize({ width: 1080, height: 780 });
  await page.click('#refresh');
  await page.click('#rooms button');
  await page.locator('#live').getByText('Live').waitFor();
  await fits();
  await edit('unshare', 7, { userId: 'reader' });
  await page.locator('#login').waitFor();
  assert(!(await page.content()).includes('Checkout retry policy'));
  await login(reviewer);
  await page.getByText('No rooms shared yet.').waitFor();
  await page.click('#queued');
  await page.getByText('No queued work.').waitFor();
  await page.click('#lock');
  const run = (await command({ action: 'open', id })).run;
  await edit('share', 8, { userId: 'member' });
  await edit('share', 9, { userId: 'other' });
  await login(owner);
  await page.fill('#search', 'absent');
  await page.getByText('No matching rooms.').waitFor();
  await page.fill('#search', 'RETRY');
  await page.click('#rooms button');
  await page.locator('#live').getByText('Live').waitFor();
  await page.getByText('Requires machine access for controls').waitFor();
  assert.equal(await page.locator('.edit').count(), 1);
  const editMember = page.getByRole('button', { name: 'Edit access for Maya (member)' });
  await editMember.click();
  await fits();
  assert(await page.isDisabled('#save'));
  await page.check('[value=answer]');
  assert(await page.isDisabled('#peer'));
  await edit('comment', 10, { text: 'Updated agenda' });
  await page.getByText(/Room changed/).waitFor();
  assert(await page.isDisabled('#save'));
  await page.keyboard.press('Escape');
  await editMember.click();
  await page.check('[value=approve]');
  race = () => edit('comment', 11, { text: 'Additional edit' });
  await page.click('#save');
  await page.getByText(/Change rejected/).waitFor();
  await page.getByText('Additional edit').waitFor();
  await page.fill('#text', 'Unsent draft');
  await editMember.click();
  assert(!(await page.isChecked('[value=approve]')));
  await page.check('[value=answer]');
  await page.check('[value=steer]');
  await page.click('#save');
  await page.locator('#members').getByText('Steer · Answer questions', { exact: true }).waitFor();
  assert.equal(await page.inputValue('#text'), 'Unsent draft');
  await editMember.click();
  await page.click('#peer');
  await page.locator('#members').getByText(/Parallel thread/).waitFor();
  await editMember.click();
  await page.click('#clear');
  await page.click('#save');
  await page.locator('#members').getByText('Parallel thread', { exact: true }).waitFor();
  await page.setViewportSize({ width: 320, height: 640 });
  await editMember.click();
  await fits();
  await page.click('#peer');
  await page.getByText(/This stops active parallel work for Maya/).waitFor();
  await fits();
  await page.keyboard.press('Escape');
  assert.equal(commands.filter(item => item.action === 'remove-peer').length, 0);
  await editMember.click();
  await page.click('#peer');
  await page.click('#confirmRemoval');
  await page.locator('#members').getByText('Read and comment', { exact: true }).waitFor();
  const writes = commands.filter(item => accessActions.includes(item.action));
  assert.deepEqual(writes.map(item => item.action), ['set-controls', 'set-controls', 'invite-peer', 'restrict', 'remove-peer']);
  assert.deepEqual(writes.map(item => item.version), [11, 12, 13, 14, 15]);
  assert.deepEqual(writes[1].controls, ['steer', 'answer']);
  assert(writes.every(item => item.run === run && item.id === id && item.userId === 'member'));
  await editMember.click();
  await page.click('#cancel');
  for (let i = 0; i < 4; i++) {
    const userId = `person-${i}`;
    people.push({ grantId: randomUUID(), userId, name: 'Sam', scope: 'review' });
    await edit('share', 16 + i, { userId });
  }
  await page.click('#refresh');
  await page.fill('#peopleSearch', 'unmatched');
  await page.getByText('No matching members.').waitFor();
  await page.fill('#peopleSearch', 'PERSON-3');
  assert.equal(await page.locator('#members li').count(), 1);
  assert.match(await page.innerText('#members'), /Sam · person-3/);
  await page.fill('#peopleSearch', 'Maya');
  await editMember.click();
  await page.keyboard.press('Escape');
  assert(await editMember.evaluate(button => document.activeElement === button));
  await page.click('#lock');
  assert.equal(await page.inputValue('#peopleSearch'), '');
  assert(!(await page.content()).includes('Maya'));
  assert.equal(await page.inputValue('#search'), '');
  assert.equal(await page.inputValue('#text'), '');
  const script = (await page.coverage.stopJSCoverage()).find(entry => entry.url === `${origin}/team.js`);
  await page.reload();
  await page.locator('#login').waitFor();
  assert.equal(await page.inputValue('#key'), '');
  await login(reviewer);
  await page.getByText('No rooms shared yet.').waitFor();
  await page.click('#lock');
  await runConcurrentChecks(browser, origin, errors);
  revoked = true;
  await login(reviewer);
  await page.getByText(/Team access unavailable/).waitFor();
  assert.deepEqual(errors, []);
  const bytes = new Uint8Array(script.source.length);
  for (const block of script.functions) {
    for (const range of block.ranges) bytes.fill(Number(range.count > 0), range.startOffset, range.endOffset);
  }
  const covered = bytes.reduce((sum, value) => sum + value, 0) / bytes.length;
  assert(covered >= 0.8);
  console.log(`Team browser passed: mobile + desktop, ${Math.floor(covered * 100)}% JS byte coverage`);
} finally {
  await browser.close();
  server.close();
  server.closeAllConnections();
  worker.close();
}

// Two engines and four isolated sessions share a controller and a single running job.
async function runConcurrentChecks(browser, origin, errors) {
  const safari = await webkit.launch({ headless: true });
  const pages = [];
  const room = page => page.locator(`[data-room="${id}"]`);
  const version = async () => (await command({ action: 'open', id })).version;
  async function join(engine, token, width) {
    const page = await engine.newPage({ viewport: { width, height: 760 }, serviceWorkers: 'block' });
    pages.push(page);
    page.setDefaultTimeout(12000);
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(`${origin}/team`);
    await page.fill('#project', project);
    await page.fill('#target', target);
    await page.fill('#key', token);
    await page.click('#login button');
    await room(page).click();
    await page.locator('#room').waitFor();
    return page;
  }
  try {
    await edit('share', await version(), { userId: 'reader' });
    const [driver, member, reader, other] = await Promise.all([
      join(browser, owner, 1280), join(browser, teammate, 1100),
      join(safari, reviewer, 375), join(safari, peer, 820)
    ]);
    const clients = [driver, member, reader, other];
    await Promise.all(clients.map(page => page.locator('#live').getByText('Live').waitFor()));
    await driver.click('#refresh');
    await driver.locator('#presence').getByText('4 viewing').waitFor();
    for (const page of [member, reader, other]) assert.equal(await page.locator('.edit').count(), 0);
    const initial = await version();
    const drafts = clients.map((_, i) => `Simultaneous message ${i} 🌏`);
    await Promise.all(clients.map((page, i) => page.fill('#text', drafts[i])));
    await Promise.all(clients.map(page => page.click('#post')));
    await Promise.all(clients.map(page => page.locator('#notice').getByText(/Comment posted|Not posted/).waitFor()));
    const results = await Promise.all(clients.map(page => page.inputValue('#text')));
    assert.equal(results.filter(text => !text).length, 1);
    assert.equal(await version(), initial + 1);
    for (const [i, draft] of results.entries()) {
      if (draft) assert.equal(draft, drafts[i]);
      await clients[i].fill('#text', '');
    }
    console.log('Simultaneous comments passed in four sessions');
    await driver.fill('#text', 'Private pending draft');
    await driver.getByText('Not shared').click();
    await driver.locator('#title').getByText('Not shared').waitFor();
    assert.equal(await driver.inputValue('#text'), '');
    await room(driver).click();
    await driver.locator('#room').waitFor();
    assert.equal(await driver.inputValue('#text'), 'Private pending draft');
    await driver.fill('#text', '');
    for (let i = 0; i < 8; i++) {
      await driver.getByText('Not shared').click();
      await room(driver).click();
    }
    await driver.locator('#live').getByText('Live').waitFor();
    console.log('Room isolation and fast switching passed');
    // Wait until the first tab really holds the long poll, independent of response timing.
    await member.waitForRequest(request => request.url().endsWith('/device/team') && request.postDataJSON().command.action === 'watch');
    const duplicate = await join(browser, teammate, 1024);
    await duplicate.locator('#live').getByText('Polling').waitFor();
    await member.click('#lock');
    await duplicate.locator('#live').getByText('Live').waitFor();
    console.log('Same-account watcher recovery passed');
    await driver.getByRole('button', { name: /Edit access for Maya/ }).click();
    await driver.check('[value=answer]');
    await driver.click('#save');
    await duplicate.locator('#members li').filter({ hasText: 'Maya' }).getByText('Answer questions').waitFor();
    await duplicate.fill('#text', 'Keep this until revoked');
    await edit('unshare', await version(), { userId: 'member' });
    await duplicate.locator('#login').waitFor();
    assert.equal(await duplicate.inputValue('#text'), '');
    assert(!(await duplicate.content()).includes('Checkout retry policy'));
    await driver.locator('#members li').filter({ hasText: 'Maya' }).waitFor({ state: 'detached' });
    await reader.locator('#events').getByText('Removed member', { exact: false }).waitFor();
    await reader.fill('#text', 'Still here');
    await reader.click('#post');
    await driver.locator('#events').getByText('Still here').waitFor();
    console.log('Live permission updates and selective revocation passed');
    await driver.fill('#text', 'Before locking');
    await driver.click('#lock');
    await driver.fill('#project', project);
    await driver.fill('#target', target);
    await driver.fill('#key', owner);
    await driver.click('#login button');
    await room(driver).click();
    await driver.locator('#room').waitFor();
    assert.equal(await driver.inputValue('#text'), '');
    const widths = [320, 360, 390, 600, 720, 721, 800, 960, 961, 1024, 1280, 1600];
    for (const width of widths) {
      await driver.setViewportSize({ width, height: 640 });
      assert(await driver.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `Overflow at ${width}`);
    }
    let attempts = 0;
    await driver.route('**/device/team', async route => {
      if (route.request().postDataJSON().command.action !== 'comment') return route.continue();
      attempts++;
      await route.fetch();
      await route.abort('failed');
    });
    const before = await version();
    await driver.fill('#text', 'Lost acknowledgement');
    await driver.click('#post');
    await driver.locator('#login').waitFor();
    assert.equal(attempts, 1);
    assert.equal(await version(), before + 1);
    assert.equal(await driver.inputValue('#text'), '');
    assert(!(await driver.content()).includes('Lost acknowledgement'));
    console.log('Draft cleanup, 12 widths and lost acknowledgement passed');
  } finally {
    await Promise.all(pages.map(page => page.close()));
    await safari.close();
  }
}
