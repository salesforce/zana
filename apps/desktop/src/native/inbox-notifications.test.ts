import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { AppConfig, InboxEntry } from '@zana-ai/zcc-domain/product';
import { createInboxNotifications } from './inbox-notifications.js';

const h = vi.hoisted(() => ({
  supported: vi.fn(), show: vi.fn(),
  alerts: [] as Array<EventEmitter & { options: { title: string; body: string } }>
}));
vi.mock('electron', () => ({ Notification: class extends EventEmitter {
  static isSupported = h.supported;
  constructor(public options: { title: string; body: string }) { super(); h.alerts.push(this); }
  show() { h.show(this); }
} }));
const entry: InboxEntry = { id: '1', projectId: 'p', ts: 1, subject: 'Private title', comments: 'Private content' };
function setup(config: Partial<AppConfig> = {}) {
  const deps = { config: () => config, focused: vi.fn(() => false), badge: vi.fn(), open: vi.fn(), failed: vi.fn() };
  return { ...deps, ...createInboxNotifications(deps) };
}
beforeEach(() => {
  h.supported.mockReset().mockReturnValue(true);
  h.show.mockReset();
  h.alerts.length = 0;
});
afterEach(() => vi.useRealTimers());

it('defaults to priority, deduplicates sources, and opens only once with the original IDs', () => {
  const n = setup();
  n.append({ ...entry, id: 'ordinary' });
  n.append({ ...entry, id: 'question', question: { options: [] } });
  n.append({ ...entry, notify: 'loud' });
  n.append({ ...entry, notify: 'loud' });
  expect(h.show).toHaveBeenCalledOnce();
  expect(h.alerts[0].options).toEqual({ title: 'Private title', body: 'Private content' });
  h.alerts[0].emit('click'); h.alerts[0].emit('click');
  expect(n.open).toHaveBeenCalledExactlyOnceWith('1', 'p');
  expect(n.badge).toHaveBeenCalledExactlyOnceWith('1');
  n.clearBadge();
  expect(n.badge).toHaveBeenLastCalledWith('');
  n.append({ ...entry, id: 'next', notify: 'loud' });
  expect(n.badge).toHaveBeenLastCalledWith('1');
});

it('uses live preferences, ignores foreground writes and never replays them after focus changes', () => {
  const config: Partial<AppConfig> = { desktopInboxAlerts: 'off' };
  const n = setup(config);
  n.append({ ...entry, notify: 'loud' });
  config.desktopInboxAlerts = 'all';
  n.focused.mockReturnValueOnce(true);
  n.append({ ...entry, id: 'focused' });
  n.append({ ...entry, id: 'focused' });
  for (const notify of ['quiet', 'silent'] as const) n.append({ ...entry, id: notify, notify, question: { options: [] } });
  n.append({ ...entry, id: 'auto', dedupeKey: 'auto-close:x' });
  n.append({ ...entry, id: 'run', scheduled: true });
  expect(n.badge).not.toHaveBeenCalled();
  n.append({ ...entry, id: 'goal', dedupeKey: 'goal:7' });
  n.append({ ...entry, id: 'report' });
  expect(h.show).toHaveBeenCalledTimes(2);
  expect(n.badge).toHaveBeenLastCalledWith('2');
});

it('covers single and multi-question prompts, suppresses ordinary reports, and redacts all details on request', () => {
  const config: Partial<AppConfig> = { desktopInboxAlerts: 'questions' };
  const n = setup(config);
  n.append(entry);
  n.append({ id: 'q', ts: 1, projectId: 'p', questions: [{ prompt: 'Which\n build?', options: [] }] });
  expect(h.alerts[0].options).toEqual({ title: 'Zana', body: 'Which build?' });
  n.append({ id: 'q2', ts: 2, projectId: 'p', projectLabel: 'Project', question: { options: [] } });
  expect(h.alerts[1].options).toEqual({ title: 'Project', body: 'Needs your answer' });
  config.desktopInboxPreviews = false;
  n.append({ ...entry, id: 'q3', projectLabel: 'Project', notify: 'loud' });
  expect(h.alerts[2].options).toEqual({ title: 'Zana', body: 'New Inbox activity' });
});

it('bounds excerpts and recent IDs and tolerates native failures', () => {
  const n = setup({ desktopInboxAlerts: 'all' });
  h.supported.mockReturnValueOnce(false);
  n.append(entry);
  expect(h.alerts).toHaveLength(0);
  h.show.mockImplementationOnce(() => { throw new Error('unavailable'); });
  n.append({ ...entry, id: 'b' });
  for (let i = 0; i < 512; i++) n.append({ ...entry, id: 'quiet' + i, notify: 'quiet' });
  n.append({ ...entry, subject: '🦊'.repeat(100), comments: 'a'.repeat(300) });
  expect(h.alerts[1].options).toEqual({ title: '🦊'.repeat(79) + '…', body: 'a'.repeat(159) + '…' });
  h.alerts[1].emit('failed', {}, 'denied');
  expect(n.failed).toHaveBeenCalledTimes(2);
  expect(n.failed).toHaveBeenLastCalledWith('denied');
});

it('supports explicit tests even while off, without touching Inbox, focus or the Dock', async () => {
  const n = setup({ desktopInboxAlerts: 'off' });
  h.show.mockImplementationOnce(alert => alert.emit('show'));
  expect(await n.test()).toBe('shown');
  expect(h.alerts[0].options.title).toContain('Test notification');
  expect(n.focused).not.toHaveBeenCalled();
  expect(n.badge).not.toHaveBeenCalled();
  expect(n.open).not.toHaveBeenCalled();
});

it('reports unsupported, rejected, thrown and unconfirmed tests without claiming delivery', async () => {
  vi.useFakeTimers();
  const n = setup({ desktopInboxPreviews: false });
  h.supported.mockReturnValueOnce(false);
  expect(await n.test()).toBe('unsupported');
  h.show.mockImplementationOnce(alert => alert.emit('failed'));
  expect(await n.test()).toBe('failed');
  expect(h.alerts[0].options).toEqual({ title: 'Zana', body: 'New Inbox activity' });
  h.show.mockImplementationOnce(() => { throw new Error('failed'); });
  expect(await n.test()).toBe('failed');
  expect(vi.getTimerCount()).toBe(0);
  const pending = n.test();
  vi.advanceTimersByTime(5000);
  expect(await pending).toBe('unconfirmed');
});
