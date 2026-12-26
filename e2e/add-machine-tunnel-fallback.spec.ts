import { writeBotOwnerTestConfig } from './fixtures/app-config.js';
import { test, expect, launchApp, closeApp, type AppHandle } from './fixtures/app.js';
import { captureDrawerLogs, capturedDrawerLogs, capturedDrawerStages } from './fixtures/host-install-drawer.js';
import { selectTitlebarControl } from './fixtures/titlebar-controls.js';
import { captureElectronScreenshot } from './fixtures/native-screenshot.js';
import { createServer, type Server } from 'node:http';
import { execFile, execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createRequire } from 'node:module';
import { once } from 'node:events';
import type { Page } from '@playwright/test';

// Track A at the built Electron boundary: no public URL, so
// every install takes the primary-owned persistent SSH tunnel. The fake `ssh`
// is the harness from remote-ssh-tunnel-recovery.spec.ts: it forwards TCP for
// `-R` like OpenSSH and runs the real unpack/install scripts in a separate HOME.
const SSH_HOST = 'tunnel-fixture';
const STAGES = [
  ['ssh', 'Connecting over SSH'],
  ['tunnel', 'Opening tunnel'],
  ['install', 'Installing'],
  ['wait', 'Waiting for machine'],
  ['register', 'Registering with this app'],
  ['connected', 'Connected']
] as const;
const JOIN_CODE_RE = /zcde_[A-Za-z0-9_-]{8,}/;

type AuditRow = { kind: 'tunnel' | 'unpack' | 'install' | 'other'; home: string; remotePort?: number; localPort?: number; rejected?: boolean };

interface Harness {
  home: string;
  remoteHome: string;
  dataDir: string;
  flags: string;
  env: Record<string, string>;
  audit(): AuditRow[];
  setFlag(name: string, on: boolean): void;
  close(): Promise<void>;
}

async function listen(server: Server): Promise<number> {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return (server.address() as { port: number }).port;
}

async function createHarness(home: string, remoteFolder = 'remote-home'): Promise<Harness> {
  const bin = join(home, 'bin'), remoteHome = join(home, remoteFolder), remoteBin = join(remoteHome, 'bin');
  const flags = join(home, 'ssh-flags'), auditFile = join(home, 'ssh-audit.jsonl'), dataDir = join(home, '.zcc');
  for (const dir of [bin, remoteBin, flags, dataDir, join(home, '.ssh')]) mkdirSync(dir, { recursive: true, mode: 0o700 });
  symlinkSync(process.execPath, join(remoteBin, 'node'));
  writeFileSync(join(remoteBin, 'uname'), '#!/bin/sh\necho Linux\n', { mode: 0o700 });
  writeFileSync(join(remoteBin, 'systemctl'), '#!/bin/sh\nexit 1\n', { mode: 0o700 });
  // The machine lists come from ~/.ssh/config in the isolated HOME.
  writeFileSync(join(home, '.ssh/config'), `Host ${SSH_HOST}\n  HostName 127.0.0.1\n`, { mode: 0o600 });
  const loginShell = join(bin, 'login-shell');
  writeFileSync(loginShell, '#!/bin/sh\nprintf "__ZCC_PATH_START__%s__ZCC_PATH_END__" "$PATH"\n', { mode: 0o700 });
  // An artifact origin that is down, for the installer-diagnostics scenario.
  const unavailable = createServer((_req, res) => { res.writeHead(503); res.end('unavailable'); });
  const unavailablePort = await listen(unavailable);
  const config = { audit: auditFile, flags, remoteHome, remoteBin, node: process.execPath, unavailableOrigin: `http://127.0.0.1:${unavailablePort}` };
  writeFileSync(join(bin, 'ssh'), `#!${process.execPath}
const fs=require('node:fs'),net=require('node:net'),path=require('node:path'),{spawn}=require('node:child_process');
const cfg=${JSON.stringify(config)};
const args=process.argv.slice(2),cmd=args.at(-1)||'',r=args.indexOf('-R');
const flag=name=>fs.existsSync(path.join(cfg.flags,name));
const kind=r>=0?'tunnel':cmd.includes('tar -xzf')?'unpack':/ join --join-code /.test(cmd)?'install':'other';
const row={kind,home:process.env.HOME};
// A real remote never inherits this app's ZCC_* environment (data dir, ports)
// or the runner's FORCE_COLOR (which colors \`node -p\` output).
const remoteEnv={...Object.fromEntries(Object.entries(process.env).filter(([k])=>!k.startsWith('ZCC_')&&k!=='FORCE_COLOR')),HOME:cfg.remoteHome,PATH:cfg.remoteBin+':/usr/bin:/bin',ZCC_NODE:cfg.node};
if(flag('fake-provider')) Object.assign(remoteEnv,{ZCC_FAKE_PROVIDER:'1',ZCC_FAKE_PERMISSION_MODES:'all'});
if(r>=0){
  const [,port,,target]=args[r+1].split(':');
  row.remotePort=Number(port);row.localPort=Number(target);
  // OpenSSH under ExitOnForwardFailure=yes: report and exit when -R cannot bind.
  const refuse=()=>process.stderr.write('Error: remote port forwarding failed for listen port '+port+'\\n',()=>process.exit(255));
  if(flag('reject-next-forward')){fs.rmSync(path.join(cfg.flags,'reject-next-forward'));row.rejected=true;fs.appendFileSync(cfg.audit,JSON.stringify(row)+'\\n');refuse();return;}
  fs.appendFileSync(cfg.audit,JSON.stringify(row)+'\\n');
  if(flag('network-down-once')){
    fs.rmSync(path.join(cfg.flags,'network-down-once'));
    process.stderr.write('ssh: connect to host fixture: No route to host\\n',()=>process.exit(255));
    return;
  }
  const server=net.createServer(socket=>{const upstream=net.connect(Number(target),'127.0.0.1');socket.pipe(upstream).pipe(socket);socket.on('error',()=>upstream.destroy());upstream.on('error',()=>socket.destroy());});
  server.on('error',refuse);
  server.listen(Number(port),'127.0.0.1',()=>process.stdout.write('ZCC-PEER-TUNNEL-READY\\n'));
  return;
}
fs.appendFileSync(cfg.audit,JSON.stringify(row)+'\\n');
let script=cmd,env=remoteEnv;
if(kind==='install'&&flag('artifact-503')){
  // The machine runs the real install-machine.sh, fetched through the tunnel,
  // against an artifact origin answering 503. Values never reach argv here.
  const value=name=>(new RegExp(name+"='([^']*)'").exec(cmd)||[])[1]||'';
  env={...remoteEnv,ZCC_T_SERVER:value('server_url'),ZCC_T_CODE:value('join_code'),ZCC_T_HOST:value('host_id'),ZCC_T_ARTIFACT:cfg.unavailableOrigin};
  script='t=$(mktemp) && curl -fsS "$ZCC_T_SERVER/install.sh" -o "$t" && sh "$t" --join-code "$ZCC_T_CODE" --host-id "$ZCC_T_HOST" --server "$ZCC_T_ARTIFACT"; rc=$?; rm -f "$t"; exit $rc';
}
const p=spawn('/bin/sh',['-c',script],{env,stdio:'inherit'});
p.on('exit',code=>process.exit(code??1));
`, { mode: 0o700 });
  return {
    home,
    remoteHome,
    dataDir,
    flags,
    env: { PATH: `${bin}:${process.env.PATH}`, SHELL: loginShell, ZDOTDIR: home },
    audit: () => existsSync(auditFile)
      ? readFileSync(auditFile, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line) as AuditRow)
      : [],
    setFlag(name, on) {
      if (on) writeFileSync(join(flags, name), '');
      else rmSync(join(flags, name), { force: true });
    },
    async close() {
      // Stop only processes this test started under its own throwaway remote HOME
      // (the join runtime and its daemon children), matched by either tmp spelling.
      const roots = [remoteHome, realpathSync(remoteHome)].map(root => `${root}/`);
      const ps = execFileSync('ps', ['-axo', 'pid=,command='], { encoding: 'utf8' });
      for (const line of ps.split('\n')) {
        const match = /^\s*(\d+)\s+(.*)$/.exec(line);
        if (!match || !roots.some(root => match[2]!.includes(root))) continue;
        try { process.kill(Number(match[1]), 'SIGTERM'); } catch { /* already gone */ }
      }
      unavailable.closeAllConnections();
      await new Promise<void>(resolve => unavailable.close(() => resolve()));
    }
  };
}

