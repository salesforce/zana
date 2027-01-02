import { mkdtempSync, writeFileSync, symlinkSync, mkdirSync, rmSync, linkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { PromptInput } from '@zana-ai/zcc-domain/thread-runtime';
import type { ProductHttpContext } from '../../http/product-context.js';
import { registerThreadProvider } from './thread-provider-catalog.js';
import { inlineServerImages } from './server-image-input.js';
import { storeAttachment } from '../projects/attachments.js';

const png = Buffer.from('89504e470d0a1a0a', 'hex');
const uploaded = 'sample-1734567890123-abc123.png';
const photo = { type: 'localImage' as const, path: uploaded };
const text = { type: 'text' as const, text: 'Inspect this', mentions: [] };
let root: string;
let dir: string;
let ctx: ProductHttpContext;
let unregister: () => void;
let enabled: boolean;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'zana-harness-image-'));
  dir = join(root, 'attachments', 'project');
  mkdirSync(dir, { recursive: true });
  enabled = true;
  ctx = {
    dataDir: root,
    toProjects: () => [{ id: 'project' }],
    plugins: { getSettings: () => ({ values: { allowImageInput: enabled } }) },
  } as unknown as ProductHttpContext;
  unregister = registerThreadProvider(
    'test-image',
    {
      id: 'test-images',
      displayName: 'Images',
      capabilities: { fork: 'none', supportsServiceTier: false, permissionModes: ['full'] },
    },
    undefined,
    undefined,
    { id: 'test-images', environment: [] },
  ).unregister;
});
afterEach(() => {
  unregister();
  rmSync(root, { recursive: true, force: true });
});
const convert = (values: PromptInput[], supported = true, project = 'project') =>
  inlineServerImages(ctx, project, 'test-images', values, supported);

describe('authorized server-uploaded images', () => {
  it.each(['png', 'jpeg', 'webp'] as const)(
    'reads validated %s images and infers MIME from bytes',
    async (format) => {
      const { default: sharp } = await import('sharp');
      const bytes = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#dfd' } })
        .toFormat(format)
        .toBuffer();
      const type = 'image/' + format;
      const attachment = await storeAttachment(root, 'project', {
        name: 'sample.png',
        type: 'image/png',
        size: bytes.length,
        arrayBuffer: async () => new Uint8Array(bytes).buffer,
      });
      const image = { ...photo, path: attachment.path, mimeType: 'image/svg+xml', sizeBytes: 9999 };
      const expected = { type: 'image', url: 'data:' + type + ';base64,' + bytes.toString('base64') };
      expect(await convert([image, text, { ...image, visibility: 'agent-only' }])).toEqual([
        expected,
        text,
        { ...expected, visibility: 'agent-only' },
      ]);
      expect(await convert([image])).toEqual([expected]);
    },
  );
  it('leaves plain text alone and requires both an opted-in provider and a model that accepts images', async () => {
    writeFileSync(join(dir, uploaded), png);
    await expect(convert([photo], false)).rejects.toMatchObject({ code: 'invalid-input' });
    enabled = false;
    await expect(convert([photo])).rejects.toThrow(/Enable image/);
    expect(await convert([text], false)).toEqual([text]);
  });
  it('rejects raw payloads, remote URLs, absolute or nested paths, other projects, unknown files and spoofed content', async () => {
    for (const part of [
      { type: 'image', url: 'https://example.test/test.jpg' },
      { type: 'image', url: 'data:image/png;base64,test' },
      { type: 'localFile', path: uploaded },
      { ...photo, path: join(dir, uploaded) },
      { ...photo, path: './' + uploaded },
      { ...photo, path: '../' + uploaded },
      { ...photo, path: 'folder/' + uploaded },
      { ...photo, path: 'test.png' },
      { ...photo, sourceProjectId: 'another' },
      { ...photo, hostId: 'foreign' },
      photo,
    ] as PromptInput[])
      await expect(convert([part])).rejects.toMatchObject({ code: 'invalid-input' });
    writeFileSync(join(dir, uploaded), '<svg/>');
    await expect(convert([photo])).rejects.toMatchObject({ code: 'invalid-input' });
    for (const id of ['other', '../project'])
      await expect(convert([photo], true, id)).rejects.toMatchObject({ code: 'invalid-input' });
  });
  it('rejects symlinks, hard links and a replaced project directory', async () => {
    const outside = join(root, 'outside');
    mkdirSync(outside);
    const source = join(outside, uploaded);
    writeFileSync(source, png);
    const path = join(dir, uploaded);
    linkSync(source, path);
    await expect(convert([photo])).rejects.toThrow();
    rmSync(path);
    if (process.platform === 'win32') return;
    symlinkSync(source, path);
    await expect(convert([photo])).rejects.toThrow();
    rmSync(dir, { recursive: true });
    symlinkSync(outside, dir);
    await expect(convert([photo])).rejects.toThrow();
  });
  it('enforces aggregate size and number limits without trusting caller sizes', async () => {
    writeFileSync(join(dir, uploaded), Buffer.concat([png, Buffer.alloc(2 * 1024 * 1024)]));
    await expect(convert([photo, photo])).rejects.toMatchObject({ code: 'invalid-input' });
    const image = await (
      await import('sharp')
    )
      .default({ create: { width: 3, height: 3, channels: 3, background: '#abc' } })
      .png()
      .toBuffer();
    writeFileSync(join(dir, uploaded), image);
    expect(await convert(Array(4).fill(photo))).toHaveLength(4);
    await expect(convert(Array(5).fill(photo))).rejects.toMatchObject({ code: 'invalid-input' });
  });
});

