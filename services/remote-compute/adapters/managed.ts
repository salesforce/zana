import { z } from 'zod';
import type { RemoteOperation, RemoteResource, RemoteTaskProvider } from '../../../packages/plugin-sdk/src/remote-compute.js';
import { boundedJson, digest, EnrollmentCleanupRequired, machineReference, name, PreparationFailed, targetParallelism, type Binding } from '../contracts.js';
import type { MachineCheckpoint, MachineStore } from '../machine-store.js';
import { bootstrapMachine, bootstrapSettings, relay, retireMachine, shutdownMachine } from './bootstrap.js';
import { applyCheckpoint, checkoutArtifact, runCheckoutHook } from './checkout.js';
import { agentSettings, enrolled } from './enrolled.js';
import type { MachineTransport } from './machine-transport.js';
import type { ControlInput } from './thread-control.js';

const pin = z.string().regex(/^[a-f0-9]{64}$/).optional();
export const managedSettings = z.object({
  setupSha256: pin, teardownSha256: pin,
  ...bootstrapSettings, ...agentSettings, image: machineReference, minutes: z.coerce.number().int().min(10).max(1440),
  relayHost: relay, sourceAccount: name.optional(),
  snapshotDays: z.coerce.number().int().min(1).max(30).default(7), parallelism: targetParallelism,
  reuse: z.enum(['never', 'schedule', 'checkout']).default('never'), fork: z.literal('patch').optional()
}).refine(config => !config.fork || /^[a-f0-9]{40}$/.test(config.ref), 'Forks require a pinned Git revision');

const machineStatus = z.enum(['running', 'stopped', 'missing']);

export interface ManagedRuntime {
  bootstrap?: typeof bootstrapMachine;
  shutdown?: typeof shutdownMachine;
  retire?: typeof retireMachine;
  product?: typeof fetch;
}

interface Services extends ManagedRuntime {
  transport: MachineTransport;
  accepts(kind: 'machine' | 'snapshot', reference: string): boolean;
  store(): MachineStore;
  accountIdentity: string;
  capacity: { cpu: number; memoryMiB: number };
  sourceToken?: string;
}

type ManagedProvider = RemoteTaskProvider & {
  control(input: RemoteResource & ControlInput): Promise<unknown>;
  peerBinding(op: RemoteResource): { port: number; hostId: string; projectId: string; agent: string } | undefined;
};

