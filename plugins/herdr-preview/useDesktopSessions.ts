import { useEffect, useState } from 'react';
import { isLiveProjectCli, type DesktopCliRecord } from './transport';

type Terminals = {
  list(projectId: string): Promise<DesktopCliRecord[]>;
  onUpdated?(listener: (session: DesktopCliRecord) => void): () => void;
  onExit?(listener: (id: string) => void): () => void;
  onTitle?(listener: (id: string) => void): () => void;
};

const pollMs = 8000;

// The desktop exposes one PTY list per project. Recheck changed projects together
// and periodically discover newly created terminals on hosts without create events.
export function useDesktopSessions(scope: string, revision: number) {
  const bridge = (window as Window & { cc?: { terminals?: Terminals } }).cc?.terminals;
  const terminals = typeof bridge?.list === 'function' ? bridge : undefined;
  const [snapshot, setSnapshot] = useState<{ scope: string; sessions: DesktopCliRecord[]; incomplete: boolean }>();
  useEffect(() => {
    if (!terminals || scope === '[]') return;
    const projects = new Set<string>(JSON.parse(scope));
    const pending = new Set(projects);
    const rows = new Map<string, DesktopCliRecord[]>();
    const failed = new Set<string>();
    let closed = false, reading = false, timer: ReturnType<typeof setTimeout> | undefined;
    async function refresh() {
      clearTimeout(timer);
      timer = undefined;
      if (closed || reading || document.hidden || !pending.size) return;
      reading = true;
      const batch = [...pending];
      pending.clear();
      for (let index = 0; index < batch.length && !closed; index += 4) {
        await Promise.all(batch.slice(index, index + 4).map(async id => {
          try {
            const list = await terminals!.list(id);
            rows.set(id, list.filter(session => isLiveProjectCli(session, id)));
            failed.delete(id);
          } catch {
            rows.delete(id);
            failed.add(id);
          }
        }));
      }
      if (closed) return;
      setSnapshot({ scope, sessions: [...rows.values()].flat(), incomplete: failed.size > 0 });
      reading = false;
      if (pending.size) schedule();
    }
    function schedule() {
      if (!closed && !reading && !timer && !document.hidden) timer = setTimeout(() => void refresh(), 80);
    }
    function queueAll() {
      for (const id of projects) pending.add(id);
      schedule();
    }
    function queueProject(id: string) {
      if (projects.has(id)) { pending.add(id); schedule(); }
    }
    function changedSession(id: string) {
      for (const [projectId, list] of rows) {
        if (list.some(row => row.id === id)) { queueProject(projectId); break; }
      }
    }
    const off = [terminals.onUpdated?.(session => queueProject(session.projectId)),
      terminals.onTitle?.(changedSession), terminals.onExit?.(changedSession)];
    const interval = setInterval(queueAll, pollMs);
    document.addEventListener('visibilitychange', queueAll);
    void refresh();
    return () => {
      closed = true;
      clearTimeout(timer);
      clearInterval(interval);
      off.forEach(unsubscribe => unsubscribe?.());
      document.removeEventListener('visibilitychange', queueAll);
    };
  }, [scope, terminals, revision]);
  return { available: !!terminals, snapshot: terminals && snapshot?.scope === scope ? snapshot : undefined };
}
