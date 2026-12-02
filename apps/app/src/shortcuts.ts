import { useData, useUi, usePersonas, sortProjectsForDisplay } from './store.js';
import { getActiveTerminalId, getTerminal } from './lib/findRegistry.js';
import { projectDefaultLaunch, type ProjectDefaultLaunch } from './lib/launchProfile.js';
import { cliAgentKeepsHistoryIn, cliAgentRemoveConfirm, cliAgentRestartConfirm } from './components/agentCardActions.js';
import { shortcutForCommand } from './lib/keyboard-shortcut-settings.js';
import { openThreadFind } from './lib/thread-find.js';
import { appNavigate } from './lib/app-navigate.js';
import { getNewThreadRoutePath } from './lib/route-paths.js';
import { getScopedProjectId } from './lib/windowScope.js';

/** The project's one-click "+" default: a pinned persona (on its baseProfile)
 *  or the profile default. Shared with TabBar / the menu so ⌘T agrees. */
function defaultLaunchForProject(projectId: string): ProjectDefaultLaunch {
  const project = useData.getState().projects.find((p) => p.id === projectId);
  if (!project) return { profile: 'claude' };
  if (project.launchDefault?.kind === 'exact-profile') {
    return { profile: project.launchDefault.profileId };
  }
  return projectDefaultLaunch(project, usePersonas.getState().personas);
}

function isMac() {
  return navigator.platform.toUpperCase().includes('MAC');
}

function mod(e: KeyboardEvent) {
  return isMac() ? e.metaKey : e.ctrlKey;
}

