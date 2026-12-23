import { afterEach, expect, it, vi } from 'vitest';
import { checkOwnerTurn } from './owner-check.js';
import { MachineOfflineError } from './execution-target.js';
import { newBot } from './model.js';
import { keyHash, provisionReplica } from './owner-state.js';

const url = 'http://127.0.0.1:32105/turn';
const bot = provisionReplica(
  { name: 'Build bot', revision: 1, routines: [] },
  undefined,
  { generation: '1', ownerId: 'owner', linkHash: keyHash('sample') },
  { projectId: 'p', hostId: 'remote', botInstanceId: 'sample' },
  1
);
afterEach(() => vi.unstubAllGlobals());

it('only authorizes an active service with an exact loopback grant and no redirects', async () => {
  const fetch = vi.fn(async () => new Response(null, { status: 204 }));
  vi.stubGlobal('fetch', fetch);
  await checkOwnerTurn(newBot({ name: 'Local', projectId: 'p' }, 'local', 1));
  for (const target of [undefined, 'http://localhost:2000/turn', 'http://127.0.0.1:2022/unexpected']) {
    await expect(checkOwnerTurn(bot, target, 'key')).rejects.toBeInstanceOf(MachineOfflineError);
  }
  await expect(checkOwnerTurn({ ...bot, resident: { ...bot.resident!, active: false } }, url, 'key')).rejects.toThrow(
    'remote service'
  );
  expect(fetch).not.toHaveBeenCalled();
  await checkOwnerTurn(bot, url, 'key');
  expect(fetch).toHaveBeenCalledExactlyOnceWith(
    url,
    expect.objectContaining({
      method: 'POST',
      redirect: 'error',
      body: JSON.stringify({ authority: 'key', projectId: 'p', hostId: 'remote' })
    })
  );
  fetch.mockResolvedValueOnce(new Response(null, { status: 403 }));
  await expect(checkOwnerTurn(bot, url, 'key')).rejects.toBeInstanceOf(MachineOfflineError);
  fetch.mockRejectedValueOnce(new Error('unavailable'));
  await expect(checkOwnerTurn(bot, url, 'key')).rejects.toBeInstanceOf(MachineOfflineError);
});
