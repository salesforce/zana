export type ProjectShell = { id: string; title: string; source: 'desktop' | 'product'; launchCommand?: string };
export type TerminalHandlers = {
  onData(data: string, replayed?: boolean): void;
  onExit(reason: string): void;
  onReset(): void;
  onIncompleteHistory?(): void;
};

type RecordRow = {
  id: string; projectId: string; title: string; profile: string; status: string;
  providerSignIn?: object; exitCode?: number; launchCommand?: string;
};
export type DesktopCliRecord = RecordRow & {
  capabilitySurface?: { surface: string }; scheduled?: boolean; remembered?: boolean;
  headless?: boolean; remotePid?: number; remoteTunnel?: { ok: boolean; reason?: string }; environment?: string;
};
export function isLiveProjectCli(row: DesktopCliRecord, projectId: string) {
  return row.projectId === projectId && !!row.id && !!row.profile && row.profile !== 'shell'
    && (!row.capabilitySurface || row.capabilitySurface.surface === 'pty')
    && (row.status === 'running' || row.status === 'starting') && !row.providerSignIn && !row.remembered;
}
type NativeTerminals = {
  list(projectId: string): Promise<DesktopCliRecord[]>;
  openAttachment?(projectId: string, sessionId: string): Promise<{ id: string }>;
  closeAttachment?(id: string): Promise<void>;
  backlog(id: string): Promise<string>;
  write(id: string, data: string): Promise<void>;
  resize(id: string, cols: number, rows: number): Promise<void>;
  onData(cb: (id: string, data: string) => void): () => void;
  onExit(cb: (id: string, code: number) => void): () => void;
};
type Snapshot = { text: string; startOffset: number; endOffset: number };

const historyLimit = 256 * 1024;
const tailSize = 8192;
const inputLimit = 256 * 1024;
const detached = 'The terminal is disconnected.';

function errorText(error: unknown) {
  return error instanceof Error ? error.message : 'The terminal is unavailable.';
}

export function desktopTerminals() {
  return (window as Window & { cc?: { terminals?: NativeTerminals } }).cc?.terminals;
}

async function request<T>(path: string, body?: object, signal?: AbortSignal): Promise<T> {
  if (!['http:', 'https:'].includes(window.location.protocol)) throw new Error('Open this terminal in Zana.');
  const response = await fetch('/api/v1/terminals' + path, {
    method: body ? 'POST' : 'GET', mode: 'same-origin', credentials: 'same-origin', redirect: 'error', cache: 'no-store',
    headers: body ? { 'content-type': 'application/json' } : undefined,
    body: body && JSON.stringify(body),
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(12000)]) : AbortSignal.timeout(12000),
  });
  if (!response.ok) {
    const detail = await response.json().catch(() => ({}));
    throw new Error(detail.message || detail.error || 'Terminal request failed (' + response.status + ').');
  }
  return response.json();
}

function shellFrom(row: RecordRow, projectId: string, source: ProjectShell['source']) {
  if (!row || !projectId || row.projectId !== projectId || typeof row.id !== 'string' || !row.id ||
      row.profile !== 'shell' || row.status !== 'running' || row.providerSignIn) return;
  return { id: row.id, title: row.title || 'Terminal', source,
    ...(typeof row.launchCommand === 'string' && { launchCommand: row.launchCommand }),
  };
}

// The desktop IPC stream predates output cursors. Data arriving before the first
// backlog response can already be its suffix. Match this bounded overlap in linear time.
function initialOverlap(history: string, incoming: string) {
  if (!incoming) return 0;
  const prefix = new Int32Array(incoming.length);
  let matched = 0;
  for (let i = 1; i < incoming.length; i++) {
    while (matched && incoming[i] !== incoming[matched]) matched = prefix[matched - 1];
    if (incoming[i] === incoming[matched]) matched++;
    prefix[i] = matched;
  }
  matched = 0;
  for (let i = Math.max(0, history.length - incoming.length); i < history.length; i++) {
    while (matched && (matched === incoming.length || history[i] !== incoming[matched])) matched = prefix[matched - 1];
    if (history[i] === incoming[matched]) matched++;
  }
  return matched;
}

