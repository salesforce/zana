const element = id => document.getElementById(id);
const dialog = document.querySelector('dialog');
let key = '';
let selected;
let pending;
let snapshot;
let syncing = false;
const reports = new Map();

async function request(path, body) {
  const response = await fetch('/' + path, {
    method: body ? 'POST' : 'GET', headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json' },
    body: JSON.stringify(body), redirect: 'error', signal: AbortSignal.timeout(60000)
  });
  if (!response.ok) throw new Error((await response.json()).error);
  return path === 'artifact' ? response.blob() : response.json();
}

function action(button, fn) {
  button.onclick = async event => {
    event.preventDefault();
    button.disabled = true;
    element('message').textContent = '';
    try { await fn(); }
    catch (error) { element('message').textContent = error.message; }
    finally { button.disabled = false; }
  };
}

function append(parent, type, text = '') {
  const node = document.createElement(type);
  node.textContent = text;
  parent.append(node);
  return node;
}

function button(parent, text, fn) {
  const node = append(parent, 'button', text);
  action(node, fn);
  return node;
}

function row(parent, title, description) {
  const entry = append(parent, 'article');
  const content = append(entry, 'div');
  append(content, 'b', title);
  append(content, 'small', description);
  return entry;
}

function showTargets() {
  element('targets').replaceChildren();
  const destination = snapshot.targets.find(item => item.id === selected);
  element('scope').textContent = destination ? `Access to ${destination.project} · ${destination.id} only. Revoking access does not cancel work.` : 'Choose a destination first.';
  element('pair').disabled = !destination;
  for (const target of snapshot.targets) {
    const entry = row(element('targets'), `${target.project} · ${target.id}`, target.description);
    const chosen = selected === target.id;
    button(entry, chosen ? 'Selected' : 'Choose', () => { selected = target.id; showTargets(); }).ariaPressed = String(chosen);
  }
}

async function mutate(path, body) {
  await request(path, body);
  await refresh();
}

async function download(id, kind) {
  const blob = await request('artifact', { id, kind });
  if (kind === 'preview') {
    const parent = element('preview');
    parent.replaceChildren();
    button(parent, 'Close static preview', () => parent.replaceChildren());
    const frame = append(parent, 'iframe');
    frame.title = 'Isolated static preview';
    frame.setAttribute('sandbox', '');
    frame.srcdoc = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; form-action 'none'; base-uri 'none'">` + await blob.text();
    frame.scrollIntoView();
  } else {
    const anchor = document.createElement('a');
    anchor.href = URL.createObjectURL(blob);
    anchor.download = `${id}.${kind}`;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(anchor.href), 10000);
  }
}

