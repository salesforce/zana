import { Notification } from 'electron';
import { classifyEntry, isBellInboxEntry } from '@zana-ai/zcc-domain/feed-categories';
import type { AppConfig, InboxEntry } from '@zana-ai/zcc-domain/product';

type Preferences = Pick<AppConfig, 'desktopInboxAlerts' | 'desktopInboxPreviews'>;
const privateAlert = { title: 'Zana', body: 'New Inbox activity' };

function eligible(entry: InboxEntry, level: Preferences['desktopInboxAlerts']) {
  if (level === 'off' || entry.notify === 'silent' || entry.notify === 'quiet') return false;
  if (entry.notify === 'loud') return true;
  if (level === 'questions') return classifyEntry(entry) === 'question';
  return level === 'all' && isBellInboxEntry(entry);
}

function excerpt(value: string | undefined, limit: number) {
  if (typeof value !== 'string') return '';
  const line = value.slice(0, 1024).replace(/\s+/gu, ' ').trim();
  const chars = Array.from(line);
  return chars.length > limit ? chars.slice(0, limit - 1).join('') + '…' : line;
}

function preview(entry: InboxEntry) {
  const question = classifyEntry(entry) === 'question';
  return {
    title: excerpt(entry.subject, 80) || excerpt(entry.projectLabel, 80) || 'Zana',
    body: excerpt(entry.comments, 160) || excerpt(entry.questions?.[0]?.prompt ?? entry.question?.prompt, 160)
      || (question ? 'Needs your answer' : privateAlert.body)
  };
}

export function createInboxNotifications(deps: {
  config(): Preferences;
  focused(): boolean;
  badge(value: string): void;
  open(id: string, projectId: string): void;
  failed(error: unknown): void;
}) {
  // Both the local store and the product stream can report a write. Remember
  // recent IDs only, including entries observed while a window was focused.
  const seen = new Set<string>();
  let sinceFocus = 0;

  function append(entry: InboxEntry) {
    const { id, projectId } = entry;
    if (seen.has(id)) return;
    if (seen.size >= 512) seen.delete(seen.values().next().value!);
    seen.add(id);
    try {
      const config = deps.config();
      if (!eligible(entry, config.desktopInboxAlerts) || deps.focused()) return;
      deps.badge(String(++sinceFocus));
      if (!Notification.isSupported()) return;
      const alert = new Notification(config.desktopInboxPreviews === false ? privateAlert : preview(entry));
      alert.once('click', () => deps.open(id, projectId));
      alert.once('failed', (_event, error) => deps.failed(error));
      alert.show();
    } catch (error) {
      deps.failed(error);
    }
  }

  // A test deliberately bypasses the focus/level gates. Only fixed sample
  // content can be sent through this IPC, and it never changes the badge.
  async function test(): Promise<'shown' | 'unsupported' | 'failed' | 'unconfirmed'> {
    try {
      if (!Notification.isSupported()) return 'unsupported';
      const alert = new Notification(deps.config().desktopInboxPreviews === false ? privateAlert : {
        title: 'Zana · Test notification', body: 'Desktop notifications are working.'
      });
      return await new Promise<'shown' | 'failed' | 'unconfirmed'>((resolve, reject) => {
        const timer = setTimeout(() => resolve('unconfirmed'), 5000);
        alert.once('show', () => { clearTimeout(timer); resolve('shown'); });
        alert.once('failed', () => { clearTimeout(timer); resolve('failed'); });
        try { alert.show(); } catch (error) { clearTimeout(timer); reject(error); }
      });
    } catch (error) {
      deps.failed(error);
      return 'failed';
    }
  }

  return { append, test, clearBadge() { sinceFocus = 0; deps.badge(''); } };
}
