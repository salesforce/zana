'use client';

import { useState } from 'react';
import { endpoint, errorMessage, post, submit, useResource, type Act } from './collaboration';
import s from './projects.module.css';

type AgentKey = { id: string; name: string; scope: 'read' | 'write'; expiresAt: number };

export function ProjectAgentKeys({ projectId, act, busy }: { projectId: string; act: Act; busy: boolean }) {
  const [epoch, setEpoch] = useState(0);
  const [issued, setIssued] = useState<(AgentKey & { token: string }) | null>(null);
  const keys = useResource<{ keys: AgentKey[] }>(endpoint('agent-keys', { projectId }), epoch);
  return (
    <section className={s.card}>
      <h2>Agent access</h2>
      <p className={s.muted}>Give an agent a key for this Project’s files. Keys expire after 30 days.</p>
      <form
        className={s.inline}
        onSubmit={(e) =>
          submit(e, act, async (data) => {
            const key = await post<AgentKey & { token: string }>('agent-key-create', {
              projectId,
              name: data.get('name'),
              scope: data.get('scope')
            });
            setIssued(key);
            setEpoch((n) => n + 1);
          })
        }
      >
        <label>
          Agent name
          <input name="name" required maxLength={80} />
        </label>
        <label>
          File permissions
          <select name="scope" defaultValue="read">
            <option value="read">Read files</option>
            <option value="write">Read, publish, and comment</option>
          </select>
        </label>
        <button disabled={busy}>Create agent key</button>
      </form>
      {issued && (
        <div className={s.stack}>
          <label>
            Key for {issued.name}
            <input readOnly autoComplete="off" value={issued.token} onFocus={(e) => e.target.select()} />
          </label>
          <p>
            Save this key now in the agent’s secret environment as <code>ZCC_ASSET_TOKEN</code>. Run{' '}
            <code>zcc assets project</code> to check access.
          </p>
          {window.location.origin !== 'https://zana-ide.com' && (
            <p>Set <code>ZCC_ASSET_ORIGIN</code> to <code>{window.location.origin}</code> for this Connect instance.</p>
          )}
          <button onClick={() => setIssued(null)}>Hide key</button>
        </div>
      )}
      {keys.error ? (
        <p role="alert">{errorMessage(keys.error)}</p>
      ) : (
        <ul className={s.rows}>
          {keys.data?.keys?.map((key) => (
            <li key={key.id} className={s.listRow}>
              <span>
                {key.name} · {key.scope === 'write' ? 'Read and publish' : 'Read'} · Expires{' '}
                {new Date(key.expiresAt).toLocaleDateString()}
              </span>
              <button
                disabled={busy}
                onClick={() =>
                  void act(async () => {
                    await post('agent-key-revoke', { projectId, keyId: key.id });
                    setIssued((current) => (current?.id === key.id ? null : current));
                    setEpoch((n) => n + 1);
                  })
                }
              >
                Revoke key for {key.name}
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
