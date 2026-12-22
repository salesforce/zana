import { describe, expect, it, vi } from 'vitest';
import { pushSandboxUnavailableNotice } from './product-plugins.js';

const reason = 'Plugin sandbox unavailable: bwrap: setting up uid map: Permission denied';
const ctx = (projects: Array<{ id: string; name: string }>, appendOnce = vi.fn(async () => ({ id: 'e1' }))) =>
  ({ projects: { list: () => projects }, inbox: { appendOnce } }) as never;

describe('pushSandboxUnavailableNotice', () => {
  it('posts one deduped loud notice to the first project', async () => {
    const appendOnce = vi.fn(async () => ({ id: 'e1' }));
    await pushSandboxUnavailableNotice(ctx([{ id: 'p1', name: 'One' }, { id: 'p2', name: 'Two' }], appendOnce), reason);
    expect(appendOnce).toHaveBeenCalledTimes(1);
    expect(appendOnce).toHaveBeenCalledWith(expect.objectContaining({ projectId: 'p1', dedupeKey: expect.stringMatching(/^plugin-sandbox-unavailable:\d+$/), notify: 'loud', subject: 'Plugins are turned off on this computer' }));
  });
  it('only warns when there is no project', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const appendOnce = vi.fn();
    await pushSandboxUnavailableNotice(ctx([], appendOnce as never), reason);
    expect(appendOnce).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
  it('swallows an inbox failure', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await expect(pushSandboxUnavailableNotice(ctx([{ id: 'p1', name: 'One' }], vi.fn(async () => { throw new Error('db'); })), reason)).resolves.toBeUndefined();
    warn.mockRestore();
  });
});