function renderRun(run) {
  const target = snapshot.targets.find(item => item.revision === run.revision);
  const entry = row(element('runs'), `${run.target} · ${run.phase}${run.machine ? ' · ' + run.machine : ''}`,
    [new Date(run.due).toLocaleString(), run.id, run.taskId, run.resourceId, run.note].filter(Boolean).join(' · '));
  const details = entry.firstChild;
  if (run.cleanup) append(details, 'small', `${run.cleanup.action} · attempt ${run.cleanup.attempts} of 4 · ${run.cleanup.next ? 'retry after ' + new Date(run.cleanup.next).toLocaleString() : 'retries stopped; reconcile manually'}`);
  if (run.result?.summary) append(details, 'pre', run.result.summary);
  if (run.notification) append(details, 'small', `Slack: ${run.notification}`);
  if (run.result?.summary && snapshot.summarize) {
    const label = append(details, 'label');
    const check = append(label, 'input');
    check.type = 'checkbox';
    check.checked = reports.get(run.id) === run.result.summary;
    check.onchange = () => check.checked ? reports.set(run.id, run.result.summary) : reports.delete(run.id);
    label.append(' Include report');
  }
  if (run.result?.branch) append(details, 'small', run.result.branch);
  if (run.result?.link) {
    const link = append(details, 'a', 'Open provider');
    link.href = run.result.link;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
  }
  const act = (action, confirm) => mutate('act', { id: run.id, action, confirm });
  const active = ['running', 'waiting', 'stopping'].includes(run.phase);
  if (run.phase === 'queued' || (target?.stop && active && run.phase !== 'stopping' && (!run.machine || run.machine === 'ready'))) {
    button(entry, 'Stop', () => act('stop'));
  }
  if (!run.cleanup?.next && (run.phase === 'unknown' || run.machine === 'unknown')) button(entry, 'Reconcile', () => act('reconcile'));
  if (run.phase === 'unknown' && !['ready', 'unknown'].includes(run.machine)) button(entry, 'Resolve manually', () => {
    const evidence = window.prompt(`Only after verifying no task is running at the provider, type: verified stopped ${run.id}`);
    if (evidence) return mutate('resolve', { id: run.id, evidence });
  });
  if (run.machine === 'ready') button(entry, 'Pause compute', () => act('suspend'));
  if (run.machine === 'paused' && active) button(entry, 'Resume lease', () => {
    if (window.confirm('Start a new billable lease?')) return act('resume');
  });
  if (run.machine === 'paused' && !active && run.phase !== 'unknown') button(entry, 'Delete machine', () => {
    if (window.confirm('Permanently destroy this machine and all unexported files? If unconfirmed, retry up to three times after checking it is still paused.')) return act('release', `delete ${run.id}`);
  });
  for (const kind of run.artifacts ?? []) button(entry, kind, () => download(run.id, kind));
}

async function refresh() {
  if (syncing) return;
  syncing = true;
  try {
    const latest = await request('status');
    if (JSON.stringify(latest) === JSON.stringify(snapshot)) return;
    snapshot = latest;
    element('login').hidden = true;
    document.querySelector('main').hidden = false;
    element('freeze').textContent = latest.frozen ? 'Resume admission' : 'Freeze admission';
    element('limit').textContent = `${latest.usage.attempts}/${latest.dailyLimit} launches or resumes today (UTC)`;
    for (const row of latest.usage.accounts) {
      const minutes = row.dailyLeaseMinutes === undefined ? '' : ` · ${row.minutes}/${row.dailyLeaseMinutes} lease minutes reserved`;
      append(element('limit'), 'span', `${row.account} · ${row.occupied}/${row.capacity} slots · ${row.attempts}/${row.dailyLimit} today${minutes}`).style.display = 'block';
    }
    element('plan').hidden = !latest.planner;
    element('notification').hidden = !latest.notifications;
    element('compare').hidden = !latest.summarize;
    for (const [id, summary] of reports) if (!latest.runs.some(run => run.id === id && run.result?.summary === summary)) reports.delete(id);
    showTargets();
    element('devices').textContent = latest.devices.length ? '' : 'No paired devices.';
    for (const device of latest.devices) {
      const entry = row(element('devices'), `${device.label} · ${device.target}`, `${device.access} · expires ${new Date(device.expires).toLocaleString()}`);
      button(entry, 'Revoke', async () => {
        hideKey();
        await mutate('revoke', { id: device.id });
      });
    }
    element('schedules').textContent = latest.schedules.length ? '' : 'No schedules yet.';
    for (const item of latest.schedules) {
      const timing = item.timing.at ?? `${item.timing.cron} · ${item.timing.timezone}`;
      const entry = row(element('schedules'), `${item.target} · ${timing}`, item.paused ? 'Paused' : item.next ? `Next: ${new Date(item.next).toLocaleString()}` : 'Finished');
      append(entry.firstChild, 'pre', item.prompt);
      const change = action => mutate('schedule', { id: item.requestId, action });
      if (item.next) button(entry, item.paused ? 'Resume' : 'Pause', () => change(item.paused ? 'resume' : 'pause'));
      if (!item.next || item.paused) button(entry, 'Remove', () => change('remove'));
    }
    element('runs').textContent = latest.runs.length ? '' : 'No runs yet.';
    for (const run of latest.runs) renderRun(run);
  } finally { syncing = false; }
}

