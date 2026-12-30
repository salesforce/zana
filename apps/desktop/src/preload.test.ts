import { EventEmitter } from 'node:events';
import { IPC, type CcApi } from '@zana-ai/zcc-desktop-contract';
import { describe, expect, it, vi } from 'vitest';

const registration = vi.hoisted(() => ({ expose: vi.fn(), invoke: vi.fn() }));
vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events');
  return {
    contextBridge: { exposeInMainWorld: registration.expose },
    ipcRenderer: Object.assign(new EventEmitter(), { invoke: registration.invoke }),
    webFrame: {},
    webUtils: {}
  };
});

it('forwards the new window context and Back destination to main', async () => {
  await import('./preload.js');
  const api: CcApi = registration.expose.mock.calls.find(([name]) => name === 'cc')?.[1];
  registration.invoke.mockResolvedValue(true);
  await expect(api.windows.openNew('project', 'basic')).resolves.toBe(true);
  expect(registration.invoke).toHaveBeenLastCalledWith(IPC.windows.openNew, 'project', 'basic');
  await expect(api.windows.leaveProject('home')).resolves.toBe(true);
  expect(registration.invoke).toHaveBeenLastCalledWith(IPC.windows.leaveProject, 'home');
});
vi.mock('./native/agent-sound-player.js', () => ({ playAgentSound: vi.fn() }));

it('forwards the same request id for file search and its cancellation', async () => {
  await import('./preload.js');
  const api: CcApi = registration.expose.mock.calls.find(([name]) => name === 'cc')?.[1];
  const result = { hits: [], scanned: 2, truncated: false };
  const opts = { regex: false, caseSensitive: true };
  registration.invoke.mockResolvedValueOnce(result).mockResolvedValueOnce(undefined);
  await expect(api.fs.searchFiles('/project', 'Todo', opts, 'search-7')).resolves.toEqual(result);
  expect(registration.invoke).toHaveBeenLastCalledWith(IPC.fs.searchFiles, '/project', 'Todo', opts, 'search-7');
  await expect(api.fs.cancelSearch('search-7')).resolves.toBeUndefined();
  expect(registration.invoke).toHaveBeenLastCalledWith(IPC.fs.cancelSearch, 'search-7');
});

describe('Connect preload bridge', () => {
  it('forwards asset and account commands and removes the exact change subscription', async () => {
    await import('./preload.js');
    const api: CcApi = registration.expose.mock.calls.find(([name]) => name === 'cc')?.[1];
    expect(api).toBeDefined();
    registration.invoke.mockResolvedValue({ accepted: true });
    const file = { projectId: 'local', sharedProjectId: 'project', threadId: 'thread', path: 'report.md', storage: false };
    const create = { name: 'Reports', organizationId: 'org', creationId: 'creation' };
    const calls = [
      [() => api.projectAssets.catalog(), IPC.projectAssets.catalog],
      [() => api.projectAssets.members('org'), IPC.projectAssets.members, 'org'],
      [() => api.projectAssets.create(create), IPC.projectAssets.create, create],
      [() => api.projectAssets.directory('project', 'docs'), IPC.projectAssets.directory, 'project', 'docs'],
      [() => api.projectAssets.open('project', 'files', 'report.md'), IPC.projectAssets.open, 'project', 'files', 'report.md'],
      [() => api.projectAssets.upload('project', 'docs'), IPC.projectAssets.upload, 'project', 'docs'],
      [() => api.projectAssets.publishThread(file), IPC.projectAssets.publishThread, file],
      [() => api.sharedClient.account(), IPC.sharedClient.account],
      [() => api.sharedClient.cancelSignIn(), IPC.sharedClient.cancelSignIn],
      [() => api.sharedClient.openAccount(), IPC.sharedClient.openAccount]
    ] as const;
    for (const [invoke, ...args] of calls) {
      await expect(invoke()).resolves.toEqual({ accepted: true });
      expect(registration.invoke).toHaveBeenLastCalledWith(...args);
    }

    const { ipcRenderer } = await import('electron');
    const emitter = ipcRenderer as unknown as EventEmitter;
    const changed = vi.fn();
    const remove = api.projectAssets.onChanged(changed);
    emitter.emit(IPC.projectAssets.changed, { sender: 'test' }, true);
    expect(changed).toHaveBeenCalledExactlyOnceWith(true);
    remove();
    emitter.emit(IPC.projectAssets.changed, { sender: 'test' }, false);
    expect(changed).toHaveBeenCalledOnce();
  });
});

it('forwards LLM provider status queries to main', async () => {
  await import('./preload.js');
  const api: CcApi = registration.expose.mock.calls.find(([name]) => name === 'cc')?.[1];
  const statuses = [{ id: 'claude-cli', available: true }, { id: 'codex', available: true }];
  registration.invoke.mockResolvedValueOnce(statuses);
  await expect(api.llmPrompts.providers()).resolves.toEqual(statuses);
  expect(registration.invoke).toHaveBeenLastCalledWith(IPC.llmPrompts.providers);
});
