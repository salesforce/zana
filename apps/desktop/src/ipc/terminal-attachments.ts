import type { BrowserWindow, WebContentsDidStartNavigationEventParams } from 'electron';
import { IPC } from '@zana-ai/zcc-desktop-contract';
import type { IpcCtx } from './ctx.js';
import { TerminalAttachments } from '../terminal-attachments.js';

/** Uses the registered, top-level app window as principal. No HTTP/product-server endpoint. */
export function registerTerminalAttachmentIpc(
  handle: IpcCtx['safeHandleFromWindow'],
  options: ConstructorParameters<typeof TerminalAttachments>[0]
): () => void {
  const attachments = new TerminalAttachments(options);
  const owners = new Map<number, { signal: AbortSignal; forget(): void }>();

  function ownerSignal(win: BrowserWindow): AbortSignal {
    const existing = owners.get(win.id);
    if (existing) return existing.signal;
    const lifetime = new AbortController();
    const contents = win.webContents;
    const id = win.id;
    const forget = () => {
      owners.delete(id);
      lifetime.abort();
      attachments.closeWindow(id);
      contents.off('destroyed', forget);
      contents.off('render-process-gone', forget);
      contents.off('did-start-navigation', navigation);
    };
    // A renderer reload replaces the lease owner even when webContents.id is retained.
    const navigation = (details: WebContentsDidStartNavigationEventParams) => {
      if (details.isMainFrame && !details.isSameDocument) forget();
    };
    owners.set(id, { signal: lifetime.signal, forget });
    contents.once('destroyed', forget);
    contents.once('render-process-gone', forget);
    contents.on('did-start-navigation', navigation);
    return lifetime.signal;
  }

  const rethrow = (error: unknown): never => { throw error; };
  handle<[unknown, unknown], { id: string }>(IPC.terminals.openAttachment, (win, projectId, sessionId) =>
    attachments.open(win.id, projectId, sessionId, ownerSignal(win)), rethrow);
  handle<[unknown], void>(IPC.terminals.closeAttachment, (win, id) => attachments.close(win.id, id), rethrow);
  return () => {
    for (const owner of owners.values()) owner.forget();
    attachments.dispose();
  };
}
