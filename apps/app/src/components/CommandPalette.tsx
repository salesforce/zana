import { product } from '../lib/product-client.js';
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { descriptorsForProject } from '../lib/harness-pickable.js';
import { ChevronRight, Folder, Globe, Slash, CornerDownLeft, Star } from 'lucide-react';
import { useData, useScheduler, usePersonas, useUi, useFavoriteAgents, visibleTerminals } from '../store.js';
import type { LaunchProfileId, WalkedFile, SlashCommand, SshHostEntry, Project, Persona } from '@zana-ai/zcc-domain/product';
import { fuzzyMatchPaths, fuzzyScore } from '../lib/fuzzy.js';
import { projectDefaultProfile } from '../lib/launchProfile.js';
import { isClaudeProfile } from '@zana-ai/zcc-domain/launch-provider';
import { useMergedModules } from '../modules/index.js';
import { buildPaletteItems, type PaletteItem, type PaletteCategory } from './palette/buildItems.js';
import { highlightMatches } from './palette/highlight.js';
import type { WhenContext } from './palette/whenContext.js';
import { getScopedProjectId, isScopedWindow } from '../lib/windowScope.js';
import { recordUse, getRecents } from '../lib/paletteRecents.js';
import { titleFromPrompt } from '../lib/promptTitle.js';
import { useRouteState } from '../hooks/useRouteState.js';
import { listCommandPaletteActions, subscribePluginSlots } from '../plugins/plugin-slots.js';
import { StencilList } from './ui/Skeleton.js';
import { useNavigate } from 'react-router-dom';
import { useThreads } from '../thread-store.js';
import { useEnsureThreads } from '../hooks/useEnsureThreads.js';
import { getThreadRoutePath } from '../lib/route-paths.js';
import { buildThreadPaletteItems } from './palette/threadItems.js';
import { CATEGORY_LABELS, MAX_SETTINGS_RESULTS, searchPaletteItems, type PaletteScope, type ScoredRow } from './palette/searchItems.js';
import { useSettingsPaletteItems } from '../lib/settings-search/palette.js';
import { PaletteFrame, paletteOptionProps } from './palette/PaletteFrame.js';
import { favoritePaletteKeys } from './palette/favoriteItems.js';
import { paneCommandsAvailable } from '../lib/split-layout/paneCommands.js';
import { platformShortcut } from '../lib/platformShortcut.js';
import { FileIcon } from './FileIcon.js';
import { useHarnessDescriptors } from '../hooks/useHarnessDescriptors.js';
import { FairyEmpty } from './fairy/ZanaSpinner.js';

interface Props {
  onClose: () => void;
}

/** A file row in `@` mode. */
interface FileRow {
  file: WalkedFile;
  matchIdx: number[];
}

/** A destination the `#` launch mode can spawn a Claude session into: an
 *  existing project, or a bare SSH host (promoted to a remote project on
 *  launch). */
type LaunchTarget =
  | { kind: 'project'; project: Project }
  | { kind: 'host'; host: SshHostEntry };

/** A scored launch-target row in `#` mode. `matchIdx` indexes the displayed
 *  label (project name or host alias) for highlighting. */
interface LaunchRow {
  target: LaunchTarget;
  matchIdx: number[];
}

// Per-root file cache, lifetime = renderer process. Mirrors QuickOpen so the
// `@` mode reuses an already-warmed index when the user has opened QuickOpen.
interface FileCacheEntry { files: WalkedFile[]; truncated: boolean; at: number }
const fileCache = new Map<string, FileCacheEntry>();
/** A cached index older than this is shown immediately but re-walked in the background. */
const FILE_CACHE_TTL_MS = 30_000;
const FILE_CACHE_MAX_ROOTS = 16;
function rememberFiles(root: string, entry: FileCacheEntry) {
  fileCache.delete(root);
  fileCache.set(root, entry);
  while (fileCache.size > FILE_CACHE_MAX_ROOTS) {
    const oldest = fileCache.keys().next().value;
    if (oldest === undefined) break;
    fileCache.delete(oldest);
  }
}
const FILE_MAX_RESULTS = 80;

// SSH host list, fetched once per renderer process the first time `#` launch
// mode is entered (mirrors the lazy file index). `null` = not yet loaded.
let hostCache: SshHostEntry[] | null = null;
const LAUNCH_MAX_RESULTS = 40;

const launchTargetLabel = (t: LaunchTarget): string =>
  t.kind === 'project' ? t.project.name : t.host.alias;

// Per-project slash-command cache (keyed by project path; '' = no project),
// so reopening the palette paints commands instantly while a fresh list loads.
const commandCache = new Map<string, SlashCommand[]>();

