import { beforeEach, describe, expect, it, vi } from 'vitest';

const discover = vi.hoisted(() => vi.fn());
vi.mock('../../cursor-model-catalog.js', async (orig) => ({
  ...(await orig<typeof import('../../cursor-model-catalog.js')>()),
  discoverCursorModels: discover,
  invalidateCursorModels: vi.fn()
}));

const { cursorHarness } = await import('../registration.js');
const { CursorProvider } = await import('../provider.js');

beforeEach(() => discover.mockReset());

describe('cursor refreshCatalog', () => {
  it('lists models keyed by binary alone and stores them on the provider', async () => {
    const models = [{ id: 'auto', label: 'Auto', scope: ['local'], evidenceVersion: '2026.01.23' }];
    discover.mockResolvedValue(models);
    const set = vi.spyOn(cursorHarness.implementation as InstanceType<typeof CursorProvider>, 'setDiscoveredModels');
    await cursorHarness.refreshCatalog!({ binary: '/bin/cursor-agent', normalizedVersion: '1.0.0' } as never);
    expect(discover).toHaveBeenCalledWith('/bin/cursor-agent');
    expect(set).toHaveBeenCalledWith(models);
  });
});
