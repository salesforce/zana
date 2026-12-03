import { useEffect, useId, useRef, useState } from 'react';
import { ChevronDown, Sparkles } from 'lucide-react';
import { VIEW_AI_MAX_REQUEST } from '@zana-ai/zcc-domain/view-customization';
import { PopoverPicklist } from '../ui/PopoverPicklist.js';
import { ViewPagePreview } from './ViewPagePreview.js';
import { useViewPageBuild, type PageBuilder } from './use-view-page-build.js';
import { requestViewCustomization } from '../../lib/product-client.js';
import {
  buildViewAiContext, parseViewAiProposal, type ViewAiDraft, type ViewAiOptions, type ViewAiPageIntent
} from '../../lib/view-ai-customization.js';

type Review = { key: string; request: string; page: ViewAiPageIntent };

export interface EditorPageAuthoring {
  id: string;
  api: PageBuilder;
  routePageId?: string;
  basicHome?: string;
  basic: boolean;
  place(destination: string, basicHome: boolean): void;
}

export function ViewAiCustomization({ draft, options: layoutOptions, authoring }: {
  authoring: EditorPageAuthoring;
  draft: ViewAiDraft;
  options: ViewAiOptions;
}) {
  const panelId = useId();
  const inputId = useId();
  const hintId = useId();
  const [open, setOpen] = useState(false);
  const [request, setRequest] = useState('');
  const builder = useViewPageBuild(authoring.api, authoring.id, open, authoring.routePageId);
  const options: ViewAiOptions = {
    ...layoutOptions,
    editablePages: builder.pages.map(page => ({ id: page.pluginId, name: page.name })),
    selectedPageId: builder.page?.pluginId
  };
  const pageDestination = builder.page && 'panel:' + builder.page.pluginId + '/main';
  const destination = draft.rows.find(row => row.id === pageDestination);
  const [busy, setBusy] = useState(false);
  const [review, setReview] = useState<Review>();
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const sequence = useRef(0);
  const pending = useRef(false);
  const input = useRef<HTMLTextAreaElement>(null);
  useEffect(() => () => { sequence.current++; }, []);
  useEffect(() => { if (open) input.current?.focus(); }, [open]);

  // Sidebar and bot discovery can refresh while a page suggestion is in flight.
  const key = JSON.stringify([draft.name, options.selectedPageId, options.editablePages]);
  const current = review && review.key === key && review.request === request.trim() ? review : undefined;

  function changeRequest(text: string) {
    ++sequence.current;
    setRequest(text);
    setReview(undefined);
    setNotice('');
    setError('');
  }

  async function generate() {
    const instruction = request.trim();
    if (!instruction || pending.current) return;
    const token = ++sequence.current;
    pending.current = true;
    setBusy(true);
    setError('');
    setNotice('');
    setReview(undefined);
    try {
      const inventory = { ...options, request: instruction };
      const context = buildViewAiContext(draft, inventory);
      const response = await requestViewCustomization(instruction, context);
      if (token !== sequence.current) return;
      if (!response.ok) {
        setError(response.error || 'AI could not suggest changes. Try again.');
        return;
      }
      const proposal = parseViewAiProposal(response.text, draft, inventory);
      if (!proposal.page) {
        setError('Use Customize with AI to change the view layout.');
        return;
      }
      setReview({ key, request: instruction, page: proposal.page });
    } catch (cause) {
      if (token === sequence.current) setError(cause instanceof Error ? cause.message : 'Could not generate a suggestion. Try again.');
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  return <section className="view-ai-customization">
    <button type="button" className="view-ai-toggle" aria-expanded={open} aria-controls={panelId}
      onClick={() => setOpen(!open)}>
      <Sparkles size={15} aria-hidden="true" /> Build or edit a plugin page
      <ChevronDown size={14} aria-hidden="true" />
    </button>
    <div id={panelId} hidden={!open} className="view-ai-panel">
      <label htmlFor={inputId}>Describe the page or changes</label>
      <textarea ref={input} id={inputId} aria-describedby={hintId} rows={3} maxLength={VIEW_AI_MAX_REQUEST} value={request}
        placeholder="Build a weekly review page with a checklist." onChange={event => changeRequest(event.target.value)} />
      <p id={hintId} className="view-ai-hint">Your AI provider receives your request, the view’s layout and bot names, and your local page names.</p>
      <button className="btn small" type="button" disabled={busy || builder.busy || builder.resolvingRoute || !request.trim()} onClick={() => void generate()}>
        {busy ? 'Suggesting changes…' : 'Suggest changes'}
      </button>
      {busy && <span role="status" className="sr-only">Generating a suggestion.</span>}
      {error && <p role="alert" className="modal-error">{error}</p>}
      {review && !current && <p role="status">The view or page list changed. Request a new suggestion.</p>}
      {current && <div className="view-ai-review">
        <strong>{current.page.kind === 'create' ? 'Build a plugin page' : 'Edit your plugin page'}</strong>
        <p>{current.page.name}</p>
        <button type="button" className="btn primary small" disabled={builder.busy} onClick={() => {
          setNotice('');
          void builder.start(current.page, current.request, draft.name);
          setReview(undefined);
        }}>{current.page.kind === 'create' ? 'Build page' : 'Update page'}</button>
      </div>}
      {builder.pages.length > 0 && <label className="view-page-picker">Your plugin pages
        <PopoverPicklist ariaLabel="Your plugin pages" placeholder="Choose a page…" value={builder.ticket?.pluginId ?? ''}
          disabled={builder.busy} searchable={builder.pages.length > 8}
          options={[{ value: '', label: 'Choose a page…' }, ...builder.pages.map(item => ({ value: item.pluginId, label: item.name }))]}
          onChange={id => { builder.select(id); setReview(undefined); }} />
      </label>}
      {builder.inventoryError && <p role="alert">{builder.inventoryError} <button type="button" className="link-btn" onClick={builder.retry}>Reload pages</button></p>}
      {builder.launchError && <p role="alert">{builder.launchError}</p>}
      {builder.page && pageDestination && <ViewPagePreview page={builder.page} threadId={builder.ticket?.threadId} status={builder.status} ready={builder.ready} busy={builder.busy}
        viewName={draft.name} canPlace={!!(destination?.available && destination.href)} added={authoring.basic ? !!destination?.basic : !!destination?.visible} basicHome={authoring.basicHome === pageDestination}
        onPlace={home => { authoring.place(pageDestination, home); setNotice(home ? 'Basic home selected. Save the view to apply it.' : 'Page added to the editor. Save the view to apply it.'); }} />}
      {builder.ticket?.retryRequest && builder.page && !builder.busy && <button type="button" className="btn small" onClick={() => {
        const { page, ticket } = builder;
        if (page && ticket?.retryRequest) void builder.start({ kind: ticket.mode, id: page.pluginId, name: page.name }, ticket.retryRequest, draft.name, true);
      }}>Retry build</button>}
      <div className="view-ai-feedback" role="status">
        {current && <span className="sr-only">Page suggestion ready to review.</span>}
        {notice && <span>{notice}</span>}
      </div>
    </div>
  </section>;
}
