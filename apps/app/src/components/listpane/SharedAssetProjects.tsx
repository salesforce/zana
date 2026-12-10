import { useState } from 'react';
import { ChevronRight, Files, Folder, Plus, Users } from 'lucide-react';
import type { AssetProject } from '@zana-ai/zcc-desktop-contract';
import { useLocation } from 'react-router-dom';
import { assetsPath } from '../../lib/project-assets.js';

export function AssetsChild({ project, open }: { project: AssetProject; open(id: string): void }) {
  const { pathname } = useLocation();
  return (
    <button
      type="button"
      className="shared-assets-child"
      aria-label={'Assets in ' + project.name}
      aria-current={pathname === assetsPath(project.id) ? 'page' : undefined}
      onClick={() => open(project.id)}
    >
      <Files size={13} />
      Assets
    </button>
  );
}

export function SharedAssetProjects({
  projects,
  create,
  open,
  filter
}: {
  projects: AssetProject[];
  filter: string;
  create(): void;
  open(id: string): void;
}) {
  const [collapsed, setCollapsed] = useState(false);
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set());
  const rows = projects.filter((p) => p.name.toLowerCase().includes(filter.trim().toLowerCase()));
  if (filter.trim() && !rows.length) return null;
  return (
    <section aria-label="Shared with me" className="project-rail-group machine-project-group">
      <div className="machine-project-heading">
        <button
          type="button"
          className="machine-project-name"
          aria-expanded={!collapsed}
          onClick={() => setCollapsed((wasCollapsed) => !wasCollapsed)}
        >
          <ChevronRight size={13} className="machine-project-chevron" aria-hidden="true" />
          <Users size={14} />
          <span>Shared with me</span>
          <small>{rows.length}</small>
        </button>
        <button
          type="button"
          className="icon-btn"
          aria-label="New shared project"
          title="New shared project"
          onClick={create}
        >
          <Plus size={14} />
        </button>
      </div>
      {!collapsed &&
        rows.map((project) => (
          <div key={project.id} className="machine-project-children">
            <button
              className="shared-assets-child"
              type="button"
              aria-expanded={!closed.has(project.id)}
              onClick={() => {
                const next = new Set(closed);
                if (next.has(project.id)) next.delete(project.id);
                else next.add(project.id);
                setClosed(next);
              }}
            >
              <ChevronRight
                size={12}
                style={{ transform: closed.has(project.id) ? undefined : 'rotate(90deg)' }}
              />
              <Folder size={14} />
              {project.name}
            </button>
            {!closed.has(project.id) && (
              <div className="project-terminals">
                <AssetsChild project={project} open={open} />
              </div>
            )}
          </div>
        ))}
    </section>
  );
}
