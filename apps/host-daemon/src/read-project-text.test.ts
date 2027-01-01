import { promises as fs } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HOST_RPC_PROTOCOL_VERSION, PROJECT_TEXT_MAX_BYTES } from '@zana-ai/zcc-contracts/host-rpc';
import { createCommandRuntime } from './command-dispatch.js';
import { handleHostRpcRequest } from './command-router.js';
import { readProjectText } from './read-project-text.js';

let dir: string;
let root: string;
const request = (relPath = 'src/app.ts', base = root) => ({
  type: 'host.read_project_text',
  root: base,
  relPath,
});
const reject = { code: 'invalid_path', message: 'Project text is unavailable' };

beforeEach(async () => {
  dir = await fs.realpath(await fs.mkdtemp(join(tmpdir(), 'read-text-')));
  root = join(dir, 'project');
  await fs.mkdir(join(root, 'src'), { recursive: true });
  await fs.writeFile(join(root, 'src', 'app.ts'), '中文🌎\n');
  await fs.writeFile(join(dir, 'outside.ts'), 'outside');
});
afterEach(async () => {
  vi.restoreAllMocks();
  await fs.rm(dir, { recursive: true, force: true });
});

const supported = process.platform === 'darwin' || process.platform === 'linux';
it('rejects an older peer without falling back to preview reads', async () => {
  const result = await handleHostRpcRequest(createCommandRuntime({}), {
    type: 'host-rpc.request',
    protocolVersion: HOST_RPC_PROTOCOL_VERSION - 1,
    requestId: 'old',
    command: request(),
  });
  expect(result).toMatchObject({ ok: false, error: { code: 'protocol_mismatch' } });
});
it.skipIf(supported)('fails closed on platforms without a no-follow primitive', async () => {
  await expect(readProjectText(request())).rejects.toMatchObject(reject);
});

