import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { AuthoredViewPage } from '../../lib/view-page-authoring.js';
import { VIEW_AI_MAX_REQUEST } from '@zana-ai/zcc-domain/view-customization';

export type PageIntent = { kind: 'create'; name: string } | { kind: 'edit'; id: string; name: string };
export interface PageBuilder {
  list(): Promise<AuthoredViewPage[]>;
  threadStatus?(id: string, projectId: string): Promise<string | undefined>;
  get(id: string): Promise<AuthoredViewPage>;
  create(name: string, requestId: string): Promise<AuthoredViewPage>;
  launch(page: AuthoredViewPage, request: string, mode: 'create' | 'edit', context?: string, launchId?: string): Promise<{threadId: string; baseline?: string | null}>;
}

// One resumable build per editor tab. Only the host's registry authorizes edits.
interface Ticket {
  pluginId: string;
  baseline: string | null;
  mode: 'create' | 'edit';
  threadId?: string;
  launchId?: string;
  retryRequest?: string;
}
function readTicket(key: string): Ticket | undefined {
  try {
    const data = JSON.parse(sessionStorage.getItem(key) ?? 'null') as Partial<Ticket> | null;
    if (data && typeof data.pluginId === 'string' && /^[a-z0-9-]{1,96}$/.test(data.pluginId)
      && (data.mode === 'create' || data.mode === 'edit') && (data.baseline === null || typeof data.baseline === 'string')
      && (data.threadId === undefined || typeof data.threadId === 'string') &&
      (data.launchId === undefined || typeof data.launchId === 'string' && /^[0-9a-f-]{36}$/i.test(data.launchId)) &&
      (data.retryRequest === undefined || typeof data.retryRequest === 'string' && data.retryRequest.length <= VIEW_AI_MAX_REQUEST)) return data as Ticket;
  } catch { /* Browser storage is optional. */ }
}

