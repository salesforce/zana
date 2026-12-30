import { validateProfileBotDirectory } from './internal/profile-bot-directory.js';
import type { ComponentType, ReactNode, HTMLAttributes } from 'react';
import type { JsonValue } from '@zana-ai/zcc-domain/thread-runtime';
import type { ProjectIcon } from '@zana-ai/zcc-domain';
import type { ProjectColor } from '@zana-ai/zcc-domain/project-colors';

export const PLUGIN_SLOT_ID_PATTERN = /^[a-zA-Z0-9_-]+$/;
const PLUGIN_MESSAGE_DIRECTIVE_ID_PATTERN = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;

export interface PluginSlotBase {
  id: string;
  pluginId: string;
  generation: number;
}

export interface PluginNavPanelProps {
  pluginId: string;
  subPath: string;
  /** Present when the page is displayed by its active view. */
  viewProfile?: PluginViewProfileBinding;
}


export interface PluginProfileBot {
  /** Home and reply threads already represented in this bot’s conversation. */
  conversationThreadIds?: readonly string[];
  id: string;
  name: string;
  projectId: string;
  color?: string;
  /** Offer this bot as the primary assistant at the top of the main sidebar in Basic and Advanced. */
  primaryInBasic?: boolean;
  mainThreadId?: string;
  /** Stable template identity within this contributor's namespace. */
  templateKey?: string;
  suggestedProfiles?: readonly string[];
  recordKinds?: readonly string[];
}

export interface PluginProfileBotDirectory {
  list(pluginId: string): Promise<readonly PluginProfileBot[]>;
  open(pluginId: string, botId: string): Promise<string>;
  changeChannel?: string;
  /** Resolve an existing record thread, or send an explicit first message to it. */
  recordThread?(pluginId: string, botId: string, page: import('@zana-ai/zcc-domain/thread-runtime').PluginPageContext,
    send?: { prompt: string; requestId: string }): Promise<string | null>;
}

export interface PluginViewProfileBinding {
  /** Installed pins currently available for this view. The host verifies record access on use. */
  pinnedBots?: readonly { contributorId: string; botId: string; name: string; projectId: string; recordKinds?: readonly string[] }[];
  id: string;
  connectionId?: string;
  showContext: boolean;
  setConnection(id: string | undefined): void;
}

export interface PluginWorkModeRegistration {
  sidebar: ComponentType<PluginWorkModeSidebarProps>;
  /** Name for this sidebar collection in the view editor. */
  sidebarLabel?: string;
  /** Set false when this work mode has no optional record context. Defaults to true. */
  supportsRecordContext?: boolean;
  /** Without destinations, the sidebar retains ownership of its navigation. */
  destinations?: readonly { id: string; label: string; icon?: string; visible?: boolean }[];
  destinationPath?(id: string, connectionId?: string): string;
  /** Return the destination IDs that can open a related subpath, such as a record or filtered list. */
  destinationForPath?(subPath: string): string | readonly string[] | undefined;
  /** Destination to open in Basic by default. A saved View can override it. */
  basicHome?: string;
  listConnections?(pluginId: string): Promise<readonly { id: string; label: string }[]>;
}

export const PLUGIN_NAV_PANEL_PLACEMENTS = ['sidebar', 'extensions', 'unlisted'] as const;
export type PluginNavPanelPlacement = (typeof PLUGIN_NAV_PANEL_PLACEMENTS)[number];

/** True when the panel is a global rail row (`sidebar`, or omitted). */
export function navPanelListsInSidebar(placement?: PluginNavPanelPlacement): boolean {
  return placement !== 'extensions' && placement !== 'unlisted';
}

/** True when the panel is listed under Plugins instead of the rail. */
export function navPanelListsInExtensionsHub(placement?: PluginNavPanelPlacement): boolean {
  return placement === 'extensions';
}

export interface BasicSidebarSectionProps extends Pick<PluginSidebarSectionProps, 'dragHandle' | 'onNavigate' | 'viewPins'> {
  /** Recent visible replies from this contributor, keyed by thread. */
  conversationPreviews?: ReadonlyMap<string, { text: string; at: number }>;
  searchQuery: string;
  /** The section is displayed in the compact navigation drawer. */
  compact?: boolean;
  activeThreadId: string | null;
  projectIds: readonly string[];
  openThread(threadId: string): void;
  /** Omit these threads from ordinary history while the section represents them. */
  registerThreads(threadIds: readonly string[]): () => void;
}

export interface PluginSidebarSectionProps {
  /** Active view pins use the ids returned by the contributor’s profile directory. */
  viewPins?: { ids: readonly string[]; canAdd: boolean; set(id: string, pinned: boolean): void; edit(): void };
  /** Collapse and filter state the host saves for every contributed section, per view (or globally outside a view). Absent on older hosts; keep local state then. */
  sectionState?: { collapsed: boolean; setCollapsed(collapsed: boolean): void; pinnedOnly: boolean; setPinnedOnly(pinnedOnly: boolean): void };
  activeThreadId: string | null;
  openThread(threadId: string): void;
  /** Opens the plugin’s full panel from its expanded sidebar section. */
  panelLink: ReactNode;
  dragHandle?: HTMLAttributes<HTMLElement>;
  onNavigate?: (event: { preventDefault(): void }) => void;
}

export interface PluginActivityPanelProps {
  /** The drawer's project scope, or null when showing all projects. */
  projectId: string | null;
  /** Close the drawer after navigating to an activity item. */
  onNavigate(): void;
  /** Report the current number of working bots in this project scope. */
  onWorkingCountChange(count: number): void;
}

export interface PluginWorkModeSidebarProps extends PluginNavPanelProps {
  /** True when the displayed page belongs to this contributor. */
  active?: boolean;
  /** Open this mode's page or an item within it. */
  openPage(subPath?: string): void;
}

export interface PluginNavPanelRegistration extends PluginSlotBase {
  title: string;
  icon: string;
  path?: string;
  /**
   * `sidebar` (default) is a global rail row. `extensions` lists the page
   * under Plugins instead of on the main sidebar. `unlisted` is a full
   * `/plugins/<id>/<path>` page with no rail row and no hub listing — open it
   * from `sidebarFooterAction` / `commandPaletteAction` via `toPluginPanel`.
   */
  placement?: PluginNavPanelPlacement;
  component: ComponentType<PluginNavPanelProps>;
  experimental_sidebarAccessory?: ComponentType;
  experimental_basicSidebarSection?: ComponentType<BasicSidebarSectionProps>;
  /** Replaces the destination row in the expanded desktop sidebar. */
  experimental_sidebarSection?: ComponentType<PluginSidebarSectionProps>;
  /** Contributes recent or live bot activity to the titlebar's Bot activity tab. */
  experimental_activityPanel?: ComponentType<PluginActivityPanelProps>;
  /** Presents this page as a switchable mode in the unscoped desktop shell. */
  experimental_workMode?: PluginWorkModeRegistration;
  /** Offers this page as the Basic home for an existing View ID with no saved home. */
  experimental_basicHomeFor?: string;
  experimental_profileBots?: PluginProfileBotDirectory;
  headerContent?: ComponentType<PluginNavPanelProps>;
}

export interface MachineSetupContext {
  active: boolean;
  lookup(hostId: string): { connected: boolean; addProject(): void } | undefined;
}

export interface PluginSettingsSectionRegistration extends PluginSlotBase {
  /** Also render this section under Settings → Machines, without granting host access. */
  experimental_showInMachines?: boolean;
  /** A titled section opens inline from Connect a machine. Untitled shortcuts keep their original placement. */
  experimental_machineSetup?: boolean | 'configure';
  /** Contribute remote workspace rows to the unscoped desktop Machines tree. No host authority. */
  experimental_machineRows?: ComponentType<{ filter: string; refreshKey: number }>;
  title?: string;
  description?: string;
  component: ComponentType<{ pluginId: string; machineSetup?: MachineSetupContext }>;
}

export interface PluginHomepageSectionRegistration extends PluginSlotBase {
  title: string;
  component: ComponentType<{ pluginId: string; projectId: string | null }>;
}

export interface PluginProjectTabRegistration extends PluginSlotBase {
  label: string;
  icon?: string;
  order?: number;
  global?: boolean;
  /** Own the toolbar instead of adding a host title row. Render the supplied headerActions in it. */
  header?: 'custom';
  /** Omit the host project-path/Git footer for this tab. Other project views keep it. */
  statusbar?: 'hidden';
  /**
   * Let the user open this tab in its own OS window (desktop only). While it is
   * open there, the tab is not mounted in other windows; they show
   * `detachedPlaceholder`, or a host card when it is omitted.
   */
  detachable?: boolean;
  /** Shown in place of the tab while it is open in its own window. */
  detachedPlaceholder?: ComponentType<PluginDetachedTabProps>;
  component: ComponentType<{ pluginId: string; projectId: string; headerActions?: ReactNode }>;
}

export interface PluginDetachedTabProps {
  pluginId: string;
  projectId: string;
  /** Bring the tab's window to the front. */
  focusWindow(): void;
  /** Close the tab's window and show the tab here again. */
  bringBack(): void;
}

export interface ZccNavigateToProjectOptions {
  /** Open this plugin's `projectTab` with the given slot id. */
  tabId?: string;
  /** Route to the main window tab even when that tab has a detached window. */
  inMainWindow?: boolean;
}

export interface PluginProjectMenuActionContext {
  projectId: string | null;
  toProject(projectId: string, options?: ZccNavigateToProjectOptions): void;
}

export interface PluginProjectMenuActionRegistration extends PluginSlotBase {
  title: string;
  /** Resolve a project-specific label when its menu opens. Failure retains title. */
  titleForProject?: (projectId: string) => string | Promise<string>;
  icon?: string;
  /** `project` = row overflow; `workspace` = Projects list-header organize menu (legacy name kept) */
  placement: 'project' | 'workspace';
  run: (ctx: PluginProjectMenuActionContext) => void | Promise<void>;
}

export interface PluginCreateProjectActionContext {
  pickDirectory(): Promise<string | null>;
  addProject(path: string): Promise<{ id: string } | null>;
  cloneRoot(): Promise<string | null>;
  toProject(projectId: string, options?: ZccNavigateToProjectOptions): void;
  openDialog(options?: { title?: string; params?: JsonValue }): boolean;
}

export interface PluginCreateProjectDialogProps {
  pluginId: string;
  params: JsonValue | null;
  pickDirectory(): Promise<string | null>;
  addProject(path: string): Promise<{ id: string } | null>;
  cloneRoot(): Promise<string | null>;
  toProject(projectId: string, options?: ZccNavigateToProjectOptions): void;
  close(): void;
}

export interface PluginCreateProjectActionRegistration extends PluginSlotBase {
  title: string;
  icon?: string;
  component?: ComponentType<PluginCreateProjectDialogProps>;
  run: (ctx: PluginCreateProjectActionContext) => void | Promise<void>;
}

export interface PluginSidebarFooterActionContext {
  openSettings(): void;
  /**
   * Navigate to one of this plugin's `navPanel` routes. Returns true when a
   * router consumed the navigation.
   */
  toPluginPanel(path: string, options?: { subPath?: string; replace?: boolean }): boolean;
}

export interface PluginSidebarFooterActionRegistration extends PluginSlotBase {
  title: string;
  icon: string;
  run: (context: PluginSidebarFooterActionContext) => void | Promise<void>;
}

export const PLUGIN_PROJECT_STATUSBAR_ALIGNS = ['left', 'right'] as const;
export type PluginProjectStatusbarAlign = (typeof PLUGIN_PROJECT_STATUSBAR_ALIGNS)[number];

