import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import type { clients, DeviceStatus } from './client.js';
import { AdmissionRefused, AssignmentConflict, agentAccess, artifactQuery, machineAction, name, nextTime, observation } from './contracts.js';
import { agentSubmission, command, scheduleMutation, type DeviceCommand } from './device.js';
import { teamArgs } from './team-contract.js';

export const commands = [
  ['team', 'people|list|create REQUEST_ID TITLE [USER_ID [MESSAGE]]|open ID|follow ID|pin ID|unpin ID|unread ID|leave ID', 'Use a Connect work key. Follow includes a snapshot of live assistant previews when available.'],
  ['team', 'watch ID [CURSOR]', 'Read a resumable batch of conversation activity. zcc streams NDJSON unless --once is set.'],
  ['team', 'set-controls ID VERSION REQUEST_ID RUN_ID USER_ID CONTROLS', 'Replace live permissions for one member. Use a comma-separated subset of steer,answer,approve. Use restrict to clear.'],
  ['team', 'collaborate|restrict ID VERSION REQUEST_ID RUN_ID USER_ID', 'Grant all live controls (including approval) or remove them for one run. Parallel threads are separate.'],
  ['team', 'pending ID RUN_ID', 'Inspect the active turn and only the requests you may resolve.'],
  ['team', 'steer ID VERSION REQUEST_ID RUN_ID TURN_ID TEXT', 'Steer only the matching live turn. Never starts a replacement.'],
  ['team', 'approve ID VERSION REQUEST_ID RUN_ID INTERACTION_ID allow-once|deny', 'Resolve the exact pending approval.'],
  ['team', 'answer ID VERSION REQUEST_ID RUN_ID INTERACTION_ID ANSWERS_JSON', 'Respond with a JSON map of question IDs to arrays of answers.'],
  ['team', 'invite-peer|remove-peer ID VERSION REQUEST_ID RUN_ID USER_ID', 'Grant or revoke independent worktree and shell access for one dedicated machine run. Trusted operators only.'],
  ['team', 'start-peer ID VERSION REQUEST_ID RUN_ID TEXT', 'Start a billable parallel thread with your own instructions on the live machine. REQUEST_ID is the peer ID.'],
  ['team', 'peer|peer-output ID PEER_ID', 'Inspect your own peer agent or read its terminal output.'],
  ['team', 'peer-read ID PEER_ID PATH', 'Read a bounded text file from your own peer worktree.'],
  ['team', 'peer-input ID VERSION REQUEST_ID RUN_ID PEER_ID TEXT', 'Run an allowlisted diagnostic in your own terminal. Never retry with a new ID.'],
  ['team', 'stop-peer ID VERSION REQUEST_ID RUN_ID PEER_ID', 'Stop and remove the peer worktree. Preserve changes first.'],
  ['team', 'share|unshare|offer ID VERSION REQUEST_ID USER_ID', 'Manage the audience or offer the next turn to a named operator.'],
  ['team', 'comment|send|queue ID VERSION REQUEST_ID TEXT', 'Comment for humans or send or queue a billable turn as the current driver.'],
  ['team', 'accept|withdraw|stop|dequeue ID VERSION REQUEST_ID', 'Accept or withdraw an offer, stop and clear the queue, or remove its first follow-up. Inspect open to confirm.'],
  ['team', 'receipt ID REQUEST_ID', 'Check your own shared thread edit after a lost reply. Never submits work. Use REQUEST_ID for both arguments on creation.'],
  ['team', 'history ID BEFORE_SEQUENCE', 'Read older shared events, newest page first. Use nextBefore until null.'],
  ['team', 'publish-patch|hide-patch ID VERSION REQUEST_ID RUN_ID', 'Let the current audience review the latest successful patch or stop sharing it.'],
  ['team', 'patch ID RUN_ID OFFSET', 'Read a published patch chunk. Start at 0, follow next and verify the complete sha256.'],
  ['team', 'machines|create-machine REQUEST_ID TITLE', 'List shared machine status or create a dedicated team conversation. No compute until run-machine.'],
  ['team', 'run-machine|queue-machine ID VERSION REQUEST_ID TEXT', 'Start a billable job on the dedicated team filesystem, restoring its saved checkout if present.'],
  ['team', 'offer-machine ID VERSION REQUEST_ID USER_ID', 'Offer control including the full team filesystem, with ignored files and caches.'],
  ['team', 'accept-machine ID VERSION REQUEST_ID', 'Accept the dedicated filesystem and exclusive control. Does not start compute.'],
  ['team', 'release-machine ID VERSION REQUEST_ID RUN_ID', 'Permanently retire a paused team checkout. Poll machines for confirmation.'],
  ['targets', '', 'List paired destinations, providers, agents, grants and capabilities. Never chooses a fallback.'],
  ['status', '', 'Check destination, revision, access, expiry and admission.'],
  ['preflight', '', 'Probe provider access and current admission limits without starting work.'],
  ['machines', '', 'List managed leases by owning run, without waking them.'],
  ['reserve', '--request-id UUID --revision SHA256', 'Create a billable sandbox without a task. Wait for available, then submit with --machine.'],
  ['machine', 'suspend|resume|reconcile RUN_ID', 'Manage owned compute. Resume a saved reservation for a new billable lease.'],
  ['artifact', 'RUN_ID patch|log [--offset BYTES]', 'Read a saved untrusted artifact chunk. Follow next and verify sha256.'],
  ['id', '', 'Generate a request UUID. Save it before submitting; never replace it on retry.'],
  ['submit', '--request-id UUID --revision SHA256 --prompt TEXT [--assignment UUID --generation N] [--machine UUID | --continue-from RUN_ID | --fork-from RUN_ID | --at ISO | --cron EXPR --timezone ZONE]', 'Submit billable work. Use a shared assignment UUID and generation 1 for exclusive unscheduled work. Continue a paused checkout or fork a saved patch into a fresh machine. Retry only the exact same request.'],
  ['runs', '', 'List runs; schedule occurrences have their own run IDs.'],
  ['schedules', '', 'List one-time and recurring schedules.'],
  ['update', 'SCHEDULE_ID --request-id UUID --revision SHA256 [--prompt TEXT] [--at ISO | --cron EXPR --timezone ZONE]', 'Change the prompt or timing for future occurrences. Keeps the current pause state.'],
  ['run-now', 'SCHEDULE_ID --request-id UUID --revision SHA256', 'Queue a billable occurrence without changing the next due time. Use runId for wait and result.'],
  ['delete', 'SCHEDULE_ID --request-id UUID', 'Delete a paused or completed schedule. Running work and retained history are not deleted.'],
  ['history', 'SCHEDULE_ID', 'List up to 100 recent occurrences, including after schedule deletion.'],
  ['show', 'UUID', 'Inspect a run or schedule and its recent occurrences.'],
  ['wait', 'RUN_ID [--timeout SECONDS]', 'Wait for completion or attention (default 30s, maximum 180s). Inspect phase.'],
  ['result', 'RUN_ID', 'Get untrusted provider output for a waiting or finished run.'],
  ['stop', 'RUN_ID', 'Stop a queued or supported active run without deleting its machine.'],
  ['pause', 'SCHEDULE_ID', 'Pause future occurrences, not running work.'],
  ['resume', 'SCHEDULE_ID', 'Resume future billable occurrences.']
].map(([name, args, summary]) => ({ name, summary, usage: `zcc remote-work ${name}${args ? ` ${args}` : ''}${['id', 'targets'].includes(name) ? '' : ' [--target ID]'} --json` }));

