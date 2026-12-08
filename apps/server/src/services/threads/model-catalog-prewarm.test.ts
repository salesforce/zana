import type { AppConfig } from '@zana-ai/zcc-domain/product';
import { describe, expect, it } from 'vitest';
import { selectModelCatalogPrewarmProviders } from './model-catalog-prewarm.js';

const providers = [
  { id: 'claude-code', models: { scope: 'host' } },
  { id: 'codex', models: { scope: 'host' } },
  { id: 'acp-cursor', models: { scope: 'workspace' } },
  { id: 'acp-opencode' }
];

const ids = (rows: Array<{ id: string }>) => rows.map((row) => row.id);

describe('selectModelCatalogPrewarmProviders', () => {
  it('does not warm (and so never launches) a provider nobody chose as a default', () => {
    const config = { defaultThreadProviderId: 'codex' } as AppConfig;
    expect(ids(selectModelCatalogPrewarmProviders({ providers, config }))).toEqual(['codex']);
  });

  it('warms project defaults too, normalizing legacy harness ids', () => {
    const config = { defaultThreadProviderId: 'codex' } as AppConfig;
    expect(
      ids(selectModelCatalogPrewarmProviders({ providers, config, projectDefaults: ['claude', null, undefined, ''] }))
    ).toEqual(['claude-code', 'codex']);
  });

  it('falls back to the migrated app default when none is stored', () => {
    expect(ids(selectModelCatalogPrewarmProviders({ providers, config: { defaultHarness: 'codex' } as AppConfig }))).toEqual([
      'codex'
    ]);
  });

  it('never warms workspace-scoped or catalog-less providers, even when chosen', () => {
    const config = { defaultThreadProviderId: 'acp-cursor' } as AppConfig;
    expect(
      ids(selectModelCatalogPrewarmProviders({ providers, config, projectDefaults: ['acp-opencode'] }))
    ).toEqual([]);
  });
});