it('admits uploaded files only under transfer consent and never sends their bytes to the model', async () => {
  const part = { type: 'localFile' as const, path: 'fixture-1734567890123-abc123.txt' };
  writeFileSync(join(dir, part.path), 'private data');
  await expect(inlineServerImages(ctx, 'project', 'test-images', [part], false)).rejects.toThrow();
  ctx.plugins = {
    getSettings: () => ({ values: { allowTransfers: true } }),
  } as unknown as ProductHttpContext['plugins'];
  const items = await inlineServerImages(ctx, 'project', 'test-images', [part], false);
  expect(JSON.stringify(items)).toContain('12 bytes');
  expect(JSON.stringify(items)).not.toContain('private data');
  await expect(
    inlineServerImages(ctx, 'project', 'test-images', [{ ...part, sourceProjectId: 'other' }], false),
  ).rejects.toThrow();
});

it('bounds image work and preserves identical derived bytes for the model and the timeline', async () => {
  const { prepareImage, saveDerivative } = await import('./server-image-derivative.js');
  const { realpathSync, readFileSync } = await import('node:fs');
  const sharp = (await import('sharp')).default;
  const original = await sharp({
    create: { width: 3000, height: 10, channels: 4, background: { r: 1, g: 2, b: 3, alpha: 0.3 } },
  })
    .png()
    .toBuffer();
  writeFileSync(join(dir, uploaded), original);
  const picture = await prepareImage(original, 1024 * 1024);
  expect(picture).toMatchObject({ resized: true, width: 2048, format: 'png' });
  expect((await sharp(picture.bytes).metadata()).hasAlpha).toBe(true);
  const url = await saveDerivative(realpathSync(root), 'project', picture);
  expect(await saveDerivative(realpathSync(root), 'project', picture)).toBe(url);
  const name = new URL(url, 'https://local.invalid').searchParams.get('path')!;
  expect(readFileSync(join(dir, name))).toEqual(picture.bytes);
  const [toModel] = await convert([photo]);
  expect(toModel).toMatchObject({
    type: 'image',
    url: 'data:image/png;base64,' + picture.bytes.toString('base64'),
  });
  expect(readFileSync(join(dir, uploaded))).toEqual(original);
  await expect(prepareImage(Buffer.from('bad'), 1024)).rejects.toThrow();
  await expect(prepareImage(original, 0)).rejects.toThrow();
  await expect(prepareImage(original, 2048, AbortSignal.abort())).rejects.toThrow();
  await expect(prepareImage(original, 1)).rejects.toThrow();
});

it('applies EXIF orientation to a JPEG on a bounded worker', async () => {
  const { prepareImage } = await import('./server-image-derivative.js');
  const sharp = (await import('sharp')).default;
  const jpeg = await sharp({ create: { width: 32, height: 16, channels: 3, background: '#932' } })
    .withMetadata({ orientation: 6 })
    .jpeg()
    .toBuffer();
  const output = await prepareImage(jpeg, 1048576);
  expect(output).toMatchObject({ resized: true, width: 16, height: 32, format: 'jpeg' });
  expect((await sharp(output.bytes).metadata()).orientation).toBeUndefined();
});
