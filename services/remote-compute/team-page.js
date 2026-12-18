'use strict';

const element = id => document.getElementById(id);
const main = document.querySelector('main');
let session;
let selected;

function append(parent, tag, text) {
  const node = document.createElement(tag);
  node.textContent = text;
  parent.append(node);
  return node;
}

function closeRoom() {
  closeAccess();
  selected?.controller.abort();
  clearTimeout(selected?.timer);
  selected = undefined;
  main.classList.remove('detail');
  element('room').hidden = true;
  element('title').textContent = 'Choose a room to watch';
  element('live').textContent = '';
  element('text').value = '';
  element('peopleSearch').value = '';
  element('members').scrollTop = 0;
  for (const id of ['context', 'accessNotice', 'phase', 'run', 'progress', 'members', 'presence', 'queue', 'count', 'events', 'notice', 'gap']) {
    element(id).replaceChildren();
  }
}

function lock(message = '') {
  closeRoom();
  session?.drafts.clear();
  session?.controller.abort();
  clearTimeout(session?.timer);
  session = undefined;
  element('search').value = '';
  element('rooms').replaceChildren();
  element('queued').textContent = 'Queue';
  element('binding').textContent = 'Private remote work';
  element('message').textContent = message;
  main.hidden = element('controls').hidden = true;
  element('login').hidden = false;
  element('login').reset();
  element('project').focus();
}

async function request(scope, command) {
  const { project, target, key } = session;
  const signal = AbortSignal.any([scope.controller.signal, AbortSignal.timeout(30000)]);
  const response = await fetch('/device/team', {
    method: 'POST', credentials: 'omit', redirect: 'error', cache: 'no-store', mode: 'same-origin', signal,
    // WebKit otherwise sends Origin: null for this POST under the page's no-referrer policy.
    referrerPolicy: 'strict-origin',
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    body: JSON.stringify({ project, target, command })
  });
  if (response.status === 409 && command.action === 'watch' && response.headers.get('x-team-watch') === 'busy') return null;
  if (response.status === 409 && ['comment', 'set-controls', 'restrict', 'invite-peer', 'remove-peer'].includes(command.action)) return null;
  if (!response.ok) throw new Error('Unavailable');
  const result = await response.json();
  signal.throwIfAborted();
  return result;
}

async function safely(scope, operation) {
  try {
    await operation();
  } catch {
    if (!scope.controller.signal.aborted) {
      lock('Team access unavailable. Check the tunnel, grant and room access. Reconnect and check history before retrying any changes.');
    }
  }
}

function showRooms() {
  const list = element('rooms');
  const focused = list.contains(document.activeElement) ? document.activeElement.dataset.room : undefined;
  const queued = session.threads.filter(room => room.queued || room.phase === 'queued');
  const query = element('search').value.trim().toLowerCase();
  const rows = (session.queueOnly ? queued : session.threads).filter(room => room.title.toLowerCase().includes(query));
  element('all').ariaPressed = String(!session.queueOnly);
  element('queued').ariaPressed = String(session.queueOnly);
  element('queued').textContent = `Queue · ${queued.length}`;
  list.replaceChildren();
  if (!rows.length) list.textContent = query ? 'No matching rooms.' : session.queueOnly ? 'No queued work.' : 'No rooms shared yet.';
  for (const room of rows) {
    const button = append(list, 'button', room.title);
    button.dataset.room = room.id;
    button.ariaPressed = String(selected?.id === room.id);
    append(button, 'small', [room.phase ?? 'Idle', room.queued && 'Follow-up queued', room.unread && 'Unread'].filter(Boolean).join(' · '));
    button.onclick = () => choose(room.id);
    if (focused === room.id) button.focus({ preventScroll: true });
  }
}

function avatar(row, member, fallback) {
  const initials = (member?.name || fallback).trim().split(/\s+/).slice(0, 2).map(word => Array.from(word)[0]).join('');
  const icon = append(row, 'span', initials.toUpperCase());
  icon.className = 'avatar';
  icon.setAttribute('aria-hidden', 'true');
  icon.dataset.tone = String(selected.room.members.indexOf(member) % 4);
  return icon;
}

