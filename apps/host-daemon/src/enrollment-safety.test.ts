import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { writeHostAuth, readHostAuth, removeSupersededHostAuth } from './machine-auth.js';
import { persistHostId } from './identity.js';
import { isLocalDesktopAuth } from './machine-auth.js';
import { startEnrolledHostDaemon, sameEnrolledServer, keepsHostKeyInMemory } from './enroll-runtime.js';
import { HostAuthenticationError } from './server-socket.js';

const deps = vi.hoisted(() => ({ enroll: vi.fn(), connect: vi.fn(), release: vi.fn() }));
vi.mock('./lock.js', () => ({ acquireDaemonLock: () => deps.release }));
vi.mock('./enroll.js', () => ({ enrollDaemonHost: deps.enroll }));
vi.mock('./server-connection.js', () => ({ startEnrolledHostConnection: deps.connect }));
vi.mock('./workspace-fs-watch.js', () => ({ disposeHostFsWatcher: async () => {} }));
const dirs: string[] = [];
const oldId = '11111111-1111-4111-8111-111111111111';
const newId = '22222222-2222-4222-8222-222222222222';
const url = 'http://127.0.0.1:41000';
const token = 'zcde_' + 'a'.repeat(24);
const hash = createHash('sha256').update(token).digest('hex');
const rawFiles = (dir: string) => readdirSync(dir).map(file => { try { return readFileSync(join(dir, file), 'utf8'); } catch { return ''; } }).join('\n');
const ready = () => ({ ready: Promise.resolve(), close: vi.fn(async () => {}) });
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv('ZCC_E2E_HOME', '');
  deps.enroll.mockResolvedValue({ hostId: newId, hostKey: 'new-key' });
  deps.connect.mockImplementation(ready);
});
afterEach(() => { vi.unstubAllEnvs(); for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
function fixture(provenance?: 'tunnel' | 'non-tunnel', serverUrl: string | undefined = url) {
  const dataDir = mkdtempSync(join(tmpdir(), 'zcc-enrollment-safety-')); dirs.push(dataDir);
  writeHostAuth(dataDir, { hostId: oldId, hostKey: 'old-key', hostName: 'box', serverUrl,
    enrollmentId: hash, ...(provenance ? { provenance } : {}) });
  persistHostId(dataDir, oldId);
  const snapshot = () => ['auth.json', 'host.id'].map(file => readFileSync(join(dataDir, file), 'utf8'));
  return { dataDir, snapshot, before: snapshot() };
}
it.each(['tunnel', 'non-tunnel', undefined] as const)('refuses fresh-enroll host ID mismatch, stored provenance=%s', async provenance => {
  const f = fixture(provenance);
  await expect(startEnrolledHostDaemon({ dataDir: f.dataDir, serverUrl: url, token, hostId: newId })).rejects.toThrow('replace-enrollment');
  expect(f.snapshot()).toEqual(f.before); expect(deps.enroll).not.toHaveBeenCalled(); expect(deps.connect).not.toHaveBeenCalled();
});
it.each(['tunnel', 'non-tunnel', undefined] as const)('reuses same-host auth with a fresh Connect token, stored provenance=%s', async provenance => {
  const f = fixture(provenance);
  const daemon = await startEnrolledHostDaemon({ dataDir: f.dataDir, serverUrl: url, hostId: oldId, token: 'zcde_' + 'b'.repeat(24), connectCredential: 'c'.repeat(43) });
  expect(f.snapshot()).toEqual(f.before); expect(deps.enroll).not.toHaveBeenCalled();
  expect(deps.connect).toHaveBeenCalledWith(expect.objectContaining({ hostId: oldId, hostKey: 'old-key' }));
  await daemon.close();
});
it('re-mints a fresh same-host Connect repair only after exact-server authentication rejection', async () => {
  const f = fixture('non-tunnel');
  deps.enroll.mockResolvedValueOnce({ hostId: oldId, hostKey: 'repaired-key' });
  deps.connect.mockImplementationOnce(() => ({ ready: Promise.reject(new HostAuthenticationError('rejected')), close: vi.fn(async () => {}) })).mockImplementationOnce(ready);
  const daemon = await startEnrolledHostDaemon({ dataDir: f.dataDir, serverUrl: url, hostId: oldId, token: 'zcde_' + 'b'.repeat(24), connectCredential: 'c'.repeat(43) });
  expect(deps.enroll).toHaveBeenCalledWith(expect.objectContaining({ hostId: oldId }));
  expect(readHostAuth(f.dataDir)).toMatchObject({ hostId: oldId, hostKey: 'repaired-key' });
  await daemon.close();
});
it.each(['non-tunnel', undefined] as const)('never sends old key to another loopback server, stored provenance=%s', async provenance => {
  const f = fixture(provenance);
  await expect(startEnrolledHostDaemon({ dataDir: f.dataDir, serverUrl: 'http://127.0.0.1:42000', token, provenance: 'tunnel' })).rejects.toThrow('another server');
  expect(deps.connect).not.toHaveBeenCalled(); expect(deps.enroll).not.toHaveBeenCalled(); expect(f.snapshot()).toEqual(f.before);
});
it('keeps explicit tunnel port churn and stored provenance', async () => {
  const f = fixture('tunnel');
  const daemon = await startEnrolledHostDaemon({ dataDir: f.dataDir, serverUrl: 'http://localhost:42000', hostId: oldId });
  expect(deps.enroll).not.toHaveBeenCalled(); expect(readHostAuth(f.dataDir)).toMatchObject({ provenance: 'tunnel', serverUrl: 'http://localhost:42000' });
  await daemon.close(); await daemon.close(); expect(deps.release).toHaveBeenCalledOnce();
});
it('retains exact-URL legacy repair without upgrading provenance', async () => {
  const f = fixture();
  deps.connect.mockImplementationOnce(() => ({ ready: Promise.reject(new HostAuthenticationError('rejected')), close: vi.fn(async () => {}) })).mockImplementationOnce(ready);
  const daemon = await startEnrolledHostDaemon({ dataDir: f.dataDir, serverUrl: url + '/', token, provenance: 'tunnel' });
  expect(readHostAuth(f.dataDir)).toMatchObject({ hostKey: 'new-key' });
  expect(readHostAuth(f.dataDir)?.provenance).toBeUndefined(); await daemon.close();
});
it.each(['enroll', 'hello', 'cancel'] as const)('explicit replacement preserves prior files on %s failure', async failure => {
  const f = fixture('non-tunnel'); const controller = new AbortController();
  if (failure === 'enroll') deps.enroll.mockRejectedValueOnce(new Error('enroll failed'));
  if (failure === 'hello') deps.connect.mockImplementationOnce(() => ({ ready: Promise.reject(new Error('hello failed')), close: vi.fn(async () => {}) }));
  if (failure === 'cancel') deps.enroll.mockImplementationOnce(async () => { controller.abort(); return { hostId: newId, hostKey: 'new-key' }; });
  await expect(startEnrolledHostDaemon({ dataDir: f.dataDir, serverUrl: 'https://different.example', token, hostId: newId,
    provenance: 'non-tunnel', replaceEnrollment: true, signal: controller.signal })).rejects.toThrow();
  expect(f.snapshot()).toEqual(f.before);
  expect(deps.connect.mock.calls.every(([input]) => input.hostKey !== 'old-key')).toBe(true);
});
it('explicit replacement uses only new credentials and commits after hello', async () => {
  const f = fixture();
  deps.connect.mockImplementationOnce(() => { expect(f.snapshot()).toEqual(f.before); return ready(); });
  const daemon = await startEnrolledHostDaemon({ dataDir: f.dataDir, serverUrl: 'https://different.example', token, hostId: newId,
    provenance: 'non-tunnel', replaceEnrollment: true });
  expect(deps.connect).toHaveBeenCalledWith(expect.objectContaining({ hostKey: 'new-key' }));
  expect(readHostAuth(f.dataDir)).toMatchObject({ hostId: newId, provenance: 'non-tunnel' });
  expect(readFileSync(join(f.dataDir, 'host.id'), 'utf8').trim()).toBe(newId); await daemon.close();
});
it('explicit replacement ignores stale Connect access for the requested server', async () => {
  const f = fixture();
  writeFileSync(join(f.dataDir, 'connect-access.json'), JSON.stringify({
    serverUrl: 'https://different.example',
    serverId: oldId,
    instanceId: oldId,
    hostId: oldId,
    machineId: oldId,
    credential: 'c'.repeat(43)
  }));
  const daemon = await startEnrolledHostDaemon({ dataDir: f.dataDir, serverUrl: 'https://different.example', token, hostId: newId,
    provenance: 'non-tunnel', replaceEnrollment: true });
  expect(deps.connect).toHaveBeenCalledWith(expect.objectContaining({ hostId: newId, connectCredential: undefined }));
  await daemon.close();
});
it('requires a token for explicit replacement without probing old credentials', async () => {
  const f = fixture();
  await expect(startEnrolledHostDaemon({ dataDir: f.dataDir, serverUrl: url, replaceEnrollment: true })).rejects.toThrow('token');
  expect(deps.connect).not.toHaveBeenCalled(); expect(f.snapshot()).toEqual(f.before);
});
it('does not trust a legacy enrollment without a recorded server URL', async () => {
  const f = fixture(); const auth = readHostAuth(f.dataDir)!; delete auth.serverUrl; writeHostAuth(f.dataDir, auth);
  await expect(startEnrolledHostDaemon({ dataDir: f.dataDir, serverUrl: url, token })).rejects.toThrow('another server');
  expect(deps.connect).not.toHaveBeenCalled();
});
it('relaxes only tunnel ports, not protocol or path', () => {
  expect(sameEnrolledServer(url, 'http://127.0.0.1:42000')).toBe(false);
  expect(sameEnrolledServer(url, 'http://127.0.0.1:42000', 'tunnel')).toBe(true);
  expect(sameEnrolledServer(url, 'https://127.0.0.1:42000', 'tunnel')).toBe(false);
  expect(sameEnrolledServer(url, 'http://127.0.0.1:42000/t/other', 'tunnel')).toBe(false);
});

const desktopId = '33333333-3333-4333-8333-333333333333';
const desktopEnrollment = (serverUrl = 'http://127.0.0.1:42000') => ({
  serverInstanceId: desktopId, serverUrl
});
it('mints a fresh key on every desktop launch, keeps it in memory, and drops the saved key', async () => {
  const f = fixture('non-tunnel');
  deps.enroll.mockResolvedValue({ hostId: oldId, hostKey: 'minted-key' });
  for (const serverUrl of ['http://127.0.0.1:42000', 'http://127.0.0.1:43000']) {
    const daemon = await startEnrolledHostDaemon({ dataDir: f.dataDir, serverUrl, token, desktopEnrollment: desktopEnrollment(serverUrl) });
    expect(deps.enroll).toHaveBeenLastCalledWith(expect.objectContaining({ serverUrl, token, hostId: oldId }));
    expect(deps.connect).toHaveBeenLastCalledWith(expect.objectContaining({ hostId: oldId, hostKey: 'minted-key' }));
    expect(existsSync(join(f.dataDir, 'auth.json'))).toBe(false);
    expect(readFileSync(join(f.dataDir, 'host.id'), 'utf8').trim()).toBe(oldId);
    expect(rawFiles(f.dataDir)).not.toContain('minted-key');
    expect(rawFiles(f.dataDir)).not.toContain('old-key');
    await daemon.close();
  }
  expect(deps.enroll).toHaveBeenCalledTimes(2);
});
it('never sends the saved key and ignores saved ownership fields for a desktop launch', async () => {
  const f = fixture('tunnel', 'https://other.example');
  deps.enroll.mockResolvedValue({ hostId: oldId, hostKey: 'minted-key' });
  const daemon = await startEnrolledHostDaemon({ dataDir: f.dataDir, serverUrl: desktopEnrollment().serverUrl, token, desktopEnrollment: desktopEnrollment() });
  expect(deps.connect).not.toHaveBeenCalledWith(expect.objectContaining({ hostKey: 'old-key' }));
  expect(deps.connect).toHaveBeenCalledWith(expect.objectContaining({ hostKey: 'minted-key' }));
  expect(readHostAuth(f.dataDir)).toMatchObject({ hostId: oldId, hostKey: 'old-key', provenance: 'tunnel' });
  await daemon.close();
});
it('adopts the saved host id when auth.json exists without host.id, then drops the file', async () => {
  const f = fixture('non-tunnel'); rmSync(join(f.dataDir, 'host.id'));
  deps.enroll.mockResolvedValue({ hostId: oldId, hostKey: 'minted-key' });
  const daemon = await startEnrolledHostDaemon({ dataDir: f.dataDir, serverUrl: desktopEnrollment().serverUrl, token, desktopEnrollment: desktopEnrollment() });
  expect(deps.enroll).toHaveBeenCalledWith(expect.objectContaining({ hostId: oldId }));
  expect(existsSync(join(f.dataDir, 'auth.json'))).toBe(false);
  expect(readFileSync(join(f.dataDir, 'host.id'), 'utf8').trim()).toBe(oldId);
  await daemon.close();
});
it('keeps a foreign-server auth.json when the desktop server id differs', async () => {
  const f = fixture('non-tunnel');
  writeHostAuth(f.dataDir, { ...readHostAuth(f.dataDir)!, desktopServerId: '44444444-4444-4444-8444-444444444444' });
  deps.enroll.mockResolvedValue({ hostId: oldId, hostKey: 'minted-key' });
  const daemon = await startEnrolledHostDaemon({ dataDir: f.dataDir, serverUrl: desktopEnrollment().serverUrl, token, desktopEnrollment: desktopEnrollment() });
  expect(readHostAuth(f.dataDir)).toMatchObject({ hostKey: 'old-key' });
  await daemon.close();
});
it('isLocalDesktopAuth requires non-tunnel, loopback and a matching or absent desktop id', () => {
  const base = { hostId: oldId, hostKey: 'k', hostName: 'box' };
  expect(isLocalDesktopAuth({ ...base }, desktopId)).toBe(true);
  expect(isLocalDesktopAuth({ ...base, serverUrl: url, desktopServerId: desktopId }, desktopId)).toBe(true);
  expect(isLocalDesktopAuth({ ...base, provenance: 'tunnel' }, desktopId)).toBe(false);
  expect(isLocalDesktopAuth({ ...base, serverUrl: 'https://other.example' }, desktopId)).toBe(false);
  expect(isLocalDesktopAuth({ ...base, serverUrl: 'not a url' }, desktopId)).toBe(false);
  expect(isLocalDesktopAuth({ ...base, desktopServerId: newId }, desktopId)).toBe(false);
});
it('keeps a saved key for a different host when a desktop launch enrolls another identity', async () => {
  const f = fixture('non-tunnel');
  const daemon = await startEnrolledHostDaemon({ dataDir: f.dataDir, serverUrl: desktopEnrollment().serverUrl, token, desktopEnrollment: desktopEnrollment() });
  expect(readHostAuth(f.dataDir)).toMatchObject({ hostId: oldId, hostKey: 'old-key' });
  await daemon.close();
});
it('fails a desktop launch without a token instead of reusing the saved key', async () => {
  const f = fixture('non-tunnel');
  await expect(startEnrolledHostDaemon({ dataDir: f.dataDir, serverUrl: desktopEnrollment().serverUrl, desktopEnrollment: desktopEnrollment() })).rejects.toThrow('token is missing');
  expect(deps.connect).not.toHaveBeenCalled(); expect(deps.release).toHaveBeenCalledOnce();
});
it('non-desktop launches still persist the key', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'zcc-nondesktop-')); dirs.push(dataDir);
  const daemon = await startEnrolledHostDaemon({ dataDir, serverUrl: url, token });
  expect(readHostAuth(dataDir)).toMatchObject({ hostId: newId, hostKey: 'new-key' });
  await daemon.close();
});
it('removeSupersededHostAuth leaves a file for another host and a missing file alone', () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'zcc-superseded-')); dirs.push(dataDir);
  removeSupersededHostAuth(dataDir, oldId, desktopId);
  writeHostAuth(dataDir, { hostId: oldId, hostKey: 'k', hostName: 'box' });
  removeSupersededHostAuth(dataDir, newId, desktopId);
  expect(readHostAuth(dataDir)).toMatchObject({ hostId: oldId });
  removeSupersededHostAuth(dataDir, oldId, desktopId);
  expect(existsSync(join(dataDir, 'auth.json'))).toBe(false);
});
it('binds desktop evidence to the actual listener address even at first enrollment', async () => {
  const f = fixture('non-tunnel');
  await expect(startEnrolledHostDaemon({ dataDir: f.dataDir, serverUrl: 'http://127.0.0.1:49999', token, desktopEnrollment: desktopEnrollment() })).rejects.toThrow('address');
  expect(deps.connect).not.toHaveBeenCalled(); expect(deps.enroll).not.toHaveBeenCalled();
});
it.each(['hello', 'authentication', 'cancel'])('leaves the saved file untouched when a desktop launch fails at %s', async failure => {
  const f = fixture('non-tunnel'), controller = new AbortController();
  deps.enroll.mockResolvedValue({ hostId: oldId, hostKey: 'minted-key' });
  deps.connect.mockImplementationOnce(() => {
    if (failure === 'cancel') controller.abort();
    return { ready: failure === 'cancel' ? Promise.resolve() : Promise.reject(failure === 'authentication' ? new HostAuthenticationError('rejected') : new Error('hello failed')), close: vi.fn(async () => {}) };
  });
  await expect(startEnrolledHostDaemon({ dataDir: f.dataDir, serverUrl: desktopEnrollment().serverUrl,
    token, desktopEnrollment: desktopEnrollment(), signal: controller.signal })).rejects.toThrow();
  expect(f.snapshot()).toEqual(f.before); expect(deps.release).toHaveBeenCalledOnce();
});
it('records no key on a fresh desktop enrollment', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'zcc-desktop-fresh-')); dirs.push(dataDir);
  const daemon = await startEnrolledHostDaemon({ dataDir, serverUrl: desktopEnrollment().serverUrl, token,
    desktopEnrollment: desktopEnrollment() });
  expect(readHostAuth(dataDir)).toBeNull();
  expect(deps.connect).toHaveBeenCalledWith(expect.objectContaining({ hostId: newId, hostKey: 'new-key' }));
  expect(rawFiles(dataDir)).not.toContain('new-key');
  await daemon.close();
});
it('persists the minted key for a desktop launch only under the E2E home, still minting fresh', async () => {
  vi.stubEnv('ZCC_E2E_HOME', '/tmp/e2e-home');
  const f = fixture('non-tunnel');
  deps.enroll.mockResolvedValue({ hostId: oldId, hostKey: 'minted-key' });
  const daemon = await startEnrolledHostDaemon({ dataDir: f.dataDir, serverUrl: desktopEnrollment().serverUrl, token, desktopEnrollment: desktopEnrollment() });
  expect(deps.enroll).toHaveBeenCalledOnce();
  expect(readHostAuth(f.dataDir)).toMatchObject({ hostId: oldId, hostKey: 'minted-key' });
  await daemon.close();
});
it('keepsHostKeyInMemory is true only for a desktop launch outside the E2E home', () => {
  const desktop = { desktopEnrollment: desktopEnrollment() };
  expect(keepsHostKeyInMemory(desktop, {})).toBe(true);
  expect(keepsHostKeyInMemory(desktop, { ZCC_E2E_HOME: '/tmp/x' })).toBe(false);
  expect(keepsHostKeyInMemory({}, {})).toBe(false);
});
