import { environmentSchema, spawnEnvironmentChoiceSchema } from '@zana-ai/zcc-domain';
import { errResult, type CliResult } from '../cli-result.js';
import { flagValue } from '../flag-parse.js';
import { productRequest, type ProductHttpDeps } from '../product-http.js';

const registration = environmentSchema.pick({
  id: true, projectId: true, hostId: true, status: true, path: true, workspaceProvisionType: true
}).passthrough();

export function validateTargetFlags(args: string[], flags: string[]): CliResult | undefined {
  for (const flag of flags) {
    const matches = args.filter(token => token === flag || token.startsWith(`${flag}=`));
    if (matches.length > 1) return errResult(`Specify ${flag} only once`, 2);
    if (matches.length && !flagValue(args, flag)?.trim()) return errResult(`${flag} requires a value`, 2);
  }
}

export function environmentPath(projectId: string): string {
  return `/api/v1/projects/${encodeURIComponent(projectId)}/environments`;
}

export async function listRegistrations(projectId: string, hostId: string | undefined, deps?: ProductHttpDeps) {
  const response = await productRequest<{ environments: unknown }>('GET', environmentPath(projectId), {
    deps, query: { hostId }
  });
  if (!response.ok) return response.result;
  const rows = registration.array().safeParse(response.data?.environments);
  if (!rows.success || rows.data.some(row => row.projectId !== projectId || (hostId && row.hostId !== hostId))) {
    return errResult('Invalid or out-of-scope environment list from server');
  }
  return rows.data;
}

interface Target {
  projectId: string;
  hostId?: string;
  remote: boolean;
}

export async function checkHost(target: Target, deps?: ProductHttpDeps): Promise<CliResult | undefined> {
  const result = await resolveHostSource(target, deps);
  return 'exitCode' in result ? result : undefined;
}

export async function resolveHostSource({ projectId, hostId, remote }: Target, deps?: ProductHttpDeps): Promise<CliResult | { projectSourceId?: string }> {
  if (!hostId) return remote ? errResult('--remote requires --host or an existing environment', 2) : {};
  const hosts = await productRequest<Array<{ id: string; status: string; isPrimary: boolean }>>('GET', '/api/v1/hosts', { deps });
  if (!hosts.ok) return hosts.result;
  const host = Array.isArray(hosts.data) && hosts.data.find(row => row?.id === hostId);
  if (!host || host.status !== 'connected') return errResult(`Host ${hostId} is not enrolled and connected`);
  if (remote && host.isPrimary !== false) return errResult('--remote requires a non-primary host');

  const projects = await productRequest<{ projects: Array<{
    id: string; hostId?: string; remote?: unknown; sources?: Array<{ hostId: string; id: string }>;
  }> }>('GET', '/api/v1/projects', { deps });
  if (!projects.ok) return projects.result;
  const project = Array.isArray(projects.data?.projects) && projects.data.projects.find(row => row?.id === projectId);
  if (!project) return errResult(`Project not registered: ${projectId}`, 3);
  if (project.remote && (remote || project.hostId !== hostId)) {
    return errResult('SSH Projects require their bound host and default checkout, not native remote selection');
  }
  const bound = project.hostId ? project.hostId === hostId : host.isPrimary === true;
  if (bound) return {};
  const source = project.sources?.find(row => row.hostId === hostId);
  if (typeof source?.id !== 'string' || !source.id) {
    return errResult(`Project ${projectId} has no registered checkout on host ${hostId}; refusing fallback`);
  }
  return { projectSourceId: source.id };
}

export async function resolveReuse(target: Target, environmentId: string, deps?: ProductHttpDeps) {
  const choice = { kind: 'reuse' as const, environmentId };
  if (!spawnEnvironmentChoiceSchema.safeParse(choice).success) return errResult('Expected an environment UUID', 2);
  const rows = await listRegistrations(target.projectId, target.hostId, deps);
  if (!Array.isArray(rows)) return rows;
  const row = rows.find(entry => entry.id === environmentId);
  if (!row) return errResult(`Environment ${environmentId} is not registered for this Project and host`, 3);
  if (row.status !== 'ready' || !row.path) return errResult(`Environment ${environmentId} is not ready (${row.status})`);
  return { hostId: row.hostId, environment: choice };
}

export function provisionedRegistration(data: unknown, target: Target, environmentId?: string) {
  const parsed = registration.safeParse(data);
  if (!parsed.success) return undefined;
  const row = parsed.data;
  if (row.projectId !== target.projectId || (target.hostId && row.hostId !== target.hostId)
    || (environmentId && row.id !== environmentId) || row.status !== 'ready' || !row.path) return undefined;
  return row;
}
