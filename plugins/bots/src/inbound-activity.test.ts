import { expect, it, vi } from 'vitest';
import { inboundSources } from './inbound-activity.js';
function fixture() {
  const bot = { id: 'a', instanceId: 'one', projectId: 'p', isHelper: false };
  const dest = { instanceId: 'one', projectId: 'p' };
  const method = vi.fn(),
    inboundActivity = vi.fn(async () => ({ rows: [] }));
  const has = vi.fn(async () => true);
  const register = inboundSources(
    { pluginId: 'bots', services: { use: () => ({ inboundActivity }), has }, rpc: { method } } as any,
    { store: { snapshot: () => [bot] } } as any,
  );
  return { bot, register, dest, has, inboundActivity, read: method.mock.calls[0][1] };
}
it('uses a server-owned destination, rejecting forged scope and unregistered providers', async () => {
  const f = fixture();
  expect(await f.read({ bot: 'a' })).toBeNull();
  for (const id of ['bad/id', 'bots', '']) expect(() => f.register(id, f.dest)).toThrow();
  expect(() => f.register('provider', { ...f.dest, projectId: 'foreign' })).toThrow();
  f.register('provider', f.dest);
  expect(() => f.register('other', f.dest)).toThrow();
  expect(await f.read({ bot: 'a', cached: true, hostId: 'wrong', instanceId: 'foreign' })).toEqual({
    rows: [],
  });
  expect(f.inboundActivity).toHaveBeenCalledWith(f.dest, true);
  f.has.mockResolvedValueOnce(false);
  expect(await f.read({ bot: 'a' })).toBeNull();
  f.bot.isHelper = true;
  expect(await f.read({ bot: 'a' })).toBeNull();
  expect(() => f.register('provider', f.dest)).toThrow();
});
it('drops a late page after deletion or registration expiry', async () => {
  vi.useFakeTimers();
  try {
    const f = fixture();
    f.register('provider', f.dest);
    f.inboundActivity.mockImplementationOnce(async () => {
      f.bot.instanceId = 'two';
      return { rows: [] };
    });
    expect(await f.read({ bot: 'a' })).toBeNull();
    f.bot.instanceId = 'one';
    vi.advanceTimersByTime(150001);
    expect(await f.read({ bot: 'a' })).toBeNull();
    expect(f.inboundActivity).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
  }
});
