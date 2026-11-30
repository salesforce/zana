import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { PluginSshConnectionProvider, PluginSshIdentity } from '@zana-ai/zcc-plugin-sdk/server';

export class SshPreparationError extends Error {
  readonly code = 'connection_preparation_failed';
  constructor(message: string, readonly retryPreparationId?: string) { super(message); }
}

export interface SshConnectionSource {
  pluginId: string;
  name: string;
  provider: PluginSshConnectionProvider;
  lifetime: AbortSignal;
}

/** Run this in the provider's process. An aborted RPC can return before the plugin releases its SSH resources. */
export function serializeSshPreparation(provider: PluginSshConnectionProvider): PluginSshConnectionProvider {
  if (!provider || typeof provider.owns !== 'function' || typeof provider.prepare !== 'function') {
    throw new Error('Invalid SSH connection provider');
  }
  let running = false;
  const idle = new EventTarget();
  return {
    owns: (remote, signal) => provider.owns(remote, signal),
    async prepare(remote, signal) {
      while (running) await once(idle, 'idle', { signal });
      signal.throwIfAborted();
      running = true;
      try {
        return await provider.prepare(remote, signal);
      } finally {
        running = false;
        idle.dispatchEvent(new Event('idle'));
      }
    }
  };
}

/** Bound plugin callbacks even when a plugin fails to honor cancellation. Never expose thrown output. */
async function bounded<T>(signal: AbortSignal, ms: number, run: (signal: AbortSignal) => Promise<T> | T): Promise<T> {
  const timeout = new AbortController();
  const combined = AbortSignal.any([signal, timeout.signal]);
  const timer = setTimeout(() => timeout.abort(), ms);
  let onAbort: () => void = () => {};
  try {
    combined.throwIfAborted();
    return await Promise.race([
      Promise.resolve().then(() => { combined.throwIfAborted(); return run(combined); }),
      new Promise<never>((_, reject) => {
        onAbort = () => reject(new Error('Connection preparation cancelled or timed out.'));
        combined.addEventListener('abort', onAbort, { once: true });
      })
    ]);
  } finally {
    clearTimeout(timer);
    combined.removeEventListener('abort', onAbort);
  }
}

/** Only explicit HTTP connection requests reach this service; automatic host recovery does not. */
export class SshConnectionPreparation {
  private active = new Map<string, { id: string; remote: PluginSshIdentity; controller: AbortController }>();
  constructor(private sources: () => SshConnectionSource[]) {}

  async prepare(remote: PluginSshIdentity, signal: AbortSignal, onProvider: (name: string) => void, retryPreparationId?: string): Promise<void> {
    // Snapshot generations. A replaced/disabled provider cannot finish preparing an old request.
    // Check providers concurrently so the discovery deadline stays bounded as plugins grow.
    const matches = await Promise.all(this.sources().map(async source => {
      const lifetime = AbortSignal.any([signal, source.lifetime]);
      try {
        return await bounded(lifetime, 5_000, s => source.provider.owns({ ...remote }, s)) === true ? source : null;
      } catch {
        throw new SshPreparationError('Could not check the SSH connection provider. Retry after checking Plugins.');
      }
    }));
    const owners = matches.filter((source): source is SshConnectionSource => source !== null);
    signal.throwIfAborted();
    if (owners.length > 1) throw new SshPreparationError('More than one plugin manages this SSH host. Disable the duplicate connection provider before retrying.');
    const source = owners[0];
    const previous = source && this.active.get(source.pluginId);
    const sameTarget = previous && previous.remote.host === remote.host
      && previous.remote.user === remote.user && previous.remote.proxyJump === remote.proxyJump;
    if (retryPreparationId && !(sameTarget && previous.id === retryPreparationId)) {
      throw new SshPreparationError('The previous connection attempt has changed or finished. Check the machine status before retrying.');
    }
    if (!source) return;
    const name = source.name.replace(/[\r\n\x00-\x1f]/g, ' ').slice(0, 100);
    if (previous && !retryPreparationId) {
      if (sameTarget) throw new SshPreparationError(`${name} is already preparing this connection. Retry to stop that attempt and start again.`, previous.id);
      throw new SshPreparationError(`A connection is already being prepared for another machine with ${name}. Wait for it to finish before retrying.`);
    }
    const attempt = { id: randomUUID(), remote: { ...remote }, controller: new AbortController() };
    const lifetime = AbortSignal.any([signal, source.lifetime, attempt.controller.signal]);
    lifetime.throwIfAborted();
    this.active.set(source.pluginId, attempt);
    previous?.controller.abort();
    try {
      onProvider(name);
      const result = await bounded(lifetime, 360_000, s => source.provider.prepare({ ...remote }, s));
      lifetime.throwIfAborted();
      if (result?.status === 'blocked' && typeof result.message === 'string' && result.message.trim()) {
        // Only the explicit public result is shown; exception messages can contain credentials.
        throw new SshPreparationError(result.message.replace(/[\r\n\x00-\x1f]/g, ' ').slice(0, 300));
      }
      if (result?.status !== 'ready') throw new Error('Invalid provider result');
    } catch (error) {
      if (attempt.controller.signal.aborted) throw new SshPreparationError('Connection preparation stopped by Retry.');
      if (error instanceof SshPreparationError) throw error;
      throw new SshPreparationError(`Could not prepare the connection with ${name}. Check sign-in and your network, then retry.`);
    } finally {
      if (this.active.get(source.pluginId) === attempt) this.active.delete(source.pluginId);
    }
  }
}
