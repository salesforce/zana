import { callPluginRpc, contextReferencePrompt, type ContextReference, type ZccNavigate } from '@zana-ai/zcc-plugin-sdk/app';
import { createTerminalTransport } from './transport';

export type Pane = { id: string; workspaceId: string; tabId: string; label?: string; owner?: string; status?: string; focused?: boolean; terminalId?: string };
export type Workspace = { id: string; label?: string; activeTabId?: string; focused?: boolean };
export type Tab = { id: string; workspaceId: string; label?: string; focused?: boolean };
type Rect = { x: number; y: number; width: number; height: number };
export type PaneLayout = { tabId: string; focusedPaneId: string; zoomed: boolean; area: Rect; panes: (Rect & { id: string })[] };
export type Target = { terminalProjectId: string; terminalSessionId?: string; workbenchTitle?: string; workbenchCommand?: string };
export type Overview = Target & { workspaces: Workspace[]; tabs: Tab[]; panes: Pane[]; layouts: PaneLayout[] };
export type WorkspaceKind = 'named' | 'demo';
export type Source = { pluginId: string; projectId?: string; workspaceKind?: WorkspaceKind };
export type Location = { projectId: string; paneId: string; terminalId?: string; workspaceKind?: WorkspaceKind };
export type Preset = 'shell' | 'pi-shell';
export type Action = 'splitRight' | 'splitBelow' | 'toggleZoom' | 'focus';

export function paneName(pane: Pane) { return pane.label || 'Pane ' + pane.id.split(':p').at(-1); }
export function tabName(tab?: Tab) { return tab?.label || (tab ? 'Tab ' + tab.id.split(':t').at(-1) : 'Terminal'); }
export function problem(error: unknown) { return error instanceof Error ? error.message : 'Herdr could not complete the request.'; }
export function request<T>({ pluginId, projectId, workspaceKind }: Source, method: string, fields?: Record<string, unknown>): Promise<T> {
  return callPluginRpc(pluginId, method, projectId || fields ? { ...fields, ...(projectId && { projectId }), ...(workspaceKind && { workspaceKind }) } : undefined) as Promise<T>;
}
export function nativePane(data?: Overview) {
  const workspace = data?.workspaces.find(item => item.focused) ?? data?.workspaces[0];
  const tab = data?.tabs.find(item => item.id === workspace?.activeTabId) ?? data?.tabs.find(item => item.workspaceId === workspace?.id && item.focused);
  const layout = data?.layouts?.find(item => item.tabId === tab?.id);
  const pane = data?.panes.find(item => item.id === layout?.focusedPaneId)
    ?? data?.panes.find(item => item.focused && item.workspaceId === workspace?.id && (!tab || item.tabId === tab.id));
  return { pane, layout };
}
export function parseLocation(raw?: string | null): Location | undefined {
  if (!raw) return;
  let decoded: string;
  try { decoded = decodeURIComponent(raw); } catch { return; }
  const match = /^([\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12})\/(?:(named|demo)\/)?(w\d{1,12}:p\d{1,12})(?:\/(term_[a-zA-Z0-9_-]{1,128}))?$/i.exec(decoded);
  if (match) return { projectId: match[1], paneId: match[3], ...(match[2] && { workspaceKind: match[2].toLowerCase() as WorkspaceKind }), ...(match[4] && { terminalId: match[4] }) };
}
export function paneLocation(projectId: string, paneId: string, terminalId?: string, workspaceKind?: WorkspaceKind) { return [projectId, workspaceKind, paneId, terminalId].filter(Boolean).join('/'); }

