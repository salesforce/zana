import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HOST_RPC_PROTOCOL_VERSION } from '@zana-ai/zcc-contracts/host-rpc';
import { listHosts, upsertHost, updateHostSshIdentity } from '@zana-ai/zcc-db';
import { SshPreparationError } from '../plugins/ssh-connection-providers.js';
import { handleHostsApi } from './hosts-api.js';
import { startProductServer, type ProductServer } from './product-server.js';

const connectMock = vi.hoisted(() => ({ uses: false }));
vi.mock('../services/hosts/connect-enrollment.js', async (importActual) => {
  const actual = await importActual<typeof import('../services/hosts/connect-enrollment.js')>();
  return {
    ...actual,
    usesConnect: (ctx: never) => connectMock.uses || actual.usesConnect(ctx),
    issueConnectHostCode: async () => ({ code: 'c', enrollmentId: 'e', hostId: 'h', expiresAt: 1, accountUrl: 'https://a', serverId: 's' })
  };
});

const reconcileMock = vi.hoisted(() => ({ failure: undefined as unknown, active: false }));
vi.mock('../services/hosts/host-bootstrap.js', async (importActual) => {
  const actual = await importActual<typeof import('../services/hosts/host-bootstrap.js')>();
  return {
    ...actual,
    reconcileRemoteProjectBindings: (ctx: never) =>
      reconcileMock.active ? Promise.reject(reconcileMock.failure) : actual.reconcileRemoteProjectBindings(ctx)
  };
});

let server: ProductServer | null = null;

afterEach(async () => {
  await server?.close();
  server = null;
  delete process.env.ZCC_APP_URL;
  delete process.env.ZCC_HOST_ARTIFACT;
  connectMock.uses = false;
  reconcileMock.active = false;
  reconcileMock.failure = undefined;
  vi.restoreAllMocks();
});

async function start(envUrl?: string) {
  const dataDir = mkdtempSync(join(tmpdir(), 'zcc-hosts-api-'));
  writeFileSync(join(dataDir, 'projects.json'), JSON.stringify({ version: 1, projects: [] }));
  if (envUrl) process.env.ZCC_APP_URL = envUrl;
  server = await startProductServer({
    dataDir,
    enrollToken: 'enroll-token-enroll-token-enroll',
    origins: { serverPort: 0, devAppPort: 5173 }
  });
  return dataDir;
}