export function useViewPageBuild(api: PageBuilder | undefined, editorId: string, open: boolean, routePageId?: string) {
  const key = 'zcc.view-page-build.v1/' + editorId;
  const allocation = useRef<{ name: string; request: string; requestId: string } | undefined>(undefined);
  const [savedTicket, setTicket] = useState(() => readTicket(key));
  const [picked, setPicked] = useState(false);
  const [listed, setListed] = useState(false);
  const [pages, setPages] = useState<AuthoredViewPage[]>([]);
  const followRoute = !!routePageId && !picked;
  const routedId = followRoute && listed ? pages.find(row => row.pluginId === routePageId)?.pluginId : undefined;
  // A route is a focus hint. Only the host inventory can identify an editable page.
  // A temporary focus must not overwrite a pending build receipt for another page.
  const selection = useMemo<Ticket | undefined>(() => {
    if (!followRoute) return savedTicket;
    if (!routedId) return undefined;
    if (routedId === savedTicket?.pluginId) return savedTicket;
    return { pluginId: routedId, baseline: null, mode: 'edit' };
  }, [followRoute, routedId, savedTicket]);
  const [inventoryError, setInventoryError] = useState('');
  const [launchError, setLaunchError] = useState('');
  const [threadState, setThreadState] = useState<{id: string; status?: string}>();
  const [busy, setBusy] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const lock = useRef(false);
  const version = useRef(0);
  const remember = useCallback((next: Ticket | undefined) => {
    try {
      if (next) sessionStorage.setItem(key, JSON.stringify(next)); else sessionStorage.removeItem(key);
    } catch { /* Keep the build accessible for this mount. */ }
    setPicked(true);
    setTicket(next);
  }, [key]);

  useEffect(() => {
    if (!open || !api) return;
    let active = true;
    const stamp = version.current;
    void api.list().then(result => {
      if (active && stamp === version.current) { setPages(result); setListed(true); setInventoryError(''); }
    }, () => { if (active) setInventoryError('Could not load your plugin pages.'); });
    return () => { active = false; };
  }, [api, open, refresh]);

  const page = pages.find(item => item.pluginId === selection?.pluginId);
  const publishedThread = page?.lastBuild?.threadId;
  const publishedBaseline = page?.lastBuild?.baseline;
  const ticket = useMemo(() => {
    // The host keeps the most recent build with the page across windows and restarts.
    // A local retry still holds the original request until the host acknowledges it.
    if (!selection || selection.retryRequest || !publishedThread) return selection;
    return { ...selection, threadId: publishedThread, baseline: publishedBaseline ?? null };
  }, [selection, publishedThread, publishedBaseline]);
  const ready = !ticket?.retryRequest && !!page?.revision && page.revision !== page.starterRevision && page.revision !== ticket?.baseline;
  useEffect(() => {
    if (!api || !open || !ticket || ready || busy) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const current = ticket;
    const service = api;
    async function check() {
      let interval = 2500;
      try {
        const latest = await service.get(current.pluginId);
        if (current.threadId && service.threadStatus && (!latest.revision || latest.revision === latest.starterRevision || latest.revision === current.baseline)) {
          const status = await service.threadStatus(current.threadId, latest.projectId).catch(() => undefined);
          if (active) setThreadState({ id: current.threadId, status });
          if (status === 'idle' || status === 'error') interval = 8000;
        }
        if (active) {
          setPages(rows => [...rows.filter(row => row.pluginId !== latest.pluginId), latest]);
          setInventoryError('');
        }
      } catch { if (active) setInventoryError('Could not read the latest plugin build.'); }
      if (active) timer = setTimeout(() => void check(), interval);
    }
    void check();
    return () => { active = false; clearTimeout(timer); };
  }, [api, open, ticket, ready, busy, refresh]);

  async function start(intent: PageIntent, request: string, viewName: string, resume = false) {
    if (!api || lock.current || !request.trim()) return;
    lock.current = true;
    version.current++;
    setBusy(true); setLaunchError('');
    let target: AuthoredViewPage | undefined;
    try {
      let requestId = '';
      if (intent.kind === 'create' && !resume) {
        try { allocation.current ??= JSON.parse(sessionStorage.getItem(key + '/allocation') ?? 'null'); } catch { /* optional */ }
        const previous = allocation.current;
        requestId = previous?.name === intent.name && previous.request === request && typeof previous.requestId === 'string'
          ? previous.requestId : crypto.randomUUID();
        allocation.current = { name: intent.name, request, requestId };
        try { sessionStorage.setItem(key + '/allocation', JSON.stringify(allocation.current)); } catch { /* optional */ }
      }
      target = resume && ticket ? await api.get(ticket.pluginId)
        : intent.kind === 'edit' ? await api.get(intent.id) : await api.create(intent.name, requestId);
      const launchId = resume && ticket?.launchId ? ticket.launchId : crypto.randomUUID();
      const baseline = resume && ticket ? ticket.baseline : target.revision;
      const next: Ticket = { pluginId: target.pluginId, baseline, mode: intent.kind, launchId, retryRequest: request };
      const buildPage = target;
      setPages(rows => [...rows.filter(row => row.pluginId !== buildPage.pluginId), buildPage]);
      remember(next);
      allocation.current = undefined;
      try { sessionStorage.removeItem(key + '/allocation'); } catch { /* optional */ }
      const launched = await api.launch(target, request, intent.kind, viewName, launchId);
      const receipt = { threadId: launched.threadId, baseline: launched.baseline === undefined ? baseline : launched.baseline };
      setPages(rows => rows.map(item => item.pluginId === buildPage.pluginId ? { ...item, lastBuild: receipt } : item));
      remember({ pluginId: target.pluginId, mode: next.mode, ...receipt });
    } catch (cause) {
      if (target && (cause as {status?: number} | null)?.status === 409) {
        const latest = await api.get(target.pluginId).catch(() => undefined);
        if (latest?.lastBuild) {
          setPages(rows => [...rows.filter(item => item.pluginId !== latest.pluginId), latest]);
          remember({ pluginId: latest.pluginId, mode: 'edit', ...latest.lastBuild });
        }
      }
      setLaunchError(cause instanceof Error ? cause.message : 'Could not start the page builder.');
    } finally { lock.current = false; setBusy(false); }
  }
  function select(id: string) {
    setLaunchError(''); setInventoryError('');
    remember(id ? { pluginId: id, baseline: null, mode: 'edit' } : undefined);
  }
  const status = threadState && threadState.id === ticket?.threadId ? threadState.status : undefined;
  return { pages, page, ticket, status, ready, busy, resolvingRoute: followRoute && !listed && !inventoryError, start, select, launchError, inventoryError, retry: () => setRefresh(value => value + 1) };
}