export interface PluginProjectStatusbarMenuItem {
  id: string;
  label: string;
  icon?: string;
  disabled?: boolean;
  run(): void | Promise<void>;
}

export interface PluginProjectStatusbarItemContext {
  projectId: string;
  toProject(projectId: string, options?: ZccNavigateToProjectOptions): boolean;
  toPluginPanel(path?: string, options?: { subPath?: string; replace?: boolean }): boolean;
  openDialog(options?: { title?: string; params?: JsonValue }): boolean;
  openMenu(items: readonly PluginProjectStatusbarMenuItem[]): boolean;
}

export interface PluginProjectStatusbarItemProps extends PluginProjectStatusbarItemContext {
  pluginId: string;
}

export interface PluginProjectStatusbarDialogProps {
  pluginId: string;
  projectId: string;
  params: JsonValue | null;
  close(): void;
  toProject(projectId: string, options?: ZccNavigateToProjectOptions): boolean;
  toPluginPanel(path?: string, options?: { subPath?: string; replace?: boolean }): boolean;
}

export interface PluginProjectStatusbarItemRegistration extends PluginSlotBase {
  /** `left` sits after path/git; `right` (default) sits before terminal meta. */
  align?: PluginProjectStatusbarAlign;
  order?: number;
  tooltip?: string;
  icon?: string;
  /** Host-rendered label. Required unless `item` supplies live chrome. */
  label?: string;
  /** Live chip; when set, the host does not auto-call `run`. */
  item?: ComponentType<PluginProjectStatusbarItemProps>;
  /** Modal body mounted by `openDialog`. */
  component?: ComponentType<PluginProjectStatusbarDialogProps>;
  run?: (ctx: PluginProjectStatusbarItemContext) => void | Promise<void>;
}

export interface PluginPendingInteractionView {
  id: string;
  threadId: string;
  title: string;
  payload: JsonValue;
  createdAt: number;
  expiresAt: number | null;
}

export interface PluginPendingInteractionProps {
  interaction: PluginPendingInteractionView;
  submit(value: JsonValue): Promise<void>;
  cancel(): Promise<void>;
}

/** Host-rendered questions share the native harness question UI and retained drafts. */
export interface PluginInteractionQuestion {
  id: string;
  prompt: string;
  shortLabel?: string;
  multiSelect: boolean;
  allowFreeText: boolean;
  options?: Array<{ value: string; label: string; description?: string }>;
}

export type PluginInteractionAnswers = Record<string, { selected: string[]; freeText?: string }>;

export interface PluginQuestionForm {
  questions: PluginInteractionQuestion[];
  /** Convert the host's answers to this plugin's existing response contract. */
  toResponse(answers: PluginInteractionAnswers): JsonValue;
}

export interface PluginPendingInteractionRegistration extends PluginSlotBase {
  /** Provide exactly one of component or questionForm. */
  component?: ComponentType<PluginPendingInteractionProps>;
  questionForm?: (interaction: PluginPendingInteractionView) => PluginQuestionForm;
}

export const PLUGIN_THREAD_PANEL_SCOPES = ['thread', 'agent-session', 'plugin-page'] as const;
export type PluginThreadPanelScope = (typeof PLUGIN_THREAD_PANEL_SCOPES)[number];
export const DEFAULT_PLUGIN_THREAD_PANEL_SCOPES: readonly PluginThreadPanelScope[] = ['thread'];

/** The plugin page whose side panel lists actions (`'plugin-page'` scope): its owner and page id. */
export interface PluginThreadPanelPage {
  pluginId: string;
  /** The page's `projectTab` or `navPanel` id. */
  page: string;
}

/**
 * Whether a New Tab launcher lists an action. A plugin page's side panel lists
 * only its owner's `'plugin-page'` actions, narrowed by `pages` when set; a
 * `'plugin-page'` check without the page matches nothing.
 */
export function threadPanelActionMatchesScope(
  action: { pluginId?: string; scopes?: readonly PluginThreadPanelScope[]; pages?: readonly string[] },
  scope: PluginThreadPanelScope,
  page?: PluginThreadPanelPage
): boolean {
  const scopes = action.scopes ?? DEFAULT_PLUGIN_THREAD_PANEL_SCOPES;
  if (!scopes.includes(scope)) return false;
  if (scope !== 'plugin-page') return true;
  if (!page || action.pluginId !== page.pluginId) return false;
  return !action.pages || action.pages.includes(page.page);
}

export interface PluginThreadPanelProps {
  /** The host is presenting its simplified conversation interface. */
  basic?: boolean;
  pluginId: string;
  /** Owning thread or CLI-agent project, independent of the focused route. */
  projectId?: string;
  /**
   * The thread id, or the CLI-agent session id when this tab was opened from
   * an agent-session side panel (`scopes` includes `"agent-session"`). Empty
   * in a plugin page's side panel, which no conversation owns.
   */
  threadId: string;
  params: JsonValue | null;
  /** Which side panel shows the tab. Absent on hosts before `'plugin-page'`; treat that as `'thread'`. */
  surface?: PluginThreadPanelScope;
  /**
   * The side-panel tab showing the component. It stays the same while the user
   * switches tabs and differs once the tab is closed and opened again, so a
   * component can keep state across switches and start fresh in a new tab.
   * Absent on older hosts.
   */
  tabId?: string;
  /**
   * False while the tab is mounted but hidden behind another tab: pause
   * polling and timers. Absent on older hosts; treat that as `true`. The host
   * keeps a bounded number of hidden tabs mounted, so a hidden tab can still be
   * unmounted and remounted: persist what matters with `onTabStateChange`.
   */
  active?: boolean;
  /**
   * The last value passed to `onTabStateChange` for this tab, or `null`. It is
   * restored after a reload or after the host unmounts a hidden tab, and is
   * cleared when the tab is reopened with different `params`. Absent on older
   * hosts.
   */
  tabState?: JsonValue | null;
  /**
   * Save small view state (at most 8 KiB as JSON) with this tab. An oversized
   * value is ignored and the previous one kept. Absent on older hosts.
   */
  onTabStateChange?: (state: JsonValue | null) => void;
}

export interface PluginThreadPanelActionContext {
  threadId: string;
  /** Returns true when the host opened this action's side panel. */
  openPanel(options?: { title?: string; params?: JsonValue }): boolean;
}

/** A panel can provide a clickable title in conversations created by its plugin. */
export interface PluginOwnedThreadTitleProps {
  threadId: string;
  title: string;
  openPanel(): void;
}

export interface PluginOwnedThreadIconProps {
  threadId: string;
  size: number;
  /** The provider icon to show when the thread has no custom identity. */
  fallback: ReactNode;
}

export interface PluginThreadPanelActionRegistration extends PluginSlotBase {
  /** Offer the plugin’s project tab in the dock Add menu. Opens without params browse
   * that tab, while parameterized links still render the action component. */
  projectTabShortcut?: boolean;
  /** Decorative icon for threads owned by this plugin in the project tree and on Kanban cards. */
  experimental_ownedThreadIcon?: ComponentType<PluginOwnedThreadIconProps>;
  /** Open from the owning thread's heading instead of the general New Tab catalogue. */
  experimental_ownedThreadTitle?: ComponentType<PluginOwnedThreadTitleProps>;
  title: string;
  /** New Tab category. Defaults to the installed plugin's name. */
  category?: string;
  icon?: string;
  component: ComponentType<PluginThreadPanelProps>;
  layout?: 'padded' | 'flush';
  /**
   * New Tab launchers that list this action. Default `['thread']` — thread
   * workbench only. Include `'agent-session'` to also list it on the CLI-agent
   * inspector side panel, and `'plugin-page'` to list it in the side panel of
   * this plugin's own pages (never another plugin's).
   */
  scopes?: readonly PluginThreadPanelScope[];
  /**
   * With `'plugin-page'`: the `projectTab` / `navPanel` ids whose side panel
   * lists this action. Omit to list it beside every page of this plugin.
   */
  pages?: readonly string[];
  run?(context: PluginThreadPanelActionContext): void | Promise<void>;
}

export interface PluginNewThreadPanelProps {
  pluginId: string;
  projectId: string | null;
  params: JsonValue | null;
}

export interface PluginNewThreadPanelActionContext {
  projectId: string | null;
  /** Returns true when the host opened this action's compose-time panel. */
  openPanel(options?: { title?: string; params?: JsonValue }): boolean;
}

export interface PluginNewThreadPanelActionRegistration extends PluginSlotBase {
  title: string;
  /** New Tab category. Defaults to the installed plugin's name. */
  category?: string;
  icon?: string;
  component: ComponentType<PluginNewThreadPanelProps>;
  layout?: 'padded' | 'flush';
  run?(context: PluginNewThreadPanelActionContext): void | Promise<void>;
}

export interface PluginThreadListProps {
  pluginId: string;
  activeThreadId: string | null;
  activeProjectId: string | null;
  isCompactViewport: boolean;
  onNavigate: () => void;
  searchQuery: string;
  experimental_Original: ComponentType;
}

export interface PluginThreadListRegistration extends PluginSlotBase {
  title: string;
  description?: string;
  component: ComponentType<PluginThreadListProps>;
}

export interface PluginThreadHeaderActionProps {
  pluginId: string;
  threadId: string;
  projectId: string;
  isCompactViewport: boolean;
}

export interface PluginThreadHeaderActionRegistration extends PluginSlotBase {
  title: string;
  component: ComponentType<PluginThreadHeaderActionProps>;
}

export interface PluginFileOpenerSource {
  kind: 'workspace' | 'host' | 'thread-storage';
  threadId: string | null;
  environmentId: string | null;
  projectId: string | null;
  hostId?: string;
}

export interface PluginFileOpenerProps {
  pluginId: string;
  path: string;
  source: PluginFileOpenerSource;
  /** 1-based line to reveal when the host opened this preview with --line / preview_file. */
  lineNumber?: number | null;
  experimental_Original: ComponentType;
}

export interface PluginFileOpenerRegistration extends PluginSlotBase {
  title: string;
  extensions: readonly string[];
  component: ComponentType<PluginFileOpenerProps>;
}

export interface PluginMessageDirectiveMessage {
  id: string;
  threadId: string;
  turnId: string | null;
  projectId: string | null;
}

export interface PluginMessageDirectiveProps {
  pluginId: string;
  attributes: Readonly<Record<string, string>>;
  source: string;
  message: PluginMessageDirectiveMessage;
  openWorkspaceFile: ((path: string) => boolean) | null;
  /** Open a relative file using a file opener registered by this plugin. */
  openPreviewFile?: ((path: string, source: 'workspace' | 'thread-storage', openerId?: string) => boolean) | null;
  fence?: { body: string; status: 'streaming' | 'closed'; offset: number };
  renderMarkdown?: (content: string, path: string, storage: boolean) => ReactNode;
}

export interface PluginMessageDirectiveRegistration extends PluginSlotBase {
  /** Hide this navigation card in the assistant beside its own plugin page. */
  hideInAssistant?: boolean;
  /** Also handle top-level Markdown fences whose language matches this id. */
  codeFence?: boolean;
  component: ComponentType<PluginMessageDirectiveProps>;
}

export interface ThreadChatMessageReference {
  id: string;
  threadId: string;
  role: 'user' | 'assistant';
  text: string;
  sourceSeqEnd: number;
}

export interface PluginMessageActionThreadPanelOptions {
  actionId: string;
  title?: string;
  params?: JsonValue;
}

export interface PluginMessageActionContext {
  threadId: string;
  message: ThreadChatMessageReference;
  selectedText?: string;
  openPanel(options: PluginMessageActionThreadPanelOptions): boolean;
}

