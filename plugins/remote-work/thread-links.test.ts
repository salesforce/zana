import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { createFakePluginHost } from '@zana-ai/zcc-plugin-sdk/testing';
import { threadLinks } from './thread-links.js';

it('keeps links local to the private thread, account and destination without retaining titles or messages', async () => {
  const getThread = vi.fn(async ({ threadId }: { threadId: string }) => ({
    id: threadId,
    visibility: 'visible',
    projectId: 'app',
    hostId: 'local',
    title: 'Private heading',
    status: 'idle',
    environmentId: null,
    providerId: 'fake'
  }));
  const { zcc, harness } = createFakePluginHost({ pluginId: 'remote-work', getThread });
  const address = { projectId: 'app', target: 'east', grantId: randomUUID(), sourceId: 'private-thread' };
  const shared = randomUUID();
  const { source, remember } = threadLinks(zcc);
  expect(await source(address)).toMatchObject({ title: 'Private heading' });
  await Promise.all([remember(address, shared), remember({ ...address, sourceId: 'other' }, randomUUID())]);
  expect((await threadLinks(zcc).source(address)).sharedId).toBe(shared);
  for (const change of [{ grantId: randomUUID() }, { target: 'west' }, { sourceId: 'third' }])
    expect((await source({ ...address, ...change })).sharedId).toBeUndefined();
  expect(JSON.stringify([...harness.kv.values()])).not.toMatch(/Private heading|private-thread/);
  await expect(source({ ...address, projectId: 'foreign' })).rejects.toThrow('unavailable');
  getThread.mockImplementation(async ({ threadId }) => ({
    id: threadId,
    projectId: 'app',
    visibility: 'hidden',
    hostId: 'local',
    title: 'Hidden',
    status: 'idle',
    environmentId: null,
    providerId: 'fake'
  }));
  await expect(source(address)).rejects.toThrow('unavailable');
  await Promise.all(Array.from({ length: 102 }, (_, i) => remember({ ...address, sourceId: 'child' + i }, randomUUID())));
  expect([...harness.kv.values()][0]).toHaveLength(100);
  expect(
    await threadLinks(zcc)
      .source({ ...address, sourceId: 'missing' })
      .catch(() => null)
  ).toBeNull();
  await harness.dispose();
});