element('login').onsubmit = async event => {
  event.preventDefault();
  key = element('key').value.trim();
  element('key').value = '';
  try { await refresh(); element('message').textContent = ''; }
  catch { key = ''; element('message').textContent = 'Connection failed. Check the operator key and service.'; }
};
let keyTimeout;
function hideKey() {
  clearTimeout(keyTimeout);
  element('secret').value = '';
  element('issued').hidden = true;
}
action(element('forget'), hideKey);
action(element('pair'), async () => {
  hideKey();
  const target = snapshot.targets.find(item => item.id === selected);
  const label = element('label').value.trim();
  const hours = Number(element('hours').value);
  const access = document.querySelector('input[name=access]:checked').id;
  if (!target || !label || !Number.isInteger(hours) || hours < 1 || hours > 720) throw new Error('Name the device and choose 1–720 hours.');
  const warning = ['agent', 'compute'].includes(access) ? ' All CLI callers sharing this key can spend without review. Scheduled work continues after expiry or revocation.' : '';
  if (!window.confirm(`Give ${label} ${access} access to ${target.project} · ${target.id} for ${hours} hours?${warning}`)) return;
  const grant = await request('pair', { target: target.id, revision: target.revision, label, hours, access });
  element('secret').value = grant.secret;
  element('issued').hidden = false;
  element('monitor').checked = true;
  keyTimeout = setTimeout(hideKey, 60000);
  await refresh();
});
action(element('logout'), () => { hideKey(); location.reload(); });
action(element('compare'), async () => {
  if (!reports.size || reports.size > 8) throw new Error('Select one to eight reports.');
  if (!window.confirm(`Send the ${reports.size} selected report texts to the configured Anthropic account? This may incur charges.`)) return;
  const rows = Array.from(reports, ([id, summary]) => ({ id, summary }));
  const result = await request('summarize', { reports: rows });
  element('comparison').textContent = rows.map((row, index) => `${index + 1}. ${row.id}`).join('\n') + '\n\n' + result.summary;
});
action(element('refresh'), refresh);
action(element('freeze'), () => mutate('control', { frozen: !snapshot.frozen }));
action(element('plan'), async () => {
  const { drafts } = await request('plan', { objective: element('prompt').value });
  element('drafts').replaceChildren();
  for (const draft of drafts) {
    const entry = row(element('drafts'), draft.target, draft.prompt);
    button(entry, 'Use draft', () => {
      selected = draft.target;
      element('prompt').value = draft.prompt;
      showTargets();
      element('prompt').focus();
    });
  }
});
action(element('review'), () => {
  const target = snapshot.targets.find(item => item.id === selected);
  const prompt = element('prompt').value.trim();
  if (!target || !prompt || snapshot.frozen) throw new Error('Choose an available destination, enter instructions and check admission.');
  const when = document.querySelector('[name=when]:checked').value;
  const timing = when === 'once' ? { at: new Date(element('at').value + 'Z').toISOString() }
    : when === 'cron' ? { cron: element('cron').value, timezone: element('timezone').value } : undefined;
  pending = { requestId: crypto.randomUUID(), target: selected, prompt, timing, revision: target.revision, notify: !element('notification').hidden && element('notify').checked };
  element('summary').textContent = [target.project, selected, target.description, JSON.stringify(timing) ?? 'Run now', prompt,
    pending.notify ? 'Slack: receipt ID and status only.' : 'No Slack notification.',
    'This authorizes remote execution and any provider charges for the selected cadence.'].join('\n\n');
  dialog.showModal();
});
action(element('back'), () => dialog.close());
action(element('confirm'), async () => {
  try {
    await mutate('submit', pending);
    element('prompt').value = '';
    dialog.close();
  } catch {
    element('summary').textContent = `Check receipt ${pending.requestId}. Confirm again only to check or send the same request.\n` + element('summary').textContent;
  }
});
setInterval(() => {
  if (key && snapshot && !document.hidden) refresh().catch(() => { element('message').textContent = 'Offline · displayed status may be stale.'; });
}, 15000);
