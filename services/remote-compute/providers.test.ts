import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import type { MachineTransport, RemoteProviderRegistration, RemoteSandboxBackend } from '../../packages/plugin-sdk/src/remote-compute.js';
import { configure } from './main.js';
import { providers } from './providers.js';

const target = { id: 'research', project: 'app', provider: 'private-cloud', account: 'compute', settings: {
  port: '17880', repository: 'demo/app', ref: 'main', image: 'registry.test/app:v2', agent: 'other-agent',
  relayHost: 'relay.example.org', minutes: '45', region: 'west', sourceAccount: 'git'
} };

function fixture() {
  const transport = {
    preflight: vi.fn(async () => {}), create: vi.fn(async () => 'node-1'), inspect: vi.fn(async () => 'running' as const),
    find: vi.fn(async () => undefined), exec: vi.fn(async () => ''), write: vi.fn(async () => {}),
    snapshot: vi.fn(async () => 'backup-1'), deleteSnapshot: vi.fn(async () => {}), terminate: vi.fn(async () => {}), close: vi.fn()
  } satisfies MachineTransport;
  const connection = { accountIdentity: 'tenant-west', capacity: { cpu: 1.5, memoryMiB: 3072 }, transport, accepts: () => true };
  const configure = vi.fn<RemoteSandboxBackend['configure']>(input => {
    expect(input.credential()).toBe('compute-secret');
    return connection;
  });
  const backend = { id: target.provider, version: 1, configure } satisfies RemoteSandboxBackend;
  const credential = vi.fn((account: string) => `${account}-secret`);
  const store = () => { throw new Error('Unexpected allocation'); };
  const registry = providers(credential, store, { sandboxes: [backend] }, { product: async () => Response.json({ connectMachines: true }) });
  return { registry, backend, transport, connection, credential, store };
}

it('routes only backend settings and bound compute credentials, not checkout policy or source secrets', async () => {
  const { registry, backend, transport, credential } = fixture();
  const instance = registry.create(target);
  expect(backend.configure.mock.calls[0][0]).toEqual({ image: target.settings.image, agent: 'other-agent',
    relayHost: target.settings.relayHost, settings: { region: 'west' }, credential: expect.any(Function) });
  expect(credential.mock.calls).toEqual([['git'], ['compute']]);
  const signal = AbortSignal.timeout(3000);
  await instance.preflight!({ requestId: randomUUID(), signal });
  expect(transport.preflight).toHaveBeenCalledWith(signal);
  expect(transport.create).not.toHaveBeenCalled();
  expect(instance.description).toContain('private-cloud · other-agent');
  expect(JSON.stringify(instance)).not.toContain('secret');
});

it('rejects unsafe common settings before provider setup and duplicate secrets before allocation', () => {
  const { registry, backend, credential } = fixture();
  const invalid: Record<string, string>[] = [{ relayHost: 'http://localhost' }, { sourceAccount: '../other' }, { minutes: '0' }, { fork: 'patch' }];
  for (const override of invalid) {
    expect(() => registry.create({ ...target, settings: { ...target.settings, ...override } })).toThrow();
  }
  expect(backend.configure).not.toHaveBeenCalled();
  expect(credential).not.toHaveBeenCalled();
  credential.mockReturnValue('compute-secret');
  expect(() => registry.create(target)).toThrow('Separate source');
});

it('refuses incomplete transports and bad capacities, closing rejected connections', () => {
  const { registry, backend, connection, transport } = fixture();
  for (const override of [{ accountIdentity: '' }, { capacity: { cpu: 0, memoryMiB: 1024 } },
    { transport: { ...transport, find: null } }, { transport: { ...transport, restore: true } }, { accepts: null }]) {
    backend.configure.mockReturnValueOnce({ ...connection, ...override } as typeof connection);
    expect(() => registry.create(target)).toThrow();
  }
  expect(transport.close).toHaveBeenCalledTimes(5);
});

it('rejects provider collisions, unsupported versions and invalid factories without opening clients', () => {
  const { backend, store, credential } = fixture();
  for (const override of [{ id: 'modal' }, { id: '../bad' }, { version: 2 }, { configure: null }]) {
    expect(() => providers(credential, store, { sandboxes: [{ ...backend, ...override } as RemoteSandboxBackend] })).toThrow();
  }
  expect(() => providers(credential, store, { sandboxes: [backend], tasks: [
    { version: 1, id: backend.id, create: () => { throw new Error(); } }
  ] })).toThrow('duplicate');
  expect(credential).not.toHaveBeenCalled();
  expect(backend.configure).not.toHaveBeenCalled();
});

it('loads reviewed sandbox and task registrations from the service entry point and closes them on failure or shutdown', () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'provider-runtime-')));
  const write = (file: string, value: string) => writeFileSync(join(root, file), value, { mode: 0o600 });
  const { backend, transport } = fixture();
  const close = vi.fn();
  const task: RemoteProviderRegistration = { version: 1, id: 'external-task', create: () => ({ identity: 'external', description: 'Task',
    submit: async () => 'task-1', observe: async () => ({ state: 'running' }), close }) };
  const config = { port: 18796, capacity: 2, targets: [target, { ...target, id: 'hosted', provider: task.id, settings: {} }] };
  const extensions = { sandboxes: [backend], tasks: [task] };
  try {
    write('operator.key', randomBytes(32).toString('hex'));
    write('account-compute.key', 'compute-secret');
    write('account-git.key', 'git-secret');
    write('config.json', JSON.stringify(config));
    expect(() => configure(root)).toThrow('Unknown or retired');
    expect(() => configure(root, { sandboxes: [backend] })).toThrow('Unknown or retired');
    expect(transport.close).toHaveBeenCalledOnce();
    const { worker } = configure(root, extensions);
    try {
      expect(worker.targets.list()).toMatchObject([
        { provider: backend.id, machine: true, leaseMinutes: 45, artifacts: true }, { provider: task.id, machine: false }
      ]);
    } finally { worker.close(); }
    worker.close();
    expect(transport.close).toHaveBeenCalledTimes(2);
    expect(close).toHaveBeenCalledOnce();
    write('config.json', JSON.stringify({ ...config, targets: [target, target] }));
    expect(() => configure(root, extensions)).toThrow('Duplicate');
    expect(transport.close).toHaveBeenCalledTimes(4);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
