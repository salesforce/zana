import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { modalTransport } from './modal-transport.js';

const worker = vi.hoisted(() => vi.fn());
vi.mock('node:worker_threads', () => ({ parentPort: null, Worker: class {
  constructor(url: URL, options: object) { return worker(url, options); }
} }));

const account = { tokenId: 'ak-fixture', tokenSecret: 'as-private', appName: 'work', image: 'im-base' };
const key = `zana-${'e'.repeat(32)}`;
const input = { key, image: account.image, cpu: 2, memoryMiB: 4096, minutes: 15 };
const id = 'sb-test';
const signal = new AbortController().signal;
class Missing extends Error {}
type Sdk = NonNullable<Parameters<typeof modalTransport>[1]>;

function fixture(config: Parameters<typeof modalTransport>[0] = account) {
  const child = {
    stdin: { writeBytes: vi.fn(async (_data: Uint8Array) => {}), close: vi.fn(async () => {}) },
    wait: vi.fn(async () => 0), stdout: new ReadableStream<Uint8Array>({ start(controller) { controller.close(); } })
  };
  const box = {
    sandboxId: id, getTags: vi.fn(async () => ({ allocation: key })), poll: vi.fn(async (): Promise<number | null> => null),
    exec: vi.fn(async () => child), filesystem: { writeBytes: vi.fn(async (_bytes: Uint8Array, _path: string) => {}) },
    snapshotFilesystem: vi.fn(async () => ({ imageId: 'im-saved' })), terminate: vi.fn(async () => {}), detach: vi.fn()
  };
  const client = {
    apps: { fromName: vi.fn(async () => ({ appId: 'ap-test' })) },
    images: { fromId: vi.fn(async (imageId: string) => ({ imageId })), delete: vi.fn(async () => {}) },
    secrets: { fromName: vi.fn(async () => ({ secretId: 'st-test' })) },
    sandboxes: { fromId: vi.fn(async () => box), fromName: vi.fn(async () => box), create: vi.fn(async () => box) },
    close: vi.fn()
  };
  const clients = vi.fn();
  const sdk: Sdk = {
    NotFoundError: Missing,
    ModalClient: class { constructor(options: ConstructorParameters<Sdk['ModalClient']>[0]) { clients(options); return client; } } as Sdk['ModalClient'],
    OutboundPolicy: class { constructor(options: object) { Object.assign(this, options); } },
    OutboundRoute: { https: options => ({ https: options }), tls: options => ({ tls: options }), any: () => ({ block: () => ({ block: true }) }) }
  };
  return { transport: modalTransport(config, sdk), client, clients, child, box };
}