export function CommandPalette({ onClose }: Props) {
  const projects = useData((s) => s.projects);
  const threads = useThreads((s) => s.threads);
  const navigate = useNavigate();
  useEnsureThreads();
  const terminals = useData((s) => s.terminals);
  const favoriteIds = useFavoriteAgents((s) => s.favoriteIds);
  const addProject = useData((s) => s.addProject);
  const addRemoteProject = useData((s) => s.addRemoteProject);
  const createTerminal = useData((s) => s.createTerminal);
  const restartTerminal = useData((s) => s.restartTerminal);
  const closeTerminal = useData((s) => s.closeTerminal);
  const reopenLastClosed = useData((s) => s.reopenLastClosed);
  const restoreLastDetached = useData((s) => s.restoreLastDetached);
  const setPinned = useData((s) => s.setPinned);
  const scheduledTasks = useScheduler((s) => s.tasks);
  const modules = useMergedModules();
  const selectProject = useUi((s) => s.selectProject);
  const selectTab = useUi((s) => s.selectTab);
  const setNav = useUi((s) => s.setNav);
  const setSettingsTab = useUi((s) => s.setSettingsTab);
  const setExtensionsTab = useUi((s) => s.setExtensionsTab);
  const setProjectView = useUi((s) => s.setProjectView);
  const setOverviewOpen = useUi((s) => s.setOverviewOpen);
  const overviewOpen = useUi((s) => s.overviewOpen);
  const setExplorerFile = useUi((s) => s.setExplorerFile);
  const nav = useUi((s) => s.nav);
  const selectedProjectId = useUi((s) => s.selectedProjectId);
  const selectedTabId = useUi((s) => s.selectedTabId);
  const projectViewMap = useUi((s) => s.projectView);
  const recentFilesMap = useUi((s) => s.recentFiles);
  const pushToast = useUi((s) => s.pushToast);
  const allPersonas = usePersonas((s) => s.personas);
  const route = useRouteState();
  const commandPaletteActions = useSyncExternalStore(
    subscribePluginSlots,
    listCommandPaletteActions,
    listCommandPaletteActions
  );
  const selectedProject = projects.find((p) => p.id === selectedProjectId) ?? null;
  const selectedProjectTabs = selectedProject ? visibleTerminals(terminals[selectedProject.id]) : [];
  // Personas offered for the selected project: builtin + global + its own.
  const personas = selectedProject
    ? allPersonas.filter(
        (p) =>
          typeof p.source !== 'object' ||
          p.source === null ||
          !('projectId' in p.source) ||
          p.source.projectId === selectedProject.id
      )
    : [];
  const activeTabId = selectedProject ? selectedTabId[selectedProject.id] : undefined;
  const activeTab = selectedProjectTabs.find((t) => t.id === activeTabId);

  const launch = async (profile: LaunchProfileId) => {
    if (!selectedProject) return;
    const session = await createTerminal(selectedProject.id, profile, 80, 24);
    if (session) {
      selectTab(selectedProject.id, session.id);
      setProjectView(selectedProject.id, 'terminals');
    }
  };

  // Launch a persona: spawn on its baseProfile (default claude) with its
  // personaId, so main applies the persona's flag layer (same as the "+").
  const launchPersona = async (persona: Persona) => {
    if (!selectedProject) return;
    const session = await createTerminal(
      selectedProject.id,
      persona.baseProfile ?? 'claude',
      80,
      24,
      { personaId: persona.id }
    );
    if (session) {
      selectTab(selectedProject.id, session.id);
      setProjectView(selectedProject.id, 'terminals');
    }
  };

  // Open a fresh Claude tab running a slash command (the command rides in as
  // the opening prompt → positional argv, handled in main).
  const launchCommand = async (invocation: string, yolo: boolean) => {
    if (!selectedProject) return;
    const profile: LaunchProfileId = yolo ? 'claude-yolo' : 'claude';
    const session = await createTerminal(selectedProject.id, profile, 80, 24, {
      prompt: invocation,
      title: invocation
    });
    if (session) {
      selectTab(selectedProject.id, session.id);
      setProjectView(selectedProject.id, 'terminals');
      useUi.getState().enterProjectFocus(selectedProject.id);
    }
  };

  // Send a slash command into the focused live Claude session, as if typed.
  const sendCommandToActiveTab = (invocation: string) => {
    if (!activeTab) return;
    void product.terminals.reply(activeTab.id, invocation);
    if (selectedProject) {
      setProjectView(selectedProject.id, 'terminals');
      useUi.getState().enterProjectFocus(selectedProject.id);
    }
  };

  // `#` launch mode: spawn a fresh session in the resolved destination (an
  // existing project, or a bare SSH host promoted to a remote project) with
  // `body` as raw opening-prompt intent. Main resolves the effective provider
  // before turning it into argv.
  const launchInTarget = async (target: LaunchTarget, body: string) => {
    let project: Project | null;
    let profile: LaunchProfileId;
    if (target.kind === 'project') {
      project = target.project;
      profile = projectDefaultProfile(project);
    } else {
      // Reuse an existing remote project for this host if one exists, else
      // promote the bare host into one (createTerminal requires a projectId,
      // and main reads project.remote to build the ssh argv).
      const existing = projects.find((p) => p.remote?.host === target.host.alias);
      project = existing ?? await addRemoteProject({ host: target.host.alias, user: target.host.user });
      profile = project ? projectDefaultProfile(project) : 'claude';
    }
    if (!project) { pushToast('Could not open that destination', 'error'); return; }

    const trimmed = body.trim();
    const session = await createTerminal(project.id, profile, 80, 24, {
      prompt: trimmed || undefined,
      title: trimmed ? titleFromPrompt(trimmed) : undefined
    });
    if (session) {
      useUi.getState().enterProjectFocus(project.id);
      selectTab(project.id, session.id);
      setProjectView(project.id, 'terminals');
      onClose();
    }
  };

  const [query, setQuery] = useState('');
  const [scope, setScope] = useState<PaletteScope>('all');
  const [activeIdx, setActiveIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  // Sigil-prefixed modes:
  //   `@…` → file search within the selected project (needs a project)
  //   `#…` → launch a Claude session in a project / SSH host destination
  //   `/…` → Claude Code slash commands (needs a project)
  // `#` grammar: everything up to the first space is the destination token; the
  // remainder (if a space was typed) is the opening prompt. A space *commits*
  // the token, so `#parrot ` switches from picking a target to typing a task.
  const fileMode = query.startsWith('@') && selectedProject !== null;
  const fileQuery = fileMode ? query.slice(1).trim() : '';
  const launchMode = query.startsWith('#');
  const slashMode = query.startsWith('/') && selectedProject !== null;
  const launchSpaceIdx = launchMode ? query.indexOf(' ') : -1;
  const launchToken = launchMode
    ? (launchSpaceIdx >= 0 ? query.slice(1, launchSpaceIdx) : query.slice(1))
    : '';
  // A space commits the token ONLY if there's an actual token before it — a
  // stray leading space (`# foo`) must not commit to an empty token (which
  // would otherwise resolve to an arbitrary first project on Enter).
  const launchCommitted = launchSpaceIdx >= 0 && launchToken.length > 0;
  const launchBody = launchCommitted ? query.slice(launchSpaceIdx + 1) : '';
  const slashQuery = slashMode ? query.slice(1).trim() : '';

  // Keep the highlighted row in view when arrow-keying past the visible
  // window. `block: 'nearest'` avoids jumpy centering when the row is
  // already on-screen.
  useEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const el = list.querySelector<HTMLElement>(`[data-idx="${activeIdx}"]`);
    el?.scrollIntoView({ block: 'nearest' });
  }, [activeIdx]);

  // --- file index (lazy, only once `@` mode is entered) --------------------
  const [files, setFiles] = useState<WalkedFile[] | null>(null);
  const [filesTruncated, setFilesTruncated] = useState(false);
  useEffect(() => {
    if (!fileMode || !selectedProject) return;
    const root = selectedProject.path;
    const cached = fileCache.get(root);
    if (cached) {
      setFiles(cached.files);
      setFilesTruncated(cached.truncated);
      if (Date.now() - cached.at < FILE_CACHE_TTL_MS) return;
    } else {
      setFiles(null);
      setFilesTruncated(false);
    }
    // Missing or stale: (re-)walk. A stale index stays visible meanwhile.
    let cancelled = false;
    product.fs.walkFilesWithStatus(root)
      .then((res) => {
        if (cancelled) return;
        rememberFiles(root, { files: res.files, truncated: res.truncated, at: Date.now() });
        setFiles(res.files);
        setFilesTruncated(res.truncated);
      })
      .catch(() => {
        if (!cancelled && !cached) setFiles([]);
      });
    return () => { cancelled = true; };
  }, [fileMode, selectedProject?.path]);

  // --- ssh hosts (lazy, only once `#` launch mode is entered) ---------------
  const [hosts, setHosts] = useState<SshHostEntry[] | null>(hostCache);
  useEffect(() => {
    if (!launchMode || hostCache) return;
    let cancelled = false;
    product.ssh.listHosts()
      .then((list) => {
        if (cancelled) return;
        hostCache = list;
        setHosts(list);
      })
      .catch(() => { if (!cancelled) { hostCache = []; setHosts([]); } });
    return () => { cancelled = true; };
  }, [launchMode]);

  // --- slash commands (loaded once per palette open, scoped to the project) -
  // Seed synchronously from the per-project cache so reopening the palette
  // paints commands immediately, then refresh in the background.
  const [slashCommands, setSlashCommands] = useState<SlashCommand[]>(
    () => commandCache.get(selectedProject?.path ?? '') ?? []
  );
  useEffect(() => {
    let cancelled = false;
    product.commands.list(selectedProject?.path)
      .then((cmds) => {
        if (cancelled) return;
        commandCache.set(selectedProject?.path ?? '', cmds);
        setSlashCommands(cmds);
      })
      .catch(() => { if (!cancelled) setSlashCommands([]); });
    return () => { cancelled = true; };
  }, [selectedProject?.path]);

  // --- coarse, non-sensitive context for extension `when` evaluation -------
  const whenCtx = useMemo<WhenContext>(() => {
    const platform = navigator.platform.toUpperCase().includes('MAC')
      ? 'darwin'
      : navigator.platform.toUpperCase().includes('WIN') ? 'win32' : 'linux';
    return {
      activeNav: String(nav),
      hasActiveProject: selectedProject !== null,
      hasActiveTab: activeTab !== undefined,
      tabCount: selectedProjectTabs.length,
      activeTabStatus: activeTab?.status ?? '',
      activeTabProfile: activeTab?.profile ?? '',
      projectView: selectedProject ? (projectViewMap[selectedProject.id] ?? 'terminals') : '',
      platform,
      // Per-command override happens in the adapter; default false here.
      panelFocused: false,
      scopedWindow: isScopedWindow()
    };
  }, [nav, selectedProject, activeTab, selectedProjectTabs.length, projectViewMap]);

  const rawDescriptors = useHarnessDescriptors();
  // Presentation describes this host's binary; a remote project keeps the raw families.
  const descriptors = useMemo(() => descriptorsForProject(rawDescriptors, selectedProject), [rawDescriptors, selectedProject?.remote]);
  const coreItems = useMemo<PaletteItem[]>(() => buildPaletteItems({
    projects, terminals, selectedProject, selectedProjectTabs, activeTab,
    scheduledTasks, personas, descriptors, modules, overviewOpen, whenCtx, onClose, launch,
    launchPersona, addProject, setNav, selectProject, selectTab, setProjectView,
    setSettingsTab, setExtensionsTab, setOverviewOpen, setPinned, restartTerminal, closeTerminal,
    reopenLastClosed, restoreLastDetached, pushToast,
    commandPaletteActions,
    threadId: route.threadId,
    projectId: route.focusedProjectId,
    splitPaneCommands: paneCommandsAvailable()
  }), [projects, terminals, selectedProject, selectedProjectTabs, activeTab,
    scheduledTasks, personas, descriptors, modules, overviewOpen, whenCtx, onClose, addProject, setNav,
    selectProject, selectTab, setProjectView, setSettingsTab, setExtensionsTab, setOverviewOpen,
    setPinned, restartTerminal, closeTerminal, reopenLastClosed, restoreLastDetached, pushToast,
    commandPaletteActions, route.threadId, route.focusedProjectId]);

  const favorites = useMemo(() => favoritePaletteKeys(projects, terminals, favoriteIds), [projects, terminals, favoriteIds]);
  const items = useMemo(() => [
    ...buildThreadPaletteItems(threads, projects, (thread) => {
      onClose();
      navigate(getThreadRoutePath(thread.id, route.focusedProjectId ? thread.projectId : undefined));
    }, getScopedProjectId()),
    ...coreItems
  ].map((item) => ({ ...item, favorite: favorites.has(item.key) })),
  [threads, projects, coreItems, onClose, navigate, route.focusedProjectId, favorites]);
  // Settings rows come straight from the Settings engine (not through the
  // label fuzzy filter), and only for a typed query in All / Settings.
  const settingsActive = !fileMode && !launchMode && !slashMode && query.trim() !== '' && (scope === 'all' || scope === 'settings');
  const settingsProjectId = route.focusedProjectId ?? selectedProject?.id ?? null;
  const settingsItems = useSettingsPaletteItems({
    query,
    active: settingsActive,
    projectId: settingsProjectId,
    limit: MAX_SETTINGS_RESULTS,
    navigate: (path) => { onClose(); void navigate(path); }
  });
  const search = useMemo(
    () => searchPaletteItems(items, query, scope, getRecents(), Date.now(), settingsItems),
    [items, query, scope, settingsItems]
  );
  const { rows, overflow } = search;
  const chooseScope = (next: PaletteScope) => {
    setScope(next);
    setActiveIdx(0);
    inputRef.current?.focus();
  };

  // --- file rows (@ mode) ----------------------------------------------------
  const fileRows = useMemo<FileRow[]>(() => {
    if (!fileMode || !files) return [];
    if (!fileQuery) {
      // Empty `@`: lead with the project's MRU, then walk order.
      const recents = selectedProject ? (recentFilesMap[selectedProject.id] ?? []) : [];
      const byPath = new Map(files.map((f) => [f.path, f] as const));
      const seen = new Set<string>();
      const out: FileRow[] = [];
      for (const path of recents) {
        const f = byPath.get(path);
        if (!f) continue;
        seen.add(path);
        out.push({ file: f, matchIdx: [] });
        if (out.length >= FILE_MAX_RESULTS) return out;
      }
      for (const f of files) {
        if (seen.has(f.path)) continue;
        out.push({ file: f, matchIdx: [] });
        if (out.length >= FILE_MAX_RESULTS) break;
      }
      return out;
    }
    return fuzzyMatchPaths({
      items: files,
      query: fileQuery,
      getPath: (file) => file.rel,
      limit: FILE_MAX_RESULTS
    }).map((match) => ({ file: match.item, matchIdx: match.positions }));
  }, [fileMode, files, fileQuery, selectedProject, recentFilesMap]);

  // --- launch targets (# mode) ----------------------------------------------
  // Projects (matched on name + tag) and SSH hosts (matched on alias), fuzzy-
  // ranked by the destination token. A host already backed by a project is
  // hidden so a destination shows once. In committed mode the token is fixed,
  // so the list narrows to the targets that still match it (lets the user
  // disambiguate / correct a typo without deleting the prompt).
  const launchRows = useMemo<LaunchRow[]>(() => {
    if (!launchMode) return [];
    const tok = launchToken.trim();
    const hostBacked = new Set(projects.map((p) => p.remote?.host).filter(Boolean) as string[]);
    type Scored = { row: LaunchRow; score: number; kindRank: number; idx: number };
    const scored: Scored[] = [];
    projects.forEach((project, idx) => {
      const name = fuzzyScore(project.name, tok);
      const tag = project.tag ? fuzzyScore(project.tag, tok) : null;
      // Highlight the name only when it's the field that matched; a tag-only
      // match leaves the name unhighlighted (positions wouldn't line up).
      const best = !tok ? { score: 0, matchIdx: [] as number[] }
        : (name && (!tag || name.score >= tag.score)) ? name
        : tag ? { score: tag.score, matchIdx: [] as number[] }
        : null;
      if (!best) return;
      scored.push({ row: { target: { kind: 'project', project }, matchIdx: best.matchIdx }, score: best.score, kindRank: 0, idx });
    });
    (hosts ?? []).forEach((host, idx) => {
      if (hostBacked.has(host.alias)) return; // shown as its project instead
      const m = tok ? fuzzyScore(host.alias, tok) : { score: 0, matchIdx: [] as number[] };
      if (!m) return;
      scored.push({ row: { target: { kind: 'host', host }, matchIdx: m.matchIdx }, score: m.score, kindRank: 1, idx });
    });
    // Score desc; projects before hosts on a tie; stable by original order.
    scored.sort((a, b) => (b.score - a.score) || (a.kindRank - b.kindRank) || (a.idx - b.idx));
    return scored.slice(0, LAUNCH_MAX_RESULTS).map((s) => s.row);
  }, [launchMode, launchToken, projects, hosts]);

  // The resolved target when the token is committed — what Enter launches into.
  // Resolve only when it's UNAMBIGUOUS: a single match, or an exact (case-
  // insensitive) hit on a project name/tag or host alias. When several targets
  // still fuzzy-match (e.g. `#api`), stay in the picker so the user disambiguates
  // rather than silently launching whichever sorted first.
  const committedTarget = useMemo<LaunchTarget | null>(() => {
    if (!launchCommitted || launchRows.length === 0) return null;
    if (launchRows.length === 1) return launchRows[0].target;
    const tok = launchToken.trim().toLowerCase();
    const exact = launchRows.find((r) =>
      r.target.kind === 'project'
        ? r.target.project.name.toLowerCase() === tok || r.target.project.tag?.toLowerCase() === tok
        : r.target.host.alias.toLowerCase() === tok
    );
    return exact?.target ?? null;
  }, [launchCommitted, launchRows, launchToken]);

  // Show the launch banner only when committed AND resolved to one target.
  // Committed-but-ambiguous (`#api …` matching several) falls back to the
  // picker so the user can disambiguate without deleting their prompt.
  const launchShowBanner = launchCommitted && committedTarget !== null;

  // --- slash command rows (/ mode) ------------------------------------------
  // Clean, deduped view: one row per command (no verbose " — new Claude tab"
  // suffix, no parallel ":active" row). Enter = new tab; Shift+Enter runs it in
  // the focused live Claude session when there is one.
  const slashRows = useMemo<Array<{ cmd: SlashCommand; matchIdx: number[] }>>(() => {
    if (!slashMode) return [];
    if (!slashQuery) return slashCommands.map((cmd) => ({ cmd, matchIdx: [] }));
    const out: Array<{ cmd: SlashCommand; matchIdx: number[]; score: number }> = [];
    for (const cmd of slashCommands) {
      // Score the invocation once; fall back to the description only when the
      // invocation doesn't match. Highlight indexes the invocation (the shown
      // label), so a description-only match correctly carries no highlight.
      const inv = fuzzyScore(cmd.invocation, slashQuery);
      const r = inv ?? (cmd.description ? fuzzyScore(cmd.description, slashQuery) : null);
      if (r) out.push({ cmd, matchIdx: inv?.matchIdx ?? [], score: r.score });
    }
    out.sort((a, b) => b.score - a.score);
    return out.map(({ cmd, matchIdx }) => ({ cmd, matchIdx }));
  }, [slashMode, slashQuery, slashCommands]);

  const activeIsClaude =
    !!activeTab && activeTab.status !== 'exited' && isClaudeProfile(activeTab.profile);

  const chooseFile = (file: WalkedFile) => {
    if (!selectedProject) return;
    setProjectView(selectedProject.id, 'explorer');
    setExplorerFile(selectedProject.id, file.path);
    onClose();
  };

  // Complete a `#` target token into the input (Tab / Enter in picker mode):
  // fill the token and add the committing space so the user types the prompt
  // next. Tag is preferred for projects (shorter, stable); alias for hosts.
  const completeTarget = (target: LaunchTarget) => {
    const token = target.kind === 'project'
      ? (target.project.tag || target.project.name)
      : target.host.alias;
    setQuery(`#${token} `);
    inputRef.current?.focus();
  };

  const runSlash = (cmd: SlashCommand, inActiveTab: boolean) => {
    onClose();
    if (inActiveTab && activeIsClaude) sendCommandToActiveTab(cmd.invocation);
    else launchCommand(cmd.invocation, false);
  };

  const runItem = (item: PaletteItem) => {
    recordUse(item.key);
    item.run();
  };

  // Active-row count for keyboard bounds (depends on mode). Committed `#` mode
  // shows a single preview banner (1 row); picker `#` mode lists targets.
  const rowCount = fileMode
    ? fileRows.length
    : launchMode
      ? (launchShowBanner ? 1 : launchRows.length)
      : slashMode
        ? slashRows.length
        : rows.length;

  useEffect(() => {
    if (activeIdx >= rowCount) setActiveIdx(0);
  }, [rowCount, activeIdx]);

  // Reset selection to the top whenever the query changes (incl. entering /
  // leaving `@` mode) so the highlight never points at a stale row.
  useEffect(() => { setActiveIdx(0); }, [query, scope]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    // Arrow nav wraps around top↔bottom so the highlight reads as discrete
    // row-to-row movement, not a viewport scroll that dead-ends at the edges.
    if (e.key === 'ArrowDown') { e.preventDefault(); if (rowCount) setActiveIdx((i) => (i + 1) % rowCount); return; }
    if (e.key === 'ArrowUp') { e.preventDefault(); if (rowCount) setActiveIdx((i) => (i - 1 + rowCount) % rowCount); return; }
    if (e.key === 'Home') { e.preventDefault(); setActiveIdx(0); return; }
    if (e.key === 'End') { e.preventDefault(); setActiveIdx(Math.max(0, rowCount - 1)); return; }
    if (e.key === 'PageDown') { e.preventDefault(); setActiveIdx((i) => Math.max(0, Math.min(i + 8, rowCount - 1))); return; }
    if (e.key === 'PageUp') { e.preventDefault(); setActiveIdx((i) => Math.max(i - 8, 0)); return; }
    // Tab completes the highlighted `#` target (token + committing space).
    // Available in the picker — including the committed-but-ambiguous case,
    // which renders as a picker so the user can still disambiguate.
    if (e.key === 'Tab' && launchMode && !launchShowBanner) {
      e.preventDefault();
      const r = launchRows[activeIdx];
      if (r) completeTarget(r.target);
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      if (fileMode) { const r = fileRows[activeIdx]; if (r) chooseFile(r.file); return; }
      if (launchMode) {
        if (launchShowBanner && committedTarget) void launchInTarget(committedTarget, launchBody);
        else { const r = launchRows[activeIdx]; if (r) completeTarget(r.target); }
        return;
      }
      if (slashMode) {
        const r = slashRows[activeIdx];
        if (r) runSlash(r.cmd, e.shiftKey);
        return;
      }
      rows[activeIdx]?.item && runItem(rows[activeIdx].item);
    }
  };

  // Empty-query (command mode) shows section headers; typing collapses them.
  const showHeaders = !fileMode && !launchMode && !slashMode && query.trim() === '';

  const placeholder = fileMode
    ? (selectedProject
        ? (files === null ? `Indexing ${selectedProject.name}…` : `Find file in ${selectedProject.name}…`)
        : 'Find file…')
    : launchMode
      ? 'Launch a task in a project or host…'
      : slashMode
        ? (selectedProject ? `Slash commands in ${selectedProject.name}…` : 'Slash commands…')
        : 'Search anything… · @ files · # launch · / commands';

  const modeLabel = fileMode ? `Files in ${selectedProject!.name}`
    : launchMode ? 'Launch a task · Tab to choose a destination'
      : slashMode ? `Slash commands in ${selectedProject!.name}` : undefined;

  return (
    <PaletteFrame query={query} onQuery={setQuery} placeholder={placeholder}
      scope={scope} onScope={chooseScope} modeLabel={modeLabel}
      activeIndex={activeIdx} rowCount={rowCount} total={modeLabel ? rowCount : search.total}
      inputRef={inputRef} listRef={listRef} onInputKeyDown={onKeyDown} onClose={onClose}>
      {fileMode
        ? renderFileRows(files, fileRows, activeIdx, setActiveIdx, chooseFile, filesTruncated)
        : launchMode
          ? renderLaunchRows(launchRows, hosts, activeIdx, setActiveIdx, completeTarget,
              launchShowBanner, committedTarget, launchBody,
              (t, b) => void launchInTarget(t, b))
          : slashMode
            ? renderSlashRows(slashRows, slashCommands, selectedProject !== null, activeIsClaude, activeIdx, setActiveIdx, runSlash)
            : renderCommandRows(rows, showHeaders, activeIdx, setActiveIdx, runItem, overflow, scope, query, chooseScope)}
    </PaletteFrame>
  );
}

