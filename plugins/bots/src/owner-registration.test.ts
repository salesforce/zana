import { createFakePluginHost } from '@zana-ai/zcc-plugin-sdk/testing';
import { expect, it, vi } from 'vitest';
import plugin from '../server.js';

vi.mock('./owner-authority.js', () => ({ ownerAuthority: 'test-owner', ownerCheckUrl: undefined }));

it('keeps the private owner separate from the desktop registry and rejects a forged owner command', async () => {
  const { harness, zcc } = createFakePluginHost({
    pluginId: 'bots',
    listProjects: async () => [{ id: 'default', name: 'Default', quickAgent: true }]
  });
  try {
    await plugin(zcc);
    expect(await harness.callRpc('list', {})).toEqual([]);
    expect(harness.schedules.some(schedule => schedule.name === 'owner-sync')).toBe(false);
    await expect(harness.callRpc('ownerCommand', { authority: 'other' })).rejects.toThrow('no longer owns');
  } finally {
    await harness.dispose();
  }
});