async function api<T = any>(win: Page, path: string): Promise<T> {
  return win.evaluate(async p => {
    const response = await fetch(`/api/v1${p}`);
    if (!response.ok) throw new Error(`${p} → HTTP ${response.status}`);
    return response.json();
  }, path);
}

async function remoteHosts(win: Page): Promise<Array<{ id: string; status: string; isPrimary: boolean; name: string }>> {
  return (await api<any[]>(win, '/hosts')).filter(host => !host.isPrimary);
}

async function primaryConnected(win: Page): Promise<void> {
  await expect.poll(async () => (await api<any[]>(win, '/hosts')).some(h => h.isPrimary && h.status === 'connected'), { timeout: 60_000 }).toBe(true);
}

/** An expanded install log keeps the drawer past success; close it before driving other UI. */
async function closeInstallDrawer(win: Page): Promise<void> {
  const drawer = win.getByTestId('host-install-drawer');
  if (await drawer.count()) {
    // It may auto-close between the count and the click; the end state is what matters.
    await drawer.getByRole('button', { name: 'Close install log' }).click({ timeout: 5_000 }).catch(() => {});
  }
  await expect(drawer).toHaveCount(0);
}

async function openAddMachine(win: Page) {
  await closeInstallDrawer(win);
  // Inside a project the sidebar's Settings link is the project's own settings.
  const backToProjects = win.getByRole('button', { name: 'Back to all projects' });
  if (await backToProjects.count()) await backToProjects.click();
  await win.getByRole('link', { name: 'Settings', exact: true }).click();
  await win.getByTestId('settings-nav-machines').click();
  await win.getByRole('button', { name: 'Add a machine', exact: true }).click();
  const setup = win.getByRole('region', { name: 'Connect a machine', exact: true });
  await expect(setup).toBeVisible();
  await setup.getByRole('tab', { name: 'SSH', exact: true }).click();
  await setup.getByTestId('add-machine-ssh-host').getByRole('option', { name: new RegExp(SSH_HOST) }).click();
  return setup;
}

async function expectAllStagesPassed(container: ReturnType<Page['getByTestId']>, timeout = 120_000) {
  for (const [stage, label] of STAGES) {
    const row = container.getByTestId(`host-install-stage-${stage}`);
    await expect(row).toHaveAttribute('data-status', 'passed', { timeout });
    await expect(row).toContainText(label);
  }
}

async function readClipboard(app: AppHandle): Promise<string> {
  return app.electron.evaluate(({ clipboard }) => clipboard.readText());
}

async function writeClipboard(app: AppHandle, text: string): Promise<void> {
  await app.electron.evaluate(({ clipboard }, value) => clipboard.writeText(value), text);
}

function tunnelEntries(dataDir: string): Record<string, { remotePort: number }> {
  const file = join(dataDir, 'tunnel-hosts.json');
  return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')).hosts ?? {}) : {};
}

