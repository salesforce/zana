import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { ChevronRight, Cloud, FolderPlus, Server, Terminal, X } from 'lucide-react';
import { useData } from '../store.js';
import { useHosts } from '../hooks/useHosts.js';
import { hasDesktopBridge } from '../lib/app-surface.js';
import { getPluginViewTarget } from '../lib/pluginViewSurface.js';
import { isScopedWindow } from '../lib/windowScope.js';
import { groupProjectsByMachine } from '../lib/machine-projects.js';
import { product } from '../lib/product-client.js';
import { AddMachineDialog } from '../views/settings/AddMachineDialog.js';
import { sshHostOptionsFromProjects } from '../views/settings/machine-pairing.js';
import { AddMachineProjectDialog } from '../components/AddMachineProjectDialog.js';
import { SetupPageContext } from '../components/setup/SetupFrame.js';
import { PluginSlotBoundary } from './PluginSlotBoundary.js';
import { listSettingsSections, subscribePluginSlots } from './plugin-slots.js';
import './machine-setup.css';

type Provider = { kind: 'provider'; pluginId: string; id: string; title: string };
type Choice = Provider | { kind: 'ssh' | 'command' } | { kind: 'project' } | { kind: 'methods'; content: ReactNode };

export function MachineReconnect({ target, hosts, close, ssh }: {
  target: { hostId: string; name: string };
  hosts: ReturnType<typeof useHosts>;
  close(): void;
  ssh: ReactNode;
}) {
  const sections = useSyncExternalStore(subscribePluginSlots, listSettingsSections, listSettingsSections);
  const providers = useMemo(() => sections.flatMap<Provider>(s => s.experimental_machineSetup === true && s.title
    ? [{ kind: 'provider', pluginId: s.pluginId, id: s.id, title: s.title }] : []), [sections]);
  const restricted = isScopedWindow() || getPluginViewTarget();
  // A display name is only a navigation hint. The provider verifies the
  // enrollment and the user explicitly chooses Reconnect there.
  const matches = providers.filter(p => target.name.startsWith(p.title + ' · '));
  const match = !restricted && matches.length === 1 ? matches[0] : undefined;
  const [choice, choose] = useState<Provider | 'methods' | 'ssh' | undefined>(() =>
    !providers.length && !target.name.includes(' · ') && hasDesktopBridge() ? 'ssh' : match);
  // Plugin slots can arrive after the roster on cold start. Once a panel
  // opens or the user chooses another method, never silently retarget it.
  useEffect(() => {
    if (!choice && match) choose(match);
  }, [choice, match]);
  const host = hosts.find(h => h.id === target.hostId && !h.isPrimary);
  useEffect(() => {
    if (!host || host.status === 'connected') close();
  }, [host, close]);
  if (!host || host.status === 'connected') return null;
  if (choice === 'ssh') return <>{ssh}</>;
  const methods = <div className="machine-setup-list" role="group" aria-label="Connection methods">
    {restricted ? <p>Open the main window to reconnect with a provider.</p> :
      providers.length ? providers.map(p =>
        <button type="button" key={p.pluginId + '/' + p.id} onClick={() => choose(p)}>
          <Cloud size={16} /><span>{p.title}</span>
          <small>{providers.some(other => other !== p && other.title === p.title) ? p.pluginId : 'Reconnect'}</small>
          <ChevronRight size={15} />
        </button>) : <p role="status">Enable the machine’s connection provider in Settings → Plugins.</p>}
    {hasDesktopBridge() && <button type="button" onClick={() => choose('ssh')}>
      <Terminal size={16} /><span>SSH</span><small>Choose an SSH host</small><ChevronRight size={15} />
    </button>}
  </div>;
  return <SetupDialog choice={!choice || choice === 'methods' ? { kind: 'methods', content: methods } : choice}
    hosts={hosts} close={close} reconnect={{ name: target.name, back: () => choose('methods') }} />;
}

function NativeSetup({ ssh, close }: { ssh: boolean; close(): void }) {
  const projects = useData(s => s.projects);
  const [url, setUrl] = useState<string | null>();
  useEffect(() => {
    let active = true;
    product.config.get().then(c => { if (active) setUrl(c.publicAppUrl ?? null); }, () => { if (active) setUrl(null); });
    return () => { active = false; };
  }, []);
  return url === undefined ? <p role="status">Loading connection settings…</p> :
    <AddMachineDialog open initialMethod={ssh ? 'ssh' : 'command'} publicAppUrl={url}
      sshHosts={sshHostOptionsFromProjects(projects)} onClose={close} />;
}

