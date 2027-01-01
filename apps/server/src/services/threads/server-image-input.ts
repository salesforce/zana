import { prepareImage } from './server-image-derivative.js';
import { constants } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import type { PromptInput } from '@zana-ai/zcc-domain/thread-runtime';
import type { ProductHttpContext } from '../../http/product-context.js';
import { ThreadCreateError } from '../../http/thread-create.js';
import { resolveStoredAttachmentPath } from '../projects/attachments.js';
import { getThreadProvider } from './thread-provider-catalog.js';

const limit = 4 * 1024 * 1024;
export const uploadName = /^[a-zA-Z0-9_.-]+-\d{13}-[a-z0-9]{1,6}(?:\.[a-zA-Z0-9_-]+)?$/u;
const invalid = () =>
  new ThreadCreateError(
    400,
    'invalid-input',
    'Attach up to four uploaded PNG, JPEG or WebP images from this Project, 4 MiB total.',
  );

export function serverImagesEnabled(ctx: ProductHttpContext, providerId: string): boolean {
  const provider = getThreadProvider(providerId);
  return (
    provider?.placement === 'server' &&
    !provider.unavailableReason &&
    ctx.plugins?.getSettings?.(provider.pluginId)?.values?.allowImageInput === true
  );
}

export function serverTransfersEnabled(ctx: ProductHttpContext, id: string) {
  const provider = getThreadProvider(id);
  return (
    provider?.placement === 'server' &&
    ctx.plugins?.getSettings?.(provider.pluginId)?.values.allowTransfers === true
  );
}
export function assertServerInput(input: readonly PromptInput[], files = false) {
  let count = 0;
  for (const part of input) {
    if (part.type === 'text') continue;
    if (
      (part.type !== 'localImage' && !(files && part.type === 'localFile')) ||
      ++count > 4 ||
      part.path.length > 255 ||
      !uploadName.test(part.path)
    )
      throw invalid();
  }
}

function mime(bytes: Buffer): string {
  if (bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) return 'image/png';
  if (bytes.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex'))) return 'image/jpeg';
  if (bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP')
    return 'image/webp';
  throw invalid();
}

// Only the server's own upload directory is eligible. Validate the opened
// file's identity and bound the read even if its size changes after opening.
export async function readUpload(
  root: string,
  projectId: string,
  name: string,
  remaining: number,
  allowEmpty = false,
) {
  const path = resolveStoredAttachmentPath(root, projectId, name);
  const info = await lstat(path);
  if (
    !info.isFile() ||
    info.nlink !== 1 ||
    (!allowEmpty && info.size <= 0) ||
    info.size > remaining ||
    (await realpath(path)) !== path
  ) {
    throw invalid();
  }
  const file = await open(
    path,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
  );
  try {
    const actual = await file.stat();
    if (
      !actual.isFile() ||
      actual.dev !== info.dev ||
      actual.ino !== info.ino ||
      actual.nlink !== 1 ||
      actual.size !== info.size ||
      (await realpath(path)) !== path
    )
      throw invalid();
    const bytes = Buffer.alloc(info.size + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset !== info.size) throw invalid();
    return bytes.subarray(0, offset);
  } finally {
    await file.close();
  }
}

export async function inlineServerImages(
  ctx: ProductHttpContext,
  projectId: string,
  providerId: string,
  input: readonly PromptInput[],
  modelSupportsImages: boolean,
): Promise<readonly PromptInput[]> {
  assertServerInput(input, serverTransfersEnabled(ctx, providerId));
  if (input.every((part) => part.type === 'text')) return input;
  if (
    input.some((p) => p.type === 'localImage') &&
    (!modelSupportsImages || !serverImagesEnabled(ctx, providerId))
  ) {
    throw new ThreadCreateError(
      400,
      'invalid-input',
      'Enable image input in the provider settings and choose a model that accepts images.',
    );
  }
  if (
    !/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]{0,254}$/u.test(projectId) ||
    !ctx.toProjects().some((p) => p.id === projectId)
  )
    throw invalid();
  try {
    const root = await realpath(ctx.dataDir);
    const directory = join(root, 'attachments', projectId);
    if ((await realpath(directory)) !== directory) throw invalid();
    let remaining = limit;
    const result: PromptInput[] = [];
    for (const part of input) {
      if (part.type === 'localFile') {
        if (part.hostId || (part.sourceProjectId && part.sourceProjectId !== projectId)) throw invalid();
        const uploaded = await readUpload(root, projectId, part.path, remaining, true);
        remaining -= uploaded.length;
        result.push({
          type: 'text',
          text:
            'A Project file is attached (' +
            uploaded.length +
            ' bytes). Use project_attachment with action list to inspect available uploads. The file contents have not been read by the model.',
          mentions: [],
        });
        continue;
      }
      if (part.type !== 'localImage') {
        result.push(part);
        continue;
      }
      if (part.hostId || (part.sourceProjectId && part.sourceProjectId !== projectId)) throw invalid();
      const original = await readUpload(root, projectId, part.path, 12 * 1024 * 1024);
      const { bytes } = await prepareImage(original, remaining);
      remaining -= bytes.length;
      result.push({
        type: 'image',
        url: `data:${mime(bytes)};base64,${bytes.toString('base64')}`,
        ...(part.visibility && { visibility: part.visibility }),
      });
    }
    return result;
  } catch {
    throw invalid();
  }
}
