import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { HostHarnessTransferCommandSchema } from '@zana-ai/zcc-contracts/host-rpc';
import { publishFile, serializeDestination } from './reviewed-edit.js';

type Transfer = { binding: string; data: Buffer; offset: number; timer: ReturnType<typeof setTimeout> };
const sessions = new Map<string, Transfer>();
function clear(id: string) {
  const previous = sessions.get(id);
  if (previous) {
    clearTimeout(previous.timer);
    sessions.delete(id);
    previous.data.fill(0);
  }
}
export async function transferAttachment(raw: unknown) {
  const { root, transferId, path, bytes, sha256, chunk, offset, operation } =
    HostHarnessTransferCommandSchema.parse(raw);
  const binding = JSON.stringify([root, path, bytes, sha256]);
  let state = sessions.get(transferId);
  if (state && state.binding !== binding) throw Error('Transfer changed');
  if (operation === 'cancel') {
    clear(transferId);
    return { bytes: 0, complete: false };
  }
  if (!state) {
    if (sessions.size >= 4 || offset !== 0 || operation !== 'append') throw Error('Transfer unavailable');
    const timer = setTimeout(() => clear(transferId), 60000);
    timer.unref();
    state = { binding, data: Buffer.alloc(bytes), offset: 0, timer };
    sessions.set(transferId, state);
  }
  try {
    if (state.offset !== offset) throw Error('Transfer order changed');
    if (operation === 'append') {
      const piece = Buffer.from(chunk, 'base64');
      if (
        piece.toString('base64') !== chunk ||
        piece.length > 65536 ||
        piece.length + offset > bytes ||
        (!piece.length && bytes)
      )
        throw Error('Invalid attachment bytes');
      state.offset += piece.copy(state.data, offset);
      return { bytes: state.offset, complete: false };
    }
    if (chunk || offset !== bytes || createHash('sha256').update(state.data).digest('hex') !== sha256)
      throw Error('Incomplete attachment');
    const data = state.data;
    clearTimeout(state.timer);
    sessions.delete(transferId);
    try {
      await serializeDestination(join(root, path), () => publishFile(root, path, data));
    } finally {
      data.fill(0);
    }
    return { bytes, complete: true };
  } catch (error) {
    clear(transferId);
    throw error;
  }
}
