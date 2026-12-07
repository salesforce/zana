'use client';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import styles from './connect.module.css';
import { SlackLink } from './SlackLink';
import { AddressPicker, BrowserLink, BrowserSignIn } from './BrowserAccess';
import { PhoneSignIn } from './PhoneSignIn';
import { DesktopSignIn } from './DesktopSignIn';
import { InstanceMachines } from './InstanceMachines';
import { ComputerCode } from './ComputerCode';
import { ComputerEnrollment, type Enrollment } from './ComputerEnrollment';

interface Computer { id: string; name: string; serverUrl: string; browserUrl?: string | null; paired?: boolean; live: boolean; revoked: boolean }
interface Device { id: string; label: string; revoked: boolean }
interface Account { user: { name: string; githubLinked?: boolean }; domain?: string; servers: Computer[]; devices: Device[] }
const icons = {
  computer: <><rect x="3" y="4" width="18" height="13" rx="2" /><path d="M8 21h8M12 17v4" /></>,
  phone: <><rect x="6" y="2" width="12" height="20" rx="3" /><path d="M11 18h2M10 5h4" /></>,
  refresh: <><path d="M20 7v5h-5M4 17v-5h5" /><path d="M6.1 6.1a8 8 0 0 1 13.2 3M4.7 14.9a8 8 0 0 0 13.2 3" /></>,
  arrow: <path d="M5 12h14m-5-5 5 5-5 5" />,
  check: <path d="m5 12 4 4L19 6" />,
  shield: <><path d="m12 3 8 3v6c0 5-8 9-8 9s-8-4-8-9V6l8-3Z" /><path d="m8 12 3 3 5-6" /></>,
  logout: <><path d="M9 4H5v16h4M10 12h11m-4-4 4 4-4 4" /></>,
  link: <><path d="m10 13 4-4M8 16l-1 1a4 4 0 0 1-6-6l4-4a4 4 0 0 1 6 0M13 17a4 4 0 0 0 6 0l4-4a4 4 0 0 0-6-6l-1 1" transform="translate(0 -1) scale(.95)" /></>,
  chevron: <path d="m9 5 7 7-7 7" />,
};
function GoogleLink({ state }: { state: '' | 'google' | 'failed' }) {
  const form = useRef<HTMLFormElement>(null);
  const resumed = state === 'google';
  // Coming back from the GitHub confirmation: carry on to Google without a second click.
  useEffect(() => { if (resumed) form.current?.submit(); }, [resumed]);
  return <div className={styles.googleLink}>
    <h3>Google sign-in</h3>
    <p>{resumed ? 'GitHub confirmed. Opening Google…'
      : state === 'failed' ? 'We couldn’t confirm your GitHub sign-in. Try again.'
      : 'Use Google to sign in to your existing Connect account. You may be asked to confirm with GitHub first.'}</p>
    <form ref={form} method="post" action={resumed ? '/api/auth/google/login/?confirmed=1' : '/api/auth/google/login/'}>
      <button className="zcc-btn zcc-btn-sm" type="submit"><GoogleMark />{resumed ? 'Continue to Google' : 'Link Google'}</button>
    </form>
  </div>;
}

function GoogleMark() {
  return <svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true">
    <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5Z" />
    <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65Z" />
    <path fill="#FBBC05" d="M10.53 28.59a14.45 14.45 0 0 1 0-9.18l-7.98-6.19a24.03 24.03 0 0 0 0 21.56l7.98-6.19Z" />
    <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.91-5.8l-7.73-6c-2.15 1.45-4.92 2.3-8.18 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48Z" />
  </svg>;
}