function showMembers(room) {
  const list = element('members');
  const focused = list.contains(document.activeElement) && document.activeElement.dataset.member;
  const filter = element('peopleSearch');
  filter.hidden = room.members.length <= 6;
  if (filter.hidden) filter.value = '';
  const query = filter.value.trim().toLowerCase();
  list.replaceChildren();
  for (const member of room.members) {
    if (query && ![member.name, member.userId].some(value => value.toLowerCase().includes(query))) continue;
    const row = append(list, 'li', '');
    row.className = 'member';
    const icon = avatar(row, member, member.userId);
    const info = append(row, 'div', '');
    const here = room.viewing.includes(member.userId);
    if (here) icon.classList.add('present');
    const name = append(info, 'strong', member.name || member.userId);
    name.title = member.userId;
    if (room.members.some(other => other !== member && other.name === member.name)) name.append(` · ${member.userId}`);
    if (member.self) name.append(' (you)');
    if (here) name.setAttribute('aria-label', `${name.textContent}, viewing`);
    const roles = [member.userId === room.owner && 'Manages sharing', member.userId === room.driver && 'Controls runs'];
    if (roles.some(Boolean)) append(info, 'small', roles.filter(Boolean).join(' · '));
    const abilities = [...controlNames].filter(([key]) => member.controls?.includes(key)).map(([, label]) => label);
    if (member.parallel) abilities.push('Parallel thread');
    append(info, 'small', abilities.join(' · ') || (member.scope === 'review' ? 'Read and comment · Review grant'
      : member.needsMachineAccess ? 'Requires machine access for controls' : 'Read and comment'));
    if (member.canEditControls || member.canClearControls || member.canEditParallel) {
      const edit = append(row, 'button', 'Access');
      edit.className = 'edit';
      edit.dataset.member = member.grantId;
      edit.setAttribute('aria-label', `Edit access for ${member.name} (${member.userId})`);
      edit.onclick = () => editAccess(member);
      if (focused === member.grantId) edit.focus({ preventScroll: true });
    }
  }
  if (!list.childElementCount) append(list, 'li', 'No matching members.');
}

element('peopleSearch').oninput = () => showMembers(selected.room);

const controlNames = new Map([['steer', 'Steer'], ['answer', 'Answer questions'], ['approve', 'Decide approvals']]);

function showEvents(page) {
  const events = element('events');
  const labels = new Map([['comment', 'Comment'], ['create', 'Room created'], ['create-machine', 'Machine room created'],
    ['send', 'Sent to agent'], ['run-machine', 'Sent to agent'], ['share', 'Added member'], ['unshare', 'Removed member'],
    ['queue', 'Queued follow-up'], ['set-controls', 'Updated controls'], ['restrict', 'Cleared controls'],
    ['invite-peer', 'Allowed parallel thread'], ['remove-peer', 'Removed parallel access']]);
  events.replaceChildren();
  for (const event of page.events) {
    const row = append(events, 'div', '');
    row.className = 'event';
    const actor = selected.room.members.find(member => member.userId === event.actor);
    avatar(row, actor, event.actor);
    const info = append(row, 'div', '');
    const label = append(info, 'strong', actor?.name || event.actor);
    label.title = event.actor;
    const at = new Date(event.at);
    const time = append(info, 'time', at.toLocaleTimeString([], {hour:'2-digit', minute:'2-digit'}));
    time.title = at.toLocaleString();
    time.dateTime = at.toISOString();
    const action = labels.get(event.action) ?? event.action.replaceAll('-', ' ');
    const recipient = selected.room.members.find(member => member.userId === event.recipient);
    if (event.action !== 'comment') {
      const meta = append(info, 'small', [action, event.delivery, recipient?.name || event.recipient].filter(Boolean).join(' · '));
      if (event.recipient) meta.title = event.recipient;
    }
    if (event.text) {
      const body = event.action === 'set-controls' ? event.text.split(',').map(key => controlNames.get(key) ?? key).join(' · ') : event.text;
      append(info, 'div', body).className = 'body';
    }
    if (event.run) {
      const details = append(info, 'details', '');
      append(details, 'summary', event.phase ? `Run · ${event.phase}` : 'Run');
      append(details, 'small', event.run);
    }
    if (event.summary) append(info, 'div', event.summary).className = 'body';
  }
  selected.before = page.nextBefore;
  element('older').hidden = !page.nextBefore;
  element('latest').hidden = !selected.browsing;
  element('composer').hidden = selected.browsing;
}

