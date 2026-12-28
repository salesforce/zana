import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ArrowLeft, Bot, FileText, FolderOpen, Inbox, MessageSquare, Search } from 'lucide-react';
import type { ThreadHistoryPage, ThreadHistoryRow } from '@zana-ai/zcc-domain/product';
import type { ThreadListItem } from '../../thread-store.js';
import { threadPreviewText } from '@zana-ai/zcc-thread-view';
import { product } from '../../lib/product-client.js';
import { botRef, botRefKey, type ProfileBot, type ProfileBotDirectory } from '../../lib/profile-bots.js';
import { savedThreadTitle } from '../../lib/bot-discussion-title.js';
import { threadRailStatus } from '../fleet-item.js';
import { readThreadRecentItems, recentItemLabel } from '../thread/secondary-panel/threadRecentItems.js';
import { openRecentFileForThread } from '../thread/secondary-panel/useThreadOpenFileSignal.js';
import './basic-team.css';

type Tool = 'Search everything' | 'Needs you' | 'Files';
type Conversation = Pick<ThreadListItem, 'id' | 'title' | 'projectId' | 'originPluginId'>;
type Props = {
  threads: readonly ThreadListItem[];
  directory: ProfileBotDirectory;
  scope: string | null;
  projects: ReadonlyMap<string, string>;
  openThread(id: string, sequence?: number): void;
};
const title = (t: Conversation) => t.title ? savedThreadTitle(t.title, t.originPluginId) : 'New conversation';
const clock = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
const day = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });
export function teamTime(ms: number) {
  return (new Date(ms).toDateString() === new Date().toDateString() ? clock : day).format(ms);
}

/** One bounded history page per settled roster change, never a timeline per sidebar row. */
export function useTeamPreviews(threads: readonly ThreadListItem[], scope: string | null, hidden: boolean) {
  const [page, setPage] = useState<{ scope: string | null; rows: ThreadHistoryRow[] }>();
  const revision = threads.filter(t => !t.archivedAt && t.visibility !== 'hidden' && (!scope || t.projectId === scope)
    && threadRailStatus(t) !== 'Working').slice(0, 40).map(t => t.id + '/' + (t.maxSeq ?? t.updatedAt)).join(',');
  useEffect(() => {
    if (hidden || !revision) return;
    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        const result = await product.threads.history({ archived: 'active', includePreview: true, projectId: scope ?? undefined });
        if (!cancelled) setPage({ scope, rows: result.rows });
      } catch { /* The roster still works while history is unavailable. */ }
    }, 450);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [revision, scope, hidden]);
  return useMemo(() => new Map(page?.scope === scope ? page.rows.map(row => [row.id, row.preview ? { ...row, preview: threadPreviewText(row.preview) } : row]) : []), [page, scope]);
}

