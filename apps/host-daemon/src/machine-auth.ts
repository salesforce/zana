import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';

export interface HostDaemonAuth {
  /** Persistent product identity, attested by desktop's private server IPC. */
  desktopServerId?: string;
  provenance?: 'tunnel' | 'non-tunnel';
  serverUrl?: string;
  enrollmentId?: string;
  hostId: string;
  hostKey: string;
  hostName: string;
}

export function authPath(dataDir: string): string {
  return join(dataDir, 'auth.json');
}

export function readHostAuth(dataDir: string): HostDaemonAuth | null {
  try {
    const parsed = JSON.parse(readFileSync(authPath(dataDir), 'utf8')) as HostDaemonAuth;
    if (!parsed.hostId || !parsed.hostKey) return null;
    if (parsed.provenance !== 'tunnel' && parsed.provenance !== 'non-tunnel') delete parsed.provenance;
    return parsed;
  } catch {
    return null;
  }
}

export function writeHostAuth(dataDir: string, auth: HostDaemonAuth): void {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const file = authPath(dataDir), temporary = `${file}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, `${JSON.stringify(auth, null, 2)}\n`, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    renameSync(temporary, file);
  } finally { rmSync(temporary, { force: true }); }
}

/** True when the saved file was enrolled against this machine's own desktop server: non-tunnel,
 * loopback address, and no product identity or the same one. A tunnel or remote enrollment is not local. */
export function isLocalDesktopAuth(auth: HostDaemonAuth, desktopServerId: string): boolean {
  if (auth.provenance === 'tunnel') return false;
  if (auth.desktopServerId && auth.desktopServerId !== desktopServerId) return false;
  if (!auth.serverUrl) return true;
  try { return ['127.0.0.1', 'localhost', '[::1]'].includes(new URL(auth.serverUrl).hostname.toLowerCase()); } catch { return false; }
}

/** Remove the saved credential file for `hostId` after the local desktop server rotated that host's key.
 * A file for another host, or enrolled against a tunnel or remote server (whose key stays valid there), is left alone. */
export function removeSupersededHostAuth(dataDir: string, hostId: string, desktopServerId: string): void {
  const auth = readHostAuth(dataDir);
  if (auth?.hostId === hostId && isLocalDesktopAuth(auth, desktopServerId)) rmSync(authPath(dataDir), { force: true });
}
