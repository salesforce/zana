import { createHash } from 'node:crypto';
import {
  BotValidationError,
  MAX_ROUTINES_PER_BOT,
  newBot,
  newRoutine,
  type Bot,
  type BotRoutine,
  type RoutineRun,
  type TopicExecution
} from './model.js';

export type Startup = 'manual' | 'launchd' | 'systemd';
export type Link = {
  phase: 'enabling' | 'active' | 'disabling';
  hostId: string;
  ownerId: string;
  generation: string;
  startup: Startup;
  revision: number;
  needsSync?: boolean;
  lastSyncAt?: number;
  undelivered?: number;
  pendingRuns?: Record<string, string>;
  manualSequence?: number;
  cursor: number;
  homeId: string;
};

export type Notice = { seq: number; text: string; routineId?: string; topicId?: string };
export type Replica = {
  ownerId: string;
  linkHash: string;
  generation: string;
  active: boolean;
  revision: number;
  sequence: number;
  notices: Notice[];
  // These ids identify destinations on the desktop, never native threads in the owner database.
  destinations: Record<string, string>;
  tasks: Array<{ requestId: string; threadId?: string; delivered?: boolean }>;
  manualSequence?: number;
  manual: Array<{ requestId: string; routineId: string; threadId?: string }>;
};
export type ScheduleState = {
  id: string;
  enabled: boolean;
  lastRunAt?: number;
  waitingForMachineAt?: number;
  runs?: RoutineRun[];
  lastResult?: string;
  lastDigest?: string;
  lastPrices?: Record<string, number>;
};
export type OwnerSnapshot = {
  ownerId: string;
  botInstanceId: string;
  generation: string;
  revision: number;
  active: boolean;
  sequence: number;
  notices: Notice[];
  schedules: ScheduleState[];
};
export type History = {
  threads(bot: Bot, args: Record<string, unknown>): Promise<unknown>;
  thread(bot: Bot, args: Record<string, unknown>): Promise<unknown>;
};

export function invalid(reason = 'The bot service request is invalid.'): never {
  throw new BotValidationError(reason);
}
export function field(value: unknown, max = 128): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max || /[\x00-\x1f\x7f]/.test(value)) invalid();
  return value;
}
export function natural(value: unknown): number {
  if (!Number.isSafeInteger(value) || (value as number) < 0) invalid();
  return value as number;
}
export function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid();
  return value as Record<string, unknown>;
}
export function keyHash(key: string) {
  return createHash('sha256').update(key).digest('hex');
}
export function replicaId(projectId: string, instanceId: string) {
  return 'owner-' + keyHash(JSON.stringify([projectId, instanceId])).slice(0, 32);
}

export function queueNotice(bot: Bot, text: string, routineId?: string) {
  const owner = bot.resident;
  if (!owner || !text.trim()) return;
  const topicId = routineId && Object.hasOwn(owner.destinations, routineId) ? owner.destinations[routineId] : undefined;
  owner.notices.push({ seq: ++owner.sequence, text: text.slice(0, 8000), routineId, topicId });
  // The cursor exposes any retention gap. Full transcripts stay in native history.
  while (owner.notices.length > 100 || Buffer.byteLength(JSON.stringify(owner.notices)) > 256 * 1024)
    owner.notices.shift();
}

export function scheduleState(r: BotRoutine): ScheduleState {
  return {
    id: r.id,
    enabled: r.enabled,
    lastRunAt: r.lastRunAt,
    waitingForMachineAt: r.waitingForMachineAt,
    lastResult: r.lastResult,
    lastDigest: r.lastDigest,
    lastPrices: r.lastPrices,
    // Never place a foreign thread id in the desktop navigation model.
    runs: r.runs?.slice(0, 5).map(({ at, status, error }) => ({ at, status, error }))
  };
}

export function snapshot(bot: Bot, after: number): OwnerSnapshot {
  const o = bot.resident!;
  return {
    ownerId: o.ownerId,
    botInstanceId: bot.instanceId!,
    generation: o.generation,
    active: o.active,
    revision: o.revision,
    sequence: o.sequence,
    notices: o.notices.filter((n) => n.seq > after),
    schedules: bot.routines.map(scheduleState)
  };
}

// Explicit projection. No credentials, desktop paths, internal thread events or connection settings.
export function configuration(bot: Bot) {
  if (bot.routines.some(row => row.kind === 'program')) {
    throw new BotValidationError('Code Mode routines require desktop scheduling. Remove them before transferring this bot.');
  }
  return {
    name: bot.name,
    personality: bot.personality,
    providerId: bot.providerId,
    model: bot.model,
    revision: bot.autonomy?.revision ?? 1,
    routines: bot.routines.map((r) => ({
      id: r.id,
      name: r.name,
      kind: r.kind,
      asset: r.asset,
      currencies: r.currencies,
      cron: r.cron,
      runAt: r.runAt,
      timezone: r.timezone,
      prompt: r.prompt,
      enabled: r.enabled,
      lastRunAt: r.lastRunAt,
      lastResult: r.lastResult,
      lastDigest: r.lastDigest,
      lastPrices: r.lastPrices,
      waitingForMachineAt: r.waitingForMachineAt,
      topicId: r.topicThreadId,
      execution: r.topicExecution && {
        permissionMode: r.topicExecution.permissionMode,
        providerId: r.topicExecution.providerId,
        model: r.topicExecution.model
      }
    }))
  };
}

