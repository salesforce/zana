'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { marked } from 'marked';
import { sharing, SharingError } from '../../sharing-api';
import styles from '../../sharing.module.css';

type Snapshot = { title: string; format: 'html' | 'md'; content: string };
const CSP = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; form-action 'none'; base-uri 'none'";

function saveSnapshot(snapshot: Snapshot) {
  const url = URL.createObjectURL(new Blob([snapshot.content], { type: 'application/octet-stream' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = `${snapshot.title.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')}.${snapshot.format}`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function Viewer({ id, googleEnabled }: { id: string; googleEnabled: boolean }) {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [phase, setPhase] = useState<'loading' | 'verify' | 'view' | 'unavailable'>('loading');
  const [attempt, setAttempt] = useState('');
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const route = `share/${id}`;
  const returnTo = encodeURIComponent(`/artifacts/${route}/`);

  useEffect(() => {
    let active = true;
    void sharing<Snapshot>(route).then(value => {
      if (active) { setSnapshot(value); setPhase('view'); }
    }, error => {
      if (active) setPhase(error instanceof SharingError && error.status === 404 ? 'verify' : 'unavailable');
    });
    return () => { active = false; };
  }, [route]);

  async function submit(event: FormEvent<HTMLFormElement>, verify: boolean) {
    event.preventDefault();
    const value = new FormData(event.currentTarget);
    setError('');
    setPending(true);
    try {
      if (verify) {
        await sharing(`${route}/verify`, { attempt, code: value.get('code') });
        setSnapshot(await sharing<Snapshot>(route));
        setPhase('view');
      } else {
        const result = await sharing<{ attempt: string }>(`${route}/code`, { email: value.get('email') });
        setAttempt(result.attempt);
      }
    } catch {
      setError(verify ? 'That code could not open the artifact. Check the code or request a new one.' : 'Could not request a code. Try again later.');
    } finally { setPending(false); }
  }

  return <main className={`wrap ${styles.page}`}>
    <h1>{snapshot?.title ?? 'Shared artifact'}</h1>
    {phase === 'loading' && <p role="status">Checking access…</p>}
    {phase === 'unavailable' && <p role="alert">Hosted artifact sharing is unavailable. Try again later.</p>}
    {phase === 'verify' && <section className={styles.card}>
      <h2>Verify by email</h2>
      {error && <p role="alert">{error}</p>}
      {attempt ? <>
        <p>If this link was shared with that email address, you’ll receive an eight-digit code.</p>
        <form className={styles.fields} onSubmit={event => void submit(event, true)}>
          <label>Verification code<input name="code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{8}" maxLength={8} required /></label>
          <div className={styles.actions}><button className="zcc-btn zcc-btn-primary" disabled={pending}>Open artifact</button>
            <button className="zcc-btn" type="button" disabled={pending} onClick={() => { setAttempt(''); setError(''); }}>Use a different email</button></div>
        </form>
      </> : <>
        <p>Use the email address the publisher invited. You can open the artifact as a guest.</p>
        <form className={styles.fields} onSubmit={event => void submit(event, false)}>
          <label>Email address<input type="email" name="email" maxLength={254} autoComplete="email" required /></label>
          <button className="zcc-btn zcc-btn-primary" disabled={pending}>Email me a code</button>
        </form>
      </>}
      {!attempt && <p>Have a Connect account? {googleEnabled && <><a href={`/api/auth/google/login/?returnTo=${returnTo}`}>Sign in with Google</a>{' · '}</>}
        <a href={`/api/auth/github/login/?returnTo=${returnTo}`}>Sign in with GitHub</a></p>}
    </section>}
    {phase === 'view' && snapshot && <>
      <button className="zcc-btn" onClick={() => void sharing<Snapshot>(route).then(saveSnapshot, () => setError('You no longer have access to download this snapshot.'))}>Download snapshot</button>
      {error && <p role="alert">{error}</p>}
      <iframe className={styles.viewer} title={snapshot.title} sandbox={snapshot.format === 'html' ? 'allow-scripts' : ''} referrerPolicy="no-referrer"
        srcDoc={`<!doctype html><meta http-equiv="Content-Security-Policy" content="${CSP}">${snapshot.format === 'html' ? snapshot.content : marked.parse(snapshot.content, { async: false })}`} />
    </>}
  </main>;
}
