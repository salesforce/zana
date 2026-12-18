import { z } from 'zod';
import { sourceId, threadLinks, type ThreadSource } from './thread-links.js';
import type { PluginApprovalRequest, ZccPluginApi } from '@zana-ai/zcc-plugin-sdk/server';
import { client, clientConfig } from '../../services/remote-compute/client.js';
import { digest, name } from '../../services/remote-compute/contracts.js';
import {
  accountId,
  liveControls,
  principal,
  teamCommand,
  workKey,
  type TeamCommand
} from '../../services/remote-compute/team-contract.js';

const person = principal.shape.people.element;
const member = person.extend({
  self: z.boolean(),
  controls: z.array(z.enum(liveControls)).max(3),
  parallel: z.boolean(),
  canEditControls: z.boolean(),
  canClearControls: z.boolean(),
  canEditParallel: z.boolean(),
  needsMachineAccess: z.boolean()
});
const entry = z.object({
  id: z.uuid(),
  title: z.string().min(1).max(120),
  version: z.number().int().positive(),
  driver: accountId,
  run: z.uuid().optional(),
  phase: name.optional(),
  queued: z.uuid().optional(),
  unread: z.boolean(),
  machine: z.object({ state: name, retired: z.boolean(), canDrive: z.boolean() }).optional()
});
const history = z.object({
  events: z
    .array(
      z.object({
        seq: z.number().int().positive(),
        at: z.number(),
        actor: accountId,
        action: name,
        recipient: accountId.nullish(),
        text: z.string().max(32000).nullish(),
        summary: z.string().nullish(),
        delivery: name.nullish(),
        phase: name.optional()
      })
    )
    .max(4),
  nextBefore: z.number().int().positive().nullable()
});
const detail = entry.extend({
  ...history.shape,
  owner: accountId,
  viewing: z.array(accountId).max(100),
  members: z.array(member).max(100),
  queue: z.array(z.uuid()).max(8),
  previews: z.array(z.string().max(1024)).max(8).default([])
});
const people = z.object({ ...principal.shape, execution: z.boolean(), machineAccess: z.boolean(), target: name });
const scope = z.strictObject({ projectId: name, target: name });
class TemporaryDisconnect extends Error {}
const receiptQuery = z.strictObject({ id: z.uuid(), operation: z.uuid(), grantId: z.uuid() });
const read = z.union([
  scope.extend({ id: z.uuid().optional(), sourceId: sourceId.optional(), receipt: receiptQuery.optional() }),
  scope.extend({ id: z.uuid(), before: z.number().int().positive(), grantId: z.uuid() })
]);
const write = scope.extend({ grantId: z.uuid(), sourceId: sourceId.optional(), command: teamCommand });
export type Room = z.infer<typeof detail>;
export type RoomHistory = z.infer<typeof history>;
export type RoomSnapshot = {
  rooms: z.infer<typeof entry>[];
  confirmed?: boolean;
  expires: number;
  account: string;
  people: z.infer<typeof person>[];
  userId: string;
  grantId: string;
  execution: boolean;
  machineAccess: boolean;
  canRun: boolean;
  room?: Room;
  source?: ThreadSource;
};
export type TeamLink = { projectId: string; name: string; targets: string[]; hasDevice: boolean };

function parseClient(raw: unknown) {
  try {
    const config = clientConfig.parse(JSON.parse(z.string().max(8192).parse(raw)));
    if ('grants' in config && config.grants.every((item) => workKey.safeParse(item.secret).success)) return config;
  } catch {
    /* Never include settings or parse errors in an RPC response. */
  }
  throw new Error('Configure a team client in Remote work settings.');
}

const labels = {
  create: 'Create shared thread',
  'create-machine': 'Create shared thread on a machine',
  share: 'Share thread',
  unshare: 'Remove member',
  send: 'Start run',
  'run-machine': 'Start run',
  queue: 'Queue follow-up',
  'queue-machine': 'Queue follow-up',
  stop: 'Stop run',
  dequeue: 'Remove next follow-up',
  'set-controls': 'Set run controls',
  restrict: 'Clear run controls',
  'invite-peer': 'Allow parallel thread',
  'remove-peer': 'Remove parallel access',
  comment: 'Post comment'
} as const;

type Identity = z.infer<typeof people>;
type Edit = Extract<TeamCommand, { requestId: string }>;