export interface PluginMessageActionRegistration extends PluginSlotBase {
  title: string;
  icon?: string;
  /** Only show on completed assistant replies in conversations owned by this plugin. */
  scope?: 'owned-replies';
  run: (context: PluginMessageActionContext) => void | Promise<void>;
}

/** Context for a right-click item on an Agents board card. */
export interface PluginAgentCardActionContext {
  sessionId: string;
  projectId: string;
}

export interface PluginAgentCardActionRegistration extends PluginSlotBase {
  title: string;
  icon?: string;
  isAvailable?(context: PluginAgentCardActionContext): boolean;
  run(context: PluginAgentCardActionContext): void | Promise<void>;
}

/** Context for a right-click item on a Modern conversation card. */
export interface PluginThreadCardActionContext {
  threadId: string;
  /** `null` when the thread is not associated with a registered project. */
  projectId: string | null;
}

export interface PluginThreadCardActionRegistration extends PluginSlotBase {
  title: string;
  icon?: string;
  isAvailable?(context: PluginThreadCardActionContext): boolean;
  run(context: PluginThreadCardActionContext): void | Promise<void>;
}

/** Context for a toolbar control on the global or project Agents board. */
export interface PluginAgentsBoardActionContext {
  /** `null` on the cross-project Agents nav. */
  projectId: string | null;
}

export interface PluginAgentsBoardActionRegistration extends PluginSlotBase {
  title: string;
  icon?: string;
  run(context: PluginAgentsBoardActionContext): void | Promise<void>;
}

/**
 * Toolbar toggle on the Agents board that shows or hides the threads this
 * plugin created (`originPluginId` = the plugin). Threads that need user input
 * stay visible. The toggle controls the other threads and remembers the choice.
 */
export interface PluginAgentsBoardThreadToggleRegistration extends PluginSlotBase {
  title: string;
  icon?: string;
}

/** Read-only fleet projection shared with the built-in Agents views. */
export interface PluginFleetMember {
  /** Opaque, kind-qualified key. Pass this to onInspect. */
  key: string;
  kind: 'agent' | 'thread';
  title: string;
  projectId: string;
  status: 'working' | 'needs-you' | 'idle' | 'done' | 'error' | 'unknown';
  /** Done means the process exited, not that its task succeeded. */
  detail: string;
  live: boolean;
  scheduled: boolean;
  /** Display name of the session's harness, shared across thread and CLI surfaces. */
  harness?: string;
  teamId?: string;
}
export interface PluginFleetSchedule {
  key: string;
  title: string;
  projectId: string;
  enabled: boolean;
  nextRunAt: string | null;
  running: boolean;
  /** Configured launch harness; a plan is not a live session. */
  harness?: string;
}
export interface PluginFleetExecution {
  key: string;
  projectId: string;
  title: string;
  state: string;
  needsAttention: boolean;
}
/** A host-owned, live CLI Agent terminal. The attachment is scoped to this session. */
export interface PluginCliAgentTerminalProps {
  pluginId: string;
  projectId: string;
  sessionId: string;
  attachmentId: string;
  profile: string;
  title: string;
  active: boolean;
  /** Relinquish this surface and let the host show its standard terminal. */
  onUnavailable(): void;
}
export interface PluginCliAgentTerminalRegistration extends PluginSlotBase {
  component: ComponentType<PluginCliAgentTerminalProps>;
}

export interface PluginAgentsViewProps {
  projectId: string | null;
  projects: readonly { id: string; name: string; color?: string }[];
  members: readonly PluginFleetMember[];
  schedules: readonly PluginFleetSchedule[];
  executions: readonly PluginFleetExecution[];
  /** Full scoped population, before search. Use for stable spatial layouts; older hosts omit it. */
  population?: {
    members: readonly PluginFleetMember[];
    schedules: readonly PluginFleetSchedule[];
    executions: readonly PluginFleetExecution[];
  };
  includeScheduled: boolean;
  searchQuery: string;
  /** Host resolves only keys in the current scoped population, including search-hidden items. */
  onInspect(key: string): void;
}
export interface PluginAgentsViewRegistration extends PluginSlotBase {
  title: string;
  icon?: string;
  component: ComponentType<PluginAgentsViewProps>;
}

export type PluginTimelineRowStatus = 'pending' | 'completed' | 'error' | 'interrupted';

export interface PluginTimelineRendererRow {
  id: string;
  threadId: string;
  turnId: string | null;
  kind: string;
  toolName: string | null;
  status: PluginTimelineRowStatus;
  startedAt: number;
  completedAt: number | null;
}

export interface PluginTimelineRendererProps {
  row: PluginTimelineRendererRow;
  payload: JsonValue;
  presentation: { label: { pending: string; completed: string }; title?: string; detail?: string } | null;
  thread: { id: string; providerId: string | null };
  Original: ComponentType<Record<never, never>>;
}

export interface PluginTimelineRendererRegistration extends PluginSlotBase {
  kind: string;
  component: ComponentType<PluginTimelineRendererProps>;
}

/** Context handed to a `commandPaletteAction`'s `isAvailable` and `run`. */
export interface PluginCommandPaletteActionContext {
  threadId: string | null;
  projectId: string | null;
  /**
   * Open one of this plugin's `threadPanelAction` components in the current
   * thread's side panel. Returns true when the host accepted the open.
   */
  openPanel(options: PluginMessageActionThreadPanelOptions): boolean;
  /**
   * Navigate to one of this plugin's `navPanel` routes. Returns true when a
   * router consumed the navigation.
   */
  toPluginPanel(path: string, options?: { subPath?: string; replace?: boolean }): boolean;
  /**
   * Focus a ZCC project and, when `tabId` is set, open that plugin project tab.
   * Returns true when a router consumed the navigation.
   */
  toProject(projectId: string, options?: ZccNavigateToProjectOptions): boolean;
}

/**
 * A row in the host command palette (⌘P), listed under Extensions beside
 * core commands. The plugin supplies a title and `run`; the host owns matching.
 */
export interface PluginCommandPaletteActionRegistration extends PluginSlotBase {
  title: string;
  isAvailable?(context: PluginCommandPaletteActionContext): boolean;
  run(context: PluginCommandPaletteActionContext): void | Promise<void>;
}

export interface PluginProviderIconRegistration {
  pluginId: string;
  generation: number;
  providerId: string;
  icon: ComponentType<{ className?: string; size?: number }>;
}

export const PLUGIN_COMPOSER_SCOPE_KINDS = [
  'thread',
  'queued-message',
  'side-chat',
  'new-thread',
  'cli-agent'
] as const;

export type PluginComposerScopeKind = (typeof PLUGIN_COMPOSER_SCOPE_KINDS)[number];

export type PluginComposerScope =
  | { kind: 'thread'; threadId: string }
  | { kind: 'queued-message'; threadId: string; queuedMessageId: string }
  | {
      kind: 'side-chat';
      projectId: string;
      parentThreadId: string;
      tabId: string;
      childThreadId: string | null;
    }
  | { kind: 'new-thread'; projectId: string | null }
  | { kind: 'cli-agent'; projectId: string | null };

export interface ComposerView {
  scope: PluginComposerScope;
  layout: 'expanded' | 'compact' | 'zen';
  draft: { text: string; isEmpty: boolean; attachmentCount: number };
  run: { isRunning: boolean; isSubmitting: boolean };
  /** Selected CLI harness family (`claude`, `codex`, …) when the composer is CLI Agent. */
  familyId?: string;
  /** Selected thread/CLI provider id (`claude-code`, `codex`, …). */
  providerId?: string;
}

/**
 * Advisory spawn overlay a composer customization may attach. The host merges
 * patches at send time; main still authorizes cwd/profile and sanitizes args.
 */
export interface PluginComposerLaunchPatch {
  extraArgs?: string[];
  profileId?: string;
  harnessRouting?: {
    schemaVersion: 1;
    byAdapter: Record<
      string,
      {
        roleTargetId?: string;
        modelTargetId?: string;
        executionState?: 'plan' | 'interactive' | 'accept-edits' | 'autonomous';
      }
    >;
  };
}

export interface ComposerPlusMenuItem {
  id: string;
  label: string;
  icon?: string;
  description?: string;
  disabled?: boolean | ((view: ComposerView) => boolean);
  run(context: { composer: PluginComposerApi; view: ComposerView }): void | Promise<void>;
}

export interface ComposerStructuredDraft {
  text: string;
  mentions: readonly { from: number; to: number; provider: string; id: string; label: string }[];
}

export interface ComposerRichTextSpec {
  effects?: readonly {
    id: string;
    match(text: string): readonly { from: number; to: number }[];
    className: string;
  }[];
  onDraftChange?(draft: ComposerStructuredDraft, view: ComposerView): void;
}

export interface ComposerCustomization {
  id: string;
  pluginId: string;
  generation: number;
  scopes?: readonly PluginComposerScopeKind[];
  actions?: readonly { id: string; component: ComponentType }[];
  banners?: readonly { id: string; chrome?: 'card' | 'bare'; component: ComponentType }[];
  plusMenu?: readonly ComposerPlusMenuItem[];
  richText?: ComposerRichTextSpec;
  /** Chips in the composer meta row (project / environment / permission). */
  meta?: readonly { id: string; component: ComponentType }[];
  /** Fields inside the host-owned Customize launch disclosure. */
  advanced?: readonly { id: string; component: ComponentType }[];
}

export interface PluginComposerTextEffect {
  className: string;
}

export interface PluginComposerMention {
  provider: string;
  id: string;
  label: string;
}

export interface PluginComposerApi {
  scope: PluginComposerScope;
  readonly text: string;
  setText(next: string): void;
  updateText(updater: (current: string) => string): void;
  clear(): void;
  setTextEffect(effect: PluginComposerTextEffect | null): void;
  setInputLock(locked: boolean): void;
  addQuote(text: string): void;
  insertMention(mention: PluginComposerMention): void;
  /** Insert an immutable snapshot at this composer's caret; false when unavailable or over limits. */
  insertContextReference?(reference: import('./context-reference.js').ContextReference): boolean;
  focus(): void;
  /**
   * Overlay spawn options for this plugin. Pass `null` to clear. The host
   * merges every plugin's patch at send; main still authorizes.
   */
  experimental_setLaunchPatch(patch: PluginComposerLaunchPatch | null): void;
  /** Restore prompt metadata; main validates attachment provenance on send. */
  experimental_replacePrompt?(input: readonly import('@zana-ai/zcc-domain/thread-runtime').PromptInput[], sourceThreadId?: string): void;
}

export interface PluginComposerThreadRowStatus {
  icon: string;
  label: string;
  tone?: 'default' | 'running' | 'success' | 'error';
}

/** Status only: no prompts, tool arguments, output, or success claims. */
export interface PluginAgentActivity {
  id: string;
  kind: 'thread' | 'cli';
  state: 'working' | 'idle' | 'needs-you' | 'unknown';
}

export interface PluginAgentActivitySnapshot {
  ready: boolean;
  agents: readonly PluginAgentActivity[];
}

export interface PluginContentScriptContext {
  readonly pluginId: string;
  readonly generation: number;
  readonly signal: AbortSignal;
  /** Initial snapshot then changes. Main shell only; scoped windows receive no agents. Unsubscribe on disposal. */
  readonly experimental_observeAgents?: (listener: (snapshot: PluginAgentActivitySnapshot) => void) => () => void;
  /** This plugin's realtime channel. Unsubscribe on disposal. */
  readonly experimental_onSignal?: (channel: string, listener: (payload: unknown) => void) => () => void;
  readonly experimental_setThreadRowStatus?: (
    threadId: string,
    status: PluginComposerThreadRowStatus | null
  ) => void;
}