function renderFileRows(
  files: WalkedFile[] | null,
  fileRows: FileRow[],
  activeIdx: number,
  setActiveIdx: (i: number) => void,
  chooseFile: (f: WalkedFile) => void,
  truncated: boolean
) {
  if (files === null) return <div className="palette-empty">Indexing project files…</div>;
  if (fileRows.length === 0) {
    return (
      <div className="palette-empty">
        <FairyEmpty title="No matching files" />
        {truncated && (
          <div role="status" className="palette-hint-inline">
            This project is large, so only part of it is indexed. The file you want may not be listed.
          </div>
        )}
      </div>
    );
  }
  return fileRows.map((r, i) => (
    <button
      key={r.file.path}
      aria-label={r.file.rel}
      {...paletteOptionProps(i, activeIdx)}
      onMouseDown={(event) => event.preventDefault()}
      data-idx={i}
      className={`palette-item ${i === activeIdx ? 'active' : ''}`}
      onMouseEnter={() => setActiveIdx(i)}
      onClick={() => chooseFile(r.file)}
    >
      <span className="palette-icon"><FileIcon name={r.file.rel} size={14} /></span>
      <span className="palette-label">{highlightMatches(r.file.rel, r.matchIdx)}</span>
    </button>
  ));
}

function renderLaunchRows(
  launchRows: LaunchRow[],
  hosts: SshHostEntry[] | null,
  activeIdx: number,
  setActiveIdx: (i: number) => void,
  completeTarget: (t: LaunchTarget) => void,
  showBanner: boolean,
  committedTarget: LaunchTarget | null,
  body: string,
  launch: (t: LaunchTarget, body: string) => void
) {
  // Resolved (`#parrot …` → exactly one target): a single launch banner.
  if (showBanner && committedTarget) {
    const name = launchTargetLabel(committedTarget);
    const trimmed = body.trim();
    return (
      <button
        {...paletteOptionProps(0, activeIdx)}
        onMouseDown={(event) => event.preventDefault()}
        data-idx={0}
        className={`palette-item palette-launch-banner ${activeIdx === 0 ? 'active' : ''}`}
        onMouseEnter={() => setActiveIdx(0)}
        onClick={() => launch(committedTarget, body)}
      >
        <span className="palette-icon">
          {committedTarget.kind === 'project' ? <Folder size={14} /> : <Globe size={14} />}
        </span>
        <span className="palette-label">
          Launch in <strong>{name}</strong>
          {trimmed ? <> ▸ “{trimmed}”</> : <> ▸ <span className="palette-hint-inline">interactive session</span></>}
        </span>
        <span className="palette-kbd"><CornerDownLeft size={12} /> launch</span>
      </button>
    );
  }
  // Picker (`#par`): fuzzy list of destinations.
  if (hosts === null && launchRows.length === 0) {
    return <StencilList label="Loading hosts" className="palette-empty" />;
  }
  if (launchRows.length === 0) return <div className="palette-empty"><FairyEmpty title="No matching project or host" /></div>;
  return launchRows.map((r, i) => {
    const t = r.target;
    const label = launchTargetLabel(t);
    const key = t.kind === 'project' ? `p:${t.project.id}` : `h:${t.host.alias}`;
    const hint = t.kind === 'project'
      ? t.project.path
      : `host · ${t.host.user ? `${t.host.user}@${t.host.alias}` : `ssh ${t.host.alias}`}`;
    return (
      <button
        key={key}
        aria-label={`${label} ${hint}`}
        {...paletteOptionProps(i, activeIdx)}
        onMouseDown={(event) => event.preventDefault()}
        data-idx={i}
        className={`palette-item ${i === activeIdx ? 'active' : ''}`}
        onMouseEnter={() => setActiveIdx(i)}
        onClick={() => completeTarget(t)}
      >
        <span className="palette-icon">{t.kind === 'project' ? <Folder size={14} /> : <Globe size={14} />}</span>
        <span className="palette-label">{highlightMatches(label, r.matchIdx)}</span>
        <span className="palette-hint">{hint}</span>
        <span className="palette-kbd">⇥</span>
      </button>
    );
  });
}

