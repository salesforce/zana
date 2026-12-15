import type { PluginPeerRequest, PluginSdkPeers, ZccPluginApi } from '@zana-ai/zcc-plugin-sdk/server';
import { negotiateProtocol, validateAppliedReceipt, validateHandshake, validateSessionOffer, validateAncestryPage,
  validateTransfer, validateChunk, validateReceiptQuery, transferQuery, validateMissing, validateManualConsent,
  type PeerHandshake, type PeerSessionOffer, type PeerSessionExpectation, type PeerTransfer } from './peer-protocol.js';
import { DesignDocSyncStore, delivered, classifyDelivery, type DocSyncStatus, type FrozenSyncIntent, type ReceiveScope } from './sync-store.js';
import { CONSENT_REQUIRED_ERROR, MAX_STALL_STRIKES, boundSyncError, deliveryReasonCode, receiverParkedError } from '../shared/sync-classify.js';
import { createHash } from 'node:crypto';
import type { PeerDiagnostics, SyncQueueEntry, CompareResult } from '../shared/sync-diagnostics.js';

/** What one sync pass did. `blocked` is the legacy total of everything not delivered. */
export interface SyncSummary { attempted: number; synced: number; blocked: number; waiting: number; needsChoice: number; failed: number }
import { MAX_PEER_CHUNK_BYTES, MAX_PEER_WINDOW_CHUNKS, PEER_CALL_TIMEOUT_MS, PEER_COMPACTION_BATCH, PEER_MIN_PROTOCOL_VERSION, PEER_PENDING_TICK_MS, PEER_PROTOCOL_VERSION } from '../shared/peer-limits.js';
import { PeerProtocolError, ManualConsentRequiredError, CONSENT_REQUIRED_STAGE, RECEIVER_PARKED_STAGE, type PeerAppliedReceipt } from '../shared/peer-contract.js';
import type { DocActor, PeerConflictChoices, PeerResolutionChoice } from '../shared/contract.js';

type ReceiverFence = Pick<PluginPeerRequest, 'signal' | 'scope' | 'grantEpoch' | 'commitSync'>;

const CHUNKS_PER_HEARTBEAT_YIELD = 16;
/** Docs frozen per synchronous store transaction on a manual Sync; the worker yields between pages. */
const MANUAL_FREEZE_PAGE_DOCS = 32;
/** One delivery pass stops starting new docs after this long; the next tick continues with the rest. */
const PASS_BUDGET_MS = 60_000;

/** The other computer answered that it parked this transfer; the delivery is set aside, not retried. */
class ReceiverParkedError extends PeerProtocolError {
  constructor(step: string, strikes: number) { super('invalid', receiverParkedError(step, strikes)); this.name = 'ReceiverParkedError'; }
}

/** Throws when a receiver's reply is its "parked" answer; any other reply passes through untouched. */
function rejectParked(reply: unknown): void {
  const answer = reply as { stage?: unknown; step?: unknown; strikes?: unknown } | null;
  if (answer && typeof answer === 'object' && answer.stage === RECEIVER_PARKED_STAGE) {
    throw new ReceiverParkedError(typeof answer.step === 'string' ? answer.step : 'unknown', Number.isFinite(answer.strikes) ? Number(answer.strikes) : MAX_STALL_STRIKES);
  }
}

/** Platform authenticates pair/capability; DD verifies store, roster and payload. */
export class DesignDocPeerService {
  private running: Promise<SyncSummary> | null = null;
  /** Set when the owner asks for one doc while a backlog pass runs: the pass stops after its current doc. */
  private pauseRequested = false;
  private syncTail: Promise<unknown> = Promise.resolve();
  private readonly abort = new AbortController();
  private timer: ReturnType<typeof setInterval> | null = null;
  private scheduleDelivery: (() => void) | null = null;
  private peers: PluginSdkPeers | null = null;
  private lastWarning = '';
  private lastSummary = '';

  constructor(private readonly sync: DesignDocSyncStore, private readonly changed: (docId: string) => void = () => {}) {}

  initialize(): void { this.sync.initializeLocal(); }

  register(zcc: ZccPluginApi): void {
    this.peers = zcc.sdk.peers;
    zcc.sdk.peers.handle('manual', async (request) => {
      // Accept the inbound consent, but do NOT eagerly schedule delivery here: the sender follows up with an explicit
      // 'manual-deliver' only after it has completed its own ACK (flipping its inbound session to 'accepted'). Scheduling
      // a background delivery on bare accept races that ACK — the peer would ship a private draft while this side's
      // inbound session is still 'waiting', tripping the strict bilateral-consent gate. 'manual-deliver' is the sanctioned,
      // race-free delivery trigger.
      const { consent, accepted } = await this.acceptManualConsent(request);
      return { manualId: consent.manualId, accepted };
    });
    zcc.sdk.peers.handle('manual-deliver', async (request) => {
      const { accepted } = await this.acceptManualConsent(request);
      if (!accepted || !this.peers) throw new PeerProtocolError('invalid', 'bilateral manual consent missing');
      return this.deliverPending(this.peers);
    });
    zcc.sdk.peers.handle('handshake', (request) => {
      const { peerId, body } = request;
      this.requireFence(request);
      return this.handshake(peerId, body, request.grantEpoch);
    });
    zcc.sdk.peers.handle('offer', (request) => {
      const { peerId, body } = request;
      // Older hosts must not bypass revocation fences. No async work in SQL transaction.
      if (!request.commitSync || !Number.isSafeInteger(request.grantEpoch)) {
        throw new PeerProtocolError('invalid', 'host does not provide durable peer commit fence');
      }
      return this.offer(peerId, body, request);
    });
    zcc.sdk.peers.handle('receipt-query', (request) => {
      const { peerId, body } = request;
      this.requireFence(request);
      return this.receiptQuery(peerId, body, request.grantEpoch);
    });
    for (const method of ['transfer', 'chunk', 'apply', 'missing', 'cancel', 'ancestry'] as const) {
      zcc.sdk.peers.handle(method, (request) => {
        const { peerId, body } = request;
        return this.receiveTransfer(method, peerId, body, request);
      });
    }
    zcc.onDispose(() => {
      this.abort.abort();
      if (this.timer) clearInterval(this.timer);
      this.timer = null;
      this.scheduleDelivery = null;
      this.peers = null;
    });
  }

