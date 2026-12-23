import { useState, type Ref } from 'react';
import { ArrowLeft, AtSign, BotMessageSquare, ChevronDown, ExternalLink, FileText, PanelLeftClose, PanelLeftOpen, Trash2 } from 'lucide-react';
import type { LibraryDoc } from '@zana-ai/zcc-domain/product';
import { fileManagerName } from '../../../lib/file-manager.js';

interface LibraryDocumentHeaderProps {
  doc: LibraryDoc;
  listButton: {
    ref: Ref<HTMLButtonElement>;
    listId: string;
    compact: boolean;
    listHidden: boolean;
    onClick: () => void;
  };
  onChat?: () => void;
  onCopy: () => void;
  onReveal?: () => void;
  onDelete?: () => void;
  deleteDisabled?: boolean;
}

export function LibraryDocumentHeader({
  doc, listButton, onChat, onCopy, onReveal, onDelete, deleteDisabled
}: LibraryDocumentHeaderProps) {
  const [expanded, setExpanded] = useState(false);
  const filename = doc.relPath.split('/').pop() || doc.title;
  const { compact, listHidden } = listButton;
  const listLabel = compact ? 'Back to documents' : listHidden ? 'Show document list' : 'Hide document list';
  const ListIcon = compact ? ArrowLeft : listHidden ? PanelLeftOpen : PanelLeftClose;
  return (
    <>
      <div className="explorer-viewer-header">
        <button ref={listButton.ref} type="button" className="library-list-button" onClick={listButton.onClick}
          title={listLabel} aria-label={listLabel} aria-controls={listButton.listId}
          aria-expanded={compact ? undefined : !listHidden}>
          <ListIcon size={18} aria-hidden="true" />
        </button>
        <button type="button" className="library-document-identity" aria-expanded={expanded}
          aria-label={`Document details: ${filename}`} title={`${doc.title} · ${doc.relPath}`}
          onClick={() => setExpanded(!expanded)}>
          {!compact && <FileText size={16} aria-hidden="true" />}
          <span>{filename}</span>
          <ChevronDown size={14} aria-hidden="true" />
        </button>
        <div className="explorer-viewer-actions">
          <button type="button" onClick={onChat} disabled={!onChat}
            title="Start a chat with this document" aria-label="Spawn a new chat seeded with this document">
            <BotMessageSquare size={16} />
          </button>
          <button type="button" onClick={onCopy} title="Copy reference (@path)" aria-label="Copy reference">
            <AtSign size={16} />
          </button>
          {onReveal && (
            <button type="button" onClick={onReveal} title={`Reveal in ${fileManagerName()}`}>
              <ExternalLink size={16} />
            </button>
          )}
          {onDelete && (
            <button type="button" onClick={onDelete} title="Delete" disabled={deleteDisabled}>
              <Trash2 size={16} />
            </button>
          )}
        </div>
      </div>
      {expanded && (
        <div className="library-document-details">
          <strong>{doc.title}</strong>
          <div>{doc.scope === 'project' ? doc.projectName ?? 'Project' : 'Global'} / {doc.relPath}</div>
          {doc.source && <div>Source: {doc.source.kind}{doc.source.sessionId && ` · ${doc.source.sessionId.slice(0, 7)}`}</div>}
          {doc.tags?.length ? (
            <div className="library-viewer-tags">
              {doc.tags.map(tag => <span key={tag} className="library-tag-chip">{tag}</span>)}
            </div>
          ) : null}
        </div>
      )}
    </>
  );
}
