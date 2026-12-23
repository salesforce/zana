import { useEffect, useLayoutEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import type { Project, WalkedFile } from '@zana-ai/zcc-domain/product';
import { createFuzzyPathIndex } from '@zana-ai/zcc-fuzzy-match';
import { product } from './product-client.js';
import { FileSearchQueue, FILE_MAX_RESULTS, WORKER_MIN_FILES, type FileRow } from './file-search.js';

interface Listing {
  key: string;
  at: number;
  files: WalkedFile[];
  truncated: boolean;
}

const cache = new Map<string, Listing>();
const pending = new Map<string, Promise<Listing>>();
const queue = new FileSearchQueue();
const TTL = 30_000;
const MAX_ROOTS = 16;

function walk(key: string, root: string) {
  const running = pending.get(key);
  if (running) return running;
  const request = product.fs.walkFilesWithStatus(root).then(result => {
    const entry = { ...result, key, at: Date.now() };
    cache.delete(key);
    cache.set(key, entry);
    if (cache.size > MAX_ROOTS) cache.delete(cache.keys().next().value!);
    return entry;
  }).finally(() => pending.delete(key));
  pending.set(key, request);
  return request;
}

function useListing(project: Project | null) {
  const key = project ? JSON.stringify([project.id, project.path]) : null;
  const root = project?.path;
  const [loaded, setLoaded] = useState<Listing>();
  useEffect(() => {
    if (!key || !root) {
      setLoaded(undefined);
      return;
    }
    const cached = cache.get(key);
    setLoaded(cached);
    if (cached && Date.now() - cached.at < TTL) return;
    let stale = false;
    void walk(key, root).then(entry => {
      if (!stale) setLoaded(entry);
    }, () => {
      if (!stale && !cached) setLoaded({ key, files: [], truncated: false, at: 0 });
    });
    return () => { stale = true; };
  }, [key, root]);
  return loaded?.key === key ? loaded : key ? cache.get(key) : undefined;
}

function recentRows(files: WalkedFile[], recents?: readonly string[]): FileRow[] {
  const seen = new Set<string>();
  const rows: FileRow[] = [];
  if (recents?.length) {
    const byPath = new Map(files.map(file => [file.path, file]));
    for (const path of recents) {
      const file = byPath.get(path);
      if (!file || seen.has(path)) continue;
      seen.add(path);
      rows.push({ file, matchIdx: [] });
      if (rows.length === FILE_MAX_RESULTS) return rows;
    }
  }
  for (const file of files) {
    if (!seen.has(file.path)) rows.push({ file, matchIdx: [] });
    if (rows.length === FILE_MAX_RESULTS) break;
  }
  return rows;
}

type SetActive = Dispatch<SetStateAction<number>>;

function fileMovement(key: string, wrap: boolean): ((i: number, count: number) => number) | null {
  switch (key) {
    case 'ArrowDown': return (i, n) => wrap ? (i + 1) % n : Math.min(i + 1, n - 1);
    case 'ArrowUp': return (i, n) => wrap ? (i - 1 + n) % n : Math.max(i - 1, 0);
    case 'Home': return () => 0;
    case 'End': return (_, n) => n - 1;
    case 'PageDown': return (i, n) => Math.min(i + 8, n - 1);
    case 'PageUp': return i => Math.max(i - 8, 0);
    default: return null;
  }
}

/** Shared lazy index for Quick Open and the command palette's @ mode. */
export function useFileSearch(project: Project | null, query: string, recents?: readonly string[]) {
  const listing = useListing(project);
  const files = listing?.files ?? null;
  const local = useMemo(() => files && files.length < WORKER_MIN_FILES
    ? createFuzzyPathIndex(files, file => file.rel) : null, [files]);
  const [result, setResult] = useState<{ files: WalkedFile[]; query: string; rows: FileRow[] }>();
  const queuedMove = useRef<{ indices: Uint8Array; setActive: SetActive } | null>(null);
  const queuedEnter = useRef<((file: WalkedFile) => void) | null>(null);

  useEffect(() => {
    if (!files || !query || local) return;
    return queue.search(files, query, rows => setResult({ files, query, rows }));
  }, [files, query, local]);

  const rows = useMemo(() => {
    if (!files) return [];
    if (!query) return recentRows(files, recents);
    if (local) return local.find(query, FILE_MAX_RESULTS).map(match => ({
      file: match.item, matchIdx: match.positions
    }));
    return result?.files === files && result.query === query ? result.rows : [];
  }, [files, query, local, recents, result]);
  const searching = !!files && !!query && !local && (result?.files !== files || result.query !== query);

  // Keep keyboard intent scoped to the active project and query.
  useLayoutEffect(() => () => {
    queuedMove.current = null;
    queuedEnter.current = null;
  }, [project?.id, project?.path, query]);
  useLayoutEffect(() => {
    if (!files || searching) return;
    const move = queuedMove.current;
    const choose = queuedEnter.current;
    queuedMove.current = null;
    queuedEnter.current = null;
    if (!rows.length) return;
    const active = move?.indices[rows.length - 1] ?? 0;
    move?.setActive(active);
    choose?.(rows[active].file);
  }, [files, searching, rows]);

  return {
    files,
    rows,
    searching,
    truncated: listing?.truncated ?? false,
    navigate(key: string, wrap: boolean, setActive: SetActive) {
      const move = fileMovement(key, wrap);
      if (!move) return false;
      if (!files || searching) {
        // The final row count is unknown. Track each possible selection in 80
        // bytes so wrap-around and bounds stay exact even with a held key.
        const pending = queuedMove.current ??= { indices: new Uint8Array(FILE_MAX_RESULTS), setActive };
        const { indices } = pending;
        for (let i = 0; i < indices.length; i++) indices[i] = move(indices[i], i + 1);
        queuedEnter.current = null;
      } else if (rows.length) {
        setActive(index => move(index, rows.length));
      }
      return true;
    },
    enter(active: number, choose: (file: WalkedFile) => void) {
      if (!files || searching) queuedEnter.current = choose;
      else if (rows[active]) choose(rows[active].file);
    }
  };
}
