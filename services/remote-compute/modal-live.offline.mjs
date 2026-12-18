import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { qualify } from './modal-live.mjs';

const args = ['--confirm-paid-modal'];
const env = {
  ZANA_MODAL_LIVE_TOKEN_ID: 'fake-id', ZANA_MODAL_LIVE_TOKEN_SECRET: 'fake-secret',
  ZANA_MODAL_LIVE_APP: 'test', ZANA_MODAL_LIVE_IMAGE: 'im-fixture'
};

test('the real CLI refuses absent consent or credentials without using ambient Modal settings', () => {
  const script = fileURLToPath(new URL('./modal-live.mjs', import.meta.url));
  for (const [flags, settings] of [[[], env], [args, { MODAL_TOKEN_ID: 'fake-id', MODAL_TOKEN_SECRET: 'fake-secret' }]]) {
    const result = spawnSync(process.execPath, [script, ...flags], { env: { ...settings }, encoding: 'utf8', timeout: 5000 });
    assert.equal(result.status, 2);
    assert.match(result.stderr, /Refused:/);
    assert.doesNotMatch(result.stderr + result.stdout, /fake-|Disposable/);
  }
});

test('invalid inputs never construct a client', async () => {
  let opened = false;
  for (const [flags, settings] of [
    [[], env], [[...args, '--extra'], env], [['--live'], env], [args, { ...env, ZANA_MODAL_LIVE_IMAGE: 'registry/test' }],
    ...Object.keys(env).map(key => [args, { ...env, [key]: ' ' }])
  ]) {
    assert.equal(await qualify(flags, settings, () => { opened = true; }, new AbortController().signal, () => {}), 2);
  }
  assert.equal(opened, false);
});

async function simulate(failure) {
  const controller = new AbortController();
  const log = [];
  const machines = new Map();
  const stopped = new Set();
  const deleted = [];
  const images = [];
  const leak = () => { throw new Error('fake-secret fake-id sensitive-output'); };
  let writes = 0;
  let saved;
  const fake = {
    async preflight() { if (failure === 'preflight') leak(); },
    async find(key) { return failure === 'collision' ? 'sb-existing' : machines.get(key); },
    async create({ key, image, cpu, memoryMiB, minutes }) {
      assert.match(key, /^zana-[a-f0-9]{32}$/);
      assert.deepEqual([cpu, memoryMiB, minutes], [0.5, 1024, 3]);
      assert.equal(machines.size, stopped.size);
      images.push(image);
      machines.set(key, failure === 'reused' ? 'sb-1' : `sb-${images.length}`);
      if (failure === 'ambiguous') leak();
      return machines.get(key);
    },
    async inspect(id) { return stopped.has(id) ? 'stopped' : 'running'; },
    async write(id, path, data) { writes++; saved = { path, data }; },
    async exec(id, argv, stdin) {
      assert.deepEqual(argv, ['/bin/cat', saved.path, '-']);
      if (failure === 'read' && images.length === 2) return 'sensitive-output';
      return Buffer.concat([saved.data, stdin]).toString();
    },
    async snapshot(id, days) {
      assert.equal(days, 1);
      if (failure === 'abort') controller.abort();
      return failure === 'base' ? env.ZANA_MODAL_LIVE_IMAGE : 'im-copy';
    },
    async terminate(id, signal) {
      signal.throwIfAborted();
      if (failure === 'terminate') leak();
      stopped.add(id);
    },
    async deleteSnapshot(image, signal) {
      signal.throwIfAborted();
      deleted.push(image);
      if (failure === 'delete') leak();
    }
  };
  const code = await qualify(args, env, account => {
    assert.deepEqual(Object.keys(account).sort(), ['appName', 'image', 'tokenId', 'tokenSecret']);
    return fake;
  }, controller.signal, line => log.push(line));
  assert.doesNotMatch(log.join('\n'), /fake-|sensitive-output/);
  return { code, images, writes, stopped: [...stopped], deleted };
}

test('writes once, restores into a distinct lease and checks the original bytes', async () => {
  assert.deepEqual(await simulate(), {
    code: 0, images: ['im-fixture', 'im-copy'], writes: 1, stopped: ['sb-1', 'sb-2'], deleted: ['im-copy']
  });
  assert.equal((await simulate('reused')).code, 1);
});

test('refuses collisions, reconciles ambiguous creates and never deletes the base image', async () => {
  for (const failure of ['preflight', 'collision', 'ambiguous', 'base']) {
    const result = await simulate(failure);
    assert.equal(result.code, 1);
    assert.deepEqual(result.deleted, []);
    const allocated = ['ambiguous', 'base'].includes(failure);
    assert.deepEqual(result.images, allocated ? ['im-fixture'] : []);
    assert.deepEqual(result.stopped, allocated ? ['sb-1'] : []);
  }
});

test('still cleans up on cancellation and verification failure; cleanup failures cannot pass', async () => {
  for (const failure of ['abort', 'read', 'terminate', 'delete']) {
    const result = await simulate(failure);
    assert.equal(result.code, 1);
    assert.deepEqual(result.deleted, ['im-copy']);
    assert.equal(result.images.length, ['abort', 'terminate'].includes(failure) ? 1 : 2);
    assert.equal(result.stopped.length, failure === 'terminate' ? 0 : result.images.length);
  }
});
