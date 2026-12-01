// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from 'vitest';
import { focusInboxEntry } from '../inboxNavigation.js';
import type { InboxEntry } from '@zana-ai/zcc-domain/product';
import type { PluginPageContext } from '@zana-ai/zcc-domain/thread-runtime';

const mocks = vi.hoisted(() => ({
  customViewsEnabled: true, origin: vi.fn(), remember: vi.fn(), select: vi.fn(), read: vi.fn(), selectProject: vi.fn(), nav: vi.fn(),
  open: vi.fn(), owner: vi.fn(), catalog: vi.fn(), panels: vi.fn()
}));
vi.mock('../record-conversations.js', () => ({ originRecord: mocks.origin, rememberRecordNavigation: mocks.remember }));
vi.mock('../view-profiles.js', () => ({ openProfileLocation: mocks.open, profileForAttention: mocks.owner, profileCatalogue: mocks.catalog }));
vi.mock('../../plugins/plugin-slots.js', () => ({ listNavPanels: mocks.panels }));
vi.mock('../work-mode.js', () => ({ pluginWorkModes: () => [] }));
vi.mock('../windowScope.js', () => ({ getScopedProjectId: () => null }));
vi.mock('../../plugins/plugin-nav-href.js', () => ({ hrefForPluginNavPanel: (id: string, panel: string, view: string) => [id, panel, view].join('/') }));
vi.mock('../../modules/index.js', () => ({ getMergedModule: () => undefined }));
vi.mock('../../store.js', () => ({
  useData: { getState: () => ({ customViewsEnabled: mocks.customViewsEnabled }) },
  useUi: { getState: () => ({ selectProject: mocks.selectProject, setNav: mocks.nav }) },
  useInboxRead: { getState: () => ({ markRead: mocks.read }) }, useInboxSelection: { getState: () => ({ select: mocks.select }) }
}));
const page: PluginPageContext = { projectId: 'project-a', pluginId: 'crm', panel: 'service', view: 'case-1',
  page: { title: 'Case', mention: { providerId: 'case', itemId: 'identity' } } };
const entry = { projectId: 'project-a', id: 'alert', origin: { threadId: 't-1' } } as InboxEntry;
beforeEach(() => {
  vi.resetAllMocks();
  mocks.customViewsEnabled = true;
  mocks.origin.mockResolvedValue(page); mocks.open.mockReturnValue(true);
  mocks.panels.mockReturnValue([{ id: 'case-panel', path: 'service', pluginId: 'crm' }]);
  mocks.owner.mockReturnValue({ id: 'my-support' }); mocks.catalog.mockReturnValue([{ id: 'my-support', provider: 'crm/case-panel' }]);
});

it('opens the Inbox without looking up a record when views are off', () => {
  mocks.customViewsEnabled = false;
  focusInboxEntry(entry);
  expect(mocks.origin).not.toHaveBeenCalled();
  expect(mocks.owner).not.toHaveBeenCalled();
  expect(mocks.select).toHaveBeenCalledWith('alert');
});

it('returns to the owning profile, record and thread after the host authorizes the origin', async () => {
  focusInboxEntry(entry);
  await vi.waitFor(() => expect(mocks.open).toHaveBeenCalledWith('my-support', 'crm/service/case-1'));
  expect(mocks.remember).toHaveBeenCalledWith('t-1', page, 'my-support');
  expect(mocks.read).toHaveBeenCalledWith('alert');
});
it('opens the authorized conversation directly if the former profile or panel has disappeared', async () => {
  mocks.catalog.mockReturnValue([{ id: 'my-support', provider: 'engineering' }]);
  focusInboxEntry(entry);
  await vi.waitFor(() => expect(mocks.open).toHaveBeenCalledWith('my-support', '/projects/project-a/threads/t-1'));
  expect(mocks.remember).not.toHaveBeenCalled();
});
it('keeps unavailable and cross-Project records in their original Inbox entry', async () => {
  mocks.origin.mockResolvedValueOnce({ ...page, projectId: 'other' }).mockRejectedValueOnce(new Error('Permission revoked'));
  focusInboxEntry(entry);
  await vi.waitFor(() => expect(mocks.select).toHaveBeenCalledWith('alert'));
  focusInboxEntry({ ...entry, id: 'next' });
  await vi.waitFor(() => expect(mocks.select).toHaveBeenCalledWith('next'));
  expect(mocks.remember).not.toHaveBeenCalled();
});
it('ignores an older lookup after a second user selection', async () => {
  let resolve!: (value: PluginPageContext) => void;
  mocks.origin.mockReturnValueOnce(new Promise<PluginPageContext>(done => { resolve = done; }));
  focusInboxEntry(entry);
  focusInboxEntry({ ...entry, id: 'second', origin: undefined });
  resolve(page);
  await Promise.resolve();
  expect(mocks.remember).not.toHaveBeenCalled();
  expect(mocks.read.mock.calls).toEqual([['second']]);
});