function uniquePeople(rows: Identity['people']) {
  return new Set(rows.map((p) => p.grantId)).size === rows.length && new Set(rows.map((p) => p.userId)).size === rows.length;
}

function validatePage(page: RoomHistory, before: number) {
  const { events, nextBefore } = page;
  if (
    events.some((event, i) => event.seq >= before || (i > 0 && event.seq <= events[i - 1].seq)) ||
    (nextBefore !== null && nextBefore !== events[0]?.seq)
  )
    throw new Error('Shared thread history changed');
  return page;
}

// Bind the audience and the state that affects the action. Presence, unread flags and previews are transient.
function authority(room?: Room) {
  if (!room) return;
  const { id, title, version, owner, driver, members, run, phase, machine, queued, queue } = room;
  return { id, title, version, owner, driver, members, run, phase, machine, queued, queue };
}

function authorize(command: Edit, actor: Identity, room?: Room) {
  const { action } = command;
  const userId = 'userId' in command ? command.userId : undefined;
  const recipient = actor.people.find((p) => p.userId === userId);
  if (userId !== undefined && (!recipient || recipient.grantId === actor.grantId)) throw new Error('Member changed');
  const deny = () => {
    throw new Error('Shared thread action unavailable');
  };
  if (!room) {
    if (actor.scope !== 'run' || (action === 'create-machine' && (!actor.execution || !actor.machineAccess))) deny();
    return recipient;
  }
  if (room.version >= 999 && !['stop', 'dequeue', 'unshare', 'restrict', 'remove-peer'].includes(action)) deny();
  if (action === 'comment') return;
  const member = room.members.find((m) => m.grantId === recipient?.grantId);
  if (action === 'share' || action === 'unshare') {
    if (room.owner !== actor.userId || (action === 'share' ? !!member : !member || userId === room.driver)) deny();
    return recipient;
  }
  if (actor.scope !== 'run' || room.driver !== actor.userId) deny();
  const active = room.run && ['queued', 'assigned', 'running', 'waiting'].includes(room.phase ?? '');
  if (action === 'stop' || action === 'dequeue') {
    if (action === 'stop' ? !active : !room.queued) deny();
    return;
  }
  if (!actor.execution || (room.machine && (!actor.machineAccess || room.machine.retired || !room.machine.canDrive))) deny();
  if ('run' in command) {
    if (!member || member.scope !== 'run' || member.needsMachineAccess || !['running', 'waiting'].includes(room.phase ?? ''))
      return deny();
    if (action === 'set-controls' && member.canEditControls) return recipient;
    if (action === 'restrict' && member.canClearControls && member.controls.length) return recipient;
    if (
      room.machine &&
      member.canEditParallel &&
      (action === 'invite-peer' ? !member.parallel : action === 'remove-peer' && member.parallel)
    )
      return recipient;
    return deny();
  }
  if (!!room.machine !== (action === 'run-machine' || action === 'queue-machine')) deny();
  if (action === 'queue' || action === 'queue-machine') {
    if (!active || room.queue.length >= 8) deny();
  } else if (room.queued || (room.run && !['succeeded', 'failed', 'skipped', 'cancelled'].includes(room.phase ?? ''))) deny();
}