describe.skipIf(!supported)('project-only text', () => {
  it('round trips bounded UTF-8 through the actual command router', async () => {
    const result = await handleHostRpcRequest(createCommandRuntime({}), {
      type: 'host-rpc.request',
      protocolVersion: HOST_RPC_PROTOCOL_VERSION,
      requestId: 'current',
      command: request(),
    });
    expect(result).toMatchObject({
      ok: true,
      commandType: 'host.read_project_text',
      result: { content: '中文🌎\n' },
    });
    const body = 'a'.repeat(PROJECT_TEXT_MAX_BYTES);
    await fs.writeFile(join(root, 'README.md'), body);
    await expect(readProjectText(request('README.md'))).resolves.toEqual({ content: body });
    await fs.writeFile(join(root, 'LICENSE'), '');
    await expect(readProjectText(request('LICENSE'))).resolves.toEqual({ content: '' });
  });

  it('rejects binary bytes, invalid UTF-8, oversized files, directories and lexical escapes', async () => {
    for (const value of [
      Buffer.from([0xff, 0x61]),
      Buffer.from([0, 1, 2]),
      Buffer.from([0xc3]),
      Buffer.alloc(PROJECT_TEXT_MAX_BYTES + 1, 65),
    ]) {
      await fs.writeFile(join(root, 'bad.txt'), value);
      await expect(readProjectText(request('bad.txt'))).rejects.toMatchObject(reject);
    }
    await fs.mkdir(join(root, 'dir.ts'));
    for (const path of [
      '../outside.ts',
      'src/../../outside.ts',
      'dir.ts',
      '.hidden.ts',
      'credential.json',
      '/etc/shadow',
      'src//app.ts',
      'src/app.ts\0',
    ]) {
      await expect(readProjectText(request(path))).rejects.toMatchObject(reject);
    }
    for (const base of [
      '/',
      homedir(),
      'relative',
      '/proc/self',
      '/dev',
      root + '/../project',
      root + '/.hidden',
    ]) {
      await expect(readProjectText(request('src/app.ts', base))).rejects.toMatchObject(reject);
    }
  });

  it('denies symlinks at the root, in parent folders, and at the leaf, plus hard links', async () => {
    await fs.symlink(root, join(dir, 'alias'));
    await fs.symlink(join(root, 'src'), join(root, 'inner'));
    await fs.symlink(dir, join(root, 'outer'));
    await fs.symlink(join(root, 'src/app.ts'), join(root, 'leaf.ts'));
    await fs.link(join(dir, 'outside.ts'), join(root, 'hard.ts'));
    for (const path of ['inner/app.ts', 'outer/outside.ts', 'leaf.ts', 'hard.ts']) {
      await expect(readProjectText(request(path))).rejects.toMatchObject(reject);
    }
    await expect(readProjectText(request('src/app.ts', join(dir, 'alias')))).rejects.toMatchObject(reject);
  });

  it('resists a parent symlink substitution between stat and open and releases every pin', async () => {
    const actual = fs.open.bind(fs);
    const closed: Array<() => number> = [];
    let replaced = false;
    await fs.writeFile(join(dir, 'app.ts'), 'outside');
    vi.spyOn(fs, 'open').mockImplementation(async (path, flags, mode) => {
      if (!replaced && String(path).endsWith('/app.ts')) {
        replaced = true;
        await fs.rename(join(root, 'src'), join(root, 'old'));
        await fs.symlink(dir, join(root, 'src'));
      }
      const file = await actual(path, flags, mode);
      closed.push(() => file.fd);
      return file;
    });
    await expect(readProjectText(request())).rejects.toMatchObject(reject);
    expect(replaced).toBe(true);
    expect(closed.length).toBeGreaterThan(1);
    expect(closed.every((fd) => fd() === -1)).toBe(true);
  });

  it('rejects replacement of the last component and post-read mutations', async () => {
    const target = join(root, 'src', 'app.ts');
    const actual = fs.open.bind(fs);
    const spy = vi.spyOn(fs, 'open').mockImplementation(async (path, flags, mode) => {
      if (String(path).endsWith('/app.ts')) {
        await fs.rename(target, target + '.old');
        await fs.writeFile(target, 'replacement');
      }
      return actual(path, flags, mode);
    });
    await expect(readProjectText(request())).rejects.toMatchObject(reject);
    spy.mockRestore();
    let changed = false;
    vi.spyOn(fs, 'open').mockImplementation(async (path, flags, mode) => {
      const handle = await actual(path, flags, mode);
      if (String(path).endsWith('/app.ts')) {
        const read = handle.read.bind(handle);
        handle.read = async (...args: Parameters<typeof read>) => {
          const bytes = await read(...args);
          if (!changed) {
            changed = true;
            await fs.writeFile(target, 'tampered!!!');
          }
          return bytes;
        };
      }
      return handle;
    });
    await expect(readProjectText(request())).rejects.toMatchObject(reject);
    expect(changed).toBe(true);
  });

  it('bounds concurrent reads, timeouts and recovers slots after failure', async () => {
    const now = Date.now();
    vi.spyOn(Date, 'now')
      .mockReturnValueOnce(now)
      .mockReturnValue(now + 8000);
    await expect(readProjectText(request())).rejects.toMatchObject(reject);
    vi.restoreAllMocks();
    const reads = Array.from({ length: 8 }, () => readProjectText(request()));
    await expect(readProjectText(request())).rejects.toMatchObject(reject);
    expect(await Promise.all(reads)).toHaveLength(8);
    await expect(readProjectText(request())).resolves.toMatchObject({ content: '中文🌎\n' });
  });
});

it.skipIf(!supported)(
  'reconstructs Unicode ranges without accepting stale, binary or incomplete input',
  async () => {
    const path = join(root, 'README.md');
    const data = '\ufeff' + 'a'.repeat(32763) + '🌸\r\n' + 'b'.repeat(41000);
    await fs.writeFile(path, data);
    const base = request('README.md');
    await expect(readProjectText(base)).rejects.toMatchObject(reject);
    const first = await readProjectText({ ...base, range: { offset: 0 } });
    expect(first.range).toMatchObject({
      offset: 0,
      bytes: 32766,
      complete: false,
      totalBytes: Buffer.byteLength(data),
    });
    const revision = first.range!.revision;
    let merged = first.content,
      offset = first.range!.nextOffset;
    while (offset !== null) {
      const part = await readProjectText({ ...base, range: { offset, revision } });
      expect(part.range?.complete).toBe(false);
      merged += part.content;
      offset = part.range!.nextOffset;
    }
    expect(merged).toBe(data);
    for (const range of [{ offset: 1 }, { offset: 32767, revision }, { offset: 0, maxBytes: 32769 }])
      await expect(readProjectText({ ...base, range })).rejects.toMatchObject(reject);
    await fs.writeFile(path, 'changed');
    await expect(readProjectText({ ...base, range: { offset: 1, revision } })).rejects.toMatchObject(
      reject,
    );
    await fs.writeFile(path, data + '\0');
    await expect(readProjectText({ ...base, range: { offset: 0 } })).rejects.toMatchObject(reject);
    await fs.writeFile(path, '');
    expect((await readProjectText({ ...base, range: { offset: 0 } })).range).toMatchObject({
      complete: true,
      totalBytes: 0,
      nextOffset: null,
    });
  },
);