/** Register the synthetic SSH project so the test can drive its first install from the composer. */
async function addRemoteProject(win: Page, name: string, remotePath: string) {
  const added = await win.evaluate(input => window.cc.projects.addRemote(input), { host: SSH_HOST, remotePath, name });
  if (!added.ok) throw new Error(added.message);
  return added.value;
}

/** First use of the remote project from the composer installs (or binds) its machine. */
async function composerInstall(win: Page, name: string) {
  const backToApp = win.getByRole('link', { name: 'Back to app', exact: true });
  const heading = win.getByTestId('sidebar-projects-heading');
  await expect(backToApp.or(heading).first()).toBeVisible();
  if (await backToApp.isVisible()) await backToApp.click();
  if (await heading.getAttribute('aria-expanded') === 'false') await heading.click();
  // Fixture registration bypasses the renderer store; load the saved project into the sidebar.
  await win.getByRole('button', { name: 'Reload project list', exact: true }).click();
  await win.getByRole('button', { name: `Open ${name}`, exact: true }).click();
  await win.getByTestId('agents-board-new-thread').click();
  const modal = win.getByTestId('launch-modal');
  await modal.getByRole('button', { name: 'Modern', exact: true }).click();
  await modal.getByTestId('composer-host-action').click();
  return { modal, drawer: win.getByTestId('host-install-drawer') };
}

/** The drawer collapses its raw log behind a toggle once stages render. */
async function drawerLog(drawer: ReturnType<Page['getByTestId']>, { expand = false } = {}) {
  const toggle = drawer.getByTestId('host-install-log-toggle');
  const log = drawer.getByTestId('host-install-log');
  // `expand` waits for the staged view so the click pins the log open; before
  // stages render the log shows by default and would collapse once they arrive.
  await expect(expand ? toggle : toggle.or(log).first()).toBeVisible({ timeout: 60_000 });
  // A real click: the drawer must stay usable above the launcher's backdrop.
  if (await toggle.count() && await toggle.getAttribute('aria-expanded') === 'false') await toggle.click();
  return log;
}

async function expectExplorerLists(win: Page, name: string, fileName: string): Promise<void> {
  const modal = win.getByTestId('launch-modal');
  // The launcher closes on a backdrop press; Escape is taken by the install drawer.
  if (await modal.count()) await win.locator('.palette-backdrop').click({ position: { x: 4, y: 4 } });
  await expect(modal).toHaveCount(0);
  const explorer = win.getByTestId('project-nav-explorer');
  if (!await explorer.count()) await win.getByRole('button', { name: `Open ${name}`, exact: true }).click();
  await explorer.click();
  await expect(win.locator('.tree-row').filter({ hasText: fileName })).toBeVisible({ timeout: 30_000 });
}

async function projectHostId(win: Page, name: string): Promise<string | undefined> {
  const { projects } = await api<{ projects: any[] }>(win, '/projects');
  return projects.find(project => project.name === name)?.hostId;
}

function prepareBotCheckout(h: Harness) {
  // The downloaded daemon searches its ancestors for the test provider. Only this
  // fixture's isolated machine gets the loader and a record of each actual turn.
  h.setFlag('fake-provider', true);
  const checkout = join(h.remoteHome, 'bot-checkout');
  const provider = join(h.remoteHome, 'packages/agent-runtime/src/test/fake-provider-script.ts');
  const turns = join(h.remoteHome, 'turns.jsonl');
  for (const dir of [checkout, dirname(provider), join(h.remoteHome, 'node_modules')]) mkdirSync(dir, { recursive: true });
  symlinkSync(dirname(createRequire(import.meta.url).resolve('tsx/package.json')), join(h.remoteHome, 'node_modules/tsx'), 'dir');
  const script = readFileSync(new URL('../packages/agent-runtime/src/test/fake-provider-script.ts', import.meta.url), 'utf8');
  writeFileSync(provider, `import { appendFileSync } from 'node:fs';\n` + script.replace('  const plan = parseTurnPlan(inputText);',
    `  appendFileSync(${JSON.stringify(turns)}, JSON.stringify({ cwd: process.cwd(), inputText }) + '\\n');\n$&`));
  return { checkout, turns };
}

async function registerBotCheckout(win: Page, checkout: string, name: string) {
  const added = await addRemoteProject(win, name, checkout);
  await win.evaluate(async projectId => {
    const response = await fetch('/api/v1/hosts/bootstrap', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ projectId })
    });
    if (!response.ok) throw new Error('SSH fixture bootstrap failed with HTTP ' + response.status);
    await response.text();
  }, added.id);
  await expect.poll(() => projectHostId(win, name), { timeout: 60_000 }).toBeTruthy();
  const [machine] = await remoteHosts(win);
  const project = (await api(win, '/projects')).projects.find((row: { name: string }) => row.name === name);
  expect(project).toMatchObject({ hostId: machine!.id, remote: { host: SSH_HOST } });
  return { project, machine: machine! };
}

