import { useEffect, useRef, useState } from 'react';
import { definePluginApp, Markdown, useRpc, useZccNavigate, type PluginFileOpenerProps } from '@zana-ai/zcc-plugin-sdk/app';
import { PopoverPicklist } from '@zana-ai/zcc-ui/popover-picklist';
import { artifactFormat, MAX_ARTIFACT_BYTES, SUPPORTED_EXTENSIONS, type ArtifactContent, type ArtifactSummary } from './contract.js';
import './app.css';

const TAB = 'library';
const ACCEPT = SUPPORTED_EXTENSIONS.map(ext => '.' + ext).join(',');
const CSP = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; form-action 'none'; base-uri 'none'";

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

function exportFile(file: ArtifactContent) {
  const blob = new Blob([file.content], { type: file.format === 'html' ? 'text/html;charset=utf-8' : 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = (file.title.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_') || 'artifact') + '.' + file.format;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function Library({ projectId }: { projectId: string }) {
  const rpc = useRpc();
  const [items, setItems] = useState<ArtifactSummary[] | null>(null);
  const [selection, setSelection] = useState<{ id: string; version?: number } | null>(null);
  const [file, setFile] = useState<ArtifactContent | null>(null);
  const [query, setQuery] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [revising, setRevising] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const selectedId = selection?.id ?? items?.[0]?.id;
  const version = selection?.version;

  useEffect(() => {
    let active = true;
    void rpc.call('list', { projectId }).then(result => {
      if (active) setItems(result as ArtifactSummary[]);
    }, error => { if (active) { setError(errorMessage(error)); setItems([]); } });
    return () => { active = false; };
  }, [rpc, projectId, refresh]);

  useEffect(() => {
    if (!selectedId) return;
    let active = true;
    setFile(null);
    void rpc.call('read', { projectId, id: selectedId, version }).then(result => {
      if (active) setFile(result as ArtifactContent);
    }, error => { if (active) setError(errorMessage(error)); });
    return () => { active = false; };
  }, [rpc, projectId, selectedId, version, refresh]);

  async function importFile(source: File, existing: boolean) {
    setBusy(true);
    setError('');
    try {
      artifactFormat(source.name);
      if (source.size > MAX_ARTIFACT_BYTES) throw new Error('Choose an HTML or Markdown file up to 1 MiB');
      const content = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await source.arrayBuffer());
      const revision = existing && file ? { id: file.id, expectedVersion: file.latestVersion } : undefined;
      const result = await rpc.call('import', { projectId, fileName: source.name, content, revision }) as ArtifactSummary;
      setSelection({ id: result.id });
      setRefresh(value => value + 1);
    } catch (error) {
      setError(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }

  function chooseFile(existing: boolean) {
    setRevising(existing);
    input.current?.click();
  }

  const shown = items?.filter(item => item.title.toLowerCase().includes(query.trim().toLowerCase())) ?? [];
  return <div className="artifacts-library">
    <header className="artifacts-toolbar">
      <input type="search" aria-label="Search artifacts" placeholder="Search artifacts" value={query} onChange={event => setQuery(event.target.value)} />
      <button type="button" className="btn" disabled={busy} onClick={() => chooseFile(false)}>Import file</button>
      <input type="file" accept={ACCEPT} aria-label="Artifact file" hidden ref={input} onChange={event => {
        const source = event.target.files?.[0];
        event.target.value = '';
        if (source) void importFile(source, revising);
      }} />
    </header>
    {error && <p className="artifacts-notice" role="alert">{error}</p>}
    <div className="artifacts-body">
      <aside className="artifacts-list" aria-label="Saved artifacts">
        {items === null ? <p>Loading artifacts…</p> : shown.length === 0 ? <p>{query ? 'No matching artifacts' : 'Import a file or save one from a thread.'}</p> :
          shown.map(item => <button type="button" key={item.id} aria-pressed={item.id === selectedId} onClick={() => {
            setError('');
            setSelection({ id: item.id });
          }}><strong>{item.title}</strong><span>{item.format === 'html' ? 'HTML' : 'Markdown'} · v{item.latestVersion}</span></button>)}
      </aside>
      {file && file.id === selectedId && <section className="artifacts-detail" aria-label="Saved version">
        <div className="artifacts-toolbar">
          <h3>{file.title}</h3>
          <PopoverPicklist ariaLabel="Artifact version"
            value={String(file.version)}
            options={Array.from({ length: file.latestVersion }, (_, index) => file.latestVersion - index).map(value => ({ value: String(value), label: 'Version ' + value }))}
            onChange={value => setSelection({ id: file.id, version: Number(value) })}
          />
          <button type="button" className="btn" disabled={busy} onClick={() => chooseFile(true)}>Import revision</button>
          <button type="button" className="btn" onClick={() => exportFile(file)}>Export file</button>
        </div>
        {file.format === 'html'
          ? <iframe title={file.title} className="artifacts-frame" sandbox="allow-scripts" referrerPolicy="no-referrer"
              srcDoc={`<!doctype html><meta http-equiv="Content-Security-Policy" content="${CSP}">${file.content}`} />
          : <div className="artifacts-markdown"><Markdown content={file.content} /></div>}
      </section>}
    </div>
  </div>;
}

function ProjectLibrary({ projectId }: { projectId: string }) {
  return <Library key={projectId} projectId={projectId} />;
}

function CapturePreview({ path, source, experimental_Original: Original }: PluginFileOpenerProps) {
  const rpc = useRpc();
  const navigate = useZccNavigate();
  const [state, setState] = useState<'ready' | 'saving' | 'saved'>('ready');
  const [error, setError] = useState('');
  const canSave = !!source.projectId && (source.kind === 'workspace' || source.kind === 'thread-storage');
  async function save() {
    setState('saving');
    setError('');
    try {
      await rpc.call('saveFile', { path, source });
      setState('saved');
    } catch (error) {
      setError(errorMessage(error));
      setState('ready');
    }
  }
  return <div className="artifacts-capture">
    {canSave && <div className="artifacts-toolbar">
      {state === 'saved' ? <button type="button" className="btn" onClick={() => navigate.toProject(source.projectId!, { tabId: TAB })}>Open in Artifacts</button>
        : <button type="button" className="btn" disabled={state === 'saving'} onClick={() => void save()}>{state === 'saving' ? 'Saving…' : 'Save as artifact'}</button>}
      {error && <span role="alert">{error}</span>}
    </div>}
    <div className="artifacts-original"><Original /></div>
  </div>;
}

export default definePluginApp(app => {
  app.slots.projectTab({ id: TAB, label: 'Artifacts', icon: 'Archive', component: ProjectLibrary });
  app.slots.fileOpener({ id: 'save', title: 'Artifacts', extensions: SUPPORTED_EXTENSIONS, component: CapturePreview });
});
