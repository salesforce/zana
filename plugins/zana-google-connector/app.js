const rpc = (method) => globalThis.__ZCC_PLUGIN_HOST__.callRpc('zana-google-connector', method, {});
function GoogleSettings() {
  const React = globalThis.__ZCC_HOST_REACT__;
  const [status, setStatus] = React.useState({state:'loading'});
  const [busy, setBusy] = React.useState(false);
  const [message, setMessage] = React.useState('');
  const revision = React.useRef(0);
  async function refresh() {
    const current = ++revision.current;
    let next;
    try { next = await rpc('desktop.status'); } catch { next = {state:'unavailable'}; }
    if (current === revision.current) setStatus(next);
  }
  React.useEffect(() => {
    if (status.state !== 'signing-in') return undefined;
    const timer = setInterval(() => { void refresh(); }, 2000);
    return () => clearInterval(timer);
  }, [status.state]);
  React.useEffect(() => {
    void refresh();
    const onFocus = () => { setMessage(''); void refresh(); };
    window.addEventListener('focus', onFocus);
    return () => { ++revision.current; window.removeEventListener('focus', onFocus); };
  }, []);
  async function act(disconnect) {
    setBusy(true);
    setMessage('');
    try {
      const result = await rpc(disconnect ? 'desktop.disconnect' : 'desktop.connect');
      if (!disconnect && result.state === 'signing-in') {
        setMessage('Finish signing in to Zana in your browser. Authorization opens next.');
        setStatus({state:'signing-in'});
        return;
      }
      if (result.state !== (disconnect ? 'disconnected' : 'opened')) throw new Error();
      if (disconnect) await refresh();
      else setMessage('Finish authorization in your browser, then return to Zana.');
    } catch {
      setMessage(disconnect ? 'Could not disconnect Google Calendar. Try again.' : 'Could not start authorization. Try again.');
    } finally { setBusy(false); }
  }
  const el = React.createElement;
  const connected = status.state === 'connected';
  return el('section', {'aria-label':'Google Calendar'},
    el('h3', null, 'Google Calendar'),
    el('p', null, connected ? 'Connected as ' + status.account : 'Read events from your primary calendar in your agenda and authorized agent conversations.'),
    el('button', {type:'button', className:'btn', disabled:busy || status.state === 'loading' || status.state === 'signing-in', onClick:() => act(false)},
      connected ? 'Reconnect Google Calendar' : 'Authorize Google Calendar'),
    connected && el('button', {type:'button', className:'btn', disabled:busy, onClick:() => act(true)}, 'Disconnect'),
    el('p', {role:'status'}, message || (status.state === 'unavailable' ? 'The Google connection is temporarily unavailable.' : '')));
}
export default {
  __zccPluginApp:true,
  setup(app) {
    app.slots.settingsSection({id:'zana-google-connector',title:'Zana Google Connector',component:GoogleSettings});
  }
};
