import { randomUUID } from 'node:crypto';
import type { ZccPluginApi } from '@zana-ai/zcc-plugin-sdk/server';
import { type Bot, BotValidationError } from './model.js';
import type { BotService } from './service.js';
import { object, field, type History } from './owner-state.js';
import { continuityCall, type ContinuityInspection } from './continuity-call.js';
import type { ContinuityView } from './continuity-types.js';
import { assertBound, ContinuityMirror } from './continuity-mirror.js';
import { ContinuityWorker, work, type Send } from './continuity-worker.js';
import {
  authorizedConversation,
  assignment,
  bounded,
  display,
  hash,
  initialCheckpoint,
  invalid,
  pack,
  submission,
  unpack,
  type Authority,
  type Submission
} from './continuity-state.js';
import { isGmailMonitor } from './gmail.js';
import { sanitizeVisibleText } from './monitor.js';

type Call = (request: { op: string; sessionId: string; [key: string]: unknown }) => Promise<unknown>;
type Device = Extract<ContinuityInspection, { installed: true }>;
const offline = 'Cannot verify execution ownership. Reconnect to the coordinator. No new work will be started here.';
const pendingKey = (bot: Bot) => 'continuity:pending:' + bot.instanceId;
const viewKey = (bot: Bot) => 'continuity:view:' + bot.instanceId;
const empty = (): ContinuityView => ({
  installed: false,
  activated: false,
  connected: false,
  paused: false,
  retired: false,
  devices: [],
  events: [],
  items: [],
  blocked: []
});

export class Continuity {
  private readonly sessionId = randomUUID();
  private readonly worker: ContinuityWorker;
  private readonly mirror: ContinuityMirror;
  private stopped = false;
  private ticking = false;
  private syncing = false;
  private readonly send: Send;
  private lastProjection = '';
  private lastProblem?: string;
  private readonly transport: Call;
  constructor(
    private readonly zcc: ZccPluginApi,
    private readonly service: BotService,
    private readonly history: History,
    private readonly hasPendingWebhook: (bot: Bot) => boolean,
    call?: Call
  ) {
    this.transport = call ?? ((input) => continuityCall(zcc, input));
    this.send = async (request) => {
      if (this.stopped) return invalid();
      const state = (await this.transport({ ...request, sessionId: this.sessionId })) as Authority;
      if (
        !state ||
        !Number.isSafeInteger(state.epoch) ||
        !Number.isSafeInteger(state.now) ||
        !Array.isArray(state.items) ||
        !Array.isArray(state.devices)
      )
        return invalid();
      return state;
    };
    this.mirror = new ContinuityMirror(zcc, service, this.send);
    this.worker = new ContinuityWorker(zcc, this.send, async (path) => {
      const file = object(await this.transport({ op: 'read', sessionId: this.sessionId, path }));
      return bounded(file.text, 16384);
    });
  }
  private async inspect(): Promise<ContinuityInspection> {
    return (await this.transport({ op: 'inspect', sessionId: this.sessionId })) as ContinuityInspection;
  }
  private async current(device: Device) {
    const state = await this.send({ op: 'status' });
    if (state.assistantId !== device.assistantId || state.deviceId !== device.deviceId) return invalid();
    return state;
  }
  private async primary(ref: string) {
    const bot = await this.service.requireBot(ref);
    if (!bot.isPrimaryAssistant || !bot.instanceId || bot.resident || bot.autonomy)
      return invalid('Open the built-in Zana assistant.');
    return bot;
  }

