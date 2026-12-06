'use client';

import { useEffect, useRef, useState } from 'react';
import { CollaborationError, endpoint, errorMessage, locationFor, post, requestJson, useResource } from './collaboration';
import shared from './projects.module.css';
import s from './server-files.module.css';

type Link = { id: string; folder: string; canRemove: boolean };
type Entry = { name: string; kind: 'dir' | 'file' };
type Place = { linkId: string; path: string; file: boolean };
const root: Place = { linkId: '', path: '', file: false };
const parentFolder = (path: string) => path.split('/').slice(0, -1).join('/');

function placeUrl(projectId: string, place: Place) {
  const query = new URLSearchParams({ project: projectId });
  if (place.linkId) query.set('workspace', place.linkId);
  if (place.path) query.set('path', place.path);
  if (place.file) query.set('kind', 'file');
  return '/projects/?' + query;
}

function LinkFolder({ projectId, linked, close }: { projectId: string; linked: () => void; close: () => void }) {
  const [serverId, setServer] = useState('');
  const [sourceId, setSource] = useState('');
  const [folder, setFolder] = useState('');
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const [error, setError] = useState('');
  const servers = useResource<{ servers: { id: string; name: string; live: boolean }[] }>(endpoint('servers', { projectId }), 0);
  const projects = useResource<{ projects: { id: string; name: string }[] }>(serverId ? endpoint('sources', { projectId, serverId }) : null, 0);
  const folders = useResource<{ entries: Entry[] }>(sourceId ? endpoint('folders', { projectId, serverId, sourceId }) : null, 0);
  const failure = error || servers.error?.message || projects.error?.message || folders.error?.message;
  return <form className={s.form} onSubmit={async event => {
    event.preventDefault();
    if (!folder || lock.current) return;
    lock.current = true; setBusy(true); setError('');
    try { await post('link-folder', { projectId, serverId, sourceId, folder }); linked(); }
    catch (e) { setError(errorMessage(e)); }
    finally { lock.current = false; setBusy(false); }
  }}>
    <p>Choose a top-level folder. Project members can read its current and future files while your server is online.</p>
    <label>Server<select value={serverId} required onChange={e => { setServer(e.target.value); setSource(''); setFolder(''); setError(''); }}>
      <option value="">Choose a server</option>{servers.data?.servers.map(server =>
        <option key={server.id} value={server.id} disabled={!server.live}>{server.name}{server.live ? '' : ' (offline)'}</option>)}</select></label>
    {servers.data && !servers.data.servers.some(server => server.live) && <p className={shared.muted}>Bring a paired Zana server online to link a folder.</p>}
    {serverId && <label>Registered Project<select value={sourceId} required onChange={e => { setSource(e.target.value); setFolder(''); setError(''); }}>
      <option value="">Choose a registered Project</option>{projects.data?.projects.map(project =>
        <option key={project.id} value={project.id}>{project.name}</option>)}</select></label>}
    {projects.data && !projects.data.projects.length && <p className={shared.muted}>No eligible registered Projects on this server.</p>}
    {sourceId && <label>Top-level folder<select value={folder} required onChange={e => { setFolder(e.target.value); setError(''); }}>
      <option value="">Choose a folder</option>{folders.data?.entries.filter(entry => entry.kind === 'dir').map(entry =>
        <option key={entry.name} value={entry.name}>{entry.name}</option>)}</select></label>}
    {folders.data && !folders.data.entries.some(entry => entry.kind === 'dir') && <p className={shared.muted}>No eligible top-level folders in this Project.</p>}
    {failure && <p role="alert">{failure}</p>}
    <div className={shared.row}><button className={shared.primary} disabled={!folder || busy}>Share folder</button>
      <button type="button" disabled={busy} onClick={close}>Cancel</button></div>
  </form>;
}

type SavedFile = { id: string; path: string; version: number };

