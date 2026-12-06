import { dialog } from 'electron';
import { openAsBlob } from 'node:fs';
import { basename } from 'node:path';
import {
  IPC,
  type AssetCatalog,
  type AssetDirectory,
  type AssetThreadFile,
  type ProjectAssetsApi
} from '@zana-ai/zcc-desktop-contract';
import type { SharedClient } from '../window/shared-client.js';
import type { IpcCtx } from './ctx.js';
import { publishAsset, withThreadAsset } from '../project-asset-transfer.js';

const uuid = (id: unknown): id is string =>
  typeof id === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id);
function requireId(id: unknown): string {
  if (!uuid(id)) throw new Error('Invalid project selection.');
  return id;
}
function directoryPath(value: unknown): string {
  if (
    typeof value !== 'string' ||
    value.length > 1024 ||
    (value && value.split('/').some((p) => !p || p === '.' || p === '..' || /[\\\u0000-\u001f]/.test(p)))
  )
    throw new Error('Invalid asset directory.');
  return value;
}
export function registerProjectAssets(
  handle: IpcCtx['safeHandleFromWindow'],
  client: SharedClient,
  deps: {
    project: (id: string) => { name: string } | undefined;
    scope: (windowId: number) => string | undefined | null;
    threadProject: (id: string) => Promise<string | undefined>;
    serverUrl: () => string;
    changed: () => void;
  }
) {
  const rethrow = (e: unknown): never => {
    throw e;
  };
  const channels = IPC.projectAssets;
  const account = async () => {
    const live = await client.assetAccount();
    if (!live) throw new Error('Sign in to your Zana account.');
    return live;
  };
  const checkLocal = (windowId: number, id: string) => {
    const scope = deps.scope(windowId);
    const project = deps.project(requireId(id));
    if (!project || (scope && id !== scope)) throw new Error('This local project is unavailable.');
    return project;
  };
  const transfers = new Set<number>();
  async function transfer<T>(windowId: number, work: () => Promise<T>) {
    if (transfers.has(windowId) || transfers.size >= 4)
      throw new Error('Another file is being published. Try again shortly.');
    transfers.add(windowId);
    try {
      return await work();
    } finally {
      transfers.delete(windowId);
    }
  }
  handle(
    channels.catalog,
    async () => {
      const live = await client.assetAccount();
      if (!live) return null;
      try {
        return await live.request<AssetCatalog>('desktop-projects');
      } catch (e) {
        if (e instanceof Error && e.message === 'Sign in to your Zana account.') return null;
        throw e;
      }
    },
    rethrow
  );
  handle<Parameters<ProjectAssetsApi['members']>, Awaited<ReturnType<ProjectAssetsApi['members']>>>(
    channels.members,
    async (_win, id: string) => {
      const result = await (
        await account()
      ).request<{ members: Awaited<ReturnType<ProjectAssetsApi['members']>> }>('members', {
        orgId: requireId(id)
      });
      return result.members;
    },
    rethrow
  );
  handle<Parameters<ProjectAssetsApi['create']>, Awaited<ReturnType<ProjectAssetsApi['create']>>>(
    channels.create,
    async (win, input: Parameters<ProjectAssetsApi['create']>[0]) => {
      const local = input.localId === undefined ? undefined : checkLocal(win.id, input.localId);
      const name = local && local.name.length <= 120 ? local.name : input.name;
      if (typeof name !== 'string' || !name.trim() || name.length > 120)
        throw new Error('Enter a project name up to 120 characters.');
      const result = await (
        await account()
      ).request<{ id: string }>(
        'project-create',
        {},
        {
          name,
          orgId: requireId(input.organizationId),
          visibility: 'private',
          localId: input.localId,
          memberId: input.memberId,
          creationId: requireId(input.creationId)
        }
      );
      requireId(result.id);
      deps.changed();
      return { id: result.id };
    },
    rethrow
  );
  handle<Parameters<ProjectAssetsApi['directory']>, Awaited<ReturnType<ProjectAssetsApi['directory']>>>(
    channels.directory,
    async (_win, id: string, dir: string) =>
      (await account()).request<AssetDirectory>('files', {
        projectId: requireId(id),
        directory: directoryPath(dir)
      }),
    rethrow
  );
  handle<Parameters<ProjectAssetsApi['open']>, Awaited<ReturnType<ProjectAssetsApi['open']>>>(
    channels.open,
    async (_win, id?: string, view?: string, file?: string) => {
      const params = new URLSearchParams();
      if (id !== undefined) params.set('project', requireId(id));
      if (view === 'access') params.set('kind', 'access');
      if (file !== undefined) params.set('file', requireId(file));
      await client.openAssets(params);
    },
    rethrow
  );
  handle<Parameters<ProjectAssetsApi['upload']>, Awaited<ReturnType<ProjectAssetsApi['upload']>>>(
    channels.upload,
    (win, id: string, dir: string) =>
      transfer(win.id, async () => {
        const live = await account(),
          projectId = requireId(id),
          directory = directoryPath(dir);
        const project = await live.request<{ canWrite: boolean; name: string }>('project', { projectId });
        if (!project.canWrite) throw new Error('Your role cannot publish to this project.');
        const pick = await dialog.showOpenDialog(win, {
          title: 'Upload to ' + project.name + ' assets',
          properties: ['openFile']
        });
        if (pick.canceled || !pick.filePaths[0]) return false;
        const file = pick.filePaths[0];
        const { uploadLimits } = await live.request<AssetDirectory>('files', { projectId, directory });
        await publishAsset(
          live,
          projectId,
          [directory, basename(file)].filter(Boolean).join('/'),
          await openAsBlob(file),
          uploadLimits
        );
        deps.changed();
        return true;
      }),
    rethrow
  );
  handle<Parameters<ProjectAssetsApi['publishThread']>, Awaited<ReturnType<ProjectAssetsApi['publishThread']>>>(
    channels.publishThread,
    (win, input: AssetThreadFile) =>
      transfer(win.id, async () => {
        checkLocal(win.id, input.projectId);
        if (
          typeof input.threadId !== 'string' ||
          !/^[\w-]{1,128}$/.test(input.threadId) ||
          typeof input.storage !== 'boolean' ||
          typeof input.path !== 'string' ||
          !input.path ||
          input.path.length > 4096 ||
          (await deps.threadProject(input.threadId)) !== input.projectId
        )
          throw new Error('This file does not belong to the selected project.');
        const name = input.path.split(/[\\/]/).pop() || '';
        if (!name || name === '.' || name === '..') throw new Error('Select a file.');
        const live = await account();
        const catalog = await live.request<AssetCatalog>('desktop-projects');
        const target = catalog.projects.find((project) => project.localId === input.projectId && project.canWrite);
        if (!target || target.id !== input.sharedProjectId)
          throw new Error('Share this project and check your publishing access.');
        const choice = await dialog.showMessageBox(win, {
          type: 'question',
          title: 'Add file to project assets',
          message: 'Publish ' + name + ' to ' + target.name + '?',
          detail: input.path,
          buttons: ['Cancel', 'Add to Assets'],
          defaultId: 1,
          cancelId: 0
        });
        if (choice.response !== 1) return false;
        const { uploadLimits } = await live.request<AssetDirectory>('files', { projectId: target.id });
        const url = new URL('api/v1/file-preview/download', deps.serverUrl());
        url.search = new URLSearchParams({
          projectId: input.projectId,
          threadId: input.threadId,
          path: input.path,
          source: input.storage ? 'thread-storage' : 'workspace'
        }).toString();
        const signal = AbortSignal.any([live.signal, AbortSignal.timeout(15 * 60_000)]);
        const response = await fetch(url, { redirect: 'error', signal });
        await withThreadAsset(response, uploadLimits, signal, (blob) =>
          publishAsset(live, target.id, name, blob, uploadLimits)
        );
        deps.changed();
        return true;
      }),
    rethrow
  );
}
