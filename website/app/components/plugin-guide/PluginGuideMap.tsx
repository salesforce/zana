'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import {
  ExperimentalBadge,
  renderSurfaceCopy,
  SURFACE_NUMBERS,
  type SurfaceReference
} from '../../../lib/plugin-guide/annotation';
import { PluginGuideFixture } from '../../../lib/plugin-guide/product-map';
import {
  copyPluginSurfaceAgentReference,
  GROUP_BY_SURFACE_ID,
  SURFACE_GROUPS,
  SURFACES,
  type PluginSurface,
  type SurfaceGroup
} from '../../../lib/plugin-guide/surfaces';
import { SurfaceMapContext } from '../../../lib/plugin-guide/wireframes';
import { slideIdFromHash, writeSlideHash } from './slide-hash';

const DEFAULT_GROUP = SURFACE_GROUPS[0]!;

function SurfaceDetails({ surface, group, onSelect }: {
  surface: PluginSurface;
  group: SurfaceGroup;
  onSelect: (id: string) => void;
}) {
  const [copy, setCopy] = useState<'idle' | 'copied' | 'failed'>('idle');
  const sdkAnchor = group.title.toLowerCase().replace(/\s+/g, '-');
  const number = SURFACE_NUMBERS.get(surface.id);

  function resolveReference(id: string): SurfaceReference | null {
    const target = GROUP_BY_SURFACE_ID.get(id);
    if (!target) return null;
    return { number: null, otherPage: target.id === group.id ? null : target.title, onOpen: () => onSelect(id) };
  }

  async function copyForAgent() {
    try {
      await navigator.clipboard.writeText(copyPluginSurfaceAgentReference(surface));
      setCopy('copied');
    } catch {
      setCopy('failed');
    }
  }

  return (
    <div className="guide-surface-details" id={`surface-${surface.id}`}>
      <div className="guide-surface-title">
        {number !== undefined && <span className="plugin-guide-chip is-active" aria-hidden="true">{number}</span>}
        <h3>{surface.title}</h3>
        {surface.experimental && <ExperimentalBadge />}
      </div>
      <p>{renderSurfaceCopy(surface.summary, resolveReference)}</p>
      <code className="guide-slot">{surface.apiSymbols[0] ?? surface.id}</code>
      {surface.firstParty?.length ? (
        <p className="guide-examples"><strong>In Zana</strong> {surface.firstParty.join(' · ')}</p>
      ) : null}
      <details className="guide-sdk-details">
        <summary>Implementation details</summary>
        <ul>{surface.bullets.map(bullet => <li key={bullet}>{renderSurfaceCopy(bullet, resolveReference)}</li>)}</ul>
      </details>
      <div className="guide-surface-actions">
        <button type="button" onClick={() => void copyForAgent()}>
          <span aria-live="polite">{copy === 'copied' ? 'Copied' : copy === 'failed' ? 'Copy failed. Retry' : 'Copy for agent'}</span>
        </button>
        <Link href={`/docs/extensions-sdk-reference/#${sdkAnchor}`}>SDK reference <span aria-hidden="true">↗</span></Link>
      </div>
    </div>
  );
}

export function PluginGuideMap() {
  const [group, setGroup] = useState(DEFAULT_GROUP);
  const [surface, setSurface] = useState(DEFAULT_GROUP.surfaces[0]!);
  const [hovered, setHovered] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const term = query.trim().toLowerCase();
  const options = term
    ? SURFACES.filter(entry => [entry.title, entry.summary, ...entry.apiSymbols].some(text => text.toLowerCase().includes(term)))
    : group.surfaces;

  useEffect(() => {
    const id = slideIdFromHash(window.location.hash);
    const initial = SURFACE_GROUPS.find(entry => entry.id === id);
    if (!initial) return;
    setGroup(initial);
    setSurface(initial.surfaces[0]!);
    document.getElementById('plugin-guide')?.scrollIntoView();
  }, []);

  function selectGroup(next: SurfaceGroup) {
    setGroup(next);
    setSurface(next.surfaces[0]!);
    setHovered(null);
    setQuery('');
    writeSlideHash(next.id);
  }

  function selectSurface(id: string) {
    const nextGroup = GROUP_BY_SURFACE_ID.get(id);
    const nextSurface = nextGroup?.surfaces.find(entry => entry.id === id);
    if (!nextGroup || !nextSurface) return;
    setGroup(nextGroup);
    setSurface(nextSurface);
    setHovered(null);
    setQuery('');
    writeSlideHash(nextGroup.id);
  }

  return (
    <section className="guide-explorer" aria-label="Plugin surfaces">
      <div className="guide-explorer-toolbar">
        <nav className="guide-areas" aria-label="Plugin guide areas">
          {SURFACE_GROUPS.map(entry => (
            <button type="button" key={entry.id} aria-pressed={entry.id === group.id} onClick={() => selectGroup(entry)}>
              {entry.title}
            </button>
          ))}
        </nav>
        <input
          type="search"
          className="guide-search"
          aria-label="Find a plugin surface"
          placeholder="Find a surface…"
          value={query}
          onChange={event => setQuery(event.target.value)}
        />
      </div>
      <div className="guide-workbench">
        <div className="guide-surface-list" role="group" aria-label={term ? 'Search results' : `${group.title} surfaces`}>
          {options.map(entry => (
            <button key={entry.id} type="button" aria-pressed={entry.id === surface.id} onClick={() => selectSurface(entry.id)}>
              {entry.title}
              {term && <small>{GROUP_BY_SURFACE_ID.get(entry.id)?.title}</small>}
            </button>
          ))}
          {options.length === 0 && <p role="status">No surfaces match “{query.trim()}”.</p>}
        </div>
        <div className="guide-live-map" data-map-section={group.id}>
          <div className="guide-map-label">
            <span>{group.title}</span>
            <span>{group.blurb}</span>
          </div>
          <SurfaceMapContext.Provider value={{
            activeId: hovered,
            setActiveId: setHovered,
            expandedId: surface.id,
            exampleContent: true,
            persistentMarkers: true,
            numberOf: id => SURFACE_NUMBERS.get(id) ?? null,
            currentGroupId: group.id,
            onSelect: selectSurface,
            onGoToSurface: selectSurface
          }}>
            <PluginGuideFixture key={group.id} group={group} />
          </SurfaceMapContext.Provider>
        </div>
        <SurfaceDetails key={surface.id} surface={surface} group={group} onSelect={selectSurface} />
      </div>
    </section>
  );
}
