// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import type { PluginPageContext } from '@zana-ai/zcc-domain/thread-runtime';
import { listRecordConversations, notifyRecordConversations, originRecord, rememberRecordNavigation,
  subscribeRecordConversations, subscribeRecordNavigation } from '../record-conversations.js';
import { apiJson } from '../fetch-with-app-surface.js';
vi.mock('../fetch-with-app-surface.js', () => ({ apiJson: vi.fn() }));
afterEach(() => { vi.clearAllMocks(); vi.useRealTimers(); });

const context: PluginPageContext = { pluginId: 'crm', panel: 'service', view: 'case-1', projectId: 'project-a',
  page: { title: 'Case 1', mention: { providerId: 'case', itemId: 'org/user/case-1' } } };
const target = { pluginId: context.pluginId, panel: context.panel, view: context.view, projectId: context.projectId, profileId: 'support' };
it('uses the host for authorized record and conversation identities', async () => {
  const rows = [{ id: 't', title: 'A conversation', projectId: 'project-a' }];
  vi.mocked(apiJson).mockResolvedValueOnce({ threads: rows }).mockResolvedValueOnce({ page: context }).mockRejectedValueOnce(new Error('Connection removed'));
  expect(await listRecordConversations(context)).toEqual(rows);
  expect(apiJson).toHaveBeenCalledWith('/record-conversations', { method: 'POST', body: JSON.stringify({ page: context }) });
  expect(await originRecord('t/sample')).toEqual(context);
  expect(apiJson).toHaveBeenCalledWith('/threads/t%2Fsample/record-context');
  await expect(originRecord('t')).rejects.toThrow('Connection removed');
});
it('delivers only once to the correct profile, record and optional Project', () => {
  const open = vi.fn();
  rememberRecordNavigation('id', context, 'support');
  for (const wrong of [{ projectId: 'project-b' }, { profileId: 'engineering' }, { view: 'case-2' }, { panel: 'sales' }, { pluginId: 'other' }]) {
    subscribeRecordNavigation({ ...target, ...wrong }, open)();
  }
  expect(open).not.toHaveBeenCalled();
  subscribeRecordNavigation({ ...target, projectId: undefined }, open)();
  subscribeRecordNavigation(target, open)();
  expect(open.mock.calls).toEqual([['id']]);
});
it('expires delayed navigation and releases event subscriptions', () => {
  vi.useFakeTimers(); const open = vi.fn();
  rememberRecordNavigation('expired', context, 'support');
  vi.advanceTimersByTime(60_001);
  const stop = subscribeRecordNavigation(target, open);
  expect(open).not.toHaveBeenCalled();
  rememberRecordNavigation('no-route', { ...context, view: undefined }, 'support');
  rememberRecordNavigation('no-mention', { ...context, page: { title: 'x' } }, 'support');
  expect(open).not.toHaveBeenCalled();
  rememberRecordNavigation('now', context, 'support');
  stop();
  rememberRecordNavigation('closed', context, 'support');
  expect(open.mock.calls).toEqual([['now']]);
  subscribeRecordNavigation(target, () => {})();
  const changed = vi.fn(); const off = subscribeRecordConversations(changed);
  notifyRecordConversations(); off(); notifyRecordConversations();
  expect(changed).toHaveBeenCalledOnce();
});
