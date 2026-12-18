import { errResult, type CliResult } from '../cli-result.js';
import { flagValue, stripFlags } from '../flag-parse.js';
import { productRequest, renderOrJson, type ProductHttpDeps } from '../product-http.js';
import { validateTargetFlags } from './environment-target.js';

interface Response {
  location?: { projectId: string; hostId: string; environmentId?: string; sourceId: string; root: string };
  content?: string;
  ok?: boolean;
  sha256?: string;
}

export async function inspectProjectLocation(action: string, args: string[], json: boolean, deps?: ProductHttpDeps): Promise<CliResult> {
  const write = action === 'write';
  const file = write || action === 'content';
  const list = action === 'files' || action === 'paths';
  const flags = ['--host', '--environment'];
  if (list) flags.push('--query');
  if (write) flags.push('--source', '--sha256', '--text');
  const invalid = validateTargetFlags(args, flags.filter(flag => flag !== '--text'));
  if (invalid) return invalid;
  const rest = stripFlags(args, flags, []);
  const [projectId, path] = rest;
  if (rest.length !== (file ? 2 : 1) || !projectId || /^\.{1,2}$/.test(projectId) ||
      rest.some(token => !token.trim() || token.startsWith('-')) ||
      (path && (/[\\\x00-\x1f]|^[a-z]:/i.test(path) || path.split('/').some(part => !part || part === '.' || part === '..')))) {
    return errResult('Use project ' + action + ' PROJECT' + (file ? ' RELATIVE_PATH' : '') + ' [--host ID] [--environment ID]', 2);
  }
  const hostId = flagValue(args, '--host'), environmentId = flagValue(args, '--environment');
  const sourceId = flagValue(args, '--source'), expectedSha256 = flagValue(args, '--sha256');
  const content = flagValue(args, '--text');
  if (write && ((!hostId && !environmentId) || !sourceId || !/^[a-f0-9]{64}$/.test(expectedSha256 ?? '') ||
      args.filter(token => token === '--text' || token.startsWith('--text=')).length !== 1 || content === undefined)) {
    return errResult('Choose a location, then supply --source, --sha256 from project content and --text <replacement>', 2);
  }
  const route = file ? 'files/content' : list ? 'paths' : 'branches';
  const response = await productRequest<Response>(write ? 'PUT' : 'GET', '/api/v1/projects/' + encodeURIComponent(projectId) + '/' + route, {
    deps, query: { hostId, environmentId, path: write ? undefined : path, query: flagValue(args, '--query') },
    body: write ? { path, content, expectedSha256, sourceId } : undefined
  });
  if (!response.ok) return response.result;
  const data = response.data, location = data?.location;
  if ((hostId || environmentId || location) && (!location || location.projectId !== projectId ||
      !location.hostId || !location.root || !location.sourceId || (hostId && location.hostId !== hostId) ||
      location.environmentId !== environmentId || (write && (location.sourceId !== sourceId || data.ok !== true)))) {
    return errResult('Server did not confirm the requested location. Inspect the checkout before retrying.');
  }
  return renderOrJson(json, data, typeof data === 'string' ? data : JSON.stringify(data, null, 2) + '\n');
}