export function BasicTeamTools({ children, reveal, ...props }: Props & {
  children(actions: { needsYou: React.ReactElement; files: React.ReactElement }): ReactNode;
  reveal?(): void;
}) {
  const [tool, setTool] = useState<Tool>();
  const { threads, scope } = props;
  const searchTrigger = useRef<HTMLButtonElement>(null);
  const opener = useRef<HTMLButtonElement | null>(null);
  const searchField = useRef<HTMLInputElement>(null);
  const open = (next: Tool, button: HTMLButtonElement) => {
    opener.current = button;
    setTool(next);
  };
  useLayoutEffect(() => {
    if (tool || !opener.current) return;
    opener.current.focus({ preventScroll: true });
    opener.current = null;
  }, [tool]);
  const live = useMemo(() => threads.filter(t => !t.archivedAt && t.visibility !== 'hidden' && (!scope || t.projectId === scope))
    .sort((a, b) => (b.updatedAt ?? b.createdAt) - (a.updatedAt ?? a.createdAt)), [scope, threads]);
  const pending = live.filter(t => threadRailStatus(t) === 'Needs you');
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.altKey || event.shiftKey || !(event.metaKey || event.ctrlKey)
        || event.key.toLowerCase() !== 'k' || document.querySelector('[aria-modal="true"], .xterm.focus')) return;
      event.preventDefault();
      reveal?.();
      if (searchTrigger.current) open('Search everything', searchTrigger.current);
      if (tool === 'Search everything') {
        searchField.current?.focus();
        searchField.current?.select();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [tool, reveal]);
  return <>
    <nav className="basic-team-tools" aria-label="Team chat" hidden={!!tool}>
      <button ref={searchTrigger} className="basic-team-search" type="button" onClick={event => open('Search everything', event.currentTarget)}>
        <Search size={15} aria-hidden /> Search everything
        <kbd aria-hidden>{/Mac/.test(navigator.platform) ? '⌘ K' : 'Ctrl K'}</kbd>
      </button>
      <div className="basic-ui-conversations">
        {children({
          needsYou: <button type="button" className="basic-team-action" onClick={event => open('Needs you', event.currentTarget)}>
            <Inbox size={16} aria-hidden />Needs you
            {pending.length > 0 && <span className="basic-team-count">{pending.length}</span>}
          </button>,
          files: <button type="button" className="basic-team-action" onClick={event => open('Files', event.currentTarget)}>
            <FolderOpen size={16} aria-hidden />Files
          </button>,
        })}
      </div>
    </nav>
    {tool && <TeamResults key={tool + scope} searchField={searchField} {...props} threads={tool === 'Needs you' ? pending : live}
      tool={tool} close={() => setTool(undefined)} />}
  </>;
}