  /** Validates and durably records a peer's manual consent under the commit fence. */
  private async acceptManualConsent(request: PluginPeerRequest): Promise<{ consent: ReturnType<typeof validateManualConsent>; accepted: boolean }> {
    this.requireFence(request);
    const packet = request.body as Partial<PeerHandshake>;
    this.requireRosterPeer(this.requireGroup().repoId, String(packet.senderReplicaId), request.peerId);
    const consent = validateManualConsent(request.body, this.expectation(String(packet.senderReplicaId), request.grantEpoch));
    const accepted = await request.commitSync(() => {
      this.requireFence(request);
      this.requireRosterPeer(consent.repoId, consent.senderReplicaId, request.peerId);
      validateManualConsent(consent, this.expectation(consent.senderReplicaId, request.grantEpoch));
      return this.sync.acceptManual(consent.senderReplicaId, consent.manualId, consent.heads);
    });
    this.requireCurrentRequest(consent, request.peerId, request);
    return { consent, accepted };
  }

  /** Background failures stay non-fatal but leave a bounded, deduplicated trace. */
  private warnOnce(operation: string, error: unknown): void {
    if (this.abort.signal.aborted) return;
    const text = boundSyncError(`${operation}: ${error instanceof Error ? error.message : String(error)}`);
    if (text === this.lastWarning) return;
    this.lastWarning = text;
    console.warn(`[design-docs] ${text}`);
  }

  start(peers: PluginSdkPeers): void {
    this.peers = peers;
    if (this.timer || this.abort.signal.aborted) return;
    const deliver = () => {
      if (!this.abort.signal.aborted && this.status().configured) void this.deliverPending(peers).catch((error) => this.warnOnce('scheduled peer delivery failed', error));
    };
    this.scheduleDelivery = () => queueMicrotask(deliver);
    this.timer = setInterval(deliver, PEER_PENDING_TICK_MS);
    this.timer.unref();
    this.scheduleDelivery();
  }

  /** Scheduled callback runs only after synchronous outer SQL transaction returns. */
  mutationCommitted(): void { this.scheduleDelivery?.(); }

  conflicts(docId: string, cursor?: string) { return this.sync.conflicts(docId, cursor); }
  conflictReview(docId: string, remoteHead: string) { return this.sync.conflictReview(docId, remoteHead); }
  conflictFile(docId: string, remoteHead: string, path: string) { return this.sync.conflictFile(docId, remoteHead, path); }
  resolveConflict(input: { docId: string; expectedHead: string; remoteHead: string; choice?: PeerResolutionChoice; choices?: PeerConflictChoices }, actor: DocActor): string {
    const head = this.sync.resolveConflict(input, actor);
    this.changed(input.docId);
    return head;
  }

  status(): { configured: boolean; repoId?: string; replicaId?: string; groupId?: string; rosterEpoch?: number; members: ReturnType<DesignDocSyncStore['members']> } {
    const local = this.sync.localRepository();
    if (!local?.groupId || local.rosterEpoch < 1 || this.sync.isRetiringReplica(local.repoId, local.replicaId)) return { configured: false, members: [] };
    return { configured: true, repoId: local.repoId, replicaId: local.replicaId, groupId: local.groupId,
      rosterEpoch: local.rosterEpoch, members: this.sync.members(local.repoId) };
  }

  /** Read-only per-doc sync state for the UI. */
  docSyncStatuses(docId?: string): DocSyncStatus[] { this.promoteReceiveMarker(); return this.sync.docSyncStatuses(docId); }

  /** Queued deliveries with their stored errors, per doc and computer (R1, R8). */
  queuedDeliveries(docId?: string, limit?: number): SyncQueueEntry[] { this.promoteReceiveMarker(); return this.sync.queuedDeliveries(docId, limit); }

  /** Per computer: queue depth, oldest queued time, last errors. */
  peerDiagnostics(): PeerDiagnostics[] { this.promoteReceiveMarker(); return this.sync.peerDiagnostics(); }

  /** Salted content hashes per doc, for diffing two computers' output; null when sync is not set up. */
  compareDocs(offset?: number, limit?: number): CompareResult | null { return this.sync.compareDocs(offset, limit); }

  /** User invocation authorizes a database-wide persisted snapshot, never buffers. */
  syncNow(peers: PluginSdkPeers, docId?: string): Promise<SyncSummary> {
    // One Sync at a time: a second click waits for the first instead of racing it through the same phases.
    const run = this.syncTail.then(() => this.runSyncNow(peers, docId));
    this.syncTail = run.catch(() => undefined);
    return run;
  }

  /** Freezes in small pages with a yield between them, so a large database never blocks the worker for one long transaction. */
  private async freezeManualPages(docId?: string): Promise<void> {
    if (docId !== undefined) { this.sync.prepareManual('', { docId }); return; }
    let cursor: string | null = '';
    for (let page = 0; cursor !== null && page < 1000; page++) {
      cursor = this.sync.prepareManual(cursor, { limit: MANUAL_FREEZE_PAGE_DOCS });
      if (cursor !== null) await this.yieldToHeartbeat();
    }
  }

