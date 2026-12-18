import { z } from 'zod';
import { artifactQuery, name, prompt } from './contracts.js';

export const workKey = z.string().regex(/^zrw_[a-f0-9]{64}$/);
export const origin = z.url({ protocol: /^https$/ }).refine(value => new URL(value).origin === value);
export const destination = z.strictObject({ projectId: z.uuid(), audience: z.uuid(), revision: z.string().regex(/^[a-f0-9]{64}$/) });
// Bound concurrent lease renewals per machine independently of the room audience.
export const maxParallelPeers = 8;
export const liveControls = ['steer', 'answer', 'approve'] as const;
export type LiveControl = typeof liveControls[number];
const controls = z.array(z.enum(liveControls)).min(1).max(liveControls.length)
  .refine(values => new Set(values).size === values.length);
export const teamConfig = destination.extend({ origin, target: name, dailyLimit: z.number().int().min(1).max(1000), execution: z.boolean().default(false),
  machineGrants: z.array(z.uuid()).max(100).optional(), peerLimit: z.number().int().min(0).max(maxParallelPeers).optional(),
  warmMinutes: z.number().int().min(0).max(30).optional() });
export type TeamConfig = z.infer<typeof teamConfig>;
export const accountId = z.string().min(1).max(128).regex(/^[^\x00-\x1f\x7f]+$/);
export const person = z.object({ userId: accountId, grantId: z.uuid(), scope: z.enum(['review', 'run']) });
export const principal = destination.extend({ ...person.shape, clientProject: name, expires: z.number().int(), people: z.array(person.extend({ name: accountId })).max(100) });
export type Principal = z.infer<typeof principal>;
const edit = z.strictObject({ id: z.uuid(), version: z.number().int().positive(), requestId: z.uuid() });
const live = edit.extend({ run: z.uuid() });
const nativeId = z.string().min(1).max(256).regex(/^[^\x00-\x1f\x7f]+$/);
const answers = z.record(z.string().regex(/^[\w.:-]{1,128}$/), z.array(z.string().max(1024)).min(1).max(16))
  .refine(value => Object.keys(value).length > 0 && JSON.stringify(value).length <= 8192);
