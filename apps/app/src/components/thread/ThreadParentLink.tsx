import { CornerUpLeft } from 'lucide-react';
import { Link, useNavigate } from 'react-router-dom';
import { useShallow } from 'zustand/react/shallow';
import { inspectRouteProjectId, inspectThread } from '../../lib/inspect-session.js';
import { getThreadRoutePath } from '../../lib/route-paths.js';
import { useUi } from '../../store.js';
import { useThreads, type ThreadLaunchParent } from '../../thread-store.js';
import './thread-parent-link.css';

export function ThreadParentLink({ parent, inCard = false, inModal = false }: {
  parent: ThreadLaunchParent;
  inCard?: boolean;
  inModal?: boolean;
}) {
  const navigate = useNavigate();
  const [projectId, parentTitle] = useThreads(useShallow(({ threads }) => {
    const current = threads.find((thread) => thread.id === parent.id) ?? parent;
    return [current.projectId, current.title] as const;
  }));
  const title = parentTitle?.trim() || 'Untitled thread';
  return (
    <Link
      className={inCard ? 'thread-parent-link thread-parent-link--card' : 'thread-parent-link'}
      to={getThreadRoutePath(parent.id, inspectRouteProjectId(projectId))}
      title={`Parent: ${title}`}
      draggable={false}
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => {
        if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        if (inCard) {
          event.preventDefault();
          inspectThread(parent.id, projectId, navigate);
        } else if (inModal) {
          useUi.getState().closeThreadModal();
        }
      }}
    >
      <CornerUpLeft size={12} aria-hidden="true" />
      <span>Parent: {title}</span>
    </Link>
  );
}