export function installShortcuts(): () => void {
  const handler = (e: KeyboardEvent) => {
    if (!mod(e)) return;
    // Focused tools can own these plain modifier chords before the global capture handler.
    const local = (e.target as Element | null)?.closest?.('[data-local-shortcuts]');
    if (!e.altKey && !e.shiftKey && local?.getAttribute('data-local-shortcuts')?.split(/\s+/).includes(e.key.toLowerCase())) return;

    const ui = useUi.getState();
    const data = useData.getState();
    const projectId = ui.selectedProjectId;
    const tabs = projectId ? data.terminals[projectId] || [] : [];
    const activeTabId = projectId ? ui.selectedTabId[projectId] : undefined;
    const activeIdx = activeTabId ? tabs.findIndex((t) => t.id === activeTabId) : -1;

    // cmd+shift+b — cycle the sidebar per Customize navigation > Collapsed behavior
    // (expanded <-> hidden by default, or expanded -> rail -> hidden). Works without a selected project.
    if (shortcutForCommand('sidebar.rail.toggle', e)) {
      e.preventDefault();
      ui.cycleSidebarMode();
      if (typeof document !== 'undefined') document.querySelector<HTMLElement>('.sidebar-expand-control')?.focus();
      return;
    }
    // cmd+b — toggle terminals/explorer mode (flips between the two
    // text-editing modes). Remappable in Settings → Shortcuts.
    if (shortcutForCommand('sidebar.toggle', e)) {
      if (!projectId) return;
      e.preventDefault();
      const cur = ui.projectView[projectId] ?? 'terminals';
      ui.setProjectView(projectId, cur === 'explorer' ? 'terminals' : 'explorer');
      return;
    }
    // cmd+p — project switcher / command palette. Remappable in Settings → Shortcuts.
    if (shortcutForCommand('thread.search', e)) {
      e.preventDefault();
      ui.setPaletteOpen(true);
      return;
    }
    // cmd+e — quick open file in selected project. Remappable in Settings → Shortcuts.
    if (shortcutForCommand('file.quickOpen', e)) {
      if (!projectId) return;
      e.preventDefault();
      ui.setQuickOpenOpen(true);
      return;
    }
    // cmd+shift+r — restart active terminal (kill+respawn for live, or
    // resurrect for exited). Pairs with cmd+w (close) so revival is one
    // chord; especially useful after a dev server crashes mid-session.
    if ((e.key === 'R' || (e.key === 'r' && e.shiftKey)) && e.shiftKey) {
      if (!projectId || !activeTabId) return;
      const active = tabs.find((t) => t.id === activeTabId);
      if (!active) return;
      e.preventDefault();
      const live = active.status !== 'exited';
      if (live && !window.confirm(cliAgentRestartConfirm(active.title))) return;
      data.restartTerminal(activeTabId, projectId).catch(() => {});
      return;
    }
    // cmd+, — toggle Settings (the project's, while drilled into one).
    // Remappable in Settings → Shortcuts.
    if (shortcutForCommand('settings.open', e)) {
      e.preventDefault();
      ui.toggleSettings();
      return;
    }
    // cmd+n — New Chat in the current project, or Home outside project focus.
    // Remappable in Settings → Shortcuts. Distinct from cmd+t, which still
    // spawns a CLI terminal tab in the selected project.
    if (shortcutForCommand('thread.new', e)) {
      e.preventDefault();
      const chatProjectId = getScopedProjectId() ?? ui.focusedProjectId;
      if (chatProjectId) appNavigate(getNewThreadRoutePath(chatProjectId));
      else ui.setNav('home');
      return;
    }
    // cmd+f — search in the thread the user is in. Remappable in Settings →
    // Shortcuts. Checked before terminal find below, which keeps cmd+f
    // whenever focus is in a terminal (or no thread view takes the key).
    if (openThreadFind(e)) return;
    // cmd+. — close the agent or thread inspector modal. Escape is reserved
    // for the embedded terminal's interrupt (the only way to cancel Claude
    // mid-task), so the inspector gets its own dismiss chord. No-op when no
    // modal is open.
    if (e.key === '.') {
      if (ui.agentModal) {
        e.preventDefault();
        ui.closeAgentModal();
        return;
      }
      if (!ui.threadModal) return;
      e.preventDefault();
      ui.closeThreadModal();
      return;
    }
    // cmd+i — toggle Inbox. From the Inbox, returns to the view that was open
    // before it (Home only when there is none), as a round-trip key.
    if (e.key === 'i' && !e.shiftKey) {
      e.preventDefault();
      ui.toggleInbox();
      return;
    }
    // cmd+o — jump to the Agents dashboard (kanban). Exits any opened
    // project; from anywhere it lands you on the board.
    if (e.key === 'o' && !e.shiftKey) {
      e.preventDefault();
      if (ui.nav !== 'agents') ui.setNav('agents');
      ui.exitProjectFocus();
      return;
    }
    // cmd+j — toggle Scheduler. From the Scheduler, returns to the view that
    // was open before it (store.toggleScheduler), like cmd+i with the Inbox.
    if (e.key === 'j' && !e.shiftKey) {
      e.preventDefault();
      ui.toggleScheduler();
      return;
    }
    // cmd+/ or cmd+? — keyboard shortcuts help
    if (e.key === '/' || e.key === '?') {
      e.preventDefault();
      ui.setShortcutsOpen(!ui.shortcutsOpen);
      return;
    }
    // cmd+shift+f — search file contents in selected project
    if ((e.key === 'F' || e.key === 'f') && e.shiftKey) {
      if (!projectId) return;
      e.preventDefault();
      ui.setSearchOpen(true);
      return;
    }
    // cmd+shift+g — toggle explorer Changes view (only meaningful in
    // explorer mode; no-op in terminal mode so we don't clobber chrome).
    if ((e.key === 'G' || e.key === 'g') && e.shiftKey) {
      if (!projectId) return;
      const mode = ui.projectView[projectId] ?? 'terminals';
      if (mode !== 'explorer') return;
      e.preventDefault();
      ui.toggleExplorerTreeMode(projectId);
      return;
    }
    // cmd+d — toggle diff-vs-HEAD on the open file. Same gating: only fires
    // when the explorer is the active surface.
    if (e.key === 'd' && !e.shiftKey) {
      if (!projectId) return;
      const mode = ui.projectView[projectId] ?? 'terminals';
      if (mode !== 'explorer') return;
      if (!ui.explorerFile[projectId]) return;
      e.preventDefault();
      ui.toggleExplorerDiff(projectId);
      return;
    }
    // cmd+f — find in terminal
    if (e.key === 'f' && !e.shiftKey) {
      if (!projectId || !activeTabId) return;
      e.preventDefault();
      ui.setFindOpen(true);
      return;
    }
    // cmd+k — clear active terminal scrollback
    if (e.key === 'k' && !e.shiftKey) {
      const target = getActiveTerminalId();
      if (!target) return;
      e.preventDefault();
      getTerminal(target)?.clear();
      return;
    }
    // cmd+t — new tab using the project's one-click default: a pinned default
    // persona (on its baseProfile) or the default profile (falls back to
    // 'claude' when neither is set).
    if (e.key === 't' && !e.shiftKey) {
      if (!projectId) return;
      e.preventDefault();
      const launch = defaultLaunchForProject(projectId);
      data.createTerminal(projectId, launch.profile, 80, 24, {
        personaId: launch.personaId,
        profileSource: 'seeded-default'
      }).then((s) => {
        if (s) ui.selectTab(projectId, s.id);
      }).catch(() => {});
      return;
    }
    // cmd+shift+d — duplicate active tab (same launch profile)
    if ((e.key === 'D' || (e.key === 'd' && e.shiftKey)) && e.shiftKey) {
      if (!projectId || !activeTabId) return;
      const active = tabs.find((t) => t.id === activeTabId);
      if (!active) return;
      e.preventDefault();
      data.createTerminal(projectId, active.profile, 80, 24).then((s) => {
        if (s) ui.selectTab(projectId, s.id);
      }).catch(() => {});
      return;
    }
    // cmd+shift+t — bring back the last removed tab. Prefer resuming the most
    // recently detached (background) session — that restores the live pty with
    // its scrollback — and fall back to reopening the last closed tab (a fresh
    // pty) when nothing is detached. This matches the browser/editor muscle
    // memory that ⌘⇧T undoes your last tab removal.
    if ((e.key === 'T' || (e.key === 't' && e.shiftKey)) && e.shiftKey) {
      if (!projectId) return;
      e.preventDefault();
      data.restoreLastDetached(projectId).then((restored) => {
        if (restored) return; // a background session was resumed
        data.reopenLastClosed(projectId).then((s) => {
          if (s) ui.selectTab(projectId, s.id);
        }).catch(() => {});
      }).catch(() => {});
      return;
    }
    // cmd+shift+w — ARCHIVE the current tab (Delete for a plain shell):
    // terminate the process and remove it. The keyboard counterpart to
    // right-click → Archive (⌘W only hides, so without this there'd be no
    // keyboard path to actually end a process).
    // Confirm for a live session so a stray chord can't kill a running agent;
    // an exited tombstone is dismissed without a prompt. ⌘⇧T reopens.
    if ((e.key === 'W' || (e.key === 'w' && e.shiftKey)) && e.shiftKey) {
      if (!projectId || !activeTabId) return;
      e.preventDefault();
      const active = tabs.find((t) => t.id === activeTabId);
      if (active?.pinned) return;
      if (
        active &&
        active.status !== 'exited' &&
        !window.confirm(cliAgentRemoveConfirm(active, cliAgentKeepsHistoryIn(active, projectId)))
      ) {
        return;
      }
      // Intentionally no `keepFinished`: this chord is the keyboard twin of Archive, which
      // removes the card even with CLI-friendly mode on (#852).
      data.closeTerminal(activeTabId, projectId).catch(() => {});
      return;
    }
    // cmd+w — hide the current tab (does NOT kill the process). A live session
    // detaches to the background, resumable from the + menu or ⌘⇧T; an exited
    // tombstone is just dismissed. Terminating a process is only ever via the
    // tab's right-click → Archive / Delete. Non-destructive, so no confirm.
    if (e.key === 'w' && !e.shiftKey) {
      if (!projectId || !activeTabId) return;
      e.preventDefault();
      const active = tabs.find((t) => t.id === activeTabId);
      if (active?.pinned) return;
      if (active && active.status !== 'exited') {
        data.hideTerminal(activeTabId, projectId).catch(() => {});
      } else {
        data.closeTerminal(activeTabId, projectId).catch(() => {});
      }
      return;
    }
    // cmd+1..9 (or cmd+shift+1..9) — switch tab / project.
    // Use e.code so shift+digit (which yields !@#…) still matches.
    const digitMatch = /^Digit([1-9])$/.exec(e.code);
    if (digitMatch) {
      const idx = parseInt(digitMatch[1], 10) - 1;
      if (e.shiftKey) {
        const ordered = sortProjectsForDisplay(data.projects);
        const target = ordered[idx];
        if (!target) return;
        e.preventDefault();
        ui.selectProject(target.id);
        return;
      }
      if (!projectId || !tabs[idx]) return;
      e.preventDefault();
      ui.selectTab(projectId, tabs[idx].id);
      return;
    }
    // cmd+] / cmd+[ — next/prev tab; with shift, next/prev project.
    if (e.key === ']' || e.key === '[') {
      const dir = e.key === ']' ? 1 : -1;
      if (e.shiftKey) {
        const ordered = sortProjectsForDisplay(data.projects);
        if (ordered.length === 0) return;
        e.preventDefault();
        const curIdx = projectId ? ordered.findIndex((p) => p.id === projectId) : -1;
        const next = ((curIdx < 0 ? 0 : curIdx + dir) + ordered.length) % ordered.length;
        ui.selectProject(ordered[next].id);
        return;
      }
      if (!projectId || tabs.length === 0) return;
      e.preventDefault();
      const next = (activeIdx + dir + tabs.length) % tabs.length;
      ui.selectTab(projectId, tabs[next].id);
      return;
    }
  };

  window.addEventListener('keydown', handler, true);
  return () => window.removeEventListener('keydown', handler, true);
}
