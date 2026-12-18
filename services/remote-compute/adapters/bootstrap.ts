import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { posix } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import { boundedJson, EnrollmentCleanupRequired, type Binding } from '../contracts.js';
import { source } from './source.js';
import { retireFailedEnrollment } from './bootstrap-retirement.js';
import type { MachineTransport } from './machine-transport.js';

export { retireMachine } from './bootstrap-retirement.js';

export const bootstrapSettings = {
  port: z.coerce.number().int().min(1024).max(65535),
  repository: source.repository.refine(value => !value.endsWith('.') && !value.endsWith('.git')),
  ref: source.ref.refine(value => !value.endsWith('.') && value.split('/').every(part => part && !part.startsWith('.') && !part.endsWith('.lock')))
};

interface Machine {
  transport: MachineTransport;
  resourceId: string;
  signal: AbortSignal;
}

interface BootstrapInput extends Machine {
  target: Binding;
  sourceToken?: string;
  previous?: { host: string; project: string; cwd?: string };
}

const runtime = readFileSync(new URL('./bootstrap-runtime.mjs', import.meta.url), 'utf8');
const digest = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex');
export const relay = z.string().max(253).regex(/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/);
const origin = z.url({ protocol: /^https$/ }).refine(value => new URL(value).origin === value);
const invitation = z.object({
  hostId: z.uuid(), serverId: z.uuid(), accountUrl: origin, serverUrl: origin,
  enrollmentId: z.string().regex(/^[a-f0-9]{64}$/), code: z.string().regex(/^(?:[A-F0-9]{4}-){7}[A-F0-9]{4}$/),
  expiresAt: z.number().int().refine(value => value > Date.now())
});

async function json(url: string, signal: AbortSignal, body?: unknown, limit = 16_384) {
  return boundedJson(await fetch(url, {
    redirect: 'error', signal, method: body ? 'POST' : 'GET',
    headers: { 'content-type': 'application/json' }, body: JSON.stringify(body)
  }), limit);
}

async function redeem(issued: z.infer<typeof invitation>, signal: AbortSignal) {
  const grant = z.object({
    accountUrl: z.literal(issued.accountUrl), serverUrl: z.literal(issued.serverUrl),
    serverId: z.literal(issued.serverId), hostId: z.literal(issued.hostId), instanceId: z.uuid(), machineId: z.uuid(),
    expiresAt: z.literal(issued.expiresAt), credential: z.string().regex(/^[\w-]{43}$/),
    enrollToken: z.string().regex(/^zcde_[\w-]{24}$/).refine(value => digest(value) === issued.enrollmentId)
  }).parse(await json(`${issued.accountUrl}/api/connect/hosts/redeem`, signal, {
    code: issued.code, attemptSecret: randomBytes(32).toString('base64url')
  }, 8192));
  if (grant.expiresAt <= Date.now()) throw new Error('Expired grant');
  const { accountUrl, ...machineGrant } = grant;
  return machineGrant;
}

async function bundle(server: string, signal: AbortSignal) {
  const { protocolVersion } = z.object({ protocolVersion: z.number().int().positive() })
    .parse(await json(`${server}/install/version`, signal));
  const response = await fetch(`${server}/install/zcc-host.tgz`, { redirect: 'error', signal });
  const size = Number(response.headers.get('content-length'));
  if (!response.ok || !response.body || !Number.isSafeInteger(size) || size < 1 || size > 32 * 1024 * 1024) {
    await response.body?.cancel();
    throw new Error('Invalid host bundle');
  }
  const bytes = new Uint8Array(size);
  const reader = response.body.getReader();
  let offset = 0;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      bytes.set(chunk.value, offset);
      offset += chunk.value.length;
    }
  } finally { await reader.cancel(); }
  if (offset !== size) throw new Error('Truncated host bundle');
  return { protocolVersion, bytes };
}

const state = '/dev/shm/zana-remote-host';

async function run(machine: Machine, action: string, args: string[] = [], stdin?: Uint8Array) {
  const { transport, resourceId, signal } = machine;
  try {
    signal.throwIfAborted();
    const output = await transport.exec(resourceId, ['node', '--input-type=module', '-e', runtime, '--', action, state, ...args], stdin, signal);
    return output.trim();
  } finally { stdin?.fill(0); }
}

export async function shutdownMachine(machine: Machine): Promise<void> {
  try {
    if (await run(machine, 'shutdown') !== 'stopped') throw new Error();
  } catch {
    throw new Error('Cannot confirm host shutdown and credential removal; do not snapshot');
  }
}