  /** Keep the membership heartbeat independent of model inference and UI calls. */
  async pulse() {
    if (this.ticking || this.stopped) return;
    this.ticking = true;
    try {
      const device = await this.inspect();
      if (!device.installed) {
        this.service.checkingInstallation = false;
        this.worker.observe();
        return;
      }
      let bot = this.service.store.snapshot().find((b) => b.isPrimaryAssistant);
      const frozen = 'frozen' in device && device.frozen === true;
      if (device.role === 'controller' && !bot?.continuity && !frozen) {
        this.service.checkingInstallation = false;
        return;
      }
      if (device.role === 'controller' && !bot?.continuity) this.service.checkingInstallation = true;
      let state = await this.current(device);
      if (device.role === 'controller' && !bot?.continuity) {
        // An independent activation marker may outlive the laptop KV. Rebind
        // only the exact original assistant and keep all other restores frozen.
        if (
          !bot ||
          !state.snapshot ||
          bot.instanceId !== unpack(state).source ||
          bot.mainThreadId !== unpack(state).homeId
        )
          return;
        const source = bot;
        bot = await this.service.withScheduleLock(
          source.id,
          () =>
            this.service.store.changeInstance(source, (row) => {
              row.continuity = {
                assistantId: device.assistantId,
                deviceId: device.deviceId,
                phase: state.retired ? 'retiring' : 'active'
              };
            }),
          true
        );
        this.service.changed(bot.id);
      }
      this.service.checkingInstallation = false;
      if (state.retired) {
        this.worker.observe();
        if (device.role === 'controller' && bot?.continuity?.phase === 'retiring') {
          await this.service.withScheduleLock(bot.id, async () => {
            const current = await this.primary(bot.id);
            if (current.continuity?.phase === 'retiring') await this.finishRetirement(current, device, state);
          });
        }
        return;
      }
      if (state.activated) unpack(state);
      if (device.role === 'controller') {
        if (!bot) return;
        assertBound(bot, state);
      }
      // inspect and beat run on the pinned primary daemon. The supervisor
      // separately verifies the physical standby checkout before a ready beat.
      let ready = Boolean(await this.zcc.sdk.system.defaultHost());
      if (ready && state.activated) {
        const profile = unpack(state);
        const wantsModel =
          profile.provider !== 'none' &&
          (profile.schedules.some((r) => r.kind !== 'reminder') ||
            state.items.some(
              (i) => ['queued', 'claimed'].includes(i.status) && !['reminder', 'event'].includes(i.kind)
            ));
        if (wantsModel) {
          const providers = await this.zcc.sdk.providers.list().catch(() => []);
          if (!providers.some((p) => p.id === profile.provider && p.available)) {
            ready = false;
            this.lastProblem =
              'The required provider is unavailable on this machine. Check its installation and login.';
          }
        }
      }
      state = await this.send({ op: 'beat', ready, revision: state.revision });
      this.worker.observe(state);
      if (!state.activated) return;
      if (device.role === 'controller' && bot && !this.syncing) {
        this.syncing = true;
        void this.reconcile(bot)
          .catch(() => {
            this.lastProblem = 'Results have not fully synchronized. Refresh to try again.';
          })
          .finally(() => {
            this.syncing = false;
          });
      }
      if (ready && state.active && !this.stopped && !this.worker.busy) {
        void this.worker.execute(state, device.project).catch(() => {
          this.lastProblem = 'A work request could not be confirmed. Check the queue and provider.';
        });
      }
    } catch {
      this.worker.observe();
    } finally {
      this.ticking = false;
    }
  }

  private async reconcile(previous: Bot) {
    await this.service.withScheduleLock(previous.id, async () => {
      const bot = await this.primary(previous.id);
      if (!bot.continuity || bot.instanceId !== previous.instanceId) return;
      const state = await this.send({ op: 'status' });
      assertBound(bot, state);
      if (state.activated) await this.receive(bot, state);
    });
  }

  private async receive(bot: Bot, state: Authority) {
    assertBound(bot, state);
    if (state.activated && bot.continuity?.phase === 'activating') {
      bot = await this.service.store.changeInstance(bot, (b) => {
        b.continuity!.phase = 'active';
      });
      this.service.changed(bot.id);
    }
    const latest = await this.mirror.sync(bot, state);
    this.lastProblem = undefined;
    return latest;
  }

  async status(ref: string): Promise<ContinuityView> {
    const bot = await this.primary(ref);
    let device: ContinuityInspection | undefined;
    try {
      device = await this.inspect();
      if (!device.installed && !bot.continuity) {
        this.service.checkingInstallation = false;
        return empty();
      }
      if (!device.installed || device.role !== 'controller') return invalid();
      const state = await this.current(device);
      if (bot.continuity) assertBound(bot, state);
      if (!bot.continuity && !device.frozen && !state.activated) this.service.checkingInstallation = false;
      if (!bot.continuity && state.activated)
        return invalid('This controller already belongs to a different active assistant.');
      return await this.project(bot, device, state);
    } catch {
      const cached = await this.zcc.storage.kv.get<ContinuityView>(viewKey(bot));
      const saved = cached?.deviceId === bot.continuity?.deviceId && bot.continuity ? cached : undefined;
      return {
        ...(saved ?? empty()),
        installed: !!device?.installed || !!bot.continuity,
        connected: false,
        active: false,
        phase: bot.continuity?.phase,
        activated: !!bot.continuity,
        binding: undefined,
        reason: offline
      };
    }
  }

