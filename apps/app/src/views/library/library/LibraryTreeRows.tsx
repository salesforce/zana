import type { CSSProperties } from 'react';
import { ChevronRight, ChevronDown } from 'lucide-react';
import { FileIcon, FolderIcon } from '@/components/FileIcon';
import { beginFsEntryDrag, consumeFsEntryDragClick, endFsEntryDrag } from '../../../lib/fs-entry-drag.js';

import type { LibraryDoc } from '@zana-ai/zcc-domain/product';
import type { LibraryTreeNode } from '../libraryTree.js';

interface LibraryTreeRowsProps {
  nodes: LibraryTreeNode[];
  depth: number;
  expanded: Set<string>;
  selectedRelPath: string | undefined;
  selectedProjectId: string | undefined;
  onToggle: (key: string) => void;
  onSelect: (doc: LibraryDoc) => void;
  onContext: (e: React.MouseEvent, node: LibraryTreeNode) => void;
}

/**
 * Recursive folder-tree rows over a {@link LibraryTreeNode} tree — shared by
 * the global cross-project `LibraryPanel` and the per-project `LibraryView`
 * so the two surfaces render identically and stay in lockstep as the model
 * evolves. Twin of `explorer/TreeList.tsx`, but keyed on scope+relPath rather
 * than an absolute `FsEntry` path.
 */
export function LibraryTreeRows({
  nodes,
  depth,
  expanded,
  selectedRelPath,
  selectedProjectId,
  onToggle,
  onSelect,
  onContext
}: LibraryTreeRowsProps) {
  return (
    <>
      {nodes.map((node) => {
        const isDir = node.kind === 'dir';
        const dragPath = isDir ? undefined : node.doc?.absPath;
        const isOpen = isDir && expanded.has(node.key);
        const indent = 6 + Math.min(depth, 6) * 12;
        const isActive =
          !isDir && node.relPath === selectedRelPath && node.projectId === selectedProjectId;
        return (
          <div key={node.key} className={node.isBucketRoot ? 'library-bucket' : undefined}>
            <button
              type="button"
              aria-expanded={isDir ? isOpen : undefined}
              aria-current={isActive ? 'true' : undefined}
              className={`tree-row ${isDir ? 'dir' : 'file'} ${isActive ? 'active' : ''}`}
              style={{ paddingLeft: indent }}
              draggable={!!dragPath}
              onDragStart={dragPath ? (event) => beginFsEntryDrag(event.dataTransfer, { path: dragPath, kind: 'file' }) : undefined}
              onDragEnd={dragPath ? endFsEntryDrag : undefined}
              onClick={() => {
                if (isDir) onToggle(node.key);
                else if (node.doc && !consumeFsEntryDragClick()) onSelect(node.doc);
              }}
              onContextMenu={(e) => onContext(e, node)}
              title={isDir ? node.name : node.doc?.summary ? `${node.name} — ${node.doc.summary}` : node.name}
            >
              <span className={`tree-chevron ${isDir ? '' : 'empty'}`}>
                {isDir && (isOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />)}
              </span>
              <span className="tree-icon">
                {isDir ? <FolderIcon open={isOpen} size={15} /> : <FileIcon name={node.name} size={14} />}
              </span>
              <span className="tree-name">{node.name}</span>
              {isDir && typeof node.count === 'number' && (
                <span className="library-tree-count">{node.count}</span>
              )}
            </button>
            {isDir && isOpen && node.children && node.children.length > 0 && (
              <div className={depth < 6 ? 'library-branch' : undefined} style={{ '--guide': `${indent + 6}px` } as CSSProperties}>
                <LibraryTreeRows
                  nodes={node.children}
                  depth={depth + 1}
                  expanded={expanded}
                  selectedRelPath={selectedRelPath}
                  selectedProjectId={selectedProjectId}
                  onToggle={onToggle}
                  onSelect={onSelect}
                  onContext={onContext}
                />
              </div>
            )}
          </div>
        );
      })}
    </>
  );
}
