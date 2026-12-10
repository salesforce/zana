import { viewCommandInputSchema, type ViewSummary } from '@zana-ai/zcc-domain';
import { errResult, type CliResult } from '../cli-result.js';
import { productRequest, renderOrJson, type ProductHttpDeps } from '../product-http.js';

export const viewsUsage = `Usage
  zcc views list [--json]
  zcc views get <id> [--json]
  zcc views update <id> '<layout-patch-json>' [--revision <revision>] [--json]
  zcc views duplicate <id> [name] [--json]
  zcc views show|hide|startup <id> [--json]
  zcc views delete <id> --confirm [--json]

Use the exact ID returned by list. Read the layout before updating it.
Layout keys include name, home, basicHome, destinations, basicSidebarOrder,
connectionId, showContext, providerSettings, and pinnedBots.`;

export async function runViewsCommand(subcommand: string | undefined, rest: string[], json: boolean, deps: ProductHttpDeps): Promise<CliResult> {
  const action = subcommand ?? 'list';
  const [id, value, revisionFlag, revision, ...extra] = rest;
  const input: Record<string, unknown> = { action, id };
  if (action === 'update') {
    if (!value || (revisionFlag !== undefined && (revisionFlag !== '--revision' || !revision || extra.length))) return errResult(viewsUsage, 2);
    try { input.patch = JSON.parse(value); }
    catch { return errResult('Supply a valid JSON layout patch.', 2); }
    input.revision = revision;
  } else if (action === 'duplicate' && value && rest.length === 2) {
    input.name = value;
  } else if (action === 'delete' && value === '--confirm' && rest.length === 2) {
    input.confirmDelete = true;
  } else if (action === 'list' ? rest.length !== 0 : rest.length !== 1 || action === 'delete') {
    return errResult(viewsUsage, 2);
  }
  const parsed = viewCommandInputSchema.safeParse(input);
  if (!parsed.success) return errResult(viewsUsage, 2);
  const reply = await productRequest<{ views?: ViewSummary[] }>('POST', '/api/v1/views', { body: parsed.data, deps });
  if (!reply.ok) return reply.result;
  const listing = reply.data.views?.map(view =>
    `${view.id}\t${view.name}\t${view.source}\t${view.hidden ? 'hidden' : 'visible'}${view.startup ? '\tstartup' : ''}`
  ).join('\n');
  return renderOrJson(json, reply.data, (listing ?? JSON.stringify(reply.data, null, 2)) + '\n');
}
