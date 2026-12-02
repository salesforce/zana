import { callPluginRpc } from '@zana-ai/zcc-plugin-sdk/app';
import { createTerminalTransport, desktopTerminals, isLiveProjectCli, type ProjectShell, type TerminalHandlers } from './transport';

export type FleetDesktopAgent = { projectId: string; sessionId: string; title: string; profile: string; scheduled?: boolean };
export type FleetScope = { projectId?: string; desktop: readonly FleetDesktopAgent[]; searchQuery?: string; includeScheduled?: boolean; incomplete?: boolean };
type Callbacks = {
  scope(): FleetScope; visible?(): boolean; onReady?(viewId?: string): void;
  onBridgeExit?(projectId: string, sessionId: string): void;
  onDiscovery?(incomplete: boolean): void;
};
type Size = { cols: number; rows: number };
type Bridge = Size & { key: string; projectId: string; sessionId: string; input: { id: number; data: string }[] };
type Frame = { text: string; cursor: number; reset?: boolean; bridge?: Bridge; sourceReady?: string; sourceCols?: number };
type Original = ReturnType<ReturnType<typeof createTerminalTransport>['connectAgent']>;
type NativeAction = 'splitRight' | 'splitBelow' | 'toggleZoom';
const maxBytes = 1024 * 1024;
const closed = () => new Error('The Herdr view is disconnected.');
const validSize = (v: Size) => [v.cols, v.rows].every(n => Number.isInteger(n) && n >= 1 && n <= 2000);

function eligible(scope: FleetScope, target: Bridge) {
  return (!scope.projectId || scope.projectId === target.projectId) && scope.desktop.find(agent =>
    agent.projectId === target.projectId && agent.sessionId === target.sessionId && (scope.includeScheduled !== false || !agent.scheduled));
}

// Each chunk fits the 32 KiB UTF-8 wire limit, including non-ASCII output.
// Keep surrogate pairs intact at chunk boundaries.
function chunkEnd(data: string, max: number) {
  const end = Math.min(data.length, max);
  const last = data.charCodeAt(end - 1);
  return end < data.length && last >= 0xd800 && last <= 0xdbff ? end - 1 : end;
}

