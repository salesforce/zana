import { getConversationThread } from '@zana-ai/zcc-db';
import type { PluginSdkThreads } from '@zana-ai/zcc-plugin-sdk/server';
import type { ProductHttpContext } from '../http/product-context.js';
import { isSafeRelPath } from '../http/library-via-host.js';
import { listThreadStorageFiles } from '../services/threads/thread-storage.js';
import { openThreadFilePreview, previewFileDepsFromContext } from '../services/threads/preview-file.js';

export function pluginThreadStorageFiles(
  ctx: ProductHttpContext, pluginId: string, assertLive: () => void
): NonNullable<PluginSdkThreads['storageFiles']> {
  function assertOwner(threadId: string) {
    assertLive();
    if (typeof threadId !== 'string' || getConversationThread(ctx.db, threadId)?.originPluginId !== pluginId) {
      throw new Error('Files require a conversation owned by this plugin.');
    }
  }
  async function list({ threadId }: { threadId: string }) {
    assertOwner(threadId);
    const { files, truncated } = await listThreadStorageFiles(ctx, threadId);
    return { files, truncated };
  }
  return {
    list,
    async open({ threadId, path }) {
      if (typeof path !== 'string' || !isSafeRelPath(path)) throw new Error('Invalid file path.');
      const { files } = await list({ threadId });
      if (!files.some(file => file.path === path)) throw new Error('This file is no longer available.');
      assertOwner(threadId);
      const result = openThreadFilePreview(previewFileDepsFromContext(ctx), { threadId, source: 'thread-storage', path });
      if (!result.delivered) throw new Error('Open Zana on this machine to preview the file.');
    }
  };
}