function CaptureFile({ projectId, folder, place, onPublished }: { projectId: string; folder: string; place: Place; onPublished: () => void }) {
  const [destinationPath, setDestination] = useState(folder + '/' + place.path);
  const [existing, setExisting] = useState<SavedFile | null>(null);
  const [saved, setSaved] = useState<SavedFile | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);

  return <details><summary>Save version to Project files</summary><form className={s.form} onSubmit={async event => {
    event.preventDefault();
    if (lock.current) return;
    lock.current = true; setBusy(true); setError(''); setSaved(null);
    try {
      const path = destinationPath.normalize('NFC');
      if (!existing) {
        let contents: { files: SavedFile[] } | undefined;
        try { contents = await requestJson(endpoint('files', { projectId, directory: parentFolder(path) })); }
        catch (e) { if (!(e instanceof CollaborationError && e.status === 404)) throw e; }
        const match = contents?.files.find(file => file.path === path);
        if (match) { setExisting(match); return; }
      }
      const result = await post<SavedFile>('capture', {
        projectId, linkId: place.linkId, path: place.path, destinationPath: path,
        expectedVersion: existing?.version ?? 0, ...(existing ? { fileId: existing.id } : {})
      });
      setSaved(result); setExisting(null); onPublished();
    } catch (e) { setExisting(null); setError(errorMessage(e)); }
    finally { setBusy(false); lock.current = false; }
  }}>
    <label>Destination in Project files<input required maxLength={1024} value={destinationPath} disabled={busy}
      onChange={e => { setDestination(e.target.value); setExisting(null); setSaved(null); setError(''); }}/></label>
    {existing && <p>Version {existing.version} is already saved at this path.</p>}
    <div><button disabled={busy}>{existing ? 'Save version ' + (existing.version + 1) : 'Save snapshot'}</button></div>
    {error && <p role="alert">{error}</p>}
    {saved && <p role="status"><a href={locationFor({ project: projectId, file: saved.id, version: String(saved.version) })}>
      Open saved version {saved.version}</a></p>}
  </form></details>;
}

type ServerFilesProps = { projectId: string; canManage: boolean; canPublish?: boolean; onPublished?: () => void };