async function openRoom(view) {
  const stamp = ++view.stamp;
  const room = await request(view, { action: 'open', id: view.id });
  if (view !== selected || stamp !== view.stamp) return;
  if (room.id !== view.id) throw new Error('Unexpected room');
  if (room.run !== view.room?.run || room.phase !== view.room?.phase) element('progress').replaceChildren();
  if (!view.room) {
    const draft = session.drafts.get(view.id);
    if (draft) {
      view.draftVersion = draft.version;
      element('text').value = draft.text;
      if (draft.pending) element('notice').textContent = 'Delivery uncertain. Check activity before posting again.';
    }
  }
  view.room = room;
  element('title').textContent = room.title;
  element('room').hidden = false;
  element('phase').textContent = room.phase ?? 'Idle';
  element('phase').dataset.state = room.phase ?? 'idle';
  element('context').textContent = [session.target, room.machine && `Machine ${room.machine.state}`].filter(Boolean).join(' · ');
  element('run').textContent = `Room v${room.version} · ${room.run ?? 'No run yet'}`;
  element('presence').textContent = `Members · ${room.members.length} · ${room.viewing.length} viewing`;
  showMembers(room);
  if (view.editor) updateEditor();
  element('count').textContent = `Queued follow-ups · ${room.queue.length}`;
  element('queue').replaceChildren();
  for (const item of room.queue) append(element('queue'), 'li', item);
  if (!room.queue.length) append(element('queue'), 'li', 'No follow-ups pending.');
  if (!view.browsing) showEvents(room);
  session.threads = session.threads.map(item => item.id === room.id
    ? { id: room.id, title: room.title, phase: room.phase, queued: room.queued } : item);
  showRooms();
}

async function watch(view) {
  const batch = await request(view, { action: 'watch', id: view.id, cursor: view.cursor });
  if (view !== selected) return;
  if (!batch) {
    // One long poll per grant and room. Recheck access and refresh the snapshot while another tab watches.
    await openRoom(view);
    if (view !== selected) return;
    element('live').textContent = 'Polling';
    view.timer = setTimeout(() => safely(view, () => watch(view)), 2500);
    return;
  }
  if (batch.id !== view.id || !Number.isSafeInteger(batch.cursor) || batch.cursor < view.cursor) throw new Error('Invalid watch');
  view.cursor = batch.cursor;
  if (batch.gap) element('gap').textContent = 'Some live updates expired. Use activity history to review room changes.';
  const room = view.room;
  if (batch.gap || batch.version > room.version || batch.phase !== room.phase || batch.run !== room.run) {
    await openRoom(view);
    if (view !== selected) return;
  }
  for (const event of batch.events) {
    if (event.action === 'progress' && event.run === view.room.run && event.phase === view.room.phase) {
      element('progress').textContent = [event.summary, ...(event.previews ?? [])].filter(Boolean).join('\n');
    }
  }
  element('live').textContent = batch.hasMore ? 'Catching up…' : '● Live';
  view.timer = setTimeout(() => safely(view, () => watch(view)), 500);
}

function choose(id) {
  if (selected?.id === id) return;
  closeRoom();
  const view = { id, cursor: 0, stamp: 0, controller: new AbortController() };
  selected = view;
  showRooms();
  main.classList.add('detail');
  element('title').textContent = 'Opening room…';
  element('title').focus({ preventScroll: true });
  window.scrollTo(0, 0);
  element('pending').open = session.queueOnly;
  element('details').open = false;
  element('audience').open = matchMedia('(min-width:961px)').matches;
  element('older').disabled = element('post').disabled = element('text').readOnly = false;
  element('live').textContent = 'Connecting…';
  safely(view, async () => {
    await openRoom(view);
    if (view === selected) await watch(view);
  });
}

