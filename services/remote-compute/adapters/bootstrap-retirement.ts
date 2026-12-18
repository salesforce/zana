import { posix } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import { boundedJson } from '../contracts.js';
import { source } from './source.js';

interface MachineIdentity {
  port: number;
  host: string;
  cwd: string;
  signal: AbortSignal;
}

type Retirement = MachineIdentity & { project: string };
type FailedEnrollment = MachineIdentity & { enrollmentId: string; instanceId: string };

const projectList = z.object({ projects: z.array(z.object({
  id: z.string().min(1), hostId: z.string().nullish(), path: z.string(), quickAgent: z.boolean().optional(),
  remote: z.unknown().optional(), sources: z.array(z.object({ hostId: z.string() })).optional()
})) });
const quiet = z.object({
  activeBackgroundCommandCount: z.literal(0), activeBackgroundAgentCount: z.literal(0), activeWorkflowCount: z.literal(0),
  activePlanModeCount: z.literal(0), activeGoalCount: z.literal(0)
});
const inactive = z.object({
  connected: z.literal(false), hostId: z.uuid(),
  workload: z.object({ activeThreads: z.literal(0), terminals: z.literal(0), truncated: z.literal(false) })
});
const instance = z.object({
  instanceId: z.uuid(), connectMachines: z.literal(true), sharedProductServices: z.boolean(), projectSources: z.literal(true)
});

function requireSafe(condition: unknown): asserts condition {
  if (!condition) throw new Error('Cloud machine retirement refused');
}

function checkoutHome(cwd: string) {
  requireSafe(posix.isAbsolute(cwd) && posix.normalize(cwd) === cwd && cwd.length <= 4096 && !/[\x00-\x1f\\]/.test(cwd));
  const parent = posix.dirname(posix.dirname(cwd));
  const repository = posix.relative(parent, cwd);
  requireSafe(posix.basename(parent) === 'zana-projects' && source.repository.safeParse(repository).success
    && !repository.endsWith('.git') && !repository.endsWith('.') && cwd === posix.join(parent, repository));
  return posix.dirname(parent);
}

type ReadApi = (path: string) => Promise<unknown>;

async function checkWork(read: ReadApi, host: string, project: string | undefined, cwd: string) {
  const { tasks } = z.object({ tasks: z.array(z.object({
    projectId: z.string().optional(), hostId: z.string().optional(), enabled: z.boolean().optional()
  })) }).parse(await read('scheduler'));
  requireSafe(!tasks.some(task => task.enabled !== false && (task.hostId === host || (project && task.projectId === project))));
  const own = new Set<string>();
  if (project) {
    const environment = z.object({
      projectId: z.literal(project), hostId: z.literal(host), path: z.literal(cwd), workspaceProvisionType: z.literal('unmanaged'),
      managed: z.literal(false), isWorktree: z.literal(false), status: z.literal('ready')
    });
    z.object({ environments: z.array(environment) }).parse(await read(`projects/${project}/environments`));
    const completed = z.object({
      id: z.uuid(), projectId: z.literal(project), hostId: z.literal(host), cwd: z.literal(cwd), isWorktree: z.literal(false),
      originPluginId: z.literal('sdk'), status: z.enum(['idle', 'error']), hasPendingInteraction: z.literal(false),
      hasPendingPeerReview: z.literal(false), activity: quiet, title: z.string()
    });
    const { threads } = z.object({ threads: z.array(completed).max(256) }).parse(await read(`threads?projectId=${project}`));
    for (const thread of threads) {
      requireSafe(thread.title === `Remote work ${thread.id.slice(0, 8)}`);
      z.array(z.unknown()).length(0).parse(await read(`threads/${thread.id}/queued-messages`));
      own.add(thread.id);
    }
  }
  const history = z.object({
    rows: z.array(z.object({ id: z.string(), hostId: z.string(), projectId: z.string() })), nextOffset: z.number().int().optional()
  });
  for (let offset = 0; ; ) {
    const page = history.parse(await read(`threads/history?archived=active&offset=${offset}`));
    requireSafe(page.rows.every(row => row.hostId !== host || (row.projectId === project && own.has(row.id))));
    if (page.nextOffset === undefined) break;
    requireSafe(page.nextOffset > offset && page.nextOffset === offset + page.rows.length && page.nextOffset <= 4000);
    offset = page.nextOffset;
  }
}

