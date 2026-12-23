import type { HostEventEnvelope } from '@zana-ai/zcc-contracts/host-rpc';
import { randomUUID } from 'node:crypto';

const DEFAULT_DEBOUNCE_MS = 100;
const MAX_BATCH = 256;
// The Connect relay caps a WebSocket frame at 1 MiB. Reserve room for the
// host envelope, UUIDs and up to 255 commas between serialized entries.
const MAX_BATCH_BYTES = 1024 * 1024 - 1024;
const OUTPUT_BURST_MS = 4;
const MAX_RECENT_TERMINALS = 128;
const RETRY_BASE_MS = 250;
const RETRY_MAX_MS = 5_000;
export const MAX_HOST_EVENT_QUEUE_BYTES = 32 * 1024 * 1024;
export const MAX_HOST_EVENT_QUEUE_LENGTH = 16_384;
const IMMEDIATE_KINDS = new Set([
  'thread.started',
  'turn.completed',
  'turn.failed',
  'project.clone.progress',
  'terminal.output',
  'terminal.exited'
]);

export interface EventSink {
  emit(event: HostEventEnvelope): void;
  flush(): Promise<void>;
  dispose(): Promise<void>;
}

export function createEventSink(options: {
  isSessionOpen: () => boolean;
  postEvents: (events: HostEventEnvelope[], batchId: string) => Promise<void>;
  debounceMs?: number;
  onOverflow?: (error: Error) => void;
  onPressure?: (paused: boolean) => void;
  onTerminalOverflow?: (terminalId: string) => void;
  maxBytes?: number;
  maxEvents?: number;
}): EventSink {
  const queue: Array<{ event: HostEventEnvelope; bytes: number }> = [];
  let bytes = 0;
  let batch: { id: string; entries: typeof queue } | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let timerAt = Infinity;
  // A single FIFO window for the unsent tail. Undefined allows a new burst,
  // zero means a control event or interactive echo is already waiting.
  let burstUntil: number | undefined;
  const lastOutput = new Map<string, number>();
  let flushing: Promise<void> | null = null;
  let disposed = false;
  let retryMs = 0;
  let pressured = false;
  const maxBytes = options.maxBytes ?? MAX_HOST_EVENT_QUEUE_BYTES;
  const maxEvents = options.maxEvents ?? MAX_HOST_EVENT_QUEUE_LENGTH;
  const pressure = () => {
    const next = pressured ? bytes > maxBytes / 8 || queue.length > maxEvents / 8
      : bytes >= maxBytes / 4 || queue.length >= maxEvents / 4;
    if (next !== pressured) { pressured = next; options.onPressure?.(next); }
  };

  function shouldDrainNow() {
    return pressured || queue.length >= MAX_BATCH || bytes >= MAX_BATCH_BYTES;
  }

  function nextBatch() {
    let count = Math.min(MAX_BATCH, queue.length);
    if (bytes > MAX_BATCH_BYTES) {
      // A single event is indivisible. Larger local-only events still need
      // to make progress without absorbing any subsequent messages.
      let used = queue[0]!.bytes;
      for (let i = 1; i < count; i++) {
        used += queue[i]!.bytes;
        if (used > MAX_BATCH_BYTES) { count = i; break; }
      }
    }
    return { id: randomUUID(), entries: queue.slice(0, count) };
  }

  function remainingBurstMs() {
    if (!burstUntil || batch || shouldDrainNow()) return 0;
    return Math.max(0, burstUntil - performance.now());
  }

  async function drain(): Promise<void> {
    if (flushing) {
      await flushing;
      if (!retryMs && queue.length && !disposed && options.isSessionOpen()) await drain();
      return;
    }
    flushing = (async () => {
      while (queue.length > 0 && !disposed && options.isSessionOpen()) {
        // Time spent waiting for the previous ACK counts toward the window.
        if (remainingBurstMs()) return;
        // Keep the same identity and contents until the server acknowledges it.
        // Like BB, delivery success means a server response, not socket.send().
        batch ??= nextBatch();
        const sending = batch;
        burstUntil = queue.length > sending.entries.length ? 0 : undefined;
        try {
          await options.postEvents(sending.entries.map(entry => entry.event), sending.id);
        } catch {
          retryMs = Math.min(RETRY_MAX_MS, retryMs ? retryMs * 2 : RETRY_BASE_MS);
          return;
        }
        if (disposed) return;
        queue.splice(0, sending.entries.length);
        bytes -= sending.entries.reduce((sum, entry) => sum + entry.bytes, 0);
        pressure();
        batch = null;
        retryMs = 0;
      }
    })().finally(() => {
      flushing = null;
      // An emit can arrive between the loop observing an empty queue and this
      // continuation. Also retry a lost acknowledgement without relying on a
      // later event: an exit can be the last event this machine ever sends.
      if (queue.length && !disposed && options.isSessionOpen()) schedule(retryMs || remainingBurstMs());
    });
    await flushing;
  }

  function schedule(delay = options.debounceMs ?? DEFAULT_DEBOUNCE_MS): void {
    if (flushing || disposed) return;
    const due = performance.now() + delay;
    if (timer && timerAt <= due) return;
    if (timer) clearTimeout(timer);
    timerAt = due;
    timer = setTimeout(() => {
      timer = null;
      burstUntil = 0;
      void drain();
    }, Math.ceil(delay));
  }

  return {
    emit(event) {
      if (disposed) return;
      const json = JSON.stringify(event);
      const size = Buffer.byteLength(json, 'utf8');
      // Reserve space for exits/control events. A noisy shell is isolated;
      // it must not tear down unrelated threads on the shared connection.
      if (event.kind === 'terminal.output' && event.terminalId && options.onTerminalOverflow
        && (bytes + size > maxBytes * 0.75 || queue.length >= maxEvents * 0.75)) {
        options.onTerminalOverflow(event.terminalId);
        return;
      }
      if (bytes + size > maxBytes || queue.length >= maxEvents) {
        disposed = true;
        if (timer) clearTimeout(timer);
        timer = null;
        queue.length = 0; bytes = 0; batch = null;
        lastOutput.clear();
        options.onOverflow?.(new Error('Host event delivery exceeded its bounded queue; execution stopped to avoid losing authoritative history'));
        return;
      }
      // Own a snapshot: providers may mutate their event object after emitting.
      queue.push({ event: JSON.parse(json) as HostEventEnvelope, bytes: size });
      bytes += size;
      pressure();
      if (event.kind === 'terminal.exited' && event.terminalId) lastOutput.delete(event.terminalId);
      // A failed batch has a fixed identity and retry deadline.
      if (timer && retryMs) return;
      if (event.kind === 'terminal.output' && event.terminalId) {
        const now = performance.now();
        const previous = lastOutput.get(event.terminalId);
        lastOutput.delete(event.terminalId);
        lastOutput.set(event.terminalId, now);
        if (lastOutput.size > MAX_RECENT_TERMINALS) lastOutput.delete(lastOutput.keys().next().value!);
        // Idle and interactive output stays immediate. Only rapid repeats may
        // wait, and later arrivals never extend the first repeat's deadline.
        if (previous !== undefined && now - previous < OUTPUT_BURST_MS && !shouldDrainNow()) {
          if (burstUntil === undefined) {
            burstUntil = now + OUTPUT_BURST_MS;
            schedule(OUTPUT_BURST_MS);
          }
          if (burstUntil > now) return;
        }
      }
      if (IMMEDIATE_KINDS.has(event.kind) || shouldDrainNow()) {
        burstUntil = 0;
        if (flushing) return;
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
        void drain();
        return;
      }
      schedule();
    },
    async flush() {
      if (queue.length > (batch?.entries.length ?? 0)) burstUntil = 0;
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      await drain();
    },
    async dispose() {
      disposed = true;
      lastOutput.clear();
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      await drain();
      queue.length = 0; bytes = 0; batch = null;
      if (pressured) { pressured = false; options.onPressure?.(false); }
    }
  };
}
