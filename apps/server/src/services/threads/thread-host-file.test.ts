import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { ThreadCreateError } from '../../http/thread-create.js';
import { ProjectFsError } from '../../http/project-fs-via-host.js';

vi.mock('@zana-ai/zcc-db', () => ({
  getConversationThread: vi.fn(),
  getEnvironment: vi.fn(),
  getPrimaryHost: vi.fn(() => ({ id: 'local-host' }))
}));

import { getConversationThread, getEnvironment } from '@zana-ai/zcc-db';
import { IMAGE_READ_MAX_BYTES, imageContentType, readThreadHostFile } from './thread-host-file.js';
import type { ProductHttpContext } from '../../http/product-context.js';

describe('readThreadHostFile', () => {
  it('404s for an unknown thread', async () => {
    vi.mocked(getConversationThread).mockReturnValueOnce(null);
    await expect(readThreadHostFile({ db: {} } as ProductHttpContext, 'missing', 'README.md'))
      .rejects.toBeInstanceOf(ThreadCreateError);
  });

  it('rejects paths outside the environment root', async () => {
    vi.mocked(getConversationThread).mockReturnValueOnce({
      id: 't1',
      environmentId: 'e1',
      hostId: 'h1'
    } as never);
    vi.mocked(getEnvironment).mockReturnValueOnce({ path: '/tmp/env' } as never);
    await expect(readThreadHostFile({ db: {} } as ProductHttpContext, 't1', '../secret'))
      .rejects.toBeInstanceOf(ProjectFsError);
  });

  it('409s when the environment is not ready', async () => {
    vi.mocked(getConversationThread).mockReturnValueOnce({
      id: 't1',
      environmentId: 'e1',
      hostId: 'h1'
    } as never);
    vi.mocked(getEnvironment).mockReturnValueOnce({ path: null } as never);
    await expect(readThreadHostFile({ db: {} } as ProductHttpContext, 't1', 'README.md'))
      .rejects.toBeInstanceOf(ThreadCreateError);
  });

  it('maps host path_not_found and too_large errors', async () => {
    vi.mocked(getConversationThread).mockReturnValue({
      id: 't1',
      environmentId: 'e1',
      hostId: 'h1'
    } as never);
    vi.mocked(getEnvironment).mockReturnValue({ path: '/tmp/env' } as never);
    const missing = {
      db: {},
      verifyCheckout: vi.fn(), hostHub: {
        callHostOnlineRpc: vi.fn(async () => {
          throw { code: 'path_not_found' };
        })
      }
    } as unknown as ProductHttpContext;
    await expect(readThreadHostFile(missing, 't1', 'gone.ts')).rejects.toBeInstanceOf(ProjectFsError);
    const huge = {
      db: {},
      verifyCheckout: vi.fn(), hostHub: {
        callHostOnlineRpc: vi.fn(async () => {
          throw { code: 'too_large' };
        })
      }
    } as unknown as ProductHttpContext;
    await expect(readThreadHostFile(huge, 't1', 'big.bin')).rejects.toBeInstanceOf(ProjectFsError);
  });

  it('reads a confined file through the host', async () => {
    vi.mocked(getConversationThread).mockReturnValueOnce({
      id: 't1',
      environmentId: 'e1',
      hostId: 'h1'
    } as never);
    vi.mocked(getEnvironment).mockReturnValueOnce({ path: '/tmp/env' } as never);
    const ctx = {
      db: {},
      verifyCheckout: vi.fn(), hostHub: {
        callHostOnlineRpc: vi.fn(async () => ({ content: '<svg />', encoding: 'utf8' }))
      }
    } as unknown as ProductHttpContext;
    const file = await readThreadHostFile(ctx, 't1', 'logo.svg');
    expect(file.relPath).toBe('logo.svg');
    expect(file.contentType).toBe('image/svg+xml');
    expect(file.encoding).toBe('utf8');
    expect(file.content).toContain('svg');
  });

  it('passes through host base64 encoding for raster images', async () => {
    vi.mocked(getConversationThread).mockReturnValueOnce({
      id: 't1',
      environmentId: 'e1',
      hostId: 'h1'
    } as never);
    vi.mocked(getEnvironment).mockReturnValueOnce({ path: '/tmp/env' } as never);
    const ctx = {
      db: {},
      verifyCheckout: vi.fn(), hostHub: {
        callHostOnlineRpc: vi.fn(async () => ({ content: 'iVBORw0KGgo=', encoding: 'base64' }))
      }
    } as unknown as ProductHttpContext;
    const file = await readThreadHostFile(ctx, 't1', 'shot.png');
    expect(file.contentType).toBe('image/png');
    expect(file.encoding).toBe('base64');
    expect(file.content).toBe('iVBORw0KGgo=');
  });

  it('preserves base64 PDF bytes and identifies their content type', async () => {
    vi.mocked(getConversationThread).mockReturnValueOnce({ environmentId: 'e1', hostId: 'h1' } as never);
    vi.mocked(getEnvironment).mockReturnValueOnce({ path: '/tmp/env' } as never);
    const bytes = Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.from([255, 128, 0])]);
    const ctx = { db: {}, verifyCheckout: vi.fn(), hostHub: { callHostOnlineRpc: vi.fn(async () => ({ content: bytes.toString('base64'), encoding: 'base64' })) } } as unknown as ProductHttpContext;
    expect(await readThreadHostFile(ctx, 't1', 'report.PDF')).toMatchObject({
      content: bytes.toString('base64'), encoding: 'base64', contentType: 'application/pdf'
    });
  });
});

