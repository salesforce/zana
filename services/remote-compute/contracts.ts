import { createHash } from 'node:crypto';
import { Cron } from 'croner';
import { z } from 'zod';
import type { RemoteProviderRegistration, RemoteTaskProvider } from '../../packages/plugin-sdk/src/remote-compute.js';

export const name = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,79}$/);
export const targetParallelism = z.string().regex(/^[1-8]$/).default('1').transform(Number);
export const access = z.enum(['monitor', 'operate', 'agent', 'compute']);
export const agentAccess = (role: string) => role === 'agent' || role === 'compute';
export const machineState = z.enum(['ready', 'paused', 'unknown', 'released']);
export const machineAction = z.enum(['suspend', 'resume', 'reconcile']);
export const exportKind = z.enum(['patch', 'log']);
export const chunkSize = 96 * 1024;
export const artifactQuery = z.strictObject({ id: z.uuid(), kind: exportKind, offset: z.number().int().min(0).max(2_000_000) });
export const readiness = z.strictObject({
  ready: z.boolean(), checkedAt: z.number().int(),
  reason: z.enum(['frozen', 'target-busy', 'capacity', 'account-busy', 'account-daily-limit', 'account-lease-limit', 'daily-limit', 'provider-unavailable', 'probe-unsupported', 'retention-limit']).nullable()
});
export const handle = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,149}$/);
export const machineReference = z.string().max(512).regex(/^[a-zA-Z0-9][a-zA-Z0-9:._/@+-]*$/);
export const prompt = z.string().trim().min(1).max(16000);
export const binding = z.strictObject({
  id: name, project: name, provider: name, account: name,
  settings: z.record(name, z.string().min(1).max(512))
});
export type Binding = z.infer<typeof binding>;
export const accountLimits = z.array(z.strictObject({
  account: name, dailyLimit: z.number().int().min(0).max(1000), capacity: z.number().int().min(1).max(32),
  dailyLeaseMinutes: z.number().int().min(0).max(60000).optional()
})).max(64);
export type AccountLimit = z.infer<typeof accountLimits>[number];
export const job = z.strictObject({ target: name, prompt });
export const proposals = z.array(job).min(1).max(8);
export const timing = z.union([
  z.strictObject({ at: z.iso.datetime({ offset: true }) }),
  z.strictObject({ cron: z.string().trim().max(100), timezone: z.string().min(1).max(80) })
]);
export const submit = job.extend({ requestId: z.uuid(), timing: timing.optional(), revision: z.string().length(64), notify: z.boolean().optional() });
export type Notify = (id: string, state: string) => Promise<void>;
export type Summarize = (reports: string[], signal: AbortSignal) => Promise<string>;
export const assignmentRef = z.strictObject({
  id: z.uuid().toLowerCase(), generation: z.number().int().positive()
});
// Only delegated CLI submissions opt into shared assignment ownership.
export const directSubmission = submit.extend({ assignment: assignmentRef.optional() });
export type Submission = z.infer<typeof directSubmission>;
export const actions = z.enum(['stop', 'suspend', 'resume', 'release', 'reconcile']);
export type Action = z.infer<typeof actions>;
export const observation = z.strictObject({
  state: z.enum(['running', 'waiting', 'succeeded', 'failed', 'cancelled']),
  summary: z.string().max(8192).optional(), branch: z.string().max(255).optional(),
  link: z.url({ protocol: /^https$/ }).max(1024).optional()
});
export const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
export class AdmissionRefused extends Error {}
export class AssignmentConflict extends AdmissionRefused {}
export class PreparationFailed extends Error {}
export class EnrollmentCleanupRequired extends PreparationFailed {
  readonly hostId: string;

  constructor(hostId: string, stage: string) {
    super(`Cloud machine bootstrap failed during ${stage}; check Connect for unrevoked machine ${hostId}`);
    this.hostId = z.uuid().parse(hostId);
  }
}