export const teamCommand = z.discriminatedUnion('action', [
  z.strictObject({ action: z.enum(['people', 'list', 'machines']) }),
  z.strictObject({ action: z.literal('create'), requestId: z.uuid(), title: z.string().trim().min(1).max(120),
    userId: accountId.optional(), text: z.string().trim().min(1).max(200).optional() })
    .refine(command => command.text === undefined || command.userId !== undefined),
  z.strictObject({ action: z.literal('create-machine'), requestId: z.uuid(), title: z.string().trim().min(1).max(120) }),
  z.strictObject({ action: z.enum(['open', 'pin', 'unpin', 'unread', 'leave', 'follow']), id: z.uuid() }),
  z.strictObject({ action: z.literal('receipt'), id: z.uuid(), operation: z.uuid() }),
  z.strictObject({ action: z.literal('history'), id: z.uuid(), before: z.number().int().positive() }),
  z.strictObject({ action: z.literal('watch'), id: z.uuid(), cursor: z.number().int().nonnegative() }),
  z.strictObject({ action: z.literal('pending'), id: z.uuid(), run: z.uuid() }),
  live.extend({ action: z.literal('set-controls'), userId: accountId, controls }),
  live.extend({ action: z.enum(['collaborate', 'restrict', 'invite-peer', 'remove-peer']), userId: accountId }),
  live.extend({ action: z.literal('start-peer'), text: prompt.max(8192) }),
  live.extend({ action: z.literal('stop-peer'), peer: z.uuid() }),
  live.extend({ action: z.literal('peer-input'), peer: z.uuid(), text: z.string().min(1).max(2048).regex(/^[^\x00-\x1f\x7f]+$/) }),
  z.strictObject({ action: z.enum(['peer', 'peer-output']), id: z.uuid(), peer: z.uuid() }),
  z.strictObject({ action: z.literal('peer-read'), id: z.uuid(), peer: z.uuid(), path: z.string().min(1).max(1024) }),
  live.extend({ action: z.literal('steer'), turnId: nativeId, text: prompt.max(8192) }),
  live.extend({ action: z.literal('approve'), interactionId: nativeId, decision: z.enum(['allow-once', 'deny']) }),
  live.extend({ action: z.literal('answer'), interactionId: nativeId, answers }),
  z.strictObject({ action: z.literal('patch'), id: z.uuid(), run: z.uuid(), offset: artifactQuery.shape.offset }),
  edit.extend({ action: z.enum(['publish-patch', 'hide-patch', 'release-machine']), run: z.uuid() }),
  edit.extend({ action: z.enum(['comment', 'send', 'queue', 'run-machine', 'queue-machine']), text: prompt.max(8192) }),
  edit.extend({ action: z.enum(['share', 'unshare', 'offer', 'offer-machine']), userId: accountId }),
  edit.extend({ action: z.enum(['accept', 'accept-machine', 'withdraw', 'stop', 'dequeue']) })
]);
export type TeamCommand = z.infer<typeof teamCommand>;
// A desktop approval covers a specific grant, even if the same account rejoins the Project.
export const teamRequest = z.strictObject({
  target: name, project: name, command: teamCommand,
  expectedGrants: z.strictObject({ actor: z.uuid(), recipient: z.uuid().optional() }).optional()
});
export const teamArgs = (args: string[]) => {
  const [action, id, version, requestId, value] = args;
  if (action === 'watch' && [2, 3].includes(args.length) && /^(0|[1-9]\d*)$/.test(version ?? '0')) {
    return teamCommand.parse({ action, id, cursor: Number(version ?? 0) });
  }
  if (action === 'pending' && args.length === 3) return teamCommand.parse({ action, id, run: version });
  const change = { action, id, version: Number(version), requestId, run: value };
  if (action === 'set-controls' && args.length === 7) return teamCommand.parse({ ...change, userId: args[5], controls: args[6].split(',') });
  if (['collaborate', 'restrict', 'invite-peer', 'remove-peer'].includes(action) && args.length === 6) return teamCommand.parse({ ...change, userId: args[5] });
  if (action === 'start-peer' && args.length === 6) return teamCommand.parse({ ...change, text: args[5] });
  if (action === 'stop-peer' && args.length === 6) return teamCommand.parse({ ...change, peer: args[5] });
  if (action === 'peer-input' && args.length === 7) return teamCommand.parse({ ...change, peer: args[5], text: args[6] });
  if (['peer', 'peer-output'].includes(action) && args.length === 3) return teamCommand.parse({ action, id, peer: version });
  if (action === 'peer-read' && args.length === 4) return teamCommand.parse({ action, id, peer: version, path: requestId });
  if (action === 'steer' && args.length === 7) return teamCommand.parse({ ...change, turnId: args[5], text: args[6] });
  if (action === 'approve' && args.length === 7) return teamCommand.parse({ ...change, interactionId: args[5], decision: args[6] });
  if (action === 'answer' && args.length === 7) return teamCommand.parse({ ...change, interactionId: args[5], answers: JSON.parse(args[6]) });
  if (args.length === 1) return teamCommand.parse({ action });
  if (args.length === 2) return teamCommand.parse({ action, id });
  if (action === 'receipt' && args.length === 3) return teamCommand.parse({ action, id, operation: version });
  if (action === 'history' && args.length === 3) return teamCommand.parse({ action, id, before: Number(version) });
  if (action === 'patch' && args.length === 4) return teamCommand.parse({ action, id, run: version, offset: Number(requestId) });
  if (['publish-patch', 'hide-patch', 'release-machine'].includes(action) && args.length === 5) {
    return teamCommand.parse({ action, id, version: Number(version), requestId, run: value });
  }
  if (args.length === 3) return teamCommand.parse({ action, requestId: id, title: version });
  if (action === 'create' && (args.length === 4 || args.length === 5)) {
    const [, requestId, title, userId, text] = args;
    return teamCommand.parse({ action, requestId, title, userId, text });
  }
  if (args.length !== 4 && args.length !== 5) throw new Error('Unexpected arguments');
  return teamCommand.parse({ action, id, version: Number(version), requestId,
    ...(value === undefined ? {} : ['comment', 'send', 'queue', 'run-machine', 'queue-machine'].includes(action) ? { text: value } : { userId: value }) });
};
