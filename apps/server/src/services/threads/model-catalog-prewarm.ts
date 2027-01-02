import type { AppConfig } from '@zana-ai/zcc-domain/product';
import { ensureThreadProviderDefault } from '../config/config-store.js';
import { canonicalThreadProviderId } from './thread-provider-catalog.js';

interface PrewarmCandidate {
  id: string;
  placement?: 'host' | 'server';
  models?: { scope?: string } | undefined;
}

/**
 * Host-scoped model catalogs to warm at plugin start and host connect.
 *
 * Warming a catalog launches that provider's bridge, which may probe its CLI.
 * Only providers the user has chosen as an app or project default are warmed,
 * so someone who never uses a provider never pays for (or sees errors from)
 * its probe. Every other catalog still loads on demand when its picker opens.
 */
export function selectModelCatalogPrewarmProviders<T extends PrewarmCandidate>(input: {
  providers: readonly T[];
  config: AppConfig;
  projectDefaults?: Iterable<string | null | undefined>;
}): T[] {
  const chosen = new Set<string>();
  const add = (id: string | null | undefined) => {
    if (typeof id === 'string' && id.length > 0) chosen.add(canonicalThreadProviderId(id));
  };
  add(ensureThreadProviderDefault(input.config).defaultThreadProviderId);
  for (const id of input.projectDefaults ?? []) add(id);
  return input.providers.filter(
    (provider) => provider.placement !== 'server' && provider.models?.scope === 'host' && chosen.has(canonicalThreadProviderId(provider.id))
  );
}
