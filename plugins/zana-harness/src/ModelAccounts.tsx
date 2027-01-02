import { Subscription } from './Subscription.js';
import { useEffect, useState, type FormEvent } from 'react';
import { useRpc } from '@zana-ai/zcc-plugin-sdk/app';
import { PopoverPicklist } from '@zana-ai/zcc-ui/popover-picklist';
import { PROVIDERS, providerNames, type AccountProvider, type AccountsView } from './account-types.js';

const styles = `
.zh-accounts{display:grid;gap:14px;min-width:0;font-size:13px}
.zh-accounts :is(p,strong){margin:0;overflow-wrap:anywhere}
.zh-accounts small,.zh-accounts p{color:var(--text-muted);line-height:1.5}
.zh-accounts .zh-list{border:1px solid var(--border);border-radius:10px;overflow:hidden}
.zh-accounts .zh-card{display:grid;gap:10px;padding:14px}
.zh-accounts .zh-card+.zh-card{border-top:1px solid var(--border)}
.zh-accounts .zh-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.zh-accounts .zh-name{min-width:0;flex:1 1 145px;overflow-wrap:anywhere}
.zh-accounts .zh-active{font-size:12px;font-weight:600;color:var(--text)}
.zh-accounts .zh-form{display:grid;gap:10px;background:var(--bg-base);padding:12px;border-radius:8px}
.zh-accounts .zh-form label{display:grid;gap:5px;font-size:12px}
.zh-accounts input{min-width:0;width:100%;font:inherit;color:inherit;background:var(--bg-panel);border:1px solid var(--border);border-radius:6px;padding:8px;box-sizing:border-box}
.zh-accounts .zh-warning{color:var(--danger,var(--text));overflow-wrap:anywhere}
.zh-accounts .zh-picker{width:100%;justify-content:space-between;min-width:0}
`;

type Change =
  | { action: 'add'; provider: AccountProvider; label: string; key: string }
  | { action: 'fallback'; id: string; to: string | null }
  | { action: 'remove' | 'select'; id: string }
  | { action: 'model'; model: string | null };