  /**
   * `docId` limits the whole call to that one doc: its freeze, its retry (which also revives a delivery parked after
   * repeated stalls) and its delivery. Without it the call covers the database in small, yielding steps.
   */
  private async runSyncNow(peers: PluginSdkPeers, docId?: string): Promise<SyncSummary> {
    this.requireGroup();
    const unfinished = this.sync.beginPhase(docId === undefined ? 'sync-all' : 'sync-doc');
    if (unfinished) console.warn(`[design-docs] the previous Sync did not finish (it was in the "${unfinished.slice(0, 32)}" phase); continuing in small steps`);
    try {
      await this.freezeManualPages(docId);
      await this.yieldToHeartbeat();
      this.sync.retryBlockedIntents(docId);
      // This computer's own receive-side strikes are cleared by the same owner action (the sender's are above).
      this.promoteReceiveMarker();
      this.sync.recvRevive(docId);
    } finally { this.sync.endPhase(); }
    const local = this.requireGroup();
    let awaiting = 0;
    for (const member of this.sync.members(local.repoId).filter((member) => member.replicaId !== local.replicaId)) {
      if (this.sync.isRetiringReplica(local.repoId, local.replicaId)) break;
      // Every waiting session, oldest first: each earlier Sync now left one behind, and the one naming a new draft sits last.
      const consents = this.sync.waitingManualConsents(member.replicaId);
      if (!consents.length) continue;
      let unanswered = false;
      try {
        const grants = (await peers.list({ signal: this.abort.signal })).filter((grant) => grant.id === member.machineId && grant.scope === local.repoId && grant.connected);
        if (grants.length !== 1) throw new PeerProtocolError('invalid', 'manual peer unavailable');
        const options = { scope: local.repoId, signal: this.abort.signal, timeoutMs: PEER_CALL_TIMEOUT_MS };
        for (const consent of consents) {
          // Manual consent packets stay at the oldest supported version; they carry no ancestry.
          const body = { ...this.handshakeFor(member.replicaId, grants[0]!.grantEpoch, PEER_MIN_PROTOCOL_VERSION), ...consent };
          const reply = await peers.call(member.machineId, 'manual', body, options) as { accepted?: unknown; manualId?: unknown };
          if (reply?.accepted !== true || reply.manualId !== consent.manualId) { unanswered = true; this.sync.noteManualAnswer(member.replicaId, 'not-accepted'); continue; }
          this.sync.noteManualAnswer(member.replicaId, 'accepted');
          await this.completeManualAck(peers, body, member.machineId);
          this.requireCurrentHandshake(body, member.machineId);
          await peers.call(member.machineId, 'manual-deliver', body, options);
          await this.yieldToHeartbeat();
        }
        if (unanswered) awaiting++;
      } catch (error) { awaiting++; this.sync.noteManualAnswer(member.replicaId, 'error'); this.warnOnce(`manual sync with ${member.machineId} awaiting`, error); }
    }
    const result = await this.deliverPending(peers, docId);
    return { ...result, blocked: result.blocked + awaiting, waiting: result.waiting + awaiting };
  }

  /**
   * Reconnect/startup callers may deliver frozen intents only, not current drafts. With `docId` only that doc's
   * deliveries run, ignoring retry backoff; a backlog pass already running is asked to stop after its current doc
   * rather than making the owner wait for it.
   */
  deliverPending(peers: PluginSdkPeers, docId?: string): Promise<SyncSummary> {
    if (this.running) {
      if (docId === undefined) return this.running;
      this.pauseRequested = true;
      return this.running.catch(() => undefined).then(() => this.deliverPending(peers, docId));
    }
    this.pauseRequested = false;
    this.running = this.deliver(peers, docId).finally(() => { this.running = null; });
    return this.running;
  }