test('Basic opens an SSH bot and runs its topic and routine in the bound checkout', async ({ home }) => {
  test.setTimeout(240_000);
  const h = await createHarness(home);
  let app: AppHandle | undefined;
  try {
    const { checkout, turns } = prepareBotCheckout(h);
    app = await launchApp(home, { e2e: true, env: { ...h.env, ZCC_FAKE_PROVIDER: '1', ZCC_FAKE_PERMISSION_MODES: 'all' },
      initialConfig: { sponsorPromptDismissed: true, defaultThreadPermissionMode: 'accept-edits' } });
    const win = app.window;
    await primaryConnected(win);
    const name = 'Bot checkout';
    const { project, machine } = await registerBotCheckout(win, checkout, name);
    const rpc = async (method: string, args: Record<string, unknown>) => {
      const response = await win.request.post(new URL('/api/v1/plugin-apps/bots/rpc', win.url()).href, { data: { method, args } });
      expect(response.ok(), await response.text()).toBe(true);
      return (await response.json()).value;
    };
    const bot = 'SSH observer';
    await rpc('create', { name: bot, projectId: project.id, providerId: 'fake' });
    const back = win.getByRole('button', { name: 'Back to all projects' });
    if (await back.count()) await back.click();
    await selectTitlebarControl(win, win.getByRole('button', { name: 'Basic view', exact: true }));
    const sidebar = win.getByTestId('basic-ui-sidebar');
    const row = sidebar.getByRole('button', { name: bot, exact: true });
    await row.click();
    await expect(row).toHaveAttribute('aria-current', 'page');
    const detail = win.getByTestId('thread-detail');
    await expect(detail.getByRole('region', { name: 'Bot conversation' })).toBeVisible();
    const message = 'Inspect the SSH checkout';
    await detail.getByTestId('thread-command-input').fill(message);
    await detail.getByTestId('thread-command-send').click();
    await expect(win.getByTestId('panel-agent-tab-chat').getByText('Response to: ' + message, { exact: true })).toBeVisible({ timeout: 30_000 });
    const [{ threadId }] = await rpc('topics', { bot });
    const thread = async (id: string) => (await api(win, '/threads/' + id)).thread;
    const target = { projectId: project.id, hostId: machine.id, providerId: 'fake' };
    const main = await thread((await rpc('get', { bot })).bot.mainThreadId);
    expect(main).toMatchObject(target);
    const topic = await thread(threadId);
    expect(topic).toMatchObject(target);
    expect(topic.environmentId).toBeTruthy();
    await expect(sidebar.getByTestId('basic-chat-row-' + threadId)).toBeVisible();

    const prompt = 'Report the SSH build';
    const saved = await rpc('addRoutine', { bot, topicThreadId: threadId,
      routine: { kind: 'agent', name: 'Build', prompt, cron: '0 9 * * *', enabled: false } });
    const [routine] = saved.routines;
    const firstPermission = async (id: string) => {
      const { events } = await api(win, '/threads/' + id + '/events?limit=200');
      const request = events.find((event: { type: string }) => event.type === 'client/turn/requested');
      return (request.data ?? request.payload).execution.permissionMode;
    };
    const permissionMode = await firstPermission(threadId);
    expect(['accept-edits', 'auto', 'full']).toContain(permissionMode);
    expect(routine.topicExecution).toMatchObject({ ...target, permissionMode });
    const run = await rpc('runRoutine', { bot, routineId: routine.id });
    await expect.poll(async () => (await thread(run.threadId)).status, { timeout: 30_000 }).toBe('idle');
    expect(await thread(run.threadId)).toMatchObject({ ...target, environmentId: topic.environmentId });
    expect(await firstPermission(run.threadId)).toBe(permissionMode);
    const recorded = readFileSync(turns, 'utf8').trim().split('\n').map(line => JSON.parse(line));
    for (const input of [message, prompt]) {
      expect(recorded.find(entry => entry.inputText.includes(input)), input).toMatchObject({ cwd: realpathSync(checkout) });
    }
  } finally {
    if (app) await closeApp(app.electron);
    await h.close();
  }
});

