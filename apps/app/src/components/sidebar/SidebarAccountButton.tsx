import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowUpRight, LogOut, UserRound } from 'lucide-react';
import type { CcApi } from '@zana-ai/zcc-desktop-contract';
import { hasDesktopBridge } from '../../lib/app-surface.js';
import { ipcErrorMessage } from '../../lib/ipc-error.js';
import { product } from '../../lib/product-client.js';
import './sidebar-account.css';

type Client = CcApi['sharedClient'];
type Profile = Awaited<ReturnType<Client['account']>>;
type Action = 'sign-in' | 'cancel' | 'sign-out' | 'manage';

function ProviderBadge({ provider }: { provider: 'google' | 'github' }) {
  return <span className="sidebar-account-provider">
    {provider === 'google' ? (
      <svg width="12" height="12" viewBox="0 0 48 48" aria-hidden="true">
        <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5Z" />
        <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65Z" />
        <path fill="#FBBC05" d="M10.53 28.59a14.45 14.45 0 0 1 0-9.18l-7.98-6.19a24.03 24.03 0 0 0 0 21.56l7.98-6.19Z" />
        <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.91-5.8l-7.73-6c-2.15 1.45-4.92 2.3-8.18 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48Z" />
      </svg>
    ) : (
      <svg width="12" height="12" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
        <path d="M8 0c4.42 0 8 3.58 8 8a8.01 8.01 0 0 1-5.47 7.59c-.4.07-.55-.17-.55-.38 0-.19.01-.82.01-1.6 0-.54-.18-.88-.39-1.06 1.31-.15 2.69-.64 2.69-2.96 0-.66-.23-1.2-.62-1.62.06-.15.27-.76-.06-1.58 0 0-.51-.16-1.66.62A5.83 5.83 0 0 0 8 6.75a5.83 5.83 0 0 0-1.5.21c-1.15-.78-1.66-.62-1.66-.62-.33.82-.12 1.43-.06 1.58-.39.42-.62.96-.62 1.62 0 2.31 1.38 2.81 2.69 2.96-.17.15-.32.41-.37.79-.33.15-1.18.41-1.7-.49-.11-.18-.45-.62-.93-.61-.51 0-.21.29 0 .4.26.15.55.71.61.84.11.31.48.9 1.99.62 0 .49.01.96.01 1.11 0 .21-.15.45-.54.38A8.01 8.01 0 0 1 0 8c0-4.42 3.58-8 8-8Z" />
      </svg>
    )}
    {provider === 'google' ? 'Google' : 'GitHub'}
  </span>;
}

export function SidebarAccountButton() {
  const client = hasDesktopBridge() ? product.sharedClient : undefined;
  return typeof client?.account === 'function' ? <AccountMenu client={client} /> : null;
}

