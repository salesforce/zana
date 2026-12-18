import { BotReplyNotifications, openBotReply } from '../lib/bot-reply-notifications.js';
import { useContext, useMemo } from 'react';
import { Bell, Check, FileText, HelpCircle, Settings, Target, type LucideIcon } from 'lucide-react';
import type { InboxEntry } from '@zana-ai/zcc-domain/product';
import { useData, useInbox, useInboxRead, useUi, useInboxScopeProjectId } from '../store.js';
import { classifyEntry, isBellInboxEntry, FEED_CATEGORIES, type FeedCategoryId } from '@zana-ai/zcc-domain/feed-categories';
import { inboxPrimaryTitle, inboxSecondaryLine } from '../lib/inboxPresentation.js';
import { focusInboxEntry, notificationProfile } from '../lib/inboxNavigation.js';
import { createAttentionProfileLookup } from '../lib/view-profiles.js';
import { appNavigate } from '../lib/app-navigate.js';
import { getSettingsRoutePath } from '../lib/route-paths.js';
import { QuickAccessPanelContent } from './QuickAccessPanel.js';
import { ZanaFairy } from './fairy/ZanaFairy.js';

/**
 * Quick-glance list of unread Inbox entries in the shared right panel —
 * the structural twin of {@link FavoriteAgentsDrawer}. Opened from the
 * titlebar bell ({@link useUi.toggleNotificationsDrawer}), which used to
 * navigate straight to the full Inbox nav route; that route is unchanged and
 * remains the deep "view all / triage" destination (reachable via the footer
 * link below).
 *
 * Shows only entries worth a quick glance: unread questions/reports (the
 * SIGNAL categories, per `feedCategories.ts`) plus any unread entry stamped
 * `notify: 'loud'` regardless of category — so a loud extension-pushed entry
 * always surfaces here even if it would otherwise classify as noise. Capped
 * at the most recent 20 qualifying entries; the full list lives in Inbox.
 */

const SECTION_ORDER: { id: FeedCategoryId | 'other'; label: string }[] = [
  { id: 'question', label: 'Needs your answer' },
  { id: 'goal', label: 'Goals' },
  { id: 'report', label: 'Reports' },
  { id: 'other', label: 'Other' }
];

const DRAWER_MAX_ENTRIES = 20;

const SECTION_ICONS: Record<string, LucideIcon> = {
  HelpCircle,
  Target,
  FileText
};

function sectionIcon(id: FeedCategoryId | 'other'): LucideIcon {
  if (id === 'other') return Bell;
  return SECTION_ICONS[FEED_CATEGORIES[id].icon ?? ''] ?? Bell;
}

function sectionFor(entry: InboxEntry): FeedCategoryId | 'other' {
  const category = classifyEntry(entry);
  if (category === 'question' || category === 'goal' || category === 'report') return category;
  return 'other';
}

