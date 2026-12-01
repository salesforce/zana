import { apiJson } from './fetch-with-app-surface.js';
import { product } from './product-client.js';
import { preferredThreadProviderId } from '../components/legacy-agent-home.js';

export interface AuthoredViewPage {
  pluginId: string;
  projectId: string;
  name: string;
  starterRevision: string;
  revision: string | null;
  appUrl?: string;
  lastBuild?: { threadId: string; baseline: string | null };
}
export async function listAuthoredViewPages(): Promise<AuthoredViewPage[]> {
  return (await apiJson<{ pages: AuthoredViewPage[] }>('/view-pages')).pages;
}
export function getAuthoredViewPage(pluginId: string): Promise<AuthoredViewPage> {
  return apiJson('/view-pages/' + encodeURIComponent(pluginId));
}
export function createAuthoredViewPage(
  name: string,
  requestId = crypto.randomUUID() as string
): Promise<AuthoredViewPage> {
  return apiJson('/view-pages', { method: 'POST', body: JSON.stringify({ name, requestId }) });
}

export async function launchViewPageBuild(
  page: AuthoredViewPage,
  request: string,
  mode: 'create' | 'edit',
  context?: string,
  launchId = crypto.randomUUID() as string
): Promise<{ threadId: string; baseline: string | null }> {
  if (!request.trim()) throw Error('Describe what you want to build.');
  const current = await getAuthoredViewPage(page.pluginId);
  if (current.projectId !== page.projectId) throw Error('The page project changed. Reopen the editor.');
  const [options, config] = await Promise.all([
    product.threads.executionOptions({ projectId: current.projectId }),
    product.config.get()
  ]);
  const available = options.providers.filter((provider) => provider.available);
  const preferred =
    config.defaultThreadProviderId ?? preferredThreadProviderId({ defaultHarness: config.defaultHarness });
  const provider = available.find((candidate) => candidate.id === preferred) ?? available[0];
  if (!provider) throw Error('Connect an agent provider to build this page.');

  return apiJson('/view-pages/' + encodeURIComponent(current.pluginId) + '/build', {
    method: 'POST',
    body: JSON.stringify({ launchId, mode, request: request.trim(), view: context, providerId: provider.id })
  });
}
