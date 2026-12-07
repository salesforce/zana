const rpc = (method) => globalThis.__ZCC_PLUGIN_HOST__.callRpc('google-calendar', method, {});

function GoogleCalendarSettings() {
  const React = globalThis.__ZCC_HOST_REACT__;
  const [state, setState] = React.useState('loading');
  const [busy, setBusy] = React.useState(false);
  const [message, setMessage] = React.useState('');
  React.useEffect(() => {
    let mounted = true;
    rpc('desktop.status')
      .then((result) => {
        if (mounted) setState(result.state);
      })
      .catch(() => {
        if (mounted) setState('unavailable');
      });
    return () => {
      mounted = false;
    };
  }, []);

  async function connect() {
    setBusy(true);
    setMessage('Continue with Google in your browser.');
    try {
      const result = await rpc('desktop.connect');
      if (result.state !== 'complete') throw new Error();
      const status = await rpc('desktop.status');
      setState(status.state);
      setMessage(
        status.state === 'connected' ? '' : 'Sign-in finished. Calendar access still needs authorization.',
      );
    } catch {
      setMessage('Could not complete Google Calendar setup. Try again from the desktop app.');
    } finally {
      setBusy(false);
    }
  }

  const detail =
    state === 'connected'
      ? 'Google Calendar is connected.'
      : state === 'unavailable'
        ? 'Google Calendar is temporarily unavailable.'
        : '';
  return React.createElement(
    'div',
    null,
    React.createElement(
      'p',
      null,
      'Connect your Google account to show meetings in the Sales agenda and let authorized agents read your calendar.',
    ),
    React.createElement(
      'button',
      { type: 'button', className: 'btn', disabled: busy || state === 'loading', onClick: connect },
      state === 'connected' ? 'Reconnect Google Calendar' : 'Connect Google Calendar',
    ),
    React.createElement('p', { role: 'status' }, message || detail),
  );
}

export default {
  __zccPluginApp: true,
  setup(app) {
    app.slots.settingsSection({
      id: 'google-calendar',
      title: 'Google Calendar',
      component: GoogleCalendarSettings,
    });
  },
};
