import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, Sparkles } from 'lucide-react';
import { VIEW_AI_MAX_REQUEST } from '@zana-ai/zcc-domain/view-customization';
import { PopoverPicklist } from '../ui/PopoverPicklist.js';
import { ViewPagePreview } from './ViewPagePreview.js';
import { useViewPageBuild, type PageBuilder } from './use-view-page-build.js';
import { requestViewCustomization } from '../../lib/product-client.js';
import {
  buildViewAiContext, parseViewAiProposal, viewAiDraftKey, type ViewAiDraft, type ViewAiOptions
} from '../../lib/view-ai-customization.js';

type Review = { key: string; request: string; proposal: ReturnType<typeof parseViewAiProposal> };
type Undo = { key?: string; before: ViewAiDraft };

export interface EditorPageAuthoring {
  id: string;
  api: PageBuilder;
  routePageId?: string;
  basicHome?: string;
  basic: boolean;
  place(destination: string, basicHome: boolean): void;
}

export function ViewAiCustomization({ draft, options: layoutOptions, authoring, onApply }: {
  authoring?: EditorPageAuthoring;
  draft: ViewAiDraft;
  options: ViewAiOptions;
  onApply(draft: ViewAiDraft): void;
}) {
  const panelId = useId();
  const inputId = useId();
  const hintId = useId();
  const [open, setOpen] = useState(false);
  const [request, setRequest] = useState('');
  const builder = useViewPageBuild(authoring?.api, authoring?.id ?? '', open, authoring?.routePageId);
  const options: ViewAiOptions = authoring ? { ...layoutOptions, editablePages: builder.pages.map(page => ({id: page.pluginId, name: page.name})),
    selectedPageId: builder.page?.pluginId } : layoutOptions;
  const pageDestination = builder.page && 'panel:' + builder.page.pluginId + '/main';
  const [busy, setBusy] = useState(false);
  const [review, setReview] = useState<Review>();
  const [undo, setUndo] = useState<Undo>();
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const sequence = useRef(0);
  const pending = useRef(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const suggest = useRef<HTMLButtonElement>(null);
  useEffect(() => () => { sequence.current++; }, []);
  useEffect(() => { if (open) input.current?.focus(); }, [open]);

  const key = useMemo(() => open ? viewAiDraftKey(draft, options) : '', [open, draft, options]);
  useLayoutEffect(() => {
    // Applying a layout can change which contributor supplies record context.
    // Capture the actual committed editor state so Undo survives that change.
    if (undo && undo.key === undefined) setUndo({ ...undo, key });
  }, [undo, key]);
  const current = review && review.key === key && review.request === request.trim() ? review : undefined;
  const canUndo = undo && undo.key === key;
  const example = draft.rows.find(row => row.id !== draft.home && row.available && row.href);
  const exampleText = example ? `Open on ${example.label} and put it first in my sidebar.` : 'Rename this view to Daily review.';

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
      setReview({ key, request: instruction, proposal });
    } catch (cause) {
      if (token === sequence.current) setError(cause instanceof Error ? cause.message : 'Could not generate a suggestion. Try again.');
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  function apply() {
    if (!current) return;
    setUndo({ before: draft });
    onApply(current.proposal.draft);
    setReview(undefined);
    setNotice('Changes applied to the editor.');
    suggest.current?.focus();
  }

  return <section className="view-ai-customization">
    <button type="button" className="view-ai-toggle" aria-expanded={open} aria-controls={panelId}
      onClick={() => setOpen(!open)}>
      <Sparkles size={15} aria-hidden="true" /> Customize with AI
      <ChevronDown size={14} aria-hidden="true" />
    </button>
    <div id={panelId} hidden={!open} className="view-ai-panel">
      <label htmlFor={inputId}>What would you like to change?</label>
      <textarea ref={input} id={inputId} aria-describedby={hintId} rows={3} maxLength={VIEW_AI_MAX_REQUEST} value={request}
        placeholder={authoring ? 'Reorder my sidebar, or build me a weekly review page.' : exampleText} onChange={event => changeRequest(event.target.value)} />
      <p id={hintId} className="view-ai-hint">Your AI provider receives your request, the view’s layout and bot names{authoring ? ', and your local page names' : ''}.</p>
      <button ref={suggest} className="btn small" type="button" disabled={busy || builder.busy || builder.resolvingRoute || !request.trim()} onClick={() => void generate()}>
        {busy ? 'Suggesting changes…' : 'Suggest changes'}
      </button>
      {busy && <span role="status" className="sr-only">Generating a suggestion.</span>}
      {error && <p role="alert" className="modal-error">{error}</p>}
      {review && !current && <p role="status">The view changed. Request a new suggestion for the current layout.</p>}
      {current?.proposal.page && authoring && <div className="view-ai-review">
        <strong>{current.proposal.page.kind === 'create' ? 'Build a plugin page' : 'Edit your plugin page'}</strong>
        <p>{current.proposal.page.name}</p>
        <button type="button" className="btn primary small" disabled={builder.busy} onClick={() => {
          const intent = current.proposal.page!;
          setNotice('');
          void builder.start(intent, current.request, draft.name);
          setReview(undefined);
        }}>{current.proposal.page.kind === 'create' ? 'Build page' : 'Update page'}</button>
      </div>}
      {current && !current.proposal.page && <div className="view-ai-review">
        <strong>Proposed changes</strong>
        <ul aria-label="Proposed changes">{current.proposal.changes.map(change => <li key={change}>{change}</li>)}</ul>
        <div className="view-ai-actions">
          <button className="btn small" type="button" onClick={apply}>Apply to editor</button>
          <button className="link-btn" type="button" onClick={() => { setReview(undefined); suggest.current?.focus(); }}>Dismiss</button>
        </div>
      </div>}
      {authoring && <>
        {builder.pages.length > 0 && <label className="view-page-picker">Your plugin pages
          <PopoverPicklist ariaLabel="Your plugin pages" placeholder="Choose a page…" value={builder.ticket?.pluginId ?? ''}
            disabled={builder.busy} searchable={builder.pages.length > 8}
            options={[{value:'',label:'Choose a page…'}, ...builder.pages.map(item => ({value:item.pluginId,label:item.name}))]}
            onChange={id => { builder.select(id); setReview(undefined); }}/>
        </label>}
        {builder.inventoryError && <p role="alert">{builder.inventoryError} <button type="button" className="link-btn" onClick={builder.retry}>Reload pages</button></p>}
        {builder.launchError && <p role="alert">{builder.launchError}</p>}
        {builder.page && pageDestination && <ViewPagePreview page={builder.page} threadId={builder.ticket?.threadId} status={builder.status} ready={builder.ready} busy={builder.busy}
          viewName={draft.name} canPlace={draft.rows.some(row => row.id === pageDestination && row.available && !!row.href)} added={draft.rows.some(row => row.id === pageDestination && row.visible && (!authoring.basic || row.basic))} basicHome={authoring.basicHome === pageDestination}
          onPlace={home => { authoring.place(pageDestination, home); setNotice(home ? 'Basic home selected. Save the view to apply it.' : 'Page added to the editor. Save the view to apply it.'); }}/>}
        {builder.ticket?.retryRequest && builder.page && !builder.busy && <button type="button" className="btn small" onClick={() => {
          const {page,ticket} = builder;
          if (page && ticket?.retryRequest) void builder.start({kind:ticket.mode,id:page.pluginId,name:page.name}, ticket.retryRequest, draft.name, true);
        }}>Retry build</button>}
      </>}
      <div className="view-ai-feedback" role="status">
        {current && <span className="sr-only">{current.proposal.changes.length} proposed changes ready to review.</span>}
        {notice && <span>{notice}</span>}
        {canUndo && <button className="link-btn" type="button" onClick={() => {
          onApply(undo.before);
          setUndo(undefined);
          setReview(undefined);
          setNotice('AI changes undone.');
          input.current?.focus();
        }}>Undo AI changes</button>}
      </div>
    </div>
  </section>;
}