function renderSlashRows(
  slashRows: Array<{ cmd: SlashCommand; matchIdx: number[] }>,
  slashCommands: SlashCommand[],
  hasProject: boolean,
  activeIsClaude: boolean,
  activeIdx: number,
  setActiveIdx: (i: number) => void,
  runSlash: (cmd: SlashCommand, inActiveTab: boolean) => void
) {
  if (!hasProject) return <div className="palette-empty">Select a project to run slash commands</div>;
  if (slashCommands.length === 0) return <div className="palette-empty"><FairyEmpty title="No slash commands found" /></div>;
  if (slashRows.length === 0) return <div className="palette-empty"><FairyEmpty title="No matching commands" /></div>;
  return slashRows.map((r, i) => (
    <button
      key={r.cmd.id}
      aria-label={`${r.cmd.invocation} ${r.cmd.description ?? ''}`.trim()}
      {...paletteOptionProps(i, activeIdx)}
      onMouseDown={(event) => event.preventDefault()}
      data-idx={i}
      className={`palette-item ${i === activeIdx ? 'active' : ''}`}
      onMouseEnter={() => setActiveIdx(i)}
      onClick={(e) => runSlash(r.cmd, e.shiftKey && activeIsClaude)}
    >
      <span className="palette-icon"><Slash size={14} /></span>
      <span className="palette-label">{highlightMatches(r.cmd.invocation, r.matchIdx)}</span>
      {r.cmd.description && <span className="palette-hint">{r.cmd.description}</span>}
      <span className="palette-kbd">{platformShortcut(activeIsClaude ? '↵ new · ⇧↵ active tab' : '↵ new tab')}</span>
    </button>
  ));
}