export function createFleetTransport(pluginId: string, callbacks: Callbacks) {
  function rpc<T>(name: string, fields: object) {
    return callPluginRpc(pluginId, 'desktop.fleet.' + name, fields) as Promise<T>;
  }
  let active: { dispose(): void; sync(): Promise<void>; action(name: NativeAction): Promise<void> } | undefined;
  return {
    sync: () => active?.sync() ?? Promise.resolve(),
    action: (name: NativeAction) => active?.action(name) ?? Promise.reject(closed()),
    connect(_shell: ProjectShell, handlers: TerminalHandlers, grid: Size) {
      active?.dispose();
      let disposed = false, reading = false, cursor = 0, viewId = '', queued = 0, weight = 0;
      let timer: ReturnType<typeof setTimeout> | undefined, sequence = Promise.resolve();
      let batch: { text: string; done: Promise<void> } | undefined;
      let syncTask: Promise<void> | undefined, needsSync = false, scopeVersion = 0;
      const initialProject = callbacks.scope().projectId;
      let viewport = grid, repainted = false;
      let repaint: { key: string; cols: number; painted: boolean } | undefined;

      type Binding = {
        target: Bridge; api: NonNullable<ReturnType<typeof desktopTerminals>>; original?: Original;
        lease?: string; ready: boolean; retired: boolean; cols: number; rows: number;
        queuedId: number; ack: number; out: string; writing: boolean; redraw: boolean; hasOutput: boolean;
      };
      let binding: Binding | undefined;
      const current = (b: Binding) => !disposed && binding === b && !b.retired && !!eligible(callbacks.scope(), b.target);
      function release(b: Binding) {
        b.retired = true;
        b.original?.dispose();
        b.original = undefined;
        b.out = '';
        if (b.lease) {
          const id = b.lease;
          b.lease = undefined;
          void b.api.closeAttachment!(id).catch(() => {});
        }
      }
      function clearBinding() {
        if (binding) release(binding);
        binding = undefined;
      }
      function stopBinding(b: Binding, message: string) {
        if (!current(b)) return;
        release(b);
        // Leave a focused, unreadable pane explicit. No original input can be
        // delivered again from this focus, even if the write outcome was uncertain.
        void rpc('output', { viewId, key: b.target.key, data: '\r\n' + message + '\r\n' }).catch(() => {});
        callbacks.onBridgeExit?.(b.target.projectId, b.target.sessionId);
      }
      function dispose() {
        if (disposed) return;
        disposed = true;
        clearTimeout(timer);
        clearBinding();
        if (active === api) { active = undefined; callbacks.onReady?.(); }
        if (viewId) void rpc('close', { viewId }).catch(() => {});
      }
      function fail(error: unknown) {
        if (disposed) return;
        dispose();
        handlers.onExit(error instanceof Error ? error.message : 'The Herdr view disconnected.');
      }
      function schedule(ms: number) {
        if (disposed || reading || !viewId) return;
        clearTimeout(timer);
        timer = setTimeout(() => { void poll().catch(fail); }, ms);
      }
      async function flush(b: Binding) {
        if (b.writing) return;
        b.writing = true;
        try {
          while (b.out && current(b)) {
            const end = chunkEnd(b.out, 8192);
            const data = b.out.slice(0, end);
            b.out = b.out.slice(end);
            const result = await rpc<{ok: boolean}>('output', { viewId, key: b.target.key, data });
            if (!result.ok) { release(b); return; }
            b.hasOutput = true;
          }
        } catch { stopBinding(b, 'The connection to this CLI agent ended.'); }
        finally { b.writing = false; }
      }
      function output(b: Binding, data: string) {
        if (!current(b) || !data) return;
        if (b.out.length + data.length > maxBytes) { stopBinding(b, 'This CLI agent produced more output than the connection could deliver.'); return; }
        b.out += data;
        void flush(b);
      }
      function route(b: Binding) {
        const conn = b.original;
        if (!current(b) || !b.ready || !conn) return;
        const frame = b.target;
        if (b.redraw || frame.cols !== b.cols || frame.rows !== b.rows) {
          b.cols = frame.cols; b.rows = frame.rows;
          if (b.redraw) {
            b.redraw = false;
            void conn.resize(frame.cols, frame.rows > 1 ? frame.rows - 1 : 2).catch(() => stopBinding(b, 'The CLI agent could not be resized.'));
          }
          void conn.resize(frame.cols, frame.rows).catch(() => stopBinding(b, 'The CLI agent could not be resized.'));
        }
        for (const event of frame.input) {
          if (event.id <= b.queuedId) continue;
          b.queuedId = event.id;
          // connectAgent orders writes/resizes and cancels pending work on dispose.
          void conn.write(event.data).then(() => {
            if (current(b)) { b.ack = event.id; schedule(0); }
          }, () => stopBinding(b, 'The CLI agent could not accept input.'));
        }
      }
      async function attach(b: Binding) {
        const { projectId, sessionId } = b.target;
        const rows = await b.api.list(projectId);
        if (!current(b)) return;
        const row = rows.find(item => item.id === sessionId && isLiveProjectCli(item, projectId));
        if (!row || (row.scheduled && callbacks.scope().includeScheduled === false)) {
          stopBinding(b, 'This CLI agent is no longer available in this view.'); return;
        }
        const local = !row.scheduled && !row.headless && !row.remotePid && !row.remoteTunnel && row.environment !== 'runtime-host';
        if (local && b.api.openAttachment && b.api.closeAttachment) {
          const lease = await b.api.openAttachment(projectId, sessionId);
          if (!lease?.id) throw new Error('The terminal attachment was refused.');
          if (!current(b)) { await b.api.closeAttachment(lease.id); return; }
          b.lease = lease.id;
        }
        b.original = createTerminalTransport(projectId).connectAgent({ id: sessionId, source: 'desktop', title: row.title }, {
          onData: data => output(b, data),
          onReset: () => output(b, '\x1bc'),
          onIncompleteHistory: () => { b.redraw = true; },
          onExit: () => stopBinding(b, 'This CLI agent disconnected.'),
        });
        await b.original.ready;
        b.ready = true;
        route(b);
      }
      function reconcile(frame?: Bridge) {
        if (!frame || !eligible(callbacks.scope(), frame)) { clearBinding(); return; }
        if (!frame.key || !validSize(frame) || !Array.isArray(frame.input)
          || !frame.input.every(e => Number.isSafeInteger(e.id) && e.id >= 0 && typeof e.data === 'string')) throw new Error('Herdr returned an invalid terminal bridge.');
        if (binding?.target.key === frame.key) {
          if (binding.target.sessionId !== frame.sessionId || binding.target.projectId !== frame.projectId) throw new Error('The terminal bridge identity changed.');
          binding.target = frame;
          route(binding);
        } else {
          clearBinding();
          const desktop = desktopTerminals();
          if (!desktop) return;
          const b: Binding = { target: frame, api: desktop, ready: false, retired: false,
            cols: 0, rows: 0, queuedId: -1, ack: -1, out: '', writing: false, redraw: false, hasOutput: false };
          binding = b;
          void attach(b).catch(() => stopBinding(b, 'Unable to attach to this CLI agent.'));
        }
      }
      async function restoreViewport() {
        if (!repaint || disposed) return;
        repaint = undefined;
        await rpc('send', { viewId, ...viewport });
      }
      // The native client may paint its first diff before the source pane has
      // its final width. Ask that private display for one complete layout pass
      // after its first populated frame. No terminal input is sent to the source.
      async function checkFirstPaint(frame: Frame) {
        const live = frame.bridge && binding?.hasOutput && current(binding) ? frame.bridge : undefined;
        const key = live?.key ?? frame.sourceReady, cols = live?.cols ?? frame.sourceCols;
        if (repaint) {
          const acknowledged = cols !== repaint.cols || key !== repaint.key;
          // A fixed-size split can keep the same width. Its new display frame
          // followed by an empty read means the native redraw has drained.
          if (acknowledged || (repaint.painted && !frame.text)) await enqueue(restoreViewport);
          else if (frame.text) repaint.painted = true;
        } else if (!repainted && key && cols && viewport.cols > 12 && frame.text && frame.text.length < 32768) {
          repainted = true;
          repaint = { key, cols, painted: false };
          await enqueue(() => repaint ? rpc('send', { viewId, cols: viewport.cols - 4, rows: viewport.rows }) : Promise.resolve());
        }
      }
      async function poll() {
        if (disposed || reading) return;
        reading = true;
        const version = scopeVersion, syncing = !!syncTask;
        let delay = 90;
        try {
          const ack = binding && current(binding) && binding.ack >= 0 ? { key: binding.target.key, id: binding.ack } : undefined;
          const frame = await rpc<Frame>('read', { viewId, cursor, ...(ack && { ack }) });
          if (disposed) return;
          if (!frame || !Number.isSafeInteger(frame.cursor) || frame.cursor < 0 || typeof frame.text !== 'string') throw new Error('Herdr returned an invalid terminal frame.');
          if (frame.reset) handlers.onReset();
          if (frame.text) handlers.onData(frame.text);
          if (frame.reset) handlers.onIncompleteHistory?.();
          cursor = frame.cursor;
          if (version === scopeVersion && !syncing && !syncTask) {
            reconcile(frame.bridge);
            await checkFirstPaint(frame);
          }
          delay = callbacks.visible?.() === false ? 500 : frame.text.length >= 32768 ? 0 : frame.text || frame.bridge?.input.length ? 20 : 90;
        } finally { reading = false; }
        schedule(delay);
      }
      function sync() {
        scopeVersion++;
        if (binding && !eligible(callbacks.scope(), binding.target)) clearBinding();
        needsSync = true;
        if (!viewId || disposed) return Promise.resolve();
        if (!syncTask) syncTask = Promise.resolve().then(async () => {
          while (needsSync && !disposed) {
            needsSync = false;
            const version = scopeVersion, { projectId, ...fields } = callbacks.scope();
            if (projectId !== initialProject) throw new Error('Reopen Herdr in the selected project.');
            const result = await rpc<{incomplete?:boolean}>('sync', { viewId, ...fields });
            if (!disposed && version === scopeVersion && typeof result?.incomplete === 'boolean') callbacks.onDiscovery?.(result.incomplete);
          }
        }).finally(() => { syncTask = undefined; schedule(0); });
        return syncTask;
      }
      async function start() {
        await Promise.resolve();
        if (disposed) return;
        const result = await rpc<{viewId:string; incomplete?:boolean}>('start', { ...callbacks.scope(), ...grid });
        if (!result?.viewId) throw new Error('Herdr did not return a view handle.');
        if (disposed) { await rpc('close', { viewId: result.viewId }); return; }
        viewId = result.viewId;
        if (needsSync) await sync();
        else if (typeof result.incomplete === 'boolean') callbacks.onDiscovery?.(result.incomplete);
        if (!disposed) { callbacks.onReady?.(viewId); schedule(0); }
      }
      function enqueue(op: () => Promise<unknown>) {
        if (disposed || !viewId) return Promise.reject(closed());
        if (queued >= 256) return Promise.reject(new Error('The terminal input queue is full.'));
        queued++;
        const task = sequence.then(async () => { if (!disposed) { await op(); schedule(0); } }).finally(() => { queued--; });
        sequence = task.catch(fail);
        return task;
      }
      function action(name: NativeAction) {
        batch = undefined;
        return enqueue(async () => { await restoreViewport(); await rpc('action', { viewId, action: name }); });
      }
      const api = { dispose, sync, action };
      active = api;
      return {
        ready: start().catch(error => { dispose(); throw error; }), dispose,
        write(data: string) {
          if (!data) return Promise.resolve();
          if (weight + data.length > 256 * 1024) return Promise.reject(new Error('The terminal input buffer is full.'));
          if (batch) { batch.text += data; weight += data.length; return batch.done; }
          const group = { text: data, done: Promise.resolve() };
          batch = group; weight += data.length;
          group.done = enqueue(async () => {
            if (batch === group) batch = undefined;
            await restoreViewport();
            let rest = group.text;
            while (rest && !disposed) {
              const end = chunkEnd(rest, 4096);
              await rpc('send', { viewId, data: rest.slice(0, end) });
              rest = rest.slice(end);
            }
          }).finally(() => { if (batch === group) batch = undefined; weight -= group.text.length; });
          return group.done;
        },
        resize(cols: number, rows: number) {
          batch = undefined;
          viewport = { cols, rows };
          repaint = undefined;
          return enqueue(() => rpc('send', { viewId, cols, rows }));
        },
      };
    },
  };
}
