import type { Project } from '@zana-ai/zcc-domain/product';
import type { ThreadListItem } from '../../thread-store.js';
import { savedThreadTitle } from '../../lib/bot-discussion-title.js';
import { composerProjectLabel } from '../composer-project-default.js';
import { DEFAULT_BASIC_CONVERSATION_VIEW, windowCutoff, type BasicConversationView } from './basic-conversation-view.js';

/** One Basic sidebar row: a conversation and the project it belongs to. */
export interface BasicConversationRow {
  thread: ThreadListItem;
  projectName: string;
}

type ConversationProject = Pick<Project, 'id' | 'name' | 'remote' | 'hostId' | 'quickAgent'>;

const lastActivity = (thread: ThreadListItem) => thread.updatedAt ?? thread.createdAt;
const titleOf = (thread: ThreadListItem) => thread.title || 'New conversation';

function compareThreads(sort: BasicConversationView['sort']) {
  if (sort === 'created') return (a: ThreadListItem, b: ThreadListItem) => b.createdAt - a.createdAt;
  if (sort === 'title') return (a: ThreadListItem, b: ThreadListItem) =>
    titleOf(a).localeCompare(titleOf(b), undefined, { sensitivity: 'base' }) || lastActivity(b) - lastActivity(a);
  return (a: ThreadListItem, b: ThreadListItem) => lastActivity(b) - lastActivity(a);
}

/**
 * Include chats in registered remote Projects as well as local work.
 * Plugin-owned remote threads still require a matching directory entry.
 */
export function basicConversationRows(
  threads: readonly ThreadListItem[], projects: readonly ConversationProject[],
  primaryHostId: string | undefined, query: string, scopedProjectId: string | null,
  view: BasicConversationView = DEFAULT_BASIC_CONVERSATION_VIEW, now = Date.now(),
  botConversations?: ReadonlyMap<string, ReadonlySet<string>>
): BasicConversationRow[] {
  const needle = query.trim().toLocaleLowerCase();
  const cutoff = windowCutoff(view.window, now);
  const projectById = new Map(projects.map(project => [project.id, project]));
  const rows: BasicConversationRow[] = [];
  const compare = compareThreads(view.sort);
  const rank = (thread: ThreadListItem) => !thread.archivedAt && thread.pinnedAt != null
    ? thread.pinOrder ?? Number.MAX_SAFE_INTEGER - 1 : Number.MAX_SAFE_INTEGER;
  const ordered = threads.map(thread => {
    if (!thread.title) return thread;
    const title = savedThreadTitle(thread.title, thread.originPluginId);
    return title === thread.title ? thread : { ...thread, title };
  }).sort((a, b) => rank(a) - rank(b) || compare(a, b));
  for (const thread of ordered) {
    const archived = Boolean(thread.archivedAt);
    if ((view.status === 'active' && archived) || (view.status === 'archived' && !archived)) continue;
    if (thread.visibility === 'hidden' || (scopedProjectId && thread.projectId !== scopedProjectId)) continue;
    if (cutoff !== null && lastActivity(thread) < cutoff) continue;
    if (!view.automations && thread.originPluginId) continue;
    const project = projectById.get(thread.projectId);
    const local = primaryHostId && thread.hostId === primaryHostId && !project?.remote
      && (!project?.hostId || project.hostId === primaryHostId);
    const registeredRemote = !thread.originPluginId && project && (project.remote || (primaryHostId && project.hostId && project.hostId === thread.hostId));
    if (!local && !registeredRemote && !(project && thread.originPluginId && botConversations?.get(thread.originPluginId)?.has(thread.id))) continue;
    const name = project ? composerProjectLabel(project) : 'Project unavailable';
    if (needle && !name.toLocaleLowerCase().includes(needle)
      && !titleOf(thread).toLocaleLowerCase().includes(needle)) continue;
    rows.push({ thread, projectName: name });
  }
  return rows;
}

/** Maintain first appearance of each project and the existing order of its rows. */
export function groupBasicConversationRows(rows: readonly BasicConversationRow[]): Map<string, BasicConversationRow[]> {
  const groups = new Map<string, BasicConversationRow[]>();
  for (const row of rows) {
    const group = groups.get(row.thread.projectId);
    if (group) group.push(row);
    else groups.set(row.thread.projectId, [row]);
  }
  return groups;
}
