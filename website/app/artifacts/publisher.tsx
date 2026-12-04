'use client';

import { type FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import { sharing, SharingError } from './sharing-api';
import styles from './sharing.module.css';

type Organization = { id: string; name: string; role: 'admin' | 'member' };
type Account = { accountId: string; organizations: Organization[] };
type Member = { id: string; name?: string; role: 'admin' | 'member'; mailbox?: string; guestEnabled?: boolean };
type Publication = { id: string; title: string; activated_at?: number; revoked_at?: number };
type Grant = { id: string; member_id?: string; mailbox?: string; revoked_at?: number };
const limit = 1024 * 1024;

function message(error: unknown) {
  if (error instanceof SharingError) {
    if (error.status === 401) return 'Sign in to manage published artifacts.';
    if (error.status === 503) return 'Hosted artifact sharing is unavailable. Try again later.';
    if (error.code === 'invalid_recipient') return 'Enter valid email addresses for your invited recipients.';
    if (error.status === 409) return 'This change conflicts with an existing publication or membership.';
    return 'Could not complete the request. Check the details and try again.';
  }
  return error instanceof Error ? error.message : 'Could not complete the request.';
}

export function Publisher({ googleEnabled }: { googleEnabled: boolean }) {
  const [account, setAccount] = useState<Account | null>(null);
  const [signIn, setSignIn] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [publications, setPublications] = useState<Publication[]>([]);
  const [members, setMembers] = useState<Member[]>([]);
  const [organization, setOrganization] = useState('');
  const [visibleGrants, setVisibleGrants] = useState<{ id: string; grants: Grant[] } | null>(null);
  const [published, setPublished] = useState('');
  const lastRequest = useRef<{ data: string; id: string } | null>(null);
  const org = account?.organizations.find(item => item.id === organization);

  const refresh = useCallback(async () => {
    try {
      const current = await sharing<Account>('organizations');
      setAccount(current);
      setSignIn(false);
      setPublications((await sharing<{ publications: Publication[] }>('publications')).publications);
    } catch (error) {
      if (error instanceof SharingError && error.status === 401) { setSignIn(true); setAccount(null); }
      else setError(message(error));
    }
  }, []);
  useEffect(() => { void refresh(); }, [refresh]);
  useEffect(() => {
    setMembers([]);
    if (!organization) return;
    let active = true;
    const update = async () => {
      try {
        const result = await sharing<{ members: Member[] }>(`members?id=${organization}`);
        if (active) setMembers(result.members);
      } catch (error) { if (active) setError(message(error)); }
    };
    void update();
    return () => { active = false; };
  }, [organization]);

  async function act(action: () => Promise<void>) {
    setBusy(true);
    setError('');
    try { await action(); }
    catch (error) { setError(message(error)); }
    finally { setBusy(false); }
  }

  function submit(event: FormEvent<HTMLFormElement>, action: (data: FormData) => Promise<void>) {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = new FormData(form);
    void act(async () => { await action(fields); form.reset(); });
  }

  async function publish(fields: FormData) {
    const file = fields.get('snapshot');
    if (!(file instanceof File) || !file.size || file.size > limit) throw new Error('Choose an HTML or Markdown file up to 1 MiB.');
    const extension = file.name.match(/\.(html?|markdown|md)$/i)?.[1]?.toLowerCase();
    if (!extension) throw new Error('Choose an HTML or Markdown file.');
    const format = extension.startsWith('htm') ? 'html' : 'md';
    const title = file.name.replace(/\.[^.]+$/, '');
    const content = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer());
    const recipients = organization ? fields.getAll('members') : String(fields.get('emails') ?? '').split(/[\s,]+/).filter(Boolean);
    if (!recipients.length) throw new Error('Choose at least one recipient.');
    const input = { title, format, content, recipients, organizationId: organization || undefined };
    const data = JSON.stringify(input);
    if (lastRequest.current?.data !== data) lastRequest.current = { data, id: crypto.randomUUID() };
    const result = await sharing<{ id: string }>('publish', { ...input, requestId: lastRequest.current.id });
    lastRequest.current = null;
    setPublished(result.id);
    await refresh();
  }

  async function showGrants(id: string) {
    const result = await sharing<{ grants: Grant[] }>(`grants?id=${id}`);
    setVisibleGrants({ id, grants: result.grants });
  }

  return <main className={`wrap ${styles.page}`}>
    <h1>Share artifacts</h1>
    {error && <p role="alert">{error}</p>}
    {signIn && <section className={styles.card}>
      <h2>Publish a private link</h2><p>Sign in if you want to publish and manage links. You can save and export local artifacts without an account.</p>
      <div className={styles.actions}>
        {googleEnabled && <a className="zcc-btn zcc-btn-primary" href="/api/auth/google/login/?returnTo=%2Fartifacts%2F">Continue with Google</a>}
        <a className="zcc-btn" href="/api/auth/github/login/?returnTo=%2Fartifacts%2F">Continue with GitHub</a>
      </div>
    </section>}
    {account && <>
      <section className={styles.card}>
        <h2>Publish a snapshot</h2>
        <p>Choose an exported version from your Zana project. Share the resulting link with the recipients you select here.</p>
        <fieldset className={styles.radio}><legend>Share as</legend>
          {[{ id: '', name: 'Personal' }, ...account.organizations].map(item => <label key={item.id || 'personal'}><input type="radio" name="organization" checked={organization === item.id} onChange={() => setOrganization(item.id)} />{item.name}</label>)}
        </fieldset>
        <form className={styles.fields} onSubmit={event => submit(event, publish)}>
          <label>Snapshot file<input type="file" name="snapshot" accept=".html,.htm,.md,.markdown" required /></label>
          {organization ? <fieldset className={styles.radio}><legend>Invited members</legend>{members.map(member => <label key={member.id}>
            <input type="checkbox" name="members" value={member.id} />{member.name || member.id}{(member.mailbox || member.guestEnabled) && ' · email verification available'}
          </label>)}</fieldset> : <label>Invited email addresses<textarea name="emails" required rows={3} placeholder="One email address per line" /></label>}
          <button className="zcc-btn zcc-btn-primary" disabled={busy}>Publish link</button>
        </form>
        {published && <p role="status">Link ready. <a href={`/artifacts/share/${published}/`}>Open shared snapshot</a></p>}
      </section>
      <section className={styles.card}>
        <h2>Published links</h2>
        {publications.length === 0 && <p>No published links.</p>}
        {publications.map(item => <div className={styles.row} key={item.id}>
          <span>{item.activated_at != null && item.revoked_at == null ? <a href={`/artifacts/share/${item.id}/`}>{item.title}</a> : item.title}{item.revoked_at != null ? ' · Revoked' : item.activated_at == null ? ' · Upload incomplete' : ''}</span>
          {item.revoked_at == null && <div className={styles.actions}>
            <button className="zcc-btn zcc-btn-sm" disabled={busy} onClick={() => void act(() => showGrants(item.id))}>Manage access</button>
            <button className="zcc-btn zcc-btn-sm" disabled={busy} onClick={() => void act(async () => { await sharing(`revoke?id=${item.id}`, {}); setVisibleGrants(null); await refresh(); })}>Revoke link</button>
          </div>}
          {visibleGrants?.id === item.id && <ul>{visibleGrants.grants.map(grant => <li key={grant.id}>
            {grant.mailbox || grant.member_id} {grant.revoked_at != null ? ' · Revoked' : <button className="zcc-btn zcc-btn-sm" disabled={busy} onClick={() => void act(async () => { await sharing(`revoke?id=${item.id}`, { grantId: grant.id }); await showGrants(item.id); })}>Revoke recipient</button>}
          </li>)}</ul>}
        </div>)}
      </section>
      <section className={styles.card}>
        <h2>Organizations</h2>
        <p>Share your Connect account ID with an organization admin to join.</p><code>{account.accountId}</code>
        <form className={styles.inline} onSubmit={event => submit(event, async data => { await sharing('organizations', { name: data.get('name') }); await refresh(); })}>
          <label>Organization name<input name="name" maxLength={80} required /></label><button className="zcc-btn" disabled={busy}>Create organization</button>
        </form>
        {org?.role === 'admin' && <>
          <h3>{org.name}</h3>
          <form className={styles.inline} onSubmit={event => submit(event, async data => {
            await sharing(`members?id=${org.id}`, { userId: data.get('id'), email: data.get('email'), role: data.get('administrator') ? 'admin' : 'member' });
            setMembers((await sharing<{ members: Member[] }>(`members?id=${org.id}`)).members);
          })}>
            <label>Member account ID<input name="id" maxLength={128} required /></label>
            <label>Approved guest email<input name="email" type="email" maxLength={254} /></label>
            <label><input type="checkbox" name="administrator" />Grant admin access</label>
            <button className="zcc-btn" disabled={busy}>Save member</button>
          </form>
          <ul>{members.map(member => <li key={member.id}>{member.name || member.id}{member.role === 'admin' && ' · Admin'} {(member.role === 'member' || members.some(other => other.id !== member.id && other.role === 'admin')) && <button className="zcc-btn zcc-btn-sm" disabled={busy} onClick={() => void act(async () => {
            await sharing(`members/revoke?id=${org.id}`, { userId: member.id });
            if (member.id === account.accountId) { setOrganization(''); await refresh(); }
            else setMembers((await sharing<{ members: Member[] }>(`members?id=${org.id}`)).members);
          })}>Remove member</button>}</li>)}</ul>
        </>}
      </section>
    </>}
    {!error && !account && !signIn && <p role="status">Loading sharing settings…</p>}
  </main>;
}