const flags = z.strictObject({
  '--request-id': z.uuid(), '--revision': z.string().regex(/^[a-f0-9]{64}$/), '--prompt': z.string(),
  '--at': z.string().optional(), '--cron': z.string().optional(), '--timezone': z.string().optional(), '--machine': z.uuid().optional(),
  '--assignment': z.uuid().optional(), '--generation': z.string().regex(/^[1-9][0-9]{0,15}$/).optional(),
  '--continue-from': z.uuid().optional(), '--fork-from': z.uuid().optional()
});

function parse(args: string[]) {
  const [action, ...rest] = args;
  if (action === 'team') return { action, command: teamArgs(rest) } as const;
  if (action === 'machine') {
    if (rest.length !== 2) throw new Error();
    return { action, operation: machineAction.parse(rest[0]), id: z.uuid().parse(rest[1]) } as const;
  }
  if (action === 'artifact') {
    if (rest.length !== 2 && (rest.length !== 4 || rest[2] !== '--offset' || !/^\d+$/.test(rest[3]))) throw new Error();
    return { action, ...artifactQuery.parse({ id: rest[0], kind: rest[1], offset: Number(rest[3] ?? 0) }) } as const;
  }
  if (action === 'submit' || action === 'reserve' || action === 'update' || action === 'run-now' || action === 'delete') {
    const id = action === 'submit' || action === 'reserve' ? undefined : z.uuid().parse(rest.shift());
    const options = new Map<string, string>();
    for (let index = 0; index < rest.length; index += 2) {
      const key = rest[index];
      if (!key.startsWith('--') || options.has(key) || !rest[index + 1] || rest[index + 1].startsWith('--')) throw new Error();
      options.set(key, rest[index + 1]);
    }
    if (action === 'delete') {
      const values = flags.pick({ '--request-id': true }).parse(Object.fromEntries(options));
      return scheduleMutation.parse({ action, id, requestId: values['--request-id'] });
    }
    if (action === 'reserve' || action === 'run-now') {
      const values = flags.pick({ '--request-id': true, '--revision': true }).parse(Object.fromEntries(options));
      if (action === 'run-now') return scheduleMutation.parse({ action, id, requestId: values['--request-id'], revision: values['--revision'] });
      return { action, id: values['--request-id'], revision: values['--revision'] } as const;
    }
    const values = flags.partial({ '--prompt': true }).parse(Object.fromEntries(options));
    const { '--at': at, '--cron': cron, '--timezone': timezone } = values;
    const allocation = values['--machine'];
    const previous = values['--continue-from'];
    const fork = values['--fork-from'];
    if ([at, cron, allocation, previous, fork].filter(Boolean).length > 1 || Boolean(cron) !== Boolean(timezone)) throw new Error();
    const timing = at ? { at } : cron ? { cron, timezone: timezone! } : undefined;
    const assignmentId = values['--assignment'];
    const generation = values['--generation'];
    if (!!assignmentId !== !!generation || (assignmentId && (timing || action === 'update'))) throw new Error();
    if (action === 'update') {
      if (allocation || previous || fork) throw new Error();
      const request = scheduleMutation.parse({ action, id, requestId: values['--request-id'], revision: values['--revision'], prompt: values['--prompt'], timing });
      if (request.action === 'update' && cron) nextTime(request.timing, Date.now());
      return request;
    }
    const input = agentSubmission.shape.input.omit({ target: true }).parse({
      assignment: assignmentId ? { id: assignmentId, generation: Number(generation) } : undefined,
      prompt: values['--prompt'], revision: values['--revision'], requestId: values['--request-id'], timing
    });
    if (timing && 'cron' in timing) nextTime(input.timing, Date.now());
    return { action, input, allocation, previous, fork } as const;
  }
  if (action === 'wait') {
    if (rest.length !== 1 && (rest.length !== 3 || rest[1] !== '--timeout' || !/^\d+$/.test(rest[2]))) throw new Error();
    return { action, id: z.uuid().parse(rest[0]), seconds: z.coerce.number().int().min(1).max(180).parse(rest[2] ?? 30) } as const;
  }
  if (!rest.length) return { action: z.enum(['status', 'id', 'targets', 'preflight', 'machines', 'runs', 'schedules']).parse(action) };
  if (rest.length !== 1) throw new Error();
  return { action: z.enum(['show', 'result', 'stop', 'pause', 'resume', 'history']).parse(action), id: z.uuid().parse(rest[0]) };
}