export type PluginContentScriptDisposer = () => void | Promise<void>;

export interface PluginContentScriptRegistration extends PluginSlotBase {
  mount(
    context: PluginContentScriptContext
  ): void | PluginContentScriptDisposer | Promise<void | PluginContentScriptDisposer>;
}

export interface PluginAppComposer {
  customize(registration: Omit<ComposerCustomization, 'pluginId' | 'generation'>): void;
}

export interface PluginAppContentScripts {
  register(
    registration: Omit<PluginContentScriptRegistration, 'pluginId' | 'generation'>
  ): void;
}

export interface PluginBrowserPage {
 evaluate(expression:string, options?:{world?:'main'|'isolated'}):Promise<unknown>;
 onMessage(listener:(data:unknown)=>void):()=>void;
}
export interface PluginBrowserComposer {
 insert(reference:import('./context-reference.js').ContextReference):boolean;
 update(resourceId:string, reference:import('./context-reference.js').ContextReference | null):boolean;
 onSubmitted(listener:()=>void):()=>void;
 focus():void;
}
export interface PluginBrowserToolbarActionProps {
 pluginId:string; threadId:string; tabId:string; url:string;
 page:PluginBrowserPage|null; composer:PluginBrowserComposer;
}
export interface PluginBrowserToolbarActionRegistration extends PluginSlotBase {
 title:string; component:ComponentType<PluginBrowserToolbarActionProps>;
}
/** A provider owns its controls and policy. The host mounts only the selected,
 * enabled provider and aborts it on disable, switch, reload or uninstall.
 * Do not also register its audio player as a general content script. */
export interface PluginNotificationSoundProviderRegistration extends PluginSlotBase {
  title: string;
  description?: string;
  component: ComponentType<{ pluginId: string }>;
  mount: PluginContentScriptRegistration['mount'];
}

export interface PluginAppSlots {
  notificationSoundProvider(registration: Omit<PluginNotificationSoundProviderRegistration, 'generation' | 'pluginId'>): void;
  experimental_browserToolbarAction(registration:Omit<PluginBrowserToolbarActionRegistration,'generation'|'pluginId'>):void;
  navPanel(registration: Omit<PluginNavPanelRegistration, 'generation' | 'pluginId'>): void;
  settingsSection(registration: Omit<PluginSettingsSectionRegistration, 'generation' | 'pluginId'>): void;
  homepageSection(registration: Omit<PluginHomepageSectionRegistration, 'generation' | 'pluginId'>): void;
  projectTab(registration: Omit<PluginProjectTabRegistration, 'generation' | 'pluginId'>): void;
  experimental_projectMenuAction(
    registration: Omit<PluginProjectMenuActionRegistration, 'generation' | 'pluginId'>
  ): void;
  experimental_createProjectAction(
    registration: Omit<PluginCreateProjectActionRegistration, 'generation' | 'pluginId'>
  ): void;
  sidebarFooterAction(registration: Omit<PluginSidebarFooterActionRegistration, 'generation' | 'pluginId'>): void;
  projectStatusbarItem(
    registration: Omit<PluginProjectStatusbarItemRegistration, 'generation' | 'pluginId'>
  ): void;
  pendingInteraction(registration: Omit<PluginPendingInteractionRegistration, 'generation' | 'pluginId'>): void;
  threadPanelAction(registration: Omit<PluginThreadPanelActionRegistration, 'generation' | 'pluginId'>): void;
  experimental_newThreadPanelAction(
    registration: Omit<PluginNewThreadPanelActionRegistration, 'generation' | 'pluginId'>
  ): void;
  experimental_threadList(registration: Omit<PluginThreadListRegistration, 'generation' | 'pluginId'>): void;
  experimental_threadHeaderAction(
    registration: Omit<PluginThreadHeaderActionRegistration, 'generation' | 'pluginId'>
  ): void;
  fileOpener(registration: Omit<PluginFileOpenerRegistration, 'generation' | 'pluginId'>): void;
  messageDirective(registration: Omit<PluginMessageDirectiveRegistration, 'generation' | 'pluginId'>): void;
  messageAction(registration: Omit<PluginMessageActionRegistration, 'generation' | 'pluginId'>): void;
  experimental_agentCardAction(
    registration: Omit<PluginAgentCardActionRegistration, 'generation' | 'pluginId'>
  ): void;
  experimental_cliAgentTerminal(registration: Omit<PluginCliAgentTerminalRegistration, 'generation' | 'pluginId'>): void;
  experimental_agentsView(registration: Omit<PluginAgentsViewRegistration, 'generation' | 'pluginId'>): void;
  experimental_threadCardAction(
    registration: Omit<PluginThreadCardActionRegistration, 'generation' | 'pluginId'>
  ): void;
  experimental_agentsBoardAction(
    registration: Omit<PluginAgentsBoardActionRegistration, 'generation' | 'pluginId'>
  ): void;
  experimental_agentsBoardThreadToggle(
    registration: Omit<PluginAgentsBoardThreadToggleRegistration, 'generation' | 'pluginId'>
  ): void;
  experimental_timelineRenderer(
    registration: Omit<PluginTimelineRendererRegistration, 'generation' | 'pluginId' | 'id'>
  ): void;
  commandPaletteAction(
    registration: Omit<PluginCommandPaletteActionRegistration, 'generation' | 'pluginId'>
  ): void;
  experimental_providerIcon(registration: Omit<PluginProviderIconRegistration, 'generation' | 'pluginId'>): void;
}

export interface PluginAppBuilder {
  slots: PluginAppSlots;
  composer: PluginAppComposer;
  contentScripts: PluginAppContentScripts;
}

export type PluginAppSetup = (app: PluginAppBuilder) => void;

export interface PluginAppDefinition {
  readonly __zccPluginApp: true;
  readonly setup: PluginAppSetup;
}

export interface PluginRegistrationSet {
  pluginId: string;
  generation: number;
  navPanels: PluginNavPanelRegistration[];
  settingsSections: PluginSettingsSectionRegistration[];
  notificationSoundProviders: PluginNotificationSoundProviderRegistration[];
  homepageSections: PluginHomepageSectionRegistration[];
  projectTabs: PluginProjectTabRegistration[];
  projectMenuActions: PluginProjectMenuActionRegistration[];
  createProjectActions: PluginCreateProjectActionRegistration[];
  sidebarFooterActions: PluginSidebarFooterActionRegistration[];
  projectStatusbarItems: PluginProjectStatusbarItemRegistration[];
  pendingInteractions: PluginPendingInteractionRegistration[];
  threadPanelActions: PluginThreadPanelActionRegistration[];
  newThreadPanelActions: PluginNewThreadPanelActionRegistration[];
  threadLists: PluginThreadListRegistration[];
  threadHeaderActions: PluginThreadHeaderActionRegistration[];
  browserToolbarActions: PluginBrowserToolbarActionRegistration[];
  fileOpeners: PluginFileOpenerRegistration[];
  messageDirectives: PluginMessageDirectiveRegistration[];
  messageActions: PluginMessageActionRegistration[];
  agentCardActions: PluginAgentCardActionRegistration[];
  threadCardActions: PluginThreadCardActionRegistration[];
  agentsBoardActions: PluginAgentsBoardActionRegistration[];
  agentsBoardThreadToggles: PluginAgentsBoardThreadToggleRegistration[];
  cliAgentTerminals: PluginCliAgentTerminalRegistration[];
  agentsViews: PluginAgentsViewRegistration[];
  timelineRenderers: PluginTimelineRendererRegistration[];
  commandPaletteActions: PluginCommandPaletteActionRegistration[];
  providerIcons: PluginProviderIconRegistration[];
  composerCustomizations: ComposerCustomization[];
  contentScripts: PluginContentScriptRegistration[];
}

export interface PluginSettingsState {
  values: Record<string, string | number | boolean> | undefined;
  isLoading: boolean;
}

export type PluginRealtimeConnectionState = 'connecting' | 'connected' | 'reconnecting';

/**
 * Where plugin UI renders: the main window, a per-project window, or a
 * detachable project tab open in its own window (`plugin-view`).
 */
export type ZccSurface = 'main' | 'project-window' | 'plugin-view';

export interface ZccContext {
  /** Opaque resource selection for this plugin page or detached window; not a filesystem grant. */
  resourceId?: string;
  /** Changes for each main-window resource navigation, including repeated requests for the same resource. */
  resourceRequestId?: string;
  projectId: string | null;
  threadId: string | null;
  /** Absent on hosts that predate detachable tabs. */
  surface?: ZccSurface;
  /**
   * True when this page sits beside a host side panel, so `openPanelAgent`
   * and `openPanelTool` can show tabs there. Absent or false elsewhere
   * (thread-panel tabs, older hosts). Nav pages, project tabs and detached
   * plugin windows share the host's rail and tabbed panel, including web hosts.
   */
  sidePanel?: boolean;
  /**
   * With `sidePanel`, whether that panel is showing right now, whatever tab it
   * shows. Absent on hosts that predate it.
   */
  sidePanelOpen?: boolean;
}

/** How much a window badge should stand out: `danger` for work that could hurt, `warning` for the unknown. */
export type ZccWindowTitleTone = 'neutral' | 'warning' | 'danger';

/**
 * What a plugin's own window shows in its title strip and OS title (see `useWindowTitle`).
 * The host trims each part and caps `title` at 120, `detail` at 80 and `badge` at 24 characters.
 */
export interface ZccWindowTitle {
  /** Replaces the tab label, e.g. "Agentforce · Help". */
  title: string;
  /** Follows the project name, e.g. the account or environment in use. */
  detail?: string;
  /** A short risk marker shown as a pill and leading the OS title, e.g. "Production". */
  badge?: string;
  /** Defaults to `neutral`. */
  tone?: ZccWindowTitleTone;
}

export interface ZccPanelScope {
  /** Stable page resource identity. Does not grant access to that resource. */
  id: string;
  /** Optional view identity, e.g. a tool group within the resource. */
  view?: string;
  /**
   * Project the resource belongs to, for a page without its own project (a
   * global nav page with a project picker). The side panel's new conversations
   * and tools then run in that project. Ignored on project tabs, whose project
   * always wins. A preselection only: main authorizes the project on create.
   */
  projectId?: string;
}

/** A plugin item the user pins as a top-bar tab. */
export interface ZccPinnedItem {
  /**
   * Opaque to the host, at most 256 characters, no control characters. Also the
   * page route's `subPath` (URL-encoded) and the `setPanelScope` id, so one key
   * identifies the item everywhere. It names the item; it never grants access.
   */
  itemKey: string;
  /** Tab label, at most 120 characters, no control characters. */
  title: string;
  /** Short host-known icon token (letters, digits, `_`, `-`; at most 32), never a URL. */
  icon?: string;
  /** Project the item belongs to. Used when registered; otherwise the host uses the current project. */
  projectId?: string;
}

/** What a page can tell the host about a pinned item without the host calling the page. */
export interface ZccPinnedItemUpdate {
  /** New tab label, validated like `ZccPinnedItem.title`. */
  title?: string;
  /** `false` marks the item gone, so its tab shows as unavailable. */
  available?: boolean;
}

export type ZccPageContext = import('@zana-ai/zcc-domain/thread-runtime').PluginPageResource;

