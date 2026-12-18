import { useState, useSyncExternalStore } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { notificationSoundProvider, notificationSoundsEnabled, type AppConfig } from '@zana-ai/zcc-domain/product';
import { CheckboxField, Field, Section } from '../../components/settings/FormFields.js';
import { listNotificationSoundProviders, subscribePluginSlots } from '../../plugins/plugin-slots.js';
import { PluginSlotBoundary } from '../../plugins/PluginSlotBoundary.js';
import { getPluginDetailRoutePath } from '../../lib/route-paths.js';
import { AgentSoundSettings } from './AgentSoundSettings.js';
import { soundProviderKey } from '../../plugins/notification-sounds.js';
import { PopoverPicklist } from '../../components/ui/PopoverPicklist.js';
import './notification-sounds.css';

const inboxLevels = [
  { value: 'off', label: 'Off', description: 'Keep updates in Zana only' },
  { value: 'priority', label: 'Priority only', description: 'Only updates explicitly marked loud' },
  { value: 'questions', label: 'Priority and questions', description: 'Also include Inbox questions that need an answer' },
  { value: 'all', label: 'All Inbox highlights', description: 'Also include goals, reports and other Inbox updates in the bell' }
] as const;

function DesktopNotifications({ config, onUpdate }: {
  config: AppConfig;
  onUpdate(patch: Partial<AppConfig>): Promise<void>;
}) {
  const test = typeof window !== 'undefined' ? window.cc?.app?.testDesktopNotification : undefined;
  const level = config.desktopInboxAlerts ?? 'priority';
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  async function save(patch: Partial<AppConfig>) {
    setBusy(true);
    setError('');
    setStatus('');
    try { await onUpdate(patch); }
    catch { setError('Could not save desktop notifications. Your previous settings are still in use.'); }
    finally { setBusy(false); }
  }
  async function sendTest() {
    if (!test) return;
    setBusy(true);
    setError('');
    setStatus('Sending test notification…');
    try {
      const result = await test();
      if (result === 'shown') setStatus('Test notification sent.');
      else if (result === 'unconfirmed') setStatus('The system did not confirm delivery. Check your notification settings.');
      else if (result === 'unsupported') setError('This system does not support desktop notifications.');
      else setError('Could not send a test notification. Check your system notification settings.');
    } catch { setError('Could not reach the desktop app. Try again.'); }
    finally { setBusy(false); }
  }
  return <Section anchorId="desktop-notifications" title="Desktop notifications"
    help="While Zana is in the background, click a system alert to open the Inbox item. Quiet updates stay in Zana.">
    <Field label="Inbox alerts" searchId="notifications.desktop-level" layout="row"
      help={inboxLevels.find(option => option.value === level)?.description}>
      <PopoverPicklist ariaLabel="Inbox alerts" value={level} options={inboxLevels} searchable={false}
        disabled={busy || !test} onChange={desktopInboxAlerts => void save({ desktopInboxAlerts })} />
    </Field>
    <CheckboxField label="Show previews in desktop notifications" searchId="notifications.desktop-previews"
      help="Include a title and short excerpt. Turn off to hide project and message details on screen."
      checked={config.desktopInboxPreviews ?? true} disabled={busy || !test || level === 'off'}
      onChange={desktopInboxPreviews => void save({ desktopInboxPreviews })} />
    <div data-settings-target="notifications.desktop-test">
      <button className="btn" type="button" disabled={busy || !test} onClick={() => void sendTest()}>Send test notification</button>
      {error ? <p role="alert" className="settings-help">{error}</p> : status && <p role="status" className="settings-help">{status}</p>}
      <p className="settings-help">{test
        ? 'Tests work even when alerts are off. On Mac, allow Zana in System Settings → Notifications and check Focus.'
        : 'Open the Zana desktop app to configure and test system alerts.'}</p>
    </div>
  </Section>;
}

