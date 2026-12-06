/**
 * Resolves where clicking a notification (a native OS alert, or a row in
 * {@link NotificationsDrawer}) should land — the single place both surfaces
 * call so they stay in lockstep.
 *
 * Default behavior lands on the SPECIFIC entry in the full Inbox (not the
 * generic overview): select the entry's project, switch nav to `'inbox'`, and
 * select the entry in {@link useInboxSelection} so `InboxDetail` renders it.
 *
 * An extension-pushed entry may instead carry {@link InboxEntry.target} — see
 * its doc comment for the trust chain (host-authenticated at push time,
 * self-only). This module re-validates it AGAIN at click time against the
 * LIVE merged module registry (Rule 1: never trust a persisted redirect
 * blindly — the module may have been disabled/uninstalled since the entry was
 * pushed) and falls back to the default Inbox landing when the target no
 * longer resolves to a renderable surface.
 */

import { resolveBotReply, openBotReply } from './bot-reply-notifications.js';
import { useThreads } from '../thread-store.js';
import type { InboxEntry } from '@zana-ai/zcc-domain/product';
import { useData, useUi, useInboxRead, useInboxSelection } from '../store.js';
import { getMergedModule } from '../modules/index.js';
import { getInboxRoutePath, getThreadRoutePath } from './route-paths.js';
import { getScopedProjectId } from './windowScope.js';
import { originRecord, rememberRecordNavigation } from './record-conversations.js';
import { hrefForPluginNavPanel } from '../plugins/plugin-nav-href.js';
import { listNavPanels } from '../plugins/plugin-slots.js';
import { pluginWorkModes } from './work-mode.js';
import { openProfileLocation, profileCatalogue, profileForAttention } from './view-profiles.js';

/** Resolve against locally owned tabs, never against profile names supplied in a notification. */
export function notificationProfile(entry: InboxEntry, lookup = profileForAttention) {
  const { threadId } = entry.origin ?? {};
  if (threadId) return lookup(`thread:${threadId}`, entry.projectId);
  if (entry.sessionId) return lookup(`agent:${entry.sessionId}`, entry.projectId);
  return lookup('', entry.projectId);
}

/** Land on the default Inbox detail view for `entry`, marking it read. */
function focusInboxEntryDefault(entry: InboxEntry): void {
  const ui = useUi.getState();
  const profile = useData.getState().customViewsEnabled && !getScopedProjectId() && !ui.focusedProjectId && notificationProfile(entry);
  ui.selectProject(entry.projectId);
  if (!profile || !openProfileLocation(profile.id, getInboxRoutePath())) ui.setNav('inbox');
  useInboxSelection.getState().select(entry.id);
  useInboxRead.getState().markRead(entry.id);
}

/**
 * Resolve and apply the click destination for a notification tied to `entry`.
 * Always marks the entry read. Safe to call for any entry, targeted or not.
 */
let notificationSequence = 0;
export function focusInboxEntry(entry: InboxEntry): void {
  const sequence = ++notificationSequence;
  const targetModuleId = entry.target?.moduleId;
  if (!targetModuleId) {
    const id = entry.origin?.threadId;
    if (id && useThreads.getState().threads.some(t => t.id === id && t.projectId === entry.projectId && t.originPluginId === 'bots')) {
      const location = window.location?.href;
      void resolveBotReply(id).catch(() => null).then(reply => {
        if (sequence !== notificationSequence || location !== window.location?.href) return;
        if (reply?.projectId === entry.projectId && openBotReply(reply)) useInboxRead.getState().markRead(entry.id);
        else focusInboxEntryDefault(entry);
      });
      return;
    }
    if (id && useData.getState().customViewsEnabled && !getScopedProjectId() && !useUi.getState().focusedProjectId) {
      const location = window.location?.href;
      void originRecord(id).then(page => {
        if (sequence !== notificationSequence || location !== window.location?.href) return;
        const profile = useData.getState().customViewsEnabled && notificationProfile(entry);
        if (page?.page?.mention && page.view && page.projectId === entry.projectId && profile) {
          const panels = listNavPanels();
          const panel = panels.find(row => row.pluginId === page.pluginId && (row.path ?? row.id) === page.panel);
          const owner = profileCatalogue(pluginWorkModes(panels)).find(row => row.id === profile.id);
          const inProfile = !!panel && owner?.provider === page.pluginId + '/' + panel.id;
          const href = inProfile ? hrefForPluginNavPanel(page.pluginId, page.panel, page.view) : getThreadRoutePath(id, entry.projectId);
          if (openProfileLocation(profile.id, href)) {
            if (inProfile) rememberRecordNavigation(id, page, profile.id);
            useInboxRead.getState().markRead(entry.id);
            return;
          }
        }
        focusInboxEntryDefault(entry);
      }).catch(() => { if (sequence === notificationSequence && location === window.location?.href) focusInboxEntryDefault(entry); });
      return;
    }
    focusInboxEntryDefault(entry);
    return;
  }
  const mod = getMergedModule(targetModuleId);
  if (!mod || !mod.panel) {
    // Module gone, disabled, or panel-less by the time the click happened —
    // degrade to the entry's own Inbox landing rather than a dead nav.
    focusInboxEntryDefault(entry);
    return;
  }
  const ui = useUi.getState();
  if (mod.projectTab) {
    // Per-project surface: the Workspace only renders while `nav === 'projects'`
    // (mirrors `revealLibraryDoc`'s ordering — set nav BEFORE entering focus, and
    // enter focus BEFORE setting the mode, so the mode isn't reset by focus's own
    // default-to-agents behavior).
    ui.setNav('projects');
    ui.enterProjectFocus(entry.projectId);
    ui.setProjectView(entry.projectId, mod.id);
  } else {
    // Cross-project sidebar surface: just switch nav, still scoping the
    // selected project for context.
    ui.selectProject(entry.projectId);
    ui.setNav(mod.id);
  }
  useInboxRead.getState().markRead(entry.id);
}
