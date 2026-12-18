import { spawnEnvironmentChoiceSchema, type SpawnEnvironmentChoice } from '@zana-ai/zcc-domain';
import { errResult, type CliResult } from '../cli-result.js';
import { flagValue, flagValues, hasFlag, stripFlags } from '../flag-parse.js';
import { productRequest, renderOrJson, type ProductHttpDeps } from '../product-http.js';
import {
  checkHost, environmentPath, listRegistrations, provisionedRegistration, resolveReuse, validateTargetFlags
} from './environment-target.js';

function formatRegistration(row: {
  id: string; hostId: string; status: string; workspaceProvisionType: string; path: string | null;
}): string {
  return `${row.id}\t${row.status}\t${row.hostId}\t${row.workspaceProvisionType}\t${row.path ?? '-'}\n`;
}

async function projectEnvironment(action: string, args: string[], json: boolean, deps?: ProductHttpDeps): Promise<CliResult> {
  const read = action === 'list' || action === 'show';
  const flags = ['--project', '--host'];
  if (action === 'attach') flags.push('--folder');
  if (action === 'create') flags.push('--kind', '--branch-slug', '--base-branch');
  const invalid = validateTargetFlags(args, flags);
  if (invalid) return invalid;
  const positional = stripFlags(args, flags, read ? [] : ['--remote']);
  const id = positional[0];
  if (positional.length > 1 || (id !== undefined && (!id.trim() || id.startsWith('-') || action === 'create' || action === 'list'))) {
    return errResult(`Unexpected argument for environment ${action}: ${positional.join(' ')}`, 2);
  }
  if (!id && (action === 'show' || action === 'reuse')) return errResult(`environment ${action} requires <id>`, 2);
  const projectId = flagValue(args, '--project');
  if (!projectId) return errResult(`environment ${action} requires --project <id>`, 2);
  const target = { projectId, hostId: flagValue(args, '--host'), remote: hasFlag(args, '--remote') };
  if (read) {
    const rows = await listRegistrations(projectId, target.hostId, deps);
    if (!Array.isArray(rows)) return rows;
    if (!id) return renderOrJson(json, rows, rows.map(formatRegistration).join('') || 'No environments\n');
    const row = rows.find(entry => entry.id === id);
    return row ? renderOrJson(json, row, `${JSON.stringify(row, null, 2)}\n`) : errResult(`Environment not found: ${id}`, 3);
  }

  const folder = flagValue(args, '--folder');
  if (folder && (id || !target.hostId || /[\\\x00-\x1f]|^[a-z]:/i.test(folder) ||
      folder.split('/').some(part => !part || part === '.' || part === '..' || part.toLowerCase() === '.git'))) {
    return errResult('Use --folder <relative-directory> with --host and without an environment ID', 2);
  }
  let workspace: SpawnEnvironmentChoice;
  if (id) {
    const reuse = await resolveReuse(target, id, deps);
    if ('exitCode' in reuse) return reuse;
    target.hostId = reuse.hostId;
    workspace = reuse.environment;
  } else {
    const kind = action === 'attach' ? 'unmanaged' : flagValue(args, '--kind') ?? 'worktree';
    const branchSlug = flagValue(args, '--branch-slug');
    const baseBranch = flagValue(args, '--base-branch');
    if (kind !== 'worktree' && (branchSlug || baseBranch)) return errResult('Branch flags require --kind worktree', 2);
    const parsed = spawnEnvironmentChoiceSchema.safeParse(kind === 'worktree' ? { kind, branchSlug, baseBranch } : { kind });
    if (!parsed.success) return errResult('Expected --kind worktree|personal|unmanaged and a branch slug of at most 80 characters', 2);
    workspace = parsed.data;
  }
  const refusal = await checkHost(target, deps);
  if (refusal) return refusal;
  const response = await productRequest<{ environment: unknown }>('POST', environmentPath(projectId), {
    deps, body: folder ? { hostId: target.hostId, folder } : { hostId: target.hostId, workspace }
  });
  if (!response.ok) return response.result;
  const row = provisionedRegistration(response.data?.environment, target, id);
  const expectedType = workspace.kind === 'worktree' ? 'managed-worktree' : workspace.kind;
  if (!row || (!id && row.workspaceProvisionType !== expectedType) || (folder && !row.path?.replaceAll('\\', '/').endsWith('/' + folder))) {
    return errResult('Server did not confirm the requested ready environment. Check environment list before retrying.');
  }
  return renderOrJson(json, row, formatRegistration(row));
}

