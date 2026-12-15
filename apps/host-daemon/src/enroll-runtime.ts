import { createHash, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { enrollDaemonHost } from './enroll.js';
import { detectHostName, persistHostId, readPersistedHostId, resolveHostId } from './identity.js';
import { acquireDaemonLock } from './lock.js';
import { isLocalDesktopAuth, readHostAuth, removeSupersededHostAuth, writeHostAuth, type HostDaemonAuth } from './machine-auth.js';
import { startEnrolledHostConnection, type EnrolledHostConnection } from './server-connection.js';
import { HostAuthenticationError, HOST_STARTUP_TIMEOUT_MS } from './server-socket.js';
import { disposeHostFsWatcher } from './workspace-fs-watch.js';
import { connectHostFetch, readConnectHostAccess } from './connect-access.js';
import { resolveZccDataDir } from './host-config.js';
import { resolveProjectCatalogueSource } from './project-catalogue.js';
import { DesktopHostEnrollmentSchema, type DesktopHostEnrollment } from '@zana-ai/zcc-contracts/runtime';

export interface EnrolledHostDaemon {
  hostId: string;
  instanceId: string;
  connection: EnrolledHostConnection;
  close(): Promise<void>;
}

async function waitForHello(connection: EnrolledHostConnection, timeoutMs: number): Promise<void> {
  let openTimer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      connection.ready,
      new Promise<never>((_, reject) => {
        openTimer = setTimeout(() => reject(new Error('host websocket did not open')), timeoutMs);
      })
    ]);
  } finally {
    if (openTimer) clearTimeout(openTimer);
  }
}

async function mintCredentials(options: {
  dataDir: string;
  serverUrl: string;
  token: string;
  hostId?: string;
  hostName?: string;
  instanceId: string;
  connectCredential?: string;
  provenance?: HostDaemonAuth['provenance'];
  desktopServerId?: string;
  signal?: AbortSignal;
}): Promise<HostDaemonAuth> {
  options.signal?.throwIfAborted();
  const requestedHostId = options.hostId ?? resolveHostId(options.dataDir);
  const enrolled = await enrollDaemonHost({
    serverUrl: options.serverUrl,
    token: options.token,
    hostName: options.hostName ?? detectHostName(),
    instanceId: options.instanceId,
    hostId: requestedHostId,
    fetchFn: connectHostFetch(options.serverUrl, options.connectCredential)
  });
  options.signal?.throwIfAborted();
  return {
    hostId: enrolled.hostId,
    hostKey: enrolled.hostKey,
    ...(options.connectCredential ? { enrollmentId: createHash('sha256').update(options.token).digest('hex') } : {}),
    hostName: options.hostName ?? detectHostName(),
    serverUrl: options.serverUrl,
    ...(options.desktopServerId ? { desktopServerId: options.desktopServerId } : {}),
    ...(options.provenance ? { provenance: options.provenance } : {})
  };
}

async function openSession(options: {
  dataDir: string;
  serverUrl: string;
  hostId: string;
  hostKey: string;
  instanceId: string;
  connectCredential?: string;
  keepRetryingStartup?: boolean;
  signal?: AbortSignal;
  onSocketClose?: (code: number) => void;
  onConnectionChange?: (connected: boolean) => void;
}): Promise<EnrolledHostConnection> {
  options.signal?.throwIfAborted();
  const connection = startEnrolledHostConnection({
    serverUrl: options.serverUrl,
    hostId: options.hostId,
    hostKey: options.hostKey,
    instanceId: options.instanceId,
    dataDir: options.dataDir,
    localPeerAppDataDir: process.env.ZCC_LOCAL_PEER_APP_DATA_DIR?.trim() || resolveZccDataDir(),
    localProjectDataDir: resolveProjectCatalogueSource(options.dataDir),
    connectCredential: options.connectCredential,
    onConnectionChange: options.onConnectionChange,
    onSocketClose: options.onSocketClose,
    keepRetryingStartup: options.keepRetryingStartup
  });
  void connection.ready.catch(() => {
    /* close() may reject after a timeout wins the race */
  });
  const abort = () => { void connection.close().catch(() => undefined); };
  options.signal?.addEventListener('abort', abort, { once: true });
  try {
    if (options.keepRetryingStartup) await connection.ready;
    else await waitForHello(connection, HOST_STARTUP_TIMEOUT_MS);
    return connection;
  } catch (error) {
    await connection.close();
    throw error;
  } finally {
    options.signal?.removeEventListener('abort', abort);
  }
}

const trimUrl = (url: string): string => url.replace(/\/$/, '');

function loopbackHost(url: string): boolean {
  try { return ['127.0.0.1', 'localhost', '[::1]'].includes(new URL(url).hostname.toLowerCase()); } catch { return false; }
}

