import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mock } from 'node:test';
import { loadModalSdk, modalTransport } from './adapters/modal-transport.ts';

for (const key of Object.keys(process.env)) if (key.startsWith('MODAL_')) delete process.env[key];
process.env.MODAL_CONFIG_PATH = '/dev/null';
process.env.MODAL_SERVER_URL = 'http://127.0.0.1:1';
process.env.MODAL_LOGLEVEL = 'error';
const requireSdk = createRequire(new URL('../../.tmp/modal-adapter/loader.js', import.meta.url));
const { ClientError, Status } = requireSdk('nice-grpc');
const definitions = requireSdk('nice-grpc/lib/service-definitions');
const factory = requireSdk('nice-grpc/lib/client/ClientFactory');
const { normalizeServiceDefinition } = definitions;
const { createClientFactory } = factory;
const codecs = new Map();
mock.method(definitions, 'normalizeServiceDefinition', service => {
  const methods = normalizeServiceDefinition(service);
  for (const method of Object.values(methods)) codecs.set(method.path, method);
  return methods;
});
mock.method(factory, 'createClientFactory', () => createClientFactory().use(offline));

const account = { tokenId: 'fixture-id', tokenSecret: 'fixture-only', appName: 'smoke', image: 'im-base', relayHost: 'relay.example.org' };
const signal = AbortSignal.timeout(15_000);
const input = { image: account.image, key: `zana-${'1'.repeat(32)}`, cpu: 1.5, memoryMiB: 2048, minutes: 10 };
const calls = [];
const creations = [];
const files = [];
let stopped = false;
let snapshot;
const jwt = `e30.${Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600 })).toString('base64url')}.fixture`;

async function* offline(call, { metadata }) {
  const { path } = call.method;
  const codec = codecs.get(path);
  const decode = data => codec.requestDeserialize(codec.requestSerialize(data));
  const reply = data => codec.responseDeserialize(codec.responseSerialize(data));
  const name = path.split('/').at(-1);
  const fail = code => { throw new ClientError(path, code, 'fixture error'); };
  const request = call.requestStream ? (await Array.fromAsync(call.request, decode)) : decode(call.request);
  calls.push({ name, request });
  if (path.startsWith('/modal.client.')) {
    assert.equal(metadata.get('x-modal-token-id'), account.tokenId);
    assert.equal(metadata.get('x-modal-token-secret'), account.tokenSecret);
  } else {
    assert.equal(metadata.get('x-modal-token-secret'), undefined);
    assert.equal(metadata.get('authorization'), `Bearer ${jwt}`);
  }
  const current = creations.at(-1);
  const sandboxId = `sb-fixture${creations.length}`;
  switch (name) {
    case 'AuthTokenGet': return reply({ token: jwt });
    case 'AppGetOrCreate': return reply({ appId: 'ap-smoke' });
    case 'ImageFromId': return reply({ imageId: request.imageId });
    case 'SecretGetOrCreate': return reply({ secretId: 'st-remote' });
    case 'SandboxGetFromNameV2':
      if (request.appName !== account.appName || request.sandboxName !== current?.definition.name) fail(Status.NOT_FOUND);
      return reply({ sandboxId });
    case 'SandboxCreateV2':
      creations.push(request);
      if (creations.length === 3) fail(Status.UNAVAILABLE);
      stopped = false;
      return reply({ sandboxId: `sb-fixture${creations.length}` });
    case 'SandboxTagsGetV2':
      if (request.sandboxId !== sandboxId) fail(Status.NOT_FOUND);
      return reply({ tags: current.tags });
    case 'SandboxWaitV2': return reply(stopped ? { result: { status: 3 } } : {});
    case 'SandboxGetTaskIdV2': return reply({ taskId: 'ta-fixture' });
    case 'SandboxGetCommandRouterAccess': return reply({ url: 'https://127.0.0.1:1', jwt });
    case 'TaskExecStart': case 'TaskExecStdinWrite': return reply({});
    case 'TaskExecStdinWriteStream':
      files.push(Buffer.concat(request.flatMap(chunk => chunk.data ? [chunk.data] : [])));
      return reply({});
    case 'TaskExecStdioRead': yield reply({ data: Buffer.from('output') }); return;
    case 'TaskExecWait': return reply({ code: 0 });
    case 'TaskSnapshotFilesystem': snapshot = 'im-snapshot'; return reply({ imageId: snapshot });
    case 'SandboxTerminateV2': stopped = true; return reply({});
    case 'ImageDelete':
      if (request.imageId !== snapshot) fail(Status.NOT_FOUND);
      snapshot = undefined;
      return reply({});
    default: throw new Error(`Unexpected RPC: ${name}`);
  }
}

