import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { closeHistory } from '@tiptap/pm/history';
import { Node, mergeAttributes } from '@tiptap/core';
import { NodeViewWrapper, ReactNodeViewRenderer, type NodeViewProps } from '@tiptap/react';
import { FileCode2, X } from 'lucide-react';
import { Link, useInRouterContext } from 'react-router-dom';
import { DEEP_LINK_KNOWN_SCHEMES, parseDeepLink } from '@zana-ai/zcc-desktop-contract';
import { contextReferenceFromEditorSelection, contextReferenceLocation, contextReferencePrompt, parseContextReference, parseEditorSelection, type ContextReference } from '@zana-ai/zcc-plugin-sdk/app';
import { openDeepLink } from '../../plugins/plugin-deep-links.js';
import './editor-selection-chip.css';

export function contextReferenceForNode(node: { attrs?: Record<string, unknown> }): ContextReference | null {
  const reference = parseContextReference(node.attrs?.reference);
  if (reference) return reference;
  const legacy = parseEditorSelection(node.attrs?.selection);
  return legacy ? contextReferenceFromEditorSelection(legacy) : null;
}

export function ContextReferenceBadge({ reference: selection, onRemove, onConvert, onUpdate }: {
  reference: ContextReference; onRemove?: () => void; onConvert?: () => void; onUpdate?: (reference: ContextReference) => void;
}) {
  const [open, setOpen] = useState(false);
  const [comment, setComment] = useState(selection.comment ?? '');
  const [sourceState, setSourceState] = useState<'ready' | 'opening' | 'unavailable'>('ready');
  const inRouter = useInRouterContext();
  const chip = useRef<HTMLButtonElement>(null);
  const preview = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<{ left: number; top?: number; bottom?: number; maxHeight?: number }>({ left: 8, bottom: 8 });
  useEffect(() => {
    if (!open) return;
    const dismiss = (event: PointerEvent) => {
      if (!preview.current?.contains(event.target as globalThis.Node) && !chip.current?.contains(event.target as globalThis.Node)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); setOpen(false); chip.current?.focus(); }
    };
    preview.current?.focus({ preventScroll: true });
    document.addEventListener('pointerdown', dismiss);
    document.addEventListener('keydown', escape, true);
    return () => { document.removeEventListener('pointerdown', dismiss); document.removeEventListener('keydown', escape, true); };
  }, [open]);
  const label = selection.label;
  const source = selection.source;
  const link = source?.kind === 'plugin' && source.path
    ? parseDeepLink(source.path, { acceptSchemes: DEEP_LINK_KNOWN_SCHEMES }) : null;
  const sourcePath = source?.kind === 'plugin' && link?.ok && link.link.pluginId === source.pluginId ? source.path : undefined;
  const location = sourcePath && source?.kind === 'plugin'
    ? contextReferenceLocation({ ...selection, source: { ...source, path: undefined } })
    : contextReferenceLocation(selection);
  const close = () => { setOpen(false); chip.current?.focus(); };
  return (
    <span className="editor-selection-node" contentEditable={false}>
      <span className="editor-selection-chip">
        <button ref={chip} type="button" className="editor-selection-label" title={location} aria-label={`Inspect ${label}`} aria-expanded={open}
          onClick={() => {
            const box = chip.current!.getBoundingClientRect();
            const above = box.top >= 180;
            setPosition({
              left: Math.max(8, Math.min(box.left, window.innerWidth - Math.min(480, window.innerWidth - 16) - 8)),
              ...(above ? { bottom: window.innerHeight - box.top + 8, maxHeight: box.top - 16 }
                : { top: box.bottom + 8, maxHeight: Math.max(80, window.innerHeight - box.bottom - 16) })
            });
            setSourceState('ready'); setComment(selection.comment ?? ''); setOpen(value => !value);
          }}>
          <FileCode2 size={13} aria-hidden /> <span>{label}{selection.comment ? ` · ${selection.comment}` : ''}</span>
        </button>
        {onRemove ? <button type="button" className="editor-selection-remove" aria-label={`Remove ${label}`} onClick={onRemove}><X size={12} aria-hidden /></button> : null}
      </span>
      {open && createPortal(
        <div ref={preview} tabIndex={-1} role="dialog" aria-label={`Copied selection: ${label}`} className="editor-selection-preview" style={position}>
          <div className="editor-selection-preview-heading"><strong>{label}</strong><button type="button" aria-label="Close selection preview" onClick={close}><X size={14} /></button></div>
          <div className="editor-selection-path">{location}</div>
          <pre tabIndex={0}>{selection.text}</pre>
          {onUpdate && (selection.source?.kind === 'thread' || selection.comment !== undefined) ? <label>Your change
            <textarea aria-label="Edit annotation comment" maxLength={4000} value={comment} onChange={event => setComment(event.target.value)} onKeyDown={event => {
              if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') { event.preventDefault(); onUpdate({ ...selection, comment: comment.trim() }); close(); }
            }} />
            <button type="button" aria-label="Save change" className="editor-selection-convert" onClick={() => { onUpdate({ ...selection, comment: comment.trim() }); close(); }}>Save change</button>
          </label> : selection.comment ? <p>{selection.comment}</p> : null}
          {selection.source?.kind === 'thread' && <div className="editor-selection-annotation-actions">{inRouter
            ? <Link to={`/threads/${encodeURIComponent(selection.source.threadId)}?message=${selection.source.sourceSeqEnd}`} onClick={close}>Show in thread</Link>
            : <a href={`/threads/${encodeURIComponent(selection.source.threadId)}?message=${selection.source.sourceSeqEnd}`}>Show in thread</a>}</div>}
          {sourcePath && <div className="editor-selection-annotation-actions">
            <button type="button" className="editor-selection-convert" disabled={sourceState === 'opening'}
              onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') event.stopPropagation(); }}
              onClick={async event => {
                event.stopPropagation();
                setSourceState('opening');
                const result = await openDeepLink(sourcePath);
                if (result.ok) setOpen(false);
                else setSourceState('unavailable');
              }}>Open source</button>
            {sourceState === 'unavailable' && <span role="status">This source is unavailable here.</span>}
          </div>}
          <small>Copied selection · includes edits at copy time</small>
          {onConvert ? <button type="button" className="editor-selection-convert" onClick={() => { setOpen(false); onConvert(); }}>Convert to text</button> : null}
        </div>, document.body
      )}
    </span>
  );
}

