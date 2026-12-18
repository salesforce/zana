import { spawnEnvironmentChoiceSchema } from '@zana-ai/zcc-domain';
import { errResult, type CliResult } from '../cli-result.js';
import { flagValue, hasFlag } from '../flag-parse.js';
import { productRequest, type ProductHttpDeps } from '../product-http.js';
import { checkHost, listRegistrations, resolveReuse } from './environment-target.js';

export const terminalScopeFlags = ['--project', '--host', '--environment'];

export function terminalScope(args: string[]) {
  return {
    projectId: flagValue(args, '--project'), hostId: flagValue(args, '--host'),
    environmentId: flagValue(args, '--environment'), remote: hasFlag(args, '--remote')
  };
}

async function registeredProject(environmentId: string, deps?: ProductHttpDeps): Promise<string | CliResult> {
  if (!spawnEnvironmentChoiceSchema.safeParse({ kind: 'reuse', environmentId }).success) {
    return errResult('Expected an environment UUID', 2);
  }
  const result = await productRequest<{ projects: Array<{ id: string }> }>('GET', '/api/v1/projects', { deps });
  if (!result.ok) return result.result;
  const projects = result.data?.projects;
  if (!Array.isArray(projects) || projects.length > 32) return errResult('Specify --project <id> to scope environment lookup', 2);
  for (const project of projects) {
    if (typeof project?.id !== 'string' || !project.id) return errResult('Invalid Project registration');
    const rows = await listRegistrations(project.id, undefined, deps);
    if (!Array.isArray(rows)) return rows;
    if (rows.some(row => row.id === environmentId)) return project.id;
  }
  return errResult(`Environment not registered: ${environmentId}`, 3);
}

export async function terminalTarget(scope: ReturnType<typeof terminalScope>, deps?: ProductHttpDeps) {
  const { environmentId, remote } = scope;
  const projectId = scope.projectId ?? (environmentId && await registeredProject(environmentId, deps));
  if (!projectId) return errResult('Specify --project <id> or --environment <uuid>', 2);
  if (typeof projectId !== 'string') return projectId;
  const target = { projectId, hostId: scope.hostId, remote };
  const reuse = environmentId ? await resolveReuse(target, environmentId, deps) : undefined;
  if (reuse && 'exitCode' in reuse) return reuse;
  if (reuse) target.hostId = reuse.hostId;
  const refusal = await checkHost(target, deps);
  if (refusal) return refusal;
  return { projectId, hostId: target.hostId, workspace: reuse?.environment };
}