  private async project(bot: Bot, device: Device, state: Authority): Promise<ContinuityView> {
    const pending = await this.zcc.storage.kv.get<Submission>(pendingKey(bot));
    const skipped = (await this.zcc.storage.kv.get<string[]>('continuity:undelivered:' + state.assistantId)) ?? [];
    const blocked = state.snapshot ? [...unpack(state).blocked] : [];
    if (skipped.length)
      blocked.push('Some results could not be delivered to their original conversations. Review them in Monitor.');
    if (!device.project) blocked.push('This installation has no approved directory for file checks.');
    const view: ContinuityView = {
      installed: true,
      connected: true,
      activated: state.activated,
      phase: bot.continuity?.phase,
      paused: state.paused,
      retired: state.retired,
      role: device.role,
      deviceId: device.deviceId,
      project: device.project,
      ownerId: state.ownerId,
      active: state.active,
      epoch: state.epoch,
      expiresAt: state.expiresAt,
      lastSyncAt: state.now,
      revision: state.revision,
      drainingTo: state.drainingTo,
      returnMode: state.returnMode,
      devices: state.devices,
      items: state.items.map((item) => {
        const row = display(item);
        if (skipped.includes(item.id))
          row.reason = 'The original conversation is unavailable. Its result was not forwarded.';
        else if (item.status === 'queued') {
          if (row.runAt && row.runAt > state.now) row.reason = 'Waiting for the scheduled time.';
          else if (state.paused) row.reason = 'Automation is paused.';
          else if (!state.ownerId) row.reason = 'Waiting for an eligible machine.';
          else if (row.topicId && !unpack(state).conversations.some((t) => t.id === row.topicId))
            row.reason = 'Topic access changed. Review and cancel this request.';
        }
        return row;
      }),
      events: state.events,
      blocked,
      reason: this.worker.problem ?? this.lastProblem,
      ...(!state.activated && {
        textRoutines: bot.routines
          .filter((r) => r.enabled && (r.kind ?? 'agent') === 'agent' && !isGmailMonitor(bot, r))
          .map(({ id, name }) => ({ id, name }))
      }),
      ...(pending && { pending: { ...pending, message: sanitizeVisibleText(pending.message) } })
    };
    // Bind the native authorization to the reviewed state, excluding liveness
    // timestamps that advance every heartbeat.
    view.binding = hash(
      bot.instanceId,
      bot.projectId,
      bot.hostId,
      bot.mainThreadId,
      bot.continuity,
      state.assistantId,
      device.deviceId,
      bot.topics?.map((t) => [t.threadId, t.requestId]),
      state.activated,
      state.paused,
      state.retired,
      state.epoch,
      state.revision,
      state.ownerId,
      state.returnMode,
      state.drainingTo,
      state.devices.map((d) => [d.id, d.name, d.revoked]),
      state.items.map((item) => [item.id, item.status, item.updatedAt]),
      pending,
      bot.routines.map((r) => [
        r.id,
        r.name,
        r.kind,
        r.cron,
        r.runAt,
        r.timezone,
        r.enabled,
        r.prompt,
        r.topicThreadId,
        r.topicExecution
      ]),
      bot.personality,
      bot.providerId,
      bot.model
    );
    if (bot.continuity && this.lastProjection !== view.binding) {
      const cached = {
        ...view,
        binding: undefined,
        items: view.items
          .slice(0, 24)
          .map((i) => ({ ...i, message: i.message?.slice(0, 1000), result: i.result?.slice(0, 2000) }))
      };
      await this.zcc.storage.kv.set(viewKey(bot), cached);
      this.lastProjection = view.binding;
    }
    return view;
  }

  private async statusForNewHome(bot: Bot, homeId: string, expected: string) {
    const device = await this.inspect();
    if (!device.installed || device.role !== 'controller' || bot.mainThreadId !== homeId) return invalid();
    const state = await this.current(device);
    if ((await this.project({ ...bot, mainThreadId: undefined }, device, state)).binding !== expected)
      return invalid();
    return (await this.project(bot, device, state)).binding!;
  }

