import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { ChevronRight } from 'lucide-react';
import { useLocation, useNavigate } from 'react-router-dom';
import { botRef, botRefKey, useProfileBotDirectory, type ProfileBot } from '../../lib/profile-bots.js';
import { getThreadRoutePath, threadIdFromPath } from '../../lib/route-paths.js';
import { ZanaIcon } from '../icons/ZanaIcon.js';
import { useThreads } from '../../thread-store.js';
import { primaryAssistantStatus } from './primary-assistant-status.js';
import { useMobileNavDismiss } from '../mobile-nav-context.js';
import './primary-assistant-shortcut.css';

export function usePrimaryAssistant(enabled = true) {
  const { bots, providers } = useProfileBotDirectory(enabled);
  const bot = bots.find(bot => bot.primaryInBasic === true);
  const provider = providers.find(panel => panel.pluginId === bot?.contributorId)?.experimental_profileBots;
  return bot && provider ? { bot, open: provider.open } : undefined;
}

export function PrimaryAssistantRailHeader({ viewId }: { viewId?: string }) {
  const assistant = usePrimaryAssistant();
  const dismissMobileNav = useMobileNavDismiss();
  if (!assistant) return null;
  return <PrimaryAssistantShortcut key={botRefKey(botRef(assistant.bot))} {...assistant}
    viewId={viewId} onNavigate={dismissMobileNav ?? undefined} />;
}

export function PrimaryAssistantShortcut({ bot, open, viewId, onNavigate, ...dragProps }: {
  bot: ProfileBot;
  open(contributorId: string, botId: string): Promise<string>;
  viewId?: string;
  onNavigate?(): void;
}) {
  const location = useLocation();
  const navigate = useNavigate();
  const labelId = useId();
  const descriptionId = labelId + '-description';
  const request = useRef(0);
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState('');
  const currentThreadId = threadIdFromPath(location.pathname);
  const active = Boolean(bot.mainThreadId && currentThreadId === bot.mainThreadId);
  const threads = useThreads(s => s.threads);
  const conversationIds = useMemo(() => new Set([...(bot.conversationThreadIds ?? []), ...(bot.mainThreadId ? [bot.mainThreadId] : [])]),
    [bot.conversationThreadIds, bot.mainThreadId]);
  const status = useMemo(() => primaryAssistantStatus(threads, conversationIds, currentThreadId ?? null),
    [threads, conversationIds, currentThreadId]);

  useEffect(() => {
    setOpening(false);
    setError('');
    return () => { request.current++; };
  }, [location.key]);

  async function openAssistant() {
    if (active) {
      onNavigate?.();
      return;
    }
    const current = ++request.current;
    setOpening(true);
    setError('');
    try {
      const threadId = await open(bot.contributorId, bot.id);
      if (request.current !== current) return;
      navigate(getThreadRoutePath(threadId), { state: viewId ? { viewProfileId: viewId } : undefined });
      onNavigate?.();
    } catch (cause) {
      if (request.current === current) setError(cause instanceof Error ? cause.message : 'Could not open the conversation.');
    } finally {
      if (request.current === current) setOpening(false);
    }
  }

  return <>
    <button {...dragProps} type="button" className="primary-assistant-shortcut" data-status={status.kind} aria-labelledby={labelId} aria-describedby={descriptionId}
      title={bot.name}
      aria-current={active ? 'page' : undefined}
      aria-busy={opening} disabled={opening} onClick={() => void openAssistant()}>
      <span className="primary-assistant-shortcut-mark"><ZanaIcon size={22} />
        {status.kind !== 'idle' && <span className="primary-assistant-shortcut-dot" aria-hidden="true" />}
      </span>
      <span className="primary-assistant-shortcut-label">
        <strong id={labelId}>{bot.name}</strong>
        <span id={descriptionId} className="primary-assistant-shortcut-status" data-testid="primary-assistant-status">{status.label}</span>
      </span>
      <ChevronRight className="primary-assistant-shortcut-chevron" size={14} aria-hidden="true" />
    </button>
    {error && <p className="primary-assistant-shortcut-error" role="alert">{error}</p>}
  </>;
}
