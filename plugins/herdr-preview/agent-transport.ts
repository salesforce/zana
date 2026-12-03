import { callPluginRpc } from '@zana-ai/zcc-plugin-sdk/app';
import type { ProjectShell, TerminalHandlers } from './transport';

type Identity = { pluginId: string; projectId: string; sessionId: string; attachmentId: string };
type Chunk = { text: string; cursor: number; reset: boolean };

export function createAgentTransport(identity: Identity, visible: () => boolean, change: (id?: string) => void) {
  function rpc<T>(name: string, input: Record<string, unknown>) {
    return (callPluginRpc(identity.pluginId, 'desktop.agent.' + name, input) as Promise<T>).catch(error => {
      throw new Error('Herdr ' + name + ' failed. ' + (error instanceof Error ? error.message : 'Connection unavailable.'));
    });
  }
  let sendAction: ((id: string, name: string) => Promise<void>) | undefined;
  return {
    action(viewId: string, name: string) {
      return sendAction?.(viewId, name) ?? Promise.reject(new Error('Terminal attachment is closed.'));
    },
    connect(_shell: ProjectShell, handlers: TerminalHandlers, grid: { cols: number; rows: number }) {
      let viewId: string | undefined;
      let disposed = false, reading = false, cursor = 0, queued = 0, queuedChars = 0;
      let sequence = Promise.resolve(), timer: ReturnType<typeof setTimeout>;
      let inputBatch: { data: string; completion: Promise<void> } | undefined;
      function dispose() {
        if (disposed) return;
        disposed = true;
        clearTimeout(timer);
        if (sendAction === control) sendAction = undefined;
        change();
        if (viewId) void rpc('close', { viewId }).catch(() => {});
      }
      function fail(error: unknown) {
        if (disposed) return;
        dispose();
        handlers.onExit(error instanceof Error ? error.message : 'The Herdr workbench disconnected.');
      }
      function schedule(ms: number) {
        if (disposed || reading) return;
        clearTimeout(timer);
        timer = setTimeout(() => { void poll().catch(fail); }, ms);
      }
      async function poll() {
        reading = true;
        const chunk = await rpc<Chunk>('read', { viewId, cursor });
        reading = false;
        if (disposed) return;
        if (chunk.reset) handlers.onReset();
        if (chunk.text) handlers.onData(chunk.text);
        if (chunk.reset) handlers.onIncompleteHistory?.();
        cursor = chunk.cursor;
        schedule(visible() ? (chunk.text.length >= 32768 ? 0 : chunk.text ? 20 : 90) : 1000);
      }
      async function attach() {
        // A discarded StrictMode mount never starts a native client.
        await Promise.resolve();
        if (disposed) return;
        const { projectId, sessionId, attachmentId } = identity;
        const result = await rpc<{viewId:string}>('start', { projectId, sessionId, attachmentId, ...grid });
        if (!result?.viewId) throw new Error('Herdr start failed. Missing view handle.');
        viewId = result.viewId;
        if (disposed) { await rpc('close', { viewId }); return; }
        sendAction = control;
        change(viewId);
        schedule(0);
      }
      function control(id: string, name: string) {
        if (id !== viewId) return Promise.reject(new Error('Terminal attachment is closed.'));
        // Close the previous batch synchronously while JS still handles the
        // click. New keystrokes must wait behind the native pane operation.
        inputBatch = undefined;
        return enqueue(async () => { await rpc('action', { viewId, action: name }); });
      }
      function enqueue(work: () => Promise<void>) {
        if (disposed || !viewId) return Promise.reject(new Error('Terminal attachment is closed.'));
        if (queued >= 256) return Promise.reject(new Error('Terminal operation queue exceeded.'));
        queued++;
        const task = sequence.then(async () => {
          if (disposed) return;
          await work();
          schedule(0);
        }).finally(() => { queued--; });
        sequence = task.catch(fail);
        return task;
      }
      return {
        ready: attach(), dispose,
        write(data: string) {
          if (!data) return Promise.resolve();
          if (queuedChars + data.length > 256 * 1024) return Promise.reject(new Error('Terminal input buffer exceeded.'));
          queuedChars += data.length;
          // An xterm can reply to all 256 OSC palette queries in one parser
          // callback. These are consecutive PTY bytes, just like pasted text.
          if (inputBatch) {
            inputBatch.data += data;
            return inputBatch.completion;
          }
          const batch = { data, completion: Promise.resolve() };
          inputBatch = batch;
          batch.completion = enqueue(async () => {
            if (inputBatch === batch) inputBatch = undefined;
            for (const [piece] of batch.data.matchAll(/[\s\S]{1,4096}/gu)) {
              if (disposed) break;
              await rpc('send', { viewId, data: piece });
            }
          }).finally(() => {
            if (inputBatch === batch) inputBatch = undefined;
            queuedChars -= batch.data.length;
          });
          return batch.completion;
        },
        resize(cols: number, rows: number) {
          // Sizes are ordering barriers between input batches.
          inputBatch = undefined;
          return enqueue(async () => { await rpc('send', { viewId, cols, rows }); });
        },
      };
    },
  };
}
