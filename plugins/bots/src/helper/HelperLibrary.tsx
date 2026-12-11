import { Markdown, useRealtime, useRpc } from '@zana-ai/zcc-plugin-sdk/app';
import { useCallback, useEffect, useRef, useState } from 'react';
import { browseGuides, guideMarkdown, HELPER_GUIDES_CHANGED, type HelperGuide } from './catalog.js';

export function HelperLibrary() {
  const rpc = useRpc();
  const [query, setQuery] = useState('');
  const [entries, setEntries] = useState<HelperGuide[]>([]);
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const guideRequest = useRef(0);
  const guides = browseGuides(entries, query);

  const refreshGuides = useCallback(() => {
    const request = ++guideRequest.current;
    void rpc.call('helperGuides').then(value => {
      if (request !== guideRequest.current) return;
      setEntries(value as HelperGuide[]);
      setStatus('ready');
    }).catch(() => {
      if (request === guideRequest.current) setStatus(current => current === 'ready' ? current : 'error');
    });
  }, [rpc]);

  useRealtime(HELPER_GUIDES_CHANGED, refreshGuides);
  useEffect(() => {
    refreshGuides();
    return () => { guideRequest.current++; };
  }, [refreshGuides]);

  return (
    <details className="bt-card bt-sec bt-memory bt-library-disclosure">
      <summary className="bt-row-title">Browse Zana guides</summary>
      <p className="bt-empty-line">Zana guides are available offline.</p>
      <label className="bt-form-row">Search guides
        <input type="search" value={query} onChange={event => setQuery(event.target.value)} />
      </label>
      {status === 'loading' && <p role="status">Loading guides…</p>}
      {status === 'error' && <p role="alert">Couldn’t load guides.</p>}
      {status === 'ready' && guides.length === 0 && <p className="bt-empty-line">No matching guides.</p>}
      {guides.map(entry => <GuideSection key={entry.id} entry={entry} />)}
    </details>
  );
}

function GuideSection({ entry: { guide, title, text, url } }: { entry: HelperGuide }) {
  const [expanded, setExpanded] = useState(false);
  return (
    <details className="bt-memory" onToggle={event => setExpanded(event.currentTarget.open)}>
      <summary>{guide} · {title}</summary>
      {expanded && (
        <>
          <Markdown content={guideMarkdown(text, url)} />
          <a href={url} target="_blank" rel="noreferrer">Read {title}</a>
        </>
      )}
    </details>
  );
}