function Icon({ name, className = '' }: { name: keyof typeof icons; className?: string }) {
  return <svg className={className} width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{icons[name]}</svg>;
}
function Panel({ title, count, icon, description, actions, children }: { title: string; count?: number; icon: 'computer' | 'phone' | 'shield'; description: string; actions?: ReactNode; children: ReactNode }) {
  return <section className={styles.panel} aria-label={title}>
    <header className={styles.panelHeader}><span className={styles.panelIcon}><Icon name={icon} /></span><div><h2>{title}{count !== undefined && <> <span className={styles.count}>{count}</span></>}</h2><p>{description}</p></div>{actions && <div className={styles.panelActions}>{actions}</div>}</header>
    {children}
  </section>;
}
class SignInRequired extends Error {}
async function api(path: string, body?: unknown) {
  const target = new URL(`/api/connect${path}`, window.location.origin);
  target.pathname = `${target.pathname.replace(/\/$/, '')}/`;
  const response = await fetch(target.pathname + target.search, { credentials: 'same-origin', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(12_000), ...(body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }) });
  if (response.status === 401) throw new SignInRequired();
  if (!response.ok && (path.startsWith('/address') || path.startsWith('/browser') || path.startsWith('/computer'))) {
    const problem = await response.json().catch(() => ({}));
    const messages: Record<string, string> = { already_connected: 'This computer is already registered. Refresh to see its status.', unknown_server: 'This computer is no longer available. Refresh your devices.', address_taken: 'That address is taken. Try another name.', reserved_address: 'That address is reserved. Choose another name.', invalid_address: 'Use 3–30 lowercase letters, numbers, and single dashes.', address_already_claimed: 'This computer already has a permanent address. Refresh to see it.', account_limit: 'Your account has reached its address limit.', not_your_server: 'This computer belongs to a different account. Sign in with the account that connected it.', expired_or_used: 'This browser sign-in expired or was already used. Open your computer’s address again.', invalid_browser_state: 'Open your computer’s address again in this browser.' };
    throw new Error(messages[problem.error] ?? 'Could not complete this action. Please try again.');
  }
  if (!response.ok) throw new Error(response.status === 503 ? 'Connect is not available on this service yet.' : response.status === 409 || response.status === 410 ? 'This approval has expired or was already used. Start again from the app where you began.' : 'Could not complete this action. Please try again.');
  return response.json();
}
export function ConnectAccount({ googleEnabled = false, artifactSharingEnabled = false }: { googleEnabled?: boolean; artifactSharingEnabled?: boolean }) {
  const [account, setAccount] = useState<Account | null>(null);
  const [signIn, setSignIn] = useState(false);
  const [code, setCode] = useState('');
  const [addressServerId, setAddressServerId] = useState('');
  const [refreshRevision, setRefreshRevision] = useState(0);
  const [phoneCode, setPhoneCode] = useState('');
  const [desktopCode, setDesktopCode] = useState('');
  const [browserCode, setBrowserCode] = useState('');
  const [linkGoogle, setLinkGoogle] = useState<'' | 'google' | 'failed'>('');
  const [enrollment, setEnrollment] = useState<Enrollment | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(true);
  const [setupOpen, setSetupOpen] = useState(false);
  const handleError = useCallback((err: unknown) => {
    if (err instanceof SignInRequired) { setAccount(null); setEnrollment(null); setSignIn(true); }
    else setError(err instanceof Error ? err.message : 'Could not complete this action.');
  }, []);
  const refresh = useCallback(async () => {
    setRefreshing(true); setError('');
    try {
      const value = await api('/account'); setAccount(value); setSignIn(false);
      const params = new URL(window.location.href).searchParams;
      const pending = params.get('code') ?? '';
      setCode(pending);
      setAddressServerId(params.get('server') ?? '');
      setPhoneCode(params.get('phone') ?? '');
      setDesktopCode(params.get('desktop') ?? '');
      setRefreshRevision(value => value + 1);
      setBrowserCode(params.get('browser') ?? '');
      const link = params.get('link'); setLinkGoogle(link === 'google' || link === 'failed' ? link : '');
      if (pending) setEnrollment(await api(`/device/info?code=${encodeURIComponent(pending)}`));
    } catch (err) { handleError(err); }
    finally { setRefreshing(false); }
  }, [handleError]);
  useEffect(() => { void refresh(); }, [refresh]);
  const action = async (path: string, body: unknown) => {
    setBusy(true); setError('');
    try { await api(path, body); await refresh(); }
    catch (err) { handleError(err); }
    finally { setBusy(false); }
  };
  const computers = account?.servers.filter(s => !s.revoked) ?? [];
  const setupServer = computers.find(server => server.id === (enrollment?.serverId ?? addressServerId));
  const setupEnrollment = enrollment ?? (addressServerId && setupServer ? { name: setupServer.name, approved: true, denied: false, serverId: setupServer.id } : null);
  useEffect(() => {
    if (!setupEnrollment?.approved || !setupServer?.browserUrl || setupServer.live || refreshing || busy || error
      || (enrollment?.expiresAt && enrollment.expiresAt <= Date.now())) return;
    const timer = setTimeout(() => void refresh(), 3000);
    return () => clearTimeout(timer);
  }, [setupEnrollment?.approved, setupServer?.browserUrl, setupServer?.live, refreshing, busy, error, enrollment?.expiresAt, refresh]);
  const devices = account?.devices.filter(d => !d.revoked) ?? [];
  const online = computers.filter(s => s.live).length;
  const disabled = busy || refreshing;
  const signInReturnTo = encodeURIComponent(typeof window === 'undefined' ? '/connect/' : `/connect/${window.location.search}`);
  return <div className={`wrap ${styles.dashboard}`}>
    <header className={styles.heading}>
      <div><h1>{code || addressServerId ? 'Set up remote access' : 'Your Zana'}</h1><p className={styles.subtitle}>{code || addressServerId ? 'Connect this computer, choose its address, and check when it’s ready.' : 'Your agents and projects, reachable anywhere.'}</p></div>
      {account && <form action="/api/auth/logout/" method="post"><button className="zcc-btn zcc-btn-ghost zcc-btn-sm" type="submit"><Icon name="logout" />Sign out</button></form>}
    </header>
    {error && <div className={styles.error} role="alert"><span>{error}</span><button className="zcc-btn" disabled={disabled} onClick={() => void refresh()}>Try again</button></div>}
    {!account && refreshing && <div className={styles.loading} role="status"><Icon name="refresh" className={styles.spinning} />Loading your devices…</div>}
    {signIn && <section className={styles.signIn} aria-labelledby="connect-sign-in">
      <div className={styles.deviceBridge} aria-hidden="true">
        <Icon name="computer" /><span /><div className={styles.signInEmblem}><Icon name="shield" /></div><span /><Icon name="phone" />
      </div>
      <h2 id="connect-sign-in">Your devices, connected</h2>
      <p className={styles.signInDescription}>Connect your computers, pair your phone, and manage access in one place.</p>
      <div className={styles.signInProviders}>
        {googleEnabled && <a className={`${styles.providerLink} ${styles.googleSignIn}`} href={`/api/auth/google/login/?returnTo=${signInReturnTo}`}>
          <GoogleMark />
          <span>Continue with Google</span>
        </a>}
        <a className={styles.providerLink} href={`/api/auth/github/login/?returnTo=${signInReturnTo}`}>
          <svg width="18" height="18" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
            <path d="M8 0c4.42 0 8 3.58 8 8a8.01 8.01 0 0 1-5.47 7.59c-.4.07-.55-.17-.55-.38 0-.19.01-.82.01-1.6 0-.54-.18-.88-.39-1.06 1.31-.15 2.69-.64 2.69-2.96 0-.66-.23-1.2-.62-1.62.06-.15.27-.76-.06-1.58 0 0-.51-.16-1.66.62A5.83 5.83 0 0 0 8 6.75a5.83 5.83 0 0 0-1.5.21c-1.15-.78-1.66-.62-1.66-.62-.33.82-.12 1.43-.06 1.58-.39.42-.62.96-.62 1.62 0 2.31 1.38 2.81 2.69 2.96-.17.15-.32.41-.37.79-.33.15-1.18.41-1.7-.49-.11-.18-.45-.62-.93-.61-.51 0-.21.29 0 .4.26.15.55.71.61.84.11.31.48.9 1.99.62 0 .49.01.96.01 1.11 0 .21-.15.45-.54.38A8.01 8.01 0 0 1 0 8c0-4.42 3.58-8 8-8Z" />
          </svg>
          <span>Sign in with GitHub</span>
        </a>
      </div>
      <div className={styles.signInFooter}>
        <p>Zana works locally without a Connect account.</p>
        <a className={styles.textLink} href="/privacy/">Privacy Policy</a>
      </div>
      {googleEnabled && <p>Google sign-in also asks to read your calendar for the Sales agenda and authorized Zana agents.</p>}
    </section>}
    {account && <>
      {desktopCode && <DesktopSignIn key={refreshRevision} code={desktopCode} api={api} onError={handleError} />}
      {!desktopCode && phoneCode && <PhoneSignIn key={refreshRevision} code={phoneCode} api={api} onError={handleError} />}
      {!desktopCode && !phoneCode && <>
      {browserCode && <BrowserSignIn code={browserCode} api={api} onError={handleError} />}
      {setupEnrollment && <ComputerEnrollment enrollment={setupEnrollment} computers={computers} domain={account.domain} api={api} disabled={disabled} onApprove={approved => void action('/device/approve', { code, approved })} onChanged={refresh} onError={handleError} />}
      {addressServerId && !setupEnrollment && <section role="alert"><h2>This computer is no longer available</h2><p>Return to Remote access in the desktop app and sign in again.</p></section>}
      {!code && !addressServerId && <>
      <div className={styles.dashboardTop}>
        <Panel title="Zana instances" count={computers.length} icon="computer" description="Open an instance to reach its agents and projects." actions={
          <button className="zcc-btn zcc-btn-ghost zcc-btn-sm" aria-label="Refresh" title="Refresh devices and execution machines" disabled={disabled} onClick={() => void refresh()}><Icon name="refresh" className={refreshing ? styles.spinning : ''} /><span>{refreshing ? 'Refreshing…' : 'Refresh'}</span></button>
        }>
          {computers.length === 0 ? <div className={styles.empty}><span className={styles.emptyIcon}><Icon name="computer" /></span><h3>Connect your first computer</h3><p>Keep your agents close, even when you’re away from your desk.</p><a className={styles.textLink} href="#connect-setup" onClick={() => setSetupOpen(true)}>See how to connect <Icon name="arrow" /></a></div> : <ul className={styles.deviceList}>{computers.map(server => <li key={server.id} className={`${styles.device} ${styles.instance}`}>
            <span className={styles.deviceIcon}><Icon name="computer" /></span>
            <div className={styles.deviceInfo}>
              <h3>{server.browserUrl ? <BrowserLink className={styles.domainLink} serverId={server.id} browserUrl={server.browserUrl} api={api} onError={handleError}>
                <span>{server.browserUrl.replace(/^https?:\/\//, '').replace(/\/$/, '')}</span><Icon name="arrow" />
              </BrowserLink> : server.name}</h3>
              {server.browserUrl && <p>{server.name}</p>}
              {!server.live && <p>{server.paired === false ? 'Address reserved. Paste its connect code in the desktop app.' : 'Open Zana on this computer to reconnect'}</p>}
            </div>
            <span className={`${styles.status} ${server.live ? styles.online : ''}`}><span />{server.live ? 'Online' : server.paired === false ? 'Not connected yet' : 'Offline'}</span>
            <InstanceMachines serverId={server.id} api={api} refreshRevision={refreshRevision} />
            <button className={styles.remove} disabled={disabled} aria-label={`Disconnect computer ${server.name}`} onClick={() => void action('/revoke', { kind: 'server', id: server.id })}>Disconnect</button>
          </li>)}</ul>}
        </Panel>
        <section className={`${styles.panel} ${styles.accountPanel}`} aria-labelledby="connect-account">
          <h2 id="connect-account">Account</h2>
          <ul className={styles.accountLinks}>
            <li><a href="/projects/">Organizations and shared Projects <Icon name="arrow" /></a></li>
            {artifactSharingEnabled && <li><a href="/artifacts/">Manage shared artifacts <Icon name="arrow" /></a></li>}
          </ul>
          {googleEnabled && account.user.githubLinked && <GoogleLink state={linkGoogle} />}
        </section>
      </div>
      {!browserCode && (computers.length > 0 && computers.every(server => server.paired !== false)
        ? <details className={styles.instanceSetup}><summary>Create a separate Zana instance <Icon name="chevron" className={styles.chevron} /></summary><ComputerCode api={api} onError={handleError} onChanged={refresh} domain={account.domain ?? 'zana-ide.com'} computers={computers} /></details>
        : <ComputerCode api={api} onError={handleError} onChanged={refresh} domain={account.domain ?? 'zana-ide.com'} computers={computers} />)}
      <SlackLink computers={computers} />
      {account.domain && !browserCode && <AddressPicker computers={computers} domain={account.domain} api={api} onChanged={refresh} onError={handleError} disabled={disabled} />}
      <dl className={styles.overview} aria-label="Device overview">
        <div><dt><Icon name="computer" />Computers</dt><dd>{computers.length}</dd></div>
        <div><dt><span className={styles.onlineDot} />Online now</dt><dd>{online}<span>{online === 0 ? 'None connected' : 'Ready to connect'}</span></dd></div>
        <div><dt><Icon name="phone" />Paired phones</dt><dd>{devices.length}</dd></div>
      </dl>
      <div className={styles.panels}>
        <Panel title="Paired phones" count={devices.length} icon="phone" description="Mobile devices with access to your computers.">
          {devices.length === 0 ? <div className={styles.empty}><span className={styles.emptyIcon}><Icon name="phone" /></span><h3>Your agents, on the go</h3><p>Open Zana Mobile, sign in with the same GitHub account, and choose your computer.</p><a className={styles.textLink} href="#connect-setup" onClick={() => setSetupOpen(true)}>How to pair a phone <Icon name="arrow" /></a></div> : <ul className={styles.deviceList}>{devices.map(device => <li key={device.id} className={styles.device}>
            <span className={styles.deviceIcon}><Icon name="phone" /></span><div className={styles.deviceInfo}><h3>{device.label}</h3><p>Access to computers on this account</p></div><span className={styles.status}><Icon name="link" />Paired</span>
            <button className={styles.remove} disabled={disabled} aria-label={`Revoke phone ${device.label}`} onClick={() => void action('/revoke', { kind: 'device', id: device.id })}>Revoke access</button>
          </li>)}</ul>}
        </Panel>
      <details id="connect-setup" className={styles.setup} open={setupOpen} onToggle={event => setSetupOpen(event.currentTarget.open)}>
        <summary><span className={styles.panelIcon}><Icon name="link" /></span><div><h2>Connect in three steps</h2><p>From your desk to your phone.</p></div><Icon name="chevron" className={styles.chevron} /></summary>
        <ol><li><span>1</span><div><h3>Open Zana on your computer</h3><p>Choose the computer that will keep your shared Zana running. Other computers join it from Settings → Machines.</p><a className={styles.textLink} href="/download/">Download Zana <Icon name="arrow" /></a></div></li><li><span>2</span><div><h3>Connect your account</h3><p>In the desktop app, open <strong>Settings → Remote access</strong> and paste the connect code above.</p></div></li><li><span>3</span><div><h3>Pair your phone</h3><p>Open <strong>Zana Mobile</strong>, continue with GitHub, approve your phone, and choose your computer. Works over Wi-Fi or cellular internet.</p></div></li></ol>
      </details>
      </div>
      </>}
      </>}
      {!desktopCode && <p className={styles.footnote}><Icon name="shield" />You’re in control. Disconnect a computer or revoke a phone’s access at any time.</p>}
    </>}
  </div>;
}
