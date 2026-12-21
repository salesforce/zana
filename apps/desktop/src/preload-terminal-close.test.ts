import { expect, it, vi } from 'vitest';

const electron = vi.hoisted(() => ({ expose: vi.fn(), invoke: vi.fn(), on: vi.fn(), off: vi.fn() }));
vi.mock('electron', () => ({
  ipcRenderer: { invoke: electron.invoke, setMaxListeners: vi.fn(), on: electron.on, off: electron.off },
  contextBridge: { exposeInMainWorld: electron.expose },
  webFrame: { getZoomFactor: () => 1 },
  webUtils: { getPathForFile: vi.fn() }
}));

it('forwards the keepResumable option on terminals.close', async () => {
  const { IPC } = await import('@zana-ai/zcc-desktop-contract');
  await import('./preload.js');
  const api = electron.expose.mock.calls.find(([name]) => name === 'cc')![1];
  electron.invoke.mockClear();
  await api.terminals.close('s1', { keepResumable: true });
  expect(electron.invoke).toHaveBeenCalledWith(IPC.terminals.close, 's1', { keepResumable: true });
  await api.terminals.close('s2');
  expect(electron.invoke).toHaveBeenLastCalledWith(IPC.terminals.close, 's2', undefined);
});

it('requests the attachment for the selected session and releases the handle returned by main', async () => {
  const { IPC } = await import('@zana-ai/zcc-desktop-contract');
  await import('./preload.js');
  const api = electron.expose.mock.calls.find(([name]) => name === 'cc')![1];
  electron.invoke.mockClear().mockResolvedValueOnce({ id: 'granted-display' });
  const attachment = await api.terminals.openAttachment('project-7', 'cli-4');
  expect(electron.invoke).toHaveBeenCalledWith(IPC.terminals.openAttachment, 'project-7', 'cli-4');
  await api.terminals.closeAttachment(attachment.id);
  expect(electron.invoke).toHaveBeenLastCalledWith(IPC.terminals.closeAttachment, 'granted-display');
});

it('lists kept finished sessions over IPC', async () => {
  const { IPC } = await import('@zana-ai/zcc-desktop-contract');
  await import('./preload.js');
  const api = electron.expose.mock.calls.find(([name]) => name === 'cc')![1];
  electron.invoke.mockClear();
  await api.terminals.listKeptFinishedSessions();
  expect(electron.invoke).toHaveBeenCalledWith(IPC.terminals.listKeptFinishedSessions);
});

it('lists open-at-quit candidates over IPC', async () => {
  const { IPC } = await import('@zana-ai/zcc-desktop-contract');
  await import('./preload.js');
  const api = electron.expose.mock.calls.find(([name]) => name === 'cc')![1];
  electron.invoke.mockClear();
  await api.terminals.listOpenAtQuitCandidates();
  expect(electron.invoke).toHaveBeenCalledWith(IPC.terminals.listOpenAtQuitCandidates);
});
