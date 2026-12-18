import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadModalSdk } from './adapters/modal-transport.js';
import { parseDockerfile, prepareImage, type ImageClient } from './images.js';

const base = `docker.io/library/node@sha256:${'a'.repeat(64)}`;
const apt = 'RUN apt-get update && apt-get install -y --no-install-recommends git bash ca-certificates';
const npm = 'RUN npm install -g @example/agent@1.2.3';
const recipe = `# reviewed\r\nFROM ${base}\r\n\r\n${apt}\r\n${npm}\r\n`;
const sha256 = createHash('sha256').update(recipe).digest('hex');
const account = { tokenId: 'fake-id', tokenSecret: 'fake-secret' };
const target = { id: 'review', project: 'app', provider: 'modal', account: 'cloud', settings: {
  port: '17880', repository: 'example/app', ref: 'main', image: 'im-old', agent: 'codex', appName: 'checks',
  size: 'small', relayHost: 'relay.example.org', minutes: '45', sourceAccount: 'git', modelSecret: 'private-name'
} };
const config = JSON.stringify({ port: 18796, capacity: 1, targets: [target] });
const images = [
  { name: 'ready', imageId: 'im-known' }, { name: 'published', modalName: 'runtime:v2' },
  { name: 'custom', dockerfile: 'Dockerfile.review' }
];

it('pins the exact bytes but passes only normalized layers to the builder', () => {
  expect(parseDockerfile(Buffer.from(recipe))).toEqual({ base, commands: [apt, npm], sha256 });
});

it.each(['', 'FROM node:22', `FROM ${base} AS build`, `FROM ${base}\nFROM ${base}`, `FROM ${base}\nCOPY . /app`,
  `FROM ${base}\nADD https://example.org/x /`, `FROM ${base}\nARG KEY`, `FROM ${base}\nENV TOKEN=value`,
  `FROM ${base}\nRUN --mount=type=secret echo test`, `FROM ${base}\n${apt} && echo secret`,
  `FROM ${base}\n${npm} \\`, `FROM ${base}\n${npm}\rRUN bad`, `FROM ${base}\nRUN npm install -g app@latest`,
  `FROM ${base}\n` + `${npm}\n`.repeat(25), `FROM ${base}\n${apt}${'x'.repeat(2048)}`,
  `FROM ${base}\n#${'x'.repeat(32768)}`])('rejects unsupported or oversized recipe %#', text => {
  expect(() => parseDockerfile(Buffer.from(text))).toThrow(/Dockerfile/);
});

