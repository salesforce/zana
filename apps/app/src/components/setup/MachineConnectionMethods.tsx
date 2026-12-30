import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { ArrowLeft, ChevronRight, Cloud, Copy, Terminal } from 'lucide-react';
import { listSettingsSections, subscribePluginSlots } from '../../plugins/plugin-slots.js';
import { PluginSlotBoundary } from '../../plugins/PluginSlotBoundary.js';
import { useHosts } from '../../hooks/useHosts.js';
import { groupProjectsByMachine } from '../../lib/machine-projects.js';
import { useSetupNavigation } from './useSetupNavigation.js';
import { useSetupPage } from './SetupFrame.js';
import { hasDesktopBridge } from '../../lib/app-surface.js';

type NativeMethod = 'ssh' | 'command';
type Section = ReturnType<typeof listSettingsSections>[number];
const keyFor = (section: Section) => section.pluginId + '/' + section.id;

function Provider({ section }: { section: Section }) {
  const hosts = useHosts();
  const open = useSetupNavigation();
  const page = useSetupPage();
  const Component = section.component;
  return (
    <PluginSlotBoundary pluginId={section.pluginId} generation={section.generation}>
      <Component
        pluginId={section.pluginId}
        machineSetup={{
          active: Boolean(page?.active),
          lookup: (id: string) => {
            const group = groupProjectsByMachine([], hosts).find(row => !row.primary && row.hostId === id);
            if (!group?.host) return undefined;
            const connected = group.host.status === 'connected';
            return {
              connected,
              addProject: () => {
                if (connected && page?.active) open({ kind: 'project', group, mode: 'open' });
              }
            };
          }
        }}
      />
    </PluginSlotBoundary>
  );
}

/** The native form (including join-code issuance) mounts only after a method is chosen. */
export function MachineConnectionMethods({ renderNative }: {
  renderNative: (method?: NativeMethod, back?: () => void) => ReactNode;
}) {
  const sections = useSyncExternalStore(subscribePluginSlots, listSettingsSections, listSettingsSections);
  const providers = sections.filter(s => s.experimental_machineSetup && s.title);
  const [choice, choose] = useState('');
  const selected = providers.find(s => keyFor(s) === choice);
  const last = useRef('');
  const chooser = useRef<HTMLDivElement>(null);
  const back = () => { last.current = choice; choose(''); };
  useEffect(() => {
    if (!choice && last.current) {
      const button = Array.from(chooser.current?.querySelectorAll('button') ?? []).find(b => b.value === last.current);
      button?.focus();
      last.current = '';
    }
  }, [choice]);
  if (choice === 'ssh' || choice === 'command') return <>{renderNative(choice, back)}</>;
  if (choice && !selected) return (
    <section className="setup-form">
      <p role="status">This connection provider is no longer available.</p>
      <button type="button" className="settings-btn" onClick={back}>Choose another method</button>
    </section>
  );
  if (selected) return (
    <section className="setup-form setup-provider">
      <button type="button" className="setup-method-back" onClick={back} autoFocus><ArrowLeft size={14} />Connect a machine</button>
      <Provider key={keyFor(selected) + ':' + selected.generation} section={selected} />
    </section>
  );
  if (!providers.length) return <>{renderNative()}</>;
  const option = (value: string, title: string, description: string, icon: ReactNode) => (
    <button key={value} type="button" value={value} onClick={() => choose(value)}>
      <span className="setup-method-icon">{icon}</span>
      <span><strong>{title}</strong><small>{description}</small></span>
      <ChevronRight size={16} />
    </button>
  );
  return (
    <section className="setup-form">
      <header className="setup-form-heading"><h1>Connect a machine</h1></header>
      <div className="setup-methods" ref={chooser} role="group" aria-label="Connection methods">
        {providers.map(s => option(keyFor(s), s.title!, s.description ?? 'Connect a workspace', <Cloud size={19} />))}
        {hasDesktopBridge() && option('ssh', 'SSH', 'Use a configured SSH host', <Terminal size={19} />)}
        {option('command', 'Installer command', 'Run a setup command on the other machine', <Copy size={18} />)}
      </div>
    </section>
  );
}
