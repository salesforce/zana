import { assertDesktopPresentation } from './interaction-surface.js';
import { isAbsolute, join } from 'node:path';
import {
  threadOpenSignalSchema,
  type PanelFileSource,
  type PanelFileView,
  type ThreadOpenSignal,
  type ThreadOpenSplit
} from '@zana-ai/zcc-server-contract';
import { getConversationThread, getEnvironment } from '@zana-ai/zcc-db';
import { isSafeRelPath } from '../../http/library-via-host.js';
import type { ProductHttpContext } from '../../http/product-context.js';
import { threadStorageRoot } from './thread-storage.js';
import { isThreadStorageFolderName } from './thread-preview-roots.js';
import { confinePathToRoot } from './thread-path-confine.js';
import { effectivePreviewRoots, matchPreviewRoots, trustedFoldersForTarget } from './preview-root-policy.js';

export class PreviewFileError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string
  ) {
    super(message);
    this.name = 'PreviewFileError';
  }
}

export interface PreviewFileInput {
  threadId: string;
  /** Used when `threadId` is a PTY/session panel owner, not a conversation thread. */
  projectId?: string;
  split?: ThreadOpenSplit;
  source: PanelFileSource;
  path: string;
  lineNumber?: number | null;
  /** `changes` opens the thread's Changes view on this workspace file. */
  view?: PanelFileView;
}

export interface PreviewFileResult {
  delivered: number;
  path: string;
  source: PanelFileSource;
  threadId: string;
  projectId: string;
}

export interface PreviewFileDeps {
  assertPresentation?(threadId: string): void;
  dataDir: string;
  getThread(id: string): { id: string; projectId: string; environmentId: string | null; hostId?: string | null } | null;
  /**
   * User-trusted preview folders that apply to this target. Must be empty for
   * remote threads and machines; read fresh on every call.
   */
  trustedPreviewFolders?(target: { thread: { hostId?: string | null } | null; projectId: string }): readonly string[];
  getEnvironmentPath(environmentId: string): string | null;
  getProjectPath(projectId: string): string | null;
  emit(payload: ThreadOpenSignal): number;
}

export function previewFileDepsFromContext(ctx: ProductHttpContext): PreviewFileDeps {
  return {
    assertPresentation: (id) => assertDesktopPresentation(ctx.db, id),
    dataDir: ctx.dataDir,
    getThread: (id) => getConversationThread(ctx.db, id),
    trustedPreviewFolders: (target) => trustedFoldersForTarget(ctx, target),
    getEnvironmentPath: (environmentId) => getEnvironment(ctx.db, environmentId)?.path ?? null,
    getProjectPath: (projectId) => ctx.toProjects().find((project) => project.id === projectId)?.path ?? null,
    emit: (payload) => {
      ctx.hub.emit('threads:open', payload);
      return ctx.hub.size();
    }
  };
}

function confineCandidate(
  root: string | null,
  candidate: string,
  missingRootCode: string,
  missingRootMessage: string,
  escapeMessage: string
): string {
  if (!root || !isAbsolute(root)) {
    throw new PreviewFileError(409, missingRootCode, missingRootMessage);
  }
  const confined = confinePathToRoot(root, candidate);
  if (!confined || !isSafeRelPath(confined)) {
    throw new PreviewFileError(403, 'path-escape', escapeMessage);
  }
  return confined;
}

/**
 * Confine a workspace or thread-storage path and broadcast `threads:open` so the
 * visible side panel opens a file-preview tab. Server-owned local previews keep
 * their absolute path so the reader can select the matching root. Other files
 * use the environment checkout, or the registered project for PTY panel owners.
 */
export function openThreadFilePreview(deps: PreviewFileDeps, input: PreviewFileInput): PreviewFileResult {
  deps.assertPresentation?.(input.threadId);
  const thread = deps.getThread(input.threadId);
  const projectId = thread?.projectId ?? input.projectId;
  if (!projectId) {
    throw new PreviewFileError(404, 'unknown-thread', 'thread is not registered');
  }
  if (!thread && !deps.getProjectPath(projectId)) {
    throw new PreviewFileError(404, 'unknown-project', 'project is not registered');
  }

  const changes = input.view === 'changes';
  if (changes && input.source !== 'workspace') {
    throw new PreviewFileError(400, 'invalid-request', 'the Changes view only shows workspace files');
  }
  let localPath: string | null = null;
  // The Changes view diffs the thread checkout, so trusted local roots do not apply.
  if (!changes && input.source === 'workspace' && isAbsolute(input.path)) {
    const roots = effectivePreviewRoots(
      deps.dataDir,
      thread?.projectId,
      deps.trustedPreviewFolders?.({ thread, projectId }) ?? [],
      thread?.id,
      (name) => isThreadStorageFolderName(name, (id) => Boolean(deps.getThread(id)))
    );
    // Actual reads enforce realpath containment and byte caps separately.
    const match = matchPreviewRoots(roots, input.path)[0];
    // A shared folder resolves to its real path; emit the confined input path instead, so a data
    // directory behind a link still matches the roots when the reader re-checks it.
    if (match) localPath = match.verifyRoot ? input.path : join(match.root, match.rel);
  }

  const confined = localPath ?? (input.source === 'thread-storage'
    ? confineCandidate(
      threadStorageRoot(deps.dataDir, input.threadId),
      input.path,
      'path-escape',
      'thread storage root is not available',
      'path is not inside thread storage'
    )
    : confineCandidate(
      thread
        ? (thread.environmentId ? deps.getEnvironmentPath(thread.environmentId) : null)
        : deps.getProjectPath(projectId),
      input.path,
      thread ? 'environment_not_ready' : 'cwd-escape',
      thread ? 'environment is not provisioned' : 'project path is not a confined directory',
      'path is not inside the thread workspace'
    ));

  const lineNumber = typeof input.lineNumber === 'number' && input.lineNumber > 0
    ? input.lineNumber
    : null;
  const signal = threadOpenSignalSchema.parse({
    type: 'thread-open',
    projectId,
    threadId: thread?.id ?? input.threadId,
    split: input.split ?? 'right',
    file: {
      source: input.source,
      path: confined,
      lineNumber,
      ...(changes ? { view: 'changes' as const } : {})
    }
  });
  const delivered = deps.emit(signal);
  return {
    delivered,
    path: confined,
    source: input.source,
    threadId: signal.threadId,
    projectId
  };
}