function refresh() {
  const current = session;
  clearTimeout(current.timer);
  element('refresh').disabled = true;
  safely(current, async () => {
    const { threads } = await request(current, { action: 'list' });
    if (current !== session) return;
    current.threads = threads;
    const visible = new Set(threads.map(room => room.id));
    for (const id of current.drafts.keys()) if (!visible.has(id)) current.drafts.delete(id);
    if (selected && !threads.some(room => room.id === selected.id)) closeRoom();
    showRooms();
    main.hidden = false;
    element('message').textContent = '';
    element('refresh').disabled = false;
    if (selected?.room) {
      const view = selected;
      safely(view, () => openRoom(view));
    }
    current.timer = setTimeout(refresh, 20000);
  });
}

element('login').onsubmit = event => {
  event.preventDefault();
  const project = element('project').value.trim();
  const target = element('target').value.trim();
  const key = element('key').value.trim();
  element('key').value = '';
  const name = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,79}$/;
  if (!name.test(project) || !name.test(target) || !/^zrw_[a-f0-9]{64}$/.test(key)) {
    element('message').textContent = 'Enter your local Project ID, target and a Connect work key (zrw_…).';
    return;
  }
  session = { project, target, key, drafts: new Map(), queueOnly: false, controller: new AbortController() };
  element('login').hidden = true;
  element('controls').hidden = false;
  element('binding').textContent = `${project} · ${target}`;
  element('message').textContent = 'Loading shared rooms…';
  refresh();
};

element('older').onclick = () => {
  const view = selected;
  view.browsing = true;
  element('older').disabled = true;
  safely(view, async () => {
    const page = await request(view, { action: 'history', id: view.id, before: view.before });
    if (view !== selected) return;
    element('older').disabled = false;
    if (view.browsing) showEvents(page);
  });
};
element('latest').onclick = () => {
  selected.browsing = false;
  showEvents(selected.room);
};
element('text').oninput = event => {
  selected.draftVersion = event.target.value.trim() ? selected.draftVersion ?? selected.room.version : undefined;
  if (selected.draftVersion) session.drafts.set(selected.id, { version: selected.draftVersion, text: event.target.value });
  else session.drafts.delete(selected.id);
  element('notice').textContent = '';
};
element('composer').onsubmit = event => {
  event.preventDefault();
  const view = selected;
  const text = element('text').value.trim();
  if (!text || element('post').disabled) return;
  element('post').disabled = element('text').readOnly = true;
  element('notice').textContent = 'Posting…';
  safely(view, async () => {
    const version = view.draftVersion ?? view.room.version;
    session.drafts.set(view.id, { version, text: element('text').value, pending: true });
    const result = await request(view, { action: 'comment', id: view.id, version, requestId: crypto.randomUUID(), text });
    if (view !== selected) return;
    if (result) {
      element('text').value = '';
      session.drafts.delete(view.id);
    }
    await openRoom(view);
    if (view !== selected) return;
    element('notice').textContent = result ? 'Comment posted.' : 'Not posted. Review the latest activity before trying again.';
    view.draftVersion = result ? undefined : view.room.version;
    if (!result) session.drafts.set(view.id, { version: view.room.version, text: element('text').value });
    element('post').disabled = element('text').readOnly = false;
  });
};
element('all').onclick = () => { session.queueOnly = false; showRooms(); };
element('queued').onclick = () => { session.queueOnly = true; showRooms(); };
element('back').onclick = () => { closeRoom(); showRooms(); element('all').focus(); };
element('refresh').onclick = refresh;
element('lock').onclick = () => lock();
window.addEventListener('pagehide', () => lock());

element('search').oninput = showRooms;

const dialog = element('access');
const boxes = [...dialog.querySelectorAll('input')];

function closeAccess() {
  const focus = dialog.open && selected?.editor?.member.grantId;
  dialog.close();
  if (selected) selected.editor = undefined;
  if (focus) {
    const trigger = [...element('members').querySelectorAll('button')].find(button => button.dataset.member === focus);
    (trigger || element('presence')).focus({ preventScroll: true });
  }
  for (const id of ['person', 'scope', 'peer', 'warning']) element(id).textContent = '';
  for (const box of boxes) box.checked = false;
}