describe('CLI session workspace previews', () => {
  const read = vi.fn();
  const resolveHostId = vi.fn();
  const projects = vi.fn();
  const ctx = {
    db: {}, dataDir: '/data', toProjects: projects,
    verifyCheckout: vi.fn(), hostHub: { resolveHostId, callHostOnlineRpc: read }
  } as unknown as ProductHttpContext;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getConversationThread).mockReturnValue(null);
    projects.mockReturnValue([{ id: 'p1', path: '/project', hostId: 'project-host' }]);
    resolveHostId.mockReturnValue('project-host');
    read.mockResolvedValue({ content: '# Preview', encoding: 'utf8' });
  });

  it.each(['.zcc/report.md', '/project/.zcc/report.md'])('reads %s from the registered project host', async (path) => {
    expect(await readThreadHostFile(ctx, 'cli-session', path, 'p1')).toMatchObject({
      path, relPath: '.zcc/report.md', content: '# Preview', encoding: 'utf8'
    });
    expect(resolveHostId).toHaveBeenCalledWith('project-host');
    expect(read).toHaveBeenCalledWith({
      hostId: 'project-host', command: { type: 'host.read_file', root: '/project', relPath: '.zcc/report.md' }
    });
  });

  it('resolves the primary host for a local project and preserves image encoding', async () => {
    projects.mockReturnValue([{ id: 'p1', path: '/project' }]);
    read.mockResolvedValue({ content: 'iVBORw0KGgo=', encoding: 'base64' });
    expect(await readThreadHostFile(ctx, 'cli-session', 'image.png', 'p1')).toMatchObject({
      encoding: 'base64', contentType: 'image/png'
    });
    expect(resolveHostId).toHaveBeenCalledWith(undefined);
  });

  it.each([undefined, 'missing'])('rejects an unregistered project scope %s', async (projectId) => {
    await expect(readThreadHostFile(ctx, 'cli-session', 'report.md', projectId))
      .rejects.toMatchObject({ status: 404, code: 'unknown-thread' });
    expect(read).not.toHaveBeenCalled();
  });

  it.each([{ path: '' }, { path: 'relative' }, { path: '/project', remote: { host: 'ssh-host' } }])(
    'rejects an unavailable project root %j', async (project) => {
      projects.mockReturnValue([{ id: 'p1', ...project }]);
      await expect(readThreadHostFile(ctx, 'cli-session', 'report.md', 'p1'))
        .rejects.toMatchObject({ status: 404 });
      expect(read).not.toHaveBeenCalled();
    }
  );

  it.each(['../secret', '/other/secret', '/project-other/secret', '/project'])('rejects path escape %s', async (path) => {
    await expect(readThreadHostFile(ctx, 'cli-session', path, 'p1'))
      .rejects.toMatchObject({ status: 403, code: 'path-escape' });
    expect(read).not.toHaveBeenCalled();
  });

  it('keeps real conversations scoped to their environment regardless of the supplied project', async () => {
    vi.mocked(getConversationThread).mockReturnValue({ environmentId: 'e1', hostId: 'thread-host' } as never);
    vi.mocked(getEnvironment).mockReturnValue({ path: '/checkout' } as never);
    await readThreadHostFile(ctx, 't1', 'report.md', 'p1');
    expect(projects).not.toHaveBeenCalled();
    expect(resolveHostId).not.toHaveBeenCalled();
    expect(read).toHaveBeenCalledWith({
      hostId: 'thread-host', command: { type: 'host.read_file', root: '/checkout', relPath: 'report.md' }
    });
    await expect(readThreadHostFile(ctx, 't1', '/project/report.md', 'p1'))
      .rejects.toMatchObject({ status: 403 });
    vi.mocked(getEnvironment).mockReturnValue(null);
    await expect(readThreadHostFile(ctx, 't1', 'report.md', 'p1'))
      .rejects.toMatchObject({ status: 409, code: 'environment_not_ready' });
  });

  it.each([['path_not_found', 404], ['too_large', 413]])('preserves %s failures', async (code, status) => {
    read.mockRejectedValue({ code });
    await expect(readThreadHostFile(ctx, 'cli-session', 'report.md', 'p1'))
      .rejects.toMatchObject({ status });
  });

  it('includes the authorized checkout and relative path when a workspace file is missing', async () => {
    read.mockRejectedValue({ code: 'path_not_found' });
    await expect(readThreadHostFile(ctx, 'cli-session', 'output/report.md', 'p1'))
      .rejects.toMatchObject({ message: expect.stringContaining('/project/output/report.md') });
  });

  it('preserves host availability errors', async () => {
    const error = new Error('host is offline');
    resolveHostId.mockImplementationOnce(() => { throw error; });
    await expect(readThreadHostFile(ctx, 'cli-session', 'report.md', 'p1')).rejects.toBe(error);
    expect(read).not.toHaveBeenCalled();
  });
});

