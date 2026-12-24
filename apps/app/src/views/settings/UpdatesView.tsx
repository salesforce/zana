import { useEffect, useState } from 'react';
import { AlertTriangle, Blocks, RefreshCw, TerminalSquare } from 'lucide-react';
import { Section } from '../../components/settings/FormFields.js';
import { product } from '../../lib/product-client.js';
import { useUpdateCenter } from '../../updates/UpdateCenterProvider.js';
import { UpdateStatusCard } from './AboutView.js';
import { ProviderCliUpdateHint } from './ProviderCliUpdateHint.js';
import './updates.css';

export function UpdatesView() {
  const center = useUpdateCenter();
  const [version, setVersion] = useState('');
  useEffect(() => {
    void product.app.version().then(setVersion).catch(() => {});
    // Recheck on entry only. Inventory changes from the check must not retrigger it.
    if (center && !center.busy) void center.check(false);
  }, []);
  if (!center) return null;
  const { count, cli, plugins, busy, issues, current } = center;
  const tools = cli.rows.filter(row => row.status.installAction?.kind === 'update');
  const checking = busy === 'check' || center.app.kind === 'checking';
  const incomplete = center.errors.length > 0 || cli.failed.length > 0 ||
    issues.some(plugin => plugin.updateCheck?.outcome === 'unavailable') || center.app.kind === 'error';
  return <div className="update-center">
    <div className="update-center-bar">
      <strong role="status">{checking ? 'Checking for updates…' : count
        ? `${count} update${count === 1 ? '' : 's'} available`
        : incomplete ? 'Update check incomplete' : 'No pending updates'}</strong>
      {plugins.length > 0 && <button type="button" className="settings-btn" onClick={center.toggleBadge}
        title={center.muted ? 'Show the Plugins badge in the sidebar' : 'Hide the Plugins badge until a new plugin update arrives'}>
        {center.muted ? 'Show badge' : 'Hide badge'}
      </button>}
      <button type="button" className="settings-btn" disabled={!!busy || checking}
        onClick={() => void center.check()}>
        <RefreshCw size={14} aria-hidden className={checking ? 'settings-spin' : undefined} /> Check for updates
      </button>
    </div>
    {center.errors.length > 0 && <div role="alert">{center.errors.map((error, i) => <p key={i}>{error}</p>)}</div>}
    {center.message && <p role="status">{center.message}</p>}
    <Section title="Zana app" searchId="updates.app" anchorId="updates-app" flush>
      {version && <div className="settings-help">Installed version {version}</div>}
      {center.desktop ? <UpdateStatusCard showCheck={false} /> : <p className="settings-help">Open the desktop app to update Zana.</p>}
    </Section>
    <Section title="Plugin updates" searchId="updates.plugins" anchorId="updates-plugins">
      <div className="update-center-row">
        <div className="settings-help">Bundled plugins update with Zana. You choose when to update independent plugins.</div>
        {plugins.length > 1 && <button type="button" className="settings-btn" disabled={!!busy}
          onClick={() => void center.updatePlugins()}>{busy === 'plugins' ? 'Updating…' : 'Update all plugins'}</button>}
      </div>
      {plugins.map(plugin => {
        const checked = current.get(plugin.id);
        const installed = checked && checked.available === plugin.availableVersion ? checked.current : plugin.npmResolvedVersion;
        return <div className="update-center-row" key={plugin.id}>
          <Blocks size={16} aria-hidden />
          <div><strong>{plugin.name}</strong><div className="settings-help">
            {installed ? installed + ' → ' : 'Available version '}{plugin.availableVersion}
          </div></div>
          <button type="button" className="settings-btn" disabled={!!busy}
            aria-label={`Update ${plugin.name} to ${plugin.availableVersion}`}
            onClick={() => void center.updatePlugins(plugin.id)}>
            {busy === 'plugin:' + plugin.id ? 'Updating…' : 'Update'}
          </button>
        </div>;
      })}
      {issues.map(plugin => {
        const check = plugin.updateCheck!;
        return <div className="update-center-row" key={plugin.id}>
          <AlertTriangle size={16} aria-hidden />
          <div><strong>{plugin.name}</strong><div className="settings-help">
            {check.outcome === 'unavailable' ? 'Source check failed.' : 'No compatible release.'}{' '}
            {check.blocked ? `${check.blocked.version} — ${check.blocked.reasons.join(', ')}` : check.detail}
          </div></div>
        </div>;
      })}
      {!plugins.length && !issues.length && !checking && !center.errors.length &&
        <p className="settings-help">No pending plugin updates</p>}
    </Section>
    <Section title="CLI tools" searchId="updates.tools" anchorId="updates-tools">
      <div className="update-center-row">
        <div className="settings-help">{cli.connected ? 'Installed tools on connected machines' : 'No connected machines'}</div>
        {tools.length > 1 && <button type="button" className="settings-btn" disabled={!!busy}
          onClick={() => void center.updateTools(tools)}>Update all CLI tools</button>}
      </div>
      {cli.rows.map(row => <div className="update-center-row" key={row.key}>
        <TerminalSquare size={16} aria-hidden />
        <div><strong>{row.status.displayName}</strong><div className="settings-help">
          {row.host.name} · {row.status.currentVersion ?? 'Installed'} → {row.status.latestVersion ?? 'New version'}
        </div>
        {row.status.updateUnavailableReason && <ProviderCliUpdateHint reason={row.status.updateUnavailableReason} testId={'hint-' + row.key} />}</div>
        {row.status.installAction?.kind === 'update' && <button type="button" className="settings-btn" disabled={!!busy}
          aria-label={`Update ${row.status.displayName} on ${row.host.name}`} onClick={() => void center.updateTools([row])}>
          {busy === 'cli:' + row.key ? 'Updating…' : 'Update'}
        </button>}
      </div>)}
      {cli.failed.length > 0 && <p role="alert">Could not check CLI tools on {cli.failed.join(', ')}.</p>}
      {!!cli.connected && !cli.rows.length && !cli.failed.length && <p className="settings-help">
        {cli.loading || checking ? 'Checking CLI tools…' : 'No pending CLI updates'}
      </p>}
    </Section>
  </div>;
}