async function retire(input: Retirement | FailedEnrollment) {
  const { signal, cwd } = input;
  const port = z.number().int().min(1024).max(65535).parse(input.port);
  const host = z.uuid().parse(input.host);
  const home = checkoutHome(cwd);
  const project = 'project' in input ? z.uuid().parse(input.project) : undefined;
  const request = (path: string, method = 'GET') => {
    signal.throwIfAborted();
    return fetch(`http://127.0.0.1:${port}/api/v1/${path}`, {
      signal, method, redirect: 'error', headers: { 'content-type': 'application/json' }
    });
  };
  const read: ReadApi = async path => boundedJson(await request(path), 4 * 1024 * 1024);
  const server = instance.parse(await read('system/instance'));
  if ('enrollmentId' in input) {
    requireSafe(server.instanceId === input.instanceId && /^[a-f0-9]{64}$/.test(input.enrollmentId));
    const enrollment = z.object({ status: z.enum(['connected', 'enrolled', 'pending']) });
    for (let attempt = 0; ; attempt++) {
      const { status } = enrollment.parse(await read(`hosts/enrollments/${input.enrollmentId}`));
      if (status === 'enrolled') break;
      requireSafe(attempt < 4);
      await delay(250, undefined, { signal });
    }
  }
  const binding = async () => {
    const { projects } = projectList.parse(await read('projects'));
    requireSafe(!projects.some(row => row.sources?.some(item => item.hostId === host)));
    const matches = projects.filter(row => row.hostId === host || row.id === project);
    if (!project) return requireSafe(matches.length === 0);
    const [row] = matches;
    requireSafe(matches.length === 1 && row.id === project && row.hostId === host && row.path === cwd
      && row.remote == null && !row.quickAgent && !row.sources?.length);
  };
  const path = `hosts/${host}`;
  const absent = async (response: Response) => {
    z.object({ error: z.literal('host not found') }).parse(await boundedJson(new Response(response.body), 1024));
    requireSafe(project);
    const hosts = z.array(z.object({ id: z.string() })).parse(await read('hosts'));
    requireSafe(!hosts.some(row => row.id === host));
  };
  const disconnected = async () => {
    const response = await request(path);
    if (response.status === 404) { await absent(response); return false; }
    z.object({
      id: z.literal(host), type: z.literal('persistent'), isPrimary: z.literal(false), status: z.literal('disconnected'), homeDir: z.literal(home),
      canRepairViaSsh: z.literal(false), sshHost: z.null().optional(), defaultWorkspacePath: z.null().optional()
    }).parse(await boundedJson(response, 16_384));
    return true;
  };
  await binding();
  const present = await disconnected();
  await checkWork(read, host, project, cwd);
  if (server.sharedProductServices) {
    const { sessions } = z.object({ sessions: z.array(z.object({
      projectId: z.string(), hostId: z.string().optional(), status: z.string()
    })) }).parse(await read('cli-agents'));
    requireSafe(!sessions.some(row => (row.hostId === host || row.projectId === project) && row.status !== 'exited'));
  }
  const current = instance.parse(await read('system/instance'));
  requireSafe(current.instanceId === server.instanceId && current.sharedProductServices === server.sharedProductServices);
  await binding();
  if (!await disconnected()) return;
  requireSafe(present);
  requireSafe(inactive.parse(await read(`${path}/performance`)).hostId === host);
  const response = await request(path, 'DELETE');
  if (response.status === 404) return absent(response);
  z.object({ ok: z.literal(true) }).parse(await boundedJson(response, 1024));
}

export async function retireMachine(input: Retirement): Promise<void> {
  try {
    await retire({ port: input.port, host: input.host, project: input.project, cwd: input.cwd, signal: input.signal });
  } catch {
    input.signal.throwIfAborted();
    throw new Error('Cannot confirm safe Connect retirement. Check machine ownership, workloads and Connect, then retry release.');
  }
}

export async function retireFailedEnrollment(input: FailedEnrollment): Promise<void> {
  await retire(input);
}
