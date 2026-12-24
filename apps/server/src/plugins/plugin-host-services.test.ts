import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { linkSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PluginSandboxHostService } from '@zana-ai/zcc-domain';
import {
  createPluginHostServices,
  hostServicesSdkDeclared,
  workerReadableHostFiles,
  HOST_SERVICE_MAX_IN_FLIGHT,
  HOST_SERVICE_MAX_RESPONSE_BYTES,
  HOST_SERVICE_RATE_LIMIT,
  HOST_SERVICE_RATE_WINDOW_MS
} from './plugin-host-services.js';
import { createPluginHostFileReader, PLUGIN_HOST_FILES_DIR } from './plugin-host-files.js';
import type { PluginSourceKind } from './plugin-store.js';

const CANARY = 'canary-token-9f3b';
const bundled = { id: 'docs', sourceKind: 'builtin' as PluginSourceKind, source: 'builtin:docs' };
const hostFiles = [{ name: 'bridge', file: 'bridge.json', keys: ['port', 'token'] }];
const service: PluginSandboxHostService = {
  name: 'calendar', hostFile: 'bridge', portKey: 'port', tokenKey: 'token',
  actions: [
    { name: 'events', path: '/api/events', timeoutMs: 2000, params: [{ name: 'days', min: 1, max: 31 }] },
    { name: 'status', path: '/api/status', timeoutMs: 2000 },
    { name: 'connect', path: '/api/connect', method: 'POST', timeoutMs: 100 }
  ]
};

let dataDir: string;
let server: Server;
let port: number;
let seen: { url?: string; auth?: string; method?: string }[];
let handler: (req: IncomingMessage, res: ServerResponse) => void;

function writeBridge(content: unknown = { port, token: CANARY }) {
  mkdirSync(join(dataDir, PLUGIN_HOST_FILES_DIR), { recursive: true });
  writeFileSync(join(dataDir, PLUGIN_HOST_FILES_DIR, 'bridge.json'), typeof content === 'string' ? content : JSON.stringify(content));
}
const make = (over: Partial<Parameters<typeof createPluginHostServices>[0]> = {}) =>
  createPluginHostServices({ row: bundled, dataDir, hostFiles, services: [service], ...over });

beforeEach(async () => {
  dataDir = mkdtempSync(join(tmpdir(), 'host-services-'));
  seen = [];
  handler = (_req, res) => { res.setHeader('content-type', 'application/json'); res.end('{"items":[1]}'); };
  server = createServer((req, res) => { seen.push({ url: req.url, auth: req.headers.authorization, method: req.method }); handler(req, res); });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = (server.address() as AddressInfo).port;
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  rmSync(dataDir, { recursive: true, force: true });
});

