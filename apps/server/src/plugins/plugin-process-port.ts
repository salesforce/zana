import type { ChildProcess } from 'node:child_process';
import type { BridgePort } from './plugin-worker-bridge.js';

/** Marks a process the server forked as a plugin worker. `process.send` alone also exists in test runner children. */
export const PLUGIN_WORKER_PROCESS_FLAG = '--zcc-plugin-worker';

/** `process` as far as the child end of a forked IPC channel needs it. Narrow so tests can fake it. */
export interface ProcessIpc {
  send?: (message: unknown, callback?: (error: Error | null) => void) => boolean;
  connected?: boolean;
  on(event: string, listener: (...args: any[]) => void): unknown;
  off(event: string, listener: (...args: any[]) => void): unknown;
  once(event: string, listener: (...args: any[]) => void): unknown;
}

export interface ProcessPort extends BridgePort {
  once(event: 'message', listener: (message: any) => void): unknown;
  /** `close` fires when the IPC channel is gone. */
  on(event: 'message' | 'close', listener: (message?: any) => void): unknown;
}

/**
 * Both ends of the plugin worker IPC channel as a bridge port. Events are mapped so `close` means the channel
 * disconnected. Sends to a closed channel are dropped: the runtime's exit handling reports the failure, and a throwing
 * `send` must never surface inside plugin or bridge code.
 */
function ipcPort(endpoint: ProcessIpc): ProcessPort {
  const mapped = (event: string) => event === 'close' ? 'disconnect' : event;
  return {
    postMessage(message) {
      if (endpoint.connected === false || typeof endpoint.send !== 'function') return false;
      try { return endpoint.send(message, () => undefined); } catch { return false; }
    },
    on(event: string, listener: (...args: any[]) => void) { return endpoint.on(mapped(event), listener); },
    off(event: string, listener: (...args: any[]) => void) { return endpoint.off(mapped(event), listener); },
    once(event: string, listener: (...args: any[]) => void) { return endpoint.once(mapped(event), listener); }
  } as ProcessPort;
}

/** Server end: talks to a forked plugin worker. */
export function childProcessPort(child: ChildProcess): ProcessPort { return ipcPort(child as unknown as ProcessIpc); }

/** Plugin end: talks to the server that forked this process. */
export function parentProcessPort(endpoint: ProcessIpc = process as unknown as ProcessIpc): ProcessPort { return ipcPort(endpoint); }