  private async deliver(peers: PluginSdkPeers, docId?: string): Promise<SyncSummary> {
    const local = this.requireGroup();
    const startedAt = Date.now();
    this.runBackgroundPhase('sweep', () => this.sync.sweepAutoSettlements());
    let attempted = 0, synced = 0, blocked = 0, waiting = 0, needsChoice = 0, failed = 0;
    // Retry explicit frozen manual consent after restart/reconnect, never recapture drafts.
    for (const consent of docId === undefined ? this.sync.manualConsents() : []) {
      if (this.sync.isRetiringReplica(local.repoId, local.replicaId)) break;
      const member = this.sync.members(local.repoId).find((member) => member.replicaId === consent.memberReplicaId);
      if (!member || this.abort.signal.aborted) continue;
      try {
        const grants = (await peers.list({ signal: this.abort.signal })).filter((grant) => grant.id === member.machineId && grant.scope === local.repoId && grant.connected);
        if (grants.length !== 1) continue;
        const body = { ...this.handshakeFor(member.replicaId, grants[0]!.grantEpoch, PEER_MIN_PROTOCOL_VERSION), manualId: consent.manualId, heads: consent.heads };
        const reply = await peers.call(member.machineId, 'manual', body,
          { scope: local.repoId, timeoutMs: PEER_CALL_TIMEOUT_MS, signal: this.abort.signal }) as { accepted?: unknown; manualId?: unknown };
        this.sync.noteManualAnswer(member.replicaId, reply?.accepted === true && reply.manualId === consent.manualId ? 'accepted' : 'not-accepted');
        if (reply?.accepted === true && reply.manualId === consent.manualId) {
          await this.completeManualAck(peers, body, member.machineId);
        }
        await this.yieldToHeartbeat();
      } catch (error) { this.warnOnce(`manual consent retry for ${member.machineId} deferred`, error); /* Durable consent stays waiting for authorized reconnect. */ }
    }
    const intents = this.sync.readyIntents(local.repoId, 100, docId !== undefined, docId);
    for (const [intentIndex, intent] of intents.entries()) {
      // Local peers can answer through the bridge without returning to the worker event loop. Split backlog work into turns.
      if (intentIndex > 0) await this.yieldToHeartbeat();
      if (this.abort.signal.aborted || this.sync.isRetiringReplica(local.repoId, local.replicaId)) break;
      // A long backlog never holds the pass past its budget or in front of an owner's one-doc Sync; the next tick resumes it.
      if (intentIndex > 0 && (this.pauseRequested || Date.now() - startedAt > PASS_BUDGET_MS)) break;
      attempted++;
      // The attempt is recorded before any work (see beginAttempt): the watchdog kills a stalled worker without running a catch.
      let marked = false, strikes = 0, lastStep = '';
      // `await-*` names a step spent only waiting on the other computer: a stall found there earns no strike.
      const step = (name: string): void => { if (marked && name !== lastStep) { lastStep = name; this.sync.noteAttemptStep(intent, strikes, name); } };
      try {
        const begun = this.sync.beginAttempt(intent, 'peer-lookup');
        marked = true; strikes = begun.strikes;
        if (!begun.run) {
          attempted--; blocked++; failed++;
          console.warn(`[design-docs] delivery parked after repeated stalls doc=${intent.docId} step=${begun.stalledStep ?? 'unknown'}; sync that doc to retry it`);
          continue;
        }
        if (begun.stalledStep) console.warn(`[design-docs] previous delivery attempt stalled doc=${intent.docId} step=${begun.stalledStep} strike=${begun.strikes}`);
        const member = this.sync.members(local.repoId).find((item) => item.replicaId === intent.memberReplicaId);
        if (!member) throw new PeerProtocolError('invalid', 'intent recipient removed from roster');
        // machineId is the remote owning app instance ID, never a daemon/enrollment ID.
        step('await-peers');
        const grants = (await peers.list({ signal: this.abort.signal })).filter((peer) => peer.id === member.machineId && peer.scope === local.repoId);
        const grant = grants.length === 1 ? grants[0] : undefined;
        if (!grant?.connected || !Number.isSafeInteger(grant.grantEpoch) || grant.grantEpoch < 1) {
          throw new PeerProtocolError('invalid', 'peer grant unavailable');
        }
        // Open at the oldest version and advertise the newest: protocol-2 peers strip the extra key and answer 2.
        step('handshake');
        const handshake = { ...this.handshakeFor(member.replicaId, grant.grantEpoch, PEER_MIN_PROTOCOL_VERSION), maxProtocolVersion: PEER_PROTOCOL_VERSION };
        const options = { timeoutMs: PEER_CALL_TIMEOUT_MS, signal: this.abort.signal, scope: local.repoId };
        step('await-handshake');
        const remote = await peers.call(member.machineId, 'handshake', handshake, options);
        validateHandshake(remote, this.expectation(member.replicaId, grant.grantEpoch));
        const negotiated = Math.min(remote.protocolVersion, PEER_PROTOCOL_VERSION);
        this.sync.recordPeerProtocol(member.replicaId, negotiated);
        step('create-transfer');
        const transfer = this.createTransfer(intent, grant.grantEpoch, negotiated);
        const query = transferQuery(transfer);
        this.requireCurrentHandshake(transfer, member.machineId);
        step('await-receipt');
        let receipt = await peers.call(member.machineId, 'receipt-query', query, options);
        if (!receipt) {
          try {
            // Older payload-free ancestry first, so the transfer's inline stubs close over rows the receiver holds.
            step('ancestry');
            for (const page of this.sync.outgoingAncestry(intent, transfer)) {
              step('ancestry');
              this.requireCurrentHandshake(page, member.machineId);
              // Only the wait for the other computer's answer is `await-*`: local preparation before and after it can stall this one.
              step('await-ancestry');
              rejectParked(await peers.call(member.machineId, 'ancestry', page, options));
              step('ancestry');
              await this.yieldToHeartbeat();
            }
            this.requireCurrentHandshake(transfer, member.machineId);
            step('await-transfer');
            const staged = await peers.call(member.machineId, 'transfer', transfer, options) as { stage?: unknown } | null;
            rejectParked(staged);
            // The other computer holds this draft back until its own user also chooses Sync now; hold it and say so.
            if (staged?.stage === CONSENT_REQUIRED_STAGE) throw new PeerProtocolError('invalid', CONSENT_REQUIRED_ERROR);
            const maximumWindows = Math.ceil(transfer.blobs.reduce((sum, blob) => sum + Math.ceil(blob.bytes / MAX_PEER_CHUNK_BYTES), 0) / MAX_PEER_WINDOW_CHUNKS) + 1;
            for (let window = 0; window < maximumWindows; window++) {
              this.requireCurrentHandshake(transfer, member.machineId);
              step('await-missing');
              const missingReply = await peers.call(member.machineId, 'missing', query, options);
              rejectParked(missingReply);
              const missing = validateMissing(missingReply, transfer);
              if (!missing.chunks.length) break;
              step('chunks');
              for (const [chunkIndex, chunk] of missing.chunks.entries()) {
                step('chunks');
                const body = this.sync.outgoingChunk(transfer, chunk.blobHash, chunk.index);
                step('await-chunk');
                rejectParked(await peers.call(member.machineId, 'chunk', body, options));
                step('chunks');
                if ((chunkIndex + 1) % CHUNKS_PER_HEARTBEAT_YIELD === 0) await this.yieldToHeartbeat();
              }
              if (window === maximumWindows - 1) throw new PeerProtocolError('limit', 'missing chunk windows did not converge');
            }
            this.requireCurrentHandshake(transfer, member.machineId);
            step('await-apply');
            receipt = await peers.call(member.machineId, 'apply', query, options);
            rejectParked(receipt);
          }
          catch (error) {
            // Receiver may have committed before transport lost ACK.
            this.requireCurrentHandshake(transfer, member.machineId);
            step('await-receipt');
            receipt = await peers.call(member.machineId, 'receipt-query', query, options);
            if (!receipt) throw error;
          }
        }
        const applied = validateAppliedReceipt(receipt, transfer);
        step('await-peers');
        const currentGrants = (await peers.list({ signal: this.abort.signal })).filter((peer) => peer.id === member.machineId && peer.scope === local.repoId);
        const currentGrant = currentGrants.length === 1 ? currentGrants[0] : undefined;
        const current = this.requireGroup();
        this.requireRosterPeer(current.repoId, member.replicaId, member.machineId);
        if (this.abort.signal.aborted || current.rosterEpoch !== transfer.rosterEpoch ||
          (current.rosterDigest !== null && current.rosterDigest !== transfer.rosterDigest) || current.groupId !== transfer.groupId ||
          currentGrant?.grantEpoch !== transfer.grantEpoch || !currentGrant.connected) {
          throw new PeerProtocolError('invalid', 'authorization changed before receipt');
        }
        step('accept-receipt');
        this.sync.acceptTransferReceipt(intent, transfer, applied);
        if (delivered(applied.stage)) synced++;
        else {
          blocked++;
          const contentState = this.sync.docSyncStatuses(intent.docId)[0]?.state;
          if (applied.stage === 'conflict' && contentState === 'needs-choice') needsChoice++; else waiting++;
          this.logDeferred(intent, applied.stage, this.settleAttempt(intent, applied.stage, marked));
        }
      } catch (error) {
        if (error instanceof ReceiverParkedError) {
          // Only this delivery is set aside; the sender is healthy, so no strike and no retry until the owner syncs the doc.
          blocked++; failed++;
          console.warn(`[design-docs] the other computer parked this delivery doc=${intent.docId}; sync that doc on both computers to retry it`);
          this.parkDelivery(intent, error.message, marked);
          continue;
        }
        const message = error instanceof Error ? error.message : 'peer delivery failed';
        blocked++;
        if (classifyDelivery(message) === 'waiting') waiting++; else failed++;
        this.logDeferred(intent, message, this.settleAttempt(intent, message, marked));
      }
    }
    if (synced > 0) this.compactAfterSync();
    const settled = this.sync.takeSettlementCounts();
    if (Object.keys(settled).length) console.info(`[design-docs] automatic settlement: ${Object.entries(settled).map(([rule, count]) => `${rule} ${count}`).join(', ')}`);
    // One summary line per pass that had work; per-delivery lines are debug (see logDeferred).
    const summary = `sync pass: attempted ${attempted}, synced ${synced}, waiting ${waiting}, needs-choice ${needsChoice}, failed ${failed}`;
    if (attempted > 0 && summary !== this.lastSummary) console.info(`[design-docs] ${summary}`);
    this.lastSummary = attempted > 0 ? summary : '';
    return { attempted, synced, blocked, waiting, needsChoice, failed };
  }