function editAccess(member) {
  const { version, run } = selected.room;
  selected.editor = { member, version, run };
  element('accessNotice').textContent = '';
  element('person').textContent = `${member.name} · ${member.userId}`;
  element('scope').textContent = `${selected.room.title} · Current run only. Room members keep read and comment access.`;
  for (const box of boxes) box.checked = member.controls.includes(box.value);
  element('parallel').hidden = !member.canEditParallel;
  updateEditor();
  dialog.showModal();
}

function updateEditor() {
  const { editor, room } = selected;
  const { member, run, version, busy } = editor;
  const current = room.members.find(item => item.grantId === member.grantId);
  if (room.version !== version || room.run !== run || current?.userId !== member.userId ||
      current.canClearControls !== member.canClearControls || current.canEditControls !== member.canEditControls || current.canEditParallel !== member.canEditParallel) {
    editor.stale = true;
  }
  const disabled = busy || editor.stale;
  const dirty = boxes.some(box => box.checked !== member.controls.includes(box.value));
  for (const box of boxes) box.disabled = !!disabled || !member.canEditControls;
  const checked = boxes.some(box => box.checked);
  const clearOnly = !member.canEditControls && member.canClearControls;
  element('save').disabled = !!disabled || !dirty || (!member.canEditControls && !(clearOnly && !checked));
  element('clear').disabled = !!disabled || (!member.canEditControls && !clearOnly) || !checked;
  element('save').textContent = !checked && dirty ? 'Remove controls' : 'Save controls';
  if (dirty || editor.stale) editor.confirmRemoval = false;
  element('confirmRemoval').hidden = !editor.confirmRemoval;
  element('peer').hidden = !!editor.confirmRemoval;
  element('confirmRemoval').disabled = !!disabled;
  element('peer').textContent = member.parallel ? 'Remove parallel access' : 'Allow parallel thread';
  element('peer').disabled = !!disabled || !member.canEditParallel || dirty;
  element('cancel').disabled = !!busy;
  element('warning').textContent = busy ? 'Saving…' : editor.stale ? 'Room changed. Close and reopen access to review the latest settings.'
    : editor.confirmRemoval ? `This stops active parallel work for ${member.name}. Close to cancel.`
    : clearOnly ? 'Only removing controls is available at the room history limit.'
    : dirty && member.canEditParallel ? 'Save or discard control changes before changing parallel access.' : '';
}

function saveAccess(parallel) {
  const view = selected;
  const { editor } = view;
  const { member, run, version } = editor;
  if (element(parallel ? 'peer' : 'save').disabled) return;
  if (parallel && member.parallel && !editor.confirmRemoval) {
    editor.confirmRemoval = true;
    updateEditor();
    element('confirmRemoval').focus();
    return;
  }
  const controls = boxes.filter(box => box.checked).map(box => box.value);
  const action = parallel ? (member.parallel ? 'remove-peer' : 'invite-peer') : (controls.length ? 'set-controls' : 'restrict');
  editor.busy = true;
  updateEditor();
  safely(view, async () => {
    const result = await request(view, { action, id: view.id, run, version, userId: member.userId,
      requestId: crypto.randomUUID(), ...(action === 'set-controls' && { controls }) });
    if (selected !== view) return;
    closeAccess();
    element('accessNotice').textContent = result ? `Access updated for ${member.name}.` : 'Change rejected. Review current access before retrying.';
    await openRoom(view);
  });
}

dialog.oncancel = event => {
  event.preventDefault();
  if (!selected.editor.busy) closeAccess();
};
element('cancel').onclick = closeAccess;
element('clear').onclick = () => {
  for (const box of boxes) box.checked = false;
  updateEditor();
};
dialog.onchange = updateEditor;
element('save').onclick = () => saveAccess(false);
element('peer').onclick = () => saveAccess(true);
element('confirmRemoval').onclick = () => saveAccess(true);
