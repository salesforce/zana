import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Bot, PanelRight } from 'lucide-react';
import { useCompactLayout } from '../../hooks/useCompactLayout.js';
import { getBrowserUrlHost } from '../../lib/browser-url.js';
import { hasDesktopBridge } from '../../lib/app-surface.js';
import { useBasicUi } from '../../lib/basic-ui.js';
import { reviewViewEditorProposal, viewAiDraftKey, type ViewAiDraft, type ViewAiOptions, type ViewAiSnapshot } from '../../lib/view-ai-customization.js';
import { BrowserTabDeck } from '../thread/secondary-panel/BrowserTabDeck.js';
import { PanelAgentDraftContext } from '../thread/secondary-panel/PanelAgentDraftContext.js';
import { PanelAgentTab } from '../thread/secondary-panel/PanelAgentTab.js';
import { ThreadNewTabView } from '../thread/secondary-panel/ThreadNewTabPage.js';
import { ThreadSecondaryPanel } from '../thread/secondary-panel/ThreadSecondaryPanel.js';
import { activeClosableTab } from '../thread/secondary-panel/threadSecondaryPanelState.js';
import { useSecondaryPanel } from '../thread/secondary-panel/useThreadSecondaryPanel.js';
import { readViewEditorReply, viewEditorPrompt } from './view-editor-agent.js';
import './view-editor-panel.css';

type Review = { patch: string; snapshot: ViewAiSnapshot; changes: string[] };

