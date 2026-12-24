import semver from 'semver';
import type { PluginSandboxHostFile, PluginSandboxHostService } from '@zana-ai/zcc-domain';
import { isTrustedBundledRow } from './bundled-plugin-policy.js';
import { createPluginHostFileReader } from './plugin-host-files.js';
import type { InstalledPluginRow } from './plugin-store.js';

/** Hard ceilings; a manifest may ask for less (`timeoutMs`), never more. */
export const HOST_SERVICE_MAX_TIMEOUT_MS = 30_000;
export const HOST_SERVICE_MAX_RESPONSE_BYTES = 1024 * 1024;
export const HOST_SERVICE_MAX_IN_FLIGHT = 4;
export const HOST_SERVICE_RATE_LIMIT = 30;
export const HOST_SERVICE_RATE_WINDOW_MS = 10_000;

/** The only two ways a call fails from the worker's side. On success it gets the HTTP status and parsed JSON body; no text, port, URL or token ever reaches it. */
export type PluginHostServiceResult =
  | { ok: true; status: number; body: unknown }
  | { ok: false; reason: 'unavailable' | 'disconnected' };
export type PluginHostServiceCaller = (service: string, action: string, params?: Record<string, number>) => Promise<PluginHostServiceResult>;

export interface PluginHostServicesOptions {
  row: Pick<InstalledPluginRow, 'id' | 'sourceKind' | 'source'>;
  dataDir: string;
  /** The plugin's declared `hostFiles` and `hostServices`, read from its reviewed manifest at spawn. */
  hostFiles: readonly PluginSandboxHostFile[];
  services: readonly PluginSandboxHostService[];
  /** The bundled definition the declared services must equal. A mismatch refuses the whole feature. */
  pinned?: readonly PluginSandboxHostService[];
  /** The bundled `hostFiles`. Each entry a service names must equal the bundled one, so a manifest copy cannot repoint the token file. */
  pinnedHostFiles?: readonly PluginSandboxHostFile[];
  fetchImpl?: typeof fetch;
  now?: () => number;
}

/** `zcc.sandbox.hostService` exists from this plugin SDK on; a plugin must declare it cannot be installed on an older one. */
export const HOST_SERVICES_MIN_SDK = '0.2.0';

/** True when the declared `engines.zccPluginSdk` range only admits SDKs that have host services. Missing or invalid: false. */
export function hostServicesSdkDeclared(engines: { zccPluginSdk?: string } | undefined): boolean {
  const range = engines?.zccPluginSdk;
  if (!range || range.length > 256 || !semver.validRange(range)) return false;
  return semver.subset(range, `>=${HOST_SERVICES_MIN_SDK}`);
}

const UNDECLARED = 'Host service call is not declared by this plugin';

/**
 * Host-side loopback call for a bundled plugin that declared `zcc.sandbox.hostServices`. The worker holds no token and
 * needs no `net` grant: it names a service and an action, the host builds `http://127.0.0.1:<port><path>` from the
 * declared text, adds the bearer token it read itself, and returns parsed JSON.
 *
 * - Bundled rows only (same gate as `hostFiles` and `envFrom`); a non-bundled row throws at creation.
 * - The service and action tables are frozen here, at spawn. The caller supplies names and integers; unknown names,
 *   unknown or missing params and out-of-range values throw. Lookups use `Map` and `Object.hasOwn`.
 * - The URL is a string of fixed parts: literal host, a port validated as an integer, the declared path and integer
 *   query values. Redirects are never followed (a 3xx is a failure).
 * - Each call has a timeout (declared, at most 30 s), a per-service in-flight cap, a per-service rate limit and a
 *   streamed 1 MiB response cap that aborts the request.
 * - Failures are `unavailable` or `disconnected` only, and logs are fixed strings.
 */
/** `hostFiles` the worker may read itself: never one whose file a host service uses for its token, whatever the entry is named. */
export function workerReadableHostFiles(hostFiles: readonly PluginSandboxHostFile[], services: readonly PluginSandboxHostService[]): PluginSandboxHostFile[] {
  const serviceFiles = new Set(services.flatMap((service) => hostFiles.filter((file) => file.name === service.hostFile).map((file) => file.file)));
  return hostFiles.filter((file) => !serviceFiles.has(file.file));
}