function AccountMenu({ client }: { client: Client }) {
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLElement>(null);
  const request = useRef(0);
  const active = useRef<Action | null>(null);
  const [profile, setProfile] = useState<Profile>();
  const [open, setOpen] = useState(false);
  const [action, setAction] = useState<Action | null>(null);
  const [error, setError] = useState('');
  const initials = profile?.name.split(/\s+/).slice(0, 2).map(word => Array.from(word)[0]).join('').toUpperCase();

  const refresh = useCallback(async () => {
    const generation = ++request.current;
    try {
      const account = await client.account();
      if (request.current === generation) { setProfile(account); setError(''); }
    } catch (err) {
      if (request.current === generation) setError(ipcErrorMessage(err, 'Could not check your Zana account. Try again.'));
    }
  }, [client]);

  useEffect(() => {
    const check = () => { if (!active.current) void refresh(); };
    check();
    window.addEventListener('focus', check);
    return () => { ++request.current; window.removeEventListener('focus', check); };
  }, [refresh]);

  useLayoutEffect(() => {
    if (!open) return;
    const position = () => {
      const anchor = button.current?.getBoundingClientRect();
      const popup = panel.current;
      if (!anchor || !popup) return;
      popup.style.left = `${Math.max(8, Math.min(anchor.left, window.innerWidth - popup.offsetWidth - 8))}px`;
      popup.style.bottom = `${window.innerHeight - anchor.top + 8}px`;
      popup.style.maxHeight = `${Math.max(0, anchor.top - 16)}px`;
    };
    position();
    panel.current?.focus();
    window.addEventListener('resize', position);
    return () => window.removeEventListener('resize', position);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!button.current?.contains(target) && !panel.current?.contains(target)) setOpen(false);
    };
    window.addEventListener('pointerdown', outside);
    return () => window.removeEventListener('pointerdown', outside);
  }, [open]);

  async function run(next: Action, work: () => Promise<void>) {
    if (active.current && !(next === 'cancel' && active.current === 'sign-in')) return;
    active.current = next;
    ++request.current;
    panel.current?.focus();
    setAction(next);
    setError('');
    try {
      await work();
      if (active.current === next && next !== 'manage') await refresh();
    } catch (err) {
      if (active.current === next) setError(ipcErrorMessage(err, 'The account action could not be completed.'));
    } finally {
      if (active.current === next) { active.current = null; setAction(null); }
    }
  }

  return <>
    <button type="button" ref={button} className={`sidebar-utility-button sidebar-account-trigger${open ? ' active' : ''}`}
      aria-label="Zana account" title={profile?.name ?? 'Zana account'} aria-haspopup="dialog"
      aria-expanded={open} aria-controls={open ? id : undefined} onClick={() => {
        if (!open && !active.current) void refresh();
        setOpen(!open);
      }}>
      {profile ? <span className="sidebar-account-avatar" aria-hidden="true">{initials}</span> : <UserRound size={16} aria-hidden="true" />}
    </button>
    {open && createPortal(<section ref={panel} id={id} role="dialog" aria-labelledby={`${id}-title`}
      className="sidebar-account-popover" tabIndex={-1} onKeyDown={event => {
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          setOpen(false);
          button.current?.focus();
        }
      }} onBlur={event => {
        if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget as Node) &&
          !button.current?.contains(event.relatedTarget as Node)) setOpen(false);
      }}>
      <header className="sidebar-account-header">
        {profile && <span className="sidebar-account-avatar sidebar-account-avatar-large" aria-hidden="true">{initials}</span>}
        <div>
          <h2 id={`${id}-title`}>{profile?.name ?? 'Zana account'}</h2>
          <p>{profile ? 'Zana Connect' : 'Sign in to share artifacts or set up remote access. Your projects work signed out.'}</p>
        </div>
      </header>
      {profile && profile.providers.length > 0 && <div className="sidebar-account-providers" aria-label="Linked sign-in methods">
        {profile.providers.map(provider => <ProviderBadge key={provider} provider={provider} />)}
      </div>}
      {error && <p role="alert" className="sidebar-account-error">{error}</p>}
      <div className="sidebar-account-actions">
        {action === 'sign-in' || action === 'cancel' ? <>
          <p role="status">{action === 'cancel' ? 'Canceling sign-in…' : 'Finish signing in in your browser.'}</p>
          <button type="button" className="btn" disabled={action === 'cancel'}
            onClick={() => void run('cancel', () => client.cancelSignIn())}>Cancel sign-in</button>
        </> : profile ? <>
          <button type="button" disabled={action !== null} onClick={() => void run('manage', () => client.openAccount())}>
            <ArrowUpRight size={15} aria-hidden="true" />Manage account
          </button>
          <button type="button" disabled={action !== null} onClick={() => void run('sign-out', () => client.signOut())}>
            <LogOut size={15} aria-hidden="true" />{action === 'sign-out' ? 'Signing out…' : 'Sign out'}
          </button>
        </> : profile === null ? (
          <button type="button" className="btn primary" onClick={() => void run('sign-in', () => client.signIn())}>Sign in to Zana</button>
        ) : error ? (
          <button type="button" className="btn" onClick={() => void refresh()}>Try again</button>
        ) : <p role="status">Checking account…</p>}
      </div>
    </section>, document.body)}
  </>;
}
