import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ProductHttpContext } from '../../http/product-context.js';
import { registerThreadProvider, type ThreadProviderRecord } from './thread-provider-catalog.js';
import { validateProviderModelSelection } from './provider-model-validation.js';

const serverModels = vi.hoisted(() => vi.fn());
vi.mock('../providers/server-threads.js', () => ({ serverThreads: () => ({ models: serverModels }) }));

const handles: Array<{ unregister(): void }> = [];
afterEach(() => handles.splice(0).forEach((handle) => handle.unregister()));

function register(hint?: string): ThreadProviderRecord {
  handles.push(registerThreadProvider('provider-validation', {
    id: 'validation-provider',
    displayName: 'Validation Provider',
    models: { scope: 'workspace', ...(hint ? { unavailableHint: hint } : {}) },
    capabilities: {
      supportsServiceTier: false,
      fork: 'none',
      supportsManualCompaction: false,
      supportsThreadArchive: false,
      supportsThreadRename: false,
      permissionModes: ['full'],
      reasoningLevels: ['low', 'medium', 'high']
    }
  }));
  return {} as ThreadProviderRecord;
}

function context(customModels: Array<{ providerId: string; model: string }> = []) {
  const read = vi.fn(async () => ({
    models: [{
      id: 'live', model: 'live', displayName: 'Live', description: 'Live', isDefault: true,
      supportedReasoningEfforts: [{ reasoningEffort: 'medium' as const, description: 'Medium' }],
      defaultReasoningEffort: 'medium' as const
    }],
    selectedOnlyModels: [],
    modelLoadError: null
  }));
  const ctx = {
    modelCatalogs: { read },
    config: { getConfig: () => ({ customModels }) },
    pluginHostArtifacts: { get: () => ({ digest: 'a'.repeat(64), byteLength: 1 }) }
  } as unknown as ProductHttpContext;
  return { ctx, read };
}

describe('validateProviderModelSelection', () => {
  it.each([undefined, 'default'])('preserves provider defaults for model %s without catalog validation', async model => {
    const { ctx, read } = context();
    await expect(validateProviderModelSelection(ctx, {
      hostId: 'host-1', providerId: 'validation-provider', model
    })).resolves.toBeUndefined();
    expect(read).not.toHaveBeenCalled();
  });

  it('validates a server model against the provider catalog without requesting a checkout', async () => {
    const providerId = 'server-validation';
    handles.push(registerThreadProvider('trusted-test', {
      id: providerId, displayName: 'Server',
      capabilities: { permissionModes: ['full'], supportsServiceTier: false, fork: 'none' }
    }, undefined, undefined, { id: providerId, environment: [] }));
    const { ctx, read } = context();
    serverModels.mockResolvedValue({
      models: [], selectedOnlyModels: [{ id: 'server-model', model: 'server-model',
        supportedReasoningEfforts: [{ reasoningEffort: 'high' }] }], modelLoadError: null
    });
    const input = { hostId: 'offline', providerId, model: 'server-model' };
    await expect(validateProviderModelSelection(ctx, input)).resolves.toEqual(['high']);
    await expect(validateProviderModelSelection(ctx, { ...input, model: 'live' }))
      .rejects.toMatchObject({ code: 'invalid-model' });
    expect(serverModels).toHaveBeenCalledWith(providerId);
    expect(read).not.toHaveBeenCalled();
  });

  it('validates live models and their reasoning levels against the shared catalog', async () => {
    register();
    const { ctx, read } = context();
    await expect(validateProviderModelSelection(ctx, {
      hostId: 'host-1', providerId: 'validation-provider', cwd: '/workspace',
      model: 'live', reasoningLevel: 'medium'
    })).resolves.toEqual(['medium']);
    expect(read).toHaveBeenCalledWith(expect.objectContaining({
      scope: 'workspace', cwd: '/workspace', requiredModel: 'live'
    }));
    await expect(validateProviderModelSelection(ctx, {
      hostId: 'host-1', providerId: 'validation-provider', model: 'live', reasoningLevel: 'high'
    })).rejects.toMatchObject({ code: 'invalid-reasoning-level' });
  });

  it('accepts a bounded custom overlay and rejects unknown models', async () => {
    register();
    const { ctx } = context([{ providerId: 'validation-provider', model: 'custom' }]);
    await expect(validateProviderModelSelection(ctx, {
      hostId: 'host-1', providerId: 'validation-provider', model: 'custom'
    })).resolves.toEqual(['low', 'medium', 'high']);
    await expect(validateProviderModelSelection(ctx, {
      hostId: 'host-1', providerId: 'validation-provider', model: 'missing'
    })).rejects.toMatchObject({ code: 'invalid-model' });
  });

  it('appends the provider hint to the invalid-model message when declared', async () => {
    register('Run /scoped-models to include it.');
    const { ctx } = context();
    await expect(validateProviderModelSelection(ctx, {
      hostId: 'host-1', providerId: 'validation-provider', model: 'missing'
    })).rejects.toMatchObject({
      code: 'invalid-model',
      message: 'model is not available for Validation Provider: missing. Run /scoped-models to include it.'
    });
  });

  it('keeps the plain invalid-model message without a hint', async () => {
    register();
    const { ctx } = context();
    await expect(validateProviderModelSelection(ctx, {
      hostId: 'host-1', providerId: 'validation-provider', model: 'missing'
    })).rejects.toMatchObject({ message: 'model is not available for Validation Provider: missing' });
  });

  it('does not call a model unavailable when the catalogue failed to load', async () => {
    register();
    const { ctx, read } = context();
    read.mockResolvedValueOnce({ models: [], selectedOnlyModels: [], modelLoadError: { providerId: 'validation-provider', code: 'timeout', detail: 'no such directory' } } as never);
    await expect(validateProviderModelSelection(ctx, {
      hostId: 'host-1', providerId: 'validation-provider', cwd: '/missing', model: 'live'
    })).resolves.toBeUndefined();
  });
});
