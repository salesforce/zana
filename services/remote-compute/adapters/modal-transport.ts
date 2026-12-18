import { createRequire } from 'node:module';
import { posix } from 'node:path';
import { Worker, parentPort, workerData } from 'node:worker_threads';
import type { MachineTransport } from './machine-transport.js';

type Account = {
  tokenId: string; tokenSecret: string; appName: string; image?: string; relayHost?: string;
  model?: { agent: 'claude-code' | 'codex'; secret: string };
};
type Allocation = Parameters<MachineTransport['create']>[0];
type Request =
  | { method: 'preflight' }
  | { method: 'create'; input: Allocation }
  | { method: 'find'; key: string }
  | { method: 'inspect' | 'terminate' | 'deleteSnapshot'; id: string }
  | { method: 'exec'; id: string; argv: string[]; stdin?: Uint8Array }
  | { method: 'write'; id: string; path: string; bytes: Uint8Array }
  | { method: 'snapshot'; id: string; ttlDays: number };

interface Box {
  sandboxId: string;
  getTags(): Promise<Record<string, string>>;
  poll(): Promise<number | null>;
  exec(argv: string[], options: { mode: 'binary'; stderr: 'ignore'; timeoutMs: number }): Promise<{
    stdin: { writeBytes(data: Uint8Array): Promise<void>; close(): Promise<void> };
    stdout: ReadableStream<Uint8Array>;
    wait(): Promise<number>;
  }>;
  filesystem: { writeBytes(bytes: Uint8Array, path: string): Promise<void> };
  snapshotFilesystem(options: { ttlMs: number; timeoutMs: number }): Promise<{ imageId: string }>;
  terminate(): Promise<void>;
  detach(): void;
}

type Rpc = { request: unknown; next(request: unknown, options: Record<string, unknown>): AsyncGenerator };
interface ModalSdk {
  NotFoundError: new (...args: never[]) => Error;
  OutboundRoute: {
    https(options: { domains: string[]; headerReplacements: { secret: object; headers: Record<string, string> }[] }): object;
    tls(options: { domains: string[] }): object;
    any(): { block(): object };
  };
  OutboundPolicy: new (options: { routes: object[]; allowTlsDecryption: boolean }) => object;
  ModalClient: new (options: {
    tokenId: string; tokenSecret: string; maxThrottleWaitSecs: number;
    grpcMiddleware: ((call: Rpc, options: Record<string, unknown>) => AsyncGenerator)[];
  }) => {
    apps: { fromName(name: string): Promise<{ appId: string }> };
    images: { fromId(id: string): Promise<{ imageId: string }>; delete(id: string): Promise<void> };
    secrets: { fromName(name: string, options: { requiredKeys: string[] }): Promise<{ secretId: string }> };
    sandboxes: {
      fromName(app: string, key: string, options: { includeTerminated: boolean }): Promise<Box>;
      fromId(id: string): Promise<Box>;
      create(app: { appId: string }, image: { imageId: string }, options: {
        name: string; tags: Record<string, string>; timeoutMs: number; blockNetwork?: boolean;
        outboundPolicy?: object; env?: Record<string, string>;
        cpu: number; cpuLimit: number; memoryMiB: number; memoryLimitMiB: number;
      }): Promise<Box>;
    };
    close(): void;
  };
}

export function loadModalSdk(): ModalSdk {
  const requireSdk = createRequire(new URL('../../../.tmp/modal-adapter/loader.js', import.meta.url));
  if (requireSdk('./node_modules/modal/package.json').version !== '0.12.0') throw new Error('Install the reviewed Modal SDK');
  return requireSdk('./node_modules/modal');
}

const validKey = /^zana-[0-9a-f]{32}$/;
export const validImage = /^im-[a-zA-Z0-9_-]{1,128}$/;
export const validId = /^sb-[a-zA-Z0-9_-]{1,128}$/;
const inputLimit = 32 * 1024 * 1024;
const outputLimit = 4 * 1024 * 1024;

function check(condition: boolean) {
  if (!condition) throw new Error('Invalid Modal request or resource');
}

async function command(box: Box, argv: string[], stdin?: Uint8Array) {
  const child = await box.exec(argv, { mode: 'binary', stderr: 'ignore', timeoutMs: 55_000 });
  async function send() {
    if (stdin?.length) await child.stdin.writeBytes(stdin);
    await child.stdin.close();
  }
  async function read() {
    const reader = child.stdout.getReader();
    const decoder = new TextDecoder();
    let size = 0;
    let output = '';
    try {
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) return output + decoder.decode();
        size += chunk.value.byteLength;
        check(size <= outputLimit);
        output += decoder.decode(chunk.value, { stream: true });
      }
    } finally { await reader.cancel(); }
  }
  const [status, output] = await Promise.all([child.wait(), read(), send()]);
  check(status === 0);
  return output;
}

