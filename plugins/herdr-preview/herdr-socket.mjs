import { createConnection } from 'node:net';
import { randomUUID } from 'node:crypto';

const limit = 1024 * 1024;
const connectionLimit = 24;
let active = 0;

// Herdr's local socket is newline-framed JSON. Read only the matching bounded
// response and hard-stop the connection if the daemon stops making progress.
export async function herdrRequest(endpoint, method, params = {}, options = {}) {
  if (active >= connectionLimit) throw new Error('Herdr is busy. Try again shortly.');
  ++active;
  try {
    return await new Promise((resolve, reject) => {
      const id = randomUUID();
      const socket = createConnection({ path: endpoint.socket });
      const chunks = [];
      let size = 0;
      let ended = false;
      const timer = setTimeout(() => finish(new Error('Herdr did not respond in time.')), options.timeout ?? 4000);
      function finish(error, value) {
        if (ended) return;
        ended = true;
        clearTimeout(timer);
        socket.destroy();
        if (error) reject(error);
        else resolve(value);
      }
      socket.on('connect', () => socket.write(JSON.stringify({ id, method, params }) + '\n'));
      socket.on('error', error => {
        const offline = ['ENOENT', 'ECONNREFUSED', 'ECONNRESET'].includes(error.code);
        const message = offline ? (endpoint.demo ? 'Open the Herdr demo terminal to reconnect.' : 'Start this project workbench to connect.') : 'Herdr could not connect to the local session.';
        const failure = new Error(message);
        failure.code = offline ? 'HERDR_OFFLINE' : 'HERDR_CONNECTION';
        finish(failure);
      });
      socket.on('end', () => finish(new Error('Herdr closed the connection before replying.')));
      socket.on('data', chunk => {
        const newline = chunk.indexOf(10);
        const frame = newline === -1 ? chunk : chunk.subarray(0, newline);
        size += frame.length;
        if (size > limit) return finish(new Error('Herdr returned too much data for this workspace.'));
        chunks.push(frame);
        if (newline === -1) return;
        try {
          const reply = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          if (reply.id !== id || !reply.result) {
            if (reply.error?.code === 'pane_not_found') throw new Error('This pane has closed.');
            if (reply.error?.code === 'agent_not_found') throw new Error('The original Herdr agent is no longer available.');
            throw new Error(reply.error ? 'Herdr could not complete this action. Refresh the workspace.' : 'Herdr returned an unsupported response.');
          }
          finish(null, reply.result);
        } catch (error) {
          finish(error instanceof SyntaxError ? new Error('Herdr returned an unsupported response.') : error);
        }
      });
    });
  } finally {
    --active;
  }
}

// Status transitions on a live shell may last less than one sampling interval.
// Herdr sends them over a read-only subscription, scoped to explicit pane IDs.
export function subscribeHerdr(endpoint, ids, onEvent, onClosed) {
  const id = randomUUID();
  const socket = createConnection({ path: endpoint.socket });
  socket.setEncoding('utf8');
  socket.unref();
  let closed = false, buffered = '', started = false, resolveReady;
  const ready = new Promise(resolve => { resolveReady = resolve; });
  const timer = setTimeout(close, 4000);
  function close() {
    if (closed) return;
    closed = true;
    clearTimeout(timer);
    socket.destroy();
    resolveReady(false);
    onClosed();
  }
  socket.on('connect', () => {
    const subscriptions = [
      { type: 'pane.created' }, { type: 'pane.closed' },
      ...ids.map(pane_id => ({ type: 'pane.agent_status_changed', pane_id })),
    ];
    socket.write(JSON.stringify({ id, method: 'events.subscribe', params: { subscriptions } }) + '\n');
  });
  socket.on('error', close); socket.on('close', close);
  socket.on('data', chunk => {
    buffered += chunk;
    if (Buffer.byteLength(buffered) > 256 * 1024) return close();
    let index;
    while (!closed && (index = buffered.indexOf('\n')) !== -1) {
      const line = buffered.slice(0, index);
      buffered = buffered.slice(index + 1);
      try {
        const frame = JSON.parse(line);
        if (!started) {
          if (frame.id !== id || frame.result?.type !== 'subscription_started') return close();
          started = true; clearTimeout(timer); resolveReady(true);
        } else if (frame.event && frame.data) onEvent(frame);
      } catch { close(); }
    }
  });
  return { ready, close };
}