describe('hosts API', () => {
  it('prepares explicit SSH, project and repair requests before installing, using server-owned identities', async () => {
    const dataDir = await start();
    writeFileSync(join(dataDir, 'projects.json'), JSON.stringify({ version: 1, projects: [{ id: 'managed-project', name: 'Managed', path: '/placeholder', createdAt: 1, lastActiveAt: 1, remote: { host: 'managed-alias', user: 'example-user', remotePath: '/repo' } }] }));
    const prepare = vi.fn(async (_remote: unknown, _signal: AbortSignal, notify: (name: string) => void) => { notify('Workspace fixture'); throw new SshPreparationError('Complete workspace sign-in before retrying.'); });
    server!.ctx.plugins = { prepareSshConnection: prepare } as never;
    upsertHost(server!.ctx.db, { name: 'Primary', hostKeyHash: 'a'.repeat(64), isPrimary: true });
    const remote = upsertHost(server!.ctx.db, { name: 'Remote', hostKeyHash: 'b'.repeat(64) });
    updateHostSshIdentity(server!.ctx.db, remote.id, { host: 'managed-alias', user: 'example-user' });
    for (const [path, body] of [
      ['bootstrap', { ssh: { host: 'managed-alias' } }],
      ['bootstrap', { projectId: 'managed-project' }],
      [`${remote.id}/repair`, {}]
    ] as const) {
      const response = await fetch(`${server!.url}api/v1/hosts/${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      const events = (await response.text()).trim().split('\n').map(line => JSON.parse(line));
      expect(events).toContainEqual(expect.objectContaining({ type: 'stage', stage: 'prepare', status: 'running' }));
      expect(events.at(-1)).toMatchObject({ type: 'error', code: 'connection_preparation_failed' });
      expect(events.some(event => event.stage === 'install' || event.stage === 'ssh')).toBe(false);
    }
    expect(prepare.mock.calls.map(([identity]) => identity)).toEqual([
      { host: 'managed-alias' }, { host: 'managed-alias', user: 'example-user' }, { host: 'managed-alias', user: 'example-user' }
    ]);
    const retryPreparationId = 'c7f8174c-df89-44b6-90e3-fec1c151b544';
    for (const [path, target] of [['bootstrap', { projectId: 'managed-project' }], ['bootstrap', { ssh: { host: 'managed-alias' } }], [`${remote.id}/repair`, {}]] as const) {
      const post = (id: string) => fetch(`${server!.url}api/v1/hosts/${path}`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...target, retryPreparationId: id })
      });
      expect((await post('invalid')).status).toBe(400);
      expect(await (await post(retryPreparationId)).text()).toContain('connection_preparation_failed');
      expect(prepare).toHaveBeenLastCalledWith(expect.any(Object), expect.any(AbortSignal), expect.any(Function), retryPreparationId);
    }
    const invalid = await fetch(`${server!.url}api/v1/hosts/bootstrap`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ssh: { host: '-bad' } }) });
    expect(await invalid.text()).toContain('invalid_ssh'); expect(prepare).toHaveBeenCalledTimes(6);
    vi.spyOn(server!.ctx.hostHub, 'connectedHostIds').mockReturnValue([remote.id]);
    const reused = await fetch(`${server!.url}api/v1/hosts/bootstrap`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ssh: { host: 'managed-alias', user: 'example-user' } }) });
    expect(await reused.text()).toContain('already connected'); expect(prepare).toHaveBeenCalledTimes(6);
    delete server!.ctx.plugins;
  });
  it('mints a join code without inserting a host row', async () => {
    await start();
    const minted = await fetch(`${server!.url}api/v1/hosts/join-codes`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}'
    });
    expect(minted.status).toBe(201);
    const body = await minted.json() as { joinCode: string; hostId: string; expiresAt: number };
    expect(body.joinCode.startsWith('zcde_')).toBe(true);
    expect(body.hostId).toMatch(/^[0-9a-f-]{36}$/i);
    const listed = await fetch(`${server!.url}api/v1/hosts`).then((response) => response.json()) as unknown[];
    expect(listed.some((row) => (row as { id: string }).id === body.hostId)).toBe(false);
    expect(listHosts(server!.ctx.db).some((row) => row.id === body.hostId)).toBe(false);
  });

  it('refuses to delete the primary host and clamps a permission ceiling', async () => {
    await start();
    const enrolled = await fetch(`${server!.url}internal/hosts/enroll`, {
      method: 'POST',
      headers: {
        authorization: 'Bearer enroll-token-enroll-token-enroll',
        'content-type': 'application/json'
      },
      body: JSON.stringify({
        protocolVersion: HOST_RPC_PROTOCOL_VERSION,
        hostName: 'laptop',
        instanceId: '11111111-1111-4111-8111-111111111111'
      })
    });
    expect(enrolled.status).toBe(201);
    const host = await enrolled.json() as { hostId: string };
    const denied = await fetch(`${server!.url}api/v1/hosts/${host.hostId}`, {
      method: 'DELETE',
      headers: { 'content-type': 'application/json' }
    });
    expect(denied.status).toBe(403);
    const patched = await fetch(`${server!.url}api/v1/hosts/${host.hostId}/permission-ceiling`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ maxPermissionMode: 'accept-edits' })
    });
    expect(patched.status).toBe(200);
    await expect(patched.json()).resolves.toMatchObject({
      id: host.hostId,
      maxPermissionMode: 'accept-edits',
      isPrimary: true
    });
  });

  it('keeps a renamed machine name when its credentials are rotated during pairing', async () => {
    await start();
    const enroll = (hostId?: string) => fetch(`${server!.url}internal/hosts/enroll`, {
      method: 'POST', headers: {
        authorization: 'Bearer enroll-token-enroll-token-enroll', 'content-type': 'application/json'
      }, body: JSON.stringify({ protocolVersion: HOST_RPC_PROTOCOL_VERSION,
        hostName: 'opaque-system-hostname', instanceId: '11111111-1111-4111-8111-111111111111', hostId })
    });
    const initial = await enroll();
    expect(initial.status).toBe(201);
    const first = await initial.json() as { hostId: string; hostKey: string };
    expect(listHosts(server!.ctx.db).find(host => host.id === first.hostId)?.name).toBe('opaque-system-hostname');
    const renamed = await fetch(`${server!.url}api/v1/hosts/${first.hostId}`, {
      method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'My dev machine' })
    });
    expect(renamed.status).toBe(200);
    expect(await renamed.json()).toMatchObject({ name: 'My dev machine' });
    const repaired = await enroll(first.hostId);
    expect(repaired.status).toBe(201);
    const next = await repaired.json() as { hostId: string; hostKey: string };
    expect(next.hostId).toBe(first.hostId);
    expect(next.hostKey).not.toBe(first.hostKey);
    expect(listHosts(server!.ctx.db).find(host => host.id === first.hostId)?.name).toBe('My dev machine');
  });

  it('stores a default workspace path on an enrolled machine, not this Mac', async () => {
    await start();
    await fetch(`${server!.url}internal/hosts/enroll`, {
      method: 'POST',
      headers: {
        authorization: 'Bearer enroll-token-enroll-token-enroll',
        'content-type': 'application/json'
      },
      body: JSON.stringify({
        protocolVersion: HOST_RPC_PROTOCOL_VERSION,
        hostName: 'laptop',
        instanceId: '11111111-1111-4111-8111-111111111111'
      })
    });
    const minted = await fetch(`${server!.url}api/v1/hosts/join-codes`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}'
    }).then((response) => response.json()) as { joinCode: string; hostId: string };
    const enrolled = await fetch(`${server!.url}internal/hosts/enroll`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${minted.joinCode}`,
        'content-type': 'application/json'
      },
      body: JSON.stringify({
        protocolVersion: HOST_RPC_PROTOCOL_VERSION,
        hostName: 'limited-pony',
        instanceId: '33333333-3333-4333-8333-333333333333',
        hostId: minted.hostId
      })
    });
    expect(enrolled.status).toBe(201);
    const remote = await enrolled.json() as { hostId: string };
    const listed = await fetch(`${server!.url}api/v1/hosts`).then((response) => response.json()) as Array<{
      id: string;
      isPrimary: boolean;
    }>;
    const primary = listed.find((row) => row.isPrimary);
    expect(primary).toBeTruthy();
    const denied = await fetch(`${server!.url}api/v1/hosts/${primary!.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ defaultWorkspacePath: '/opt/workspace/core' })
    });
    expect(denied.status).toBe(400);
    const patched = await fetch(`${server!.url}api/v1/hosts/${remote.hostId}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ defaultWorkspacePath: '/opt/workspace/core' })
    });
    expect(patched.status).toBe(200);
    await expect(patched.json()).resolves.toMatchObject({
      id: remote.hostId,
      defaultWorkspacePath: '/opt/workspace/core',
      isPrimary: false
    });
    const cleared = await fetch(`${server!.url}api/v1/hosts/${remote.hostId}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ defaultWorkspacePath: '' })
    });
    expect(cleared.status).toBe(200);
    await expect(cleared.json()).resolves.toMatchObject({
      id: remote.hostId,
      defaultWorkspacePath: null
    });
  });

  it('enrolls a join code against the configured HTTPS Host header', async () => {
    await start('https://machine.example.com');
    const minted = await fetch(`${server!.url}api/v1/hosts/join-codes`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}'
    }).then((response) => response.json()) as { joinCode: string; hostId: string };
    const enrolled = await fetch(`${server!.url}internal/hosts/enroll`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${minted.joinCode}`,
        'content-type': 'application/json',
        'x-forwarded-host': 'machine.example.com'
      },
      body: JSON.stringify({
        protocolVersion: HOST_RPC_PROTOCOL_VERSION,
        hostName: 'remote-box',
        instanceId: '22222222-2222-4222-8222-222222222222',
        hostId: minted.hostId
      })
    });
    expect(enrolled.status).toBe(201);
    const body = await enrolled.json() as { hostId: string };
    expect(body.hostId).toBe(minted.hostId);
    const listed = await fetch(`${server!.url}api/v1/hosts`).then((response) => response.json()) as Array<{
      id: string;
      isPrimary: boolean;
    }>;
    expect(listed.find((row) => row.id === minted.hostId)?.isPrimary).toBe(false);
  });

  it('serves the installer script on loopback', async () => {
    await start();
    const script = await fetch(`${server!.url}install.sh`);
    expect(script.status).toBe(200);
    const text = await script.text();
    expect(text).toContain('--join-code');
    expect(text).toContain('.zcc-machines');
    expect(text).toContain('host daemon did not report connected');
    expect(text).toContain('host-daemon.log');
    const version = await fetch(`${server!.url}install/version`).then((response) => response.json()) as {
      protocolVersion: number;
    };
    expect(version.protocolVersion).toBe(HOST_RPC_PROTOCOL_VERSION);
  });

  it('install.sh can skip service install after /status reports connected', async () => {
    const artifactDir = mkdtempSync(join(tmpdir(), 'zcc-host-stub-'));
    writeFileSync(join(artifactDir, 'join.mjs'), `import { createServer } from 'node:http';
if (process.argv.includes('--check-enrollment')) process.exit(0);
const port = Number(process.argv[process.argv.indexOf('--host-daemon-port') + 1]);
const hostId = process.argv[process.argv.indexOf('--host-id') + 1];
const serverUrl = process.argv[process.argv.indexOf('--server-url') + 1];
createServer((_req, res) => {
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ connected: true, hostId, serverUrl }));
}).listen(port, '127.0.0.1');
`);
    const tarball = join(artifactDir, 'zcc-host.tgz');
    expect(spawnSync('tar', ['-czf', tarball, '-C', artifactDir, 'join.mjs']).status).toBe(0);
    process.env.ZCC_HOST_ARTIFACT = tarball;
    await start();
    const downloaded = Buffer.from(await fetch(`${server!.url}install/zcc-host.tgz`).then((response) => {
      expect(response.status).toBe(200);
      return response.arrayBuffer();
    }));
    expect(downloaded.equals(readFileSync(tarball))).toBe(true);
    const dataDir = mkdtempSync(join(tmpdir(), 'zcc-install-data-'));
    const script = join(dirname(fileURLToPath(import.meta.url)), '../assets/install-machine.sh');
    // Probe an available port; a random number can collide with the product
    // server or an ephemeral client socket on the shared CI runner.
    const portProbe = createServer();
    await new Promise<void>((resolve, reject) => {
      portProbe.once('error', reject);
      portProbe.listen(0, '127.0.0.1', resolve);
    });
    const address = portProbe.address();
    if (!address || typeof address === 'string') throw new Error('Expected a TCP port');
    const port = address.port;
    await new Promise<void>((resolve, reject) => portProbe.close(error => error ? reject(error) : resolve()));
    const result = await new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve) => {
      const child = spawn('sh', [
        script,
        '--join-code', 'zcde_test',
        '--host-id', '11111111-1111-4111-8111-111111111111',
        '--server', server!.url.replace(/\/$/, ''),
        '--host-daemon-port', String(port)
      ], {
        detached: true,
        env: {
          ...process.env,
          HOME: dataDir,
          ZCC_NODE: process.execPath,
          ZCC_INSTALL_SKIP_SERVICE: '1',
          ZCC_INSTALL_WAIT_ATTEMPTS: '20',
          ZCC_INSTALL_WAIT_DELAY: '0.2',
          ZCC_HOST_JOIN_CLI: '',
          ZCC_DATA_DIR: dataDir,
          ZCC_HOST_ARTIFACT: tarball
        }
      });
      const killTree = () => {
        try {
          if (child.pid) process.kill(-child.pid, 'SIGKILL');
        } catch {
          child.kill('SIGKILL');
        }
      };
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (chunk) => {
        stdout += String(chunk);
        if (stdout.includes('Connected (service install skipped).')) {
          killTree();
        }
      });
      child.stderr.on('data', (chunk) => { stderr += String(chunk); });
      const timer = setTimeout(() => {
        killTree();
        resolve({ status: null, stdout, stderr: `${stderr}\ntimeout` });
      }, 15_000);
      child.on('close', () => {
        clearTimeout(timer);
        resolve({
          status: stdout.includes('Connected (service install skipped).') ? 0 : 1,
          stdout,
          stderr
        });
      });
    });
    delete process.env.ZCC_HOST_ARTIFACT;
    expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0);
    expect(result.stdout).toContain('Connected (service install skipped).');
  }, 20_000);

  it('proxies provider CLI status and install through host RPC', async () => {
    await start();
    const enrolled = await fetch(`${server!.url}internal/hosts/enroll`, {
      method: 'POST',
      headers: {
        authorization: 'Bearer enroll-token-enroll-token-enroll',
        'content-type': 'application/json'
      },
      body: JSON.stringify({
        protocolVersion: HOST_RPC_PROTOCOL_VERSION,
        hostName: 'laptop',
        instanceId: '11111111-1111-4111-8111-111111111111'
      })
    });
    const host = await enrolled.json() as { hostId: string };
    const missing = await fetch(`${server!.url}api/v1/hosts/missing/provider-clis/status`);
    expect(missing.status).toBe(404);
    const disconnected = await fetch(`${server!.url}api/v1/hosts/${host.hostId}/provider-clis/status`);
    expect(disconnected.status).toBe(503);
    expect(await disconnected.json()).toMatchObject({ code: 'host-unavailable' });

    server!.ctx.hostHub.ensureHostSessionReady = () => ({}) as never;
    server!.ctx.hostHub.callHostOnlineRpc = async (input) => {
      if ((input.command as { type: string }).type === 'provider.cli_status') {
        return {
          codex: {
            displayName: 'Codex',
            executableName: 'codex',
            executablePath: null,
            installed: false,
            installSource: 'notInstalled',
            currentVersion: null,
            latestVersion: '0.149.1',
            minimumSupportedVersion: '0.136.0',
            npmPackageName: '@openai/codex',
            npmGlobalPackageVersion: null,
            installAction: {
              kind: 'install',
              label: 'Install',
              commandKind: 'exec',
              command: 'npm install -g @openai/codex@latest'
            },
            needsUpdate: false,
            versionUnsupported: false
          }
        };
      }
      return {
        events: [
          { type: 'started', provider: 'codex', command: 'npm install -g @openai/codex@latest' },
          { type: 'completed', provider: 'codex', exitCode: 0, signal: null, success: true }
        ]
      };
    };

    const status = await fetch(`${server!.url}api/v1/hosts/${host.hostId}/provider-clis/status`);
    expect(status.status).toBe(200);
    await expect(status.json()).resolves.toMatchObject({
      codex: { displayName: 'Codex', installAction: { kind: 'install' } }
    });

    const bad = await fetch(`${server!.url}api/v1/hosts/${host.hostId}/provider-clis/install`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ provider: 'nope' })
    });
    expect(bad.status).toBe(400);

    const installed = await fetch(`${server!.url}api/v1/hosts/${host.hostId}/provider-clis/install`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ provider: 'codex', actionKind: 'install' })
    });
    expect(installed.status).toBe(200);
    expect(installed.headers.get('content-type')).toContain('ndjson');
    const lines = (await installed.text()).trim().split('\n');
    expect(JSON.parse(lines[0]!)).toMatchObject({ type: 'started', provider: 'codex' });
    expect(JSON.parse(lines[1]!)).toMatchObject({ type: 'completed', success: true });

    server!.ctx.hostHub.callHostOnlineRpc = async () => {
      throw new Error('host rpc timed out: provider.cli_install');
    };
    const timedOut = await fetch(`${server!.url}api/v1/hosts/${host.hostId}/provider-clis/install`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ provider: 'codex', actionKind: 'update' })
    });
    expect(timedOut.status).toBe(200);
    expect(JSON.parse((await timedOut.text()).trim())).toMatchObject({
      type: 'error',
      provider: 'codex',
      message: 'host rpc timed out: provider.cli_install'
    });
  });

  it('routes bootstrap without a public URL through the SSH tunnel and refuses when the primary daemon is offline', async () => {
    const dataDir = await start();
    writeFileSync(join(dataDir, 'projects.json'), JSON.stringify({
      version: 1,
      projects: [{
        id: 'p-ssh',
        name: 'Remote',
        path: '/tmp/placeholder',
        createdAt: 1,
        lastActiveAt: 1,
        remote: { host: 'devbox', user: 'me', remotePath: '/home/me/app' }
      }]
    }));
    const missingUrl = await fetch(`${server!.url}api/v1/hosts/bootstrap`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ projectId: 'p-ssh' })
    });
    expect(missingUrl.status).toBe(200);
    const missingLines = (await missingUrl.text()).trim().split('\n').map((line) => JSON.parse(line));
    expect(missingLines).toContainEqual({ type: 'log', text: 'Zana Connect is not set up; connecting through SSH…' });
    expect(missingLines.at(-1)).toMatchObject({ type: 'error', code: 'primary_disconnected' });

    await server!.close();
    server = null;
    const loopbackDir = await start('http://127.0.0.1:8780');
    writeFileSync(join(loopbackDir, 'projects.json'), JSON.stringify({
      version: 1,
      projects: [{
        id: 'p-ssh',
        name: 'Remote',
        path: '/tmp/placeholder',
        createdAt: 1,
        lastActiveAt: 1,
        remote: { host: 'devbox' }
      }]
    }));
    const loopback = await fetch(`${server!.url}api/v1/hosts/bootstrap`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ projectId: 'p-ssh' })
    });
    const loopbackLines = (await loopback.text()).trim().split('\n').map((line) => JSON.parse(line));
    expect(loopbackLines.some((line) => line.code === 'public_url_required')).toBe(false);
    expect(loopbackLines.at(-1)).toMatchObject({ type: 'error', code: 'primary_disconnected' });

    const bySsh = await fetch(`${server!.url}api/v1/hosts/bootstrap`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ssh: { host: 'devbox', user: 'me' } })
    });
    expect(bySsh.status).toBe(200);
    expect(JSON.parse((await bySsh.text()).trim().split('\n').at(-1)!)).toMatchObject({ type: 'error', code: 'primary_disconnected' });

    for (const body of [{}, { projectId: '' }, { ssh: { host: 'devbox', remotePath: '/x' } }, { projectId: 'p-ssh', ssh: { host: 'devbox' } }]) {
      const invalid = await fetch(`${server!.url}api/v1/hosts/bootstrap`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body)
      });
      expect(invalid.status).toBe(400);
    }

    await server!.close();
    server = null;
    const offlineDir = await start('https://machine.example.com');
    writeFileSync(join(offlineDir, 'projects.json'), JSON.stringify({
      version: 1,
      projects: [{
        id: 'p-ssh',
        name: 'Remote',
        path: '/tmp/placeholder',
        createdAt: 1,
        lastActiveAt: 1,
        remote: { host: 'devbox' }
      }]
    }));
    const offline = await fetch(`${server!.url}api/v1/hosts/bootstrap`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ projectId: 'p-ssh' })
    });
    expect(JSON.parse((await offline.text()).trim().split('\n').at(-1)!)).toMatchObject({
      type: 'error',
      code: 'primary_disconnected'
    });
  });

  it('stores SSH identity for repair and refuses to repair the primary host', async () => {
    await start('https://machine.example.com');
    const primary = await fetch(`${server!.url}internal/hosts/enroll`, {
      method: 'POST',
      headers: {
        authorization: 'Bearer enroll-token-enroll-token-enroll',
        'content-type': 'application/json',
        'x-forwarded-host': 'machine.example.com'
      },
      body: JSON.stringify({
        protocolVersion: HOST_RPC_PROTOCOL_VERSION,
        hostName: 'laptop',
        instanceId: '11111111-1111-4111-8111-111111111111'
      })
    }).then((response) => response.json()) as { hostId: string };

    const primaryRepair = await fetch(`${server!.url}api/v1/hosts/${primary.hostId}/repair`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}'
    });
    expect(JSON.parse((await primaryRepair.text()).trim())).toMatchObject({
      type: 'error',
      code: 'primary_host'
    });

    const minted = await fetch(`${server!.url}api/v1/hosts/join-codes`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}'
    }).then((response) => response.json()) as { joinCode: string; hostId: string };
    const enrolled = await fetch(`${server!.url}internal/hosts/enroll`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${minted.joinCode}`,
        'content-type': 'application/json',
        'x-forwarded-host': 'machine.example.com'
      },
      body: JSON.stringify({
        protocolVersion: HOST_RPC_PROTOCOL_VERSION,
        hostName: 'devbox',
        instanceId: '22222222-2222-4222-8222-222222222222',
        hostId: minted.hostId
      })
    });
    expect(enrolled.status).toBe(201);

    const needsSsh = await fetch(`${server!.url}api/v1/hosts/${minted.hostId}/repair`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}'
    });
    expect(JSON.parse((await needsSsh.text()).trim())).toMatchObject({
      type: 'error',
      code: 'ssh_identity_required'
    });

    const patched = await fetch(`${server!.url}api/v1/hosts/${minted.hostId}/ssh-identity`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ host: 'devbox', user: 'me' })
    });
    expect(patched.status).toBe(200);
    await expect(patched.json()).resolves.toMatchObject({
      id: minted.hostId,
      canRepairViaSsh: true
    });

    const rejected = await fetch(`${server!.url}api/v1/hosts/${minted.hostId}/ssh-identity`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ host: '-evil' })
    });
    expect(rejected.status).toBe(400);
  });

  it('browses via host.browse_directory and gates the native folder picker', async () => {
    await start();
    const enrolled = await fetch(`${server!.url}internal/hosts/enroll`, {
      method: 'POST',
      headers: {
        authorization: 'Bearer enroll-token-enroll-token-enroll',
        'content-type': 'application/json'
      },
      body: JSON.stringify({
        protocolVersion: HOST_RPC_PROTOCOL_VERSION,
        hostName: 'laptop',
        instanceId: '11111111-1111-4111-8111-111111111111'
      })
    });
    const host = await enrolled.json() as { hostId: string };
    server!.ctx.hostHub.ensureHostSessionReady = () => ({}) as never;
    const rpc = vi.fn(async (input: { command: { type: string }; timeoutMs?: number }) => {
      if (input.command.type === 'host.browse_directory') {
        return { directory: '/Users/me', parent: '/Users', entries: [] };
      }
      if (input.command.type === 'host.paths_exist') {
        return { existence: { '/tmp/a': true } };
      }
      return { path: '/Users/me/proj' };
    });
    server!.ctx.hostHub.callHostOnlineRpc = rpc;

    const listing = await fetch(`${server!.url}api/v1/hosts/${host.hostId}/directory`);
    expect(listing.status).toBe(200);
    await expect(listing.json()).resolves.toEqual({
      directory: '/Users/me',
      parent: '/Users',
      entries: []
    });
    expect(rpc.mock.calls[0]?.[0].command).toEqual({ type: 'host.browse_directory' });

    const exists = await fetch(`${server!.url}api/v1/hosts/${host.hostId}/paths/exist`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ paths: ['/tmp/a'] })
    });
    expect(exists.status).toBe(200);
    await expect(exists.json()).resolves.toEqual({ existence: { '/tmp/a': true } });

    const denied = await fetch(`${server!.url}api/v1/hosts/${host.hostId}/pick-folder`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ clientHostId: 'other-host' })
    });
    expect(denied.status).toBe(409);

    const picked = await fetch(`${server!.url}api/v1/hosts/${host.hostId}/pick-folder`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ clientHostId: host.hostId })
    });
    expect(picked.status).toBe(200);
    await expect(picked.json()).resolves.toEqual({ path: '/Users/me/proj' });
    expect(rpc.mock.calls.at(-1)?.[0]).toMatchObject({
      timeoutMs: 10 * 60 * 1000,
      command: { type: 'host.pick_folder' }
    });
  });
});

describe('ssh-identity reconcile failure', () => {
  it.each([
    ['Error', new Error('reconcile exploded'), 'reconcile exploded', true],
    ['non-Error', 'tok_secret_session_123', 'unknown error', true],
    ['Error', new Error('reconcile exploded'), 'reconcile exploded', false],
    ['non-Error', 'tok_secret_session_123', 'unknown error', false]
  ])('warns with the message only and still answers when reconcile rejects with %s (context reconciler=%s)', async (_label, failure, expected, contextReconciler) => {
    await start('https://machine.example.com');
    await fetch(`${server!.url}internal/hosts/enroll`, {
      method: 'POST',
      headers: {
        authorization: 'Bearer enroll-token-enroll-token-enroll',
        'content-type': 'application/json',
        'x-forwarded-host': 'machine.example.com'
      },
      body: JSON.stringify({
        protocolVersion: HOST_RPC_PROTOCOL_VERSION,
        hostName: 'laptop',
        instanceId: '11111111-1111-4111-8111-111111111111'
      })
    });
    const minted = await fetch(`${server!.url}api/v1/hosts/join-codes`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}'
    }).then((response) => response.json()) as { joinCode: string; hostId: string };
    const enrolled = await fetch(`${server!.url}internal/hosts/enroll`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${minted.joinCode}`,
        'content-type': 'application/json',
        'x-forwarded-host': 'machine.example.com'
      },
      body: JSON.stringify({
        protocolVersion: HOST_RPC_PROTOCOL_VERSION,
        hostName: 'devbox',
        instanceId: '33333333-3333-4333-8333-333333333333',
        hostId: minted.hostId
      })
    });
    expect(enrolled.status).toBe(201);
    if (!contextReconciler) {
      await server!.ctx.remoteProjectReconciler!.dispose();
      delete server!.ctx.remoteProjectReconciler;
    }
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    reconcileMock.failure = failure;
    reconcileMock.active = true;
    const patched = await fetch(`${server!.url}api/v1/hosts/${minted.hostId}/ssh-identity`, {
      method: 'PATCH', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ host: 'devbox', user: 'me' })
    });
    expect(patched.status).toBe(200);
    await expect(patched.json()).resolves.toMatchObject({ id: minted.hostId });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(`[zcc] remote project reconcile failed: ${expected}`);
    expect(String(warn.mock.calls[0]![0])).not.toContain('tok_secret');
    expect(String(warn.mock.calls[0]![0])).not.toContain(minted.joinCode);
  });
});

