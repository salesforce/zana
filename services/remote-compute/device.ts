import { z } from 'zod';
import { access, agentAccess, directSubmission, machineAction, machineState, name, submit } from './contracts.js';
import type { RemoteWorker } from './worker.js';

export const pairing = z.strictObject({
  target: name, revision: z.string().length(64), label: z.string().trim().min(1).max(60),
  access, hours: z.number().int().min(1).max(720)
});

const controls = [
  z.strictObject({ action: z.literal('stop'), id: z.uuid(), phase: z.enum(['queued', 'running', 'waiting']) }),
  z.strictObject({ action: z.enum(['pause', 'resume']), id: z.uuid(), next: z.number().int().positive() })
] as const;
export const command = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('submit'), input: submit.omit({ notify: true }).extend({ prompt: z.string().trim().min(1).max(200).transform(text => text.replace(/\s+/g, ' ')).pipe(z.string().regex(/^[^\x00-\x1f\x7f]+$/)) }) }),
  ...controls
]);
export type Command = z.infer<typeof command>;
export const agentSubmission = z.strictObject({ action: z.literal('submit'), input: directSubmission.omit({ notify: true }) });
const scheduleRequest = z.strictObject({ id: z.uuid(), requestId: z.uuid(), revision: z.string().regex(/^[a-f0-9]{64}$/) });
export const scheduleMutation = z.discriminatedUnion('action', [
  scheduleRequest.extend({ action: z.literal('update'), prompt: submit.shape.prompt.optional(), timing: submit.shape.timing })
    .refine(input => input.prompt !== undefined || input.timing !== undefined),
  scheduleRequest.extend({ action: z.literal('run-now') }),
  scheduleRequest.omit({ revision: true }).extend({ action: z.literal('delete') })
]);
export type ScheduleMutation = z.infer<typeof scheduleMutation>;
export const machineCommand = z.strictObject({ action: z.literal('machine'), operation: machineAction, id: z.uuid(),
  machine: machineState.nullable(), phase: z.string().max(20) });
const reservation = z.strictObject({ action: z.literal('reserve'), id: z.uuid(), revision: z.string().regex(/^[a-f0-9]{64}$/) });
const assignment = z.strictObject({ action: z.literal('attach'), allocation: z.uuid(), input: agentSubmission.shape.input.omit({ timing: true }) });
const continuation = assignment.extend({ action: z.literal('continue') });
const fork = z.strictObject({ action: z.literal('fork'), source: z.uuid(), input: assignment.shape.input });
const agentCommand = z.discriminatedUnion('action', [agentSubmission, machineCommand, reservation, assignment, continuation, fork, ...scheduleMutation.options, ...controls]);
export type DeviceCommand = z.infer<typeof agentCommand>;

export async function operate(worker: RemoteWorker, secret: string, raw: unknown) {
  const grant = worker.device(secret);
  const delegated = agentAccess(grant.access);
  if (grant.access !== 'operate' && !delegated) throw new Error('Monitor only');
  const request = (delegated ? agentCommand : command).parse(raw);
  if (request.action === 'update' || request.action === 'run-now' || request.action === 'delete') {
    return worker.mutateSchedule(request, grant);
  }
  if (request.action === 'reserve') {
    if (request.revision !== grant.revision) throw new Error('Target mismatch');
    return { id: worker.reserveMachine(grant, request.id) };
  }
  if (request.action === 'attach') return { id: worker.attachMachine(grant, request.allocation, request.input) };
  if (request.action === 'continue') return { id: worker.continueMachine(grant, request.allocation, request.input) };
  if (request.action === 'fork') return { id: worker.forkMachine(grant, request.source, request.input) };
  if (request.action === 'submit') {
    if (request.input.target !== grant.target || request.input.revision !== grant.revision) throw new Error('Target mismatch');
    return { id: worker.accept(request.input, Date.now(), delegated ? grant.id : undefined) };
  }
  const snapshot = worker.deviceStatus(grant);
  if (request.action === 'machine') {
    const run = snapshot.runs.find(row => row.id === request.id);
    if (grant.access !== 'compute' || !snapshot.target.machine || !run || run.phase !== request.phase
      || (run.machine ?? null) !== request.machine) throw new Error('Machine changed');
    await worker.act(request.id, request.operation);
  } else if (request.action === 'stop') {
    if (!snapshot.runs.some(run => run.id === request.id && run.phase === request.phase)) throw new Error('Run changed');
    await worker.act(request.id, 'stop');
  } else {
    const pause = request.action === 'pause';
    if (!snapshot.schedules.some(row => row.requestId === request.id && row.next === request.next && row.paused !== pause)) throw new Error('Schedule changed');
    worker.setSchedule(request.id, pause);
  }
  return { id: request.id };
}
