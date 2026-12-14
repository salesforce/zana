import { describe, expect, it } from 'vitest';
import {
  PluginServiceUnavailableError,
  bindPluginServices,
  createPluginServicesRegistry
} from './plugin-services.js';

describe('plugin services registry', () => {
  it('preserves worker return-kind observation when wrapping a live method', async () => {
    const registry = createPluginServicesRegistry();
    const ping = () => Promise.resolve('ready');
    const observed = () => ({ asynchronous: true, value: ping });
    Object.defineProperty(ping, '__zccPluginInvokeObserved', { value: observed });
    registry.provide('alpha', { ping });
    const handle = registry.use<{ ping: () => Promise<string> }>('alpha');
    expect(Reflect.get(handle.ping, '__zccPluginInvokeObserved')).toBe(observed);
    expect(await handle.ping()).toBe('ready');
  });
  it('provides by plugin id and dispatches through a live proxy', () => {
    const registry = createPluginServicesRegistry();
    const sdk = { n: 1, ping: () => 'one' };
    registry.provide('alpha', sdk);
    const handle = registry.use<{ n: number; ping: () => string }>('alpha');
    expect(handle.n).toBe(1);
    expect(handle.ping()).toBe('one');
    expect('ping' in handle).toBe(true);
  });

  it('throws service_unavailable until a provider is registered', () => {
    const registry = createPluginServicesRegistry();
    const handle = registry.use<{ ping: () => string }>('alpha');
    expect(() => handle.ping()).toThrow(PluginServiceUnavailableError);
    try {
      handle.ping();
    } catch (error) {
      expect(error).toMatchObject({ code: 'service_unavailable', serviceId: 'alpha' });
    }
  });

  it('replaces the impl on reload without dropping live proxies', () => {
    const registry = createPluginServicesRegistry();
    const handle = registry.use<{ ping: () => string }>('alpha');
    const unregisterFirst = registry.provide('alpha', { ping: () => 'v1' });
    expect(handle.ping()).toBe('v1');
    registry.provide('alpha', { ping: () => 'v2' });
    unregisterFirst();
    expect(handle.ping()).toBe('v2');
  });

  it('unregisters only the generation that dispose owns', () => {
    const registry = createPluginServicesRegistry();
    const unregister = registry.provide('alpha', { ping: () => 'v1' });
    registry.provide('alpha', { ping: () => 'v2' });
    unregister();
    expect(registry.use<{ ping: () => string }>('alpha').ping()).toBe('v2');
  });

  it('reveals the previous implementation when a candidate generation rolls back', () => {
    const registry = createPluginServicesRegistry();
    const handle = registry.use<{ ping: () => string }>('alpha');
    registry.provide('alpha', { ping: () => 'v1' });
    const rollback = registry.provide('alpha', { ping: () => 'candidate' });
    expect(handle.ping()).toBe('candidate');
    rollback();
    expect(handle.ping()).toBe('v1');
  });

  it('keys provide() to the calling plugin, so another plugin cannot impersonate it', async () => {
    const registry = createPluginServicesRegistry();
    const disposeHooks: Array<() => void> = [];
    const alpha = bindPluginServices('alpha', registry, (hook) => disposeHooks.push(hook));
    const beta = bindPluginServices('beta', registry, (hook) => disposeHooks.push(hook));
    beta.provide({ ping: () => 'beta' });
    await expect(alpha.use<{ ping: () => string }>('alpha').ping()).rejects.toThrow(
      PluginServiceUnavailableError
    );
    expect(await beta.use<{ ping: () => string }>('beta').ping()).toBe('beta');
  });

  it('unbinds on dispose so later calls fail', async () => {
    const registry = createPluginServicesRegistry();
    const disposeHooks: Array<() => void> = [];
    const services = bindPluginServices('alpha', registry, (hook) => disposeHooks.push(hook));
    services.provide({ ping: () => 'ok' });
    expect(registry.has('alpha')).toBe(true);
    for (const hook of disposeHooks) hook();
    expect(registry.has('alpha')).toBe(false);
    await expect(services.use<{ ping: () => string }>('alpha').ping()).rejects.toThrow(/unavailable/);
  });

  it('exposes has() on the bound API as a promise', async () => {
    const registry = createPluginServicesRegistry();
    const disposeHooks: Array<() => void> = [];
    const alpha = bindPluginServices('alpha', registry, (hook) => disposeHooks.push(hook));
    const beta = bindPluginServices('beta', registry, (hook) => disposeHooks.push(hook));
    expect(beta.has('alpha')).toBeInstanceOf(Promise);
    expect(await beta.has('alpha')).toBe(false);
    expect(await alpha.has('alpha')).toBe(false);
    alpha.provide({ ping: () => 'ok' });
    expect(await beta.has('alpha')).toBe(true);
    expect(await alpha.has('alpha')).toBe(true);
    expect(await beta.has('missing')).toBe(false);
  });

  it('answers every bound member asynchronously: reads non-function members and rejects unknown methods', async () => {
    const registry = createPluginServicesRegistry();
    const alpha = bindPluginServices('alpha', registry, () => {});
    const beta = bindPluginServices('beta', registry, () => {});
    alpha.provide({ version: 3, sync: () => 'sync', lazy: () => Promise.resolve('lazy'), add: (a: number, b: number) => a + b });
    const sdk = beta.use<{ version: number; sync: () => string; lazy: () => Promise<string>; add: (a: number, b: number) => number; missing: () => void }>('alpha');
    const read = sdk.version();
    expect(read).toBeInstanceOf(Promise);
    expect(await read).toBe(3);
    expect(await sdk.sync()).toBe('sync');
    expect(await sdk.lazy()).toBe('lazy');
    expect(await sdk.add(1, 2)).toBe(3);
    expect('version' in sdk).toBe(true);
    expect('missing' in sdk).toBe(false);
    await expect(sdk.missing()).rejects.toThrow('Unknown plugin service method: missing');
    await expect((sdk.version as unknown as (x: number) => Promise<unknown>)(1)).rejects.toThrow('Unknown plugin service method: version');
  });

  it('rejects an empty id or non-object provide', () => {
    const registry = createPluginServicesRegistry();
    expect(() => registry.provide('', { ping: () => 'x' })).toThrow(/id is required/);
    expect(() => registry.provide('alpha', null as never)).toThrow(/must be an object/);
    expect(() => registry.use('')).toThrow(/id is required/);
  });
});