export interface ZccNavigate {
  toThread(threadId: string): void;
  toProject(projectId: string, options?: ZccNavigateToProjectOptions): void;
  toPluginPanel(path: string, options?: { subPath?: string; replace?: boolean }): void;
  toCompose(options?: { initialPrompt?: string; focusPrompt?: boolean }): void;
  /**
   * Open one of this plugin's thread-panel actions beside the conversation.
   * `threadId` hints which conversation owns the panel when the URL does not.
   * The host prefers the visible side panel over this hint.
   */
  openThreadPanel(options: {
    actionId: string;
    title?: string;
    params?: JsonValue;
    threadId?: string;
  }): boolean;
  /**
   * Show a conversation in the agent tab of this plugin page's side panel,
   * focusing its tab when one is already open. With `draft`, open the panel's
   * composer prefilled with `draft.prompt` instead: the user picks the harness
   * and model and sends it, and the thread is bound to this page like any
   * panel conversation. False when the page has no side panel (nested thread
   * tools or older hosts; hosts before drafts also return false for a
   * draft); fall back to `openThreadPanel`, `toThread` or `toCompose`.
   */
  supportsContextReferences?: true;
  /** Adds a copied snapshot to the owning thread's draft, without sending. */
  addThreadContext?(reference: import('./context-reference.js').ContextReference): boolean;
  /** Conversations linked to the record currently published by this mounted plugin page. */
  recordConversations?(view: string): Promise<readonly { id: string; title: string | null; projectId: string }[]>;
  onRecordConversationsChanged?(listener: () => void): () => void;
  openPanelAgent(options: ZccPanelAgentOptions): boolean;
  /**
   * Open one of this plugin's `threadPanelAction` tabs in this page's side
   * panel; the action must list `'plugin-page'` in `scopes` (and this page in
   * `pages`, when set). An open tab for the same action is focused and given
   * the new `params` instead of duplicated. False when the page has no side
   * panel (`useZccContext().sidePanel` is not true) or the action does not
   * match. Absent on older hosts.
   */
  openPanelTool?(options: ZccPanelToolOptions): boolean;
  /** Open an HTTP(S) URL in the owning page's desktop browser panel. False when no browser can handle it. */
  openPanelBrowser?(url: string): boolean;
  /** Select the resource whose independent host side panel this page displays. Null restores the page default. */
  setPanelScope?(scope: ZccPanelScope | null): void;
  /**
   * Pin an item of this page as a top-bar tab. Call it only from a click or key
   * handler: the host requires transient user activation. The host binds the
   * plugin and page, and takes the project from `projectId` when it is registered (or the window's locked project), else the current selection. Pinning
   * the same item again keeps one tab. False without a user gesture, for
   * invalid input, an unknown project, over the tab caps (20 plugin tabs in
   * total, 10 per plugin; the host shows an error toast), in a plugin view
   * window, or on older hosts (absent).
   */
  pinTab?(item: ZccPinnedItem): boolean;
  /** Remove this plugin's tab for `itemKey`. Never touches another plugin's tabs or deletes the item. */
  unpinTab?(itemKey: string): void;
  /** Whether this plugin has a tab pinned for `itemKey`, in any project. */
  isPinned?(itemKey: string): boolean;
  /** Called when this plugin's pinned tabs change, including a close by the user. Returns an unsubscribe. */
  onPinnedChange?(callback: () => void): () => void;
  /**
   * Tell the host a pinned item's title changed or the item is gone. Only this
   * plugin's own tabs are updated; the state lives in memory and is not saved.
   */
  updatePinnedItem?(itemKey: string, update: ZccPinnedItemUpdate): void;
  /**
   * Publish the page/resource beside the assistant, independently of panel ownership.
   * Update on navigation (including list/settings states); clear on unmount.
   * Every message captures lightweight identity and its optional mention reference,
   * retaining the target through queueing and retries. The agent reads live content
   * on demand with page_context_read through this plugin's server provider;
   * resource ids/paths never grant file access.
   * Absent on older hosts, which still supply basic plugin/page identity.
   */
  setPageContext?(context: ZccPageContext | null): void;
  /**
   * Open one of this plugin's `detachable` project tabs in its own window, or
   * focus that window when it is already open. Resolves `false` outside the
   * desktop app or when the tab is not detachable. Absent on older hosts.
   */
  openInWindow?(projectId: string, options?: ZccNavigateToProjectOptions & { resourceId?: string }): Promise<boolean>;
}

/** Why a pasted deep link was not routed. `unavailable` outside the desktop app and on older hosts. */
export type ZccDeepLinkRejectReason =
  | 'unavailable'
  | 'not-a-string'
  | 'too-long'
  | 'control-characters'
  | 'malformed'
  | 'wrong-scheme'
  | 'bad-plugin-id'
  | 'bad-route'
  | 'bad-query'
  | 'bad-encoding'
  | 'payload-too-long';

export type ZccDeepLinkOpenResult =
  | { ok: true; pluginId: string; route: string }
  | { ok: false; reason: ZccDeepLinkRejectReason };

/**
 * Links of the form `<base>plugin/<pluginId>/<route>?d=<payload>`. A link never
 * performs an action: the host routes `(route, payload)` to the plugin's handler
 * and the plugin must show its own confirmation before acting. `payload` is an
 * opaque, untrusted string (at most 4096 characters, no whitespace or control
 * characters); treat it like any user-pasted input.
 */
export interface ZccDeepLinks {
  /**
   * The link prefix for this build: `zana://` when packaged, `zana-dev://` in
   * `pnpm run dev`, null where links are not supported (E2E, web, older hosts).
   * Build a link as `${base}plugin/${pluginId}/${route}?d=${encodeURIComponent(payload)}`.
   */
  base(): string | null;
  /**
   * Receive links for `route` (lowercase `[a-z0-9-]` segments joined by `/`,
   * without leading or trailing slash). Links that arrived before a handler for
   * the route was registered (for example the plugin view was not mounted yet)
   * are queued by the host for a short time and delivered on registration, in
   * order. Returns an unsubscribe function; call it on unmount.
   */
  on(route: string, handler: (payload: string | null) => void): () => void;
  /**
   * Validate and route a pasted link (any known scheme, for example from an
   * "Open link" field). The host re-validates; the link may name any plugin.
   */
  open(rawLink: string): Promise<ZccDeepLinkOpenResult>;
}

/** A `'plugin-page'` thread-panel action to show in the page's side panel. */
export interface ZccPanelToolOptions {
  actionId: string;
  /** Tab label. Defaults to the action's title. */
  title?: string;
  params?: JsonValue;
}

/** A conversation to show, or a draft to prefill the side panel's composer with. */
export type ZccPanelAgentOptions =
  | { threadId: string; title?: string }
  | {
      /**
       * `projectId` preselects the composer's project; the user can still change it.
       * `view` is what the conversation is about, in the page's route form (e.g. a
       * doc id); it is recorded as the agent's starting view in place of the page's
       * current route, so a page without routes (a project tab) can still name it.
       */
      draft: { prompt: string; bot?: { contributorId: string; botId: string; recordKind: string; connectionLabel: string }; projectId?: string; view?: string; selection?: import('./editor-selection.js').EditorSelection; references?: readonly import('./context-reference.js').ContextReference[] };
      title?: string;
    };

export interface ThreadChatMessageAction {
  id: string;
  title: string;
  icon?: string;
  roles?: readonly ('user' | 'assistant')[];
  run(message: ThreadChatMessageReference): void | Promise<void>;
}

export interface ThreadChatProps {
  threadId: string;
  variant?: 'full' | 'compact' | 'timeline';
  layout?: 'contained' | 'document';
  focusRequest?: number;
  permissionPolicy?: 'inherit' | 'editable';
  className?: string;
  leadingContent?: ReactNode;
  messageActions?: readonly ThreadChatMessageAction[];
  includePluginMessageActions?: boolean;
}

export interface MarkdownProps {
  content: string;
  className?: string;
  /** Show the Library's formatted editor. Changes are returned as Markdown for the caller to save. */
  editor?: {
    label: string;
    onChange: (markdown: string) => void;
    disabled?: boolean;
    placeholder?: string;
  };
}

export interface NewThreadComposerProps {
  defaultProjectId?: string;
  defaultProviderId?: string;
  defaultModel?: string;
  initialPrompt?: string;
  placeholder?: string;
  layout?: 'contained' | 'document';
  focusRequest?: number;
  className?: string;
  draftKey?: string;
  onSubmit: (request: { projectId: string; providerId: string; input: unknown[] }) => void | Promise<void>;
}

export type HarnessRoutingEditorPatch = {
  providerTargetId?: string;
  modelTargetId?: string;
  executionState?: 'plan' | 'interactive' | 'accept-edits' | 'autonomous';
};

/** Props for the host-rendered harness routing editor (same editor Core Project settings uses). */
export interface HarnessRoutingEditorProps {
  descriptors: readonly import('@zana-ai/zcc-domain/harness-adapter').HarnessAdapterDescriptor[];
  value: import('@zana-ai/zcc-domain/product').HarnessModelRoutingV1 | undefined;
  onChange(adapterId: import('@zana-ai/zcc-domain/product').HarnessFamily, patch: HarnessRoutingEditorPatch): void;
  /** Label of the inherit option. Defaults to "Use global default". */
  inheritLabel?: string;
  /** Shows skeletons instead of rows while descriptors or the value load. */
  loading?: boolean;
  /** Optional harness picker above the rows; `''` is the inherit option. */
  defaultHarness?: {
    value: string;
    onChange(adapterId: string): void;
  };
  /** Rendered above the rows, e.g. an error banner. */
  notice?: ReactNode;
  /** Row copy for what these settings apply to. Defaults to Zana's project-settings wording. */
  rowCopy?: HarnessRoutingEditorRowCopy;
}

export interface HarnessRoutingEditorRowCopy {
  /** Accessible name of a row's expand button, given the harness label. */
  expandLabel(harnessLabel: string): string;
  /** Line under the harness name. */
  blurb: string;
  /** Shown when a harness has no launch fields to set. */
  empty: string;
}

/** A plugin's stored AI-harness override at one scope (see `zcc.sdk.harnessRouting`). */
export type PluginHarnessOverride = import('@zana-ai/zcc-domain/product').PluginHarnessOverrideV1;

export interface PluginRpcClient {
  call(method: string, args?: unknown): Promise<unknown>;
}

export interface PluginSidebarThread {
  id: string;
  projectId: string;
  title: string | null;
  providerId: string;
  status: string;
  createdAt: number;
  updatedAt?: number;
  pinnedAt?: number | null;
  pinOrder?: number | null;
  hasPendingInteraction?: boolean;
  lastReadSeq?: number | null;
  maxSeq?: number;
  branchName?: string | null;
}

/** Bounded project display projection: no paths, hosts or remote details. */
export interface PluginAppProject {
  id: string;
  name: string;
  icon?: ProjectIcon;
  /** Palette color only; absent when unset or not a palette value. */
  color?: ProjectColor;
  quickAgent?: boolean;
}

export interface PluginProjectsState {
  status: 'loading' | 'ready';
  projects: PluginAppProject[];
}

/** Opens the host's own Icon + Color editor for a project. The plugin never writes project data. */
export interface PluginProjectAppearanceMenu {
  open(projectId: string, at: { x: number; y: number }): void;
}

export interface PluginSidebarThreadActions {
  open(threadId: string): void;
  openNewThread(options?: { projectId?: string }): void;
  setPinned(threadId: string, pinned: boolean): Promise<void>;
  setRead(threadId: string, read: boolean): Promise<void>;
  rename(threadId: string, title: string): Promise<void>;
  archive(threadId: string): Promise<void>;
  stop(threadId: string): Promise<void>;
  closeFollowup(threadId: string): Promise<void>;
}