/** Only a previously recorded tunnel may change its forwarded loopback port. */
export function sameEnrolledServer(enrolled: string, requested: string, provenance?: HostDaemonAuth['provenance']): boolean {
  if (trimUrl(enrolled) === trimUrl(requested)) return true;
  if (provenance !== 'tunnel' || !loopbackHost(enrolled) || !loopbackHost(requested)) return false;
  const left = new URL(enrolled), right = new URL(requested);
  return left.protocol === right.protocol && left.pathname === right.pathname && left.search === right.search &&
    left.hash === right.hash && !left.username && !left.password && !right.username && !right.password;
}

export function assertEnrollmentSafe(options: {
  dataDir: string; serverUrl: string; hostId?: string; replaceEnrollment?: boolean;
  /** Evidence from the desktop-owned server's private IPC, never from a network response or CLI. */
  desktopEnrollment?: DesktopHostEnrollment;
}): void {
  const desktop = options.desktopEnrollment === undefined ? undefined : DesktopHostEnrollmentSchema.parse(options.desktopEnrollment);
  if (desktop && trimUrl(desktop.serverUrl) !== trimUrl(options.serverUrl)) {
    throw new Error('Desktop enrollment address does not match the running server');
  }
  const access = readConnectHostAccess(options.dataDir, options.serverUrl);
  if (!options.replaceEnrollment && access && options.hostId && access.hostId !== options.hostId) {
    throw new Error('Machine access host mismatch');
  }
  const existing = readHostAuth(options.dataDir);
  // A desktop-owned daemon never presents saved credentials: it mints a fresh key with the
  // enroll token that only the server main launched can accept, so ownership is proven by that
  // token and the saved key (if any) is not consulted.
  if (!existing || options.replaceEnrollment || desktop) return;
  if (!existing.serverUrl || !sameEnrolledServer(existing.serverUrl, options.serverUrl, existing.provenance)) {
    throw new Error('Existing machine enrollment belongs to another server; use --replace-enrollment to re-pair');
  }
  const hostId = options.hostId ?? access?.hostId;
  if (hostId && existing.hostId !== hostId) {
    throw new Error('Existing machine enrollment identity changed; use --replace-enrollment to re-pair');
  }
}

/** A desktop-owned daemon keeps its key in memory only. The E2E harness (`ZCC_E2E_HOME`, an isolated temp
 * home that already relaxes secret storage) keeps the file so specs can act as the local host. */
export function keepsHostKeyInMemory(
  options: { desktopEnrollment?: DesktopHostEnrollment }, env: NodeJS.ProcessEnv = process.env
): boolean {
  return options.desktopEnrollment !== undefined && !env.ZCC_E2E_HOME;
}

