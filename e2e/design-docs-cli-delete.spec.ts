import { execFile } from 'node:child_process';
import { cpSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { test, expect } from './fixtures/app.js';
import { corePeerConfig, createPeerApps, type PeerApp } from './fixtures/peer-apps.js';
import { connectDesignDocs, ddRpc, installDesignDocs, syncUntilListed } from './fixtures/design-docs-core.js';
import { startPrivateSshd } from './fixtures/sshd.js';

type Listed = Array<{ id: string }>;

/** Runs the real built `zcc design-docs ...` against the app's server, as a shell user would. */
async function zcc(app: PeerApp, cli: string, args: string[]): Promise<{ stdout: string; stderr: string; code: number }> {
  try {
    const result = await promisify(execFile)(process.execPath, [join(cli, 'bin/zcc'), 'design-docs', ...args], {
      cwd: app.home, timeout: 60_000, maxBuffer: 1024 * 1024,
      env: { ...process.env, HOME: app.home, ZCC_DATA_DIR: join(app.home, '.zcc'), ZCC_SERVER_URL: new URL(app.window.url()).origin,
        ZCC_SESSION_ID: undefined, ZCC_SESSION_TOKEN: undefined, ZCC_THREAD_ID: undefined, ZCC_PROJECT_ID: undefined,
        BB_THREAD_ID: undefined, BB_PROJECT_ID: undefined }
    });
    return { stdout: result.stdout, stderr: result.stderr, code: 0 };
  } catch (error) {
    const failure = error as { stdout?: string; stderr?: string; code?: number };
    return { stdout: failure.stdout ?? '', stderr: failure.stderr ?? '', code: failure.code ?? 1 };
  }
}

test('zcc design-docs delete previews without --yes, deletes with --yes, propagates to the pair, and the panel Delete still works', async ({ home }) => {
  test.setTimeout(720_000);
  const sshd = await startPrivateSshd([join(home, 'app-a', '.ssh', 'authorized_keys'), join(home, 'app-b', '.ssh', 'authorized_keys')]);
  const peers = createPeerApps(home);
  try {
    const a = await peers.launch('app-a', { initialConfig: corePeerConfig, env: { ZCC_E2E_PEER_SSH_ENDPOINT: sshd.endpoint() } });
    const b = await peers.launch('app-b', { initialConfig: corePeerConfig });
    for (const app of [a, b]) await installDesignDocs(app);
    await connectDesignDocs(a, b);
    const cli = join(home, 'cli');
    cpSync(resolve('packages/cli/dist'), cli, { recursive: true, dereference: true });

    const doc = await ddRpc<{ id: string }>(a, 'create', { title: 'CLI delete target', template: 'blank', status: 'approved' });
    await ddRpc(a, 'writeFile', { doc: doc.id, path: 'note.md', content: 'to be deleted', baseRevision: 0, baseFileId: null });
    await syncUntilListed(a, b, doc.id);

    const win = a.window;
    // Pairing leaves core Settings open, which replaces the rail; leave it first.
    await win.evaluate(() => {
      window.history.pushState({}, '', '/inbox');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await win.getByRole('button', { name: 'Design Docs', exact: true }).click();
    const row = win.getByText('CLI delete target').first();
    await expect(row).toBeVisible({ timeout: 30_000 });

    // Without --yes: preview only.
    const preview = await zcc(a, cli, ['delete', doc.id]);
    expect(preview.code, preview.stderr).toBe(0);
    expect(preview.stdout).toContain('Not deleted');
    expect(preview.stdout).toContain('CLI delete target');
    expect((await ddRpc<Listed>(a, 'list')).some(d => d.id === doc.id)).toBe(true);
    expect((await ddRpc<Listed>(b, 'list')).some(d => d.id === doc.id)).toBe(true);
    await expect(row).toBeVisible();

    // With --yes: gone from the panel and from the paired peer.
    const done = await zcc(a, cli, ['delete', doc.id, '--yes']);
    expect(done.code, done.stderr).toBe(0);
    expect(done.stdout).not.toContain('Not deleted');
    await expect(win.getByText('CLI delete target')).toHaveCount(0, { timeout: 30_000 });
    expect((await ddRpc<Listed>(a, 'list')).some(d => d.id === doc.id)).toBe(false);
    // One syncNow can block for tens of seconds on a loaded machine (a failed run saw 11s, 25s and 46s calls, so
    // a 90s poll fit two rounds). Give the poll room for several rounds, and say where it stalled if it still fails.
    try {
      await expect.poll(async () => {
        await ddRpc(a, 'syncNow').catch(() => {}); await ddRpc(b, 'syncNow').catch(() => {});
        return (await ddRpc<Listed>(b, 'list')).some(d => d.id === doc.id);
      }, { message: 'CLI delete propagates to paired peer', timeout: 240_000 }).toBe(false);
    } catch (error) {
      // Whitelist only: state names, counts and booleans. Never dump replica/machine/group ids, endpoints, keys,
      // tokens, file paths or content (`differences`), or raw RPC payloads; they reach CI logs and artifacts.
      const dump = async (app: PeerApp) => {
        const settle = async <T>(work: Promise<T>): Promise<T | null> => work.catch(() => null);
        const statuses = await settle(ddRpc<Array<{ state?: unknown; computers?: unknown; lastError?: unknown; lastErrorAt?: unknown }>>(app, 'docSyncStatuses', { doc: doc.id }));
        const group = await settle(ddRpc<{ configured?: unknown; members?: Array<{ connected?: unknown }> }>(app, 'groupStatus'));
        const listed = await settle(ddRpc<Listed>(app, 'list'));
        return JSON.stringify({
          listed: listed ? listed.some(d => d.id === doc.id) : 'unavailable',
          docSync: statuses?.map(status => ({
            state: String(status.state), computers: Number(status.computers),
            // Server already redacts lastError; cap the length anyway so a surprise value stays small.
            lastError: typeof status.lastError === 'string' ? status.lastError.slice(0, 200) : null,
            lastErrorAt: typeof status.lastErrorAt === 'number' ? status.lastErrorAt : null
          })) ?? 'unavailable',
          group: group ? { configured: group.configured === true, members: group.members?.length ?? 0, connected: group.members?.filter(m => m.connected === true).length ?? 0 } : 'unavailable'
        });
      };
      throw new Error(`${(error as Error).message}\nA: ${await dump(a)}\nB: ${await dump(b)}`);
    }

    // The panel's own Delete action (shared removeDoc path).
    const second = await ddRpc<{ id: string }>(a, 'create', { title: 'Panel delete target', template: 'blank', status: 'approved' });
    const panelRow = win.getByText('Panel delete target').first();
    await expect(panelRow).toBeVisible({ timeout: 30_000 });
    await panelRow.click({ button: 'right' });
    await win.getByRole('menuitem', { name: 'Delete…', exact: true }).click();
    await win.getByRole('dialog', { name: 'Delete design doc' }).getByRole('button', { name: 'Delete', exact: true }).click();
    await expect(win.getByText('Panel delete target')).toHaveCount(0, { timeout: 30_000 });
    expect((await ddRpc<Listed>(a, 'list')).some(d => d.id === second.id)).toBe(false);
  } finally {
    await peers.dispose();
    await sshd.dispose();
  }
});