async function network({ model, relayHost }: Account, sdk: ModalSdk, client: InstanceType<ModalSdk['ModalClient']>) {
  if (!model && !relayHost) return { blockNetwork: true };
  const routes = [];
  const env: Record<string, string> = {};
  if (model) {
    const claude = model.agent === 'claude-code';
    const key = claude ? 'ANTHROPIC_API_KEY' : 'OPENAI_API_KEY';
    const secret = await client.secrets.fromName(model.secret, { requiredKeys: [key] });
    check(Boolean(secret.secretId));
    const headers: Record<string, string> = claude ? { 'x-api-key': '$ANTHROPIC_API_KEY' } : { Authorization: 'Bearer $OPENAI_API_KEY' };
    routes.push(sdk.OutboundRoute.https({
      domains: [claude ? 'api.anthropic.com' : 'api.openai.com'], headerReplacements: [{ secret, headers }]
    }));
    env[key] = 'injected-by-egress-proxy';
    if (!claude) env.CODEX_API_KEY = env[key];
  }
  if (relayHost) routes.push(sdk.OutboundRoute.tls({ domains: ['github.com', relayHost] }));
  routes.push(sdk.OutboundRoute.any().block());
  return { env, outboundPolicy: new sdk.OutboundPolicy({ routes, allowTlsDecryption: Boolean(model) }) };
}

async function execute(account: Account, request: Request, sdk: ModalSdk, signal: AbortSignal) {
  const { tokenId, tokenSecret, appName } = account;
  const client = new sdk.ModalClient({
    tokenId, tokenSecret, maxThrottleWaitSecs: 0,
    grpcMiddleware: [async function* (call, options) {
      signal.throwIfAborted();
      const scoped = { ...options, retries: 0, timeoutMs: 30_000, signal };
      return yield* call.next(call.request, scoped);
    }]
  });
  const missing = (error: unknown) => error instanceof sdk.NotFoundError || (error as { code?: number } | null)?.code === 5;
  const lookup = async (key: string, verifiedId?: string) => {
    check(validKey.test(key));
    let named: Box;
    try { named = await client.sandboxes.fromName(appName, key, { includeTerminated: true }); }
    catch (error) { if (missing(error)) return undefined; throw error; }
    try {
      check(validId.test(named.sandboxId));
      if (verifiedId) check(named.sandboxId === verifiedId);
      else check((await named.getTags()).allocation === key);
      return named.sandboxId;
    } finally { named.detach(); }
  };
  let box: Box | undefined;
  try {
    if (request.method === 'preflight') {
      await client.apps.fromName(appName);
      if (account.image) check((await client.images.fromId(account.image)).imageId === account.image);
      await network(account, sdk, client);
      return;
    }
    if (request.method === 'deleteSnapshot') {
      check(validImage.test(request.id) && request.id !== account.image);
      try { await client.images.delete(request.id); }
      catch (error) { if (!missing(error)) throw error; }
      return;
    }
    if (request.method === 'find') return await lookup(request.key);
    if (request.method === 'create') {
      const { key, image, minutes, cpu, memoryMiB } = request.input;
      check(validImage.test(image) && Number.isInteger(minutes) && minutes >= 1 && minutes <= 1440 &&
        Number.isFinite(cpu) && cpu >= 0.125 && cpu <= 64 && Number.isInteger(memoryMiB) && memoryMiB > 0 && memoryMiB <= 524288);
      const app = await client.apps.fromName(appName);
      const existing = await lookup(key);
      if (existing) return existing;
      const base = await client.images.fromId(image);
      check(base.imageId === image);
      const policy = await network(account, sdk, client);
      signal.throwIfAborted();
      box = await client.sandboxes.create(app, base, {
        name: key, tags: { allocation: key }, timeoutMs: minutes * 60_000, ...policy,
        cpu, cpuLimit: cpu, memoryMiB, memoryLimitMiB: memoryMiB
      });
      check(validId.test(box.sandboxId));
      return box.sandboxId;
    }
    const { id } = request;
    check(validId.test(id));
    try {
      box = await client.sandboxes.fromId(id);
      check(box.sandboxId === id);
      const { allocation } = await box.getTags();
      check(await lookup(allocation, id) === id);
      signal.throwIfAborted();
      if (request.method === 'inspect') return await box.poll() === null ? 'running' : 'stopped';
      if (request.method === 'terminate') return await box.terminate();
    } catch (error) {
      if (missing(error)) {
        if (request.method === 'inspect') return 'missing';
        if (request.method === 'terminate') return;
      }
      throw error;
    }
    switch (request.method) {
      case 'snapshot': {
        check(Number.isInteger(request.ttlDays) && request.ttlDays > 0 && request.ttlDays <= 365);
        const image = await box.snapshotFilesystem({ ttlMs: request.ttlDays * 86_400_000, timeoutMs: 55_000 });
        check(validImage.test(image.imageId) && image.imageId !== account.image);
        return image.imageId;
      }
      case 'exec': return await command(box, request.argv, request.stdin);
      case 'write': return await box.filesystem.writeBytes(request.bytes, request.path);
    }
  } finally {
    box?.detach();
    client.close();
  }
}