function TeamResults({ tool, close, scope, projects, directory, threads, openThread, searchField }: Props & {
  tool: Tool;
  close(): void;
  searchField: React.RefObject<HTMLInputElement | null>;
}) {
  const [query, setQuery] = useState('');
  const back = useRef<HTMLButtonElement>(null);
  const results = useRef<HTMLDivElement>(null);
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState('');
  const mounted = useRef(false);
  const search = tool === 'Search everything';
  const review = tool === 'Needs you';
  const needle = query.trim().toLocaleLowerCase();
  const [page, setPage] = useState<ThreadHistoryPage>();
  const [offset, setOffset] = useState(0);
  const [loading, setLoading] = useState(false);
  useEffect(() => {
    mounted.current = true;
    (searchField.current ?? back.current)?.focus();
    return () => { mounted.current = false; };
  }, [searchField]);
  useEffect(() => {
    if (!search || !needle) return;
    let cancelled = false;
    setLoading(true);
    const timer = setTimeout(async () => {
      try {
        const next = await product.threads.history({ query: needle, projectId: scope ?? undefined, archived: 'all', offset });
        if (!cancelled) setPage(prev => ({ ...next, rows: offset ? [...(prev?.rows ?? []), ...next.rows] : next.rows }));
      } catch {
        if (!cancelled) setError('Could not search saved messages. Try again.');
      } finally { if (!cancelled) setLoading(false); }
    }, 220);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [needle, scope, search, offset]);
  const files = useMemo(() => review ? [] : threads.slice(0, 100).flatMap(thread => readThreadRecentItems(thread.id)
    .flatMap(file => file.kind === 'file' ? [{ thread, file }] : [])).sort((a, b) => b.file.openedAt - a.file.openedAt), [threads, review]);
  const matches = (text: string) => text.toLocaleLowerCase().includes(needle);
  const bots = search && needle ? directory.bots.filter(b => (!scope || b.projectId === scope) && matches(b.name)) : [];
  const filteredFiles = (!search || needle) ? files.filter(({ file }) => matches(file.path)).slice(0, 50) : [];
  const show = (thread: string, sequence?: number) => { close(); openThread(thread, sequence); };
  const openBot = async (bot: ProfileBot) => {
    const provider = directory.providers.find(p => p.pluginId === bot.contributorId)?.experimental_profileBots;
    if (!provider) return;
    setOpening(true);
    try {
      const id = await provider.open(bot.contributorId, bot.id);
      if (mounted.current) show(id);
    } catch {
      if (mounted.current) { setOpening(false); setError('Could not open this teammate. Try again.'); }
    }
  };
  const history = page?.rows ?? [];
  const local = !search && !review ? [] : threads.filter(t => !needle ||
    (!history.some(row => row.id === t.id) && (matches(title(t)) || matches(projects.get(t.projectId) ?? ''))));
  const conversations: Array<Conversation & Partial<Pick<ThreadHistoryRow, 'matchingMessage' | 'archivedAt'>> & { hasPendingPeerReview?: boolean }> =
    review ? local : [...history, ...local.slice(0, 15)];
  return <section className="basic-team-page" aria-label={tool} onKeyDown={event => {
      if (event.nativeEvent.isComposing || event.defaultPrevented) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        close();
        return;
      }
      const buttons = Array.from(results.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? []);
      if (event.key === 'Enter' && event.target === searchField.current) buttons[0]?.click();
      if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
      event.preventDefault();
      const i = buttons.indexOf(event.target as HTMLButtonElement);
      (buttons[i + (event.key === 'ArrowDown' ? 1 : -1)] ?? searchField.current ?? back.current)?.focus();
    }}>
      <header>
        <button ref={back} type="button" onClick={close} aria-label="Back to conversations" title="Back to conversations">
          <ArrowLeft size={16} aria-hidden />
        </button>
        <h2>{tool}</h2>
      </header>
      {!review && <input ref={searchField} className="basic-team-input" type="search" maxLength={200}
        aria-label={tool} placeholder={search ? 'Messages, bots, files…' : 'Find a recent file'}
        value={query} onChange={event => {
          const next = event.target.value;
          if (next.trim().toLocaleLowerCase() !== needle) { setPage(undefined); setOffset(0); setError(''); setLoading(false); }
          setQuery(next);
        }} />}
      <div className="basic-team-results" ref={results}>
        {!!bots.length && <h4>My team</h4>}
        {bots.map(bot => <button type="button" key={botRefKey(botRef(bot))} disabled={opening} onClick={() => void openBot(bot)}>
          <Bot size={18} aria-hidden /><span>{bot.name}<small>{projects.get(bot.projectId)}</small></span>
        </button>)}
        {!!conversations.length && <h4>{review ? 'Waiting for your decision' : needle ? 'Conversations' : 'Recent conversations'}</h4>}
        {conversations.map(row => <button type="button" key={row.id} disabled={opening} onClick={() => show(row.id, row.matchingMessage?.sequence)}>
          {review ? <Inbox size={17} aria-hidden /> : <MessageSquare size={17} aria-hidden />}
          <span>{title(row)}<small>{[projects.get(row.projectId), row.archivedAt && 'Archived',
            review && (row.hasPendingPeerReview ? 'Message review' : 'Input requested')].filter(Boolean).join(' · ')}</small>
            {row.matchingMessage && <small>{row.matchingMessage.text}</small>}</span>
        </button>)}
        {page?.nextOffset != null && !loading && <button type="button" onClick={() => setOffset(page.nextOffset!)}>More conversations</button>}
        {filteredFiles.length > 0 && <h4>Recently opened files</h4>}
        {filteredFiles.map(({ file, thread }) => <button type="button" key={JSON.stringify([thread.id, file.source, file.path])}
          disabled={opening} title={file.path} onClick={() => {
            if (openRecentFileForThread(thread.id, file.path, file.source)) show(thread.id);
            else setError('Open this file from its original conversation.');
          }}>
          <FileText size={18} aria-hidden /><span>{recentItemLabel(file)}<small>{title(thread)} · {projects.get(thread.projectId)}</small></span>
        </button>)}
        {loading && <p role="status">Searching saved messages…</p>}
        {error && <p role="alert">{error}</p>}
        {!error && !loading && !bots.length && !filteredFiles.length && !conversations.length &&
          <p role="status">{review ? 'You’re all caught up.' : needle ? 'No matches. Try a different search.' :
            search ? 'Search saved messages, teammates and recent files.' : 'Files you open in conversations will appear here.'}</p>}
      </div>
  </section>;
}
