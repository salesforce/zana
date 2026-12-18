import { z } from 'zod';
import type { ZccPluginApi } from '@zana-ai/zcc-plugin-sdk/server';
import { digest } from '../../services/remote-compute/contracts.js';

// Keep only opaque local pointers. The controller never needs to know the private thread ID.
const storageKey = 'shared-thread-links-v1';
const links = z.array(z.object({ key: z.string().length(64), id: z.uuid() })).max(100);
export const sourceId = z
  .string()
  .min(1)
  .max(180)
  .regex(/^[a-zA-Z0-9_.:-]+$/);
export type ThreadSource = { title: string; sharedId?: string };
type Address = { projectId: string; target: string; grantId: string; sourceId: string };

export function threadLinks(zcc: ZccPluginApi) {
  let pending = Promise.resolve();
  async function load() {
    return links.parse((await zcc.storage.kv.get(storageKey)) ?? []);
  }
  function key({ projectId, target, grantId, sourceId }: Address) {
    return digest([projectId, target, grantId, sourceId]);
  }
  async function source(address: Address): Promise<ThreadSource> {
    const thread = await zcc.sdk.threads.get({ threadId: address.sourceId });
    if (
      !thread ||
      thread.id !== address.sourceId ||
      thread.projectId !== address.projectId ||
      thread.visibility !== 'visible' ||
      thread.archivedAt != null ||
      thread.deletedAt != null
    )
      throw new Error('Private thread unavailable');
    const pointer = (await load()).find((row) => row.key === key(address));
    return { title: (thread.title ?? '').trim().slice(0, 120), sharedId: pointer?.id };
  }
  function remember(address: Address, id: string) {
    const write = pending.then(async () => {
      const pointer = { key: key(address), id };
      const saved = (await load()).filter((row) => row.key !== pointer.key);
      await zcc.storage.kv.set(storageKey, links.parse([pointer, ...saved.slice(0, 99)]));
    });
    pending = write.catch(() => {});
    return write;
  }
  return { source, remember };
}