try {
  const sdk = loadModalSdk();
  const create = agent => modalTransport({ ...account, model: { agent, secret: 'model-key' } }, sdk);
  const machine = create('claude-code');
  await machine.preflight(signal);
  assert.equal(calls.find(call => call.name === 'ImageFromId').request.imageId, account.image);
  const id = await machine.create(input, signal);
  assert.equal(await machine.find(input.key, signal), id);
  assert.equal(await machine.create(input, signal), id);
  assert.equal(creations.length, 1);
  const { definition } = creations[0];
  assert.equal(definition.timeoutSecs, 600);
  assert.equal(definition.resources.milliCpuMax, 1500);
  assert.equal(definition.resources.memoryMbMax, 2048);
  assert.equal(await machine.inspect(id, signal), 'running');
  assert.equal(await machine.inspect('sb-absent', signal), 'missing');
  const bytes = Buffer.from([1, 0, 255]);
  assert.equal(await machine.exec(id, ['node', 'run.js'], bytes, signal), 'output');
  assert.deepEqual(calls.find(call => call.name === 'TaskExecStart').request.commandArgs, ['node', 'run.js']);
  assert.deepEqual(Buffer.from(calls.find(call => call.name === 'TaskExecStdinWrite').request.data), bytes);
  await machine.write(id, '/dev/shm/host.tgz', bytes, signal);
  assert.deepEqual(files, [bytes]);
  const image = await machine.snapshot(id, 2, signal);
  assert.equal(calls.find(call => call.name === 'TaskSnapshotFilesystem').request.ttlSeconds, 172800);
  await machine.terminate(id, signal);
  assert.equal(await machine.inspect(id, signal), 'stopped');
  const restored = create('codex');
  await restored.create({ ...input, key: `zana-${'2'.repeat(32)}`, image }, signal);
  assert.equal(creations[1].definition.imageId, 'im-snapshot');
  for (const [index, domain, headers] of [
    [0, 'api.anthropic.com', { 'x-api-key': '$ANTHROPIC_API_KEY' }],
    [1, 'api.openai.com', { Authorization: 'Bearer $OPENAI_API_KEY' }]
  ]) {
    const { definition: { outboundPolicy }, secretSources } = creations[index];
    assert.equal(outboundPolicy.tlsDecryption.allowed, true);
    assert.equal(outboundPolicy.routes.length, 3);
    const [model, bootstrap, fallback] = outboundPolicy.routes;
    assert.deepEqual(model.https.domains, [domain]);
    assert.deepEqual(model.https.headerReplacements, [{ secretId: 'st-remote', headers }]);
    assert.deepEqual(bootstrap.tls.domains, ['github.com', account.relayHost]);
    assert.ok(fallback.any.redirect.block);
    assert.equal(secretSources.length, 1);
    assert.equal(secretSources[0].secretId, undefined);
    assert.ok(Object.values(secretSources[0].env.contents).every(value => value === 'injected-by-egress-proxy'));
  }
  await machine.deleteSnapshot(image, signal);
  await machine.deleteSnapshot(image, signal);
  assert.equal(snapshot, undefined);
  const uncertain = { ...input, key: `zana-${'3'.repeat(32)}` };
  await assert.rejects(machine.create(uncertain, signal), /Modal create failed/);
  assert.equal(creations.length, 3);
  assert.equal(await machine.find(uncertain.key, signal), 'sb-fixture3');
  assert.ok(!JSON.stringify(calls).includes(account.tokenSecret));
  console.log(`Modal 0.12.0 offline SDK smoke passed (${calls.length} protobuf RPCs)`);
} finally {
  mock.restoreAll();
}
