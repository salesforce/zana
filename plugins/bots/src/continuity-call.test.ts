import { afterEach, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { continuityCall } from './continuity-call.js';

const staged = vi.hoisted(() => ({
  ownerAuthority: undefined as string | undefined,
  ownerCheckUrl: undefined as string | undefined
}));
vi.mock('./owner-authority.js', () => staged);
afterEach(() => {
  staged.ownerAuthority = staged.ownerCheckUrl = undefined;
  vi.unstubAllGlobals();
});

const sessionId = randomUUID();
const create = (id: string | null = 'local') => {
  const call = vi.fn(async (_method: string, input: Record<string, unknown>) =>
    input.op === 'inspect' ? { installed: true, role: 'standby', projectId: 'checked' } : { ok: true }
  );
  const zcc = {
    sdk: { system: { defaultHost: async () => (id ? { id } : null) } },
    host: { experimental_client: async () => ({ call }) }
  };
  return {
    call,
    send: (input: Record<string, unknown>) => continuityCall(zcc as never, { op: 'status', sessionId, ...input })
  };
};

it('routes every desktop call only to the attested primary, overriding any supplied runtime', async () => {
  const { send, call } = create();
  expect(await send({ runtime: 'standby' })).toEqual({ ok: true });
  expect(call).toHaveBeenCalledWith(
    'continuity',
    { sessionId, op: 'status', runtime: 'controller' },
    { hostId: 'local', timeoutMs: 10000 }
  );
  const missing = create(null);
  await expect(missing.send({})).rejects.toThrow('unavailable');
  expect(missing.call).not.toHaveBeenCalled();
});

it('requires a live supervisor, matching Project and host before reads or volunteering as a standby', async () => {
  const { send, call } = create();
  staged.ownerAuthority = 'private-test-value';
  await expect(send({ op: 'read', path: 'README.md' })).rejects.toThrow('unavailable');
  staged.ownerCheckUrl = 'http://127.0.0.1:5137/turn';
  const probe = vi
    .fn()
    .mockRejectedValueOnce(Error('offline'))
    .mockResolvedValueOnce({ status: 403 })
    .mockResolvedValue({ status: 204 });
  vi.stubGlobal('fetch', probe);
  await expect(send({ op: 'beat', ready: true })).rejects.toThrow('unavailable');
  await expect(send({ op: 'read', path: 'note.txt' })).rejects.toThrow('unavailable');
  expect(call.mock.calls.every(([, input]) => input.op === 'inspect')).toBe(true);
  await send({ op: 'beat', ready: true });
  await send({ op: 'read', path: 'demo.txt' });
  expect(probe).toHaveBeenLastCalledWith(
    staged.ownerCheckUrl,
    expect.objectContaining({
      redirect: 'error',
      body: JSON.stringify({ authority: staged.ownerAuthority, projectId: 'checked', hostId: 'local' })
    })
  );
  expect(call).toHaveBeenLastCalledWith(
    'continuity',
    { op: 'read', sessionId, path: 'demo.txt', runtime: 'standby' },
    expect.objectContaining({ hostId: 'local' })
  );
  const count = probe.mock.calls.length;
  await send({ op: 'beat', ready: false });
  expect(probe).toHaveBeenCalledTimes(count);
  expect(JSON.stringify(call.mock.calls)).not.toContain(staged.ownerAuthority);
});