  /** Debug trace of one deferred delivery: ids and a fixed reason code only, never the error text or file names. */
  private logDeferred(intent: FrozenSyncIntent, reason: string, attempts: number): void {
    const peer = this.sync.members(intent.repoId).find((member) => member.replicaId === intent.memberReplicaId)?.machineId ?? 'unknown';
    console.debug(`[design-docs] delivery deferred doc=${intent.docId} peer=${peer} direction=out reason=${deliveryReasonCode(reason)} attempts=${attempts}`);
  }

  private async yieldToHeartbeat(): Promise<void> {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }

  /**
   * Opportunistic retention after a completed sync: one deterministic oldest-first batch, never time-based.
   * The store's own gate (all data members on delta protocol) and pins decide; failures wait for the next sync.
   */
  private compactAfterSync(): void {
    this.runBackgroundPhase('compact', () => {
      try { this.sync.compact(PEER_COMPACTION_BATCH); } catch (error) { this.warnOnce('peer compaction skipped', error); /* capacity relief still runs before writes */ }
    });
  }

  /**
   * Runs a step that is outside any one delivery (settlement sweep, compaction). One that the watchdog killed leaves
   * its marker behind, and is then skipped for a few passes so it cannot stall every pass from the start.
   */
  private runBackgroundPhase(name: string, work: () => void): void {
    if (!this.sync.enterBackgroundPhase(name)) {
      this.warnOnce(`${name} step skipped`, new Error('the previous run did not finish; it is retried in a few passes'));
      return;
    }
    try { work(); } finally { this.sync.leaveBackgroundPhase(name); }
  }

  private parkDelivery(intent: FrozenSyncIntent, message: string, marked: boolean): void {
    try { this.sync.parkForReceiver(intent, message); }
    catch (failure) { this.warnOnce('recording a parked delivery failed', failure); this.settleAttempt(intent, message, marked); }
  }

  /** Turns a worker-death marker left by a previous process into a strike; never lets a database error fail the caller. */
  private promoteReceiveMarker(): void {
    try { this.sync.recvPromote(); } catch (error) { this.warnOnce('receive stall check skipped', error); }
  }

  /**
   * Runs one synchronous step of an inbound request with a write-ahead marker around it (own autocommit, cleared in the
   * same tick). A hard kill runs no finally, so the marker is what the next worker finds. A marker that cannot be written
   * never blocks the request.
   */
  private recvSync<T>(scope: ReceiveScope | null, step: string, work: () => T): T {
    const nonce = this.beginReceive(scope, step);
    try { return work(); } finally { this.endReceive(nonce); }
  }