export function createPluginHostServices(options: PluginHostServicesOptions): PluginHostServiceCaller {
  if (!isTrustedBundledRow(options.row)) throw new Error('Host services are limited to bundled plugins');
  if (options.pinned && JSON.stringify(options.pinned) !== JSON.stringify(options.services)) throw new Error('Host services do not match the bundled definition');
  if (options.pinnedHostFiles) {
    for (const service of options.services) {
      const declared = options.hostFiles.find((file) => file.name === service.hostFile);
      const bundledFile = options.pinnedHostFiles.find((file) => file.name === service.hostFile);
      if (!declared || !bundledFile || JSON.stringify(declared) !== JSON.stringify(bundledFile)) throw new Error('Host services do not match the bundled definition');
    }
  }
  const fetchImpl = options.fetchImpl ?? fetch;
  const now = options.now ?? Date.now;
  const readHostFile = createPluginHostFileReader(options.dataDir, options.hostFiles);
  const services = new Map(options.services.map((service) => [service.name, freezeService(service)]));
  const state = new Map<string, { inFlight: number; calls: number[] }>([...services.keys()].map((name) => [name, { inFlight: 0, calls: [] }]));

  return async (serviceName, actionName, params = {}) => {
    const service = typeof serviceName === 'string' ? services.get(serviceName) : undefined;
    const action = service && typeof actionName === 'string' ? service.actions.get(actionName) : undefined;
    if (!service || !action) throw new Error(UNDECLARED);
    const query = buildQuery(action.params, params);
    const counters = state.get(service.name)!;
    const time = now();
    counters.calls = counters.calls.filter((at) => time - at < HOST_SERVICE_RATE_WINDOW_MS);
    if (counters.inFlight >= HOST_SERVICE_MAX_IN_FLIGHT || counters.calls.length >= HOST_SERVICE_RATE_LIMIT) return fail('unavailable');
    counters.calls.push(time);
    counters.inFlight += 1;
    try {
      return await call(service, action, query);
    } catch {
      console.warn('[plugins] host service call failed');
      return fail('unavailable');
    } finally {
      counters.inFlight -= 1;
    }
  };

  async function call(service: FrozenService, action: FrozenAction, query: string): Promise<PluginHostServiceResult> {
    let file;
    try { file = await readHostFile(service.hostFile); } catch { return fail('unavailable'); }
    if (!file) return fail('disconnected');
    const port = file[service.portKey];
    const token = file[service.tokenKey];
    if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535 || typeof token !== 'string' || !token) return fail('unavailable');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.min(action.timeoutMs, HOST_SERVICE_MAX_TIMEOUT_MS));
    try {
      const response = await fetchImpl(`http://127.0.0.1:${port}${action.path}${query}`, {
        method: action.method,
        headers: { authorization: `Bearer ${token}`, accept: 'application/json' },
        redirect: 'manual',
        signal: controller.signal
      });
      if (response.status >= 300 && response.status < 400) { await response.body?.cancel().catch(() => {}); return fail('unavailable'); }
      if (response.status === 401 || response.status === 403) { await response.body?.cancel().catch(() => {}); return fail('disconnected'); }
      if (!response.ok) { await response.body?.cancel().catch(() => {}); return fail('unavailable'); }
      const text = await readCapped(response, controller);
      if (text === null) return fail('unavailable');
      return { ok: true, status: response.status, body: text === '' ? null : (JSON.parse(text) as unknown) };
    } finally {
      clearTimeout(timer);
    }
  }
}

interface FrozenAction { path: string; method: 'GET' | 'POST'; timeoutMs: number; params: readonly { name: string; min: number; max: number }[] }
interface FrozenService { name: string; hostFile: string; portKey: string; tokenKey: string; actions: Map<string, FrozenAction> }

function freezeService(service: PluginSandboxHostService): FrozenService {
  return Object.freeze({
    name: service.name,
    hostFile: service.hostFile,
    portKey: service.portKey,
    tokenKey: service.tokenKey,
    actions: new Map(service.actions.map((action) => [action.name, Object.freeze({
      path: action.path,
      method: action.method ?? 'GET',
      timeoutMs: action.timeoutMs,
      params: Object.freeze((action.params ?? []).map((param) => Object.freeze({ name: param.name, min: param.min, max: param.max })))
    })]))
  });
}

/** Every declared param is required, extras are refused, and each value is an in-range integer, so the query is digits only. */
function buildQuery(declared: FrozenAction['params'], params: unknown): string {
  if (!params || typeof params !== 'object' || Array.isArray(params)) throw new Error(UNDECLARED);
  const given = Object.keys(params);
  if (given.length !== declared.length || given.some((key) => !declared.some((param) => param.name === key))) throw new Error(UNDECLARED);
  const pairs: string[] = [];
  for (const param of declared) {
    if (!Object.hasOwn(params, param.name)) throw new Error(UNDECLARED);
    const value = (params as Record<string, unknown>)[param.name];
    if (typeof value !== 'number' || !Number.isInteger(value) || value < param.min || value > param.max) throw new Error(UNDECLARED);
    pairs.push(`${param.name}=${value}`);
  }
  return pairs.length ? `?${pairs.join('&')}` : '';
}

/** Read the body as a stream and stop at the cap; `null` means it was over. */
async function readCapped(response: Response, controller: AbortController): Promise<string | null> {
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > HOST_SERVICE_MAX_RESPONSE_BYTES) { controller.abort(); return null; }
  if (!response.body) return '';
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > HOST_SERVICE_MAX_RESPONSE_BYTES) {
      controller.abort();
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function fail(reason: 'unavailable' | 'disconnected'): PluginHostServiceResult {
  return { ok: false, reason };
}