export function createTerminalTransport(projectId: string) {
  function checkProject() {
    if (!projectId?.trim()) throw new Error('Choose a Zana project to open a terminal.');
  }

  async function list(): Promise<ProjectShell[]> {
    checkProject();
    const [owner, product] = await Promise.all([
      desktopTerminals()?.list(projectId) ?? [], request<{ sessions: RecordRow[] }>(''),
    ]);
    const byId = new Map<string, ProjectShell>();
    for (const [source, rows] of [['desktop', owner], ['product', product.sessions]] as const) {
      for (const row of rows) {
        const shell = shellFrom(row, projectId, source);
        if (shell) byId.set(shell.id, shell);
      }
    }
    return [...byId.values()];
  }

  async function create(workbench?: {command: string; title: string}): Promise<ProjectShell> {
    checkProject();
    const result = await request<{ ok: boolean; value: RecordRow }>('', {
      projectId, profile: 'shell', cols: 80, rows: 24,
      ...(workbench && { command: workbench.command, title: workbench.title }),
    });
    const shell = result.ok && shellFrom(result.value, projectId, 'product');
    if (!shell) throw new Error('Zana could not open the project shell.');
    return shell;
  }

  function connectTerminal(shell: ProjectShell, handlers: TerminalHandlers, cli: boolean) {
    const controller = new AbortController();
    const { id, source } = shell;
    const path = '/' + encodeURIComponent(id);
    const api = desktopTerminals();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let nextReadAt = Infinity;
    let offData: (() => void) | undefined;
    let offExit: (() => void) | undefined;
    let cursor: number | undefined;
    let terminalChecked = 0;
    let reading = false;

    function dispose() {
      if (controller.signal.aborted) return;
      controller.abort();
      clearTimeout(timer);
      offData?.();
      offExit?.();
    }
    function assertOpen() {
      if (controller.signal.aborted) throw new Error(detached);
    }
    function end(reason: string) {
      if (controller.signal.aborted) return;
      dispose();
      handlers.onExit(reason);
    }
    async function verifyProduct() {
      const { session } = await request<{session: RecordRow}>(path, undefined, controller.signal);
      if (session?.id !== id || !shellFrom(session, projectId, 'product')) throw new Error('This shell is no longer running in this project.');
      terminalChecked = Date.now();
    }
    async function snapshot(bytes: number) {
      const result = await request<Snapshot>(path + '/output?tailBytes=' + bytes, undefined, controller.signal);
      if (typeof result.text !== 'string' || result.text.length > historyLimit ||
          !Number.isSafeInteger(result.startOffset) || result.startOffset < 0 ||
          !Number.isSafeInteger(result.endOffset) || result.endOffset - result.startOffset !== result.text.length) {
        throw new Error('Zana returned an invalid terminal snapshot.');
      }
      return result;
    }
    function schedule(delay: number) {
      if (controller.signal.aborted) return;
      const now = performance.now();
      const deadline = now + delay;
      // A burst of drag input can bring a poll forward, but never postpone it.
      // While reading, keep the earliest request for the next poll.
      if (timer !== undefined && deadline >= nextReadAt) return;
      nextReadAt = Math.min(nextReadAt, deadline);
      if (reading) return;
      clearTimeout(timer);
      timer = setTimeout(() => {
        timer = undefined;
        nextReadAt = Infinity;
        void poll().catch(error => end(errorText(error)));
      }, Math.max(0, nextReadAt - now));
    }
    async function poll() {
      reading = true;
      let active = false;
      try {
        // Read a short tail on idle terminals. Refill from the retained history
        // only when a burst goes beyond it or when first attaching.
        let next = await snapshot(cursor === undefined ? historyLimit : tailSize);
        if (cursor !== undefined && cursor < next.startOffset) next = await snapshot(historyLimit);
        assertOpen();
        const reset = cursor !== undefined && (cursor < next.startOffset || cursor > next.endOffset);
        const history = cursor === undefined || reset;
        const text = history ? next.text : next.text.slice(cursor! - next.startOffset);
        if (reset) handlers.onReset();
        if (text) { handlers.onData(text, history); active = true; }
        if (history && next.startOffset > 0) handlers.onIncompleteHistory?.();
        cursor = next.endOffset;
        if (Date.now() - terminalChecked > 3000) await verifyProduct();
      } finally { reading = false; }
      schedule(active ? 100 : 500);
    }
    async function attach() {
      checkProject();
      if (cli && source !== 'desktop') throw new Error('Choose a running desktop CLI agent.');
      if (source === 'product') {
        await verifyProduct();
        assertOpen();
        await poll();
        return;
      }
      if (!api || source !== 'desktop') throw new Error('This desktop terminal is unavailable.');
      const rows = await api.list(projectId);
      assertOpen();
      if (!rows.some(row => row.id === id && (cli ? isLiveProjectCli(row, projectId) : shellFrom(row, projectId, 'desktop')))) {
        throw new Error(cli ? 'This CLI agent is no longer running in this project.' : 'This shell is no longer running in this project.');
      }
      let live = false;
      let pending = '';
      offData = api.onData((sessionId, data) => {
        if (sessionId !== id || controller.signal.aborted || !data) return;
        if (live) handlers.onData(data);
        else if (pending.length + data.length <= historyLimit) pending += data;
        else end('The terminal produced too much output while connecting. Open it again.');
      });
      offExit = api.onExit((sessionId, code) => {
        if (sessionId === id) end('Terminal exited with code ' + code + '.');
      });
      const history = (await api.backlog(id)).slice(-historyLimit);
      assertOpen();
      live = true;
      if (history) handlers.onData(history, true);
      // Native IPC supplies a capped string without a cursor or a truncation flag.
      if (history.length === historyLimit) handlers.onIncompleteHistory?.();
      const more = pending.slice(initialOverlap(history, pending));
      if (more) handlers.onData(more);
      pending = '';
    }

    const ready = attach().catch(error => { dispose(); throw error; });
    let sequence: Promise<void> = Promise.resolve();
    let queuedChars = 0;
    let queuedOperations = 0;
    function enqueue(weight: number, run: () => Promise<void>) {
      if (controller.signal.aborted) return Promise.reject(new Error(detached));
      if (queuedOperations >= 1024 || queuedChars + weight > inputLimit) return Promise.reject(new Error('Terminal input is full. Wait before typing more.'));
      queuedOperations++; queuedChars += weight;
      const action = sequence.then(async () => {
        await ready;
        assertOpen();
        // A failed write has an unknown delivery state. Stop following input
        // rather than retrying it or sending the remainder of a command.
        try { await run(); } catch (error) { end(errorText(error)); throw error; }
      }).finally(() => { queuedOperations--; queuedChars -= weight; });
      sequence = action.catch(() => {});
      return action;
    }
    return {
      ready, dispose,
      write(data: string) {
        if (!data) return Promise.resolve();
        return enqueue(data.length, async () => {
          if (source === 'desktop') await api!.write(id, data);
          else { await request(path + '/input', { data }, controller.signal); schedule(30); }
        });
      },
      resize(cols: number, rows: number) {
        if (![cols, rows].every(n => Number.isInteger(n) && n >= 1 && n <= 2000)) return Promise.reject(new Error('Invalid terminal size.'));
        return enqueue(0, async () => {
          if (source === 'desktop') await api!.resize(id, cols, rows);
          else await request(path + '/resize', { cols, rows }, controller.signal);
        });
      },
    };
  }
  return { list, create,
    connect: (shell: ProjectShell, handlers: TerminalHandlers) => connectTerminal(shell, handlers, false),
    connectAgent: (agent: ProjectShell, handlers: TerminalHandlers) => connectTerminal(agent, handlers, true),
  };
}
