import { z } from 'zod';
import { access, AdmissionRefused, AssignmentConflict, assignmentRef, artifactQuery, boundedJson, chunkSize, exportKind, machineState, name, readiness, timing } from './contracts.js';
import type { DeviceCommand } from './device.js';
import { teamRequest, workKey } from './team-contract.js';

export const connection = z.object({
  port: z.number().int().min(1024).max(65535).default(18796),
  secret: z.union([z.string().regex(/^rw1\.[a-f0-9]{64}$/), workKey])
});
const grants = z.array(z.strictObject({ target: name, secret: connection.shape.secret })).min(1).max(8)
  .refine(rows => new Set(rows.map(row => row.target)).size === rows.length && new Set(rows.map(row => row.secret)).size === rows.length);
export const clientConfig = z.union([
  connection.extend({ project: name }).strict(),
  z.strictObject({ port: connection.shape.port, project: name, grants })
]);
export function clients(raw: unknown, signal: AbortSignal) {
  const config = clientConfig.parse(raw);
  const routes = 'grants' in config ? config.grants.map(({ target, secret }) => ({ target, api: client({ secret, port: config.port }, signal) }))
    : [{ target: undefined, api: client(config, signal) }];
  return { project: config.project, routes };
}
const status = z.object({
  device: z.uuid(), expires: z.number().int(), access, frozen: z.boolean(),
  target: z.object({ id: name, revision: z.string().regex(/^[a-f0-9]{64}$/), project: name, description: z.string().min(1).max(1024), stop: z.boolean(),
    provider: name.optional(), agent: name.optional(), machine: z.boolean().optional(), artifacts: z.boolean().optional(),
    checkpointFork: z.boolean().optional(), parallelism: z.number().int().min(1).max(8).optional(),
    leaseMinutes: z.number().int().positive().optional(), reusePerSchedule: z.boolean().optional(), persistentCheckout: z.boolean().optional(), preflight: z.boolean().optional() }),
  runs: z.array(z.object({
    id: z.uuid(), due: z.number().int(), phase: z.enum(['queued', 'preparing', 'available', 'assigned', 'dispatching', 'running', 'waiting', 'stopping', 'unknown', 'succeeded', 'failed', 'skipped', 'cancelled']),
    assignment: assignmentRef.optional(), reservation: z.boolean().optional(), reserveUntil: z.number().int().optional(), attachedRun: z.uuid().optional(),
    recoveryPatchAt: z.number().int().positive().optional(),
    binding: z.object({ hostId: z.uuid(), projectId: z.uuid(), leaseExpires: z.number().int().optional(), snapshotExpires: z.number().int().optional() }).optional(),
    continuedFrom: z.uuid().optional(), forkedFrom: z.uuid().optional(), checkoutId: z.uuid().optional(), nativeThread: z.uuid().optional(),
    cleanup: z.object({ action: z.enum(['suspend', 'release']), attempts: z.number().int().positive(), next: z.number().int().nullable() }).optional(),
    machine: machineState.optional(), artifacts: z.array(exportKind).max(2).optional(), note: z.string().max(256).optional(), schedule: z.uuid().optional()
  })).max(356),
  schedules: z.array(z.object({ requestId: z.uuid(), timing, paused: z.boolean(), next: z.number().int().nullable() })).max(128)
});
export type DeviceStatus = z.infer<typeof status>;

function checkedChunk(query: z.infer<typeof artifactQuery>, response: unknown) {
  const chunk = artifactQuery.extend({ id: z.literal(query.id), kind: z.literal(query.kind), offset: z.literal(query.offset),
    size: z.number().int().min(0).max(2_000_000), sha256: z.string().regex(/^[0-9a-f]{64}$/),
    base64: z.base64().max(chunkSize * 4 / 3), next: z.number().int().nullable() }).parse(response);
  const end = query.offset + Buffer.from(chunk.base64, 'base64').length;
  if (end !== Math.min(query.offset + chunkSize, chunk.size) || chunk.next !== (end < chunk.size ? end : null)) throw new Error('Invalid export');
  return chunk;
}

export function client(config: z.infer<typeof connection>, signal: AbortSignal) {
  const request = async (path: string, input?: DeviceCommand | z.infer<typeof artifactQuery> | z.infer<typeof teamRequest>) => {
    if (workKey.safeParse(config.secret).success !== (path === 'team')) throw new Error('Wrong key type');
    const resume = input && 'action' in input && input.action === 'machine' && input.operation === 'resume';
    const response = await fetch(`http://127.0.0.1:${config.port}/device/${path}`, {
      redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(resume ? 235_000 : input ? 55_000 : 10_000)]),
      headers: { authorization: `Bearer ${config.secret}`, 'content-type': 'application/json' },
      method: input ? 'POST' : 'GET', body: input ? JSON.stringify(input) : undefined
    });
    if (input && ('action' in input || path === 'team') && response.status === 409) {
      const refusal = await boundedJson(new Response(response.body), 1024);
      if (z.strictObject({ error: z.literal('ASSIGNMENT_CONFLICT') }).safeParse(refusal).success) throw new AssignmentConflict();
      if (z.strictObject({ error: z.literal('ADMISSION_REFUSED') }).safeParse(refusal).success) throw new AdmissionRefused();
      throw new Error('Unexpected response');
    }
    return boundedJson(response, 512 * 1024);
  };
  return {
    team: async (input: z.infer<typeof teamRequest>) => {
      const { command } = input;
      const result = await request('team', teamRequest.parse(input));
      return command.action === 'patch' ? checkedChunk({ id: command.run, kind: 'patch', offset: command.offset }, result)
        : z.record(z.string(), z.unknown()).parse(result);
    },
    status: async () => {
      const state = status.parse(await request('status'));
      if (state.expires <= Date.now()) throw new Error('Expired device');
      return state;
    },
    send: (input: DeviceCommand) => request('command', input),
    history: async (id: string) => z.object({
      id: z.literal(id), runs: z.array(status.shape.runs.element.extend({ schedule: z.literal(id) })).max(100)
    }).parse(await request(`history/${z.uuid().parse(id)}`)),
    preflight: async () => readiness.parse(await request('preflight')),
    artifact: async (query: z.infer<typeof artifactQuery>) => checkedChunk(query, await request('artifact', query)),
    result: (id: string) => request(`result/${z.uuid().parse(id)}`)
  };
}
