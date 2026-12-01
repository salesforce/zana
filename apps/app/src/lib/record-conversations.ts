import type { PluginPageContext } from '@zana-ai/zcc-domain/thread-runtime';
import { apiJson } from './fetch-with-app-surface.js';

export interface RecordConversationRow { id: string; title: string | null; projectId: string }
const changedEvent = 'zcc:record-conversations-changed';

export async function listRecordConversations(page: PluginPageContext): Promise<RecordConversationRow[]> {
  const result = await apiJson<{ threads: RecordConversationRow[] }>('/record-conversations', { method: 'POST', body: JSON.stringify({ page }) });
  return result.threads;
}

export async function originRecord(threadId: string): Promise<PluginPageContext | null> {
  const result = await apiJson<{ page: PluginPageContext | null }>('/threads/' + encodeURIComponent(threadId) + '/record-context');
  return result.page;
}

interface RecordDestination { pluginId: string; panel: string; view?: string; profileId?: string; projectId?: string }
type RecordNavigationIntent = RecordDestination & { threadId: string; at: number };
let pending: RecordNavigationIntent | undefined;
const navigateEvent = 'zcc:open-record-thread';

export function rememberRecordNavigation(threadId: string, origin: PluginPageContext, profileId: string): void {
  if (!origin.view || !origin.page?.mention) return;
  pending = { threadId, pluginId: origin.pluginId, panel: origin.panel, view: origin.view, projectId: origin.projectId, profileId, at: Date.now() };
  window.dispatchEvent(new Event(navigateEvent));
}

export function subscribeRecordNavigation(target: RecordDestination, open: (id: string) => void): () => void {
  const receive = () => {
    if (pending && Date.now() - pending.at > 60_000) pending = undefined;
    if (!pending || pending.pluginId !== target.pluginId || pending.panel !== target.panel || pending.view !== target.view ||
      pending.profileId !== target.profileId || (target.projectId && pending.projectId !== target.projectId)) return;
    const id = pending.threadId;
    pending = undefined;
    open(id);
  };
  window.addEventListener(navigateEvent, receive);
  receive();
  return () => window.removeEventListener(navigateEvent, receive);
}

export function subscribeRecordConversations(listener: () => void): () => void {
  window.addEventListener(changedEvent, listener);
  return () => window.removeEventListener(changedEvent, listener);
}

export function notifyRecordConversations(): void {
  window.dispatchEvent(new Event(changedEvent));
}