function grant(raw: unknown, projectId: string, hostId: string): TopicExecution {
  const row = object(raw);
  const mode = row.permissionMode;
  if (mode !== 'auto' && mode !== 'accept-edits' && mode !== 'full')
    invalid('The topic has no supported permission grant.');
  return {
    projectId,
    hostId,
    permissionMode: mode,
    providerId: field(row.providerId),
    ...(row.model ? { model: field(row.model, 200) } : {})
  };
}

function priorState(raw: Record<string, unknown>, schedule: BotRoutine) {
  if (raw.lastRunAt !== undefined) schedule.lastRunAt = natural(raw.lastRunAt);
  if (raw.waitingForMachineAt !== undefined) schedule.waitingForMachineAt = natural(raw.waitingForMachineAt);
  if (typeof raw.lastResult === 'string') schedule.lastResult = raw.lastResult.slice(0, 2000);
  if (typeof raw.lastDigest === 'string') schedule.lastDigest = raw.lastDigest.slice(0, 128);
  if (raw.lastPrices && schedule.currencies) {
    const prices = object(raw.lastPrices);
    schedule.lastPrices = Object.fromEntries(
      schedule.currencies.filter((c) => Number.isFinite(prices[c])).map((c) => [c, Number(prices[c])])
    );
  }
}

/** Rebuild authorized settings in the owner's namespace. The configuration never selects a directory or a machine. */
export function provisionReplica(
  raw: unknown,
  prior: Bot | undefined,
  identity: Pick<Replica, 'ownerId' | 'linkHash' | 'generation'>,
  target: { projectId: string; hostId: string; botInstanceId: string },
  now: number
): Bot {
  const config = object(raw);
  const { projectId, hostId, botInstanceId } = target;
  const revision = natural(config.revision);
  const existing = prior?.resident;
  const same = existing?.generation === identity.generation;
  if (same && existing && (!existing.active || revision < existing.revision))
    invalid('This bot service generation is no longer active.');
  if (same && existing?.revision === revision) return prior!;
  if (existing && !same && (existing.active || BigInt(identity.generation) <= BigInt(existing.generation)))
    invalid('A different service generation owns this bot.');
  const base = newBot(
    {
      name: config.name,
      personality: config.personality,
      projectId,
      hostId,
      providerId: config.providerId === undefined ? undefined : field(config.providerId),
      model: config.model === undefined ? undefined : field(config.model, 200)
    },
    replicaId(projectId, botInstanceId),
    now
  );
  const destinations: Record<string, string> = Object.create(null);
  if (!Array.isArray(config.routines) || config.routines.length > MAX_ROUTINES_PER_BOT) invalid();
  const seen = new Set<string>();
  const routines = config.routines.map((rawRoutine) => {
    const r = object(rawRoutine);
    const id = field(r.id);
    if (!/^[a-z0-9][a-z0-9_-]{0,127}$/i.test(id) || seen.has(id) || typeof r.enabled !== 'boolean') invalid();
    seen.add(id);
    const next = newRoutine(
      {
        name: r.name,
        kind: r.kind,
        prompt: r.prompt,
        timezone: r.timezone,
        enabled: r.enabled,
        asset: r.asset,
        currencies: r.currencies,
        cron: r.cron,
        ...(r.runAt !== undefined && { runAt: new Date(natural(r.runAt)).toISOString() })
      },
      id
    );
    if (r.topicId !== undefined) {
      destinations[id] = field(r.topicId);
      if (!next.kind || next.kind === 'agent') next.topicExecution = grant(r.execution, projectId, hostId);
    }
    priorState(r, next);
    const saved = same ? prior?.routines.find((row) => row.id === id) : undefined;
    if (saved) {
      // An edit may have crossed a completed remote turn. Do not resurrect a consumed one-shot or erase its receipt.
      next.lastRunAt = Math.max(next.lastRunAt ?? 0, saved.lastRunAt ?? 0) || undefined;
      next.runs = saved.runs;
      // During an active generation the owner knows whether the deferred minute
      // was consumed. A stale desktop snapshot cannot erase or resurrect it.
      next.waitingForMachineAt =
        next.enabled && (next.kind ?? 'agent') === 'agent' && next.kind === saved.kind &&
        saved.cron === next.cron && saved.runAt === next.runAt && saved.timezone === next.timezone
          ? saved.waitingForMachineAt
          : undefined;
      if (saved.runAt === next.runAt && next.runAt !== undefined && (saved.lastRunAt ?? 0) >= next.runAt)
        next.enabled = false;
      if (saved.kind === next.kind && saved.prompt === next.prompt) {
        next.lastResult = saved.lastResult;
        next.lastDigest = saved.lastDigest;
        if (saved.asset === next.asset) next.lastPrices = saved.lastPrices;
      }
    }
    return next;
  });
  return {
    ...base,
    instanceId: botInstanceId,
    createdAt: prior?.createdAt ?? now,
    mainThreadId: prior?.mainThreadId,
    topics: prior?.topics,
    topicSearchBefore: prior?.topicSearchBefore,
    routines,
    resident: {
      ...identity,
      active: true,
      revision,
      destinations,
      sequence: same ? existing!.sequence : 0,
      notices: same ? existing!.notices : [],
      tasks: same ? existing!.tasks : [],
      manualSequence: same ? existing!.manualSequence : 0,
      manual: same ? existing!.manual : []
    }
  };
}