export function managed(target: Binding, config: z.infer<typeof managedSettings>, services: Services): ManagedProvider {
  const { transport, store, capacity, bootstrap = bootstrapMachine, shutdown = shutdownMachine, product = fetch } = services;
  const retire = services.retire ?? retireMachine;
  const identity = digest(['managed-v1', services.accountIdentity, capacity]);
  const owner = digest([target, identity]);
  const reference = (kind: 'machine' | 'snapshot', value: string) => {
    const ref = machineReference.parse(value);
    if (services.accepts(kind, ref) !== true || (kind === 'snapshot' && ref === config.image)) throw new Error(`Invalid ${kind} identity`);
    return ref;
  };
  const allocation = (operation: RemoteOperation) => z.uuid().parse(operation.allocationId ?? operation.requestId);
  const key = (row: MachineCheckpoint) => `zana-${digest([row.owner, row.id, row.generation]).slice(0, 32)}`;
  const lookup = (op: RemoteResource) => {
    if (op.resourceId !== allocation(op)) throw new Error('Wrong machine allocation');
    const row = store().get(op.resourceId, owner);
    if (row?.resource) reference('machine', row.resource);
    if (row?.snapshot) reference('snapshot', row.snapshot.image);
    if (row?.superseded) reference('snapshot', row.superseded);
    return row;
  };
  const ready = (op: RemoteResource) => {
    const row = lookup(op);
    if (row?.phase !== 'ready' || !row.project || !row.resource) throw new Error('Machine not ready');
    return { ...row, project: row.project, resource: row.resource };
  };
  const native = (op: RemoteResource, requireLiveLease = false) => {
    const { generation, resource, project: { project, host, cwd } } = ready(op);
    const { port, agent, model, permissionMode, reasoningLevel } = target.settings;
    const request: typeof fetch = requireLiveLease ? (url, init) => {
      const current = ready(op);
      if (current.expires <= Date.now() || current.generation !== generation || current.resource !== resource
        || current.project.host !== host || current.project.project !== project || current.project.cwd !== cwd) {
        throw new Error('No live task lease');
      }
      return product(url, init);
    } : product;
    return enrolled({ ...target, project, settings: { port, host, agent, permissionMode, model, reasoningLevel } }, request, cwd);
  };
  const api = async (path: string, signal: AbortSignal) => boundedJson(await product(`http://127.0.0.1:${config.port}/api/v1/${path}`, {
    signal, redirect: 'error'
  }), 4 * 1024 * 1024);
  const idle = async (host: string, signal: AbortSignal) => {
    const { workload } = z.object({ hostId: z.literal(host), connected: z.literal(true), workload: z.object({
      activeThreads: z.number().int().nonnegative(), terminals: z.number().int().nonnegative(), truncated: z.boolean()
    }) }).parse(await api(`hosts/${host}/performance`, signal));
    if (workload.activeThreads || workload.terminals || workload.truncated) throw new Error('Machine is in use');
  };
  const paused = (row: MachineCheckpoint) => store().save({ ...row, phase: 'paused', resource: undefined });
  const prune = async (row: MachineCheckpoint, signal: AbortSignal) => {
    if (row.superseded && row.superseded !== row.snapshot?.image) {
      await transport.deleteSnapshot(reference('snapshot', row.superseded), signal);
      return store().save({ ...row, superseded: undefined });
    }
    return row;
  };
  const finishSave = async (row: MachineCheckpoint, signal: AbortSignal) => {
    if (row.phase === 'saved') {
      if (!row.resource) throw new Error('Missing saved resource');
      await transport.terminate(row.resource, signal);
      row = store().save({ ...row, phase: 'pruning', resource: undefined });
    }
    paused({ ...await prune(row, signal), superseded: undefined });
  };
  const discard = async (row: MachineCheckpoint, signal: AbortSignal) => {
    if (!row.resource) throw new Error('Missing resource');
    store().save({ ...row, phase: 'discarding' });
    await transport.terminate(row.resource, signal);
    if (row.snapshot) paused(row);
    else store().remove(row);
  };
  const provision = async (row: MachineCheckpoint, signal: AbortSignal) => {
    store().save(row);
    const lease = { key: key(row), minutes: config.minutes, ...capacity };
    const resource = reference('machine', row.snapshot && transport.restore
      ? await transport.restore({ ...lease, snapshot: row.snapshot.image }, signal)
      : await transport.create({ ...lease, image: row.snapshot?.image ?? config.image }, signal));
    const installing = store().save({ ...row, resource, phase: 'installing' });
    let project;
    try {
      project = await bootstrap({ transport, resourceId: resource, target, signal, previous: row.project,
        ...(services.sourceToken && !row.project ? { sourceToken: services.sourceToken } : {}) });
      if (row.project && (project.host !== row.project.host || project.project !== row.project.project || project.cwd !== row.project.cwd)) {
        throw new Error('Restored binding changed');
      }
    } catch (error) {
      await discard(installing, AbortSignal.timeout(30_000));
      if (error instanceof EnrollmentCleanupRequired) throw error;
      throw new PreparationFailed('Machine bootstrap failed');
    }
    store().save({ ...installing, phase: 'ready', project, snapshot: undefined, superseded: row.snapshot?.image });
    return row.id;
  };
  const release = async (row: MachineCheckpoint, signal: AbortSignal) => {
    if (!row.project || row.snapshot?.image === config.image) throw new Error('Invalid machine binding');
    if (row.phase !== 'deleting') {
      store().save({ ...row, phase: 'retiring' });
      await retire({ ...row.project, port: config.port, signal });
      row = store().save({ ...row, phase: 'deleting', resource: undefined });
    }
    row = await prune(row, signal);
    if (row.snapshot) await transport.deleteSnapshot(row.snapshot.image, signal);
    store().remove(row);
  };
  const inspect = async (op: RemoteResource): Promise<'ready' | 'paused' | 'released'> => {
    const row = lookup(op);
    if (!row) return 'released';
    if (row.phase === 'paused') return 'paused';
    if (row.phase === 'retiring' || row.phase === 'deleting') {
      await release(row, op.signal);
      return 'released';
    }
    if (row.phase === 'allocating' || row.phase === 'installing' || row.phase === 'discarding') {
      const resource = row.resource ?? await transport.find(key(row), op.signal);
      if (!resource) throw new Error('Unknown allocation outcome');
      await discard({ ...row, resource: reference('machine', resource) }, op.signal);
      return row.snapshot ? 'paused' : 'released';
    }
    if (row.phase === 'saved' || row.phase === 'pruning') {
      await finishSave(row, op.signal);
      return 'paused';
    }
    if (!row.resource) throw new Error('Missing compute identity');
    if (machineStatus.parse(await transport.inspect(row.resource, op.signal)) === 'running') return 'ready';
    await release(row, op.signal);
    return 'released';
  };
  return {
    close: () => transport.close?.(),
    identity, agent: config.agent, nativeThread: true, parallelism: config.parallelism,
    peerBinding(op) {
      if (config.reuse !== 'checkout') return;
      const row = lookup(op);
      if (row?.phase !== 'ready' || !row.project || !row.resource || row.expires <= Date.now()) return;
      return { port: config.port, hostId: row.project.host, projectId: row.project.project, agent: config.agent };
    },
    async control(op) {
      if (op.requestId !== op.taskId) throw new Error('Wrong task');
      return native(op, true).control(op);
    },
    description: `${target.provider} · ${config.agent} · ${config.repository}@${config.ref} · ${capacity.cpu} CPU / ${capacity.memoryMiB} MiB · ${config.minutes} min`,
    async preflight({ signal }) {
      z.object({ connectMachines: z.literal(true) }).parse(await api('system/instance', signal));
      await transport.preflight(signal);
    },
    machine: {
      leaseMinutes: config.minutes, persistentCheckout: config.reuse === 'checkout', reusePerSchedule: config.reuse === 'schedule',
      checkpointFork: config.fork === 'patch',
      describe(op) {
        const row = lookup(op);
        if (!row?.project) return;
        return { hostId: row.project.host, projectId: row.project.project,
          leaseExpires: row.resource ? row.expires : undefined, snapshotExpires: row.snapshot?.expires };
      },
      async create(op) {
        const id = allocation(op);
        if (store().get(id, owner)) throw new Error('Reconcile the existing machine');
        return provision({ owner, id, generation: 0, phase: 'allocating', expires: Date.now() + config.minutes * 60_000 }, op.signal);
      },
      async reconcile(op) { return store().get(allocation(op), owner)?.id; },
      inspect,
      async suspend(op) {
        const row = lookup(op);
        if (!row?.project || !row.resource || !['ready', 'quiescing'].includes(row.phase)) throw new Error('Not ready to save');
        if (row.phase === 'ready') {
          await idle(row.project.host, op.signal);
          store().save({ ...row, phase: 'quiescing' });
        }
        await shutdown({ transport, resourceId: row.resource, signal: op.signal });
        const expires = Date.now() + config.snapshotDays * 86_400_000;
        const image = reference('snapshot', await transport.snapshot(row.resource, config.snapshotDays, op.signal));
        const saved = store().save({ ...row, phase: 'saved', snapshot: { image, expires } });
        await finishSave(saved, op.signal);
      },
      async resume(op) {
        const row = lookup(op);
        if (row?.phase !== 'paused' || !row.project || !row.snapshot || row.snapshot.expires <= Date.now()) throw new Error('No current snapshot');
        await provision({ ...row, generation: row.generation + 1, phase: 'allocating', expires: Date.now() + config.minutes * 60_000 }, op.signal);
      },
      async release(op) {
        const row = lookup(op);
        if (row?.phase !== 'paused' || !row.snapshot || row.snapshot.image === config.image) throw new Error('No private snapshot');
        await release(row, op.signal);
      },
      async artifact(op, kind) {
        const row = ready(op);
        if (kind === 'log') {
          const result = await native(op).observe({ ...op, taskId: op.requestId });
          if (!result.summary) throw new Error('No final report');
          return Buffer.from(result.summary);
        }
        return checkoutArtifact(transport, row.resource, row.project.cwd, kind, op.signal,
          /^[a-f0-9]{40}$/.test(config.ref) ? config.ref : undefined);
      }
    },
    async submit(input) {
      const op = { ...input, resourceId: z.uuid().parse(input.resourceId) };
      const row = ready(op);
      const provider = native(op);
      try {
        await provider.preflight!(op);
        if (input.checkpoint) {
          if (!config.fork) throw new Error('Fork disabled');
          await applyCheckpoint(transport, row.resource, row.project.cwd, input.checkpoint, op.signal);
        }
        if (config.setupSha256) await runCheckoutHook(transport, row.resource, row.project.cwd, 'setup', config.setupSha256, op.signal);
      } catch { throw new PreparationFailed('Project preparation failed'); }
      return provider.submit(input);
    },
    recover(op) { return native({ ...op, resourceId: allocation(op) }).recover!(op); },
    previews(op) { return native(op).previews!(op); },
    async observe(op) {
      const result = await native(op).observe(op);
      if (config.teardownSha256 && ['succeeded', 'failed', 'cancelled'].includes(result.state)) {
        const row = ready(op);
        try { await runCheckoutHook(transport, row.resource, row.project.cwd, 'teardown', config.teardownSha256, op.signal); }
        catch { return { state: 'failed', summary: 'Teardown did not complete; inspect the retained checkout' }; }
      }
      return result;
    },
    stop(op) { return native(op).stop!(op); }
  };
}
