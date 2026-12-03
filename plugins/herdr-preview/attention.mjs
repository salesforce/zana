const stateKey = id => 'attention.' + id;
const projectKey = 'attention.projects';
const maxProjects = 40;
const terminalPattern = /^term_[A-Za-z0-9_-]{1,128}$/;
const panePattern = /^w\d{1,12}:p\d{1,12}$/;
const safeLabel = s => (s || 'Herdr agent').replace(/[^\p{Letter}\p{Number} .,()_+-]/gu, '').slice(0, 80).trim() || 'Herdr agent';
const validPane = p => panePattern.test(p?.pane_id) && terminalPattern.test(p?.terminal_id);

export function createAttention({ zcc, resolveProject, snapshot, subscribe, defaultProjectId, period = 4000 }) {
  const enrolled = new Set(), streams = new Map(), pending = new Map();
  let stopped = false, timer, cycle, position = 0;
  let saveQueue = Promise.resolve();
  const enrollment = zcc.storage.kv.get(projectKey).then(ids => {
    if (Array.isArray(ids)) for (const id of ids.slice(0, maxProjects)) if (typeof id === 'string') enrolled.add(id);
    if (defaultProjectId) enrolled.add(defaultProjectId);
  });
  function warn(error) {
    if (!stopped && error.code !== 'HERDR_OFFLINE' && error.code !== 'UNAVAILABLE_PROJECT') zcc.log.warn('Herdr Inbox monitor: ' + error.message);
  }
  async function watch(id) {
    await enrollment;
    if (enrolled.has(id)) return;
    if (enrolled.size >= maxProjects) {
      const oldest = enrolled.values().next().value;
      enrolled.delete(oldest);
      streams.get(oldest)?.handle.close();
    }
    enrolled.add(id);
    saveQueue = saveQueue.catch(() => {}).then(() => zcc.storage.kv.set(projectKey, [...enrolled]));
    await saveQueue;
  }

  // Reconciliation and stream events from the same project must observe each
  // other's persisted state. A stalled Inbox cannot grow an unlimited queue.
  function queue(projectId, work) {
    const previous = pending.get(projectId) ?? { run: Promise.resolve(), count: 0 };
    if (previous.count >= 128) return previous.run;
    previous.count++;
    const run = previous.run.then(() => stopped ? undefined : work()).catch(warn);
    previous.run = run;
    pending.set(projectId, previous);
    return run.finally(() => {
      previous.count--;
      if (previous.run === run) pending.delete(projectId);
    });
  }

  async function record(projectId, panes, full, agents = new Map()) {
    if (stopped) return;
    const seen = (await zcc.storage.kv.get(stateKey(projectId))) ?? {};
    const markers = { ...seen };
    const ids = new Set(panes.map(p => p.pane_id));
    if (full) for (const id of Object.keys(markers)) if (!ids.has(id)) delete markers[id];
    const pushes = [];
    for (const pane of panes) {
      if (!validPane(pane)) continue;
      if (pane.agent_status !== 'blocked') { delete markers[pane.pane_id]; continue; }
      const terminalId = pane.terminal_id;
      const seq = agents.get(pane.pane_id)?.state_change_seq;
      const [oldId, oldSeq] = String(markers[pane.pane_id] ?? '').split('/');
      markers[pane.pane_id] = terminalId + '/' + (seq ?? (oldId === terminalId ? oldSeq : undefined) ?? 'blocked');
      if (oldId !== terminalId || (seq !== undefined && oldSeq !== 'blocked' && oldSeq !== String(seq))) pushes.push(pane);
    }
    if (JSON.stringify(markers) === JSON.stringify(seen)) return;
    // Mark immediately before each dispatch so an uncertain response cannot
    // duplicate a notice, and independent panes still get their own attempt.
    for (const pane of pushes) delete markers[pane.pane_id];
    await zcc.storage.kv.set(stateKey(projectId), { ...markers });
    for (const pane of pushes) {
      if (stopped) return;
      markers[pane.pane_id] = pane.terminal_id + '/' + (agents.get(pane.pane_id)?.state_change_seq ?? 'blocked');
      await zcc.storage.kv.set(stateKey(projectId), { ...markers });
      const href = 'zana://plugin/' + zcc.pluginId + '/pane?d=' + encodeURIComponent(projectId + '/' + pane.pane_id + '/' + pane.terminal_id);
      try {
        await zcc.sdk.inbox.push({ projectId, comments: safeLabel(pane.display_agent || pane.agent || pane.label) + ' is waiting for input. [Open pane](' + href + ')' });
      } catch {
        zcc.log.warn('Herdr could not confirm delivery of an Inbox request.');
      }
    }
  }

  async function observe(endpoint, data) {
    if (stopped || !subscribe || !enrolled.has(endpoint.id)) return;
    const panes = new Map(data.panes.slice(0, 200).filter(validPane).map(p => [p.pane_id, p]));
    const signature = endpoint.socket + '\0' + [...panes.values()].map(p => p.terminal_id).join('/');
    const current = streams.get(endpoint.id);
    if (current?.signature === signature) return current.handle.ready;
    current?.handle.close();
    const entry = { signature };
    entry.handle = subscribe(endpoint, [...panes.keys()], frame => {
      if (stopped || streams.get(endpoint.id) !== entry) return;
      if (['pane.created','pane.closed'].includes(frame.event)) {
        void queue(endpoint.id, () => scan(endpoint.id));
      } else if (frame.event === 'pane.agent_status_changed') {
        const pane = panes.get(frame.data.pane_id);
        if (pane) {
          // The raw event carries the actual transition even when process
          // detection clears it on the following frame.
          const updated = { ...pane, agent: frame.data.agent || pane.agent, agent_status: frame.data.agent_status };
          void queue(endpoint.id, () => record(endpoint.id, [updated], false));
        }
      }
    }, () => { if (streams.get(endpoint.id) === entry) streams.delete(endpoint.id); });
    streams.set(endpoint.id, entry);
    return entry.handle.ready;
  }
  async function scan(id) {
    const endpoint = await resolveProject(id);
    const data = await snapshot(endpoint);
    if (stopped) return;
    await observe(endpoint, data);
    await record(id, data.panes.slice(0, 200), true, new Map(data.agents.map(agent => [agent.pane_id, agent])));
  }
  async function tick() {
    await enrollment;
    if (stopped || !enrolled.size) return;
    const ids = [...enrolled], count = Math.min(ids.length, 4);
    const batch = Array.from({ length: count }, (_, i) => ids[(position + i) % ids.length]);
    position = (position + count) % ids.length;
    await Promise.all(batch.map(id => queue(id, () => scan(id))));
  }
  function schedule() {
    if (stopped) return;
    timer = setTimeout(() => { cycle = tick().catch(warn).finally(schedule); }, period);
    timer.unref?.();
  }
  return { watch, tick, observe, start: schedule, async stop() {
    stopped = true;
    clearTimeout(timer);
    for (const entry of streams.values()) entry.handle.close();
    await cycle;
    await Promise.all([...pending.values()].map(item => item.run));
  } };
}