  async control(raw: unknown): Promise<ContinuityView> {
    const input = object(raw);
    const target = await this.primary(field(input.bot));
    const action = field(input.action);
    let expected = field(input.binding);
    if (action === 'activate' && !target.continuity) {
      const viewed = await this.status(target.id);
      if (!viewed.connected || viewed.retired || viewed.activated) return invalid();
      if (viewed.binding !== expected)
        return invalid('The assistant or its work changed. Refresh before confirming.');
      const home = await this.service
        .openMainThread(target.id)
        .catch(() => invalid('Could not prepare the current Zana Home for failover.'));
      if (!target.mainThreadId) {
        // Creating the first empty Home is the only permitted change to the
        // reviewed target. A concurrent Project, schedule or profile edit fails.
        const refreshed = await this.primary(target.id);
        const before = await this.statusForNewHome(refreshed, home.threadId, expected);
        expected = before;
      }
    }
    return this.service.withScheduleLock(
      target.id,
      async () => {
        let bot = await this.primary(target.id);
        if (bot.instanceId !== target.instanceId) return invalid();
        const device = await this.inspect();
        if (!device.installed || device.role !== 'controller') return invalid();
        let state = await this.current(device);
        if (bot.continuity) assertBound(bot, state);
        const view = await this.project(bot, device, state);
        if (view.binding !== expected)
          return invalid('The assistant or its work changed. Refresh before confirming.');
        if (action === 'activate') {
          if (!state.activated) {
            if (state.retired) return invalid();
            this.service.enrolling.add(bot.id);
            let checkpoint: string;
            try {
              await this.service.assertTransferIdle(bot);
              if (this.hasPendingWebhook(bot)) return invalid('Finish pending webhook deliveries first.');
              const approved = input.textRoutineIds ?? [];
              if (
                !Array.isArray(approved) ||
                approved.length > 20 ||
                approved.some((id) => !view.textRoutines?.some((r) => r.id === id))
              )
                return invalid();
              checkpoint = pack(
                await initialCheckpoint(this.zcc, this.history, bot, state, approved).catch((error) => {
                  if (error instanceof BotValidationError) throw error;
                  return invalid('Could not read the approved conversation and memory checkpoint.');
                })
              );
              // An uncertain activation stays frozen even after a process restart.
              if (!bot.continuity)
                bot = await this.service.store.changeInstance(bot, (row) => {
                  row.continuity = {
                    assistantId: device.assistantId,
                    deviceId: device.deviceId,
                    phase: 'activating'
                  };
                });
              this.service.changed(bot.id);
              await this.service.assertTransferIdle(bot);
              if (this.hasPendingWebhook(bot)) return invalid('Finish pending webhook deliveries first.');
            } finally {
              this.service.enrolling.delete(bot.id);
            }
            state = await this.send({ op: 'activate', snapshot: checkpoint });
          }
          assertBound(bot, state);
        } else if (!bot.continuity) return invalid();
        if (state.retired) {
          if (action !== 'retire' && action !== 'sync') return invalid();
          return this.finishRetirement(bot, device, state);
        }
        if (!state.activated) return invalid('Activation has not been confirmed. Retry activation.');
        const epoch = state.epoch;
        switch (action) {
          case 'activate':
          case 'sync':
            break;
          case 'transfer':
          case 'revoke':
            state = await this.send({ op: action, epoch, targetId: field(input.targetId) });
            break;
          case 'policy':
            if (!['automatic', 'manual'].includes(String(input.returnMode))) return invalid();
            state = await this.send({ op: action, epoch, returnMode: input.returnMode });
            break;
          case 'pause':
          case 'resume':
            state = await this.send({ op: action, epoch });
            break;
          case 'submit':
            state = await this.submit(bot, state, input);
            break;
          case 'clearPending':
            if (!view.pending) return invalid();
            await this.zcc.storage.kv.delete(pendingKey(bot));
            break;
          case 'cancel':
          case 'resolve': {
            const id = field(input.workId);
            const entry = state.items.find((i) => i.id === id);
            if (!entry || !(entry.status === 'review' || (entry.status === 'queued' && action === 'cancel')))
              return invalid();
            const result =
              action === 'resolve'
                ? JSON.stringify({ text: bounded(input.evidence, 2000), deviceId: device.deviceId, reviewed: true })
                : undefined;
            state = await work(this.send, state, {
              op: action,
              id,
              ...(result && { receipt: hash('review', id, result), result })
            });
            break;
          }
          case 'retire':
            if (
              !state.paused ||
              view.pending ||
              state.items.some((i) => !['completed', 'cancelled'].includes(i.status))
            )
              return invalid('Pause and resolve pending work before returning to laptop only.');
            await this.mirror.sync(bot, state);
            bot = await this.service.store.changeInstance(bot, (row) => {
              row.continuity!.phase = 'retiring';
            });
            state = await this.send({ op: 'retire', epoch, revision: state.revision });
            return this.finishRetirement(bot, device, state);
          default:
            return invalid('Unknown failover action.');
        }
        this.worker.observe(state);
        state = await this.receive(bot, state);
        this.service.changed(bot.id);
        return this.project(await this.primary(bot.id), device, state);
      },
      true
    );
  }