if (parentPort && workerData?.modalTransport === true) {
  const port = parentPort;
  try {
    const result = await execute(workerData.account, workerData.request, loadModalSdk(), new AbortController().signal);
    port.postMessage({ result });
  } catch { port.postMessage({ failed: true }); }
}

export function modalTransport({ tokenId, tokenSecret, appName, image, model, relayHost }: Account, sdk?: ModalSdk): MachineTransport {
  const account = { tokenId, tokenSecret, appName, image, relayHost, model: model && { agent: model.agent, secret: model.secret } };
  check([tokenId, tokenSecret].every(value => typeof value === 'string' && /^[!-~]{1,512}$/.test(value)) &&
    typeof appName === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,79}$/.test(appName));
  if (image !== undefined) check(validImage.test(image));
  if (model !== undefined) check((model.agent === 'claude-code' || model.agent === 'codex') && typeof model.secret === 'string' &&
    /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,79}$/.test(model.secret) && !/^sk-/i.test(model.secret) &&
    model.secret !== tokenId && model.secret !== tokenSecret);
  if (relayHost !== undefined) check(relayHost.length <= 253 &&
    /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(relayHost) &&
    !['github.com', 'api.openai.com', 'api.anthropic.com'].includes(relayHost));
  const safe = (value: string) => !value.includes('\0') && !value.includes(tokenId) && !value.includes(tokenSecret);
  async function run<Result>(request: Request, signal: AbortSignal): Promise<Result> {
    signal.throwIfAborted();
    if (request.method === 'exec') {
      check(request.argv.length > 0 && request.argv.length <= 256 && request.argv[0].length > 0 && request.argv.every(arg => arg.length <= 131072 && safe(arg)) &&
        request.argv.reduce((size, arg) => size + Buffer.byteLength(arg), 0) <= 131072 && (request.stdin?.byteLength ?? 0) <= inputLimit);
    } else if (request.method === 'write') {
      check(request.bytes.byteLength <= inputLimit && request.path.length <= 4096 && posix.isAbsolute(request.path) &&
        request.path === posix.normalize(request.path) && safe(request.path));
    }
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(60_000)]);
    let worker: Worker | undefined;
    let cancel: () => void;
    try {
      return await new Promise<Result>((resolve, reject) => {
        cancel = () => reject(deadline.reason);
        deadline.addEventListener('abort', cancel, { once: true });
        if (sdk) {
          execute(account, request, sdk, deadline).then(result => resolve(result as Result), reject);
          return;
        }
        worker = new Worker(new URL(import.meta.url), {
          workerData: { modalTransport: true, account, request }, execArgv: [],
          env: { MODAL_CONFIG_PATH: '/dev/null', MODAL_SERVER_URL: 'https://api.modal.com:443' },
          stdout: true, stderr: true
        });
        worker.stdout.resume();
        worker.stderr.resume();
        worker.once('message', message => message.failed ? reject() : resolve(message.result));
        worker.once('error', reject);
        worker.once('exit', () => reject());
      });
    } catch {
      deadline.throwIfAborted();
      throw new Error(`Modal ${request.method} failed`);
    } finally {
      deadline.removeEventListener('abort', cancel!);
      await worker?.terminate();
    }
  }
  return {
    preflight: signal => run({ method: 'preflight' }, signal),
    find: (key, signal) => run({ method: 'find', key }, signal),
    create: (input, signal) => run({ method: 'create', input }, signal),
    inspect: (id, signal) => run({ method: 'inspect', id }, signal),
    exec: (id, argv, stdin, signal) => run({ method: 'exec', id, argv, stdin }, signal),
    write: (id, path, bytes, signal) => run({ method: 'write', id, path, bytes }, signal),
    snapshot: (id, ttlDays, signal) => run({ method: 'snapshot', id, ttlDays }, signal),
    deleteSnapshot: (id, signal) => run({ method: 'deleteSnapshot', id }, signal),
    terminate: (id, signal) => run({ method: 'terminate', id }, signal)
  };
}