test('Autonomous SSH bot keeps running after desktop exit and recovers its monitor after service restart', async ({ home }, info) => {
  test.setTimeout(480_000);
  // Keep the Unix socket below the macOS path limit, even for a realpath-ed /var.
  const h = await createHarness(home, 'r');
  const ownerEntry = fileURLToPath(new URL('../scripts/bot-owner.mjs', import.meta.url));
  const owner = async (...args: string[]) => {
    const { stdout } = await promisify(execFile)(process.execPath, [ownerEntry, ...args], {
      cwd: dirname(dirname(ownerEntry)), timeout: 90_000, maxBuffer: 64 * 1024,
      env: {
        HOME: h.remoteHome, USERPROFILE: h.remoteHome, ZCC_E2E_HOME: h.remoteHome, ZCC_FAKE_PROVIDER: '1',
        PATH: dirname(process.execPath) + ':/usr/bin:/bin', SHELL: '/bin/sh', LANG: 'en_US.UTF-8'
      }
    });
    return JSON.parse(stdout) as { ownerId: string; status: string };
  };
  const launch = () => launchApp(home, {
    e2e: true, env: { ...h.env, ZCC_FAKE_PROVIDER: '1', ZCC_FAKE_PERMISSION_MODES: 'all' },
    initialConfig: { sponsorPromptDismissed: true, defaultThreadPermissionMode: 'accept-edits' }
  });
  let app: AppHandle | undefined;
  let installed = false;
  const bot = 'autonomous-observer';
  const httpRpc = (method: string, args: Record<string, unknown>) => {
    const win = app!.window;
    return win.request.post(new URL('/api/v1/plugin-apps/bots/rpc', win.url()).href, {
      data: { method, args: { bot, ...args } }, timeout: 90_000
    });
  };
  const rpc = async (method: string, args: Record<string, unknown> = {}) => {
    const response = await httpRpc(method, args);
    expect(response.ok(), await response.text()).toBe(true);
    return (await response.json()).value;
  };
  // The renderer can supply the binding it saw, but only the real preload and
  // desktop main can stamp a proof for that exact mutation.
  const desktop = async (method: 'desktop.autonomyControl' | 'desktop.autonomyTask', args: Record<string, unknown>, previous?: string) => {
    const binding = previous ?? (await rpc('autonomyStatus')).binding;
    expect(typeof binding).toBe('string');
    expect(binding.length).toBeGreaterThan(0);
    return app!.window.evaluate(({ method, input }) => window.cc.pluginApps.callRpc('bots', method, input),
      { method, input: { ...args, bot, binding } });
  };
  const control = (action: 'enable' | 'disable' | 'sync' | 'relaunch', previous?: string) =>
    desktop('desktop.autonomyControl', { action }, previous);
  const assign = (args: { requestId: string; message: string }, previous?: string) =>
    desktop('desktop.autonomyTask', args, previous) as Promise<{ threadId: string }>;
  const threads = () => rpc('monitorThreads', { source: 'owner', limit: 20 });
  const transcript = (threadId: string) => rpc('monitorThread', { source: 'owner', threadId, limit: 30 });
  const waitForStop = async () => {
    await owner('stop');
    await expect.poll(() => existsSync(join(h.remoteHome, '.zcc-bot-owner', 'running.lock')), { timeout: 30_000 }).toBe(false);
  };
  try {
    const { checkout } = prepareBotCheckout(h);
    const installation = await owner('install', '--project', checkout);
    installed = true;
    const ownerId = installation.ownerId;
    writeBotOwnerTestConfig(h.remoteHome);
    expect(installation.status).toBe('stopped');
    expect(await owner('start')).toMatchObject({ ownerId, status: 'ready' });
    app = await launch();
    const win = app.window;
    await primaryConnected(win);
    const { project, machine } = await registerBotCheckout(win, checkout, 'Autonomous checkout');
    const created = await rpc('create', { name: 'Autonomous Observer', projectId: project.id, providerId: 'fake' });
    expect(created.id).toBe(bot);
    const homeThread = await rpc('openThread');
    const before = await rpc('autonomyStatus');
    expect(before).toMatchObject({ eligible: true, status: 'ready', ownerId });
    expect((await httpRpc('desktop.autonomyControl', { action: 'enable', binding: before.binding })).status()).toBe(403);
    expect((await rpc('get')).bot.autonomy).toBeUndefined();
    await win.getByRole('button', { name: 'Organize bots', exact: true }).click();
    await win.getByRole('dialog', { name: 'Organize bots' }).getByRole('link', { name: 'All bots', exact: true }).click();
    await win.getByRole('navigation', { name: 'Bots' }).getByRole('button', { name: /Autonomous Observer/ }).click();
    await win.getByRole('tab', { name: 'Settings', exact: true }).click();
    await win.getByRole('button', { name: 'Enable autonomous scheduling', exact: true }).click();
    await win.getByRole('button', { name: 'Confirm enable', exact: true }).click();
    await expect(win.getByRole('button', { name: 'Disable autonomous scheduling', exact: true })).toBeEnabled();
    await win.getByRole('tab', { name: 'Overview', exact: true }).click();

    const active = await rpc('autonomyStatus');
    expect(active.binding).not.toBe(before.binding);
    await expect(control('disable', before.binding)).rejects.toThrow();
    expect((await rpc('autonomyStatus')).phase).toBe('active');
    const change = await httpRpc('update', { patch: { personality: 'Changed during remote ownership' } });
    expect(change.ok()).toBe(false);
    expect((await rpc('get')).bot.personality).toBe(created.personality);
    const request = { requestId: randomUUID(), message: 'Check the release report' };
    expect((await httpRpc('desktop.autonomyTask', { ...request, binding: active.binding })).status()).toBe(403);
    await expect(assign(request, before.binding)).rejects.toThrow();
    const task = await assign(request);
    expect(task.threadId).toBeTruthy();
    await expect.poll(async () => JSON.stringify((await transcript(task.threadId)).rows), { timeout: 45_000 })
      .toContain('Response to: ' + request.message);
    expect(await assign(request)).toMatchObject({ threadId: task.threadId });
    const feed = await threads();
    expect(feed.rows.filter((row: { threadId: string }) => row.threadId === task.threadId)).toHaveLength(1);

    // Stop only this owner's processes. The machine connection stays up, and the
    // remote transcript that was just read remains available from the local cache.
    await waitForStop();
    const stopped = await rpc('autonomyStatus');
    expect(stopped).toMatchObject({ status: 'stopped', ownerId });
    // A different installation at the same path is a different owner. A
    // previously approved start must not silently launch its replacement.
    const configPath = join(h.remoteHome, '.zcc-bot-owner', 'installation.json');
    const original = readFileSync(configPath, 'utf8');
    const writeConfig = (data: string) => {
      const next = configPath + '.' + randomUUID();
      writeFileSync(next, data, { mode: 0o600, flag: 'wx' });
      renameSync(next, configPath);
    };
    try {
      writeConfig(JSON.stringify({ ...JSON.parse(original), ownerId: randomUUID() }));
      expect((await rpc('autonomyStatus')).status).toBe('changed');
      await expect(control('relaunch', stopped.binding)).rejects.toThrow();
      expect((await owner('status')).status).toBe('stopped');
    } finally {
      writeConfig(original);
    }
    expect(await rpc('autonomyStatus')).toMatchObject({ status: 'stopped', ownerId });
    expect(await threads()).toMatchObject({ cached: true, rows: expect.arrayContaining([expect.objectContaining({ threadId: task.threadId })]) });
    const cached = await transcript(task.threadId);
    expect(cached.cached).toBe(true);
    expect(JSON.stringify(cached.rows)).toContain(request.message);
    await win.getByRole('tab', { name: 'Monitor', exact: true }).click();
    const history = win.getByRole('region', { name: 'Remote threads and runs' });
    await expect(history.getByText(/Saved copy/).first()).toBeVisible();
    const assignment = feed.rows.find((row: { threadId: string }) => row.threadId === task.threadId);
    await history.getByRole('button', { name: assignment.title, exact: false }).click();
    await expect(history.getByRole('region', { name: assignment.title + ' · Read only' })).toContainText(request.message);
    await expect(win.getByRole('button', { name: 'Send assignment' })).toBeDisabled();
    if (process.env.ZCC_CAPTURE_SHOTS === '1') await captureElectronScreenshot(app.electron, win, info.outputPath('owner-stopped.png'));
    await win.getByRole('button', { name: 'Relaunch service', exact: true }).click();
    await expect(win.getByText('The remote service is ready.', { exact: true })).toBeVisible({ timeout: 90_000 });
    await expect(history.getByText(/Saved copy/)).toHaveCount(0);
    await win.getByRole('button', { name: 'Reconnect', exact: true }).click();
    await expect(win.getByRole('textbox', { name: 'Independent task' })).toBeEnabled({ timeout: 45_000 });
    if (process.env.ZCC_CAPTURE_SHOTS === '1') await captureElectronScreenshot(app.electron, win, info.outputPath('owner-connected.png'));
    expect(await rpc('autonomyStatus')).toMatchObject({ status: 'ready', phase: 'active', ownerId });
    expect(JSON.stringify((await transcript(task.threadId)).rows)).toContain(request.message);

    // A conflicting retry is refused by the owner. The durable receipt must
    // survive a panel remount, and clearing it must not submit a second task.
    await expect(assign({ ...request, message: 'An unrelated assignment' })).rejects.toThrow();
    const uncertain = await rpc('autonomyStatus');
    expect(uncertain.pendingTask).toMatchObject({ requestId: request.requestId });
    expect((await httpRpc('desktop.autonomyControl', { action: 'clearTask', binding: uncertain.binding })).status()).toBe(403);
    await win.getByRole('tab', { name: 'Overview', exact: true }).click();
    await win.getByRole('tab', { name: 'Monitor', exact: true }).click();
    await expect(win.getByRole('textbox', { name: 'Independent task' })).toHaveValue('An unrelated assignment');
    await win.getByRole('button', { name: 'Review unconfirmed assignment', exact: true }).click();
    await win.getByRole('button', { name: 'Clear reviewed assignment', exact: true }).click();
    const readyComposer = win.getByRole('textbox', { name: 'Independent task' });
    await expect(readyComposer).toBeEnabled();
    await expect(readyComposer).toHaveValue('');
    const submit = win.getByRole('button', { name: 'Send assignment', exact: true });
    await expect(submit).toBeDisabled();
    await readyComposer.fill('Draft only');
    await expect(submit).toBeEnabled();
    await readyComposer.clear();
    expect((await rpc('autonomyStatus')).pendingTask).toBeUndefined();
    expect((await threads()).rows.filter((row: { kind: string }) => row.kind === 'topic')).toHaveLength(1);

    // An actual minute tick must run entirely between app lifetimes. The owner
    // and its daemon remain alive when the desktop and SSH tunnel are closed.
    const due = Math.ceil((Date.now() + 30_000) / 60_000) * 60_000;
    const prompt = 'Inspect the release while the desktop is closed';
    await rpc('addRoutine', { routine: { name: 'Offline digest', kind: 'agent', runAt: new Date(due).toISOString(), prompt } });
    await control('sync');
    await closeApp(app.electron);
    app = undefined;
    expect(Date.now()).toBeLessThan(due);
    await sleep(due + 68_000 - Date.now());
    const reopenedAt = Date.now();
    app = await launch();
    await primaryConnected(app.window);
    await expect.poll(async () => (await remoteHosts(app!.window)).find(row => row.id === machine.id)?.status,
      { timeout: 90_000 }).toBe('connected');
    expect(await control('sync')).toMatchObject({ status: 'ready', phase: 'active', ownerId });
    const { bot: restored } = await rpc('get');
    expect(restored).toMatchObject({ instanceId: created.instanceId, mainThreadId: homeThread.threadId, hostId: machine.id });
    const [routine] = restored.routines;
    expect(routine).toMatchObject({ enabled: false, runs: [{ status: 'posted' }] });
    expect(routine.runs[0].at).toBeGreaterThanOrEqual(due);
    expect(routine.runs[0].at).toBeLessThan(reopenedAt);
    const remoteRuns = (await threads()).rows.filter((row: { kind: string }) => row.kind === 'routine');
    expect(remoteRuns).toHaveLength(1);
    const visibleRun = (await transcript(remoteRuns[0].threadId)).rows;
    expect(visibleRun).toContainEqual(expect.objectContaining({ role: 'assistant', text: expect.stringContaining(prompt) }));
    expect(visibleRun.some((row: { role: string }) => row.role === 'user')).toBe(false);
    await control('sync');
    expect((await rpc('get')).bot.routines[0].runs).toHaveLength(1);
    const posts = (await rpc('conversationFeed', { limit: 20 })).posts as Array<{ text: string }>;
    expect(posts.filter(post => post.text.includes(prompt))).toHaveLength(1);
    await control('disable');
    expect((await rpc('get')).bot.autonomy).toBeUndefined();
  } finally {
    try {
      if (app) await closeApp(app.electron);
    } finally {
      try { if (installed) await waitForStop(); } finally { await h.close(); }
    }
  }
});