export function NotificationsDrawer() {
  const replies = useContext(BotReplyNotifications);
  const setOpen = useUi((s) => s.setNotificationsDrawerOpen);
  const entries = useInbox((s) => s.entries);
  const readIds = useInboxRead((s) => s.readIds);
  const projects = useData((s) => s.projects);
  const scopeProjectId = useInboxScopeProjectId();

  const sections = useMemo(() => {
    const scoped = scopeProjectId ? entries.filter((e) => e.projectId === scopeProjectId) : entries;
    const unread = scoped.filter((e) => !readIds[e.id] && isBellInboxEntry(e)).sort((a, b) => b.ts - a.ts);
    const worthy = unread.slice(0, DRAWER_MAX_ENTRIES);
    const byId: Record<FeedCategoryId | 'other', InboxEntry[]> = {
      question: [],
      goal: [],
      report: [],
      other: [],
      idea: [],
      'agent-closed': [],
      scheduled: [],
      heartbeat: [],
      'follow-up': [],
      routine: [],
      system: []
    };
    for (const e of worthy) byId[sectionFor(e)].push(e);
    return {
      worthy,
      total: unread.length,
      list: SECTION_ORDER.filter((s) => byId[s.id].length > 0).map((s) => ({ ...s, entries: byId[s.id] }))
    };
  }, [entries, readIds, scopeProjectId]);

  const total = sections.worthy.length;
  const lookup = !scopeProjectId && total ? createAttentionProfileLookup() : undefined;

  const goToInbox = () => {
    setOpen(false);
    useUi.getState().setNav('inbox');
  };

  // Resolve the click destination via the shared resolver — the specific
  // entry's project + detail pane by default, or the extension's own
  // `target` surface when the entry carries one (see inboxNavigation.ts).
  const openEntry = (entry: InboxEntry) => {
    setOpen(false);
    focusInboxEntry(entry);
  };

  const scopeName = scopeProjectId ? projects.find((p) => p.id === scopeProjectId)?.name ?? 'This project' : 'All projects';

  return (
    <QuickAccessPanelContent summary={<div className="notifications-drawer-summary">
      <span>{sections.total + replies.length} unread · {scopeName}</span>
      <button className="quick-access-icon-button" type="button" aria-label="Notification settings" title="Notification settings"
        onClick={() => { setOpen(false); appNavigate(getSettingsRoutePath('notifications')); }}>
        <Settings size={15} aria-hidden="true" />
      </button>
    </div>}
      footer={sections.total > total ? `View all in Inbox · showing ${total} of ${sections.total}` : 'View all in Inbox'}
      onViewAll={goToInbox} footerButtonClass="notifications-drawer-view-all">
      {total === 0 && !replies.length ? (
        <div className="quick-access-empty">
          <span className="quick-access-empty-icon quick-access-empty-icon--fairy"><ZanaFairy mood="still" /></span>
          <h3>You&rsquo;re all caught up</h3>
          <p>New questions and updates will appear here.</p>
        </div>
      ) : (
        <div className="quick-access-list">
          {replies.length > 0 && <section className="quick-access-section" aria-label="Bot replies">
            <h3 className="quick-access-section-heading">Bot replies</h3>
            {replies.map(reply => <button key={reply.threadId} type="button" className="quick-access-row notifications-drawer-row"
              onClick={() => { if (openBotReply(reply)) setOpen(false); }}>
              <span className="quick-access-row-text"><span className="quick-access-row-title">{reply.name} replied</span>
                <span className="quick-access-row-subtitle">{reply.title}</span></span>
            </button>)}
          </section>}
          {sections.list.map((section) => {
            const Icon = sectionIcon(section.id);
            return (
              <section key={section.id} className="quick-access-section" data-urgent={section.id === 'question'}
                aria-labelledby={`notification-section-${section.id}`}>
                <h3 className="quick-access-section-heading" id={`notification-section-${section.id}`}>
                  {section.label}<span className="quick-access-section-count">{section.entries.length}</span>
                </h3>
                {section.entries.map((entry) => {
                  const project = projects.find((p) => p.id === entry.projectId);
                  const projectName = project?.name ?? entry.projectLabel ?? entry.projectId;
                  const profile = lookup && notificationProfile(entry, lookup);
                  const title = inboxPrimaryTitle(entry);
                  const secondary = inboxSecondaryLine(entry);
                  return (
                    <div key={entry.id} className="notifications-drawer-item">
                      <button type="button" className="quick-access-row notifications-drawer-row"
                        onClick={() => openEntry(entry)} title={`${title} — ${projectName}`}>
                        <Icon size={16} className="quick-access-row-icon" aria-hidden="true" />
                        <span className="quick-access-row-text">
                          <span className="quick-access-row-title">{title}</span>
                          {secondary && <span className="quick-access-row-preview">{secondary}</span>}
                          <span className="quick-access-row-meta">
                            {profile && <span>{profile.name}</span>}
                            <span className="quick-access-row-project">{projectName}</span>
                            <time dateTime={new Date(entry.ts).toISOString()} title={new Date(entry.ts).toLocaleString()}>
                              {new Date(entry.ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}
                            </time>
                          </span>
                        </span>
                      </button>
                      <button type="button" className="quick-access-icon-button" aria-label="Mark as read"
                        aria-description={title} title="Mark as read"
                        onClick={event => {
                          const panel = event.currentTarget.closest('.quick-access-panel');
                          const marks = Array.from(panel?.querySelectorAll<HTMLButtonElement>('.notifications-drawer-item > .quick-access-icon-button') ?? []);
                          const index = marks.indexOf(event.currentTarget);
                          (marks[index + 1] ?? marks[index - 1] ?? panel?.querySelector<HTMLButtonElement>('[aria-selected="true"]'))?.focus();
                          useInboxRead.getState().markRead(entry.id);
                        }}>
                        <Check size={15} aria-hidden="true" />
                      </button>
                    </div>
                  );
                })}
              </section>
            );
          })}
        </div>
      )}
    </QuickAccessPanelContent>
  );
}
