const DEFAULT_DEBOUNCE_MS = 300;
const IGNORED_SEGMENTS = new Set(['dist', 'node_modules', '.git', 'share', 'types']);
const IGNORED_BASENAMES = new Set([
  'app.js',
  'app.js.map',
  'app.meta.json',
  'server.mjs',
  'server.mjs.map',
  'server.meta.json'
]);

// Atomic writes in build-plugin.ts also emit events for the temporary paths.
// Match only the builder's UUID names so source edits during a build still queue.
const BUILD_TEMP_PATH = /^(?:\.stage-|(?:app|server)\.meta\.json\.tmp-)[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

export function isIgnoredPluginDevPath(relativePath: string): boolean {
  const segments = relativePath.split(/[\\/]/);
  if (segments.some((segment) => IGNORED_SEGMENTS.has(segment) || BUILD_TEMP_PATH.test(segment))) return true;
  const basename = segments[segments.length - 1] ?? '';
  return IGNORED_BASENAMES.has(basename);
}

export interface PluginDevLoopDeps {
  pluginId: string;
  hasApp?: boolean;
  hasServer?: boolean;
  targets?: () => Promise<{ hasApp: boolean; hasServer: boolean; hasHost?: boolean }>;
  buildApp: () => Promise<void>;
  buildServer: () => Promise<void>;
  buildHost?: () => Promise<void>;
  reloadPlugin: () => Promise<void>;
  log: (line: string) => void;
  debounceMs?: number;
  now?: () => number;
}

export type PluginDevCycleResult =
  | { ok: true }
  | { ok: false; stage: 'manifest' | 'server' | 'app' | 'host' | 'reload'; message: string };

export interface PluginDevLoop {
  handleChange: (relativePath: string) => void;
  settled: () => Promise<void>;
  /** Cancel debounce and run the pending cycle now. Used by `plugin dev --once`. */
  flushNow: () => Promise<PluginDevCycleResult | null>;
  dispose: () => void;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function createPluginDevLoop(deps: PluginDevLoopDeps): PluginDevLoop {
  const debounceMs = deps.debounceMs ?? DEFAULT_DEBOUNCE_MS;
  const now = deps.now ?? (() => Date.now());
  const pending = new Set<string>();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;
  let queueTail: Promise<PluginDevCycleResult | null> = Promise.resolve(null);

  async function runCycle(files: readonly string[]): Promise<PluginDevCycleResult | null> {
    if (disposed) return null;
    const parts = [`${files.length} file${files.length === 1 ? '' : 's'} changed`];
    let targets: { hasApp?: boolean; hasServer?: boolean; hasHost?: boolean };
    try {
      targets = deps.targets ? await deps.targets() : deps;
    } catch (error) {
      deps.log(`manifest read failed: ${errorMessage(error)} — fix and save to retry`);
      return { ok: false, stage: 'manifest', message: errorMessage(error) };
    }
    if (targets.hasServer) {
      const startedAt = now();
      try {
        await deps.buildServer();
        parts.push(`rebuilt server in ${Math.max(0, Math.round(now() - startedAt))}ms`);
      } catch (error) {
        parts.push(`server build failed: ${errorMessage(error)}`);
        deps.log(`${parts.join(' · ')} — fix and save to retry`);
        return { ok: false, stage: 'server', message: errorMessage(error) };
      }
    }
    if (targets.hasApp) {
      const startedAt = now();
      try {
        await deps.buildApp();
        parts.push(`rebuilt app in ${Math.max(0, Math.round(now() - startedAt))}ms`);
      } catch (error) {
        parts.push(`app build failed: ${errorMessage(error)}`);
        deps.log(`${parts.join(' · ')} — fix and save to retry`);
        return { ok: false, stage: 'app', message: errorMessage(error) };
      }
    }
    if (targets.hasHost) {
      try {
        if (!deps.buildHost) throw new Error('host builder unavailable');
        await deps.buildHost();
        parts.push('rebuilt host');
      } catch (error) {
        deps.log(`host build failed: ${errorMessage(error)} — fix and save to retry`);
        return { ok: false, stage: 'host', message: errorMessage(error) };
      }
    }
    try {
      await deps.reloadPlugin();
      parts.push(`reloaded ${deps.pluginId}`);
    } catch (error) {
      parts.push(`reload failed: ${errorMessage(error)}`);
      deps.log(parts.join(' · '));
      return { ok: false, stage: 'reload', message: errorMessage(error) };
    }
    deps.log(parts.join(' · '));
    return { ok: true };
  }

  function flush(): void {
    timer = null;
    if (pending.size === 0) return;
    const files = [...pending];
    pending.clear();
    queueTail = queueTail.then(() => runCycle(files));
  }

  return {
    handleChange(relativePath) {
      if (disposed || isIgnoredPluginDevPath(relativePath)) return;
      pending.add(relativePath);
      if (timer) clearTimeout(timer);
      timer = setTimeout(flush, debounceMs);
    },
    settled() {
      return queueTail.then(() => undefined);
    },
    flushNow() {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      flush();
      return queueTail;
    },
    dispose() {
      disposed = true;
      if (timer) clearTimeout(timer);
      timer = null;
      pending.clear();
    }
  };
}