test('Add Machine connects over the persistent tunnel, survives setup close and relaunch, confines the tunnel, and closes it on removal', async ({ home }) => {
  test.setTimeout(360_000);
  const h = await createHarness(home);
  let app: AppHandle | undefined;
  try {
    app = await launchApp(home, { env: h.env });
    const win = app.window;
    await primaryConnected(win);
    await writeClipboard(app, 'clipboard-sentinel');

    // Scenario 1: one Connect, every stage green, nothing copied.
    const setup = await openAddMachine(win);
    await setup.getByTestId('add-machine-connect').click();
    await expectAllStagesPassed(setup);
    await expect(setup.getByRole('status')).toContainText('connected', { timeout: 30_000 });
    await expect(setup.getByTestId('add-machine-connect-error')).toHaveCount(0);
    // The fallback command is laptop-run `ssh -R`, never a bare remote-run installer.
    await expect(setup.getByTestId('machines-join-command')).not.toContainText(/^curl /);
    expect(await readClipboard(app)).toBe('clipboard-sentinel');
    const log = await setup.getByTestId('add-machine-connect-log').textContent() ?? '';
    expect(log).toContain('connecting through SSH');
    expect(log).not.toMatch(JOIN_CODE_RE);
    const [machine] = await remoteHosts(win);
    expect(machine?.status).toBe('connected');
    const calls = h.audit();
    expect(calls.map(row => row.kind).filter(kind => kind !== 'other')).toEqual(['tunnel', 'unpack', 'install']);
    expect(calls.every(row => row.home === home)).toBe(true);
    const tunnel = calls.find(row => row.kind === 'tunnel')!;
    expect(tunnel.remotePort).toBeGreaterThanOrEqual(20_000);
    expect(tunnel.remotePort).toBeLessThan(60_000);
    expect(tunnelEntries(h.dataDir)[machine!.id]).toEqual({ remotePort: tunnel.remotePort });

    // Scenario 6: the tunnel reaches only the pairing allowlist, never the product API.
    const productPort = Number(new URL(win.url()).port);
    expect(tunnel.localPort).not.toBe(productPort);
    const remoteOrigin = `http://127.0.0.1:${tunnel.remotePort}`;
    expect((await fetch(`${remoteOrigin}/api/v1/projects`)).status).toBe(403);
    expect((await fetch(`${remoteOrigin}/api/v1/hosts`)).status).toBe(403);
    expect((await fetch(`${remoteOrigin}/install/version`)).status).toBe(200);

    // Scenario 2: closing setup leaves the machine connected.
    await setup.getByRole('button', { name: 'Done', exact: true }).click();
    await expect(setup).toHaveCount(0);
    await win.waitForTimeout(5_000);
    expect((await remoteHosts(win)).find(row => row.id === machine!.id)?.status).toBe('connected');

    // Scenario 3: relaunch reopens the stored tunnel through the primary.
    await closeApp(app.electron);
    app = undefined;
    // The local daemon is ready before the network. No second app restart or repair.
    h.setFlag('network-down-once', true);
    const before = h.audit().length;
    app = await launchApp(home, { env: h.env });
    await primaryConnected(app.window);
    await expect.poll(async () => (await remoteHosts(app!.window)).find(row => row.id === machine!.id)?.status, { timeout: 90_000 }).toBe('connected');
    const reopened = h.audit().slice(before).filter(row => row.kind !== 'other');
    expect(reopened.map(row => row.kind)).toEqual(['tunnel', 'tunnel']);
    for (const row of reopened) {
      expect(row.remotePort).toBe(tunnel.remotePort);
      expect(row.localPort).not.toBe(Number(new URL(app.window.url()).port));
    }
    expect(tunnelEntries(h.dataDir)[machine!.id]).toEqual({ remotePort: tunnel.remotePort });
    expect((await fetch(`${remoteOrigin}/api/v1/projects`)).status).toBe(403);

    // Removing the machine closes the primary's tunnel: the ssh -R process exits
    // and the remote port stops answering.
    const forward = `127.0.0.1:${tunnel.remotePort}:`;
    const tunnelProcess = () => execFileSync('ps', ['-axo', 'command='], { encoding: 'utf8' })
      .split('\n').some(line => line.includes(join(home, 'bin', 'ssh')) && line.includes(forward));
    expect(tunnelProcess()).toBe(true);
    const removed = await app.window.evaluate(async id => (await fetch(`/api/v1/hosts/${id}`, { method: 'DELETE', headers: { 'content-type': 'application/json' } })).status, machine!.id);
    expect(removed).toBe(200);
    await expect.poll(tunnelProcess, { timeout: 15_000 }).toBe(false);
    await expect.poll(() => fetch(`${remoteOrigin}/install/version`).then(() => 'open', () => 'closed'), { timeout: 15_000 }).toBe('closed');
    expect(tunnelEntries(h.dataDir)[machine!.id]).toBeUndefined();
    expect(await remoteHosts(app.window)).toHaveLength(0);
  } finally {
    if (app) await closeApp(app.electron);
    await h.close();
  }
});