function renderCommandRows(
  rows: ScoredRow[],
  showHeaders: boolean,
  activeIdx: number,
  setActiveIdx: (i: number) => void,
  runItem: (item: PaletteItem) => void,
  overflow: Partial<Record<PaletteCategory, number>>,
  scope: PaletteScope,
  query: string,
  onScope: (scope: PaletteScope) => void
) {
  if (rows.length === 0) return (
    <div className="palette-empty">
      <FairyEmpty
        title={scope === 'favorites'
          ? (query.trim() ? 'No favorites match your search' : 'No favorites yet')
          : 'No results found'}
        hint={scope === 'favorites' && !query.trim()
          ? 'Star a project or follow a thread or CLI agent to find it here.'
          : scope === 'all' ? 'Try a thread title, project name, or command.'
            : 'Try another search or choose All to search every category.'}
      />
    </div>
  );

  const renderRow = (row: ScoredRow, i: number) => (
    <button
      key={row.item.key}
      aria-label={`${row.item.label} ${row.item.hint ?? ''}`.trim()}
      title={row.item.hint ? `${row.item.label} — ${platformShortcut(row.item.hint)}` : row.item.label}
      {...paletteOptionProps(i, activeIdx)}
      onMouseDown={(event) => event.preventDefault()}
      data-idx={i}
      className={`palette-item ${i === activeIdx ? 'active' : ''}`}
      onMouseEnter={() => setActiveIdx(i)}
      onClick={() => runItem(row.item)}
    >
      <span className="palette-icon" aria-hidden="true">{row.item.icon}</span>
      <span className="palette-label">
        {row.labelMatchIdx ? highlightMatches(row.item.label, row.labelMatchIdx) : row.item.label}
      </span>
      {row.item.favorite && <Star size={12} className="command-palette-favorite" fill="currentColor" aria-hidden="true" />}
      {row.item.hint && <span className="palette-hint">{platformShortcut(row.item.hint)}</span>}
      <ChevronRight size={12} className="palette-chev" />
    </button>
  );

  if (!showHeaders) {
    // A typed query keeps one flat ranked list; only the Settings tail of "All" gets a header.
    const first = scope === 'all' ? rows.findIndex((row) => row.section === 'Settings') : -1;
    if (first < 0) return rows.map(renderRow);
    const more = overflow.Settings;
    return rows.flatMap((row, i) => i === first ? [
      <div key="hdr:Settings" className="palette-section">
        <span>{CATEGORY_LABELS.Settings}</span>
        {more ? (
          <button type="button" className="palette-section-more" onMouseDown={(event) => event.preventDefault()}
            onClick={() => onScope('settings')}>+{more} more in Settings</button>
        ) : null}
      </div>,
      renderRow(row, i)
    ] : [renderRow(row, i)]);
  }

  // Empty-query: insert non-interactive section headers between category
  // groups. Headers live OUTSIDE the row index space — `data-idx` stays aligned
  // with the flat `rows` array so arrow-key navigation skips headers cleanly.
  const out: React.ReactNode[] = [];
  let lastCategory: string | null = null;
  let lastSource: string | null = null;
  rows.forEach((row, i) => {
    if (row.section !== lastCategory) {
      lastCategory = row.section;
      lastSource = null;
      const more = row.section === 'Recent' ? 0 : overflow[row.item.category];
      out.push(
        <div key={`hdr:${row.section}`} className="palette-section">
          <span>{CATEGORY_LABELS[row.section]}</span>
          {more ? <span className="palette-section-more">+{more} more · filter or search</span> : null}
        </div>
      );
    }
    // Within Extensions, sub-group by the extension's source title.
    if (row.section === 'Extensions' && row.item.source !== lastSource) {
      lastSource = row.item.source;
      out.push(<div key={`sub:${row.item.source}`} className="palette-subsection">{row.item.source}</div>);
    }
    out.push(renderRow(row, i));
  });
  return out;
}
