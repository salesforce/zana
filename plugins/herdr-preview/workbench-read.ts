import { useEffect, useRef, useState } from 'react';
import { problem } from './workbench-client';

export function useRead<T>(key: string, read: (isCurrent: () => boolean) => Promise<T>, enabled = true, revision = 0, interval?: number): { value?: T; error?: string } {
  const latest = useRef(read);
  latest.current = read;
  const [result, setResult] = useState<{ key: string; value?: T; error?: string }>();
  useEffect(() => {
    if (!enabled) return;
    let closed = false;
    let busy = false;
    let timer: ReturnType<typeof setTimeout>;
    async function tick() {
      clearTimeout(timer);
      if (closed || busy || (interval && document.hidden)) return;
      busy = true;
      try { const value = await latest.current(() => !closed); if (!closed) setResult({ key, value }); }
      catch (e) { if (!closed) setResult({ key, error: problem(e) }); }
      finally {
        busy = false;
        if (interval && !closed && !document.hidden) timer = setTimeout(tick, interval);
      }
    }
    function visibility() { if (document.hidden) clearTimeout(timer); else void tick(); }
    void tick();
    if (interval) document.addEventListener('visibilitychange', visibility);
    return () => { closed = true; clearTimeout(timer); document.removeEventListener('visibilitychange', visibility); };
  }, [key, enabled, revision, interval]);
  return enabled && result?.key === key ? result : {};
}
