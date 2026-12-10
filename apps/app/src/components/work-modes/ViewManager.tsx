import { useEffect, useId, useRef, useState } from 'react';
import { Ellipsis, Eye, EyeOff } from 'lucide-react';
import { isPersonalViewId } from '@zana-ai/zcc-domain';
import { DEFAULT_VIEW, profileRevision, type ViewProfile } from '../../lib/view-profiles.js';
import type { PluginWorkMode } from '../../lib/work-mode.js';

interface ViewManagerProps {
  profiles: readonly ViewProfile[];
  hiddenProfiles: ReadonlySet<string>;
  modes: readonly PluginWorkMode[];
  activeId: string;
  defaultId: string;
  onVisibilityChange(id: string, hidden: boolean): void;
  onSetDefault(id: string): void;
  onCustomize(id: string): void;
  onDuplicate(id: string): void;
  onDelete(id: string): void;
  onBrowse(): void;
  onClose(): void;
}

export function ViewManager({ profiles, hiddenProfiles, modes, activeId, defaultId, onVisibilityChange, onSetDefault,
  onCustomize, onDuplicate, onDelete, onBrowse, onClose }: ViewManagerProps) {
  const titleId = useId();
  const title = useRef<HTMLHeadingElement>(null);
  const actionsTrigger = useRef<HTMLButtonElement>(null);
  const [actionsId, setActionsId] = useState<string>();
  const [removal, setRemoval] = useState<{ id: string; revision: string | null }>();
  const [error, setError] = useState('');
  useEffect(() => {
    const opener = document.activeElement;
    title.current?.focus();
    return () => {
      if (opener instanceof HTMLElement && opener.isConnected && document.activeElement === document.body) opener.focus();
    };
  }, []);

  function update(action: () => void, message: string) {
    setError('');
    try { action(); }
    catch (error) { setError(error instanceof Error ? error.message : message); }
  }

  function dismissActions() {
    setRemoval(undefined);
    setActionsId(undefined);
    actionsTrigger.current?.focus();
  }

  return <section className="profile-editor" aria-labelledby={titleId} onKeyDown={event => {
    if (event.key !== 'Escape' || event.defaultPrevented) return;
    event.stopPropagation();
    if (actionsId) dismissActions();
    else onClose();
  }}>
    <header className="profile-editor-header">
      <h1 id={titleId} ref={title} tabIndex={-1}>Manage Views</h1>
      <div className="profile-editor-header-actions">
        <button className="btn" type="button" onClick={onBrowse}>Browse templates</button>
        <button className="btn" type="button" onClick={onClose}>Close</button>
      </div>
    </header>
    <div className="view-manager">
      <div className="profile-editor-form">
        <h2 className="view-manager-heading">All Views</h2>
        <p className="view-manager-description">Choose which Views appear in the switcher.</p>
        {error && <p role="alert">{error}</p>}
        <ul className="view-manager-list">
          {profiles.map(view => {
            const builtIn = view.id === DEFAULT_VIEW.id;
            const personal = isPersonalViewId(view.id);
            const source = builtIn ? 'Built-in' : personal ? 'Personal' : 'Plugin';
            const origin = personal ? (view.source ? 'Template copy' : undefined)
              : modes.find(mode => mode.key === view.id)?.panel.pluginId;
            const hidden = hiddenProfiles.has(view.id);
            const VisibilityIcon = hidden ? EyeOff : Eye;
            const expanded = actionsId === view.id;
            return <li key={view.id} className="view-manager-row">
              <div className="view-manager-name">
                <div className="view-manager-name-line">
                  <strong>{view.name}</strong>
                  <span className="view-manager-visibility" data-hidden={hidden} role="status">
                    <VisibilityIcon size={13} aria-hidden="true" />
                    {hidden ? 'Hidden' : 'Visible'}
                  </span>
                </div>
                <small>{[source, origin, view.id === activeId && 'Current', view.id === defaultId && 'Opens on startup'].filter(Boolean).join(' · ')}</small>
              </div>
              <div className="view-manager-actions">
                <button className="btn" type="button" aria-label={`Customize ${view.name} (${source})`} onClick={() => onCustomize(view.id)}>Customize</button>
                {!builtIn && <button className="btn" type="button" aria-label={`${hidden ? 'Show' : 'Hide'} ${view.name} (${source})`} onClick={() =>
                  update(() => onVisibilityChange(view.id, !hidden), 'Could not update View visibility.')}>{hidden ? 'Show' : 'Hide'}</button>}
                <button className="btn view-manager-more" type="button" aria-label={`More actions for ${view.name} (${source})`}
                  aria-expanded={expanded} ref={expanded ? actionsTrigger : undefined} onClick={() => {
                    setRemoval(undefined);
                    setActionsId(expanded ? undefined : view.id);
                  }}><Ellipsis size={16} aria-hidden="true" /></button>
              </div>
              {expanded && <div className="view-manager-row-options" role="group" aria-label={`Actions for ${view.name} (${source})`}>
                <button className="btn" type="button" onClick={() => onDuplicate(view.id)}>Duplicate</button>
                {view.id !== defaultId && <button className="btn" type="button" onClick={() => {
                  dismissActions();
                  update(() => onSetDefault(view.id), 'Could not change the startup View.');
                }}>Set as startup View</button>}
                {personal && <button className="btn danger" type="button" aria-label={`Delete ${view.name}`}
                  aria-expanded={removal?.id === view.id}
                  onClick={() => setRemoval(removal?.id === view.id ? undefined : { id: view.id, revision: profileRevision(view.id) })}>Delete</button>}
              </div>}
              {removal?.id === view.id && <div className="view-manager-confirm">
                <p>Delete {view.name}? Your threads and records will stay available.</p>
                <button className="btn danger" type="button" onClick={() => {
                  setRemoval(undefined);
                  if (profileRevision(view.id) !== removal.revision) {
                    setError('This View changed. Review it before deleting.');
                    title.current?.focus();
                    return;
                  }
                  setActionsId(undefined);
                  update(() => onDelete(view.id), 'The View could not be deleted.');
                  title.current?.focus();
                }}>Confirm delete</button>
                <button className="btn" type="button" onClick={() => {
                  setRemoval(undefined);
                  actionsTrigger.current?.focus();
                }}>Keep View</button>
              </div>}
            </li>;
          })}
        </ul>
      </div>
    </div>
  </section>;
}
