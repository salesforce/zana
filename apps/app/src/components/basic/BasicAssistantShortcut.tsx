import { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import type { ProfileBot } from '../../lib/profile-bots.js';
import { getThreadRoutePath, threadIdFromPath } from '../../lib/route-paths.js';
import { ZanaIcon } from '../icons/ZanaIcon.js';

export function BasicAssistantShortcut({ bot, open, viewId, onNavigate }: {
  bot: ProfileBot;
  open(contributorId: string, botId: string): Promise<string>;
  viewId?: string;
  onNavigate(): void;
}) {
  const location = useLocation();
  const navigate = useNavigate();
  const request = useRef(0);
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState('');
  const active = Boolean(bot.mainThreadId && threadIdFromPath(location.pathname) === bot.mainThreadId);

  useEffect(() => {
    setOpening(false);
    setError('');
    return () => { request.current++; };
  }, [location.key]);

  async function openAssistant() {
    if (active) {
      onNavigate();
      return;
    }
    const current = ++request.current;
    setOpening(true);
    setError('');
    try {
      const threadId = await open(bot.contributorId, bot.id);
      if (request.current !== current) return;
      navigate(getThreadRoutePath(threadId), { state: viewId ? { viewProfileId: viewId } : undefined });
      onNavigate();
    } catch (cause) {
      if (request.current === current) setError(cause instanceof Error ? cause.message : 'Could not open the conversation.');
    } finally {
      if (request.current === current) setOpening(false);
    }
  }

  return <>
    <button type="button" className="basic-ui-assistant" aria-current={active ? 'page' : undefined}
      aria-busy={opening} disabled={opening} onClick={() => void openAssistant()}>
      <ZanaIcon size={17} />{bot.name}
    </button>
    {error && <p className="basic-ui-sidebar-empty" role="alert">{error}</p>}
  </>;
}