test('a taken remote forward port is retried on a new port, and a later project on that host binds without reinstalling', async ({ home }) => {
  test.setTimeout(300_000);
  const h = await createHarness(home);
  const checkout = join(h.remoteHome, 'checkout');
  mkdirSync(checkout);
  writeFileSync(join(checkout, 'remote-marker.txt'), 'remote\n');
  let app: AppHandle | undefined;
  try {
    app = await launchApp(home, { env: h.env });
    const win = app.window;
    await primaryConnected(win);

    // Scenario 4: ExitOnForwardFailure on the first port → automatic retry.
    h.setFlag('reject-next-forward', true);
    const setup = await openAddMachine(win);
    await setup.getByTestId('add-machine-connect').click();
    await expectAllStagesPassed(setup);
    const tunnels = h.audit().filter(row => row.kind === 'tunnel');
    expect(tunnels).toHaveLength(2);
    expect(tunnels[0]!.rejected).toBe(true);
    expect(tunnels[1]!.rejected).toBeUndefined();
    expect(tunnels[1]!.remotePort).not.toBe(tunnels[0]!.remotePort);
    await expect(setup.getByTestId('add-machine-connect-log')).toContainText(`Port ${tunnels[0]!.remotePort} is busy on the remote machine; trying another`);
    const [machine] = await remoteHosts(win);
    expect(machine?.status).toBe('connected');
    expect(tunnelEntries(h.dataDir)[machine!.id]).toEqual({ remotePort: tunnels[1]!.remotePort });
    await setup.getByRole('button', { name: 'Done', exact: true }).click();

    // Scenario 8 (machine first): the project binds to the enrolled machine, no second install.
    const installsBefore = h.audit().filter(row => row.kind === 'unpack' || row.kind === 'install').length;
    await addRemoteProject(win, 'Tunnel checkout', checkout);
    await captureDrawerLogs(win);
    await composerInstall(win, 'Tunnel checkout');
    await expect.poll(() => capturedDrawerLogs(win), { timeout: 60_000 }).toContain('Reusing the enrolled daemon for this SSH host');
    await expect.poll(() => projectHostId(win, 'Tunnel checkout'), { timeout: 30_000 }).toBe(machine!.id);
    expect(h.audit().filter(row => row.kind === 'unpack' || row.kind === 'install')).toHaveLength(installsBefore);
    expect(await remoteHosts(win)).toHaveLength(1);
    await expectExplorerLists(win, 'Tunnel checkout', 'remote-marker.txt');
  } finally {
    if (app) await closeApp(app.electron);
    await h.close();
  }
});