const output = (data: object, exitCode = 0) => ({ exitCode, stdout: JSON.stringify({ ok: !exitCode, ...data }) + '\n' });
const fail = (code: string, message: string, details: object = {}) => output({ error: { code, message }, ...details }, 1);
const attention = (run: DeviceStatus['runs'][number]) => ['available', 'waiting', 'unknown', 'succeeded', 'failed', 'skipped', 'cancelled'].includes(run.phase)
  || run.machine === 'paused' || run.machine === 'unknown';

type Session = ReturnType<typeof clients>;
const describe = ({ device, access, target, expires, frozen }: DeviceStatus) => ({ device, access, target, expires, frozen });

async function discover({ project, routes }: Session) {
  const targets = await Promise.all(routes.map(async route => {
    try {
      const state = await route.api.status();
      if (state.target.project !== project || state.access === 'operate' || (route.target && state.target.id !== route.target)) return null;
      return describe(state);
    } catch { return null; }
  }));
  const available = targets.filter(row => row !== null);
  const unavailable = routes.length - available.length;
  return available.length ? output({ targets: available, unavailable }) : fail('UNAVAILABLE', 'No matching paired destinations.', { unavailable });
}

export async function runCli(argv: string[], open: (signal: AbortSignal) => Promise<Session>, signal = new AbortController().signal) {
  const args = argv.at(-1) === '--json' ? argv.slice(0, -1) : argv.slice();
  if (!args.length || (args.length === 1 && ['help', '--help', '-h'].includes(args[0]))) {
    if (argv.includes('--json')) return output({ commands });
    return { exitCode: 0, stdout: `Usage: zcc remote-work <command> [--json]\n${commands.map(row => `${row.usage}\n  ${row.summary}`).join('\n')}\n` };
  }
  let parsed: ReturnType<typeof parse>;
  let target: string | undefined;
  try {
    const index = args.indexOf('--target');
    if (index >= 0) {
      if (index === 0 || ['targets', 'id'].includes(args[0]) || args.lastIndexOf('--target') !== index) throw new Error();
      target = name.parse(args[index + 1]);
      args.splice(index, 2);
    }
    parsed = parse(args);
  }
  catch { return fail('INVALID_ARGUMENT', 'Check zcc remote-work --help for required flags, UUIDs and timing.'); }
  const { action } = parsed;
  if (action === 'id') return output({ requestId: randomUUID() });
  const timeout = action === 'wait' ? AbortSignal.timeout(parsed.seconds * 1000) : undefined;
  const cancel = timeout ? AbortSignal.any([signal, timeout]) : signal;
  let pending: string | undefined;
  let last: DeviceStatus['runs'][number] | undefined;
  try {
    const session = await open(cancel);
    if (action === 'targets') return await discover(session);
    const { routes, project } = session;
    if (!target && routes.length > 1) return fail('TARGET_REQUIRED', 'Use targets and specify --target ID.');
    const route = routes.find(item => !target || !item.target || item.target === target);
    if (!route) return fail('TARGET_MISMATCH', 'No pairing for this destination.');
    const { api } = route;
    if (action === 'team') {
      const destination = target ?? route.target;
      if (!destination) return fail('TARGET_REQUIRED', 'Specify --target ID.');
      if ('requestId' in parsed.command) pending = parsed.command.requestId;
      return output({ team: await api.team({ command: parsed.command, target: destination, project }) });
    }
    const state = await api.status();
    if (state.target.project !== project) return fail('PROJECT_MISMATCH', 'Use the paired Project.');
    const expectedTarget = target ?? route.target;
    if (expectedTarget && state.target.id !== expectedTarget) return fail('TARGET_MISMATCH', 'Destination key does not match the requested target.');
    if (state.access === 'operate') return fail('WRONG_GRANT', 'Use a separate Agent CLI or monitor key.');
    const { runs, schedules } = state;
    if (action === 'status') return output(describe(state));
    if (action === 'machines') return output({ target: state.target.id, machines: runs.filter(run => run.machine ? run.machine !== 'released'
      : run.reservation && ['queued', 'preparing', 'unknown'].includes(run.phase)) });
    if (action === 'preflight') {
      if (!agentAccess(state.access)) return fail('READ_ONLY', 'Provider checks require a delegated CLI grant.');
      const probe = await api.preflight();
      const details = { target: state.target, ...probe };
      return probe.ready ? output(details) : fail('NOT_READY', 'Destination check did not pass.', details);
    }
    if (action === 'runs') return output({ runs });
    if (action === 'schedules') return output({ schedules });
    const id = action === 'submit' ? parsed.input.requestId : parsed.id!;
    const schedule = schedules.find(item => item.requestId === id);
    const run = runs.find(item => item.id === id);
    if (action === 'history') {
      const history = await api.history(id);
      if (!schedule && !history.runs.length) return fail('NOT_FOUND', 'No matching history visible to this key.', { id });
      return output(history);
    }
    if (action === 'update' || action === 'run-now' || action === 'delete') {
      if (!agentAccess(state.access)) return fail('READ_ONLY', 'Schedule changes require a delegated CLI grant.');
      if (action !== 'delete' && parsed.revision !== state.target.revision) return fail('STALE_DESTINATION', 'Review the destination again.');
      cancel.throwIfAborted();
      pending = parsed.requestId;
      const receipt = z.strictObject({ id: z.literal(id), requestId: z.literal(parsed.requestId),
        runId: action === 'run-now' ? z.literal(parsed.requestId) : z.never().optional() }).parse(await api.send(parsed));
      return output({ action, ...receipt, target: state.target.id, kind: 'schedule' });
    }
    if (action !== 'submit' && action !== 'reserve' && !run && !schedule) return fail('NOT_FOUND', 'No matching work visible to this key.', { id });
    if (action === 'show') return output(schedule ? { schedule, runs: runs.filter(item => item.schedule === id) } : { run });
    if (action === 'wait') {
      if (!run) return fail('RUN_REQUIRED', 'Use show on the schedule and wait on an occurrence ID.');
      last = run;
      while (!attention(last)) {
        await delay(1500, undefined, { signal: cancel });
        const update = await api.status();
        if (update.device !== state.device || update.target.revision !== state.target.revision) throw new Error();
        last = update.runs.find(item => item.id === id);
        if (!last) return fail('NOT_FOUND', 'Run no longer visible.', { id });
      }
      return output({ run: last });
    }
    if (!agentAccess(state.access)) return fail('READ_ONLY', 'This action requires an Agent CLI grant.');
    if ((action === 'machine' || action === 'artifact' || action === 'reserve' || (action === 'submit' && (parsed.allocation || parsed.previous || parsed.fork))) && state.access !== 'compute') {
      return fail('COMPUTE_REQUIRED', 'This action requires a Compute CLI grant.');
    }
    if (action === 'artifact') {
      if (!run?.artifacts?.includes(parsed.kind)) return fail('NOT_FOUND', 'No saved export of that kind.');
      const chunk = await api.artifact({ id, kind: parsed.kind, offset: parsed.offset });
      return output({ ...chunk, ...(parsed.kind === 'patch' && run.recoveryPatchAt ? { recoveryPatchAt: run.recoveryPatchAt } : {}), untrusted: true });
    }
    if (action === 'result') {
      if (!run || !['succeeded', 'failed', 'cancelled', 'skipped', 'waiting'].includes(run.phase)) return fail('NOT_READY', 'Wait on a run before requesting its result.');
      const data = z.object({ id: z.literal(id), nativeThread: z.uuid().optional(), result: observation.nullable() }).parse(await api.result(id));
      return output({ ...data, untrusted: true });
    }
    let request: DeviceCommand;
    if (action === 'reserve') {
      if (!state.target.machine || !state.target.leaseMinutes) return fail('UNAVAILABLE', 'No bounded sandbox provider for this destination.');
      if (parsed.revision !== state.target.revision) return fail('STALE_DESTINATION', 'Review the destination again.');
      request = { action, id, revision: parsed.revision };
    } else if (action === 'machine') {
      const { operation } = parsed;
      if (!state.target.machine || !run || (operation === 'suspend' && run.machine !== 'ready')
        || (operation === 'resume' && (state.frozen || run.machine !== 'paused' || (!['running', 'waiting', 'stopping'].includes(run.phase)
          && !(run.reservation && run.phase === 'cancelled' && run.binding?.snapshotExpires && run.binding.snapshotExpires > Date.now()))))
        || (operation === 'reconcile' && (run.cleanup?.next || (run.phase !== 'unknown' && run.machine !== 'unknown')))) return fail('UNAVAILABLE', 'Check machine state and access before retrying.');
      request = { action, operation, id, machine: run.machine ?? null, phase: run.phase };
    } else if (action === 'submit') {
      if (parsed.input.revision !== state.target.revision) return fail('STALE_DESTINATION', 'Check status and review the destination again.');
      const input = { ...parsed.input, target: state.target.id };
      if (parsed.previous && !state.target.persistentCheckout) return fail('UNAVAILABLE', 'This destination does not allow persistent checkouts.');
      if (parsed.fork && !state.target.checkpointFork) return fail('UNAVAILABLE', 'This destination does not allow forks from saved patches.');
      request = parsed.fork ? { action: 'fork', source: parsed.fork, input }
        : parsed.previous ? { action: 'continue', allocation: parsed.previous, input }
        : parsed.allocation ? { action: 'attach', allocation: parsed.allocation, input } : { action, input };
    } else if (action === 'stop') {
      if (!run || (run.phase !== 'queued' && (!state.target.stop || (run.machine && run.machine !== 'ready')))
        || !['queued', 'running', 'waiting'].includes(run.phase)) return fail('UNAVAILABLE', 'Run cannot be stopped here.');
      request = command.parse({ action, id, phase: run.phase });
    } else {
      if (!schedule?.next || schedule.paused !== (action === 'resume') || (action === 'resume' && state.frozen)) return fail('UNAVAILABLE', 'Check schedule state and admission.');
      request = command.parse({ action, id, next: schedule.next });
    }
    cancel.throwIfAborted();
    pending = id;
    z.object({ id: z.literal(id) }).parse(await api.send(request));
    return output({ action, id, target: state.target.id,
      ...(action === 'submit' && parsed.input.assignment ? { assignment: parsed.input.assignment } : {}),
      operation: request.action === 'machine' ? request.operation : undefined,
      kind: request.action === 'reserve' ? 'reservation' : request.action === 'submit' ? (request.input.timing ? 'schedule' : 'run') : schedule ? 'schedule' : 'run' });
  } catch (error) {
    if (action === 'team' && pending) return error instanceof AdmissionRefused
      ? fail('ADMISSION_REFUSED', 'Check team access, current driver, version, budget and queued work.', { requestId: pending })
      : fail('UNCONFIRMED', 'Check team open and retry only the identical request.', { requestId: pending });
    if (pending && (action === 'update' || action === 'run-now' || action === 'delete')) {
      const details = { id: parsed.id, requestId: pending };
      if (error instanceof AdmissionRefused) return fail('ADMISSION_REFUSED', 'Check schedule ownership, pause state, timing, frozen status and request ID.', details);
      return fail('UNCONFIRMED', 'Check schedule history and retry only the identical command with the original request ID.', details);
    }
    if (pending && action === 'submit' && parsed.input.assignment && error instanceof AssignmentConflict) {
      return fail('ASSIGNMENT_CONFLICT', 'This generation is unavailable. Check the original run with its owning grant before starting another attempt.',
        { id: pending, assignment: parsed.input.assignment });
    }
    if (pending && error instanceof AdmissionRefused) return fail('ADMISSION_REFUSED', 'Check frozen status, schedule time, limits and conflicts with a prior request ID.', { id: pending });
    if (pending) return fail('UNCONFIRMED', 'Check show before retrying. Never replace a request ID after an uncertain response.', { id: pending });
    if (timeout?.aborted) return fail('TIMEOUT', 'Wait expired; work was not cancelled.', { run: last });
    if (signal.aborted) return fail('CANCELLED', 'CLI operation cancelled.');
    return fail('UNAVAILABLE', 'Check Project context, CLI key, controller and private tunnel.');
  }
}