  /** The same marker around a fenced commit: it runs inside the worker's transaction, where a write would roll back with a kill. */
  private async recvFenced<T>(scope: ReceiveScope | null, step: string, work: () => Promise<T>): Promise<T> {
    const nonce = this.beginReceive(scope, step);
    try { return await work(); } finally { this.endReceive(nonce); }
  }

  private beginReceive(scope: ReceiveScope | null, step: string): string | null {
    if (!scope) return null;
    try { return this.sync.recvBegin(scope, step); } catch (error) { this.warnOnce('receive stall marker skipped', error); return null; }
  }

  private endReceive(nonce: string | null): void {
    if (!nonce) return;
    try { this.sync.recvEnd(nonce); } catch (error) { this.warnOnce('receive stall marker release failed', error); }
  }

  /** The strike key of an inbound request from its raw header fields, before any heavy validation. Null when they are malformed. */
  private receiveScopeOf(method: string, packet: Record<string, unknown>): ReceiveScope | null {
    try {
      if (method === 'ancestry') {
        // A page has no scope hash and carries one doc's stubs: key on sender + doc + the page's first stub, never on the sender alone.
        const first = Array.isArray(packet.stubs) ? (packet.stubs[0] as { id?: unknown } | undefined)?.id : undefined;
        if (typeof packet.docId !== 'string' || typeof first !== 'string') return null;
        return this.sync.receiveScope(packet.senderReplicaId, createHash('sha256').update(`${packet.docId}\0${first}`).digest('hex'), packet.docId, 'anc-');
      }
      const heads = packet.heads && typeof packet.heads === 'object' ? Object.keys(packet.heads as object) : [];
      return this.sync.receiveScope(packet.senderReplicaId, packet.scopeHash, method === 'transfer' ? heads[0] ?? null : null);
    } catch { return null; }
  }

  /** True when this computer already holds the applied receipt for the request's scope: applied work is never parked. */
  private alreadyApplied(packet: Record<string, unknown>): boolean {
    if (typeof packet.sessionId !== 'string' || typeof packet.scopeHash !== 'string') return false;
    try {
      return !!this.sync.checkpoint(String(packet.repoId), String(packet.senderReplicaId), packet.sessionId, packet.scopeHash, packet.rosterDigest as string | undefined);
    } catch { return false; }
  }

  /**
   * Settles one attempt as deferred. If recording that fails (a database error), the in-flight stall marker is released
   * with the real error so a healthy doc is not left with a false strike, and the pass carries on with the next doc.
   */
  private settleAttempt(intent: FrozenSyncIntent, error: string, marked: boolean): number {
    try { return this.sync.deferIntent(intent, error, marked); }
    catch (failure) {
      this.warnOnce('recording a delivery result failed', failure);
      if (marked) { try { this.sync.releaseAttempt(intent, error); } catch { /* nothing more can be recorded */ } }
      return 0;
    }
  }

  handshake(peerId: string, input: unknown, grantEpoch = 1): PeerHandshake {
    const local = this.requireGroup();
    const packet = input as Partial<PeerHandshake>;
    this.requireRosterPeer(local.repoId, String(packet?.senderReplicaId ?? ''), peerId);
    // Generic epoch is owned by platform, not supplied payload-as-expectation.
    validateHandshake(input, this.expectation(String(packet.senderReplicaId), grantEpoch));
    return { ...this.handshakeFor(String(packet.senderReplicaId), grantEpoch, negotiateProtocol(input as PeerHandshake)), grantEpoch };
  }

  async offer(peerId: string, input: unknown, fence: ReceiverFence): Promise<PeerAppliedReceipt> {
    const local = this.requireGroup();
    const packet = input as Partial<PeerHandshake>;
    this.requireRosterPeer(local.repoId, String(packet?.senderReplicaId ?? ''), peerId);
    this.requireFence(fence);
    const offer = validateSessionOffer(input, this.expectation(String(packet.senderReplicaId), fence.grantEpoch),
      (operationId) => this.sync.operationDoc(local.repoId, operationId));
    const receipt = await fence.commitSync(() => {
      this.requireFence(fence);
      this.requireRosterPeer(local.repoId, offer.senderReplicaId, peerId);
      validateHandshake(offer, this.expectation(offer.senderReplicaId, fence.grantEpoch));
      return this.sync.apply(offer);
    });
    // Invalidation only: receiver never pushes content into editor buffers.
    for (const docId of Object.keys(receipt.appliedHeads)) this.changed(docId);
    this.mutationCommitted();
    this.requireCurrentRequest(offer, peerId, fence);
    return receipt;
  }

  private requireFence(fence: ReceiverFence): void {
    if (!fence?.commitSync || !fence.signal || !Number.isSafeInteger(fence.grantEpoch) || fence.grantEpoch < 1 || fence.scope !== this.requireGroup().repoId) {
      throw new PeerProtocolError('invalid', 'host does not provide matching durable peer commit fence');
    }
    if (fence.signal.aborted || this.abort.signal.aborted) throw new PeerProtocolError('invalid', 'peer request cancelled');
  }