test('an unavailable installer artifact fails the Installing stage with its marker, and Retry connects', async ({ home }) => {
  test.setTimeout(300_000);
  const h = await createHarness(home);
  let app: AppHandle | undefined;
  try {
    app = await launchApp(home, { env: h.env });
    const win = app.window;
    await primaryConnected(win);

    // Scenario 5.
    h.setFlag('artifact-503', true);
    const setup = await openAddMachine(win);
    await setup.getByTestId('add-machine-connect').click();
    const install = setup.getByTestId('host-install-stage-install');
    await expect(install).toHaveAttribute('data-status', 'failed', { timeout: 120_000 });
    await expect(setup.getByTestId('host-install-stage-reason-install')).toHaveText('Artifact download failed (HTTP 503)');
    for (const stage of ['ssh', 'tunnel']) await expect(setup.getByTestId(`host-install-stage-${stage}`)).toHaveAttribute('data-status', 'passed');
    await expect(setup.getByTestId('host-install-stage-connected')).toHaveCount(0);
    const rawLog = setup.getByTestId('add-machine-connect-log');
    await rawLog.locator('summary').click();
    await expect(rawLog.locator('pre')).toBeVisible();
    await expect(rawLog).toContainText('zcc-install: artifact-unavailable status=503');
    expect(await rawLog.textContent()).not.toMatch(JOIN_CODE_RE);
    await expect(setup.getByTestId('add-machine-connect-error')).toBeVisible();
    const retry = setup.getByTestId('host-install-retry');
    await expect(retry).toBeVisible();
    expect(await remoteHosts(win)).toHaveLength(0);

    // Retry re-runs in place once the artifact is available again.
    h.setFlag('artifact-503', false);
    await retry.click();
    await expectAllStagesPassed(setup);
    await expect(setup.getByTestId('add-machine-connect-error')).toHaveCount(0);
    await expect.poll(async () => (await remoteHosts(win)).map(row => row.status)).toEqual(['connected']);
  } finally {
    if (app) await closeApp(app.electron);
    await h.close();
  }
});

test('a remote project with no public URL installs from the composer over the tunnel, and Add Machine then reuses it', async ({ home }) => {
  test.setTimeout(300_000);
  const h = await createHarness(home);
  const checkout = join(h.remoteHome, 'checkout');
  mkdirSync(checkout);
  writeFileSync(join(checkout, 'remote-marker.txt'), 'remote\n');
  let app: AppHandle | undefined;
  try {
    app = await launchApp(home, { env: h.env });
    const win = app.window;
    await primaryConnected(win);

    // Scenario 7.
    await addRemoteProject(win, 'Tunnel project', checkout);
    // A fast install can finish and auto-close the drawer before its log toggle is
    // clickable, so read stages and log from what the drawer rendered, not from it staying mounted.
    await captureDrawerLogs(win, { expand: true });
    const { modal } = await composerInstall(win, 'Tunnel project');
    await expect.poll(() => capturedDrawerStages(win), { timeout: 120_000 })
      .toEqual(Object.fromEntries(STAGES.map(([stage]) => [stage, 'passed'])));
    await expect.poll(() => capturedDrawerLogs(win), { timeout: 30_000 }).toContain('connecting through SSH');
    const drawerLogText = await capturedDrawerLogs(win);
    expect(drawerLogText).not.toContain('public_url_required');
    expect(drawerLogText).not.toMatch(/relay_/);
    expect(drawerLogText).not.toMatch(JOIN_CODE_RE);
    const [machine] = await remoteHosts(win);
    expect(machine?.status).toBe('connected');
    await expect.poll(() => projectHostId(win, 'Tunnel project'), { timeout: 30_000 }).toBe(machine!.id);
    await expect(modal.getByTestId('composer-host-action')).toHaveCount(0);
    expect(h.audit().map(row => row.kind).filter(kind => kind !== 'other')).toEqual(['tunnel', 'unpack', 'install']);
    expect(tunnelEntries(h.dataDir)[machine!.id]?.remotePort).toBe(h.audit().find(row => row.kind === 'tunnel')!.remotePort);
    await expectExplorerLists(win, 'Tunnel project', 'remote-marker.txt');

    // Scenario 8 (project first): Add Machine on the same host reuses the machine.
    const callsBefore = h.audit().filter(row => row.kind !== 'other').length;
    const setup = await openAddMachine(win);
    await setup.getByTestId('add-machine-connect').click();
    await expect(setup.getByRole('status')).toContainText('connected', { timeout: 60_000 });
    await expect(setup.getByTestId('add-machine-connect-log')).toContainText('This machine is already connected.');
    await expect(setup.getByTestId('add-machine-connect-error')).toHaveCount(0);
    expect(h.audit().filter(row => row.kind !== 'other')).toHaveLength(callsBefore);
    expect((await remoteHosts(win)).map(row => row.id)).toEqual([machine!.id]);
  } finally {
    if (app) await closeApp(app.electron);
    await h.close();
  }
});
