import { registerRooms } from './rooms-server.js';
import { z } from 'zod';
import type { PluginApprovalRequest, ZccPluginApi } from '@zana-ai/zcc-plugin-sdk/server';
import { agentAccess, digest, nextTime } from '../../services/remote-compute/contracts.js';
import { client, clients, type DeviceStatus } from '../../services/remote-compute/client.js';
import { commands, runCli } from '../../services/remote-compute/cli.js';
import { command, type Command } from '../../services/remote-compute/device.js';

export type Snapshot = DeviceStatus & { projectName: string };

export function review(snapshot: Snapshot, request: Command): PluginApprovalRequest {
  const { device, target, projectName, access, frozen } = snapshot;
  if (access !== 'operate') throw new Error('Monitor only');
  const { action } = request;
  let subject: string;
  let summary: string;
  if (request.action === 'submit') {
    const { input } = request;
    if (frozen || input.target !== target.id || input.revision !== target.revision) throw new Error('Destination changed or frozen');
    if (input.timing && !nextTime(input.timing, Date.now())) throw new Error('No upcoming run');
    subject = input.prompt;
    summary = 'Remote execution can incur charges. Check the destination, cadence and instructions before approving.';
  } else if (request.action === 'stop') {
    const run = snapshot.runs.find(item => item.id === request.id && item.phase === request.phase);
    if (!run || (run.phase !== 'queued' && (!target.stop || (run.machine && run.machine !== 'ready')))) throw new Error('Stop unavailable');
    subject = `Stop ${request.phase} run ${request.id}`;
    summary = 'Request cancellation. This will not delete a retained machine.';
  } else {
    const schedule = snapshot.schedules.find(item => item.requestId === request.id && item.next === request.next);
    if (!schedule || schedule.paused !== (action === 'resume') || (action === 'resume' && frozen)) throw new Error('Schedule changed or unavailable');
    subject = `${action === 'resume' ? 'Resume' : 'Pause'} schedule ${request.id}`;
    summary = action === 'resume' ? 'Re-enable future billable runs using the original instructions.' : 'Cancel queued occurrences. Running tasks are not stopped.';
  }
  const when = request.action === 'submit' ? request.input.timing : undefined;
  const cadence = when ? ('at' in when ? `Once ${when.at}` : `Repeat ${when.cron} ${when.timezone}`) : action === 'submit' ? 'Now' : action;
  const targetLabel = `${projectName.slice(0, 48)} · ${target.id} · ${cadence}`;
  if (targetLabel.length > 200) throw new Error('Schedule too long for approval');
  return {
    binding: { action: `remote.${action}`, target: target.revision, targetLabel, subject,
      revision: digest([device, target, request]) },
    title: 'Review remote work', summary, details: target.description.match(/.{1,230}/g)?.slice(0, 6),
    confirmLabel: action === 'submit' ? 'Authorize remote work' : 'Confirm'
  };
}