export interface PluginSdkApp {
  definePluginApp(setup: PluginAppSetup): PluginAppDefinition;
  useRpc(): PluginRpcClient;
  useRealtime(channel: string, handler: (payload: unknown) => void): void;
  useRealtimeConnectionState(): PluginRealtimeConnectionState;
  useSettings(): PluginSettingsState;
  useZccContext(): ZccContext;
  useZccNavigate(): ZccNavigate;
  /** Deep links for the calling plugin. Absent on hosts that predate them. */
  useZccDeepLinks?(): ZccDeepLinks;
  useWindowTitle(title: ZccWindowTitle | null | undefined): void;
  /** Await durable document/run handoff before a detached window closes. Rejection keeps it open. */
  useWindowCloseHandler?(handler: ((signal: AbortSignal) => void | Promise<void>) | null): void;
  useComposer(): PluginComposerApi;
  useComposerView(): ComposerView;
  experimental_useSidebarThreads(): { status: 'loading' | 'ready' | 'error'; threads: PluginSidebarThread[]; projects: { id: string; name: string }[] };
  experimental_useProjects(): PluginProjectsState;
  experimental_useProjectAppearanceMenu(): PluginProjectAppearanceMenu;
  experimental_useSidebarThreadActions(): PluginSidebarThreadActions;
  experimental_useSidebarThreadPullRequest(threadId: string): {
    isLoading: boolean;
    pullRequest: unknown | null;
  };
  experimental_useSidebarThreadSplit(threadId: string): {
    isAvailable: boolean;
    splitProps: HTMLAttributes<HTMLElement>;
    layout: null;
    openInSplit?: () => void;
    consumeClick?: () => boolean;
  };
  ThreadChat: ComponentType<ThreadChatProps>;
  Markdown: ComponentType<MarkdownProps>;
  experimental_MachineSetup?: ComponentType<{ onClose(): void }>;
  experimental_NewThreadComposer: ComponentType<NewThreadComposerProps>;
  experimental_HarnessRoutingEditor: ComponentType<HarnessRoutingEditorProps>;
  /** Host-only toast helper; not a public SDK export. */
  toast?(message: string, kind?: 'info' | 'error'): void;
}

export function emptyRegistrationSet(pluginId: string, generation: number): PluginRegistrationSet {
  return {
    pluginId,
    generation,
    navPanels: [],
    settingsSections: [],
    notificationSoundProviders: [],
    homepageSections: [],
    projectTabs: [],
    projectMenuActions: [],
    createProjectActions: [],
    sidebarFooterActions: [],
    projectStatusbarItems: [],
    pendingInteractions: [],
    threadPanelActions: [],
    newThreadPanelActions: [],
    threadLists: [],
    threadHeaderActions: [],
    browserToolbarActions: [],
    fileOpeners: [],
    messageDirectives: [],
    messageActions: [],
    agentCardActions: [],
    threadCardActions: [],
    agentsBoardActions: [],
    agentsBoardThreadToggles: [],
    cliAgentTerminals: [],
    agentsViews: [],
    timelineRenderers: [],
    commandPaletteActions: [],
    providerIcons: [],
    composerCustomizations: [],
    contentScripts: []
  };
}

function requireSlotId(kind: string, value: unknown): string {
  if (typeof value !== 'string' || !PLUGIN_SLOT_ID_PATTERN.test(value)) {
    throw new Error(`${kind}: "id" must match ${String(PLUGIN_SLOT_ID_PATTERN)}, got ${JSON.stringify(value)}`);
  }
  return value;
}

function requireUniqueId(kind: string, seen: Set<string>, id: string): void {
  if (seen.has(id)) throw new Error(`${kind}: duplicate id ${JSON.stringify(id)}`);
  seen.add(id);
}

function validateWorkMode(kind: string, mode: PluginWorkModeRegistration): PluginWorkModeRegistration {
  const sidebar = requireComponent<PluginWorkModeRegistration['sidebar']>(kind, 'experimental_workMode.sidebar', mode.sidebar);
  const value: PluginWorkModeRegistration = { sidebar };
  if (mode.sidebarLabel !== undefined) {
    const label = requireNonEmptyString(kind, 'sidebarLabel', mode.sidebarLabel);
    if (label.length > 80) throw new Error(`${kind}: sidebarLabel too long`);
    value.sidebarLabel = label;
  }
  if (mode.supportsRecordContext !== undefined) {
    if (typeof mode.supportsRecordContext !== 'boolean') throw new Error(`${kind}: supportsRecordContext must be a boolean`);
    value.supportsRecordContext = mode.supportsRecordContext;
  }
  if (mode.destinations !== undefined) {
    if (!Array.isArray(mode.destinations) || !mode.destinations.length || mode.destinations.length > 40) {
      throw new Error(`${kind}: work mode destinations must contain 1–40 entries`);
    }
    const ids = new Set<string>();
    value.destinations = mode.destinations.map(destination => {
      if (!destination || typeof destination.id !== 'string' || destination.id.length > 80
        || !PLUGIN_SLOT_ID_PATTERN.test(destination.id) || ids.has(destination.id)) {
        throw new Error(`${kind}: invalid or duplicate work mode destination id`);
      }
      ids.add(destination.id);
      const label = requireNonEmptyString(kind, 'destination label', destination.label);
      if (label.length > 80) throw new Error(`${kind}: destination label too long`);
      return { id: destination.id, label, ...(typeof destination.visible === 'boolean' ? { visible: destination.visible } : {}), ...(typeof destination.icon === 'string' ? { icon: destination.icon } : {}) };
    });
  }
  if (mode.basicHome !== undefined) {
    const home = value.destinations?.find(destination => destination.id === mode.basicHome);
    if (!home || home.visible === false) throw new Error(`${kind}: basicHome must name a visible work mode destination`);
    value.basicHome = home.id;
  }
  for (const key of ['destinationPath', 'destinationForPath', 'listConnections'] as const) {
    if (mode[key] !== undefined && typeof mode[key] !== 'function') throw new Error(`${kind}: invalid work mode ${key}`);
  }
  if (mode.destinationPath) value.destinationPath = mode.destinationPath;
  if (mode.destinationForPath) value.destinationForPath = mode.destinationForPath;
  if (mode.listConnections) value.listConnections = mode.listConnections;
  return value;
}

function requireNonEmptyString(kind: string, field: string, value: unknown): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error(`${kind}: "${field}" must be a non-empty string`);
  }
  return value;
}

function requireOptionalString(kind: string, field: string, value: unknown): string | undefined {
  if (value !== undefined && typeof value !== 'string') {
    throw new Error(`${kind}: "${field}" must be a string when set`);
  }
  return value;
}

function requireComponent<T>(kind: string, field: string, value: unknown): T {
  if (typeof value !== 'function') {
    throw new Error(`${kind}: "${field}" must be a React component function`);
  }
  return value as T;
}

function requireLayout(kind: string, value: unknown): 'padded' | 'flush' | undefined {
  if (value === undefined) return undefined;
  if (value !== 'padded' && value !== 'flush') {
    throw new Error(`${kind}: "layout" must be "padded" or "flush"`);
  }
  return value;
}

function requireThreadPanelPages(
  kind: string,
  value: unknown,
  scopes: readonly PluginThreadPanelScope[] | undefined
): readonly string[] | undefined {
  if (value === undefined) return undefined;
  if (!scopes?.includes('plugin-page')) {
    throw new Error(`${kind}: "pages" needs "plugin-page" in "scopes"`);
  }
  if (!Array.isArray(value) || value.length === 0 || value.some((item) => typeof item !== 'string' || !item.trim())) {
    throw new Error(`${kind}: "pages" must be a non-empty array of page ids`);
  }
  return [...new Set(value.map((item: string) => item.trim()))];
}

function requireThreadPanelScopes(
  kind: string,
  value: unknown
): readonly PluginThreadPanelScope[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length === 0) {
    throw new Error(`${kind}: "scopes" must be a non-empty array of "thread" | "agent-session" | "plugin-page"`);
  }
  const allowed = new Set<string>(PLUGIN_THREAD_PANEL_SCOPES);
  const out: PluginThreadPanelScope[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (typeof item !== 'string' || !allowed.has(item)) {
      throw new Error(`${kind}: "scopes" must be a non-empty array of "thread" | "agent-session" | "plugin-page"`);
    }
    if (seen.has(item)) continue;
    seen.add(item);
    out.push(item as PluginThreadPanelScope);
  }
  return out;
}