  async receiveTransfer(method: 'transfer' | 'chunk' | 'apply' | 'missing' | 'cancel' | 'ancestry', peerId: string, input: unknown, fence: ReceiverFence): Promise<unknown> {
    this.requireFence(fence);
    const packet = input as Partial<PeerHandshake>;
    this.requireRosterPeer(this.requireGroup().repoId, String(packet?.senderReplicaId ?? ''), peerId);
    const expected = this.expectation(String(packet?.senderReplicaId ?? ''), fence.grantEpoch);
    // First database operation of a new worker: a step the previous worker died in becomes a strike on its transfer.
    this.promoteReceiveMarker();
    const raw = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
    let scope = this.receiveScopeOf(method, raw);
    if (scope && method !== 'cancel') {
      // Strikes first (one primary-key read): the checkpoint lookup only matters for a key that is actually parked.
      const known = this.sync.recvStrikes(scope);
      if (known.strikes >= MAX_STALL_STRIKES && !this.alreadyApplied(raw)) return this.refuseParked(fence, peerId, expected, input, known);
    }
    if (method === 'ancestry') {
      const page = this.recvSync(scope, 'validate-ancestry', () => validateAncestryPage(input, expected, (operationId) => this.sync.operationDoc(expected.repoId, operationId)));
      const result = await this.recvFenced(scope, 'record-stubs', () => fence.commitSync(() => {
        this.requireFence(fence);
        this.requireRosterPeer(expected.repoId, expected.remoteReplicaId, peerId);
        validateHandshake(page, this.expectation(expected.remoteReplicaId, fence.grantEpoch));
        return { stage: 'received', stubs: this.sync.recordStubs(page) };
      }));
      this.requireCurrentRequest(page, peerId, fence);
      return result;
    }
    if (method === 'transfer') {
      const transfer = this.recvSync(scope, 'validate-transfer', () => validateTransfer(input, expected, (operationId) => this.sync.operationDoc(expected.repoId, operationId)));
      if (scope && !scope.docId) scope = this.sync.receiveScope(scope.senderReplicaId, scope.scopeHash, Object.keys(transfer.heads)[0] ?? null) ?? scope;
      const result = await this.recvFenced(scope, 'stage-transfer', () => fence.commitSync(() => {
        this.requireFence(fence);
        this.requireRosterPeer(expected.repoId, expected.remoteReplicaId, peerId);
        validateHandshake(transfer, this.expectation(expected.remoteReplicaId, fence.grantEpoch));
        try { this.sync.stageTransfer(transfer); }
        catch (error) {
          // A private draft before both computers consented is an answer, not a fault: returning it commits normally, so the
          // pair's grant lease stays up (a throw here would abort it and reach the sender as an offline-looking 409).
          if (error instanceof ManualConsentRequiredError) {
            this.sync.noteConsentRefusal(expected.remoteReplicaId, error.docId ?? 'unknown');
            return { stage: CONSENT_REQUIRED_STAGE };
          }
          throw error;
        }
        return { stage: 'received', scopeHash: transfer.scopeHash };
      }));
      this.requireCurrentRequest(transfer, peerId, fence);
      return result;
    }
    if (method === 'chunk') {
      // One marker spans validation and staging: a chunk is the most frequent request, and both halves are this chunk's work.
      const nonce = this.beginReceive(scope, 'stage-chunk');
      try {
        const { packet, bytes } = validateChunk(input, expected);
        const result = await fence.commitSync(() => {
          this.requireFence(fence);
          this.requireRosterPeer(expected.repoId, expected.remoteReplicaId, peerId);
          validateHandshake(packet, this.expectation(expected.remoteReplicaId, fence.grantEpoch));
          this.sync.stageChunk(packet, bytes);
          return { stage: 'received', index: packet.index };
        });
        this.requireCurrentRequest(packet, peerId, fence);
        return result;
      } finally { this.endReceive(nonce); }
    }
    const query = validateReceiptQuery(input, expected);
    if (method === 'missing' || method === 'cancel') {
      const result = await this.recvFenced(scope, method === 'missing' ? 'missing-chunks' : 'cancel-staging', () => fence.commitSync(() => {
        this.requireFence(fence);
        this.requireRosterPeer(expected.repoId, expected.remoteReplicaId, peerId);
        validateHandshake(query, this.expectation(expected.remoteReplicaId, fence.grantEpoch));
        if (method === 'missing') return this.sync.missingChunks(query);
        this.sync.cancelStaging(query);
        return { stage: 'cancelled' };
      }));
      if (method === 'cancel' && scope) this.forgetStrikes(scope);
      this.requireCurrentRequest(query, peerId, fence);
      return result;
    }
    // Assemble and verify the staged closures before the fence: the fenced commit has a fixed worker execution budget
    // and only needs to re-check authorization, the unchanged staged header, and write the atomic projection/receipt.
    const prepared = this.recvSync(scope, 'prepare-transfer', () => this.sync.prepareTransfer(query));
    const receipt = await this.recvFenced(scope, 'apply-transfer', () => fence.commitSync(() => {
      this.requireFence(fence);
      this.requireRosterPeer(expected.repoId, expected.remoteReplicaId, peerId);
      validateHandshake(query, this.expectation(expected.remoteReplicaId, fence.grantEpoch));
      return this.sync.applyTransfer(query, prepared);
    }));
    // Past this point the doc is applied: nothing below is bracketed, so an applied doc can never be parked.
    if (scope) this.forgetStrikes(scope);
    for (const docId of Object.keys(receipt.appliedHeads)) this.changed(docId);
    if (receipt.stage === 'synced') this.compactAfterSync();
    this.mutationCommitted();
    this.requireCurrentRequest(query, peerId, fence);
    return receipt;
  }

  /** A transfer applied or was cancelled: drop its strikes. A failure to do so only leaves a strike that expires on its own. */
  private forgetStrikes(scope: ReceiveScope): void {
    try { this.sync.recvClearScope(scope); } catch (error) { this.warnOnce('clearing receive strikes failed', error); }
  }

