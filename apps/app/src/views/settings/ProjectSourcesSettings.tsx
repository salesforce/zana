import { PopoverPicklist } from '../../components/ui/PopoverPicklist.js';
import { useEffect, useState } from 'react';
import type { Project } from '@zana-ai/zcc-domain/product';
import type { ProjectSource } from '@zana-ai/zcc-domain/project';
import { apiJson } from '../../lib/fetch-with-app-surface.js';
import { useHosts } from '../../hooks/useHosts.js';
import { Field, Section } from '../../components/settings/FormFields.js';

type Props = { project: Project; onSaved(): void };
type Review = { token: string; path: string; original: string | null; candidate: string | null };

function checkoutReview(error: unknown): Review | undefined {
  if (!(error instanceof Error) || !('review' in error)) return;
  const row = error.review as Review | undefined;
  if (row && typeof row.token === 'string' && /^[a-f0-9]{64}$/.test(row.token) &&
      typeof row.path === 'string' && row.path.startsWith('/') &&
      [row.original, row.candidate].every(value => value === null || typeof value === 'string')) return row;
}

export function ProjectSourcesSettings(props: Props) {
  return <CheckoutForm key={props.project.id} {...props} />;
}

function CheckoutForm({ project, onSaved }: Props) {
  const hosts = useHosts();
  const [sources, setSources] = useState<ProjectSource[]>([]);
  const [defaultId, setDefaultId] = useState<string>();
  const [hostId, setHostId] = useState('');
  const [path, setPath] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [review, setReview] = useState<Review>();
  const [revision, setRevision] = useState(0);
  // Removing the preferred checkout deliberately leaves its ID on the Project.
  const registeredIds = project.sources?.map(row => row.id).join(',');
  useEffect(() => {
    const controller = new AbortController();
    setError('');
    void apiJson<{ sources: ProjectSource[]; defaultSourceId?: string }>(`/projects/${encodeURIComponent(project.id)}/sources`, { signal: controller.signal })
      .then(result => {
        if (controller.signal.aborted) return;
        setSources(result.sources);
        setDefaultId(result.defaultSourceId);
      })
      .catch(err => {
        if (controller.signal.aborted) return;
        setSources([]);
        setDefaultId(undefined);
        setError(err.message);
      });
    return () => controller.abort();
  }, [project.id, project.defaultSourceId, registeredIds, revision]);
  async function chooseDefault(sourceId: string) {
    setBusy(true); setError('');
    try {
      const saved = await apiJson<{ projectId: string; defaultSourceId: string }>(
        `/projects/${encodeURIComponent(project.id)}/sources/default`,
        { method: 'POST', body: JSON.stringify({ sourceId }) }
      );
      if (saved.projectId !== project.id || saved.defaultSourceId !== sourceId) throw new Error('Could not confirm the selected checkout.');
      setDefaultId(sourceId);
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not change the default checkout.');
    } finally { setBusy(false); }
  }
  const choices = sources.map(source => {
    const host = hosts.find(row => row.id === source.hostId);
    const offline = host?.status !== 'connected';
    const unverified = !source.id.startsWith('original:') && !source.verification;
    return {
      value: source.id, label: (host?.name ?? 'Unavailable machine') + (offline ? ' (offline)' : unverified ? ' (unverified)' : ''),
      description: source.path, disabled: offline || unverified
    };
  });
  const current = choices.find(row => row.value === defaultId);
  async function mutate(sourceId?: string, reviewToken?: string) {
    setBusy(true); setError(''); setReview(undefined);
    try {
      await apiJson(`/projects/${encodeURIComponent(project.id)}/sources${sourceId ? '/' + encodeURIComponent(sourceId) : ''}`, {
        method: sourceId ? 'DELETE' : 'POST', body: sourceId ? '{}' : JSON.stringify({ hostId, path, reviewToken })
      });
      setPath(''); setHostId(''); setRevision(value => value + 1); onSaved();
    } catch (err) {
      const next = !sourceId && checkoutReview(err);
      if (next) {
        setReview(next);
        if (reviewToken) setError('The checkout changed. Review the updated details.');
      } else setError(err instanceof Error ? err.message : 'Could not update checkouts');
    }
    finally { setBusy(false); }
  }
  const available = hosts.filter(host => !sources.some(source => source.hostId === host.id));
  const selected = available.find(host => host.id === hostId);
  const canAdd = !busy && selected?.status === 'connected' && path.startsWith('/');
  return <Section
    anchorId="project-checkouts"
    searchId="project.checkouts"
    title="Checkouts on your machines"
    help="Use this same project on different machines. Each machine keeps its own files and Git changes. Shared history and project settings stay with this Zana instance."
  >
    {defaultId && (sources.length > 1 || !current || current.disabled) && <Field
      label="Default for new work" layout="row" searchId="project.checkout-default"
      help={current && !current.disabled ? 'Existing Threads keep their current machine.' :
        <span role="alert" className="project-checkout-error">Default unavailable. Reconnect or choose another checkout.</span>}
    >
      <PopoverPicklist ariaLabel="Default for new work" value={defaultId}
        onChange={id => void chooseDefault(id)} disabled={busy}
        options={current ? choices : [{ value: defaultId, label: 'Checkout unavailable', disabled: true }, ...choices]} />
    </Field>}
    <ul className="settings-list project-checkout-list">{sources.map(source => {
      const host = hosts.find(candidate => candidate.id === source.hostId);
      const original = source.id.startsWith('original:');
      return <li className="settings-list-row project-checkout-row" key={source.id}>
        <span className={`machine-status-dot${host?.status === 'connected' ? ' machine-status-dot--on' : ''}`} aria-hidden="true" />
        <div className="project-checkout-details">
          <span className="settings-label">{host?.name ?? 'Offline machine'}</span>
          <code className="settings-list-name project-checkout-path" title={source.path}>{source.path}</code>
          {!original && <small>{source.verification === 'matched' ? 'Origins matched' :
            source.verification === 'reviewed' ? 'Manually reviewed' : 'Remove and register again to verify'}</small>}
        </div>
        {original
          ? <span className="settings-badge" title="The original checkout holds this project's shared metadata">Shared metadata</span>
          : <button type="button" className="settings-btn" disabled={busy} onClick={() => void mutate(source.id)}>Remove</button>}
      </li>;
    })}</ul>
    <div className="project-checkout-add">
      <Field label="Machine" searchId="project.checkout-machine">
        <PopoverPicklist
          ariaLabel="Checkout machine"
          value={hostId}
          onChange={next => { setHostId(next); setReview(undefined); setError(''); }}
          disabled={busy || available.length === 0}
          options={[
            { value: '', label: available.length === 0 ? 'No other machines' : 'Choose a machine' },
            ...available.map(host => ({
              value: host.id,
              label: `${host.name}${host.status !== 'connected' ? ' (offline)' : ''}`,
              disabled: host.status !== 'connected'
            }))
          ]}
        />
      </Field>
      <Field label="Existing folder" mono searchId="project.checkout-folder">
        <input aria-label="Checkout folder" value={path} onChange={event => { setPath(event.target.value); setReview(undefined); setError(''); }} placeholder="/home/you/projects/my-project" disabled={busy} />
      </Field>
      <button type="button" className="settings-btn settings-btn--primary" disabled={!canAdd || !!review} onClick={() => void mutate()}>Add checkout</button>
    </div>
    {review && <div role="region" aria-label="Review this checkout" className="project-checkout-review" aria-live="polite">
      <strong>Review this checkout</strong>
      <p>The Git origins differ or could not be compared. Confirm only if this folder belongs to this Project.</p>
      <div>Original · <code>{review.original ?? 'No comparable Git origin'}</code></div>
      <div>{selected?.name ?? 'Selected machine'} · <code>{review.candidate ?? 'No comparable Git origin'}</code></div>
      <code>{review.path}</code>
      <div>
        <button type="button" className="settings-btn" onClick={() => { setReview(undefined); setError(''); }}>Cancel</button>
        <button type="button" className="settings-btn settings-btn--primary" disabled={!canAdd}
          onClick={() => void mutate(undefined, review.token)}>Confirm checkout</button>
      </div>
    </div>}
    <p className="settings-help">Removing a checkout leaves its files and existing threads intact. New work requires a registered checkout.</p>
    {error && <p className="settings-help project-checkout-error" role="alert">{error}</p>}
  </Section>;
}