export function collectPluginApp(
  pluginId: string,
  generation: number,
  definition: PluginAppDefinition
): PluginRegistrationSet {
  const set = emptyRegistrationSet(pluginId, generation);
  const stamp = <T extends object>(row: T): T & { generation: number; pluginId: string } => ({
    ...row,
    generation,
    pluginId
  });
  const seen = {
    homepageSection: new Set<string>(),
    settingsSection: new Set<string>(),
    notificationSoundProvider: new Set<string>(),
    navPanel: new Set<string>(),
    projectTab: new Set<string>(),
    projectMenuAction: new Set<string>(),
    createProjectAction: new Set<string>(),
    threadPanelAction: new Set<string>(),
    newThreadPanelAction: new Set<string>(),
    composerCustomization: new Set<string>(),
    pendingInteraction: new Set<string>(),
    sidebarFooterAction: new Set<string>(),
    projectStatusbarItem: new Set<string>(),
    threadList: new Set<string>(),
    threadHeaderAction: new Set<string>(),
    browserToolbarAction: new Set<string>(),
    fileOpener: new Set<string>(),
    messageDirective: new Set<string>(),
    messageAction: new Set<string>(),
    agentCardAction: new Set<string>(),
    threadCardAction: new Set<string>(),
    agentsBoardAction: new Set<string>(),
    agentsBoardThreadToggle: new Set<string>(),
    cliAgentTerminal: new Set<string>(),
    agentsView: new Set<string>(),
    timelineRenderer: new Set<string>(),
    commandPaletteAction: new Set<string>(),
    providerIcon: new Set<string>(),
    contentScript: new Set<string>()
  };

  definition.setup({
    slots: {
      homepageSection: (registration) => {
        const kind = 'slots.homepageSection';
        const id = requireSlotId(kind, registration.id);
        requireUniqueId(kind, seen.homepageSection, id);
        set.homepageSections.push(
          stamp({
            id,
            title: requireNonEmptyString(kind, 'title', registration.title),
            component: requireComponent(kind, 'component', registration.component)
          })
        );
      },
      notificationSoundProvider: (registration) => {
        const kind = 'slots.notificationSoundProvider';
        const id = requireSlotId(kind, registration.id);
        requireUniqueId(kind, seen.notificationSoundProvider, id);
        if (typeof registration.mount !== 'function') throw new Error(`${kind}: "mount" must be a function`);
        set.notificationSoundProviders.push(stamp({
          id,
          title: requireNonEmptyString(kind, 'title', registration.title),
          description: requireOptionalString(kind, 'description', registration.description),
          component: requireComponent(kind, 'component', registration.component),
          mount: registration.mount
        }));
      },
      settingsSection: (registration) => {
        const kind = 'slots.settingsSection';
        const id = requireSlotId(kind, registration.id);
        requireUniqueId(kind, seen.settingsSection, id);
        const title = requireOptionalString(kind, 'title', registration.title);
        const description = requireOptionalString(kind, 'description', registration.description);
        const { experimental_showInMachines, experimental_machineRows, experimental_machineSetup } = registration;
        if (experimental_machineSetup !== undefined && typeof experimental_machineSetup !== 'boolean' && experimental_machineSetup !== 'configure') {
          throw new Error(`${kind}: invalid experimental_machineSetup`);
        }
        if (experimental_machineSetup && (title !== undefined || experimental_machineSetup === 'configure') && !title?.trim()) {
          throw new Error(`${kind}: machine setup requires a title`);
        }
        if (experimental_machineRows !== undefined && typeof experimental_machineRows !== 'function') {
          throw new Error(`${kind}: experimental_machineRows must be a React component function`);
        }
        if (experimental_showInMachines !== undefined && typeof experimental_showInMachines !== 'boolean') {
          throw new Error(`${kind}: experimental_showInMachines must be a boolean`);
        }
        set.settingsSections.push(
          stamp({
            id,
            ...(experimental_showInMachines !== undefined ? { experimental_showInMachines } : {}),
            ...(experimental_machineSetup ? { experimental_machineSetup } : {}),
            ...(experimental_machineRows ? { experimental_machineRows } : {}),
            ...(title !== undefined ? { title } : {}),
            ...(description !== undefined ? { description } : {}),
            component: requireComponent(kind, 'component', registration.component)
          })
        );
      },
      navPanel: (registration) => {
        const kind = 'slots.navPanel';
        const id = requireSlotId(kind, registration.id);
        requireUniqueId(kind, seen.navPanel, id);
        const path = registration.path ?? id;
        if (!PLUGIN_SLOT_ID_PATTERN.test(path)) {
          throw new Error(
            `${kind}: "path" must match ${String(PLUGIN_SLOT_ID_PATTERN)} (it becomes a URL segment), got ${JSON.stringify(path)}`
          );
        }
        if (registration.headerContent !== undefined && typeof registration.headerContent !== 'function') {
          throw new Error(`${kind}: "headerContent" must be a React component function when set`);
        }
        if (
          registration.experimental_sidebarAccessory !== undefined &&
          typeof registration.experimental_sidebarAccessory !== 'function'
        ) {
          throw new Error(`${kind}: "experimental_sidebarAccessory" must be a React component function when set`);
        }
        if (
          registration.experimental_basicSidebarSection !== undefined &&
          typeof registration.experimental_basicSidebarSection !== 'function'
        ) {
          throw new Error(`${kind}: "experimental_basicSidebarSection" must be a React component function when set`);
        }
        if (registration.experimental_sidebarSection !== undefined && typeof registration.experimental_sidebarSection !== 'function') {
          throw new Error(`${kind}: "experimental_sidebarSection" must be a React component function when set`);
        }
        if (registration.experimental_activityPanel !== undefined && typeof registration.experimental_activityPanel !== 'function') {
          throw new Error(`${kind}: "experimental_activityPanel" must be a React component function when set`);
        }
        if (
          registration.placement !== undefined &&
          !PLUGIN_NAV_PANEL_PLACEMENTS.includes(registration.placement)
        ) {
          throw new Error(`${kind}: "placement" must be "sidebar", "extensions", or "unlisted"`);
        }
        const directory = validateProfileBotDirectory(kind, registration.experimental_profileBots);
        const basicHomeFor = registration.experimental_basicHomeFor;
        if (basicHomeFor !== undefined && (typeof basicHomeFor !== 'string' || !PLUGIN_SLOT_ID_PATTERN.test(basicHomeFor))) {
          throw new Error(`${kind}: "experimental_basicHomeFor" must be a View ID`);
        }
        const workMode = registration.experimental_workMode;
        if (workMode !== undefined && (!workMode || registration.placement === 'extensions')) {
          throw new Error(`${kind}: work modes require a standalone plugin page`);
        }
        const registeredMode = workMode && validateWorkMode(kind, workMode);
        set.navPanels.push(
          stamp({
            id,
            title: requireNonEmptyString(kind, 'title', registration.title),
            icon: requireNonEmptyString(kind, 'icon', registration.icon),
            path,
            ...(registration.placement ? { placement: registration.placement } : {}),
            component: requireComponent(kind, 'component', registration.component),
            ...(registration.experimental_basicSidebarSection ? { experimental_basicSidebarSection: registration.experimental_basicSidebarSection } : {}),
            ...(registration.experimental_sidebarSection ? { experimental_sidebarSection: registration.experimental_sidebarSection } : {}),
            ...(registration.experimental_activityPanel ? { experimental_activityPanel: registration.experimental_activityPanel } : {}),
            ...(registration.experimental_sidebarAccessory
              ? { experimental_sidebarAccessory: registration.experimental_sidebarAccessory }
              : {}),
            ...(registration.headerContent ? { headerContent: registration.headerContent } : {}),
            ...(directory ? { experimental_profileBots: directory } : {}),
            ...(basicHomeFor ? { experimental_basicHomeFor: basicHomeFor } : {}),
            ...(registeredMode ? { experimental_workMode: registeredMode } : {})
          })
        );
      },
      projectTab: (registration) => {
        const kind = 'slots.projectTab';
        const id = requireSlotId(kind, registration.id);
        requireUniqueId(kind, seen.projectTab, id);
        set.projectTabs.push(stamp(registration));
      },
      experimental_projectMenuAction: (registration) => {
        const kind = 'slots.experimental_projectMenuAction';
        const id = requireSlotId(kind, registration.id);
        requireUniqueId(kind, seen.projectMenuAction, id);
        if (registration.placement !== 'project' && registration.placement !== 'workspace') {
          throw new Error(`${kind}: "placement" must be "project" or "workspace"`);
        }
        if (typeof registration.run !== 'function') {
          throw new Error(`${kind}: "run" must be a function`);
        }
        if (registration.titleForProject !== undefined && typeof registration.titleForProject !== 'function') {
          throw new Error(`${kind}: "titleForProject" must be a function`);
        }
        set.projectMenuActions.push(
          stamp({
            id,
            title: requireNonEmptyString(kind, 'title', registration.title),
            ...(registration.titleForProject ? { titleForProject: registration.titleForProject } : {}),
            ...(registration.icon !== undefined
              ? { icon: requireNonEmptyString(kind, 'icon', registration.icon) }
              : {}),
            placement: registration.placement,
            run: registration.run
          })
        );
      },
      experimental_createProjectAction: (registration) => {
        const kind = 'slots.experimental_createProjectAction';
        const id = requireSlotId(kind, registration.id);
        requireUniqueId(kind, seen.createProjectAction, id);
        if (typeof registration.run !== 'function') {
          throw new Error(`${kind}: "run" must be a function`);
        }
        if (registration.component !== undefined) {
          requireComponent(kind, 'component', registration.component);
        }
        set.createProjectActions.push(
          stamp({
            id,
            title: requireNonEmptyString(kind, 'title', registration.title),
            ...(registration.icon !== undefined
              ? { icon: requireNonEmptyString(kind, 'icon', registration.icon) }
              : {}),
            ...(registration.component !== undefined ? { component: registration.component } : {}),
            run: registration.run
          })
        );
      },
      sidebarFooterAction: (registration) => {
        const kind = 'slots.sidebarFooterAction';
        const id = requireSlotId(kind, registration.id);
        requireUniqueId(kind, seen.sidebarFooterAction, id);
        if (typeof registration.run !== 'function') {
          throw new Error(`${kind}: "run" must be a function`);
        }
        set.sidebarFooterActions.push(
          stamp({
            id,
            title: requireNonEmptyString(kind, 'title', registration.title),
            icon: requireNonEmptyString(kind, 'icon', registration.icon),
            run: registration.run
          })
        );
      },
      projectStatusbarItem: (registration) => {
        const kind = 'slots.projectStatusbarItem';
        const id = requireSlotId(kind, registration.id);
        requireUniqueId(kind, seen.projectStatusbarItem, id);
        const align = registration.align ?? 'right';
        if (align !== 'left' && align !== 'right') {
          throw new Error(`${kind}: "align" must be "left" or "right"`);
        }
        if (registration.item !== undefined) {
          requireComponent(kind, 'item', registration.item);
        }
        if (registration.component !== undefined) {
          requireComponent(kind, 'component', registration.component);
        }
        if (registration.run !== undefined && typeof registration.run !== 'function') {
          throw new Error(`${kind}: "run" must be a function when set`);
        }
        const label = requireOptionalString(kind, 'label', registration.label);
        if (!registration.item && (label === undefined || label.length === 0)) {
          throw new Error(`${kind}: "label" is required unless "item" is set`);
        }
        if (
          registration.order !== undefined &&
          (typeof registration.order !== 'number' || !Number.isFinite(registration.order))
        ) {
          throw new Error(`${kind}: "order" must be a finite number when set`);
        }
        const tooltip = requireOptionalString(kind, 'tooltip', registration.tooltip);
        set.projectStatusbarItems.push(
          stamp({
            id,
            align,
            ...(registration.order !== undefined ? { order: registration.order } : {}),
            ...(tooltip !== undefined ? { tooltip } : {}),
            ...(registration.icon !== undefined
              ? { icon: requireNonEmptyString(kind, 'icon', registration.icon) }
              : {}),
            ...(label !== undefined && label.length > 0 ? { label } : {}),
            ...(registration.item !== undefined ? { item: registration.item } : {}),
            ...(registration.component !== undefined ? { component: registration.component } : {}),
            ...(registration.run !== undefined ? { run: registration.run } : {})
          })
        );
      },
      pendingInteraction: (registration) => {
        const kind = 'slots.pendingInteraction';
        const id = requireSlotId(kind, registration.id);
        requireUniqueId(kind, seen.pendingInteraction, id);
        if (registration.questionForm !== undefined) {
          if (registration.component !== undefined || typeof registration.questionForm !== 'function') {
            throw new Error(`${kind}: provide either a component or a questionForm function`);
          }
          set.pendingInteractions.push(stamp({ id, questionForm: registration.questionForm }));
        } else {
          set.pendingInteractions.push(stamp({ id, component: requireComponent(kind, 'component', registration.component) }));
        }
      },
      threadPanelAction: (registration) => {
        const kind = 'slots.threadPanelAction';
        const id = requireSlotId(kind, registration.id);
        requireUniqueId(kind, seen.threadPanelAction, id);
        if (registration.run !== undefined && typeof registration.run !== 'function') {
          throw new Error(`${kind}: "run" must be a function when set`);
        }
        const scopes = requireThreadPanelScopes(kind, registration.scopes);
        const pages = requireThreadPanelPages(kind, registration.pages, scopes);
        const category = requireOptionalString(kind, 'category', registration.category)?.trim();
        set.threadPanelActions.push(
          stamp({
            id,
            ...(registration.projectTabShortcut === true ? { projectTabShortcut: true } : {}),
            title: requireNonEmptyString(kind, 'title', registration.title),
            ...(category ? { category } : {}),
            ...(registration.icon !== undefined
              ? { icon: requireNonEmptyString(kind, 'icon', registration.icon) }
              : {}),
            component: requireComponent(kind, 'component', registration.component),
            ...(requireLayout(kind, registration.layout)
              ? { layout: registration.layout }
              : {}),
            ...(registration.experimental_ownedThreadIcon !== undefined ? {
              experimental_ownedThreadIcon: requireComponent<NonNullable<PluginThreadPanelActionRegistration['experimental_ownedThreadIcon']>>(
                kind, 'experimental_ownedThreadIcon', registration.experimental_ownedThreadIcon)
            } : {}),
            ...(registration.experimental_ownedThreadTitle !== undefined ? {
              experimental_ownedThreadTitle: requireComponent<NonNullable<PluginThreadPanelActionRegistration['experimental_ownedThreadTitle']>>(
                kind, 'experimental_ownedThreadTitle', registration.experimental_ownedThreadTitle)
            } : {}),
            ...(scopes !== undefined ? { scopes } : {}),
            ...(pages !== undefined ? { pages } : {}),
            ...(registration.run !== undefined ? { run: registration.run } : {})
          })
        );
      },
      experimental_newThreadPanelAction: (registration) => {
        const kind = 'slots.experimental_newThreadPanelAction';
        const id = requireSlotId(kind, registration.id);
        requireUniqueId(kind, seen.newThreadPanelAction, id);
        if (registration.run !== undefined && typeof registration.run !== 'function') {
          throw new Error(`${kind}: "run" must be a function when set`);
        }
        const category = requireOptionalString(kind, 'category', registration.category)?.trim();
        set.newThreadPanelActions.push(
          stamp({
            id,
            title: requireNonEmptyString(kind, 'title', registration.title),
            ...(category ? { category } : {}),
            ...(registration.icon !== undefined
              ? { icon: requireNonEmptyString(kind, 'icon', registration.icon) }
              : {}),
            component: requireComponent(kind, 'component', registration.component),
            ...(requireLayout(kind, registration.layout)
              ? { layout: registration.layout }
              : {}),
            ...(registration.run !== undefined ? { run: registration.run } : {})
          })
        );
      },
      experimental_cliAgentTerminal: (registration) => {
        const kind = 'slots.experimental_cliAgentTerminal';
        const id = requireSlotId(kind, registration.id);
        requireUniqueId(kind, seen.cliAgentTerminal, id);
        set.cliAgentTerminals.push(stamp({ id, component: requireComponent(kind, 'component', registration.component) }));
      },
      experimental_agentsView: (registration) => {
        const kind = 'slots.experimental_agentsView';
        const id = requireSlotId(kind, registration.id);
        requireUniqueId(kind, seen.agentsView, id);
        set.agentsViews.push(stamp({
          id,
          title: requireNonEmptyString(kind, 'title', registration.title),
          ...(registration.icon !== undefined ? { icon: requireNonEmptyString(kind, 'icon', registration.icon) } : {}),
          component: requireComponent(kind, 'component', registration.component)
        }));
      },
      experimental_threadList: (registration) => {
        const kind = 'slots.experimental_threadList';
        const id = requireSlotId(kind, registration.id);
        requireUniqueId(kind, seen.threadList, id);
        const description = requireOptionalString(kind, 'description', registration.description);
        set.threadLists.push(
          stamp({
            id,
            title: requireNonEmptyString(kind, 'title', registration.title),
            ...(description !== undefined ? { description } : {}),
            component: requireComponent(kind, 'component', registration.component)
          })
        );
      },
      experimental_browserToolbarAction: (registration) => {
        const kind='slots.experimental_browserToolbarAction';
        const id=requireSlotId(kind,registration.id);
        requireUniqueId(kind,seen.browserToolbarAction,id);
        set.browserToolbarActions.push(stamp({id,title:requireNonEmptyString(kind,'title',registration.title),component:requireComponent(kind,'component',registration.component)}));
      },
      experimental_threadHeaderAction: (registration) => {
        const kind = 'slots.experimental_threadHeaderAction';
        const id = requireSlotId(kind, registration.id);
        requireUniqueId(kind, seen.threadHeaderAction, id);
        set.threadHeaderActions.push(
          stamp({
            id,
            title: requireNonEmptyString(kind, 'title', registration.title),
            component: requireComponent(kind, 'component', registration.component)
          })
        );
      },
      fileOpener: (registration) => {
        const kind = 'slots.fileOpener';
        const id = requireSlotId(kind, registration.id);
        requireUniqueId(kind, seen.fileOpener, id);
        const rawExtensions = registration.extensions;
        if (!Array.isArray(rawExtensions) || rawExtensions.length === 0) {
          throw new Error(
            `${kind}: "extensions" must be a non-empty array of lowercase extensions without the dot`
          );
        }
        const extensions = rawExtensions.map((extension) => {
          if (typeof extension !== 'string' || !/^[a-z0-9]+$/.test(extension)) {
            throw new Error(
              `${kind}: extensions must be lowercase alphanumerics without the dot, got ${JSON.stringify(extension)}`
            );
          }
          return extension;
        });
        set.fileOpeners.push(
          stamp({
            id,
            title: requireNonEmptyString(kind, 'title', registration.title),
            extensions,
            component: requireComponent(kind, 'component', registration.component)
          })
        );
      },
      messageDirective: (registration) => {
        const kind = 'slots.messageDirective';
        if (
          typeof registration.id !== 'string' ||
          !PLUGIN_MESSAGE_DIRECTIVE_ID_PATTERN.test(registration.id)
        ) {
          throw new Error(
            `${kind}: "id" must match ${String(PLUGIN_MESSAGE_DIRECTIVE_ID_PATTERN)}, got ${JSON.stringify(registration.id)}`
          );
        }
        requireUniqueId(kind, seen.messageDirective, registration.id);
        set.messageDirectives.push(
          stamp({
            id: registration.id,
            ...(registration.codeFence === true ? { codeFence: true } : {}),
            ...(registration.hideInAssistant === true ? { hideInAssistant: true } : {}),
            component: requireComponent(kind, 'component', registration.component)
          })
        );
      },
      messageAction: (registration) => {
        const kind = 'slots.messageAction';
        const id = requireSlotId(kind, registration.id);
        requireUniqueId(kind, seen.messageAction, id);
        if (typeof registration.run !== 'function') {
          throw new Error(`${kind}: "run" must be a function`);
        }
        set.messageActions.push(
          stamp({
            id,
            title: requireNonEmptyString(kind, 'title', registration.title),
            ...(registration.icon !== undefined
              ? { icon: requireNonEmptyString(kind, 'icon', registration.icon) }
              : {}),
            ...(registration.scope === 'owned-replies' ? { scope: registration.scope } : {}),
            run: registration.run
          })
        );
      },
      experimental_agentCardAction: (registration) => {
        const kind = 'slots.experimental_agentCardAction';
        const id = requireSlotId(kind, registration.id);
        requireUniqueId(kind, seen.agentCardAction, id);
        if (typeof registration.run !== 'function') {
          throw new Error(`${kind}: "run" must be a function`);
        }
        if (registration.isAvailable !== undefined && typeof registration.isAvailable !== 'function') {
          throw new Error(`${kind}: "isAvailable" must be a function when set`);
        }
        set.agentCardActions.push(
          stamp({
            id,
            title: requireNonEmptyString(kind, 'title', registration.title),
            ...(registration.icon !== undefined
              ? { icon: requireNonEmptyString(kind, 'icon', registration.icon) }
              : {}),
            ...(registration.isAvailable !== undefined ? { isAvailable: registration.isAvailable } : {}),
            run: registration.run
          })
        );
      },
      experimental_threadCardAction: (registration) => {
        const kind = 'slots.experimental_threadCardAction';
        const id = requireSlotId(kind, registration.id);
        requireUniqueId(kind, seen.threadCardAction, id);
        if (typeof registration.run !== 'function') {
          throw new Error(`${kind}: "run" must be a function`);
        }
        if (registration.isAvailable !== undefined && typeof registration.isAvailable !== 'function') {
          throw new Error(`${kind}: "isAvailable" must be a function when set`);
        }
        set.threadCardActions.push(
          stamp({
            id,
            title: requireNonEmptyString(kind, 'title', registration.title),
            ...(registration.icon !== undefined
              ? { icon: requireNonEmptyString(kind, 'icon', registration.icon) }
              : {}),
            ...(registration.isAvailable !== undefined ? { isAvailable: registration.isAvailable } : {}),
            run: registration.run
          })
        );
      },
      experimental_agentsBoardAction: (registration) => {
        const kind = 'slots.experimental_agentsBoardAction';
        const id = requireSlotId(kind, registration.id);
        requireUniqueId(kind, seen.agentsBoardAction, id);
        if (typeof registration.run !== 'function') {
          throw new Error(`${kind}: "run" must be a function`);
        }
        set.agentsBoardActions.push(
          stamp({
            id,
            title: requireNonEmptyString(kind, 'title', registration.title),
            ...(registration.icon !== undefined
              ? { icon: requireNonEmptyString(kind, 'icon', registration.icon) }
              : {}),
            run: registration.run
          })
        );
      },
      experimental_agentsBoardThreadToggle: (registration) => {
        const kind = 'slots.experimental_agentsBoardThreadToggle';
        const id = requireSlotId(kind, registration.id);
        requireUniqueId(kind, seen.agentsBoardThreadToggle, id);
        set.agentsBoardThreadToggles.push(
          stamp({
            id,
            title: requireNonEmptyString(kind, 'title', registration.title),
            ...(registration.icon !== undefined
              ? { icon: requireNonEmptyString(kind, 'icon', registration.icon) }
              : {})
          })
        );
      },
      experimental_timelineRenderer: (registration) => {
        const kind = 'slots.experimental_timelineRenderer';
        const rendererKind = requireNonEmptyString(kind, 'kind', registration.kind);
        requireUniqueId(kind, seen.timelineRenderer, rendererKind);
        set.timelineRenderers.push(
          stamp({
            id: rendererKind,
            kind: rendererKind,
            component: requireComponent(kind, 'component', registration.component)
          })
        );
      },
      commandPaletteAction: (registration) => {
        const kind = 'slots.commandPaletteAction';
        const id = requireSlotId(kind, registration.id);
        requireUniqueId(kind, seen.commandPaletteAction, id);
        if (typeof registration.run !== 'function') {
          throw new Error(`${kind}: "run" must be a function`);
        }
        if (registration.isAvailable !== undefined && typeof registration.isAvailable !== 'function') {
          throw new Error(`${kind}: "isAvailable" must be a function when set`);
        }
        set.commandPaletteActions.push(
          stamp({
            id,
            title: requireNonEmptyString(kind, 'title', registration.title),
            ...(registration.isAvailable !== undefined ? { isAvailable: registration.isAvailable } : {}),
            run: registration.run
          })
        );
      },
      experimental_providerIcon: (registration) => {
        const kind = 'slots.experimental_providerIcon';
        const providerId = requireNonEmptyString(kind, 'providerId', registration.providerId);
        if (!PLUGIN_SLOT_ID_PATTERN.test(providerId)) {
          throw new Error(
            `${kind}: "providerId" must match ${String(PLUGIN_SLOT_ID_PATTERN)}, got ${JSON.stringify(providerId)}`
          );
        }
        requireUniqueId(kind, seen.providerIcon, providerId);
        set.providerIcons.push(
          stamp({
            providerId,
            icon: requireComponent(kind, 'icon', registration.icon)
          })
        );
      }
    },
      composer: {
        customize: (registration) => {
          const kind = 'composer.customize';
          const id = requireSlotId(kind, registration.id);
          requireUniqueId(kind, seen.composerCustomization, id);
          const scopes = registration.scopes;
          if (scopes !== undefined) {
            if (!Array.isArray(scopes) || scopes.length === 0) {
              throw new Error(`${kind}: "scopes" must be a non-empty array when set`);
            }
            for (const scope of scopes) {
              if (!PLUGIN_COMPOSER_SCOPE_KINDS.includes(scope as PluginComposerScopeKind)) {
                throw new Error(`${kind}: invalid scope kind ${JSON.stringify(scope)}`);
              }
            }
          }
          set.composerCustomizations.push(stamp({ ...registration, id }));
        }
      },
    contentScripts: {
      register: (registration) => {
        const kind = 'contentScripts.register';
        const id = requireSlotId(kind, registration.id);
        requireUniqueId(kind, seen.contentScript, id);
        if (typeof registration.mount !== 'function') {
          throw new Error(`${kind}: "mount" must be a function`);
        }
        set.contentScripts.push(stamp({ id, mount: registration.mount }));
      }
    }
  });
  return set;
}
