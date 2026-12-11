import { useCallback, useEffect, useRef, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { apiJson } from '../../lib/fetch-with-app-surface.js';
import { product } from '../../lib/product-client.js';
import { resolveIcon } from '../../lib/resolveIcon.js';
import './conversation-starters.css';

export interface ConversationStarter {
  key: string;
  title: string;
  description?: string;
  prompt: string;
  icon?: string;
  logo?: string;
  sources: string[];
  signal: { value: string; label: string; attention?: boolean } | null;
}

interface StartersResponse { starters: ConversationStarter[]; updatedAt: number }

/** Always offered; they read nothing, so they never carry a signal. */
export const BUILTIN_STARTERS: readonly ConversationStarter[] = [
  {
    key: 'builtin:plan-day',
    title: 'Plan my day',
    prompt: 'Help me plan my day. Look at what is waiting on me and suggest an order to work through it.',
    icon: 'ListTodo',
    sources: [],
    signal: null
  },
  {
    key: 'builtin:idea',
    title: 'Think through an idea',
    prompt: 'I have an idea I would like to think through with you: ',
    icon: 'Lightbulb',
    sources: [],
    signal: null
  }
];

export const MAX_SIGNAL_CARDS = 3;
/** Re-read starters at most this often while the conversation stays open. */
export const RELOAD_AFTER_MS = 60_000;
const CACHE_MAX = 20;
/** Last response per project, so reopening an empty conversation shows cards at once. */
const lastResponse = new Map<string, StartersResponse>();

export function resetConversationStartersCache() {
  lastResponse.clear();
}

function remember(key: string, value: StartersResponse) {
  lastResponse.delete(key);
  lastResponse.set(key, value);
  while (lastResponse.size > CACHE_MAX) {
    const oldest = lastResponse.keys().next().value;
    if (oldest === undefined) break;
    lastResponse.delete(oldest);
  }
}

export function updatedLabel(updatedAt: number, now: number): string {
  const minutes = Math.floor((now - updatedAt) / 60_000);
  if (minutes < 1) return 'updated just now';
  if (minutes < 60) return `updated ${minutes} min ago`;
  return `updated ${Math.floor(minutes / 60)} h ago`;
}

/** Signal cards first (at most three), then everything else as chips. */
export function arrangeStarters(rows: readonly ConversationStarter[]) {
  const cards = rows.filter(row => row.signal).slice(0, MAX_SIGNAL_CARDS);
  const chips = [...rows.filter(row => !cards.includes(row)), ...BUILTIN_STARTERS];
  return { cards, chips };
}

function StarterIcon({ name }: { name?: string }) {
  const Icon = resolveIcon(name ?? 'Sparkles');
  return <Icon size={14} aria-hidden="true" />;
}

/**
 * Suggestions under the composer of an empty conversation. Plugins contribute
 * them with `zcc.ui.registerStarter`; a live signal turns a starter into a
 * card. Picking one fills the composer through `onPick` and never sends.
 */
export function ConversationStarters({ projectId, onPick }: {
  projectId: string | null;
  onPick: (prompt: string) => void;
}) {
  const cacheKey = projectId ?? '';
  const [data, setData] = useState<StartersResponse | null>(() => lastResponse.get(cacheKey) ?? null);
  const [loading, setLoading] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const request = useRef(0);
  const lastLoad = useRef(0);

  const load = useCallback(async (refresh: boolean) => {
    const id = ++request.current;
    lastLoad.current = Date.now();
    setLoading(true);
    const query = new URLSearchParams();
    if (projectId) query.set('projectId', projectId);
    if (refresh) query.set('refresh', '1');
    try {
      const qs = query.toString();
      const next = await apiJson<StartersResponse>(`/starters${qs ? `?${qs}` : ''}`);
      if (id !== request.current) return;
      const value = { starters: Array.isArray(next.starters) ? next.starters : [], updatedAt: next.updatedAt ?? Date.now() };
      remember(cacheKey, value);
      setData(value);
      setNow(Date.now());
    } catch {
      if (id === request.current) setData(previous => previous ?? { starters: [], updatedAt: Date.now() });
    } finally {
      if (id === request.current) setLoading(false);
    }
  }, [cacheKey, projectId]);

  useEffect(() => {
    setData(lastResponse.get(cacheKey) ?? null);
    void load(false);
    return () => { request.current += 1; };
  }, [cacheKey, load]);
  useEffect(() => product.pluginApps.onChanged(() => { void load(false); }), [load]);
  // Plugins can start, reload or change their signals without a plugin-app
  // event, so re-read on focus and once a minute while visible. The server
  // caches each signal for a minute, so this does not re-run plugin work.
  useEffect(() => {
    const visible = () => typeof document === 'undefined' || document.visibilityState !== 'hidden';
    const onFocus = () => { if (visible()) void load(false); };
    const timer = setInterval(() => {
      setNow(Date.now());
      if (visible() && Date.now() - lastLoad.current >= RELOAD_AFTER_MS) void load(false);
    }, 30_000);
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onFocus);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onFocus);
    };
  }, [load]);

  const { cards, chips } = arrangeStarters(data?.starters ?? []);
  const firstLoad = !data && loading;
  const hasLive = (data?.starters.length ?? 0) > 0;

  return (
    <section className="conversation-starters" aria-label="Conversation starters" aria-busy={loading || undefined}>
      {(hasLive || firstLoad) && (
        <div className="conversation-starters-head">
          <span>Today{data ? <span className="conversation-starters-updated"> · {updatedLabel(data.updatedAt, now)}</span> : null}</span>
          <button type="button" className="conversation-starters-refresh" onClick={() => void load(true)} disabled={loading}
            aria-label="Refresh starters" title="Refresh">
            <RefreshCw size={12} aria-hidden="true" className={loading ? 'is-spinning' : undefined} />
          </button>
        </div>
      )}
      {firstLoad ? (
        <div className="conversation-starters-cards" aria-hidden="true">
          {[0, 1, 2].map(index => <div key={index} className="conversation-starter-card is-skeleton" />)}
        </div>
      ) : cards.length > 0 && (
        <div className="conversation-starters-cards">
          {cards.map(card => (
            <button key={card.key} type="button" className="conversation-starter-card" onClick={() => onPick(card.prompt)}
              data-attention={card.signal?.attention || undefined}>
              <span className="conversation-starter-card-top">
                <span className="conversation-starter-value">{card.signal!.value}</span>
                {card.signal?.attention && <span className="conversation-starter-dot" aria-label="Needs you" role="img" />}
                {(card.sources.length > 0 || card.logo) && <span className="conversation-starter-sources">
                  {card.logo && /^data:image\//.test(card.logo) && <img className="conversation-starter-logo" src={card.logo} alt="" draggable={false} />}
                  {card.sources.join(' · ')}
                </span>}
              </span>
              <span className="conversation-starter-label" title={card.signal!.label}>{card.signal!.label}</span>
              <span className="conversation-starter-title">
                <StarterIcon name={card.icon} /><span className="conversation-starter-title-text">{card.title}</span>
                <span aria-hidden="true">→</span>
              </span>
            </button>
          ))}
        </div>
      )}
      <div className="conversation-starters-chips">
        {chips.map(chip => (
          <button key={chip.key} type="button" className="conversation-starter-chip" onClick={() => onPick(chip.prompt)}
            title={chip.description}>
            <StarterIcon name={chip.icon} />{chip.title}
          </button>
        ))}
      </div>
    </section>
  );
}
