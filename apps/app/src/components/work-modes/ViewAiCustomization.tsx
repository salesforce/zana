import { useLayoutEffect, useRef, useState } from 'react';
import type { ThreadChatMessageAction } from '@zana-ai/zcc-plugin-sdk/app';
import type { PromptInput } from '@zana-ai/zcc-domain/thread-runtime';
import { VIEW_AI_MAX_REQUEST } from '@zana-ai/zcc-domain/view-customization';
import { PopoverPicklist } from '../ui/PopoverPicklist.js';
import { PanelAgentTab } from '../thread/secondary-panel/PanelAgentTab.js';
import { ThreadSecondaryPanel } from '../thread/secondary-panel/ThreadSecondaryPanel.js';
import { activeClosableTab } from '../thread/secondary-panel/threadSecondaryPanelState.js';
import type { useSecondaryPanel } from '../thread/secondary-panel/useThreadSecondaryPanel.js';
import { ViewPagePreview } from './ViewPagePreview.js';
import { useViewPageBuild, type PageBuilder } from './use-view-page-build.js';
import {
  parseViewAiProposal, viewAiDraftKey, viewAiThreadContext, viewAiThreadPatch,
  type ViewAiDraft, type ViewAiOptions, type ViewAiProposal,
} from '../../lib/view-ai-customization.js';

const REQUEST_LIMIT = 24;
export const VIEW_AI_TAB_TITLE = 'View assistant';

type Request = { tabId: string; request: string; draft: ViewAiDraft; options: ViewAiOptions };
type Review = Pick<Request, 'tabId' | 'request'> & { key: string; proposal: ViewAiProposal };
type Undo = { key?: string; before: ViewAiDraft };

export interface EditorPageAuthoring {
  id: string;
  api: PageBuilder;
  routePageId?: string;
  basicHome?: string;
  basic: boolean;
  place(destination: string, basicHome: boolean): void;
}

export function ViewAiCustomization({ ownerId, panel, onClose, draft, options: layoutOptions, authoring, onApply }: {
  ownerId: string;
  panel: ReturnType<typeof useSecondaryPanel>;
  onClose(): void;
  authoring?: EditorPageAuthoring;
  draft: ViewAiDraft;
  options: ViewAiOptions;
  onApply(draft: ViewAiDraft): void;
}) {
  const open = panel.state.isOpen;
  const active = activeClosableTab(panel.state);
  const builder = useViewPageBuild(authoring?.api, authoring?.id ?? '', open, authoring?.routePageId);
  const options: ViewAiOptions = authoring ? {
    ...layoutOptions,
    editablePages: builder.pages.map(page => ({ id: page.pluginId, name: page.name })),
    selectedPageId: builder.page?.pluginId,
  } : layoutOptions;
  const pageDestination = builder.page && 'panel:' + builder.page.pluginId + '/main';
  const [review, setReview] = useState<Review>();
  const [undo, setUndo] = useState<Undo>();
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const requests = useRef(new Map<string, Request>());
  const key = open ? viewAiDraftKey(draft, options) : '';
  const selectedReview = review?.tabId === active?.id ? review : undefined;
  const current = selectedReview?.key === key ? selectedReview : undefined;
  const canUndo = undo?.key === key;

  useLayoutEffect(() => {
    if (undo && undo.key === undefined) setUndo({ ...undo, key });
  }, [undo, key]);

  if (!open || active?.kind !== 'agent') return null;
  const tabId = active.id;

  function prepareInput(input: PromptInput[]): PromptInput[] {
    const request = input.flatMap(part => part.type === 'text' ? [part.text] : []).join('\n').trim();
    if (!request || request.length > VIEW_AI_MAX_REQUEST)
      throw new Error('Enter a View request of up to 2,000 characters.');
    if (builder.resolvingRoute) throw new Error('Wait for the page to load before sending.');
    const id = crypto.randomUUID();
    const context = viewAiThreadContext(id, draft, { ...options, request });
    if (requests.current.size >= REQUEST_LIMIT) {
      const oldest = requests.current.keys().next().value;
      if (oldest) requests.current.delete(oldest);
    }
    requests.current.set(id, { tabId, request, draft, options });
    setError('');
    return [{ type: 'text', text: context, mentions: [], visibility: 'agent-only' }, ...input];
  }

  const reviewAction: ThreadChatMessageAction = {
    id: 'review-view-changes',
    title: 'Review View changes',
    icon: 'ListChecks',
    roles: ['assistant'],
    run({ text }) {
      setReview(undefined);
      setNotice('');
      const change = viewAiThreadPatch(text);
      const submitted = change && requests.current.get(change.id);
      if (!change) {
        setError('Ask the agent for a View proposal in this conversation.');
        return;
      }
      if (!submitted || submitted.tabId !== tabId) {
        setError('Ask for a new proposal based on the current View draft.');
        return;
      }
      try {
        const proposal = parseViewAiProposal(change.patch, draft, { ...options, request: submitted.request }, submitted);
        setReview({ tabId, key, request: submitted.request, proposal });
        setError('');
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : 'Could not review the proposed changes.');
      }
    },
  };

  function apply() {
    if (!current || current.proposal.page) return;
    setUndo({ before: draft });
    onApply(current.proposal.draft);
    setReview(undefined);
    setNotice('Changes applied to the editor.');
  }

  return <ThreadSecondaryPanel state={panel.state} showInfoPin={false} showDiffPin={false} showPlanPin={false}
    onSelectInfo={() => undefined} onSelectDiff={() => undefined}
    onNewTab={() => panel.addTab({ kind: 'agent', title: VIEW_AI_TAB_TITLE })}
    onCloseTab={panel.closeTab} onCloseTabs={panel.closeTabs} onActivateTab={panel.activateTab}
    onToggleMaximized={panel.toggleMaximized} onHide={onClose} onResize={panel.setWidth}>
    <div className="view-ai-thread">
      {(error || selectedReview || authoring && (builder.pages.length > 0 || builder.inventoryError || builder.launchError) || notice || canUndo) &&
        <div className="view-ai-panel">
          {error && <p role="alert" className="modal-error">{error}</p>}
          {selectedReview && !current && <p role="status">The View draft changed. Ask for a new proposal.</p>}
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
              <button className="link-btn" type="button" onClick={() => setReview(undefined)}>Dismiss</button>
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
              onPlace={home => { authoring.place(pageDestination, home); setNotice(home ? 'Basic home selected. Save the View to apply it.' : 'Page added to the editor. Save the View to apply it.'); }}/>}
            {builder.ticket?.retryRequest && builder.page && !builder.busy && <button type="button" className="btn small" onClick={() => {
              const {page,ticket} = builder;
              if (page && ticket?.retryRequest) void builder.start({kind:ticket.mode,id:page.pluginId,name:page.name}, ticket.retryRequest, draft.name, true);
            }}>Retry build</button>}
          </>}
          <div className="view-ai-feedback" role="status">
            {notice && <span>{notice}</span>}
            {canUndo && undo && <button className="link-btn" type="button" onClick={() => {
              onApply(undo.before);
              setUndo(undefined);
              setReview(undefined);
              setNotice('AI changes undone.');
            }}>Undo AI changes</button>}
          </div>
        </div>}
      <PanelAgentTab key={tabId} threadId={active.threadId} resourceLabel={draft.name + ' View'}
        draftSessionKey={JSON.stringify([ownerId, tabId])} prepareInput={prepareInput} messageActions={[reviewAction]}
        onCreated={threadId => panel.patchTab(tabId, { threadId })} />
    </div>
  </ThreadSecondaryPanel>;
}