  private async finishRetirement(bot: Bot, device: Device, state: Authority) {
    if (!state.retired || state.activated || state.ownerId !== null || bot.continuity?.phase !== 'retiring')
      return invalid();
    assertBound(bot, state);
    await this.mirror.sync(bot, state);
    await this.mirror.restoreWatermarks(bot, state);
    const release = object(
      await this.transport({
        op: 'releaseLocal',
        sessionId: this.sessionId,
        epoch: state.epoch,
        revision: state.revision
      })
    );
    if (release.released !== true) return invalid('The laptop installation has not confirmed retirement.');
    const saved = await this.service.store.changeInstance(bot, (row) => {
      delete row.continuity;
    });
    this.service.checkingInstallation = false;
    await this.zcc.storage.kv.delete(viewKey(bot));
    this.service.changed(bot.id);
    return this.project(saved, device, state);
  }

  private async submit(bot: Bot, state: Authority, input: Record<string, unknown>) {
    if (state.paused || bot.continuity?.phase !== 'active') return invalid();
    const profile = unpack(state);
    let request = submission(input, profile);
    if (!(await authorizedConversation(this.zcc, bot, profile, request.topicId ?? profile.homeId)))
      return invalid('The original conversation is no longer available.');
    const prior = await this.zcc.storage.kv.get<Submission>(pendingKey(bot));
    if (prior) {
      if (
        prior.requestId !== request.requestId ||
        !(prior.message === request.message || sanitizeVisibleText(prior.message) === request.message) ||
        hash({ ...request, message: prior.message }) !== hash(prior)
      )
        return invalid('Review the previous assignment before starting another.');
      request = prior;
    } else {
      if (request.runAt !== undefined && request.runAt <= state.now) return invalid('Choose a future time.');
      await this.zcc.storage.kv.set(pendingKey(bot), request);
    }
    const command = assignment(profile, request);
    const next = await work(this.send, state, command);
    if (next.item?.id !== command.id || next.item.digest !== command.digest) return invalid();
    await this.zcc.storage.kv.delete(pendingKey(bot));
    return next;
  }

  start() {
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      await this.pulse();
      if (!this.stopped) {
        timer = setTimeout(() => void tick(), 10000);
        timer.unref?.();
      }
    };
    this.service.checkingInstallation = true;
    void tick();
    return () => {
      this.stopped = true;
      clearTimeout(timer);
      this.worker.dispose();
    };
  }
}

export function registerContinuity(
  zcc: ZccPluginApi,
  service: BotService,
  history: History,
  hasPendingWebhook: (bot: Bot) => boolean
) {
  const controller = new Continuity(zcc, service, history, hasPendingWebhook);
  zcc.background.service('assistant-failover', () => controller.start());
  zcc.rpc.method('continuityStatus', (raw) => controller.status(field(object(raw).bot)));
  zcc.rpc.method('desktop.continuityControl', async (raw) => {
    try {
      return await controller.control(raw);
    } catch (error) {
      if (error instanceof BotValidationError) throw error;
      throw new BotValidationError(
        'The coordinator did not confirm the change. Refresh and check the original request.'
      );
    }
  });
  zcc.hooks.on(async ({ threadId }) => {
    const primary = service.store.snapshot().find((b) => b.isPrimaryAssistant && service.frozen(b));
    if (!threadId || !primary) return { action: 'proceed' };
    const reject = {
      action: 'reject' as const,
      message: 'Use Zana Home or Monitor to send work through the active machine.'
    };
    const role = service.roleOf(threadId);
    if (role.kind !== 'thread') return role.bot.instanceId === primary.instanceId ? reject : { action: 'proceed' };
    // Old Homes, archived jobs and record threads may no longer have a live
    // registry row. Verify the service-owned origin and immutable identity.
    const thread = await zcc.sdk.threads.get({ threadId });
    if (thread?.originPluginId === zcc.pluginId) {
      const meta = await zcc.sdk.threads.getPluginMetadata({ threadId });
      if (meta.botInstanceId === primary.instanceId && meta.botId === primary.id) return reject;
    }
    return { action: 'proceed' };
  });
  return controller;
}