export function nextTime(spec: Submission['timing'], now: number): number | null {
  if (!spec) return null;
  if ('at' in spec) return Date.parse(spec.at) > now ? Date.parse(spec.at) : null;
  if (!/^[\d*/,-]+(?: +[\d*/,-]+){4}$/.test(spec.cron)) throw new Error('Expected five cron fields');
  new Intl.DateTimeFormat('en', { timeZone: spec.timezone });
  return new Cron(spec.cron, { timezone: spec.timezone, paused: true }).nextRun(new Date(now))?.getTime() ?? null;
}

export class ProviderRegistry {
  private readonly providers = new Map<string, RemoteProviderRegistration>();

  register(provider: RemoteProviderRegistration) {
    const id = name.parse(provider.id);
    if (provider.version !== 1 || typeof provider.create !== 'function' || this.providers.has(id)) throw new Error('Unsupported or duplicate provider');
    this.providers.set(id, provider);
    return this;
  }

  create(raw: Binding) {
    const config = binding.parse(raw);
    const registration = this.providers.get(config.provider);
    if (!registration) throw new Error(`Unknown or retired provider: ${config.provider}. Drain existing leases before changing targets.`);
    return registration.create(config);
  }
}

export class Targets {
  private readonly entries = new Map<string, { provider: RemoteTaskProvider; revision: string; project: string; account: string; providerId: string; agent?: string }>();

  close() {
    const providers = new Set(Array.from(this.entries.values(), entry => entry.provider));
    for (const provider of providers) {
      try { provider.close?.(); } catch { console.error('Remote provider shutdown failed'); }
    }
  }

  add(raw: Binding, provider: RemoteTaskProvider) {
    const config = binding.parse(raw);
    z.number().int().min(1).max(8).optional().parse(provider.parallelism);
    if (this.entries.size >= 64 || this.entries.has(config.id)) throw new Error('Duplicate or excessive targets');
    const revision = digest([config, provider.identity]);
    const agent = name.optional().parse(provider.agent);
    this.entries.set(config.id, { provider, revision, project: config.project, account: config.account, providerId: config.provider, agent });
    return revision;
  }

  project(id: string, revision: string) {
    const entry = this.entries.get(id);
    if (!entry || entry.revision !== revision) throw new AdmissionRefused('Destination unavailable');
    return entry.project;
  }

  account(id: string, revision: string) {
    const entry = this.entries.get(id);
    return entry?.revision === revision ? entry.account : undefined;
  }

  parallelism(id: string, revision: string) {
    const entry = this.entries.get(id);
    return entry?.revision === revision ? entry.provider.parallelism ?? 1 : 1;
  }

  resolve(id: string, revision: string) {
    const entry = this.entries.get(id);
    if (!entry || revision !== entry.revision) throw new Error('Unapproved destination');
    return entry.provider;
  }

  list() {
    return Array.from(this.entries, ([id, { project, provider, revision, providerId, agent }]) => ({
      id, project, revision, provider: providerId, agent, description: provider.description, stop: !!provider.stop,
      machine: !!provider.machine, artifacts: !!provider.machine?.artifact, leaseMinutes: provider.machine?.leaseMinutes,
      parallelism: this.parallelism(id, revision), checkpointFork: !!provider.machine?.checkpointFork,
      reusePerSchedule: !!provider.machine?.reusePerSchedule, persistentCheckout: !!provider.machine?.persistentCheckout, preflight: !!provider.preflight
    }));
  }
}

export async function boundedJson(response: Response, limit = 1024 * 1024): Promise<unknown> {
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw new Error(`HTTP ${response.status}`);
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const item = await reader.read();
      if (item.done) return JSON.parse(Buffer.concat(chunks).toString('utf8'));
      size += item.value.length;
      if (size > limit) throw new Error('Response too large');
      chunks.push(item.value);
    }
  } finally { await reader.cancel(); }
}
