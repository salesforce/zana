import type { PluginAppEntry } from '@zana-ai/zcc-domain/product';

type Access = NonNullable<PluginAppEntry['sandboxAccess']>;

const join = (items: readonly string[]): string => items.join(', ');

/**
 * What a plugin declared it needs outside its own folder when the OS sandbox is enforced (`zcc.sandbox`), and what the
 * launcher refused. Host names are what the plugin says it talks to: neither OS backend can restrict by host, so only
 * the on/off network switch is enforced.
 */
export function PluginSandboxAccess({ plugin }: { plugin: PluginAppEntry | null | undefined }) {
  const access: Access | undefined = plugin?.sandboxAccess;
  if (!access) return null;
  const rows: Array<{ label: string; value: string }> = [];
  if (access.fsRead.length) rows.push({ label: 'Read files', value: join(access.fsRead) });
  if (access.fsWrite.length) rows.push({ label: 'Write files', value: join(access.fsWrite) });
  if (access.exec.length) rows.push({ label: 'Run programs', value: join(access.exec) });
  if (access.env.length) rows.push({ label: 'Environment variables', value: join(access.env) });
  if (access.envFrom?.length) rows.push({ label: 'Filled by Zana before start', value: join(access.envFrom) });
  if (access.hostFiles?.length) rows.push({ label: 'Read for it by Zana', value: join(access.hostFiles) });
  if (access.hostServices?.length) rows.push({ label: 'Calls Zana makes for it', value: join(access.hostServices) });
  const mode = plugin?.sandbox?.mode;
  if (access.declaresGrants) {
    rows.push({
      label: 'Network',
      value: access.net
        ? `Allowed${access.netHosts.length ? `; says it talks to ${join(access.netHosts)} (not enforced)` : ''}`
        : mode === 'enforced' ? 'Blocked' : 'Blocked when the sandbox is on'
    });
  }
  // What is declared is not always what is enforced: the sandbox can be turned off in config and is unavailable on some machines.
  const state = mode === 'enforced' ? 'On: the access above is enforced'
    : mode === 'unavailable' ? `Unavailable on this machine${plugin?.sandbox?.reason ? ` (${plugin.sandbox.reason})` : ''}: the access above is declared, not enforced`
    : 'Off (turned off by ZCC_PLUGIN_SANDBOX or the pluginSandbox config): the access above is declared, not enforced';
  rows.unshift({ label: 'Sandbox', value: state });
  return (
    <section className="ext-plugin-section" data-testid="plugin-sandbox-access">
      <h3>Sandbox access</h3>
      {access.exception ? (
        <p role="note" data-testid="plugin-not-sandboxed">
          <strong>Not sandboxed: runs programs you choose.</strong> {access.exception}
        </p>
      ) : null}
      {rows.length ? <dl className="ext-plugin-table">
        {rows.map((row) => (
          <div key={row.label}>
            <dt>{row.label}</dt>
            <dd>{row.value}</dd>
          </div>
        ))}
      </dl> : null}
      {access.dropped.length ? (
        <div role="alert" data-testid="plugin-sandbox-dropped">
          <p>Refused, so the plugin will not get these:</p>
          <ul>{access.dropped.map((entry) => <li key={entry}>{entry}</li>)}</ul>
        </div>
      ) : null}
    </section>
  );
}
