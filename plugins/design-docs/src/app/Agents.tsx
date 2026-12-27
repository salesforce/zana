import { PopoverPicklist } from '@zana-ai/zcc-ui/popover-picklist';
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { contextReferencePrompt, type ContextReference, useZccNavigate, type ZccNavigate } from '@zana-ai/zcc-plugin-sdk/app';
import { Bot, ChevronDown, Sparkles, Unlink } from 'lucide-react';
import { AGENT_ACTIONS, agentActionById, buildAgentPrompt, MAX_AGENT_PROMPT_LENGTH } from '../shared/agent-actions.js';
import type { DesignDocDetail, ThreadRole } from '../shared/contract.js';
import { defaultAgentProject, errorMessage, toast, useApi } from './api.js';
import { useProjects } from './hooks.js';
import { sortLinkedThreads } from './pin.js';
import { actionIcon, EmptyState, IconButton, Popover, Spinner, TimeAgo } from './ui.js';

const ROLE_LABELS: Record<ThreadRole, string> = {
  author: 'Author',
  editor: 'Editor',
  reviewer: 'Reviewer',
  assistant: 'Assistant'
};

/** The thread-panel action id shared by the directive card, the message action and Ask agent. */
export const DOC_PANEL_ACTION = 'design-doc';

/**
 * Show an agent a doc started. It opens in this page's side panel, so the user
 * stays on the doc; a host without one shows the doc beside the agent's thread.
 */
export function showDocAgent(navigate: ZccNavigate, doc: { id: string; title: string }, threadId: string): void {
  // Optional call: hosts older than the side-panel agent lack it.
  if (navigate.openPanelAgent?.({ threadId, title: doc.title })) return;
  navigate.openThreadPanel({ actionId: DOC_PANEL_ACTION, title: doc.title, params: { docId: doc.id }, threadId });
  navigate.toThread(threadId);
}

/**
 * Hand a doc request to the side panel's composer, prefilled, so the user
 * picks the harness and sends it there. False when the host has no side panel
 * composer (or predates drafts): the caller then starts the thread itself.
 */
export function draftDocAgent(
  navigate: ZccNavigate,
  doc: { id: string; title: string },
  request: { action?: string | null; prompt?: string; path?: string | null; projectId?: string | null; references?: readonly ContextReference[] }
): boolean {
  if (!navigate.openPanelAgent) return false;
  // Current hosts send the page identity and agent instructions separately.
  // Preserve explicit file scope, even when the user navigates before sending.
  const action = request.action ? agentActionById(request.action) : null;
  const prompt = navigate.supportsContextReferences ? [
    action?.instruction ?? (request.prompt?.trim() || 'Help me with this design doc.'),
    request.path ? `Focus on ${request.path}.` : null
  ].filter(Boolean).join('\n\n') : buildAgentPrompt({
    doc,
    action,
    prompt: `${request.prompt ?? ''}${(request.references ?? []).map(contextReferencePrompt).join('')}` || undefined,
    path: request.path
  });
  return navigate.openPanelAgent({
    // The doc id is the page's view, so the conversation joins this doc's Agents list.
    draft: { prompt, ...(navigate.supportsContextReferences && request.references?.length ? { references: request.references } : {}), view: doc.id, ...(request.projectId ? { projectId: request.projectId } : {}) },
    title: doc.title
  });
}

/**
 * Opening a doc from a pinned tab: show its most recently active linked agent,
 * or, with none, the side panel's composer briefed on the doc. No agent is
 * started and nothing is sent. A host without a side panel gets the plain doc:
 * activation never navigates the user away from the doc they opened.
 */
export function activateDocAgent(navigate: ZccNavigate, doc: Pick<DesignDocDetail, 'id' | 'title' | 'threads' | 'projectId'>): void {
  const [latest] = sortLinkedThreads(doc.threads);
  if (latest) navigate.openPanelAgent?.({ threadId: latest.threadId, title: doc.title });
  else draftDocAgent(navigate, doc, { projectId: doc.projectId });
}