describe.each(['attachments', 'artifacts', 'thread-storage'] as const)('%s previews', (kind) => {
  it.each([['photo.bmp', 'image/bmp'], ['photo.AVIF', 'image/avif']])('recognizes the accepted %s image format', (path, mime) => {
    expect(imageContentType(path)).toBe(mime);
  });
  let dataDir: string;
  let root: string;
  let ctx: ProductHttpContext;
  const hostRead = vi.fn(async () => ({ content: 'checkout file', encoding: 'utf8' }));

  beforeEach(async () => {
    dataDir = await mkdtemp(join(tmpdir(), 'thread-local-preview-'));
    root = kind === 'artifacts' ? join(dataDir, kind) : join(dataDir, kind, kind === 'attachments' ? 'p1' : 't1');
    await mkdir(root, { recursive: true });
    vi.mocked(getConversationThread).mockReturnValue({
      id: 't1', projectId: 'p1', environmentId: 'e1', hostId: 'remote-host'
    } as never);
    vi.mocked(getEnvironment).mockReturnValue({ path: '/remote/checkout' } as never);
    hostRead.mockClear();
    ctx = { db: {}, dataDir, verifyCheckout: vi.fn(), hostHub: { callHostOnlineRpc: hostRead } } as unknown as ProductHttpContext;
  });

  afterEach(async () => {
    await rm(dataDir, { recursive: true, force: true });
  });

  it('reads a local image even when the remote environment is unavailable', async () => {
    const path = join(root, 'pasted.png');
    const bytes = Buffer.from([137, 80, 78, 71, 0, 255]);
    await writeFile(path, bytes);
    vi.mocked(getEnvironment).mockReturnValue(null);
    expect(await readThreadHostFile(ctx, 't1', path)).toEqual({
      path, relPath: 'pasted.png', content: bytes.toString('base64'),
      encoding: 'base64', contentType: 'image/png'
    });
    expect(hostRead).not.toHaveBeenCalled();
  });

  it('reads local text but keeps relative paths scoped to the host checkout', async () => {
    const path = join(root, 'notes.txt');
    await writeFile(path, 'Uploaded notes');
    expect(await readThreadHostFile(ctx, 't1', path)).toMatchObject({
      content: 'Uploaded notes', encoding: 'utf8', contentType: null
    });
    expect(await readThreadHostFile(ctx, 't1', 'notes.txt')).toMatchObject({ content: 'checkout file' });
    expect(hostRead).toHaveBeenCalledWith({
      hostId: 'remote-host', command: { type: 'host.read_file', root: '/remote/checkout', relPath: 'notes.txt' }
    });
  });

  it('reads local PDF bytes without decoding them as text', async () => {
    const path = join(root, 'report.PDF');
    const bytes = Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.from([255, 128, 0])]);
    await writeFile(path, bytes);
    const file = await readThreadHostFile(ctx, 't1', path);
    expect(file).toMatchObject({ encoding: 'base64', contentType: 'application/pdf' });
    expect(Buffer.from(file.content, 'base64')).toEqual(bytes);
    expect(hostRead).not.toHaveBeenCalled();
  });

  it('rejects another project, sibling-prefix paths and traversal outside the local root', async () => {
    for (const candidate of [
      join(dataDir, 'attachments', 'p2', 'private.png'),
      join(dataDir, 'attachments', 'p1-other', 'private.png'),
      join(dataDir, 'artifacts-other', 'private.png'),
      join(dataDir, 'thread-storage', 't2', 'private.png'),
      join(dataDir, 'thread-storage', 't1-other', 'private.png'),
      join(dataDir, 'config.json'),
      `${root}/../../secret.png`,
      root
    ]) {
      await expect(readThreadHostFile(ctx, 't1', candidate)).rejects.toMatchObject({ status: 403 });
    }
    expect(hostRead).not.toHaveBeenCalled();
  });

  it('rejects symlink escapes, missing files and directories', async () => {
    const outside = join(dataDir, 'private.png');
    await writeFile(outside, 'secret');
    await symlink(outside, join(root, 'escape.png'));
    await mkdir(join(root, 'directory'));
    for (const name of ['escape.png', 'missing.png', 'directory']) {
      await expect(readThreadHostFile(ctx, 't1', join(root, name))).rejects.toMatchObject({ status: 404 });
    }
    expect(hostRead).not.toHaveBeenCalled();
  });

  it.each([['huge.png', IMAGE_READ_MAX_BYTES], ['huge.txt', 2_000_000], ['huge.pdf', 2_000_000]])(
    'bounds %s reads', async (name, cap) => {
      const path = join(root, name);
      await writeFile(path, Buffer.alloc(cap + 1));
      await expect(readThreadHostFile(ctx, 't1', path)).rejects.toMatchObject({ status: 413 });
    }
  );

  it('allows an image at the exact read cap', async () => {
    expect(IMAGE_READ_MAX_BYTES).toBe(35 * 1024 * 1024);
    const path = join(root, 'limit.png');
    await writeFile(path, Buffer.alloc(IMAGE_READ_MAX_BYTES));
    const file = await readThreadHostFile(ctx, 't1', path);
    expect(Buffer.from(file.content, 'base64')).toHaveLength(IMAGE_READ_MAX_BYTES);
  });

  if (kind === 'artifacts') {
    it('reads generated images for registered CLI sessions outside the project', async () => {
      const path = join(root, 'data-org-test-20261027', 'B-quote-method-desktop.png');
      await mkdir(join(root, 'data-org-test-20261027'));
      await writeFile(path, Buffer.from([137, 80, 78, 71, 255]));
      vi.mocked(getConversationThread).mockReturnValue(null);
      ctx.toProjects = () => [{ id: 'p1', path: '/project' }] as never;
      expect(await readThreadHostFile(ctx, 'cli-session', path, 'p1')).toMatchObject({
        path, relPath: 'data-org-test-20261027/B-quote-method-desktop.png',
        encoding: 'base64', contentType: 'image/png'
      });
      expect(hostRead).not.toHaveBeenCalled();
    });

    it('keeps artifact access behind thread or project registration', async () => {
      const path = join(root, 'shot.png');
      await writeFile(path, 'image');
      vi.mocked(getConversationThread).mockReturnValue(null);
      ctx.toProjects = () => [];
      await expect(readThreadHostFile(ctx, 'unknown', path, 'missing'))
        .rejects.toMatchObject({ status: 404, code: 'unknown-thread' });
      expect(hostRead).not.toHaveBeenCalled();
    });

    it('reads artifacts for a registered conversation without a project or environment', async () => {
      const path = join(root, 'shot.png');
      await writeFile(path, Buffer.from([137, 80, 78, 71]));
      vi.mocked(getConversationThread).mockReturnValue({ id: 't1' } as never);
      expect(await readThreadHostFile(ctx, 't1', path)).toMatchObject({
        encoding: 'base64', contentType: 'image/png'
      });
      expect(hostRead).not.toHaveBeenCalled();
    });
  }
});

