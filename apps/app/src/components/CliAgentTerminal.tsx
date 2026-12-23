import { useCallback, useEffect, useState, useSyncExternalStore, type ComponentProps } from 'react';
import { isAgentProfile } from '@zana-ai/zcc-domain/launch-provider';
import type { PluginCliAgentTerminalRegistration } from '@zana-ai/zcc-plugin-sdk';
import { markActiveTerminal, releaseActiveTerminal } from '../lib/findRegistry.js';
import { isListedAgent } from '../lib/agent-tab-status.js';
import { PluginSlotBoundary } from '../plugins/PluginSlotBoundary.js';
import { getCliAgentTerminal, subscribePluginSlots } from '../plugins/plugin-slots.js';
import { TerminalView } from './DeferredTerminalView.js';

type TerminalProps = ComponentProps<typeof TerminalView>;
type ProviderProps = TerminalProps & { provider: PluginCliAgentTerminalRegistration };

export function CliAgentTerminal(props: TerminalProps) {
  const provider = useSyncExternalStore(subscribePluginSlots, getCliAgentTerminal, getCliAgentTerminal);
  const { session } = props;
  if (
    !provider || !isAgentProfile(session.profile) || !isListedAgent(session)
    || session.status !== 'running' || session.headless || session.remembered
    || session.remotePid || session.remoteTunnel || session.environment === 'runtime-host'
    || !window.cc?.terminals?.openAttachment || !window.cc.terminals.closeAttachment
  ) {
    return <TerminalView {...props} />;
  }
  return (
    <TerminalProvider
      key={`${provider.pluginId}/${provider.id}/${provider.generation}/${session.id}`}
      {...props}
      provider={provider}
    />
  );
}

function TerminalProvider({ provider, ...props }: ProviderProps) {
  const [unavailable, setUnavailable] = useState(false);
  const active = props.area !== undefined;
  const [seen, setSeen] = useState(active);
  useEffect(() => { if (active) setSeen(true); }, [active]);
  const onUnavailable = useCallback(() => setUnavailable(true), []);
  const fallback = <TerminalView {...props} />;

  if (unavailable) return fallback;
  if (!active && !seen) return null;

  return (
    <PluginSlotBoundary pluginId={provider.pluginId} generation={provider.generation} fallback={fallback}>
      <AttachedTerminal provider={provider} {...props} onUnavailable={onUnavailable} />
    </PluginSlotBoundary>
  );
}

function AttachedTerminal({ provider, session, area, onUnavailable }: ProviderProps & { onUnavailable(): void }) {
  const [attachmentId, setAttachmentId] = useState<string | null>(null);
  useEffect(() => {
    const terminals = window.cc.terminals;
    let disposed = false;
    let owned: string | undefined;
    const release = (id: string) => { void terminals.closeAttachment!(id).catch(() => {}); };

    // The host validates the project, session and execution machine. A canceled
    // attempt can still have obtained a lease and must release it on arrival.
    void Promise.resolve().then(async () => {
      if (disposed) return;
      const attachment = await terminals.openAttachment!(session.projectId, session.id);
      if (disposed) release(attachment.id);
      else {
        owned = attachment.id;
        setAttachmentId(owned);
      }
    }).catch(() => { if (!disposed) onUnavailable(); });
    return () => {
      disposed = true;
      if (owned) release(owned);
    };
  }, [session.projectId, session.id, onUnavailable]);

  const active = area !== undefined;
  useEffect(() => {
    if (!active) return;
    // Commands addressed to the focused terminal must never act on a sibling.
    return () => releaseActiveTerminal(session.id);
  }, [active, session.id]);

  const Surface = provider.component;
  return (
    <div
      className={`term${active ? ` area-${area}` : ''}`}
      data-cli-terminal-provider={provider.pluginId}
      onFocusCapture={() => markActiveTerminal(session.id)}
      style={{ display: active ? 'block' : 'none', gridArea: area }}
    >
      {attachmentId ? (
        <Surface
          pluginId={provider.pluginId}
          attachmentId={attachmentId}
          projectId={session.projectId}
          sessionId={session.id}
          profile={session.profile}
          title={session.title}
          active={active}
          onUnavailable={onUnavailable}
        />
      ) : <span role="status">Opening terminal…</span>}
    </div>
  );
}