  /**
   * Answers a parked transfer as a normal, non-throwing reply through a trivial fenced commit (the same shape as the
   * consent answer), so the pair's grant lease is not aborted and nothing heavy runs. Staged chunks stay where they are.
   */
  private async refuseParked(fence: ReceiverFence, peerId: string, expected: PeerSessionExpectation, input: unknown, known: { strikes: number; step: string }): Promise<unknown> {
    const result = await fence.commitSync(() => {
      this.requireFence(fence);
      this.requireRosterPeer(expected.repoId, expected.remoteReplicaId, peerId);
      validateHandshake(input, this.expectation(expected.remoteReplicaId, fence.grantEpoch));
      return { stage: RECEIVER_PARKED_STAGE, step: known.step, strikes: known.strikes };
    });
    this.requireCurrentRequest(input as PeerHandshake, peerId, fence);
    return result;
  }

  receiptQuery(peerId: string, input: unknown, grantEpoch = 1): PeerAppliedReceipt | null {
    const packet = input as Partial<PeerHandshake> & { sessionId?: unknown; scopeHash?: unknown };
    this.handshake(peerId, input, grantEpoch);
    if (typeof packet.sessionId !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/.test(packet.sessionId) ||
      typeof packet.scopeHash !== 'string' || !/^[a-f0-9]{64}$/.test(packet.scopeHash) ||
      Object.keys(packet).some((key) => !['protocolVersion', 'repoId', 'senderReplicaId', 'recipientReplicaId', 'grantEpoch', 'groupId', 'rosterEpoch', 'rosterDigest', 'sessionId', 'scopeHash'].includes(key))) {
      throw new PeerProtocolError('invalid', 'invalid receipt query');
    }
    return this.sync.checkpoint(String(packet.repoId), String(packet.senderReplicaId), packet.sessionId, packet.scopeHash, packet.rosterDigest);
  }

  createTransfer(intent: FrozenSyncIntent, grantEpoch: number, protocolVersion = PEER_PROTOCOL_VERSION): PeerTransfer {
    return this.sync.outgoingTransfer(intent, this.handshakeFor(intent.memberReplicaId, grantEpoch, protocolVersion));
  }

  createOffer(intent: FrozenSyncIntent, protocolVersion = PEER_PROTOCOL_VERSION): PeerSessionOffer {
    return this.sync.outgoing(intent, this.handshakeFor(intent.memberReplicaId, 1, protocolVersion));
  }

  private handshakeFor(recipientReplicaId: string, grantEpoch = 1, protocolVersion = PEER_PROTOCOL_VERSION): PeerHandshake {
    const local = this.requireGroup();
    if (this.sync.isRetiringReplica(local.repoId, recipientReplicaId)) throw new PeerProtocolError('invalid', 'retiring replica cannot exchange document data');
    return { protocolVersion, repoId: local.repoId, senderReplicaId: local.replicaId,
      recipientReplicaId, grantEpoch, groupId: local.groupId, rosterEpoch: local.rosterEpoch,
      ...(local.rosterDigest !== null ? { rosterDigest: local.rosterDigest } : {}) };
  }

  private expectation(remoteReplicaId: string, grantEpoch: number): PeerSessionExpectation {
    const local = this.requireGroup();
    return { repoId: local.repoId, localReplicaId: local.replicaId, remoteReplicaId,
      grantEpoch, groupId: local.groupId, rosterEpoch: local.rosterEpoch,
      ...(local.rosterDigest !== null ? { rosterDigest: local.rosterDigest } : {}) };
  }

  private requireCurrentHandshake(handshake: PeerHandshake, peerId: string): void {
    const local = this.requireGroup();
    validateHandshake(handshake, { repoId: local.repoId, localReplicaId: handshake.recipientReplicaId,
      remoteReplicaId: local.replicaId, grantEpoch: handshake.grantEpoch, groupId: local.groupId,
      rosterEpoch: local.rosterEpoch, ...(local.rosterDigest !== null ? { rosterDigest: local.rosterDigest } : {}) });
    this.requireRosterPeer(local.repoId, handshake.recipientReplicaId, peerId);
  }

  private requireCurrentRequest(handshake: PeerHandshake, peerId: string, fence: ReceiverFence): void {
    this.requireFence(fence);
    this.requireRosterPeer(handshake.repoId, handshake.senderReplicaId, peerId);
    validateHandshake(handshake, this.expectation(handshake.senderReplicaId, fence.grantEpoch));
  }

  private async completeManualAck(peers: PluginSdkPeers, handshake: PeerHandshake & { manualId: string }, peerId: string): Promise<void> {
    this.requireCurrentHandshake(handshake, peerId);
    const grants = (await peers.list({ signal: this.abort.signal })).filter((grant) => grant.id === peerId && grant.scope === handshake.repoId);
    this.requireCurrentHandshake(handshake, peerId);
    if (this.abort.signal.aborted || grants.length !== 1 || !grants[0]!.connected || grants[0]!.grantEpoch !== handshake.grantEpoch) {
      throw new PeerProtocolError('invalid', 'authorization changed before manual ACK');
    }
    this.sync.completeManual(handshake.manualId);
  }

  private requireGroup(): { repoId: string; replicaId: string; groupId: string; rosterEpoch: number; rosterDigest: string | null } {
    const local = this.sync.localRepository();
    if (!local?.groupId || local.rosterEpoch < 1) throw new PeerProtocolError('invalid', 'design docs peer sync is not configured');
    if (this.sync.isRetiringReplica(local.repoId, local.replicaId)) throw new PeerProtocolError('invalid', 'retiring replica cannot exchange document data');
    return { ...local, groupId: local.groupId };
  }

  private requireRosterPeer(repoId: string, replicaId: string, peerId: string): void {
    const member = this.sync.members(repoId).find((candidate) => candidate.replicaId === replicaId);
    if (!member || member.machineId !== peerId) throw new PeerProtocolError('invalid', 'peer identity is not a roster member');
  }
}
