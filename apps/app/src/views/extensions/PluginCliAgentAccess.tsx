import type { PluginAppEntry } from '@zana-ai/zcc-domain/product';

const COPY: Record<'insert' | 'submit', { label: string; value: string }> = {
  insert: { label: 'Add text to agent prompts', value: 'Add text to the message box of your agent sessions (you press Enter to send)' },
  submit: { label: 'Send messages to agents', value: 'Send messages to your agent sessions, asking you first each time' }
};

/** What a plugin declared under `zcc.cliAgents` (#861). Shown beside the sandbox access; hidden when it declares none. */
export function PluginCliAgentAccess({ plugin }: { plugin: PluginAppEntry | null | undefined }) {
  const tokens = plugin?.cliAgents?.filter((token) => token === 'insert' || token === 'submit') ?? [];
  if (!tokens.length) return null;
  return (
    <section className="ext-plugin-section" data-testid="plugin-cli-agent-access">
      <h3>Agent session access</h3>
      <dl className="ext-plugin-table">
        {tokens.map((token) => (
          <div key={token}>
            <dt>{COPY[token].label}</dt>
            <dd>{COPY[token].value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