describe.skipIf(process.platform === 'win32')('operator image preparation', () => {
  let root: string;
  const write = (file: string, text: string) => writeFileSync(join(root, file), text, { mode: 0o600 });
  const args = (preset: string, ...flags: string[]) => [root, 'review', preset, 'medium', ...flags];
  const paid = () => args('custom', '--confirm-paid-modal', sha256);
  const lookup = () => args('published', '--resolve-modal');
  beforeEach(() => {
    vi.stubEnv('ZCC_THREAD_ID', '');
    vi.stubEnv('ZCC_SESSION_ID', '');
    root = realpathSync(mkdtempSync(join(process.cwd(), '.images-test-')));
    write('config.json', config);
    write('images.json', JSON.stringify({ version: 1, images }));
    write('Dockerfile.review', recipe);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  });

  function provider() {
    write('account-cloud.key', JSON.stringify(account));
    const app = { appId: 'ap-existing' };
    const build = vi.fn(async () => ({ imageId: 'im-built' }));
    const dockerfileCommands = vi.fn().mockReturnThis();
    const client = {
      apps: { fromName: vi.fn(async () => app) },
      images: { fromRegistry: vi.fn(() => ({ dockerfileCommands, build })), fromName: vi.fn(async () => ({ imageId: 'im-published' })) },
      close: vi.fn()
    } satisfies ImageClient;
    const connect = vi.fn((_account: typeof account, _signal: AbortSignal) => client);
    return { connect, client, build, dockerfileCommands, app };
  }

  it.each([['micro', 0.5, 1024], ['small', 1, 2048], ['medium', 2, 4096], ['large', 4, 8192], ['xl', 8, 16384]] as const)(
    'resolves %s offline without keys or unrelated settings', async (size, cpu, memoryMiB) => {
      expect(await prepareImage([root, 'review', 'ready', size])).toEqual({ target: 'review', preset: 'ready', size,
        capacity: { cpu, memoryMiB }, status: 'resolved', settings: { image: 'im-known', size } });
      expect(readFileSync(join(root, 'config.json'), 'utf8')).toBe(config);
    });

  it('plans without reading credentials or calling Modal, including through the CLI', async () => {
    const connect = vi.fn();
    expect(await prepareImage(args('published'), connect)).toMatchObject({ status: 'planned', modalName: 'runtime:v2' });
    const plan = await prepareImage(args('custom'), connect);
    expect(plan).toMatchObject({ status: 'planned', layers: 3, sha256 });
    expect(plan).not.toHaveProperty('settings');
    expect(connect).not.toHaveBeenCalled();
    const cli = fileURLToPath(new URL('./images.ts', import.meta.url));
    const run = (...argv: string[]) => spawnSync(process.execPath, ['--import', 'tsx', cli, ...argv], {
      encoding: 'utf8', timeout: 10000, env: { HOME: root, PATH: process.env.PATH, TSX_DISABLE_CACHE: '1' }
    });
    const result = run(...args('custom'));
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual(plan);
    const invalid = run(...args('missing'));
    expect(invalid.status).toBe(1);
    expect(invalid.stdout).toBe('');
    expect(invalid.stderr).not.toContain('private-name');
  });

  it('fails closed on ambiguous or invalid targets, presets, missing inputs and flags', async () => {
    const { connect } = provider();
    for (const argv of [[], args('missing'), [root, 'review', 'custom', 'huge'], args('ready', '--resolve-modal'),
      args('custom', '--resolve-modal'), args('published', '--confirm-paid-modal', sha256), [...paid(), '--force'],
      args('custom', '--confirm-paid-modal'), [...lookup(), 'extra']]) await expect(prepareImage(argv, connect)).rejects.toThrow();
    for (const targets of [[target, target], [{ ...target, provider: 'github' }], [{ ...target, account: 'git' }],
      [{ ...target, settings: { ...target.settings, bad: 'unsupported' } }]]) {
      write('config.json', JSON.stringify({ targets }));
      await expect(prepareImage(paid(), connect)).rejects.toThrow(/config/);
    }
    write('config.json', config);
    for (const item of [images[0], { name: 'extra', imageId: 'wrong' }, { name: 'extra', modalName: 'env/name:v2' },
      { name: 'extra', dockerfile: '../Dockerfile' }, { name: 'extra', imageId: 'im-real', modalName: 'name:v1' }]) {
      write('images.json', JSON.stringify({ version: 1, images: [...images, item] }));
      await expect(prepareImage(paid(), connect)).rejects.toThrow(/images.json/);
    }
    expect(connect).not.toHaveBeenCalled();
  });

  it('rejects changed recipes, non-private files, symlinks and agent sessions before connecting', async () => {
    const { connect } = provider();
    write('Dockerfile.review', recipe + '# changed');
    await expect(prepareImage(paid(), connect)).rejects.toThrow(/exact SHA256/);
    const file = join(root, 'Dockerfile.review');
    rmSync(file);
    symlinkSync(join(root, 'config.json'), file);
    await expect(prepareImage(paid(), connect)).rejects.toThrow(/private Dockerfile/);
    chmodSync(join(root, 'account-cloud.key'), 0o644);
    await expect(prepareImage(lookup(), connect)).rejects.toThrow(/preparation failed/);
    vi.stubEnv('ZCC_SESSION_ID', 'session');
    await expect(prepareImage(lookup(), connect)).rejects.toThrow(/independent/);
    expect(connect).not.toHaveBeenCalled();
  });

  it('resolves a published name without looking up the app or building', async () => {
    const { client, connect } = provider();
    expect(await prepareImage(lookup(), connect)).toMatchObject({ settings: { image: 'im-published', size: 'medium' } });
    expect(client.images.fromName).toHaveBeenCalledWith('runtime:v2');
    expect(client.apps.fromName).not.toHaveBeenCalled();
    expect(client.images.fromRegistry).not.toHaveBeenCalled();
    expect(client.close).toHaveBeenCalledOnce();
  });

  it('builds ordered, cacheable layers only in the existing app and leaves config alone', async () => {
    const { client, connect, build, dockerfileCommands, app } = provider();
    expect(await prepareImage(paid(), connect)).toMatchObject({ settings: { image: 'im-built', size: 'medium' } });
    expect(connect.mock.calls[0][0]).toEqual(account);
    expect(client.apps.fromName).toHaveBeenCalledWith('checks', { createIfMissing: false });
    expect(client.images.fromRegistry).toHaveBeenCalledWith(base);
    expect(dockerfileCommands.mock.calls).toEqual([[[apt], { forceBuild: false }], [[npm], { forceBuild: false }]]);
    expect(build).toHaveBeenCalledWith(app);
    expect(client.close).toHaveBeenCalledOnce();
    expect(readFileSync(join(root, 'config.json'), 'utf8')).toBe(config);
  });

  it('sanitizes build failures and rejects untrusted image IDs and unsupported SDKs', async () => {
    const { client, connect, build } = provider();
    build.mockRejectedValueOnce(new Error(account.tokenSecret));
    await expect(prepareImage(paid(), connect)).rejects.toThrow(/^Modal preparation failed;(?!.*fake-secret)/);
    client.images.fromName.mockResolvedValueOnce({ imageId: 'invalid' });
    await expect(prepareImage(lookup(), connect)).rejects.toThrow(/preparation failed/);
    const unsupported = { ...client, images: { ...client.images, fromRegistry: vi.fn() } };
    await expect(prepareImage(paid(), () => unsupported)).rejects.toThrow(/preparation failed/);
    expect(client.close).toHaveBeenCalledTimes(3);
  });

  it('never falls back to a build when a name is missing or to app creation when lookup fails', async () => {
    const { client, connect, build } = provider();
    client.images.fromName.mockRejectedValueOnce(new Error('missing'));
    await expect(prepareImage(lookup(), connect)).rejects.toThrow(/preparation failed/);
    expect(client.images.fromRegistry).not.toHaveBeenCalled();
    client.apps.fromName.mockRejectedValueOnce(new Error('missing'));
    await expect(prepareImage(paid(), connect)).rejects.toThrow(/preparation failed/);
    expect(client.apps.fromName.mock.calls).toEqual([['checks', { createIfMissing: false }]]);
    expect(build).not.toHaveBeenCalled();
    expect(client.close).toHaveBeenCalledTimes(2);
  });

  it('aborts a stalled app lookup without starting a late build', async () => {
    vi.useFakeTimers();
    const { client, connect, build, app } = provider();
    let finish!: (value: typeof app) => void;
    client.apps.fromName.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    const done = expect(prepareImage(paid(), connect)).rejects.toThrow(/preparation failed/);
    await vi.advanceTimersByTimeAsync(600000);
    await done;
    finish(app);
    await Promise.resolve();
    expect(connect.mock.calls[0][1].aborted).toBe(true);
    expect(client.close).toHaveBeenCalledOnce();
    expect(build).not.toHaveBeenCalled();
  });

  it.skipIf(!existsSync(new URL('../../.tmp/modal-adapter/node_modules/modal/package.json', import.meta.url)))(
    'checks the pinned SDK layer and cache requests with in-memory services and no network client', async () => {
      write('account-cloud.key', JSON.stringify(account));
      vi.stubEnv('MODAL_CONFIG_PATH', '/dev/null');
      const sdk = loadModalSdk() as unknown as {
        AppService: new (client: object) => ImageClient['apps'];
        ImageService: new (client: object) => ImageClient['images'];
      };
      const cache = new Map<string, string>();
      const cpClient = {
        appGetOrCreate: vi.fn(async () => ({ appId: 'ap-existing' })),
        imageGetByTag: vi.fn(async () => ({ imageId: 'im-existing' })),
        imageGetOrCreate: vi.fn(async (request: { image: object }) => {
          const key = JSON.stringify(request.image);
          if (!cache.has(key)) cache.set(key, `im-layer${cache.size}`);
          return { imageId: cache.get(key), result: { status: 1 } };
        })
      };
      const client = { cpClient, logger: { debug: vi.fn() }, environmentName: () => '', getImageBuilderVersion: async () => 'test' };
      const connect = () => ({ apps: new sdk.AppService(client), images: new sdk.ImageService(client), close: vi.fn() });
      expect(await prepareImage(lookup(), connect)).toMatchObject({ settings: { image: 'im-existing' } });
      for (let attempt = 0; attempt < 2; attempt++) {
        expect(await prepareImage(paid(), connect)).toMatchObject({ settings: { image: 'im-layer2' } });
      }
      expect(cache.size).toBe(3);
      expect(cpClient.appGetOrCreate).toHaveBeenCalledWith(expect.objectContaining({ objectCreationType: 0 }));
      expect(cpClient.imageGetOrCreate).toHaveBeenCalledTimes(6);
      for (const [request] of cpClient.imageGetOrCreate.mock.calls) {
        expect(request).toMatchObject({ forceBuild: false, image: { secretIds: [], contextFiles: [] } });
      }
    });
});