describe('preferred join-code issuance', () => {
  async function call(path: string, origins?: { pairingPort?: number }) {
    const minted = { joinCode: 'code-x', hostId: 'host-1', expiresAt: 5 };
    const joinCodes = { mint: vi.fn(() => minted), invalidateHost: vi.fn() };
    let status = 0;
    let body: unknown;
    const response = {} as never;
    const json = await import('./json.js');
    const spy = vi.spyOn(json, 'sendJson').mockImplementation(((_r: unknown, s: number, b: unknown) => {
      status = s;
      body = b;
    }) as never);
    const request = (async function* () { yield Buffer.from('{}'); })() as never;
    const dataDir = mkdtempSync(join(tmpdir(), 'zcc-pref-'));
    try {
      await handleHostsApi(request, response, { joinCodes, dataDir, origins } as never, path, 'POST', new URL('http://x/'));
    } finally {
      spy.mockRestore();
      rmSync(dataDir, { recursive: true, force: true });
    }
    return { status, body, joinCodes, minted };
  }
  const preferred = '/api/v1/hosts/join-codes/preferred';

  it('returns 409 pairing_unavailable without minting when the forwarder is down', async () => {
    const r = await call(preferred);
    expect(r.status).toBe(409);
    expect(r.body).toEqual({ error: 'pairing_unavailable' });
    expect(r.joinCodes.mint).not.toHaveBeenCalled();
  });

  it('issues a loopback-forwarder tunnel code when the forwarder is up', async () => {
    const r = await call(preferred, { pairingPort: 41234 });
    expect(r.status).toBe(201);
    expect(r.body).toEqual({ ...r.minted, pairingServerUrl: 'http://127.0.0.1:41234' });
    expect(r.joinCodes.mint).toHaveBeenCalledTimes(1);
    expect(r.joinCodes.invalidateHost).not.toHaveBeenCalled();
  });

  it('issues a tunnel code even when a public app URL is configured', async () => {
    vi.stubEnv('ZCC_APP_URL', 'https://zcc.corp.example');
    try {
      const r = await call(preferred, { pairingPort: 41234 });
      expect(r.body).toEqual({ ...r.minted, pairingServerUrl: 'http://127.0.0.1:41234' });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('leaves the raw route without a pairing URL', async () => {
    const r = await call('/api/v1/hosts/join-codes');
    expect(r.status).toBe(201);
    expect(r.body).toEqual(r.minted);
  });

  it('leaves the Connect branch unchanged', async () => {
    connectMock.uses = true;
    const r = await call(preferred);
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ joinCode: 'c', enrollmentId: 'e', hostId: 'h' });
    expect(r.joinCodes.mint).not.toHaveBeenCalled();
  });
});