/** Linked conversations use the host's agent tabs; a doc beside a thread navigates there. */
export function AgentsPane({
  doc,
  now,
  openInPanel = true,
  onOpen
}: {
  doc: DesignDocDetail;
  now: number;
  openInPanel?: boolean;
  onOpen?(): void;
}) {
  const api = useApi();
  const navigate = useZccNavigate();
  const threads = sortLinkedThreads(doc.threads);
  return (
    <div className="dd-rail-pane dd-agents">
      <div className="dd-rail-scroll">
        {threads.length ? (
          <ul className="dd-thread-list">
            {threads.map((thread) => (
              <li key={thread.threadId} className="dd-thread">
                <button
                  type="button"
                  className="dd-thread-open"
                  onClick={() => {
                    onOpen?.();
                    if (openInPanel) showDocAgent(navigate, doc, thread.threadId);
                    else navigate.toThread(thread.threadId);
                  }}
                  title={openInPanel ? 'Open chat beside the doc' : 'Open thread'}
                >
                  <Bot size={14} aria-hidden />
                  <span className="dd-thread-main">
                    <span className="dd-thread-title">{thread.title}</span>
                    <span className="dd-thread-meta">
                      <span className={`dd-role dd-role-${thread.role}`}>{ROLE_LABELS[thread.role]}</span>
                      <TimeAgo at={thread.lastActivityAt} now={now} />
                    </span>
                  </span>
                </button>
                <IconButton
                  icon={Unlink}
                  label="Unlink thread"
                  size={13}
                  onClick={() =>
                    void api.unlinkThread(doc.id, thread.threadId).catch((error: unknown) => toast(`Could not unlink: ${errorMessage(error)}`, 'error'))
                  }
                />
              </li>
            ))}
          </ul>
        ) : (
          <EmptyState icon={Bot} title="No agents yet">
            Use <strong>Ask agent</strong> to start one on this doc. Threads that read or edit it show up here.
          </EmptyState>
        )}

      </div>
    </div>
  );
}

export interface AskRequest {
  prompt: string;
  references?: ContextReference[];
  /** Changes on every request so the same text can be asked twice. */
  nonce: number;
}

/**
 * "Ask agent": a one-click action or a free-form request opens the side
 * panel's composer prefilled with a brief on this doc; the user picks the
 * harness and sends, and watches the agent's edits land beside the chat. A
 * host without that composer starts the thread directly instead.
 */