export function ViewEditorPanel({ viewId, title, draft, options, onApply, children }: {
  viewId: string;
  title: string;
  draft: ViewAiDraft;
  options: ViewAiOptions;
  onApply(draft: ViewAiDraft): void;
  children(showAgent: () => void): ReactNode;
}) {
  const container = useRef<HTMLDivElement>(null);
  const compact = useCompactLayout();
  const basic = useBasicUi();
  const ownerId = `view-editor:${JSON.stringify([viewId, title])}`;
  const panel = useSecondaryPanel(ownerId, { getContainerWidthPx: () => container.current?.clientWidth ?? 0 });
  const { state, addTab, activateTab, openNewTab } = panel;
  const active = activeClosableTab(state);
  const [query, setQuery] = useState('');
  const [review, setReview] = useState<Review>();
  const [undo, setUndo] = useState<{ before: ViewAiDraft; appliedKey?: string }>();
  const [status, setStatus] = useState('');
  const requests = useRef(new Map<string, { tabId: string; snapshot: ViewAiSnapshot }>());
  const current = useMemo(() => ({ draft, options }), [draft, options]);
  const draftKey = useMemo(() => undo ? viewAiDraftKey(current.draft, current.options) : undefined, [current, undo]);
  const canUndo = undo?.appliedKey !== undefined && undo.appliedKey === draftKey;
  useLayoutEffect(() => {
    // A proposal can change which sidebar supplies record context.
    if (undo && undo.appliedKey === undefined) setUndo({ ...undo, appliedKey: draftKey });
  }, [draftKey, undo]);
  const validation = useMemo(() => {
    if (!review) return;
    try { return { proposal: reviewViewEditorProposal(review.patch, review.snapshot, current) }; }
    catch (error) { return { problem: error instanceof Error ? error.message : 'The proposal could not be read.' }; }
  }, [current, review]);

  const newAgent = () => addTab({ kind: 'agent', title: 'Agent' });
  const showAgent = () => {
    const latest = state.tabs.filter(tab => tab.kind === 'agent').at(-1);
    if (latest) activateTab(latest.id);
    else newAgent();
  };
  useEffect(() => {
    if (!state.isOpen || active) return;
    const latest = state.tabs.at(-1);
    if (latest) activateTab(latest.id);
    else openNewTab();
  }, [activateTab, active, openNewTab, state.isOpen, state.tabs]);

  const tabId = active?.kind === 'agent' ? active.id : undefined;
  const capturePromptContext = useCallback(() => {
    if (!tabId) return undefined;
    const token = crypto.randomUUID();
    const prompt = viewEditorPrompt(token, current.draft, current.options);
    if (requests.current.size >= 24) requests.current.delete(requests.current.keys().next().value!);
    requests.current.set(token, { tabId, snapshot: current });
    return prompt;
  }, [current, tabId]);

  const onAssistantReply = useCallback((text: string) => {
    const reply = readViewEditorReply(text);
    if (!reply) return;
    const request = requests.current.get(reply.token);
    if (!request || request.tabId !== tabId) return;
    requests.current.delete(reply.token);
    try {
      const proposal = reviewViewEditorProposal(reply.patch, request.snapshot, current);
      setReview({ patch: reply.patch, snapshot: request.snapshot, changes: proposal.changes });
      setStatus('');
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'The agent’s proposal could not be read.');
    }
  }, [current, tabId]);

  const openBrowser = () => addTab({ kind: 'browser', title: 'Browser', url: '' });

  return <div ref={container} data-testid="view-editor-panel-layout"
    className={`plugin-panel-host-layout${state.isOpen ? ' is-secondary-open' : ''}${state.isOpen && state.isMaximized ? ' is-secondary-maximized' : ''}${compact ? ' is-compact' : ''}`}
    style={state.isOpen ? { ['--thread-secondary-width' as string]: `${state.widthPx}px` } : undefined}>
    <div className="split-plugin-main">{children(showAgent)}</div>
    {!state.isOpen ? <div className="plugin-panel-host-launchers" role="toolbar" aria-label="Side panel">
      <button type="button" className="icon-btn" title="Show right panel" aria-label="Show right panel"
        onClick={() => active ? panel.open() : openNewTab()}><PanelRight size={14} /></button>
      <button type="button" className="icon-btn" title="Ask an agent" aria-label="Ask an agent"
        data-testid="view-editor-agent-show" onClick={showAgent}><Bot size={14} /></button>
    </div> : <ThreadSecondaryPanel state={state} showInfoPin={false} showDiffPin={false} showPlanPin={false}
      onSelectInfo={() => undefined} onSelectDiff={() => undefined} onNewTab={openNewTab}
      onCloseTab={panel.closeTab} onCloseTabs={panel.closeTabs} onActivateTab={activateTab}
      onToggleMaximized={panel.toggleMaximized} onHide={panel.close} onResize={panel.setWidth}>
      {tabId && <div className="view-editor-agent">
        {review && <section aria-label="Proposed View changes" className="view-editor-agent-review">
          <h2>Proposed View changes</h2>
          <ul>{(validation?.proposal?.changes ?? review.changes).map(change => <li key={change}>{change}</li>)}</ul>
          {validation?.problem && <p>{validation.problem}</p>}
          <div className="view-editor-agent-actions">
            <button type="button" className="btn primary small" disabled={!validation?.proposal} onClick={() => {
              if (!validation?.proposal) return;
              setUndo({ before: draft });
              onApply(validation.proposal.draft);
              setReview(undefined);
              setStatus('Applied to the draft. Save the View to keep the changes.');
            }}>Apply to draft</button>
            <button type="button" className="btn small" onClick={() => setReview(undefined)}>Dismiss</button>
          </div>
        </section>}
        {(status || canUndo) && <div className="view-editor-agent-status">
          {status && <span role="status">{status}</span>}
          {canUndo &&
            <button className="link-btn" type="button" onClick={() => {
              onApply(undo.before);
              setUndo(undefined);
              setReview(undefined);
              setStatus('AI changes undone.');
            }}>Undo AI changes</button>}
        </div>}
        <PanelAgentDraftContext.Provider value={{ capturePromptContext, onAssistantReply }}>
          <PanelAgentTab key={tabId} threadId={active?.threadId} resourceLabel={draft.name || title}
            draftSessionKey={JSON.stringify([ownerId, tabId])}
            onCreated={threadId => panel.patchTab(tabId, { threadId })} />
        </PanelAgentDraftContext.Provider>
      </div>}
      {active?.kind === 'new-tab' && <ThreadNewTabView query={query} onQueryChange={setQuery}
        matches={[]} desktop={!basic && hasDesktopBridge()} actions={[]} allowSidecarTerminal={false} allowExplorer={false} allowInbox={false}
        onOpenAgent={newAgent} onOpenBrowser={openBrowser} onOpenFile={() => undefined} onOpenPlugin={() => undefined} />}
      <BrowserTabDeck browserTabs={state.tabs.filter(tab => tab.kind === 'browser')}
        activeBrowserTabId={active?.kind === 'browser' ? active.id : null} canShowNativeBrowserView={!basic}
        threadId={ownerId} onUpdate={({ tabId: browserId, url, title: browserTitle }) =>
          panel.patchTab(browserId, { url, title: browserTitle || getBrowserUrlHost(url) || 'Browser' })} />
    </ThreadSecondaryPanel>}
  </div>;
}