describe('Modal transport', () => {
  it('requires an explicit account, existing app, image and provider secret reference', async () => {
    for (const invalid of [{ tokenId: '' }, { tokenSecret: ' ' }, { appName: 'https://host' }, { image: 'docker.io/evil' },
      { relayHost: '*.example.org' }, { relayHost: 'api.openai.com' }, { model: { agent: 'codex' as const, secret: 'sk-plaintext' } },
      { model: { agent: 'claude-code' as const, secret: account.tokenSecret } }]) {
      expect(() => modalTransport({ ...account, ...invalid })).toThrow('Invalid Modal');
    }
    const { transport, client, clients } = fixture({ ...account, model: { agent: 'claude-code', secret: 'my-model' } });
    await transport.preflight(signal);
    expect(clients).toHaveBeenCalledWith(expect.objectContaining({ tokenId: account.tokenId, tokenSecret: account.tokenSecret, maxThrottleWaitSecs: 0 }));
    expect(client.apps.fromName).toHaveBeenCalledWith(account.appName);
    expect(client.images.fromId).toHaveBeenCalledWith(account.image);
    expect(client.secrets.fromName).toHaveBeenCalledWith('my-model', { requiredKeys: ['ANTHROPIC_API_KEY'] });
    expect(client.sandboxes.create).not.toHaveBeenCalled();
    client.secrets.fromName.mockRejectedValueOnce(new Error(account.tokenSecret));
    await expect(transport.preflight(signal)).rejects.toThrow(/^Modal preflight failed$/);
    expect(client.close).toHaveBeenCalledTimes(2);
    const next = vi.fn(async function* () { return 'ok'; });
    const middleware = clients.mock.calls[0][0].grpcMiddleware[0];
    expect(await middleware({ next, request: 'rpc' }, { retries: 3 }).next()).toEqual({ done: true, value: 'ok' });
    expect(next).toHaveBeenCalledWith('rpc', { retries: 0, timeoutMs: 30000, signal: expect.any(AbortSignal) });
  });

  it.each(['claude-code', 'codex'] as const)('restricts %s header replacement to its API and never mounts the secret', async agent => {
    const relayHost = 'connect.example.org';
    const { transport, client } = fixture({ ...account, relayHost, model: { agent, secret: 'my-model' } });
    const claude = agent === 'claude-code';
    client.sandboxes.fromName.mockRejectedValueOnce(new Missing());
    expect(await transport.create(input, signal)).toBe(id);
    expect(client.sandboxes.create).toHaveBeenCalledWith({ appId: 'ap-test' }, { imageId: input.image }, {
      name: key, tags: { allocation: key }, timeoutMs: 900000, cpu: 2, cpuLimit: 2, memoryMiB: 4096, memoryLimitMiB: 4096,
      env: claude ? { ANTHROPIC_API_KEY: 'injected-by-egress-proxy' } : { OPENAI_API_KEY: 'injected-by-egress-proxy', CODEX_API_KEY: 'injected-by-egress-proxy' },
      outboundPolicy: { allowTlsDecryption: true, routes: [
        { https: { domains: [claude ? 'api.anthropic.com' : 'api.openai.com'], headerReplacements: [{ secret: { secretId: 'st-test' },
          headers: claude ? { 'x-api-key': '$ANTHROPIC_API_KEY' } : { Authorization: 'Bearer $OPENAI_API_KEY' } }] } },
        { tls: { domains: ['github.com', relayHost] } }, { block: true }
      ] }
    });
  });

  it('reconciles by app, name and allocation tag, including stopped machines, without duplicating a paid request', async () => {
    const { transport, client, box } = fixture();
    expect(await transport.find(key, signal)).toBe(id);
    expect(client.sandboxes.fromName).toHaveBeenCalledWith(account.appName, key, { includeTerminated: true });
    expect(await transport.create(input, signal)).toBe(id);
    expect(client.images.fromId).not.toHaveBeenCalled();
    expect(client.sandboxes.create).not.toHaveBeenCalled();
    box.getTags.mockResolvedValueOnce({ allocation: 'wrong' });
    await expect(transport.find(key, signal)).rejects.toThrow();
    client.sandboxes.fromName.mockRejectedValueOnce(new Error('unavailable'));
    await expect(transport.create(input, signal)).rejects.toThrow();
    client.sandboxes.fromName.mockRejectedValueOnce(new Missing());
    client.sandboxes.create.mockRejectedValueOnce(new Error(account.tokenSecret));
    await expect(transport.create(input, signal)).rejects.toThrow(/^Modal create failed$/);
    expect(client.sandboxes.create).toHaveBeenCalledTimes(1);
    expect(await transport.find(key, signal)).toBe(id);
  });

  it('distinguishes missing, stopped and unreachable and refuses foreign machines', async () => {
    const { transport, box, client } = fixture();
    expect(await transport.inspect(id, signal)).toBe('running');
    box.poll.mockResolvedValueOnce(0);
    expect(await transport.inspect(id, signal)).toBe('stopped');
    box.getTags.mockRejectedValueOnce({ code: 5 });
    expect(await transport.inspect(id, signal)).toBe('missing');
    box.poll.mockRejectedValueOnce({ code: 7 });
    await expect(transport.inspect(id, signal)).rejects.toThrow();
    client.sandboxes.fromName.mockRejectedValueOnce(new Missing());
    expect(await transport.find(key, signal)).toBeUndefined();
    client.sandboxes.fromName.mockResolvedValueOnce({ ...box, sandboxId: 'sb-other' });
    await expect(transport.terminate(id, signal)).rejects.toThrow();
    box.getTags.mockResolvedValueOnce({ allocation: 'unknown' });
    await expect(transport.exec(id, ['true'], undefined, signal)).rejects.toThrow();
    expect(box.exec).not.toHaveBeenCalled();
    expect(box.terminate).not.toHaveBeenCalled();
    await transport.terminate(id, signal);
    client.sandboxes.fromId.mockRejectedValueOnce(new Missing());
    await transport.terminate(id, signal);
    expect(box.terminate).toHaveBeenCalledTimes(1);
  });

  it('saves a finite filesystem image, restores it via fromId, and deletes only snapshots', async () => {
    const { transport, box, client } = fixture();
    const image = await transport.snapshot(id, 7, signal);
    expect(box.snapshotFilesystem).toHaveBeenCalledWith({ ttlMs: 604800000, timeoutMs: 55000 });
    box.snapshotFilesystem.mockResolvedValueOnce({ imageId: account.image });
    await expect(transport.snapshot(id, 1, signal)).rejects.toThrow();
    client.sandboxes.fromName.mockRejectedValueOnce(new Missing());
    await transport.create({ ...input, image }, signal);
    expect(client.images.fromId).toHaveBeenCalledWith('im-saved');
    await expect(transport.deleteSnapshot(input.image, signal)).rejects.toThrow();
    expect(client.images.delete).not.toHaveBeenCalled();
    await transport.deleteSnapshot(image, signal);
    expect(client.images.delete).toHaveBeenCalledWith(image);
    client.images.delete.mockRejectedValueOnce(new Missing()).mockRejectedValueOnce({ code: 7 });
    await transport.deleteSnapshot(image, signal);
    await expect(transport.deleteSnapshot(image, signal)).rejects.toThrow();
  });

  it('pipes binary stdin, closes it, reads a full patch and ignores stderr', async () => {
    const { transport, child, box } = fixture();
    const bytes = Buffer.from([0, 254, 255]);
    const patch = Buffer.alloc(2_000_000).toString('base64');
    child.stdout = new ReadableStream({ start(controller) {
      controller.enqueue(Buffer.from(patch));
      controller.enqueue(Uint8Array.of(0xc3));
      controller.enqueue(Uint8Array.of(0xa9));
      controller.close();
    } });
    const argv = ['git', 'apply', '-'];
    expect(await transport.exec(id, argv, bytes, signal)).toBe(patch + 'é');
    expect(box.exec).toHaveBeenCalledWith(argv, { mode: 'binary', stderr: 'ignore', timeoutMs: 55000 });
    expect(child.stdin.writeBytes).toHaveBeenCalledWith(bytes);
    expect(child.stdin.close).toHaveBeenCalledOnce();
    const bundle = new Uint8Array(32 * 1024 * 1024);
    await transport.write(id, '/dev/shm/host.tgz', bundle, signal);
    const [data, path] = box.filesystem.writeBytes.mock.calls[0];
    expect(data === bundle).toBe(true);
    expect(path).toBe('/dev/shm/host.tgz');
  });

  it('cancels oversized output, rejects nonzero exit and never returns diagnostics', async () => {
    const { transport, child, box } = fixture();
    child.wait.mockResolvedValueOnce(2);
    const run = () => transport.exec(id, ['false'], undefined, signal);
    await expect(run()).rejects.toThrow(/^Modal exec failed$/);
    const cancel = vi.fn();
    child.stdout = new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array(4194305)); }, cancel });
    await expect(run()).rejects.toThrow();
    expect(cancel).toHaveBeenCalledOnce();
    box.exec.mockRejectedValueOnce(new Error(account.tokenSecret));
    await expect(run()).rejects.toThrow(/^Modal exec failed$/);
    expect(child.stdin.writeBytes).not.toHaveBeenCalled();
  });

  it('rejects oversized, malformed and credential-bearing inputs before mutation', async () => {
    const { transport, client, box } = fixture();
    for (const change of [{ image: 'http://evil' }, { cpu: NaN }, { minutes: 1441 }, { memoryMiB: -1 }, { key: 'bad' }]) {
      await expect(transport.create({ ...input, ...change }, signal)).rejects.toThrow();
    }
    for (const argv of [[], [''], ['arg\0'], ['x'.repeat(131073)], ['--token=' + account.tokenSecret], [account.tokenId]]) {
      await expect(transport.exec(id, argv, undefined, signal)).rejects.toThrow();
    }
    await expect(transport.write(id, '/tmp/../x', new Uint8Array(), signal)).rejects.toThrow();
    await expect(transport.write(id, '/tmp/x', new Uint8Array(33554433), signal)).rejects.toThrow();
    await expect(transport.snapshot(id, 0, signal)).rejects.toThrow();
    await expect(transport.terminate('https://evil', signal)).rejects.toThrow();
    expect(box.snapshotFilesystem).not.toHaveBeenCalled();
    expect(box.filesystem.writeBytes).not.toHaveBeenCalled();
    expect(client.sandboxes.create).not.toHaveBeenCalled();
    expect(box.exec).not.toHaveBeenCalled();
  });

  it('prevents a late paid create when cancelled mid-lookup', async () => {
    const { transport, client } = fixture();
    const controller = new AbortController();
    await expect(transport.create(input, AbortSignal.abort())).rejects.toThrow();
    expect(client.apps.fromName).not.toHaveBeenCalled();
    client.sandboxes.fromName.mockRejectedValueOnce(new Missing());
    client.images.fromId.mockImplementationOnce(async imageId => { controller.abort(); return { imageId }; });
    await expect(transport.create(input, controller.signal)).rejects.toThrow();
    expect(client.sandboxes.create).not.toHaveBeenCalled();
  });

  it('pins the endpoint, isolates the SDK from ambient profiles and terminates workers on success, error or abort', async () => {
    const transport = modalTransport(account);
    const terminate = vi.fn();
    const channel = () => Object.assign(new EventEmitter(), { stdout: { resume() {} }, stderr: { resume() {} }, terminate });
    const first = channel();
    const second = channel();
    const third = channel();
    worker.mockReturnValueOnce(first).mockReturnValueOnce(second).mockReturnValueOnce(third);
    const success = transport.find(key, signal);
    const options = worker.mock.calls[0][1];
    expect(options.env).toEqual({ MODAL_CONFIG_PATH: '/dev/null', MODAL_SERVER_URL: 'https://api.modal.com:443' });
    expect(options.execArgv).toEqual([]);
    expect(options.workerData.account.tokenSecret).toBe(account.tokenSecret);
    first.emit('message', { result: id });
    expect(await success).toBe(id);
    const failure = transport.preflight(signal);
    second.emit('message', { failed: true });
    await expect(failure).rejects.toThrow('Modal preflight failed');
    const controller = new AbortController();
    const pending = transport.snapshot(id, 2, controller.signal);
    controller.abort();
    await expect(pending).rejects.toThrow();
    expect(terminate).toHaveBeenCalledTimes(3);
  });
});