describe('trusted folder previews', () => {
  let dataDir: string;
  let trusted: string;
  let ctx: ProductHttpContext;
  const hostRead = vi.fn(async () => ({ content: 'checkout file', encoding: 'utf8' }));
  const folders = (list: string[]) => {
    (ctx as unknown as { config: unknown }).config = { getConfig: () => ({ trustedPreviewFolders: list }) };
  };

  beforeEach(async () => {
    dataDir = await realpath(await mkdtemp(join(tmpdir(), 'thread-trusted-data-')));
    trusted = await realpath(await mkdtemp(join(tmpdir(), 'thread-trusted-')));
    vi.mocked(getConversationThread).mockReturnValue({ id: 't1', projectId: 'p1', environmentId: 'e1', hostId: 'local-host' } as never);
    vi.mocked(getEnvironment).mockReturnValue({ path: '/checkout' } as never);
    hostRead.mockClear();
    ctx = { db: {}, dataDir, verifyCheckout: vi.fn(), hostHub: { callHostOnlineRpc: hostRead }, toProjects: () => [{ id: 'p1', path: '/project' }] } as unknown as ProductHttpContext;
    folders([trusted]);
  });
  afterEach(async () => {
    await rm(dataDir, { recursive: true, force: true });
    await rm(trusted, { recursive: true, force: true });
  });

  it('reads text, images and PDFs from a trusted folder for a local thread', async () => {
    await writeFile(join(trusted, 'a.md'), 'notes');
    await writeFile(join(trusted, 'i.png'), Buffer.from([137, 80]));
    await writeFile(join(trusted, 'd.pdf'), Buffer.from('%PDF'));
    expect(await readThreadHostFile(ctx, 't1', join(trusted, 'a.md'))).toMatchObject({ content: 'notes', relPath: 'a.md', encoding: 'utf8' });
    expect(await readThreadHostFile(ctx, 't1', join(trusted, 'i.png'))).toMatchObject({ contentType: 'image/png', encoding: 'base64' });
    expect(await readThreadHostFile(ctx, 't1', join(trusted, 'd.pdf'))).toMatchObject({ contentType: 'application/pdf' });
    expect(hostRead).not.toHaveBeenCalled();
  });

  it('reads for a local registered CLI project owner', async () => {
    await writeFile(join(trusted, 'a.md'), 'notes');
    vi.mocked(getConversationThread).mockReturnValue(null);
    (ctx as unknown as { toProjects: () => unknown }).toProjects = () => [{ id: 'p1', path: '/project' }];
    expect(await readThreadHostFile(ctx, 'cli', join(trusted, 'a.md'), 'p1')).toMatchObject({ content: 'notes' });
  });

  it('enforces size caps', async () => {
    await writeFile(join(trusted, 'big.txt'), Buffer.alloc(2_000_001));
    await expect(readThreadHostFile(ctx, 't1', join(trusted, 'big.txt'))).rejects.toMatchObject({ status: 413 });
  });

  it('404s for missing files, directories and symlinks that escape the folder', async () => {
    const secret = join(dataDir, 'secret.txt');
    await writeFile(secret, 's');
    await symlink(secret, join(trusted, 'leak.txt'));
    await mkdir(join(trusted, 'dir'));
    for (const name of ['gone.txt', 'dir', 'leak.txt']) {
      await expect(readThreadHostFile(ctx, 't1', join(trusted, name))).rejects.toMatchObject({ status: 404 });
    }
    expect(hostRead).not.toHaveBeenCalled();
  });

  it('does not use trusted folders for remote threads, unconfigured state, or outside paths', async () => {
    await writeFile(join(trusted, 'a.md'), 'notes');
    vi.mocked(getConversationThread).mockReturnValue({ id: 't1', projectId: 'p1', environmentId: 'e1', hostId: 'remote-host' } as never);
    await expect(readThreadHostFile(ctx, 't1', join(trusted, 'a.md'))).rejects.toMatchObject({ status: 403 });
    vi.mocked(getConversationThread).mockReturnValue({ id: 't1', projectId: 'p1', environmentId: 'e1', hostId: 'local-host' } as never);
    folders([]);
    await expect(readThreadHostFile(ctx, 't1', join(trusted, 'a.md'))).rejects.toMatchObject({ status: 403 });
    folders([trusted]);
    (ctx as unknown as { toProjects: () => unknown }).toProjects = () => [{ id: 'p1', path: '/project', remote: { host: 'ssh' } }];
    await expect(readThreadHostFile(ctx, 't1', join(trusted, 'a.md'))).rejects.toMatchObject({ status: 403 });
    (ctx as unknown as { toProjects: () => unknown }).toProjects = () => [];
    await expect(readThreadHostFile(ctx, 't1', join(trusted, 'a.md'))).rejects.toMatchObject({ status: 403 });
    (ctx as unknown as { toProjects: () => unknown }).toProjects = () => [{ id: 'p1', path: '/project' }];
    await expect(readThreadHostFile(ctx, 't1', join(dataDir, 'secret.txt'))).rejects.toMatchObject({ status: 403 });
    await expect(readThreadHostFile(ctx, 't1', `${trusted}-evil/a.md`)).rejects.toMatchObject({ status: 403 });
    expect(hostRead).not.toHaveBeenCalled();
  });
});