function formatProcess(row: { pid?: number; command?: string; cwd?: string }): string {
  return `${row.pid ?? '?'}\t${row.command || '-'}\t${row.cwd ?? ''}`;
}

export async function runEnvironmentCommand(
  subcommand: string | undefined,
  rest: string[],
  json: boolean,
  deps?: ProductHttpDeps
): Promise<CliResult> {
  if (subcommand === 'list' || subcommand === 'ls' || subcommand === 'create' || subcommand === 'attach'
    || subcommand === 'reuse' || (subcommand === 'show' && rest.some(arg => arg.startsWith('--')))) {
    return projectEnvironment(subcommand === 'ls' ? 'list' : subcommand, rest, json, deps);
  }

  if (subcommand === 'processes') {
    const action = rest[0] === 'kill' || rest[0] === 'list' ? rest[0] : 'list';
    const id = rest[0] === 'kill' || rest[0] === 'list' ? rest[1] : rest[0];
    if (!id) return errResult('environment processes requires <id>', 2);
    if (action === 'kill') {
      const pids = flagValues(rest, '--pid')
        .map((value) => Number(value))
        .filter((pid) => Number.isInteger(pid) && pid > 0);
      if (pids.length === 0) return errResult('environment processes kill requires --pid <pid>', 2);
      const killed = await productRequest<{ killed?: Array<{ pid?: number; command?: string; cwd?: string }> }>(
        'POST',
        `/api/v1/environments/${encodeURIComponent(id)}/processes/kill`,
        { deps, body: { pids } }
      );
      if (!killed.ok) return killed.result;
      const rows = killed.data.killed ?? [];
      if (json) return renderOrJson(true, killed.data, '');
      if (rows.length === 0) return renderOrJson(false, killed.data, 'No matching processes\n');
      return renderOrJson(false, killed.data, `${rows.map(formatProcess).join('\n')}\n`);
    }
    const listed = await productRequest<{
      processes?: Array<{ pid?: number; command?: string; cwd?: string }>;
      supported?: boolean;
    }>('GET', `/api/v1/environments/${encodeURIComponent(id)}/processes`, { deps });
    if (!listed.ok) return listed.result;
    if (json) return renderOrJson(true, listed.data, '');
    if (listed.data.supported === false) {
      return renderOrJson(false, listed.data, 'Process listing is not available on this host\n');
    }
    const rows = listed.data.processes ?? [];
    if (rows.length === 0) return renderOrJson(false, listed.data, 'No running processes\n');
    return renderOrJson(false, listed.data, `${rows.map(formatProcess).join('\n')}\n`);
  }

  const id = rest[0];
  if (!id) return errResult('environment commands require <id>', 2);

  if (subcommand === 'status' || subcommand === 'show') {
    const status = await productRequest<unknown>(
      'GET',
      `/api/v1/environments/${encodeURIComponent(id)}/status`,
      { deps }
    );
    if (!status.ok) return status.result;
    return renderOrJson(json, status.data, `${JSON.stringify(status.data, null, 2)}\n`);
  }

  if (subcommand === 'diff' || subcommand === 'diff-files') {
    const path = subcommand === 'diff-files'
      ? `/api/v1/environments/${encodeURIComponent(id)}/diff/files`
      : `/api/v1/environments/${encodeURIComponent(id)}/diff`;
    const diff = await productRequest<unknown>('GET', path, {
      deps,
      query: { target: flagValue(rest, '--target') }
    });
    if (!diff.ok) return diff.result;
    return renderOrJson(json, diff.data, `${JSON.stringify(diff.data, null, 2)}\n`);
  }

  if (subcommand === 'pull-request') {
    const pr = await productRequest<unknown>(
      'GET',
      `/api/v1/environments/${encodeURIComponent(id)}/pull-request`,
      { deps }
    );
    if (!pr.ok) return pr.result;
    return renderOrJson(json, pr.data, `${JSON.stringify(pr.data, null, 2)}\n`);
  }

  return errResult(
    `unknown environment command '${subcommand}'. Try list, create, show, attach, reuse, status, diff, diff-files, pull-request, processes.`,
    2
  );
}