export default function ServerFiles({ projectId, canManage, canPublish = false, onPublished = () => {} }: ServerFilesProps) {
  const [place, setPlace] = useState<Place>(root);
  const [adding, setAdding] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState('');
  const [removing, setRemoving] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [notice, setNotice] = useState('');
  const [manualLink, setManualLink] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    function fromUrl() {
      const query = new URLSearchParams(window.location.search);
      setPlace(query.get('project') === projectId && query.get('workspace')
        ? { linkId: query.get('workspace')!, path: query.get('path') ?? '', file: query.get('kind') === 'file' } : root);
      setError(''); setNotice(''); setManualLink('');
    }
    fromUrl();
    window.addEventListener('popstate', fromUrl);
    return () => window.removeEventListener('popstate', fromUrl);
  }, [projectId]);

  const links = useResource<{ links: Link[] }>(endpoint('workspaces', { projectId }), refresh);
  const selected = links.data?.links.find(link => link.id === place.linkId);
  const directory = place.file ? parentFolder(place.path) : place.path;
  const listing = useResource<{ entries: Entry[] }>(selected ? endpoint('browse', { projectId, linkId: selected.id, path: directory }) : null, refresh);
  const entries = listing.data?.entries;
  const fileName = place.path.split('/').pop();
  const hasFile = entries?.some(entry => entry.kind === 'file' && entry.name === fileName);

  function navigate(next: Place) {
    window.history.pushState(null, '', placeUrl(projectId, next));
    setPlace(next); setError(''); setNotice(''); setManualLink(''); setConfirmRemove('');
  }
  async function copy(next: Place) {
    const url = new URL(placeUrl(projectId, next), window.location.origin).href;
    setManualLink('');
    try { await navigator.clipboard.writeText(url); setNotice('Link copied.'); }
    catch { setManualLink(url); setNotice('Select and copy the link.'); }
  }
  function reload() {
    setError(''); setRefresh(value => value + 1);
  }
  async function unlink(id: string) {
    setRemoving(true); setError('');
    try {
      await post('unlink-folder', { projectId, linkId: id });
      if (place.linkId === id) navigate(root);
      setConfirmRemove(''); setNotice('Folder sharing stopped.'); reload();
    } catch (e) { setError(errorMessage(e)); }
    finally { setRemoving(false); }
  }
  return <section className={shared.card} aria-label="Server folders">
    <div className={s.heading}><h2>Server folders</h2><div className={shared.row}>
      <button onClick={reload}>Refresh folders</button>
      {canManage && !adding && <button onClick={() => setAdding(true)}>Link server folder</button>}
    </div></div>
    {adding && canManage && <LinkFolder projectId={projectId} close={() => setAdding(false)} linked={() => {
      setAdding(false); setNotice('Folder shared with this Project.'); reload();
    }}/>}
    {error && <p role="alert">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    {manualLink && <label>Share link<input readOnly value={manualLink} onFocus={e => e.target.select()}/></label>}
    {links.error ? <p role="alert">{errorMessage(links.error)}</p> : !links.data ? <p role="status">Loading server folders…</p> :
      !links.data.links.length && !place.linkId ? <p className={shared.muted}>No server folders are shared with this Project.</p> :
      <><ul className={shared.rows}>{links.data.links.map(link => <li key={link.id} className={shared.listRow}>
        <button className={shared.link} aria-label={'Browse ' + link.folder} onClick={() => navigate({ linkId: link.id, path: '', file: false })}>{link.folder}/</button>
        <div className={shared.row}>
          <button aria-label={'Copy link to ' + link.folder} onClick={() => void copy({ linkId: link.id, path: '', file: false })}>Copy link</button>
          {(canManage && link.canRemove) && (confirmRemove === link.id ? <>
            <span>Stop sharing this folder?</span><button disabled={removing} onClick={() => void unlink(link.id)}>Stop sharing</button>
            <button disabled={removing} onClick={() => setConfirmRemove('')}>Cancel</button>
          </> : <button onClick={() => setConfirmRemove(link.id)}>Unlink</button>)}
        </div></li>)}</ul>
        {place.linkId && !selected && <p role="alert">This folder is unavailable or your access has changed.</p>}
        {selected && <div className={s.browser}>
          <div className={s.heading}><h3>{selected.folder}/{place.path}</h3>
            {place.path && <button onClick={() => navigate({ linkId: selected.id, path: parentFolder(place.path), file: false })}>Up one folder</button>}
          </div>
          {listing.error ? <p role="alert">{listing.error instanceof CollaborationError && listing.error.status === 503 ? 'The server is unavailable. Bring it online and refresh folders.' : errorMessage(listing.error)}</p> : !entries ? <p role="status">Opening folder on the server…</p> :
            place.file ? hasFile ? <><div className={shared.row}>
              <a className={shared.download} download href={endpoint('live-download', { projectId, linkId: selected.id, path: place.path })}>Download file</a>
              <button onClick={() => void copy(place)}>Copy file link</button>
            </div>{canPublish && <CaptureFile key={place.linkId + '/' + place.path} projectId={projectId} folder={selected.folder} place={place} onPublished={onPublished}/>}</> :
              <p role="alert">This file is no longer in the shared folder.</p> : <>
              <div className={shared.row}><span className={shared.muted}>{entries.length} {entries.length === 1 ? 'entry' : 'entries'}</span>
                {place.path && <button onClick={() => void copy(place)}>Copy folder link</button>}</div>
              {entries.length > 0 && <ul className={shared.rows}>{entries.map(entry => {
                const path = place.path ? place.path + '/' + entry.name : entry.name;
                const next = { linkId: selected.id, path, file: entry.kind === 'file' };
                return <li key={entry.name} className={shared.listRow}>
                  <button className={shared.link} onClick={() => navigate(next)}>{entry.name}{entry.kind === 'dir' ? '/' : ''}</button>
                  <button aria-label={'Copy link to ' + entry.name} onClick={() => void copy(next)}>Copy link</button>
                </li>;
              })}</ul>}
            </>}
        </div>}
      </>}
  </section>;
}