export async function bootstrapMachine(input: BootstrapInput): Promise<{ host: string; project: string; cwd: string }> {
  const { transport, resourceId, target, previous } = input;
  const { port, repository, ref, relayHost } = z.object({ ...bootstrapSettings, relayHost: relay }).parse(target.settings);
  const signal = AbortSignal.any([input.signal, AbortSignal.timeout(120_000)]);
  const machine = { transport, resourceId, signal };
  const server = `http://127.0.0.1:${port}`;
  const api = `${server}/api/v1`;
  const hosts = async () => z.array(z.object({ id: z.string(), status: z.string(), isPrimary: z.boolean() }))
    .parse(await json(`${api}/hosts`, signal, undefined, 4 * 1024 * 1024));
  let stage = 'Git checkout';
  let prepared = false;
  let fresh: { host: string; cwd: string; enrollmentId: string; instanceId: string } | undefined;
  try {
    const token = previous ? undefined : input.sourceToken;
    if (token !== undefined && !/^[\w.-]{1,512}$/.test(token)) throw new Error();
    const cwd = await run(machine, 'prepare', [repository, ref, previous ? 'resume' : 'create'], token ? Buffer.from(token) : undefined);
    prepared = true;
    if (!posix.isAbsolute(cwd) || posix.normalize(cwd) !== cwd || cwd.length > 4096 || /[\x00-\x1f\\]/.test(cwd)
      || !cwd.endsWith(`/zana-projects/${repository}`)) throw new Error();
    const projectSchema = (host: string) => z.object({
      id: z.uuid(), hostId: z.literal(host), path: z.literal(cwd), remote: z.null().optional(), quickAgent: z.literal(false).optional()
    });
    if (previous) {
      stage = 'previous machine binding';
      if (previous.cwd !== undefined && previous.cwd !== cwd) throw new Error();
      const host = z.uuid().parse(previous.host);
      const project = z.uuid().parse(previous.project);
      const projects = z.object({ projects: z.array(z.unknown()) }).parse(await json(`${api}/projects`, signal, undefined, 4 * 1024 * 1024));
      const expected = projectSchema(host);
      if (!projects.projects.some(row => expected.safeParse(row).data?.id === project)
        || !(await hosts()).some(row => row.id === host && !row.isPrimary && row.status === 'disconnected')) throw new Error();
    }
    stage = 'daemon installation';
    const { bytes, protocolVersion } = await bundle(server, signal);
    await transport.write(resourceId, `${state}/host.tgz`, bytes, signal);
    if (await run(machine, 'install', [digest(bytes), String(protocolVersion)]) !== 'installed') throw new Error();
    stage = 'Connect enrollment';
    const issued = invitation.parse(await json(`${api}/hosts/connect-code`, signal, {
      name: `Cloud ${target.id}`.slice(0, 80), hostId: previous?.host
    }));
    const host = issued.hostId;
    if (issued.serverUrl !== `https://${relayHost}` || (previous && host !== previous.host)) throw new Error();
    const grant = await redeem(issued, signal);
    if (!previous) fresh = { host, cwd, enrollmentId: issued.enrollmentId, instanceId: grant.instanceId };
    if (await run(machine, 'start', [], Buffer.from(JSON.stringify(grant))) !== 'started') throw new Error();
    stage = 'daemon connection';
    for (;;) {
      const { status } = z.object({ status: z.enum(['pending', 'enrolled', 'connected']) })
        .parse(await json(`${api}/hosts/enrollments/${issued.enrollmentId}`, signal));
      if (status === 'connected') break;
      await delay(300, undefined, { signal });
    }
    if (!(await hosts()).some(row => row.id === host && !row.isPrimary && row.status === 'connected')) throw new Error();
    stage = 'Project registration';
    const { project } = z.object({ project: projectSchema(host) }).parse(await json(`${api}/projects`, signal, { path: cwd, hostId: host }));
    if (previous && project.id !== previous.project) throw new Error();
    return { host, project: project.id, cwd };
  } catch {
    if (prepared) {
      try { await shutdownMachine({ ...machine, signal: AbortSignal.timeout(10_000) }); }
      catch (error) {
        if (fresh) throw new EnrollmentCleanupRequired(fresh.host, stage);
        throw error;
      }
    }
    if (fresh) {
      try { await retireFailedEnrollment({ ...fresh, port, signal: AbortSignal.timeout(10_000) }); }
      catch { throw new EnrollmentCleanupRequired(fresh.host, stage); }
    }
    signal.throwIfAborted();
    throw new Error(`Cloud machine bootstrap failed during ${stage}`);
  }
}