export function NotificationsSettingsView({ config, onUpdate }: {
  config: AppConfig;
  onUpdate(patch: Partial<AppConfig>): Promise<void>;
}) {
  const providers = useSyncExternalStore(subscribePluginSlots, listNotificationSoundProviders, listNotificationSoundProviders);
  const [params, setParams] = useSearchParams();
  const active = notificationSoundProvider(config);
  const inspecting = params.get('provider') ?? active;
  const provider = providers.find(row => soundProviderKey(row) === inspecting);
  const available = active === 'builtin' || providers.some(row => soundProviderKey(row) === active);
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const save = async (patch: Partial<AppConfig>) => {
    setBusy(true); setError('');
    try { await onUpdate(patch); return true; }
    catch { setError('Could not save sound settings. Your previous settings are still in use.'); return false; }
    finally { setBusy(false); }
  };
  const choose = async (key: string) => {
    // A provider change is not permission to start playing sounds.
    if (await save({ notificationSoundProvider: key, notificationSoundsEnabled: false })) setParams({}, { replace: true });
  };
  const Component = provider?.component;
  return <>
    <DesktopNotifications config={config} onUpdate={onUpdate} />
    <Section anchorId="agent-sounds" title="Sounds" help="Chimes and your own audio work out of the box. Plugins can add other sound experiences.">
      <CheckboxField label="Play notification sounds" searchId="notifications.sounds-enabled"
        help={available ? 'Off still allows previews. Provider settings and imported sounds are kept.' : 'The selected provider is unavailable. Enable its plugin or choose another provider.'}
        checked={available && notificationSoundsEnabled(config)} disabled={busy || !available}
        onChange={value => void save({ notificationSoundsEnabled: value })} />
      <Field label="Sound provider" searchId="notifications.sound-provider" help="One provider plays at a time. Switching providers turns playback off.">
        <PopoverPicklist ariaLabel="Sound provider" value={active} disabled={busy} searchPlaceholder="Search sound providers…"
          emptyHint="No sound providers match your search." onChange={value => void choose(value)}
          options={[{ value: 'builtin', label: 'Chimes & custom audio', description: 'Built-in chimes and your MP3, WAV, or OGG files' },
            ...providers.map(row => ({ value: soundProviderKey(row), label: row.title, description: row.description })),
            ...(!available ? [{ value: active, label: 'Unavailable provider' }] : [])]} />
      </Field>
      {inspecting !== active && <div className="notification-sound-notice">
        <p>Configuring {provider?.title ?? 'an unavailable provider'}. Your active sound provider has not changed.</p>
        {provider && <button className="btn" disabled={busy} onClick={() => void choose(inspecting)}>Use {provider.title}</button>}
        <button className="btn" onClick={() => setParams({}, { replace: true })}>Back to active provider</button>
      </div>}
      {error && <p role="alert" className="settings-help">{error}</p>}
    </Section>
    {inspecting === 'builtin' ? <><AgentSoundSettings config={config} onUpdate={async patch => {
      // Preserve the master when editing an old profile with implicit chime enablement.
      await save({ ...patch, notificationSoundsEnabled: notificationSoundsEnabled(config) });
    }} />
      <div className="notification-sound-plugins"><div><h3>Want a different sound experience?</h3><p className="settings-help">Optional plugins add themed voices, sound collections, and custom rules.</p></div>
        <Link to="/extensions/plugins/browse">Explore plugins →</Link></div></> : Component && provider ?
      <section className="notification-sound-provider" aria-label={provider.title}>
        <div className="notification-sound-provider-heading"><div><h2>{provider.title}</h2>{provider.description && <p className="settings-help">{provider.description}</p>}</div>
          <Link to={getPluginDetailRoutePath(provider.pluginId, { view: 'installed' })}>Manage plugin</Link></div>
        <PluginSlotBoundary key={`${provider.pluginId}:${provider.id}:${provider.generation}`} pluginId={provider.pluginId} generation={provider.generation}>
          <Component pluginId={provider.pluginId} />
        </PluginSlotBoundary>
      </section> : <p role="status" className="settings-help">This sound provider is not available. Its settings are retained; no other provider will play in its place.</p>}
  </>;
}
