import {
  deleteDeferredThreadMessage, getThreadPluginMetadata, patchThreadPluginMetadata, listDeferredThreadMessages, type ZccDatabase
} from '@zana-ai/zcc-db';
import { MODERN_SQUAD_PRIVATE_NAMESPACE } from '@zana-ai/zcc-domain/squad-origin';

/** A receipt can settle while admission, attachment resolution or a queued drain is awaiting I/O. */
export function squadDeliveryPending(db: ZccDatabase, threadId: string, key: string): boolean {
  const { metadata, corrupt } = getThreadPluginMetadata(db, threadId, MODERN_SQUAD_PRIVATE_NAMESPACE);
  const receipt = metadata[key];
  return !corrupt && metadata.squadBinding === threadId && !metadata.squadStopRequested && !metadata.squadStopped
    && !!receipt && typeof receipt === 'object' && !Array.isArray(receipt)
    && (receipt.state === 'uncertain' || receipt.state === 'accepted');
}

/** Only host-tagged rows belong to the Squad. Never infer ownership from the message text. */
export function retireSquadDeliveries(db: ZccDatabase, threadId: string, key?: string): boolean {
  let changed = false;
  for (const row of listDeferredThreadMessages(db, threadId)) {
    let tag: unknown;
    try { tag = JSON.parse(row.payload)?.squadDeliveryKey; } catch { continue; }
    if (typeof tag !== 'string' || (key !== undefined && tag !== key)) continue;
    if (deleteDeferredThreadMessage(db, { threadId, id: row.id })) changed = true;
  }
  return changed;
}

// An edit replaces a host delivery with a user turn. Settle its original
// receipt in the same transaction as the edit so replay cannot recreate it.
export function settleRewrittenDelivery(db: ZccDatabase, threadId: string, key: string): void {
  const { metadata } = getThreadPluginMetadata(db, threadId, MODERN_SQUAD_PRIVATE_NAMESPACE);
  const receipt = metadata[key];
  if (metadata.squadBinding !== threadId || !key.startsWith('delivery_') || !receipt
    || typeof receipt !== 'object' || Array.isArray(receipt)) return;
  const result = patchThreadPluginMetadata(db, {
    threadId, pluginId: MODERN_SQUAD_PRIVATE_NAMESPACE, remove: [], set: { [key]: { ...receipt, state: 'completed' } }
  });
  if (!result.ok) throw new Error('Cannot settle the original Squad delivery');
}

/** A user can stop the member directly, outside the Squad control route. */
export function stopDirectSquadDeliveries(db: ZccDatabase, threadId: string): void {
  db.transaction(() => {
    const { metadata } = getThreadPluginMetadata(db, threadId, MODERN_SQUAD_PRIVATE_NAMESPACE);
    if (metadata.squadBinding !== threadId) return;
    const result = patchThreadPluginMetadata(db, {
      threadId, pluginId: MODERN_SQUAD_PRIVATE_NAMESPACE, remove: [], set: {
        squadStopRequested: true,
        ...(metadata.squadResumeStarted !== undefined ? { squadResumeCancelled: metadata.squadResumeStarted } : {})
      }
    });
    if (!result.ok) throw new Error('Cannot stop Squad delivery');
    retireSquadDeliveries(db, threadId);
  });
}
