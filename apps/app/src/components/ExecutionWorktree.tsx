import { useId, useRef, useState } from 'react';
import { ArrowUp, Bot, ChevronRight, ChevronUp, GitBranch, MessageSquarePlus, Paperclip } from 'lucide-react';
import type { ExecutionBoardProjection } from '@zana-ai/zcc-domain/product';
import { appendAttachmentContext, mergeAttachmentPaths } from '../lib/attachments.js';
import { product } from '../lib/product-client.js';
import { platformShortcut } from '../lib/platformShortcut.js';
import { droppedPathsFromDataTransfer, droppedPathsFromAbsolutePaths, isComposerPathDrag } from './composer/composer-file-drop.js';
import { Modal } from './Modal.js';
import { AttachmentPills } from './ui/AttachmentPills.js';
import { AutoGrowTextarea, CommandComposer, ComposerIconButton, ComposerToolbar, type AutoGrowTextareaHandle } from './ui/CommandComposer.js';
import { PopoverPicklist } from './ui/PopoverPicklist.js';

type Action = 'instruct' | 'leave' | 'delete' | 'force-delete';
type Dialog = 'manage' | 'blocked' | Exclude<Action, 'instruct'>;
const titles = {
  manage: 'Worktree details', leave: 'Finish managing this worktree?', delete: 'Delete worktree?',
  blocked: 'Worktree wasn’t deleted', 'force-delete': 'Permanently discard work?'
};

interface Props {
  tree: NonNullable<ExecutionBoardProjection['retainedWorktree']>;
  roster: { id: string; name?: string }[];
  busy: boolean;
  onAction: (action: Action, instruction?: string, personaId?: string) =>
    Promise<{ ok: boolean; code?: string; message?: string } | undefined>;
}