export async function startEnrolledHostDaemon(options: {
  dataDir: string;
  serverUrl: string;
  token?: string;
  connectCredential?: string;
  hostId?: string;
  hostName?: string;
  provenance?: HostDaemonAuth['provenance'];
  replaceEnrollment?: boolean;
  desktopEnrollment?: DesktopHostEnrollment;
  /** Desktop co-started daemon: replace another holder of this data dir. */
  stealLock?: boolean;
  keepRetryingStartup?: boolean;
  signal?: AbortSignal;
  onSocketClose?: (code: number) => void;
  onConnectionChange?: (connected: boolean) => void;
}): Promise<EnrolledHostDaemon> {
  assertEnrollmentSafe(options);
  const releaseLock = acquireDaemonLock(options.dataDir, { steal: options.stealLock === true });
  try {
    // Explicit Repair replaces stale Connect access rather than inheriting its
    // host id or credential into the replacement enrollment.
    const access = options.replaceEnrollment ? undefined : readConnectHostAccess(options.dataDir, options.serverUrl);
    options = { ...options, connectCredential: options.connectCredential ?? access?.credential, hostId: options.hostId ?? access?.hostId };
    const instanceId = randomUUID();
    const existing = readHostAuth(options.dataDir);
    // Recheck under the daemon lock; a fresh token is not a changed identity.
    assertEnrollmentSafe(options);
    // Matched only through the loopback-port relaxation: the listener may be a
    // different server, so a rejection must never re-enroll over this auth.
    const loopbackRelaxedMatch = existing?.serverUrl !== undefined && trimUrl(existing.serverUrl) !== trimUrl(options.serverUrl);
    // Desktop-owned: mint a fresh key every launch and keep it in memory only, so no
    // same-user reader can lift a persistent hostKey from auth.json (#1143).
    const memoryOnlyKey = keepsHostKeyInMemory(options);
    const existingUsable = existing && !options.replaceEnrollment && options.desktopEnrollment === undefined;
    let pendingAuth: HostDaemonAuth | undefined;
    let hostId: string;
    let connection: EnrolledHostConnection;
    if (existingUsable) {
      try {
        connection = await openSession({
          dataDir: options.dataDir,
          serverUrl: options.serverUrl,
          connectCredential: options.connectCredential,
          hostId: existing.hostId,
          hostKey: existing.hostKey,
          instanceId,
          onConnectionChange: options.onConnectionChange,
          onSocketClose: options.onSocketClose,
          keepRetryingStartup: options.keepRetryingStartup,
          signal: options.signal
        });
        hostId = existing.hostId;
        // Commit a changed desktop/tunnel address only after the handshake.
        if (existing.serverUrl !== options.serverUrl || (options.desktopEnrollment && existing.desktopServerId !== options.desktopEnrollment.serverInstanceId)) {
          pendingAuth = { ...existing, serverUrl: options.serverUrl,
            ...(options.desktopEnrollment ? { desktopServerId: options.desktopEnrollment.serverInstanceId } : {}) };
        }
      } catch (error) {
        // Transient connectivity must not consume a join code or rotate a
        // machine key. Only an explicit authentication rejection can re-enroll.
        if (!options.token || !(error instanceof HostAuthenticationError)) throw error;
        if (loopbackRelaxedMatch || options.desktopEnrollment) throw new Error('Existing machine enrollment belongs to another server');
        const minted = await mintCredentials({
          dataDir: options.dataDir,
          serverUrl: options.serverUrl,
          token: options.token,
          connectCredential: options.connectCredential,
          hostId: options.hostId ?? existing.hostId,
          hostName: options.hostName,
          instanceId,
          provenance: existing.provenance,
          signal: options.signal
        });
        pendingAuth = minted;
        hostId = minted.hostId;
        connection = await openSession({
          dataDir: options.dataDir,
          serverUrl: options.serverUrl,
          connectCredential: options.connectCredential,
          hostId: minted.hostId,
          hostKey: minted.hostKey,
          instanceId,
          onConnectionChange: options.onConnectionChange,
          onSocketClose: options.onSocketClose,
          keepRetryingStartup: options.keepRetryingStartup,
          signal: options.signal
        });
      }
    } else {
      if (!options.token) {
        throw new Error('host enroll token is missing and auth.json is absent');
      }
      const minted = await mintCredentials({
        dataDir: options.dataDir,
        serverUrl: options.serverUrl,
        token: options.token,
        connectCredential: options.connectCredential,
        // A local desktop auth.json without host.id would otherwise mint a new id and orphan the old host row;
        // reuse the saved id so the server rotates that row's key and the old file can be removed.
        hostId: options.hostId ?? (memoryOnlyKey && options.desktopEnrollment && existing && !readPersistedHostId(options.dataDir) &&
          isLocalDesktopAuth(existing, options.desktopEnrollment.serverInstanceId) ? existing.hostId : undefined),
        hostName: options.hostName,
        instanceId,
        provenance: options.provenance ?? 'non-tunnel',
        desktopServerId: options.desktopEnrollment?.serverInstanceId,
        signal: options.signal
      });
      pendingAuth = minted;
      hostId = minted.hostId;
      connection = await openSession({
        dataDir: options.dataDir,
        serverUrl: options.serverUrl,
        connectCredential: options.connectCredential,
        hostId: minted.hostId,
        hostKey: minted.hostKey,
        instanceId,
        onConnectionChange: options.onConnectionChange,
        onSocketClose: options.onSocketClose,
        keepRetryingStartup: options.keepRetryingStartup,
        signal: options.signal
      });
    }
    try {
      options.signal?.throwIfAborted();
      if (pendingAuth) {
        // The old file's key is dead once the server rotated it; drop it rather than leave a stale secret.
        if (memoryOnlyKey && options.desktopEnrollment) removeSupersededHostAuth(options.dataDir, pendingAuth.hostId, options.desktopEnrollment.serverInstanceId);
        else writeHostAuth(options.dataDir, pendingAuth);
        persistHostId(options.dataDir, pendingAuth.hostId);
      }
    } catch (error) { await connection.close(); throw error; }
    let closeTask: Promise<void> | undefined;
    return {
      hostId,
      instanceId,
      connection,
      close() {
        return closeTask ??= (async () => {
          try {
            await disposeHostFsWatcher();
            await connection.close();
          } finally { releaseLock(); }
        })();
      }
    };
  } catch (error) {
    releaseLock();
    throw error;
  }
}

/** The enroll token travels by env or private IPC only; no file is a source of truth for it. */
export function readEnrollToken(env: NodeJS.ProcessEnv = process.env): string {
  if (env.ZCC_HOST_ENROLL_TOKEN && env.ZCC_HOST_ENROLL_TOKEN.length >= 16) {
    return env.ZCC_HOST_ENROLL_TOKEN;
  }
  throw new Error('host enroll token is missing: set ZCC_HOST_ENROLL_TOKEN (host-enroll.token is no longer read)');
}