export default function plugin(zcc: ZccPluginApi) {
  const settings = zcc.settings.define({
    port: { type: 'number', label: 'Private tunnel port', min: 1024, max: 65535, default: 18796 },
    teamClient: { type: 'string', label: 'Team client JSON from Connect login or invitation (private)', secret: true },
    deviceKey: { type: 'string', label: 'Device key from Remote work → Desktop access', secret: true },
    agentKey: { type: 'string', label: 'CLI key or JSON array of target/secret pairs. Delegated access lets all local callers run billable work and read shared results.', secret: true },
    inbox: { type: 'boolean', label: 'Send new outcomes and waiting runs to the Project Inbox', default: false }
  });
  const shutdown = new AbortController();
  registerRooms(zcc, () => settings.get(), shutdown.signal);
  zcc.cli.register({
    name: 'remote-work', summary: 'Run and follow remote jobs. Discover targets, preflight the selected destination and preserve request IDs.', commands,
    run: (argv, context) => runCli(argv, async signal => {
      const project = context.projectId;
      if (!project || !(await zcc.sdk.projects.list()).some(row => row.id === project)) throw new Error('Missing Project');
      const values = await settings.get();
      const key = typeof values.agentKey === 'string' ? values.agentKey.trim() : '';
      const credentials = key.startsWith('[') ? { grants: JSON.parse(key) } : { secret: key };
      return clients({ project, port: values.port, ...credentials }, signal);
    }, context.signal ? AbortSignal.any([shutdown.signal, context.signal]) : shutdown.signal)
  });
  const configured = async () => {
    const values = await settings.get();
    if (typeof values.deviceKey !== 'string' || !/^rw1\.[a-f0-9]{64}$/.test(values.deviceKey)) throw new Error('Pair this desktop in plugin settings');
    const port = z.number().int().min(1024).max(65535).parse(values.port ?? 18796);
    return { port, secret: values.deviceKey, inbox: values.inbox === true };
  };
  const connect = async () => {
    const config = await configured();
    const { status, send } = client(config, shutdown.signal);
    const state = await status();
    const project = (await zcc.sdk.projects.list()).find(row => row.id === state.target.project);
    if (!project || agentAccess(state.access)) throw new Error('Unknown Project or incorrect device');
    return { snapshot: { ...state, projectName: project.name }, config, send };
  };
  zcc.rpc.method('desktop.status', async () => (await connect()).snapshot);
  zcc.rpc.method('desktop.review', async raw => review((await connect()).snapshot, command.parse(raw)));
  zcc.rpc.method('desktop.execute', async raw => {
    const { token, request } = z.strictObject({ token: z.string().min(1).max(8192), request: command }).parse(raw);
    const { snapshot, config, send } = await connect();
    const { binding } = review(snapshot, request);
    if (!await zcc.ui.consumeApproval({ token, binding }) || digest(config) !== digest(await configured())) throw new Error('Approval unavailable');
    const id = request.action === 'submit' ? request.input.requestId : request.id;
    return z.object({ id: z.literal(id) }).parse(await send(request));
  });

  let checking: Promise<void> | undefined;
  const check = async () => {
    if (!(await settings.get()).inbox) return;
    const { snapshot, config } = await connect();
    const { device, target, runs } = snapshot;
    const previous = await zcc.storage.kv.get<{ device: string; seen: string[] }>('inbox');
    const events = runs.filter(run => ['waiting', 'unknown', 'failed', 'skipped', 'succeeded', 'cancelled'].includes(run.phase));
    const seen = events.map(run => `${run.id}:${run.phase}`);
    if (previous?.device === device && previous.seen.length === seen.length && seen.every((key, index) => previous.seen[index] === key)) return;
    const changes = previous?.device === device ? seen.filter(key => !previous.seen.includes(key)) : [];
    if (shutdown.signal.aborted || !config.inbox || digest(config) !== digest(await configured())) return;
    await zcc.storage.kv.set('inbox', { device, seen });
    if (changes.length && !shutdown.signal.aborted) {
      const lines = changes.slice(0, 12).map(key => `- ${key.replace(':', ' · ')}`);
      if (changes.length > lines.length) lines.push(`And ${changes.length - lines.length} more. Open Remote work for details.`);
      await zcc.sdk.inbox.push({ projectId: target.project, comments: [`Remote work · ${target.id}`, ...lines].join('\n') });
    }
  };
  const poll = () => {
    if (!checking && !shutdown.signal.aborted) checking = check().catch(() => {
      if (!shutdown.signal.aborted) zcc.log.warn('Remote work Inbox sync unavailable; check pairing and the private tunnel.');
    }).finally(() => { checking = undefined; });
  };
  const timer = setInterval(poll, 60000);
  settings.onChange(poll);
  poll();
  zcc.onDispose(async () => { clearInterval(timer); shutdown.abort(); await checking; });
}