export function ExecutionWorktree({ tree, roster, busy, onAction }: Props) {
  const [expanded, setExpanded] = useState(false);
  const [draft, setDraft] = useState('');
  const [attachments, setAttachments] = useState<string[]>([]);
  const [dropOver, setDropOver] = useState(false);
  const [picking, setPicking] = useState(false);
  const [attachmentError, setAttachmentError] = useState<string>();
  const input = useRef<AutoGrowTextareaHandle>(null);
  const [persona, setPersona] = useState('');
  const [dialog, setDialog] = useState<Dialog>();
  const [error, setError] = useState<string>();
  const [acknowledged, setAcknowledged] = useState(false);
  const heading = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const left = tree.disposition === 'left';
  const available = !left && !tree.followUpActive;
  const target = tree.targetKind === 'project-root' ? 'Project checkout' : 'worktree';
  const selectedMissing = !!persona && !roster.some(p => p.id === persona);
  const hasDraft = !!draft.trim() || attachments.length > 0;
  const canSubmit = available && !!draft.trim() && !busy && !picking && !selectedMissing;
  const attach = (paths: string[]) => {
    // The follow-up runs in a separate checkout. Keep the original file locations.
    const valid = paths.filter(path => !/[\r\n]/u.test(path));
    setAttachmentError(valid.length < paths.length || !valid.length ? 'Some files could not be attached. Try choosing them with the paperclip.' : undefined);
    setAttachments(current => mergeAttachmentPaths(current, valid));
    input.current?.focus();
  };
  const pickFiles = async () => {
    setPicking(true);
    try {
      const paths = await product.fs.pickFiles();
      if (paths.length) attach(droppedPathsFromAbsolutePaths(paths).map(row => row.path));
    } catch {
      setAttachmentError('Could not open the file picker. Try dropping files here.');
    } finally {
      setPicking(false);
    }
  };
  const collapse = () => {
    setDropOver(false);
    setAttachmentError(undefined);
    setExpanded(false);
    requestAnimationFrame(() => trigger.current?.focus());
  };
  const unknownStatus = 'Action status unknown. Check the worktree before trying again.';
  const runAction = async (...args: Parameters<Props['onAction']>) => {
    try {
      return await onAction(...args);
    } catch {
      return undefined;
    }
  };
  const submit = async () => {
    if (!canSubmit) return;
    setError(undefined);
    const result = await runAction('instruct', appendAttachmentContext(draft.trim(), attachments), persona || undefined);
    if (!result) setError(unknownStatus);
    if (result?.ok) {
      setDraft('');
      setAttachments([]);
      collapse();
    }
  };
  const changeDialog = (next?: Dialog) => {
    setDialog(next);
    setError(undefined);
    setAcknowledged(false);
  };
  const confirm = async (action: Exclude<Action, 'instruct'>) => {
    if (!available || busy || (action === 'force-delete' && !acknowledged)) return;
    const result = await runAction(action);
    if (result?.ok) return changeDialog();
    changeDialog(action === 'delete' && result?.code === 'WORKTREE_HAS_WORK' ? 'blocked' : 'manage');
    setError(result?.message ?? unknownStatus);
  };

  return <section className="execution-worktree" aria-label="Retained Squad worktree">
    {available && <>
      <div className="execution-follow-up-heading">
        <div>
          <h4 id={heading}>{expanded ? 'Follow up' : hasDraft ? 'Unsent follow-up' : 'Continue this work'}</h4>
          <p>Start a new agent in this run’s {target}.</p>
        </div>
        {expanded
          ? <button className="icon-btn" type="button" aria-label="Collapse composer" onClick={collapse} disabled={busy}><ChevronUp size={16} /></button>
          : <button className="btn primary" type="button" ref={trigger} onClick={() => setExpanded(true)} disabled={busy}>
            <MessageSquarePlus size={15} />{hasDraft ? 'Resume draft' : 'Follow up'}
          </button>}
      </div>
      {expanded && <CommandComposer labelledBy={heading} className={dropOver ? 'is-drop-over' : ''}
        onDragOver={event => {
          if (busy || !isComposerPathDrag(event.dataTransfer.types)) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = 'copy';
          setDropOver(true);
        }}
        onDragLeave={event => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropOver(false);
        }}
        onDrop={event => {
          setDropOver(false);
          const data = event.dataTransfer;
          if (!isComposerPathDrag(data.types)) return;
          event.preventDefault();
          if (busy) return;
          attach(droppedPathsFromDataTransfer({
            types: data.types, files: Array.from(data.files), items: data.items,
            getData: type => data.getData(type), pathForFile: file => product.files.pathForFile(file)
          }).map(row => row.path));
        }}>
        <AttachmentPills paths={attachments} disabled={busy} onRemove={path => setAttachments(current => current.filter(item => item !== path))} />
        <AutoGrowTextarea ref={input} autoFocus aria-label="Follow-up agent instruction" placeholder="Describe the next task. Drop files here to attach."
          value={draft} disabled={busy} onChange={event => setDraft(event.target.value)}
          onKeyDown={event => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === 'Escape') { event.stopPropagation(); collapse(); }
            if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
              event.preventDefault();
              void submit();
            }
          }} />
        <ComposerToolbar>
          <ComposerIconButton aria-label="Attach files" title="Attach files" disabled={busy || picking} onClick={() => void pickFiles()}>
            <Paperclip size={16} />
          </ComposerIconButton>
          {roster.length || selectedMissing ? <PopoverPicklist ariaLabel="Follow-up persona" value={persona}
            disabled={busy} searchable={roster.length > 8} onChange={setPersona}
            triggerIcon={<Bot size={15} />} className="execution-follow-up-persona"
            placeholder="Choose a persona" options={[
              { value: '', label: 'Squad coordinator' },
              ...roster.map(p => ({ value: p.id, label: p.name ?? p.id }))
            ]} /> : <span>Squad coordinator</span>}
          <span className="execution-follow-up-shortcut">{platformShortcut('⌘↵')}</span>
          <button className="btn primary" type="button" onClick={() => void submit()} disabled={!canSubmit}>
            Start agent <ArrowUp size={15} />
          </button>
        </ComposerToolbar>
        {!dialog && error && <p role="alert">{error}</p>}
        {attachmentError && <p role="alert">{attachmentError}</p>}
        {selectedMissing && <p role="alert">This persona is no longer on the Squad. Choose another persona.</p>}
      </CommandComposer>}
    </>}
    {tree.followUpActive && <p role="status">A follow-up agent is using this {target}. Cleanup is paused until it exits.</p>}
    {left && <p role="status">Files kept on disk. Follow-up from this run has ended.</p>}
    <div className="execution-worktree-row">
      <GitBranch size={17} />
      <div>
        <strong>{tree.targetKind === 'project-root' ? 'Project checkout' : tree.followUpActive ? 'Worktree in use' : left ? 'Worktree kept' : 'Worktree retained'}</strong>
        <small title={tree.branch}>{tree.branch}</small>
      </div>
      <button type="button" className="execution-run-link" disabled={busy} onClick={() => changeDialog('manage')}>
        {available ? 'Manage' : 'Details'} <ChevronRight size={14} />
      </button>
    </div>
    {dialog && <Modal title={titles[dialog]} onClose={() => { if (!busy) changeDialog(); }}
      className="execution-worktree-modal" hideClose={busy} footer={<>
        <button type="button" className="btn" disabled={busy} onClick={() => changeDialog()}>{dialog === 'manage' ? 'Done' : 'Cancel'}</button>
        {available && dialog === 'leave' && <button type="button" className="btn primary" disabled={busy} onClick={() => void confirm('leave')}>Keep and finish</button>}
        {available && dialog === 'delete' && <button type="button" className="btn danger" disabled={busy} onClick={() => void confirm('delete')}>Delete worktree</button>}
        {available && dialog === 'blocked' && <button type="button" className="btn" disabled={busy} onClick={() => changeDialog('force-delete')}>Force delete…</button>}
        {available && dialog === 'force-delete' && <button type="button" className="btn danger" disabled={busy || !acknowledged} onClick={() => void confirm('force-delete')}>Force delete worktree</button>}
      </>}>
      <strong>{tree.branch}</strong>
      <code>{tree.path}</code>
      {error && <p role="alert">{error}</p>}
      {available && dialog === 'manage' && <>
        <p>Keep the files on disk and end follow-up and worktree management from this run.</p>
        <button type="button" className="btn" disabled={busy} onClick={() => changeDialog('leave')}>Keep and finish…</button>
        {tree.ownership !== 'user' && <>
          <p>Deletion stops if the worktree has uncommitted changes or unmerged commits.</p>
          <button type="button" className="execution-run-link execution-delete-link" disabled={busy} onClick={() => changeDialog('delete')}>Delete worktree…</button>
        </>}
      </>}
      {dialog === 'leave' && <p>Your files stay on disk. You won’t be able to start a follow-up or manage this checkout from this run.</p>}
      {dialog === 'delete' && <p>Delete this worktree permanently? Zana will stop if it finds uncommitted changes or unmerged commits. This cannot be undone.</p>}
      {dialog === 'force-delete' && <>
        <p>Uncommitted changes and unmerged commits will be lost. This cannot be undone.</p>
        <label><input type="checkbox" checked={acknowledged} onChange={event => setAcknowledged(event.target.checked)} /> I understand that this work will be lost.</label>
      </>}
      {hasDraft && dialog !== 'manage' && dialog !== 'blocked' && <p>This will also discard your unsent follow-up.</p>}
    </Modal>}
  </section>;
}