describe('createPluginHostServices', () => {
  it('calls the declared path with the bearer token and returns only parsed JSON', async () => {
    writeBridge();
    const result = await make()('calendar', 'events', { days: 7 });
    expect(result).toEqual({ ok: true, status: 200, body: { items: [1] } });
    expect(seen).toEqual([{ url: '/api/events?days=7', auth: `Bearer ${CANARY}`, method: 'GET' }]);
    expect(JSON.stringify(result)).not.toContain(CANARY);
  });

  it('supports no-param actions, POST, and an empty body', async () => {
    writeBridge();
    handler = (_req, res) => { res.statusCode = 204; res.end(); };
    expect(await make()('calendar', 'connect')).toEqual({ ok: true, status: 204, body: null });
    expect(seen[0]).toMatchObject({ url: '/api/connect', method: 'POST' });
  });

  it('refuses a non-bundled row, and a definition that differs from the pinned one', () => {
    for (const row of [{ ...bundled, sourceKind: 'local' as PluginSourceKind }, { ...bundled, source: 'builtin:other' }, { ...bundled, id: 'evil' }]) {
      expect(() => make({ row })).toThrow('limited to bundled');
    }
    expect(() => make({ pinned: [service] })).not.toThrow();
    expect(() => make({ pinned: [{ ...service, actions: [{ ...service.actions[1], path: '/api/other' }] }] })).toThrow('bundled definition');
  });

  it('throws for unknown service, action, param, missing, out-of-range or non-integer values', async () => {
    writeBridge();
    const call = make();
    const bad: [unknown, unknown, unknown][] = [
      ['nope', 'events', { days: 1 }], ['calendar', 'nope', {}], ['__proto__', 'events', { days: 1 }], ['calendar', 'constructor', {}],
      [42, 'events', { days: 1 }], ['calendar', 42, {}],
      ['calendar', 'events', {}], ['calendar', 'events', { days: 1, extra: 2 }], ['calendar', 'events', { days: 0 }],
      ['calendar', 'events', { days: 32 }], ['calendar', 'events', { days: 1.5 }], ['calendar', 'events', { days: '1&x=2' }],
      ['calendar', 'events', null], ['calendar', 'events', []], ['calendar', 'status', { days: 1 }]
    ];
    for (const [s, a, p] of bad) await expect(call(s as string, a as string, p as Record<string, number>)).rejects.toThrow('not declared');
    expect(seen).toHaveLength(0);
  });

  it('refuses hostFiles that differ from the bundled entry the service names', () => {
    expect(() => make({ pinnedHostFiles: hostFiles })).not.toThrow();
    expect(() => make({ pinnedHostFiles: [{ ...hostFiles[0], file: 'other.json' }] })).toThrow('bundled definition');
    expect(() => make({ pinnedHostFiles: [] })).toThrow('bundled definition');
  });

  it('never offers the worker a file a service uses for its token, whatever the entry is named', async () => {
    const copy = [...hostFiles, { name: 'x', file: 'bridge.json', keys: ['port', 'token'] }, { name: 'other', file: 'other.json', keys: ['a'] }];
    expect(workerReadableHostFiles(copy, [service])).toEqual([{ name: 'other', file: 'other.json', keys: ['a'] }]);
    expect(workerReadableHostFiles(copy, [])).toEqual(copy);
    // The worker's reader, built from the filtered list, cannot read the token file under either name.
    writeBridge();
    const reader = createPluginHostFileReader(dataDir, workerReadableHostFiles(copy, [service]));
    await expect(reader('x')).rejects.toThrow('not declared');
    await expect(reader('bridge')).rejects.toThrow('not declared');
  });

  it('ignores inherited params', async () => {
    writeBridge();
    const params = Object.create({ days: 3 }) as Record<string, number>;
    await expect(make()('calendar', 'events', params)).rejects.toThrow('not declared');
  });

  it('reports disconnected when the host file is missing and unavailable when it is unusable', async () => {
    const call = make();
    expect(await call('calendar', 'status')).toEqual({ ok: false, reason: 'disconnected' });
    writeBridge('not json');
    expect(await call('calendar', 'status')).toEqual({ ok: false, reason: 'unavailable' });
    writeBridge({ port: 'x', token: CANARY });
    expect(await call('calendar', 'status')).toEqual({ ok: false, reason: 'unavailable' });
    writeBridge({ port: 70000, token: CANARY });
    expect(await call('calendar', 'status')).toEqual({ ok: false, reason: 'unavailable' });
    writeBridge({ port: 1.5, token: CANARY });
    expect(await call('calendar', 'status')).toEqual({ ok: false, reason: 'unavailable' });
    writeBridge({ port, token: '' });
    expect(await call('calendar', 'status')).toEqual({ ok: false, reason: 'unavailable' });
  });

  it('treats a symlinked, hard-linked or oversize host file as unavailable', async () => {
    const dir = join(dataDir, PLUGIN_HOST_FILES_DIR);
    mkdirSync(dir);
    writeFileSync(join(dataDir, 'real.json'), JSON.stringify({ port, token: CANARY }));
    symlinkSync(join(dataDir, 'real.json'), join(dir, 'bridge.json'));
    const call = make();
    expect(await call('calendar', 'status')).toEqual({ ok: false, reason: 'unavailable' });
    rmSync(join(dir, 'bridge.json'));
    linkSync(join(dataDir, 'real.json'), join(dir, 'bridge.json'));
    expect(await call('calendar', 'status')).toEqual({ ok: false, reason: 'unavailable' });
    rmSync(join(dir, 'bridge.json'));
    writeBridge(JSON.stringify({ port, token: CANARY, pad: 'x'.repeat(5000) }));
    expect(await call('calendar', 'status')).toEqual({ ok: false, reason: 'unavailable' });
    expect(seen).toHaveLength(0);
  });

  it('maps 401 and 403 to disconnected, other errors to unavailable, never leaking the token', async () => {
    writeBridge();
    const call = make();
    for (const [status, reason] of [[401, 'disconnected'], [403, 'disconnected'], [500, 'unavailable'], [404, 'unavailable']] as const) {
      handler = (_req, res) => { res.statusCode = status; res.end(`echo ${CANARY}`); };
      const result = await call('calendar', 'status');
      expect(result).toEqual({ ok: false, reason });
    }
    expect(JSON.stringify(vi.mocked(console.warn).mock.calls)).not.toContain(CANARY);
  });

  it('does not follow redirects', async () => {
    writeBridge();
    let followed = false;
    const target = createServer((_req, res) => { followed = true; res.end('{}'); });
    await new Promise<void>((resolve) => target.listen(0, '127.0.0.1', resolve));
    const targetPort = (target.address() as AddressInfo).port;
    handler = (_req, res) => { res.statusCode = 302; res.setHeader('location', `http://127.0.0.1:${targetPort}/steal`); res.end(); };
    try {
      expect(await make()('calendar', 'status')).toEqual({ ok: false, reason: 'unavailable' });
      expect(followed).toBe(false);
    } finally { target.closeAllConnections(); await new Promise((resolve) => target.close(resolve)); }
  });

  it('aborts a body over the cap, with or without a content-length', async () => {
    writeBridge();
    const call = make();
    handler = (_req, res) => { res.setHeader('content-length', String(HOST_SERVICE_MAX_RESPONSE_BYTES + 1)); res.write('x'); };
    expect(await call('calendar', 'status')).toEqual({ ok: false, reason: 'unavailable' });
    handler = (_req, res) => {
      res.write('"');
      const chunk = 'a'.repeat(64 * 1024);
      const timer = setInterval(() => { if (res.destroyed || !res.write(chunk)) { clearInterval(timer); } }, 1);
      res.on('close', () => clearInterval(timer));
    };
    expect(await call('calendar', 'status')).toEqual({ ok: false, reason: 'unavailable' });
  });

  it('accepts a body just under the cap', async () => {
    writeBridge();
    handler = (_req, res) => { res.end(JSON.stringify('a'.repeat(HOST_SERVICE_MAX_RESPONSE_BYTES - 100))); };
    const result = await make()('calendar', 'status');
    expect(result.ok).toBe(true);
  });

  it('times out a slow server at the declared timeout', async () => {
    writeBridge();
    handler = () => { /* never answers */ };
    expect(await make()('calendar', 'connect')).toEqual({ ok: false, reason: 'unavailable' });
  });

  it('returns unavailable for a non-JSON success body', async () => {
    writeBridge();
    handler = (_req, res) => { res.end('<html>'); };
    expect(await make()('calendar', 'status')).toEqual({ ok: false, reason: 'unavailable' });
  });

  it('caps in-flight calls per service', async () => {
    writeBridge();
    const releases: (() => void)[] = [];
    handler = (_req, res) => { releases.push(() => res.end('{}')); };
    const call = make();
    const pending = Array.from({ length: HOST_SERVICE_MAX_IN_FLIGHT }, () => call('calendar', 'status'));
    await vi.waitFor(() => expect(releases).toHaveLength(HOST_SERVICE_MAX_IN_FLIGHT));
    expect(await call('calendar', 'status')).toEqual({ ok: false, reason: 'unavailable' });
    expect(releases).toHaveLength(HOST_SERVICE_MAX_IN_FLIGHT);
    releases.forEach((release) => release());
    expect((await Promise.all(pending)).every((r) => r.ok)).toBe(true);
    handler = (_req, res) => res.end('{}');
    expect((await call('calendar', 'status')).ok).toBe(true);
  });

  it('rate limits per service and recovers after the window', async () => {
    writeBridge();
    let clock = 1000;
    const fetchImpl = vi.fn(async () => new Response('{}'));
    const call = make({ now: () => clock, fetchImpl: fetchImpl as unknown as typeof fetch });
    for (let i = 0; i < HOST_SERVICE_RATE_LIMIT; i += 1) expect((await call('calendar', 'status')).ok).toBe(true);
    expect(await call('calendar', 'status')).toEqual({ ok: false, reason: 'unavailable' });
    expect(fetchImpl).toHaveBeenCalledTimes(HOST_SERVICE_RATE_LIMIT);
    clock += HOST_SERVICE_RATE_WINDOW_MS;
    expect((await call('calendar', 'status')).ok).toBe(true);
  });

  it('builds the URL from fixed parts only, with a literal loopback host', async () => {
    writeBridge();
    const fetchImpl = vi.fn(async () => new Response('{}'));
    await make({ fetchImpl: fetchImpl as unknown as typeof fetch })('calendar', 'events', { days: 31 });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`http://127.0.0.1:${port}/api/events?days=31`);
    expect(init.redirect).toBe('manual');
  });

  it('a manifest path with // never reaches fetch (service built from unvalidated input still cannot widen)', async () => {
    writeBridge();
    const fetchImpl = vi.fn(async () => new Response('{}'));
    const call = make({ fetchImpl: fetchImpl as unknown as typeof fetch });
    await expect(call('calendar', '//evil', {})).rejects.toThrow('not declared');
    await expect(call('calendar', '/api/events', {})).rejects.toThrow('not declared');
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('survives a response without a body object', async () => {
    writeBridge();
    const fetchImpl = vi.fn(async () => ({ status: 200, ok: true, headers: new Headers(), body: null }) as unknown as Response);
    expect(await make({ fetchImpl: fetchImpl as unknown as typeof fetch })('calendar', 'status')).toEqual({ ok: true, status: 200, body: null });
  });
});

describe('hostServicesSdkDeclared', () => {
  it('accepts only ranges that admit nothing below SDK 0.2.0', () => {
    expect(hostServicesSdkDeclared({ zccPluginSdk: '>=0.2.0' })).toBe(true);
    expect(hostServicesSdkDeclared({ zccPluginSdk: '^0.2.0' })).toBe(true);
    expect(hostServicesSdkDeclared({ zccPluginSdk: '>=0.1.0' })).toBe(false);
    expect(hostServicesSdkDeclared({ zccPluginSdk: '*' })).toBe(false);
    expect(hostServicesSdkDeclared({ zccPluginSdk: 'not a range' })).toBe(false);
    expect(hostServicesSdkDeclared({ zccPluginSdk: '>=0.2.0'.padEnd(300, ' ') })).toBe(false);
    expect(hostServicesSdkDeclared({})).toBe(false);
    expect(hostServicesSdkDeclared(undefined)).toBe(false);
  });
});
