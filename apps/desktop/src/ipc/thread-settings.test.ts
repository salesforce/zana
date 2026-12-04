import { describe, expect, it, vi } from 'vitest';
import { createUiSettingsVerifier } from '@zana-ai/zcc-server/http/ui-send-proof';
import { createThreadSettingsUpdater, registerThreadSettingsIpc, showFullAccessDialog, THREAD_SETTINGS_CHANNEL } from './thread-settings.js';

const SECRET = 'a'.repeat(64);
function respond(status: number, body: unknown) {
  return vi.fn(async () => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status }));
}

describe('thread settings IPC', () => {
  it('mints a proof bound to thread and mode, and returns status and body', async () => {
    const fetchImpl = respond(200, { ok: true, result: { status: 'applied' } });
    const update = createThreadSettingsUpdater({ serverUrl: () => 'http://127.0.0.1:9/', secret: () => SECRET, fetchImpl });
    await expect(update('t-1', { permissionMode: 'auto', expectedRevision: 3 })).resolves.toEqual({
      status: 200, body: { ok: true, result: { status: 'applied' } }
    });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [URL, RequestInit];
    expect(String(url)).toBe('http://127.0.0.1:9/api/v1/threads/t-1/settings');
    expect(JSON.parse(String(init.body))).toEqual({ permissionMode: 'auto', expectedRevision: 3 });
    const proof = (init.headers as Record<string, string>)['x-zcc-ui-settings-proof']!;
    const verify = createUiSettingsVerifier(SECRET);
    expect(verify(proof, 't-2', 'auto')).toBe(false);
    expect(verify(proof, 't-1', 'full')).toBe(false);
    expect(verify(proof, 't-1', 'auto')).toBe(true);
    expect(verify(proof, 't-1', 'auto')).toBe(false);
  });

  it('passes a 409 conflict through and tolerates an unparseable body', async () => {
    const conflict = createThreadSettingsUpdater({ serverUrl: () => 'http://h/', secret: () => SECRET, fetchImpl: respond(409, { error: 'revision_conflict' }) });
    await expect(conflict('t', { permissionMode: 'auto' })).resolves.toEqual({ status: 409, body: { error: 'revision_conflict' } });
    const junk = createThreadSettingsUpdater({ serverUrl: () => 'http://h/', secret: () => SECRET, fetchImpl: respond(502, 'not json') });
    await expect(junk('t', { permissionMode: 'auto' })).resolves.toEqual({ status: 502, body: null });
    const empty = createThreadSettingsUpdater({ serverUrl: () => 'http://h/', secret: () => SECRET, fetchImpl: vi.fn(async () => new Response(null, { status: 204 })) });
    await expect(empty('t', { permissionMode: 'auto' })).resolves.toEqual({ status: 204, body: null });
  });

  describe('Full Access native confirmation', () => {
    const win = { isDestroyed: () => false } as never;
    it('mints the proof only after an explicit native confirm, ignoring renderer claims', async () => {
      const fetchImpl = respond(200, { ok: true });
      const confirmFullAccess = vi.fn(async () => true);
      const update = createThreadSettingsUpdater({ serverUrl: () => 'http://h/', secret: () => SECRET, fetchImpl, confirmFullAccess });
      await expect(update('t', { permissionMode: 'full', confirmedFull: true, hasPendingApproval: true }, win)).resolves.toMatchObject({ status: 200 });
      expect(confirmFullAccess).toHaveBeenCalledWith(win, { hasPendingApproval: true });
      const init = fetchImpl.mock.calls[0]![1] as unknown as RequestInit;
      expect(JSON.parse(String(init.body))).toEqual({ permissionMode: 'full' });
      expect(createUiSettingsVerifier(SECRET)((init.headers as Record<string, string>)['x-zcc-ui-settings-proof']!, 't', 'full')).toBe(true);
    });
    it('cancel signs and sends nothing and returns a cancelled result', async () => {
      const fetchImpl = respond(200, {});
      const secret = vi.fn(() => SECRET);
      const confirmFullAccess = vi.fn(async () => false);
      const update = createThreadSettingsUpdater({ serverUrl: () => 'http://h/', secret, fetchImpl, confirmFullAccess });
      await expect(update('t', { permissionMode: 'full', confirmedFull: true }, win)).resolves.toEqual({ status: 0, body: null, cancelled: true });
      expect(confirmFullAccess).toHaveBeenCalledWith(win, { hasPendingApproval: false });
      expect(secret).not.toHaveBeenCalled();
      expect(fetchImpl).not.toHaveBeenCalled();
    });
    describe('confirmOnly (restart flow)', () => {
      const wired = (confirm: boolean, now = () => 1_000) => {
        const confirmFullAccess = vi.fn(async () => confirm);
        const fetchImpl = respond(200, { ok: true });
        const update = createThreadSettingsUpdater({ serverUrl: () => 'http://h/', secret: () => SECRET, fetchImpl, confirmFullAccess, now });
        return { update, confirmFullAccess, fetchImpl };
      };
      it('confirms without sending, and the follow-up call is not asked again', async () => {
        const { update, confirmFullAccess, fetchImpl } = wired(true);
        await expect(update('t', { permissionMode: 'full', confirmOnly: true }, win)).resolves.toEqual({ status: 0, body: null, confirmed: true });
        expect(fetchImpl).not.toHaveBeenCalled();
        await expect(update('t', { permissionMode: 'full' }, win)).resolves.toMatchObject({ status: 200 });
        expect(confirmFullAccess).toHaveBeenCalledTimes(1);
        // The grant is single-use: a later change is asked again.
        await update('t', { permissionMode: 'full' }, win);
        expect(confirmFullAccess).toHaveBeenCalledTimes(2);
      });
      it('a declined confirm leaves no grant and sends nothing', async () => {
        const { update, confirmFullAccess, fetchImpl } = wired(false);
        await expect(update('t', { permissionMode: 'full', confirmOnly: true }, win)).resolves.toEqual({ status: 0, body: null, cancelled: true });
        expect(fetchImpl).not.toHaveBeenCalled();
        await update('t', { permissionMode: 'full' }, win);
        expect(confirmFullAccess).toHaveBeenCalledTimes(2);
      });
      it('an expired grant, another thread or another window is asked again', async () => {
        let clock = 1_000;
        const { update, confirmFullAccess } = wired(true, () => clock);
        await update('t', { permissionMode: 'full', confirmOnly: true }, win);
        clock += 31_000;
        await update('t', { permissionMode: 'full' }, win);
        expect(confirmFullAccess).toHaveBeenCalledTimes(2);
        await update('t', { permissionMode: 'full', confirmOnly: true }, win);
        await update('other', { permissionMode: 'full' }, win);
        expect(confirmFullAccess).toHaveBeenCalledTimes(4);
        await update('t', { permissionMode: 'full', confirmOnly: true }, { id: 1, isDestroyed: () => false } as never);
        await update('t', { permissionMode: 'full' }, { id: 2, isDestroyed: () => false } as never);
        expect(confirmFullAccess).toHaveBeenCalledTimes(6);
      });
      it('repeated confirmOnly calls cannot extend the original grant window', async () => {
        let clock = 1_000;
        const { update, confirmFullAccess } = wired(true, () => clock);
        await update('t', { permissionMode: 'full', confirmOnly: true }, win);
        clock += 20_000;
        await update('t', { permissionMode: 'full', confirmOnly: true }, win);
        clock += 20_000; // 40s after the first confirmation, 20s after the repeat
        await update('t', { permissionMode: 'full' }, win);
        expect(confirmFullAccess).toHaveBeenCalledTimes(2);
      });
      it('a restart-required answer to a confirmed Full change carries the confirmation to the restart', async () => {
        const confirmFullAccess = vi.fn(async () => true);
        const fetchImpl = respond(200, { ok: true, result: { status: 'restart-required' } });
        const update = createThreadSettingsUpdater({ serverUrl: () => 'http://h/', secret: () => SECRET, fetchImpl, confirmFullAccess, now: () => 1_000 });
        await update('t', { permissionMode: 'full' }, win);
        await expect(update('t', { permissionMode: 'full', confirmOnly: true }, win)).resolves.toMatchObject({ confirmed: true });
        await update('t', { permissionMode: 'full' }, win);
        expect(confirmFullAccess).toHaveBeenCalledTimes(1);
      });
      it('an applied Full change leaves no grant behind', async () => {
        const confirmFullAccess = vi.fn(async () => true);
        const update = createThreadSettingsUpdater({ serverUrl: () => 'http://h/', secret: () => SECRET, fetchImpl: respond(200, { ok: true, result: { status: 'applied' } }), confirmFullAccess, now: () => 1_000 });
        await update('t', { permissionMode: 'full' }, win);
        await update('t', { permissionMode: 'full' }, win);
        expect(confirmFullAccess).toHaveBeenCalledTimes(2);
      });
      it('rejects confirmOnly for a mode that needs no confirmation', async () => {
        const { update, fetchImpl } = wired(true);
        await expect(update('t', { permissionMode: 'auto', confirmOnly: true }, win)).rejects.toThrow('Only Full Access');
        expect(fetchImpl).not.toHaveBeenCalled();
      });
    });
    it('refuses Full Access when no native confirmer is wired, whatever the renderer says', async () => {
      const fetchImpl = respond(200, {});
      const update = createThreadSettingsUpdater({ serverUrl: () => 'http://h/', secret: () => SECRET, fetchImpl });
      await expect(update('t', { permissionMode: 'full', confirmedFull: true })).rejects.toThrow('confirmation');
      expect(fetchImpl).not.toHaveBeenCalled();
    });
    it.each(['auto', 'accept-edits'])('%s (narrowing or non-widest) shows no dialog', async (mode) => {
      const confirmFullAccess = vi.fn(async () => false);
      const update = createThreadSettingsUpdater({ serverUrl: () => 'http://h/', secret: () => SECRET, fetchImpl: respond(200, {}), confirmFullAccess });
      await expect(update('t', { permissionMode: mode }, win)).resolves.toMatchObject({ status: 200 });
      expect(confirmFullAccess).not.toHaveBeenCalled();
    });
    it('the registered handler passes the sender window to the confirmer', async () => {
      const register = vi.fn();
      const confirmFullAccess = vi.fn(async () => true);
      registerThreadSettingsIpc(register, { serverUrl: () => 'http://h/', secret: () => SECRET, fetchImpl: respond(200, {}), confirmFullAccess });
      const sender = { isDestroyed: () => false };
      await register.mock.calls[0]![1](sender, 't', { permissionMode: 'full' });
      expect(confirmFullAccess).toHaveBeenCalledWith(sender, { hasPendingApproval: false });
    });
  });

  describe('showFullAccessDialog', () => {
    const request = { hasPendingApproval: false };
    it('defaults to Cancel and returns true only for the confirm button', async () => {
      const win = { isDestroyed: () => false } as never;
      const box = vi.fn(async () => ({ response: 1 }));
      await expect(showFullAccessDialog(box, win, request)).resolves.toBe(true);
      expect(box).toHaveBeenCalledWith(win, expect.objectContaining({
        buttons: ['Cancel', 'Switch to Full Access'], defaultId: 0, cancelId: 0,
        detail: 'The agent will run commands and edit files without asking.'
      }));
      await expect(showFullAccessDialog(async () => ({ response: 0 }), win, request)).resolves.toBe(false);
    });
    it('mentions the waiting approval, and refuses if the window closed meanwhile', async () => {
      const box = vi.fn(async () => ({ response: 1 }));
      await showFullAccessDialog(box, { isDestroyed: () => false } as never, { hasPendingApproval: true });
      expect(box.mock.calls[0]![1].detail).toContain('The approval waiting now will be cancelled.');
      await expect(showFullAccessDialog(box, { isDestroyed: () => true } as never, request)).resolves.toBe(false);
    });
  });

  it.each([
    ['bad thread id', '../x', { permissionMode: 'auto' }],
    ['non-string thread', 5, { permissionMode: 'auto' }],
    ['missing input', 't', null],
    ['bad mode', 't', { permissionMode: 'workspace-write' }],
    ['non-string mode', 't', { permissionMode: 1 }],
    ['negative revision', 't', { permissionMode: 'auto', expectedRevision: -1 }],
    ['fractional revision', 't', { permissionMode: 'auto', expectedRevision: 1.5 }],
    ['string revision', 't', { permissionMode: 'auto', expectedRevision: '1' }]
  ])('rejects %s without signing or fetching', async (_name, threadId, input) => {
    const fetchImpl = respond(200, {});
    const secret = vi.fn(() => SECRET);
    const update = createThreadSettingsUpdater({ serverUrl: () => 'http://h/', secret, fetchImpl });
    await expect(update(threadId, input)).rejects.toThrow();
    expect(secret).not.toHaveBeenCalled();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('rejects an oversized response body', async () => {
    const big = vi.fn(async () => new Response('x'.repeat(70 * 1024), { status: 200 }));
    const update = createThreadSettingsUpdater({ serverUrl: () => 'http://h/', secret: () => SECRET, fetchImpl: big });
    await expect(update('t', { permissionMode: 'auto' })).rejects.toThrow('too large');
  });

  it('registers a sender-verified handler that refuses a destroyed window', async () => {
    const register = vi.fn();
    registerThreadSettingsIpc(register, { serverUrl: () => 'http://h/', secret: () => SECRET, fetchImpl: respond(200, { ok: true }) });
    expect(register.mock.calls[0]![0]).toBe(THREAD_SETTINGS_CHANNEL);
    const handler = register.mock.calls[0]![1];
    await expect(handler({ isDestroyed: () => false }, 't', { permissionMode: 'auto' })).resolves.toEqual({ status: 200, body: { ok: true } });
    await expect(handler({ isDestroyed: () => true }, 't', { permissionMode: 'auto' })).rejects.toThrow('closed');
    expect(() => register.mock.calls[0]![2](new Error('boom'))).toThrow('boom');
  });
});
