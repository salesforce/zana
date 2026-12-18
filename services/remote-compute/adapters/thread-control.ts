import { z } from 'zod';
import type { LiveControl } from '../team-contract.js';
import { prompt } from '../contracts.js';

const turnId = z.string().regex(/^[a-zA-Z0-9_.:@-]{1,200}$/);
const interactionId = z.string().startsWith('pint_').refine(value => z.uuid().safeParse(value.slice(5)).success);
const questionId = z.string().regex(/^[a-zA-Z0-9_.:-]{1,128}$/).refine(value => !Object.hasOwn(Object.prototype, value));
const answer = z.string().max(1024).refine(value => !!value.trim() && !value.includes('\0'));
const answers = z.record(questionId, z.array(answer).min(1).max(4))
  .refine(value => Object.keys(value).length > 0 && Object.keys(value).length <= 4 && JSON.stringify(value).length <= 8192);

export const threadControl = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('pending') }),
  z.strictObject({ kind: z.literal('steer'), turnId, text: prompt.max(8192), requestId: z.uuid() }),
  z.strictObject({ kind: z.literal('approve'), interactionId, decision: z.enum(['allow-once', 'deny']) }),
  z.strictObject({ kind: z.literal('answer'), interactionId, answers })
]);
export type ThreadControl = z.infer<typeof threadControl>;
export type ControlInput = { taskId: string; signal: AbortSignal; command: ThreadControl };

const display = z.string().max(4096).transform(value => value
  .replace(/[\p{Cc}\p{Cf}]/gu, ' ').replace(/\s+/g, ' ').trim()).pipe(z.string().min(1));
const option = z.object({ value: answer.refine(value => !/[\p{Cc}\p{Cf}]/u.test(value) && value.length <= 256), label: display });
const question = z.object({
  id: questionId, prompt: display, multiSelect: z.boolean(), allowFreeText: z.boolean(),
  options: z.array(option).max(4).default([])
}).refine(row => (row.allowFreeText || row.options.length > 0) && new Set(row.options.map(item => item.value)).size === row.options.length);
const payload = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('approval'), subject: z.object({ kind: z.enum(['command', 'file_change', 'tool_use', 'permission_grant', 'plan']),
    command: z.string().optional(), cwd: z.string().nullable().optional() }),
    availableDecisions: z.array(z.enum(['allow_once', 'allow_for_session', 'deny'])).max(3) }),
  z.object({ kind: z.literal('user_question'), questions: z.array(question).min(1).max(4)
    .refine(rows => new Set(rows.map(row => row.id)).size === rows.length) })
]);
const snapshot = z.object({
  turnId, interactions: z.array(z.object({ id: interactionId, payload })).max(16)
    .refine(rows => new Set(rows.map(row => row.id)).size === rows.length)
});

function describe({ id, payload }: z.infer<typeof snapshot>['interactions'][number]) {
  if (payload.kind === 'user_question') return { interactionId: id, kind: payload.kind, questions: payload.questions };
  const decisions: ('allow-once' | 'deny')[] = [];
  const { kind, command, cwd } = payload.subject;
  const preview = kind === 'command' && command?.trim() && /^[\x20-\x7e]{1,512}$/.test(command) && cwd && /^\/[\x20-\x7e]{0,511}$/.test(cwd)
    ? { command, cwd } : undefined;
  if (preview && payload.availableDecisions.includes('allow_once')) decisions.push('allow-once');
  if (payload.availableDecisions.includes('deny')) decisions.push('deny');
  return { interactionId: id, kind: payload.kind, subject: kind, ...preview, decisions };
}

const pendingView = z.object({
  turnId,
  interactions: z.array(z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('user_question'), interactionId, questions: z.array(question).min(1).max(4) }),
    z.object({ kind: z.literal('approval'), interactionId, subject: z.string(), command: z.string().optional(),
      cwd: z.string().optional(), decisions: z.array(z.enum(['allow-once', 'deny'])).max(2) })
  ])).max(16)
});

export function visiblePending(input: unknown, controls: readonly LiveControl[]) {
  const state = pendingView.parse(input);
  return { turnId: state.turnId, interactions: state.interactions.filter(item =>
    controls.includes(item.kind === 'approval' ? 'approve' : 'answer')) };
}

function resolution(command: Extract<ThreadControl, { interactionId: string }>, pending: ReturnType<typeof describe>) {
  if (command.kind === 'approve' && pending.kind === 'approval' && pending.decisions.includes(command.decision)) {
    return command.decision === 'deny' ? { decision: 'deny' } : { decision: 'allow_once', grantedPermissions: null };
  }
  if (command.kind !== 'answer' || pending.kind !== 'user_question' || Object.keys(command.answers).length !== pending.questions.length) {
    throw new Error('Unsupported interaction');
  }
  const entries = pending.questions.map(row => {
    const values = command.answers[row.id];
    if (!values || new Set(values).size !== values.length || (!row.multiSelect && values.length > 1)) throw new Error('Invalid answers');
    const selected = values.filter(value => row.options.some(item => item.value === value));
    const other = values.filter(value => !selected.includes(value));
    if (other.length > 1 || (other.length && !row.allowFreeText)) throw new Error('Invalid answers');
    return [row.id, { selected, ...(other.length ? { freeText: other[0] } : {}) }];
  });
  return { kind: 'user_answer', answers: Object.fromEntries(entries) };
}

export async function controlThread(input: ControlInput, send: (body: unknown) => Promise<unknown>) {
  const command = threadControl.parse(input.command);
  input.signal.throwIfAborted();
  if (command.kind === 'steer') {
    const reply = await send(command);
    return z.object({ ok: z.literal(true), turnId: z.literal(command.turnId), requestId: z.literal(command.requestId) }).parse(reply);
  }
  const state = snapshot.parse(await send({ kind: 'pending' }));
  const interactions = state.interactions.map(describe);
  if (command.kind === 'pending') return { turnId: state.turnId, interactions };
  const pending = interactions.find(row => row.interactionId === command.interactionId);
  if (!pending) throw new Error('Interaction not pending');
  input.signal.throwIfAborted();
  const reply = await send({ kind: 'resolve', turnId: state.turnId, interactionId: command.interactionId, resolution: resolution(command, pending) });
  return z.object({ ok: z.literal(true), interactionId: z.literal(command.interactionId) }).parse(reply);
}
