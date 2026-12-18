import { readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { privatePath } from '../../../../../services/remote-compute/private-path.js';
import { boundedJson } from '../../../../../services/remote-compute/contracts.js';
import { clientConfig } from '../../../../../services/remote-compute/client.js';
import { workKey } from '../../../../../services/remote-compute/team-contract.js';
import { errResult, jsonResult, type CliResult } from '../cli-result.js';
import type { ProductHttpDeps } from '../product-http.js';

const usage = 'Usage: zcc project shared list | default SOURCE | read SOURCE PATH | spawn SOURCE PROMPT | spawn --default PROMPT | status SOURCE THREAD | resume SOURCE THREAD';
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

export async function runSharedCheckout(args: string[], deps?: ProductHttpDeps): Promise<CliResult> {
  const [action, sourceId, value] = args;
  const file = process.env.ZANA_CHECKOUT_CLIENT;
  const useDefault = action === 'spawn' && sourceId === '--default';
  if (action === 'list' ? args.length !== 1 : action === 'default' ? args.length !== 2 || !uuid.test(sourceId) :
      !['read', 'spawn', 'status', 'resume'].includes(action) ||
      args.length !== 3 || (!useDefault && !uuid.test(sourceId)) || !value?.trim() ||
      ((action === 'status' || action === 'resume') && !uuid.test(value))) return errResult(usage, 2);
  if (!file) return errResult('Set ZANA_CHECKOUT_CLIENT to your private checkout login file', 2);
  try {
    privatePath(dirname(file), true);
    const raw = JSON.parse(readFileSync(privatePath(file), 'utf8'));
    if (!Number.isInteger(raw?.port)) return errResult('Set an explicit checkout tunnel port in the login file', 2);
    const config = clientConfig.parse(raw);
    if (!('grants' in config) || config.grants.length !== 1 || config.grants[0].target !== 'checkout') {
      return errResult('Use a dedicated checkout login file', 2);
    }
    const secret = workKey.parse(config.grants[0].secret);
    const body = action === 'list' ? { action } : action === 'default' ? { action, sourceId } : { action, sourceId: useDefault ? undefined : sourceId,
      [action === 'spawn' ? 'prompt' : action === 'read' ? 'path' : 'threadId']: value };
    const response = await (deps?.fetchImpl ?? fetch)('http://127.0.0.1:' + config.port + '/checkout', {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(90000),
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + secret },
      body: JSON.stringify({ clientProject: config.project, input: body })
    });
    if (response.status === 403) return errResult('Checkout unavailable. Check the grant, registration and machine.', 5);
    return jsonResult(await boundedJson(response, 2 * 1024 * 1024));
  } catch {
    return errResult('Could not confirm the checkout operation. Check the private login file and tunnel before retrying.');
  }
}
