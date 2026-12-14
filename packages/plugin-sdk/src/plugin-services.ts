/**
 * Plugin-to-plugin service registry. A plugin `provide()`s an in-process
 * object keyed by its own id; others `use()` a live proxy that always
 * dispatches to the current impl (survives provider reload).
 *
 * Experimental until a second in-tree consumer exists. Core never names a
 * concrete plugin id here.
 */

export const PLUGIN_SERVICE_UNAVAILABLE = 'service_unavailable' as const;

export class PluginServiceUnavailableError extends Error {
  readonly code = PLUGIN_SERVICE_UNAVAILABLE;

  constructor(readonly serviceId: string) {
    super(`plugin service is unavailable: ${serviceId}`);
    this.name = 'PluginServiceUnavailableError';
  }
}

export interface PluginServicesRegistry {
  provide(pluginId: string, implementation: object): () => void;
  use<T extends object>(pluginId: string): T;
  has(pluginId: string): boolean;
}

export interface PluginServices {
  /**
   * Publish this plugin's SDK, keyed by `zcc.pluginId`. Calling again replaces
   * the previous impl. Dispose unregisters only this generation.
   */
  provide(implementation: object): void;
  /**
   * Live proxy for another plugin's provided SDK. Plugins run in separate
   * processes, so every call settles asynchronously: `await` it, even when the
   * provider's method is synchronous. A member that is not a function is read
   * by calling it with no arguments. Calls reject with
   * {@link PluginServiceUnavailableError} until that plugin is running and
   * has called `provide`.
   */
  use<T extends object>(pluginId: string): PluginServiceProxy<T>;
  /**
   * True when that plugin has called `provide` for the current generation.
   * Always a promise, because plugins run in separate processes: `await` it.
   */
  has(pluginId: string): Promise<boolean>;
}

/** What a consumer sees of a provider's object: every member is an asynchronous call. */
export type PluginServiceProxy<T extends object> = {
  readonly [K in keyof T]: NonNullable<T[K]> extends (...args: infer A) => infer R
    ? (...args: A) => Promise<Awaited<R>>
    : () => Promise<T[K]>;
};

interface RegistryEntry {
  implementation: object;
  generation: number;
}

export function createLiveServiceProxy<T extends object>(
  getImplementation: () => T | undefined,
  serviceId: string
): T {
  return new Proxy({} as T, {
    get(_target, prop) {
      if (prop === 'then' || typeof prop === 'symbol') return undefined;
      const implementation = getImplementation();
      if (!implementation) throw new PluginServiceUnavailableError(serviceId);
      const value = Reflect.get(implementation, prop, implementation);
      if (typeof value === 'function') {
        const method = (...args: unknown[]) => Reflect.apply(value, implementation, args);
        const observed = Reflect.get(value, '__zccPluginInvokeObserved');
        if (typeof observed === 'function') Object.defineProperty(method, '__zccPluginInvokeObserved', { value: observed });
        return method;
      }
      return value;
    },
    has(_target, prop) {
      const implementation = getImplementation();
      if (!implementation) return false;
      return Reflect.has(implementation, prop);
    }
  });
}

export function createPluginServicesRegistry(): PluginServicesRegistry {
  const entries = new Map<string, RegistryEntry[]>();
  let generation = 0;
  return {
    provide(pluginId, implementation) {
      if (!pluginId.trim()) throw new Error('plugin service id is required');
      if (!implementation || typeof implementation !== 'object') {
        throw new Error('plugin service implementation must be an object');
      }
      const nextGeneration = (generation += 1);
      const stack = entries.get(pluginId) ?? [];
      stack.push({ implementation, generation: nextGeneration });
      entries.set(pluginId, stack);
      return () => {
        const current = entries.get(pluginId);
        if (!current) return;
        const next = current.filter((entry) => entry.generation !== nextGeneration);
        if (next.length > 0) entries.set(pluginId, next);
        else entries.delete(pluginId);
      };
    },
    use<T extends object>(pluginId: string): T {
      const id = pluginId.trim();
      if (!id) throw new Error('plugin service id is required');
      return createLiveServiceProxy(() => entries.get(id)?.at(-1)?.implementation as T | undefined, id);
    },
    has(pluginId) {
      return entries.has(pluginId.trim());
    }
  };
}

/**
 * Presents a registry's synchronous live proxy as the awaited contract: every member is an async callable. A member
 * that is a function is called with the arguments; any other existing member is read by calling it with none. Anything
 * else rejects, so a call to a method the provider lacks fails instead of silently returning `undefined`.
 */
function asAsyncServiceProxy<T extends object>(registry: PluginServicesRegistry, id: string): PluginServiceProxy<T> {
  return new Proxy({} as PluginServiceProxy<T>, {
    get(_target, prop) {
      if (prop === 'then' || typeof prop === 'symbol') return undefined;
      return async (...args: unknown[]) => {
        const implementation = registry.use<Record<string, unknown>>(id);
        const member = implementation[prop];
        if (typeof member === 'function') return await (member as (...args: unknown[]) => unknown)(...args);
        if (args.length === 0 && prop in implementation) return member;
        throw new Error(`Unknown plugin service method: ${prop}`);
      };
    },
    has(_target, prop) { return typeof prop === 'string' && prop in registry.use<Record<string, unknown>>(id); }
  });
}

export function bindPluginServices(
  pluginId: string,
  registry: PluginServicesRegistry,
  onDispose: (hook: () => void) => void
): PluginServices {
  return {
    provide(implementation) {
      const unregister = registry.provide(pluginId, implementation);
      onDispose(unregister);
    },
    use<T extends object>(id: string) {
      return asAsyncServiceProxy<T>(registry, id);
    },
    async has(id) {
      return registry.has(id);
    }
  };
}