export async function draftPane(source: Source, target: Location, pane: Pane, selection: string, nav: ZccNavigate, linkBase: string | null, active = () => true) {
  const text = selection.trim() ? selection.slice(0, 16000) : (await request<{text: string}>(source, 'pane', { id: pane.id, ...(pane.terminalId ? { terminalId: pane.terminalId } : {}) })).text.trimEnd().slice(-16000);
  if (!active()) return;
  if (!text.trim()) throw new Error('This pane has no output to add to a chat.');
  const resourceId = paneLocation(target.projectId, target.paneId, pane.terminalId, source.workspaceKind);
  const label = paneName(pane).replace(/[\r\n\0]/g, ' ').slice(0, 200);
  const link = linkBase && linkBase + 'plugin/' + encodeURIComponent(source.pluginId) + '/pane?d=' + encodeURIComponent(resourceId);
  const reference: ContextReference = {
    version: 1, label: label + (selection.trim() ? ' · Selection' : ' · Recent output'), text,
    source: { kind: 'plugin', pluginId: source.pluginId, resourceId, ...(link ? { path: link } : {}) },
  };
  const prompt = 'Help me with this terminal output.';
  const plain = prompt + (link ? '\n\n[Open pane in Herdr](' + link + ')' : '') + contextReferencePrompt({
    ...reference, source: { kind: 'plugin', pluginId: source.pluginId, resourceId },
  });
  if (nav.supportsContextReferences && nav.addThreadContext?.(reference)) return;
  if (nav.supportsContextReferences) {
    // The source remains one click away even on hosts whose copied-context chip only inspects text.
    nav.openPanelTool?.({ actionId: 'follow-pane', title: 'Follow pane', params: { projectId: target.projectId, paneId: pane.id,
      ...(pane.terminalId ? { terminalId: pane.terminalId } : {}), ...(source.workspaceKind && { workspaceKind: source.workspaceKind }) } });
  }
  if (nav.openPanelAgent?.({ title: 'Chat · ' + label, draft: { projectId: target.projectId, view: resourceId,
    prompt: nav.supportsContextReferences ? prompt : plain, ...(nav.supportsContextReferences ? { references: [reference] } : {}) } })) return;
  nav.toCompose({ initialPrompt: plain, focusPrompt: true });
}

function storageKey(source: Source, projectId: string) { return ['herdr:workbench', source.pluginId, projectId, source.workspaceKind].filter(Boolean).join(':'); }
function remember(key: string, id: string) { try { localStorage.setItem(key, id); } catch { /* Ephemeral host. */ } }
function remembered(key: string) { try { return localStorage.getItem(key); } catch { return null; } }

export async function resolveSession(source: Source, target: Target) {
  if (!target.terminalSessionId && !target.workbenchTitle) return;
  const shells = await createTerminalTransport(target.terminalProjectId).list();
  if (target.terminalSessionId && shells.some(shell => shell.id === target.terminalSessionId)) return target.terminalSessionId;
  const saved = remembered(storageKey(source, target.terminalProjectId));
  return shells.find(item => item.id === saved && !!target.workbenchCommand && item.launchCommand === target.workbenchCommand)?.id
    ?? shells.find(item => item.title === target.workbenchTitle && !!target.workbenchCommand && item.launchCommand === target.workbenchCommand)?.id;
}

const pendingStarts = new Map<string, Promise<Target>>();
export function startSession(source: Source, projectId: string, preset: Preset) {
  const key = storageKey(source, projectId);
  const pending = pendingStarts.get(key);
  if (pending) return pending;
  async function start() {
    const scoped = { ...source, projectId };
    const plan = await request<Target & { command: string; title: string }>(scoped, 'desktop.startWorkbench', { preset });
    if (plan.terminalProjectId !== projectId || !plan.command || !plan.title) throw new Error('Herdr returned an incomplete project workbench.');
    const id = await resolveSession(source, { ...plan, workbenchTitle: plan.title, workbenchCommand: plan.command })
      ?? (await createTerminalTransport(projectId).create({ command: plan.command, title: plan.title })).id;
    // A retry after an uncertain finish reuses the outer shell.
    remember(key, id);
    await request(scoped, 'desktop.finishWorkbench', { preset, sessionId: id });
    return { terminalProjectId: projectId, terminalSessionId: id, workbenchTitle: plan.title };
  }
  const task = (navigator.locks ? navigator.locks.request(key, start) : start()).finally(() => pendingStarts.delete(key));
  pendingStarts.set(key, task);
  return task;
}
