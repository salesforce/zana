import type { PreviewList } from '@zana-ai/zcc-contracts/previews';
import { errResult, type CliResult } from '../cli-result.js';
import { stripFlags } from '../flag-parse.js';
import { productRequest, renderOrJson, type ProductHttpDeps } from '../product-http.js';
import { validateTargetFlags } from './environment-target.js';
import { terminalScope, terminalScopeFlags, terminalTarget } from './terminal-target.js';

export async function runPreviewCommand(
  command: string | undefined, args: string[], json: boolean, deps?: ProductHttpDeps
): Promise<CliResult> {
  const usage = 'Usage: zcc terminal preview shares | expose <port> | unexpose <port> --environment <uuid> [--project <id>] [--host <id>] [--remote]';
  const invalid = validateTargetFlags(args, terminalScopeFlags);
  if (invalid) return invalid;
  const scope = terminalScope(args);
  const positional = stripFlags(args, terminalScopeFlags, ['--remote']);
  const port = Number(positional[0]);
  const list = command === 'shares' || command === 'list';
  if (!scope.environmentId || (!list && command !== 'expose' && command !== 'unexpose')) return errResult(usage, 2);
  if (list ? positional.length !== 0 : positional.length !== 1 || !/^[1-9]\d{3,4}$/.test(positional[0]) || port < 1024 || port > 65535) {
    return errResult(usage, 2);
  }
  if (process.env.ZCC_SESSION_ID || process.env.ZCC_SESSION_TOKEN) {
    return errResult('Preview commands require an operator shell. Use share_preview in an agent thread.', 5);
  }
  const target = await terminalTarget(scope, deps);
  if ('exitCode' in target) return target;
  if (!target.hostId) return errResult('No registered preview host');
  const result = await productRequest<PreviewList>(list ? 'GET' : command === 'expose' ? 'POST' : 'DELETE', '/api/v1/previews', {
    deps, body: list ? undefined : { hostId: target.hostId, port }
  });
  if (!result.ok) return result.result;
  if (!Array.isArray(result.data?.shares)) return errResult('Invalid preview response');
  const shares = result.data.shares.filter(share => share.hostId === target.hostId);
  const present = shares.some(share => share.port === port);
  if (!list && (present !== (command === 'expose') || (present && result.data.enabled !== true))) {
    return errResult('Server did not confirm the requested private preview. Check zcc connect shares before retrying.');
  }
  const text = shares.map(share => `${share.hostName}:${share.port}\t${share.status}\t${share.url ?? 'No Connect address yet'}`).join('\n');
  return renderOrJson(json, { enabled: result.data.enabled, shares }, text || 'No shared previews on this host');
}