export function EditorSelectionView({ node, deleteNode, editor, getPos, updateAttributes }: NodeViewProps) {
  const reference = contextReferenceForNode(node);
  if (!reference) return null;
  return <NodeViewWrapper as="span" className="editor-selection-node" contentEditable={false}>
    <ContextReferenceBadge reference={reference}
      onUpdate={next => { editor.view.dispatch(closeHistory(editor.state.tr)); updateAttributes({ reference: next, selection: null }); editor.view.dispatch(closeHistory(editor.state.tr)); }}
      onRemove={() => { editor.view.dispatch(closeHistory(editor.state.tr)); deleteNode(); editor.commands.focus(); }}
      onConvert={() => {
        const pos = getPos();
        if (typeof pos !== 'number') return;
        const tr = closeHistory(editor.state.tr).replaceWith(pos, pos + node.nodeSize, editor.schema.text(reference.comment ? `${reference.text}\n\nUser comment:\n${reference.comment}` : reference.text));
        editor.view.dispatch(tr); editor.commands.focus();
      }} />
  </NodeViewWrapper>;
}

export const EditorSelectionExtension = Node.create({
  name: 'editorSelection',
  group: 'inline', inline: true, atom: true,
  addAttributes: () => ({ selection: { default: null, rendered: false }, reference: { default: null, rendered: false } }),
  // Validated clipboard snapshots and plugin drafts create these nodes; arbitrary HTML does not.
  parseHTML: () => [],
  renderHTML({ node, HTMLAttributes }) {
    const selection = contextReferenceForNode(node);
    return ['span', mergeAttributes(HTMLAttributes, { class: 'editor-selection-chip' }), selection ? selection.label : ''];
  },
  renderText({ node }) {
    const selection = contextReferenceForNode(node);
    return selection ? contextReferencePrompt(selection) : '';
  },
  addNodeView: () => ReactNodeViewRenderer(EditorSelectionView)
});