export function ModelAccounts() {
  const rpc = useRpc();
  const [view, setView] = useState<AccountsView>();
  const [adding, setAdding] = useState<AccountProvider>();
  const [removing, setRemoving] = useState<string>();
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  useEffect(() => {
    let active = true;
    rpc
      .call('desktop.accountsList')
      .then((result) => {
        if (active) setView(result as AccountsView);
      })
      .catch(() => {
        if (active) setError('Open Zana desktop and unlock protected storage, then refresh.');
      })
      .finally(() => {
        if (active) setBusy(false);
      });
    return () => {
      active = false;
    };
  }, [rpc]);

  async function refresh(change?: Change, manual = false) {
    if (busy) return;
    setBusy(true);
    setError('');
    setNotice('');
    setRemoving(undefined);
    setAdding(undefined);
    if (change) {
      try {
        await rpc.call('desktop.accountsUpdate', { ...change, revision: view?.revision });
        setNotice('Saved. Refresh the model picker in a new thread to use the latest settings.');
      } catch {
        setError(
          'Could not confirm this change. Review the saved accounts and refresh before trying again. Use a unique label and check that protected storage is unlocked.',
        );
      }
    }
    try {
      setView(
        (await (manual
          ? rpc.call('desktop.accountsList', { refresh: true })
          : rpc.call('desktop.accountsList'))) as AccountsView,
      );
    } catch {
      setView(undefined);
      setError('Open Zana desktop and unlock protected storage, then refresh.');
    } finally {
      setBusy(false);
    }
  }

  function save(event: FormEvent<HTMLFormElement>, provider: AccountProvider) {
    event.preventDefault();
    const form = event.currentTarget;
    const key = (form.elements.namedItem('key') as HTMLInputElement).value.trim();
    const label = (form.elements.namedItem('label') as HTMLInputElement).value.trim();
    form.reset();
    void refresh({ action: 'add', provider, label, key });
  }

  return (
    <div className="zh-accounts">
      <style>{styles}</style>
      <div className="zh-row">
        <p className="zh-name">
          Keys are encrypted on this device. New threads use the selected defaults. Existing threads keep
          their accounts. Choose a labeled model to switch on the next turn. API usage may incur charges.
        </p>
        <button type="button" className="btn" disabled={busy} onClick={() => void refresh(undefined, true)}>
          Refresh models
        </button>
      </div>
      {view?.remote && (
        <p role="status">
          Model catalog · {view.remote.source} ·{' '}
          {view.remote.checkedAt ? new Date(view.remote.checkedAt).toLocaleString() : 'Bundled models'}
          {view.remote.failed ? ' · Refresh failed, using last available models' : ''}
        </p>
      )}
      {busy && <p role="status">Loading account settings…</p>}
      {error && (
        <p role="alert" className="zh-warning">
          {error}
        </p>
      )}
      {notice && <p role="status">{notice}</p>}
      {view && (
        <>
          {!view.canSave && (
            <p role="alert">
              Protected storage is unavailable. Unlock this device’s keychain or configure an API key on the
              Zana server.
            </p>
          )}
          {!view.catalogAvailable ? (
            <p role="alert">The model list is unavailable. Reload Zana Harness and try again.</p>
          ) : (
            view.models.length === 0 && (
              <p role="status">Add an API key to make models available. CLI subscriptions are separate.</p>
            )
          )}
          <div className="zh-list">
            {PROVIDERS.map((provider) => {
              const name = providerNames[provider];
              const accounts = view.accounts.filter((row) => row.provider === provider);
              const active = accounts.find((row) => row.selected);
              const count = view.models.filter((id) => id.startsWith(provider + '/')).length;
              return (
                <section key={provider} className="zh-card" aria-label={name}>
                  <div className="zh-row">
                    <div className="zh-name">
                      <strong>{name}</strong>
                      <p>
                        {active?.subscription
                          ? active.needsLogin
                            ? 'Sign in again'
                            : 'ChatGPT plan'
                          : active
                            ? 'Saved key'
                            : count
                              ? 'Server environment'
                              : view.catalogAvailable
                                ? 'No active key'
                                : 'Status unavailable'}
                        {count ? ' · ' + count + ' models' : ''}
                      </p>
                    </div>
                    <button
                      type="button"
                      className="btn"
                      disabled={busy || !view.canSave}
                      aria-label={'Add ' + name + ' API key'}
                      onClick={() => {
                        setAdding(provider);
                        setRemoving(undefined);
                        setError('');
                        setNotice('');
                      }}
                    >
                      Add API key
                    </button>
                  </div>
                  {provider === 'openai' && (
                    <>
                      <Subscription disabled={busy || !view.canSave} onComplete={() => void refresh()} />
                      <small>
                        Local desktop only. Eligible requests use your ChatGPT plan and available credits.{' '}
                        <a href="https://chatgpt.com/settings/usage" target="_blank" rel="noreferrer">
                          Manage usage
                        </a>
                      </small>
                    </>
                  )}
                  {provider === 'anthropic' && (
                    <small>
                      Use an Anthropic API key. Claude.ai sign-in is unavailable for third-party apps.
                    </small>
                  )}
                  {active && !active.subscription && accounts.filter((a) => !a.subscription).length > 1 && (
                    <div className="zh-form">
                      <strong>Fallback after a {name} quota refusal</strong>
                      <p>
                        Allow one retry on another API key in the same billing scope. Applies across
                        Projects using {active.label}. Explicit thread choices never switch.
                      </p>
                      <PopoverPicklist<string>
                        ariaLabel="Quota fallback account"
                        className="zh-picker"
                        value={active.fallback ?? 'off'}
                        disabled={busy}
                        options={[
                          { value: 'off', label: 'Off' },
                          ...accounts
                            .filter((a) => !a.subscription && a.id !== active.id)
                            .map((a) => ({ value: a.id, label: a.label })),
                        ]}
                        onChange={(to) =>
                          void refresh({
                            action: 'fallback',
                            id: active.id,
                            to: to === 'off' ? null : to,
                          })
                        }
                      />
                    </div>
                  )}
                  {accounts.map((row) => (
                    <div key={row.id} className="zh-row">
                      <span className="zh-name">{row.label}</span>
                      {row.subscription && (
                        <Subscription account={row.id} disabled={busy} onComplete={() => void refresh()} />
                      )}
                      {removing === row.id ? (
                        <>
                          <p>
                            {row.subscription ? 'Disconnect this plan?' : 'Remove this key?'}{' '}
                            {row.selected && 'A server environment key may become active.'}
                          </p>
                          <button
                            type="button"
                            className="btn"
                            disabled={busy}
                            onClick={() => setRemoving(undefined)}
                          >
                            Cancel
                          </button>
                          <button
                            type="button"
                            className="btn"
                            disabled={busy}
                            onClick={() => void refresh({ action: 'remove', id: row.id })}
                          >
                            Confirm removal
                          </button>
                        </>
                      ) : (
                        <>
                          {row.selected ? (
                            <span className="zh-active">Active</span>
                          ) : (
                            <button
                              type="button"
                              className="btn"
                              disabled={busy}
                              aria-label={'Use ' + row.label}
                              onClick={() => void refresh({ action: 'select', id: row.id })}
                            >
                              Use account
                            </button>
                          )}
                          <button
                            type="button"
                            className="btn"
                            disabled={busy}
                            aria-label={'Remove ' + row.label}
                            onClick={() => {
                              setRemoving(row.id);
                              setAdding(undefined);
                            }}
                          >
                            Remove
                          </button>
                        </>
                      )}
                    </div>
                  ))}
                  {adding === provider && (
                    <form className="zh-form" onSubmit={(event) => save(event, provider)}>
                      <label>
                        Account label
                        <input name="label" required maxLength={64} autoComplete="off" placeholder="Work" />
                      </label>
                      <label>
                        API key
                        <input
                          type="password"
                          name="key"
                          autoComplete="new-password"
                          required
                          minLength={8}
                          maxLength={4096}
                          spellCheck={false}
                        />
                      </label>
                      <p>
                        {active
                          ? 'Use account to switch after saving.'
                          : 'This key will take priority over the server environment.'}{' '}
                        Credentials are checked on the first request.
                      </p>
                      <div className="zh-row">
                        <button type="submit" className="btn btn-primary" disabled={busy}>
                          Save key
                        </button>
                        <button
                          type="button"
                          className="btn"
                          disabled={busy}
                          onClick={() => setAdding(undefined)}
                        >
                          Cancel
                        </button>
                      </div>
                    </form>
                  )}
                </section>
              );
            })}
          </div>
          {(view.models.length > 0 || view.defaultModel) && (
            <>
              <strong>Default model</strong>
              <PopoverPicklist<string>
                ariaLabel="Default model"
                className="zh-picker"
                value={view.defaultModel ?? 'auto'}
                options={[
                  { value: 'auto', label: 'Server default' },
                  ...view.models.map((value) => ({ value, label: value })),
                ]}
                placeholder="Saved model unavailable"
                searchable
                searchPlaceholder="Search models"
                disabled={busy || !view.canSave}
                onChange={(value) =>
                  void refresh({ action: 'model', model: value === 'auto' ? null : value })
                }
              />
              <small>
                The catalog lists bundled models for each configured provider. Your account determines which
                models you can use.
              </small>
            </>
          )}
        </>
      )}
    </div>
  );
}
