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

describe('provider models.unavailableHint validation', () => {
  it('leaves the hint absent when undeclared', () => {
    expect(validatePluginProviderDeclaration(declaration({ scope: 'host' })).models).not.toHaveProperty('unavailableHint');
  });

  it('carries a trimmed hint through the normalized declaration', () => {
    expect(validatePluginProviderDeclaration(declaration({ unavailableHint: '  Check /scoped-models.  ' })).models.unavailableHint)
      .toBe('Check /scoped-models.');
  });

  it.each(['', '   ', 5, null, 'a'.repeat(301), 'two\nlines', 'bell\u0007'])('rejects invalid hint %j', (unavailableHint) => {
    expect(() => validatePluginProviderDeclaration(declaration({ unavailableHint })))
      .toThrow('models.unavailableHint must be a single-line string');
  });
});
