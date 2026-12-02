import { describe, expect, it } from 'vitest';
import type { PluginProviderDeclaration } from '../backend-contract.js';
import { validatePluginProviderDeclaration } from './host-policy.js';

function declaration(models?: unknown): PluginProviderDeclaration {
  return {
    id: 'sample-provider',
    displayName: 'Sample',
    capabilities: {
      supportsServiceTier: false,
      supportsThreadArchive: false,
      supportsThreadRename: false,
      fork: 'none',
      supportsNativeUserQuestion: false,
      supportsManualCompaction: false,
      permissionModes: ['full'],
      reasoningLevels: ['low', 'medium', 'high']
    },
    composerActions: [],
    ...(models === undefined ? {} : { models })
  } as unknown as PluginProviderDeclaration;
}

describe('provider models.refresh validation', () => {
  it('leaves refresh absent when undeclared', () => {
    const normalized = validatePluginProviderDeclaration(declaration({ scope: 'host' }));
    expect(normalized.models).not.toHaveProperty('refresh');
    expect(validatePluginProviderDeclaration(declaration()).models).not.toHaveProperty('refresh');
  });

  it.each(['default', 'infrequent'] as const)('carries %s through the normalized declaration', (refresh) => {
    expect(validatePluginProviderDeclaration(declaration({ scope: 'host', refresh })).models.refresh).toBe(refresh);
  });

  it.each(['hourly', '', 5, null, {}])('rejects invalid value %j', (refresh) => {
    expect(() => validatePluginProviderDeclaration(declaration({ refresh })))
      .toThrow('models.refresh must be one of default, infrequent');
  });
});