export function registerRooms(
  zcc: ZccPluginApi,
  settings: () => Promise<{ teamClient?: unknown; deviceKey?: unknown }>,
  signal: AbortSignal
) {
  const sources = threadLinks(zcc);
  // Only a consumed approval can authorize recovery of a local pointer. The
  // renderer cannot bind a different source by presenting a valid receipt.
  const pendingLinks = new Map<string, { key: string; expires: number }>();
  const linkKey = (account: Identity, source: string) =>
    digest([
      account.projectId,
      account.audience,
      account.revision,
      account.grantId,
      account.clientProject,
      account.target,
      source
    ]);
  async function configured() {
    const values = await settings();
    const config = parseClient(values.teamClient);
    const project = (await zcc.sdk.projects.list()).find((row) => row.id === config.project);
    if (!project) throw new Error('Unknown Project');
    const link: TeamLink = {
      projectId: project.id,
      name: project.name,
      targets: config.grants.map((g) => g.target),
      hasDevice: !!values.deviceKey
    };
    return { config, link };
  }
  zcc.rpc.method('rooms.link', async () => {
    try {
      return (await configured()).link;
    } catch {
      return null;
    }
  });
  zcc.ui.registerProjectTabAvailability({
    tabId: 'rooms',
    async evaluate({ projectId }) {
      try {
        if ((await configured()).link.projectId === projectId) return { available: true };
      } catch {
        /* Unpaired */
      }
      return { available: false, reason: 'Connect this Project in Remote work settings.' };
    }
  });
  async function connect({ projectId, target }: z.infer<typeof scope>) {
    const { config, link } = await configured();
    const grant = config.grants.find((item) => item.target === target);
    if (!grant || projectId !== config.project) throw new Error('Project or target changed');
    const api = client({ port: config.port, secret: grant.secret }, signal);
    const fingerprint = digest([config, link.name]);
    const check = async () => {
      const current = await configured();
      if (signal.aborted || fingerprint !== digest([current.config, current.link.name])) throw new Error('Team client changed');
    };
    const request = async (
      command: TeamCommand,
      expectedGrants?: { actor: string; recipient?: string }
    ): Promise<Record<string, unknown>> => {
      if (signal.aborted) throw new Error('Team client changed');
      try {
        return await api.team({ command, target, project: projectId, ...(expectedGrants && { expectedGrants }) });
      } catch (error) {
        // Only retry an unavailable preview. Never turn a refusal or malformed response into a second read.
        if (command.action === 'follow' && error instanceof Error && /^HTTP 50[0234]$/.test(error.message))
          return call({ action: 'open', id: command.id });
        if (
          !signal.aborted &&
          error instanceof Error &&
          (error.name === 'TimeoutError' ||
            (error instanceof TypeError && error.message === 'fetch failed') ||
            /^HTTP 50[234]$/.test(error.message))
        )
          throw new TemporaryDisconnect('Connection interrupted');
        throw new Error('Shared thread request failed');
      }
    };
    const identify = async () => {
      const parsed = people.safeParse(await request({ action: 'people' }));
      if (!parsed.success) throw new Error('Invalid team session');
      const actor = parsed.data;
      if (
        actor.clientProject !== projectId ||
        actor.target !== target ||
        actor.expires <= Date.now() ||
        !uniquePeople(actor.people) ||
        !actor.people.some((p) => p.grantId === actor.grantId && p.userId === actor.userId && p.scope === actor.scope)
      )
        throw new Error('Invalid team session');
      return actor;
    };
    const identity = await identify();
    const confirm = async () => {
      await check();
      if (digest(await identify()) !== digest(identity)) throw new Error('Team account changed');
      await check();
    };
    async function call(command: TeamCommand): Promise<Record<string, unknown>> {
      await check();
      if (identity.expires <= Date.now()) throw new Error('Invalid team session');
      const recipient = 'userId' in command ? identity.people.find((person) => person.userId === command.userId) : undefined;
      const data = await request(
        command,
        'requestId' in command ? { actor: identity.grantId, recipient: recipient?.grantId } : undefined
      );
      // Older workers return bare lists and pages. Reject conflicting scope wherever the worker echoes it.
      for (const key of ['grantId', 'userId', 'clientProject', 'target', 'projectId', 'audience', 'revision'] as const) {
        if (key in data && data[key] !== identity[key]) throw new Error('Team account changed');
      }
      if ('id' in command && 'id' in data && data.id !== command.id) throw new Error('Shared thread changed');
      return data;
    }
    const open = async (id: string, previews = false, startingWork = false) => {
      const data = await call({ action: previews ? 'follow' : 'open', id });
      if (startingWork && data.offer != null) throw new Error('Shared thread handoff pending');
      const parsed = detail.safeParse(data);
      if (!parsed.success) throw new Error('Shared thread changed');
      const room = parsed.data;
      if (
        room.id !== id ||
        !uniquePeople(room.members) ||
        !room.members.some((m) => m.self) ||
        room.members.some(
          (m) =>
            m.self !== (m.grantId === identity.grantId) ||
            !identity.people.some(
              (p) => p.grantId === m.grantId && p.userId === m.userId && p.scope === m.scope && p.name === m.name
            )
        ) ||
        room.viewing.some((id) => !room.members.some((m) => m.userId === id)) ||
        room.queue[0] !== room.queued
      )
        throw new Error('Shared thread changed');
      validatePage(room, room.version + 1);
      return room;
    };
    return { identity, link, call, open, confirm, fingerprint };
  }
  async function snapshot(args: z.infer<typeof read>) {
    const { identity, call, open, confirm } = await connect(args);
    const { id } = args;
    if ('before' in args) {
      if (args.grantId !== identity.grantId) throw new Error('Team account changed');
      const { id, before } = args;
      // History has no required thread or member fields. Verify the selected thread and grant before paging.
      const current = await open(id);
      if (before > current.version + 1) throw new Error('Shared thread history changed');
      const page = history.safeParse(await call({ action: 'history', id, before }));
      if (!page.success) throw new Error('Shared thread history changed');
      await confirm();
      return validatePage(page.data, before);
    }
    // Compare receipts only for the active account. A lookup cannot replay a write.
    let confirmed: boolean | undefined;
    if (args.receipt && args.receipt.grantId === identity.grantId) {
      const { id, operation } = args.receipt;
      const reply = await call({ action: 'receipt', id, operation });
      confirmed = z.object({ id: z.literal(id), operation: z.literal(operation), confirmed: z.boolean() }).parse(reply).confirmed;
    }
    const list = z.object({ threads: z.array(entry).max(100) }).safeParse(await call({ action: 'list' }));
    if (!list.success || new Set(list.data.threads.map((t) => t.id)).size !== list.data.threads.length)
      throw new Error('Invalid shared thread list');
    const { threads } = list.data;
    const source = args.sourceId
      ? await sources.source({ ...args, sourceId: args.sourceId, grantId: identity.grantId })
      : undefined;
    if (source?.sharedId && !threads.some((row) => row.id === source.sharedId)) delete source.sharedId;
    const selected = threads.find((t) => t.id === id);
    const room = selected && (await open(selected.id, true));
    if (room && selected && (room.version < selected.version || room.title !== selected.title))
      throw new Error('Shared thread changed');
    await confirm();
    if (confirmed && source && args.sourceId && args.receipt && args.receipt.operation === args.receipt.id) {
      const operation = args.receipt.operation;
      const pending = pendingLinks.get(operation);
      if (
        pending &&
        pending.expires > Date.now() &&
        pending.key === linkKey(identity, args.sourceId) &&
        threads.some((t) => t.id === operation)
      ) {
        pendingLinks.delete(operation);
        try {
          await sources.remember({ ...args, sourceId: args.sourceId, grantId: identity.grantId }, operation);
          source.sharedId = operation;
        } catch {
          // The remote receipt remains valid if this device cannot save the shortcut.
        }
      }
    }
    const { people, grantId, userId, machineAccess, execution } = identity;
    return {
      rooms: threads,
      confirmed,
      expires: identity.expires,
      account: digest([identity.projectId, identity.audience, identity.revision, identity.grantId, identity.userId]),
      source,
      room,
      people,
      grantId,
      userId,
      execution,
      machineAccess,
      canRun: identity.scope === 'run'
    } satisfies RoomSnapshot;
  }
  zcc.rpc.method('rooms.read', async (raw) => {
    const args = read.parse(raw);
    try {
      return await snapshot(args);
    } catch (error) {
      if (error instanceof TemporaryDisconnect && !('before' in args)) return { offline: true };
      throw error;
    }
  });

  async function prepare(raw: unknown) {
    const { command, ...args } = write.parse(raw);
    if (!('requestId' in command) || !Object.hasOwn(labels, command.action)) throw new Error('Unsupported shared thread action');
    const { identity, link, call, open, confirm, fingerprint } = await connect(args);
    if (identity.grantId !== args.grantId) throw new Error('Team account changed');
    const startingWork = ['send', 'queue', 'queue-machine', 'run-machine'].includes(command.action);
    const existing = 'id' in command ? await open(command.id, false, startingWork) : undefined;
    if ('version' in command && existing?.version !== command.version) throw new Error('Shared thread changed');
    if ('run' in command && existing?.run !== command.run) throw new Error('Run changed');
    const recipient = authorize(command, identity, existing);
    const action = command.action as keyof typeof labels;
    const initialShare = action === 'create' && recipient;
    const local = args.sourceId ? { ...args, sourceId: args.sourceId } : undefined;
    if (local) {
      if (!initialShare) throw new Error('Only a new shared thread can be linked');
      await sources.source(local);
    }
    const title = initialShare ? labels.share : labels[action];
    const roomTitle = existing?.title ?? ('title' in command ? command.title : '');
    const destination = `${link.name.slice(0, 50)} · ${args.target}`;
    const text = 'text' in command ? command.text : undefined;
    if (text && text.length > 200) throw new Error('Use at most 200 characters');
    const subject = text ?? `${title} · ${recipient?.userId ?? roomTitle}`;
    // Only binding is signed. Reserve the entire subject for the note and always show the recipient ID.
    let target = existing?.id ?? command.requestId;
    let targetLabel = `${args.target} · ${roomTitle}`;
    if (targetLabel.length > 200) targetLabel = roomTitle;
    if (initialShare) {
      targetLabel = `Share “${roomTitle}” with ${initialShare.name} (${initialShare.userId})`;
      if (targetLabel.length > 200) targetLabel = `Share “${roomTitle}” with ${initialShare.userId}`;
      if (targetLabel.length > 200) {
        // Both identifiers can be 120+ characters. Keep the full title in the signed target and the sheet details.
        target = `${target} · ${roomTitle}`;
        targetLabel = `Share with ${initialShare.userId}`;
      }
    }
    const controls =
      command.action === 'set-controls'
        ? command.controls
            .map((c) => ({ answer: 'answer questions', approve: 'decide approvals', steer: 'steer the agent' })[c])
            .join(', ')
        : '';
    if (controls) targetLabel = `Allow ${controls} · ${args.target}`;
    const warning = initialShare
      ? `${initialShare.name} will see the title, any handoff note and future messages in this shared thread. No private history is shared.`
      : action === 'share'
        ? 'This member will see previous and future messages, prompts and results in this shared thread.'
        : action === 'unshare'
          ? 'This revokes access to the shared thread and stops parallel work for this member.'
          : action === 'invite-peer'
            ? 'This permits billable work on the same machine and files.'
            : action === 'remove-peer'
              ? 'This also stops active parallel work for this member.'
              : action === 'comment'
                ? 'Only members of this shared thread will receive this comment.'
                : controls
                  ? `This member will be able to ${controls} for this run. This replaces their current run controls.`
                  : startingWork
                    ? 'This work can incur charges. Members of this shared thread can see the prompt and results.'
                    : action === 'stop'
                      ? 'This stops the selected run and clears all queued follow-ups.'
                      : 'This change applies to the selected shared thread.';
    await confirm();
    const review: PluginApprovalRequest = {
      title,
      confirmLabel: title,
      summary: warning,
      details: [
        roomTitle,
        destination,
        `Acting as ${identity.userId}`,
        ...(recipient ? [recipient.name, `Account ${recipient.userId}`] : []),
        ...(existing?.run ? [`Run ${existing.run}`] : [])
      ],
      binding: {
        action: `rooms.${action}`,
        target,
        targetLabel,
        subject,
        revision: digest([fingerprint, identity, args, command, recipient, authority(existing)])
      }
    };
    return {
      review,
      send: async () => {
        // Approval consumption crosses an async host boundary. Recheck the member grants and live action state.
        if (existing && digest(authority(await open(existing.id, false, startingWork))) !== digest(authority(existing)))
          throw new Error('Shared thread changed');
        await confirm();
        if (local) {
          await sources.source(local);
          if (pendingLinks.size >= 100) pendingLinks.delete(pendingLinks.keys().next().value!);
          pendingLinks.set(command.requestId, { key: linkKey(identity, local.sourceId), expires: identity.expires });
        }
        const receipt = z
          .object({ id: z.literal(existing?.id ?? command.requestId), requestId: z.literal(command.requestId) })
          .safeParse(await call(command));
        if (!receipt.success) throw new Error('Invalid shared thread receipt');
        await confirm();
        if (local) {
          pendingLinks.delete(command.requestId);
          try {
            await sources.remember(local, receipt.data.id);
          } catch {
            return { ...receipt.data, linkFailed: true };
          }
        }
        return receipt.data;
      }
    };
  }
  zcc.rpc.method('rooms.review', async (raw) => (await prepare(raw)).review);
  zcc.rpc.method('rooms.execute', async (raw) => {
    const { request, token } = z.strictObject({ request: write, token: z.string().min(1).max(8192) }).parse(raw);
    const { review, send } = await prepare(request);
    if (!(await zcc.ui.consumeApproval({ binding: review.binding, token }))) throw new Error('Review required');
    return send();
  });
}