function SetupDialog({ choice, close, hosts, reconnect }: {
  choice: Choice; close(): void; hosts: ReturnType<typeof useHosts>;
  reconnect?: { name: string; back(): void };
}) {
  const sections = useSyncExternalStore(subscribePluginSlots, listSettingsSections, listSettingsSections);
  const groups = groupProjectsByMachine([], hosts).filter(g => !g.primary && g.host?.status === 'connected');
  const [project, setProject] = useState<string | null>(choice.kind === 'project' ? '' : null);
  const [busy, setBusy] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);
  useEffect(() => {
    if (project !== null || reconnect) panel.current?.focus();
  }, [project, choice.kind]);
  const section = choice.kind === 'provider' ? sections.find(s =>
    s.experimental_machineSetup && s.pluginId === choice.pluginId && s.id === choice.id) : undefined;
  const Component = section?.component;
  const group = groups.find(g => g.hostId === project);
  const title = project !== null ? 'Add a Project' : reconnect ? `Reconnect ${reconnect.name}` :
    choice.kind === 'provider' ? choice.title : 'Add a machine';
  const back = () => setProject(choice.kind === 'project' ? '' : null);
  // Native top layer also works over an existing New bot dialog. Keep provider
  // forms and their events outside the caller's form, including React bubbling.
  return createPortal(
    <dialog ref={dialog} className="machine-setup-dialog" aria-label={title} data-mode={project !== null ? 'project' : choice.kind}
      onCancel={event => { event.preventDefault(); event.stopPropagation(); if (!busy) close(); }}
      onSubmit={event => event.stopPropagation()} onKeyDown={event => event.stopPropagation()}>
      <header><strong>{!reconnect && project === null && choice.kind === 'provider' ? 'Connect a machine' : title}</strong>
        <button type="button" className="icon-btn" aria-label="Close setup" disabled={busy} onClick={close}><X size={16} /></button>
      </header>
      <div ref={panel} tabIndex={-1} className="machine-setup-body">
        <SetupPageContext.Provider value={{ active: true, setBusy }}>
          {project !== null ? project === '' ? <div className="machine-setup-list">
            <p>Choose the connected machine where the Project lives.</p>
            {groups.map(g => <button type="button" key={g.id} onClick={() => setProject(g.hostId!)}>
              <Server size={16} /><span>{g.name}</span><ChevronRight size={15} /></button>)}
            {!groups.length && <p role="status">Connect a machine first.</p>}
          </div> : group ? <AddMachineProjectDialog key={group.id} group={group} onClose={back} onAdded={close} />
            : <p role="alert">This machine disconnected. Reconnect it before adding a Project.</p>
          : choice.kind === 'methods' ? choice.content
          : choice.kind !== 'provider' ? <NativeSetup ssh={choice.kind === 'ssh'} close={close} />
          : section && Component ? <PluginSlotBoundary key={section.generation} pluginId={section.pluginId} generation={section.generation}>
            <Component pluginId={section.pluginId} machineSetup={{ active: true, lookup(id) {
              const host = hosts.find(h => !h.isPrimary && h.id === id);
              if (!host) return undefined;
              return { connected: host.status === 'connected', addProject() {
                if (host.status === 'connected') setProject(id);
              } };
            } }} />
          </PluginSlotBoundary> : <p role="alert">This connection provider is no longer available.</p>}
        </SetupPageContext.Provider>
      </div>
      <footer>
        {project !== null && (project || choice.kind !== 'project') &&
          <button type="button" className="settings-btn" disabled={busy} onClick={back}>Back</button>}
        {project === null && reconnect && choice.kind === 'provider' &&
          <button type="button" className="settings-btn" disabled={busy} onClick={reconnect.back}>Other connection methods</button>}
        {project === null && !reconnect && groups.length > 0 &&
          <button type="button" className="settings-btn" disabled={busy} onClick={() => setProject('')}>Add Project</button>}
        <button type="button" className="settings-btn settings-btn--primary" disabled={busy} onClick={close}>Done</button>
      </footer>
    </dialog>, document.body);
}

export default function MachineSetup({ onClose }: { onClose(): void }) {
  if (isScopedWindow() || getPluginViewTarget()) return <p>Open the main window to connect a machine.</p>;
  return <ConnectionMethods onClose={onClose} />;
}

function ConnectionMethods({ onClose }: { onClose(): void }) {
  const hosts = useHosts();
  const sections = useSyncExternalStore(subscribePluginSlots, listSettingsSections, listSettingsSections);
  const [choice, setChoice] = useState<Choice>();
  const ssh = hasDesktopBridge();
  return <div className="machine-setup-list" role="group" aria-label="Connection methods">
    {sections.filter(s => s.experimental_machineSetup && s.title).map(s =>
      <button type="button" key={s.pluginId + '/' + s.id} aria-haspopup="dialog"
        onClick={() => setChoice({ kind: 'provider', pluginId: s.pluginId, id: s.id, title: s.title! })}>
        <Cloud size={16} /><span>{s.title}</span><small>{s.experimental_machineSetup === 'configure' ? 'Configure' : 'Connect / Reconnect'}</small>
        <ChevronRight size={15} />
      </button>)}
    <button type="button" aria-haspopup="dialog" onClick={() => setChoice({ kind: ssh ? 'ssh' : 'command' })}>
      <Terminal size={16} /><span>{ssh ? 'SSH machine' : 'Installer command'}</span><small>Add machine</small><ChevronRight size={15} />
    </button>
    {hosts.some(h => !h.isPrimary && h.status === 'connected') && <button type="button" aria-haspopup="dialog" onClick={() => setChoice({ kind: 'project' })}>
      <FolderPlus size={16} /><span>Connected machine</span><small>Add Project</small><ChevronRight size={15} />
    </button>}
    {choice && <SetupDialog choice={choice} hosts={hosts} close={() => { setChoice(undefined); onClose(); }} />}
  </div>;
}