export function AskAgentButton({
  doc,
  activePath,
  request,
  contextProjectId,
  openInPanel = true,
  compact = false
}: {
  doc: DesignDocDetail;
  activePath: string | null;
  request?: AskRequest | null;
  contextProjectId?: string | null;
  compact?: boolean;
  openInPanel?: boolean;
}) {
  const api = useApi();
  const navigate = useZccNavigate();
  const [open, setOpen] = useState(false);
  const [prompt, setPrompt] = useState('');
  const [references, setReferences] = useState<ContextReference[]>([]);
  const [focusFile, setFocusFile] = useState(false);
  const [projectId, setProjectId] = useState<string>(contextProjectId ?? '');
  const [busy, setBusy] = useState<string | null>(null);
  const projects = useProjects();
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const needsProject = !doc.projectId;
  const projectOptions = projects.data ?? [];
  const chosenProject = needsProject ? projectId || defaultAgentProject(projectOptions) || '' : doc.projectId!;

  useEffect(() => {
    if (!request) return;
    setPrompt(request.prompt);
    setReferences(request.references ?? []);
    setFocusFile(true);
    setOpen(true);
    requestAnimationFrame(() => {
      const input = inputRef.current;
      if (!input) return;
      input.focus();
      input.selectionStart = input.selectionEnd = input.value.length;
    });
  }, [request]);

  useEffect(() => {
    if (open) setFocusFile((value) => value || (!!activePath && activePath !== doc.entryPath));
  }, [open, activePath, doc.entryPath]);

  const start = async (action: string | null) => {
    if (busy) return;
    if (needsProject && !chosenProject) {
      toast('Add a project first: agents run inside a project.', 'error');
      return;
    }
    const request = {
      action,
      prompt: action ? undefined : prompt.trim() || undefined,
      path: focusFile ? activePath : null,
      projectId: chosenProject || null,
      references
    };
    if (draftDocAgent(navigate, doc, request)) {
      setOpen(false);
      setPrompt('');
      setReferences([]);
      return;
    }
    setBusy(action ?? 'custom');
    try {
      const result = await api.askAgent(doc.id, {
        ...(action ? { action } : {}),
        ...((!action && prompt.trim()) || references.length ? { prompt: `${!action ? prompt.trim() : ''}${references.map(contextReferencePrompt).join('')}` } : {}),
        path: focusFile ? activePath : null,
        ...(needsProject ? { projectId: chosenProject } : {})
      });
      showDocAgent(navigate, doc, result.threadId);
      toast(`Agent started on “${doc.title}”. Its edits appear here live.`);
      setOpen(false);
      setPrompt('');
      setReferences([]);
    } catch (error) {
      toast(`Could not start the agent: ${errorMessage(error)}`, 'error');
    } finally {
      setBusy(null);
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      if (prompt.trim()) void start(null);
    }
  };

  return (
    <Popover
      open={open}
      onClose={() => setOpen(false)}
      fixed
      className="dd-ask"
      anchor={
        <button
          type="button"
          className={`btn primary dd-ask-trigger${compact ? ' dd-ask-compact' : ''}`}
          aria-label="Ask agent"
          aria-haspopup="dialog"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          <Sparkles size={13} aria-hidden />
          {compact ? null : 'Ask agent'}
          <ChevronDown size={12} aria-hidden />
        </button>
      }
    >
      <div className="dd-ask-head">
        <span className="dd-ask-title">Ask an agent</span>
        <span className="dd-muted">Choose a task or write a request. Review it before sending.</span>
      </div>
      {doc.threads.length > 0 && <details className="dd-linked">
        <summary>Linked threads ({doc.threads.length})</summary>
        <AgentsPane doc={doc} openInPanel={openInPanel} now={Date.now()} onOpen={() => setOpen(false)} />
      </details>}
      <div className="dd-ask-actions" role="menu">
        {AGENT_ACTIONS.map((action) => {
          const Glyph = actionIcon(action.icon);
          return (
            <button
              key={action.id}
              type="button"
              role="menuitem"
              className="dd-ask-action"
              disabled={!!busy}
              onClick={() => void start(action.id)}
              title={action.description}
            >
              <span className="dd-ask-action-icon">{busy === action.id ? <Spinner size={13} /> : <Glyph size={14} aria-hidden />}</span>
              <span className="dd-ask-action-text">
                <span className="dd-ask-action-label">{action.label}</span>
                <span className="dd-ask-action-desc">{action.description}</span>
              </span>
            </button>
          );
        })}
      </div>
      <div className="dd-ask-custom">
        {references.map((reference, index) => <div key={index} className="dd-passage-reference">
          <details><summary>{reference.label}</summary><pre style={{whiteSpace: 'pre-wrap', maxHeight: 180, overflow: 'auto'}}>{reference.text}</pre></details>
          <button type="button" aria-label={`Remove ${reference.label}`} onClick={() => setReferences(items => items.filter((_, i) => i !== index))}>×</button>
        </div>)}
        <textarea
          ref={inputRef}
          className="dd-input"
          rows={3}
          maxLength={MAX_AGENT_PROMPT_LENGTH}
          placeholder="Or describe what you want… e.g. “Compare two caching strategies and recommend one”"
          value={prompt}
          onChange={(event) => setPrompt(event.target.value)}
          onKeyDown={onKeyDown}
        />
        <div className="dd-ask-options">
          {activePath ? (
            <label className="dd-check">
              <input type="checkbox" checked={focusFile} onChange={(event) => setFocusFile(event.target.checked)} />
              Focus on <code>{activePath}</code>
            </label>
          ) : null}
          {needsProject ? (
            <label className="dd-field-inline">
              Run in
              <PopoverPicklist ariaLabel="Run in" className="dd-input dd-select" value={chosenProject}
                options={projectOptions.map(project => ({ value: project.id, label: project.name }))} onChange={setProjectId} placeholder="No projects" disabled={!projectOptions.length} />
            </label>
          ) : null}
          <span className="dd-spacer" />
          <button type="button" className="btn primary" disabled={!prompt.trim() || !!busy} onClick={() => void start(null)}>
            {busy === 'custom' ? <Spinner size={12} /> : null}
            Start
          </button>
        </div>
      </div>
    </Popover>
  );
}
