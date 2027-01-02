import { useEffect, useState } from 'react';
import { useRpc } from '@zana-ai/zcc-plugin-sdk/app';

export function Subscription({
  account,
  disabled,
  onComplete,
}: {
  account?: string;
  disabled: boolean;
  onComplete: () => void;
}) {
  const rpc = useRpc();
  const [flow, setFlow] = useState<{ id: string; url: string }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const check = async (cancel = false) => {
    if (!flow) return;
    const result = (await rpc.call('desktop.chatgptStatus', { id: flow.id, cancel })) as { status: string };
    return result.status;
  };
  useEffect(() => {
    if (!flow) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      const status = await check().catch(() => 'failed');
      if (!active) return;
      if (status === 'pending') {
        timer = setTimeout(poll, 1500);
        return;
      }
      setFlow(undefined);
      if (status === 'complete') onComplete();
      else setError(true);
    };
    timer = setTimeout(poll, 1500);
    return () => {
      active = false;
      clearTimeout(timer);
      void check(true).catch(() => {});
    };
  }, [flow]);
  async function connect() {
    setBusy(true);
    setError(false);
    try {
      const result = (await rpc.call('desktop.chatgptStart', account ? { id: account } : {})) as {
        id: string;
        url: string;
      };
      const url = new URL(result.url);
      if (
        url.origin !== 'https://auth.openai.com' ||
        url.pathname !== '/api/accounts/authorize' ||
        url.username ||
        url.password
      )
        throw Error();
      setFlow(result);
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div>
      {flow ? (
        <div className="zh-row">
          <a href={flow.url} rel="noreferrer noopener" target="_blank">
            Continue with ChatGPT
          </a>
          <button type="button" className="btn" onClick={() => setFlow(undefined)}>
            Cancel sign-in
          </button>
          <small role="status">Finish sign-in in the browser on this device within three minutes.</small>
        </div>
      ) : (
        <button className="btn" type="button" disabled={busy || disabled} onClick={() => void connect()}>
          {account ? 'Reconnect ChatGPT' : 'Sign in with ChatGPT'}
        </button>
      )}
      {error && (
        <p role="alert">
          Sign-in unavailable. Check plan access, unlock storage or retry on the local desktop.
        </p>
      )}
    </div>
  );
}
