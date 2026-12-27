/**
 * Electron production-boundary for `sdk.cliAgents` (#860): a plugin worker lists, gets and subscribes to a
 * real CLI Agent. Asserts snapshot-then-deltas, monotonic `seq`, `exited` as the last event, and that
 * dispose stops delivery. `done` is never asserted: the status tracker does not produce it.
 */
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test as base, expect, type AppHandle } from './fixtures/app.js';
import { rpcOn, waitForRunning, writeHomeConfig } from './fixtures/aida-p2.js';
import { makeFakeAgentBinary } from './sdk/harness.js';
import { answerApprovalSheet } from './fixtures/core-peer-use.js';

const PLUGIN = 'cli-agents-probe';
const PROBE_DIR = fileURLToPath(new URL('./fixtures/plugins/cli-agents-probe', import.meta.url));
const PRODUCT_PORT = 20_000 + ((process.pid + 7) % 10_000);
const PRODUCT_URL = `http://127.0.0.1:${PRODUCT_PORT}`;
const UNDECLARED = 'cli-agents-undeclared';
// Idle Claude-looking agent that records every raw byte it receives, so the spec can prove what reached the PTY.
const agent = makeFakeAgentBinary({
  profile: 'claude',
  script: [
    'if [ "$1" = "--version" ]; then echo "2.1.220 (Claude Code)"; exit 0; fi',
    "printf '\\033[?2004h'",
    "printf '\\033]2;\\342\\240\\211 Cooking\\007'",
    'sleep 1',
    // Raw mode is set before the idle title, so the first plugin write can never land on a cooked tty.
    'stty raw -echo',
    'date +%s%3N > "$(dirname "$0")/raw.ts"',
    'stty -a > "$(dirname "$0")/tty.log" 2>&1',
    'echo $$ > "$(dirname "$0")/agent.pid"',
    "printf '\\033]2;\\342\\234\\263 ready\\007'",
    'cat >> "$(dirname "$0")/stdin.log"',
    // Reached only if cat stops reading; the spec prints it when a write never arrives.
    'echo "cat-exited:$? $(date +%s)" >> "$(dirname "$0")/agent-exit.log"'
  ].join('\n')
});
const STDIN_LOG = join(agent.dir, 'stdin.log');
const ttyLog = () => { try { return readFileSync(join(agent.dir, 'tty.log'), 'latin1').replace(/\s+/g, ' ').slice(0, 1600); } catch { return '(none)'; } };
/** Log lines in the isolated home that mention a pty or write failure; the daemon logs there, not on Electron's stderr. */
const homeLogLines = (home: string) => {
  try {
    return execFileSync('sh', ['-c', 'grep -rhiE "pty|insert|write error|EAGAIN|EIO" "$0" --include="*.log" 2>/dev/null | tail -20 | cut -c1-240', home], { encoding: 'utf8', timeout: 5000 }).split('\n').filter(Boolean);
  } catch { return ['(none)']; }
};
/** Linux only: state of the fake agent's `cat` (R/S/D, wait channel) so a wedged reader is distinguishable from a lost write. */
const catProcInfo = () => {
  try {
    const pid = readFileSync(join(agent.dir, 'agent.pid'), 'utf8').trim();
    const out = execFileSync('ps', ['-o', 'pid,stat,wchan:20,args', '--ppid', pid], { encoding: 'utf8', timeout: 3000 });
    const catPid = out.split('\n').map((line) => line.trim().split(/\s+/)).find((cols) => cols[3] === 'cat')?.[0];
    // FIONREAD on the agent's own tty: bytes still queued for `cat`. 0 = never reached the slave; >0 = queued but cat not woken.
    const queued = catPid
      ? execFileSync('perl', ['-e', 'open(F,"<","/proc/$ARGV[0]/fd/0") or die "open: $!"; my $b=pack("i",0); ioctl(F,0x541B,$b) or die "ioctl: $!"; print unpack("i",$b);', catPid], { encoding: 'utf8', timeout: 3000 })
      : 'no-cat';
    const fd0 = catPid ? execFileSync('readlink', [`/proc/${catPid}/fd/0`], { encoding: 'utf8', timeout: 3000 }).trim() : '';
    const io = catPid ? readFileSync(`/proc/${catPid}/io`, 'utf8').replace(/\n/g, ' ') : '';
    const sz = (() => { try { return statSync(join(agent.dir, 'stdin.log')).size; } catch { return -1; } })();
    const holders = execFileSync('sh', ['-c', 'for p in /proc/[0-9]*; do for f in $p/fd/*; do if [ "$(readlink $f 2>/dev/null)" = /dev/pts/0 ]; then echo "${p#/proc/}:${f##*/}:$(tr "\\0" " " < $p/cmdline | cut -c1-60):$(cat $p/wchan 2>/dev/null)"; fi; done; done'], { encoding: 'utf8', timeout: 5000 }).replace(/\n/g, ' | ');
    const py = "import pty,os,tty,select,time\nm,s=pty.openpty()\ntty.setraw(s)\nout=[]\nfor c in (b'A',b'B',b'C'):\n os.write(m,b'\\x1b[200~'+c+b'\\x1b[201~')\n time.sleep(.3)\n r,_,_=select.select([s],[],[],0)\n out.append(os.read(s,100) if r else None)\nprint(out)";
    const probe = (() => { try { return execFileSync('python3', ['-c', py], { encoding: 'utf8', timeout: 5000 }).trim(); } catch (e) { return `probe-failed:${e instanceof Error ? e.message.slice(0, 60) : ''}`; } })();
    return `probe=${probe} holders=${holders.slice(0, 400)} io=${io} stdinSize=${sz} ${out.replace(/\s+/g, ' ').trim() || '(no child of agent)'} inq=${queued} fd0=${fd0} agentpid=${pid}`;
  } catch (error) { return `(proc info unavailable: ${error instanceof Error ? error.message.slice(0, 80) : 'error'})`; }
};
const rawTs = () => { try { return readFileSync(join(agent.dir, 'raw.ts'), 'utf8').trim(); } catch { return '?'; } };
const injectAndRead = () => {
  try {
    const pid = readFileSync(join(agent.dir, 'agent.pid'), 'utf8').trim();
    const out = execFileSync('ps', ['-o', 'pid,args', '--ppid', pid], { encoding: 'utf8', timeout: 3000 });
    const catPid = out.split('\n').map((line) => line.trim().split(/\s+/)).find((cols) => cols[1] === 'cat')?.[0];
    // TIOCSTI: push one byte straight into the slave input queue; wakes a reader whose data is stuck upstream.
    const r = execFileSync('perl', ['-e', 'open(F,"<","/proc/$ARGV[0]/fd/0") or die "open: $!"; my $c="Q"; ioctl(F,0x5412,$c) or die "tiocsti: $!"; print "ok"', String(catPid)], { encoding: 'utf8', timeout: 3000 });
    execFileSync('sleep', ['1']);
    return `${r} stdin=${JSON.stringify(readFileSync(join(agent.dir, 'stdin.log'), 'latin1'))}`;
  } catch (error) { return `inject-failed:${error instanceof Error ? error.message.slice(0, 120) : ''}`; }
};
/** Arm A: same stub under a standalone pty.fork() harness (no Electron). Arm C: non-blocking read of the agent's slave. */
const armProbes = () => {
  const out: string[] = [];
  const readers: Record<string, string> = {
    cat: 'cat >> "$(dirname "$0")/stdin.log"',
    perl: `perl -e '$|=1; open(O,">>",$ARGV[0]); select(O); $|=1; while(sysread(STDIN,$b,4096)){print O $b}' "$(dirname "$0")/stdin.log"`,
    node: `${process.execPath} -e 'const fs=require("fs");process.stdin.on("data",d=>fs.appendFileSync(process.argv[1],d))' "$(dirname "$0")/stdin.log"`,
    python: `python3 -c 'import os,sys
f=open(sys.argv[1],"ab",buffering=0)
while 1: f.write(os.read(0,4096))' "$(dirname "$0")/stdin.log"`
  };
  const py = [
    'import pty,os,sys,time,fcntl,threading,select',
    'pid,m=pty.fork()',
    'if pid==0: os.execv("/bin/sh",["sh",sys.argv[1]])',
    'fcntl.fcntl(m,fcntl.F_SETFL,fcntl.fcntl(m,fcntl.F_GETFL)|os.O_NONBLOCK)',
    'def drain():',
    ' while True:',
    '  try:',
    '   select.select([m],[],[],1); os.read(m,4096)',
    '  except BlockingIOError: pass',
    '  except OSError: return',
    'threading.Thread(target=drain,daemon=True).start()',
    'time.sleep(2.5)',
    'for c in (b"one",b"two",b"three"):',
    ' os.write(m,b"\x1b[200~"+c+b"\x1b[201~"); time.sleep(0.4)',
    'time.sleep(0.5)',
    'print(open(os.path.join(os.path.dirname(sys.argv[1]),"stdin.log"),"rb").read())',
    'os.kill(pid,9)'
  ].join('\n');
  const original = readFileSync(join(agent.dir, 'claude-stub.sh'), 'utf8');
  for (const [name, reader] of Object.entries(readers)) {
    try {
      const dir = mkdtempSync(join(tmpdir(), `zcc-armA-${name}-`));
      const script = join(dir, 'claude-stub.sh');
      writeFileSync(script, original.replace('cat >> "$(dirname "$0")/stdin.log"', () => reader));
      out.push(`armA[${name}]=${execFileSync('python3', ['-c', py, script], { encoding: 'utf8', timeout: 15000 }).trim()}`);
    } catch (error) { out.push(`armA[${name}]-failed:${error instanceof Error ? error.message.slice(0, 60) : ''}`); }
  }
  try {
    const pid = readFileSync(join(agent.dir, 'agent.pid'), 'utf8').trim();
    const out = execFileSync('ps', ['-o', 'pid,stat,wchan:20,args', '--ppid', pid], { encoding: 'utf8', timeout: 3000 });
    const catPid = out.split('\n').map((line) => line.trim().split(/\s+/)).find((cols) => cols[3] === 'cat')?.[0];
    // FIONREAD on the agent's own tty: bytes still queued for `cat`. 0 = never reached the slave; >0 = queued but cat not woken.
    const queued = catPid
      ? execFileSync('perl', ['-e', 'open(F,"<","/proc/$ARGV[0]/fd/0") or die "open: $!"; my $b=pack("i",0); ioctl(F,0x541B,$b) or die "ioctl: $!"; print unpack("i",$b);', catPid], { encoding: 'utf8', timeout: 3000 })
      : 'no-cat';
    const fd0 = catPid ? execFileSync('readlink', [`/proc/${catPid}/fd/0`], { encoding: 'utf8', timeout: 3000 }).trim() : '';
    const io = catPid ? readFileSync(`/proc/${catPid}/io`, 'utf8').replace(/\n/g, ' ') : '';
    const sz = (() => { try { return statSync(join(agent.dir, 'stdin.log')).size; } catch { return -1; } })();
    const holders = execFileSync('sh', ['-c', 'for p in /proc/[0-9]*; do for f in $p/fd/*; do if [ "$(readlink $f 2>/dev/null)" = /dev/pts/0 ]; then echo "${p#/proc/}:${f##*/}:$(tr "\\0" " " < $p/cmdline | cut -c1-60):$(cat $p/wchan 2>/dev/null)"; fi; done; done'], { encoding: 'utf8', timeout: 5000 }).replace(/\n/g, ' | ');
    const py = "import pty,os,tty,select,time\nm,s=pty.openpty()\ntty.setraw(s)\nout=[]\nfor c in (b'A',b'B',b'C'):\n os.write(m,b'\\x1b[200~'+c+b'\\x1b[201~')\n time.sleep(.3)\n r,_,_=select.select([s],[],[],0)\n out.append(os.read(s,100) if r else None)\nprint(out)";
    const probe = (() => { try { return execFileSync('python3', ['-c', py], { encoding: 'utf8', timeout: 5000 }).trim(); } catch (e) { return `probe-failed:${e instanceof Error ? e.message.slice(0, 60) : ''}`; } })();
    return `probe=${probe} holders=${holders.slice(0, 400)} io=${io} stdinSize=${sz} ${out.replace(/\s+/g, ' ').trim() || '(no child of agent)'} inq=${queued} fd0=${fd0} agentpid=${pid}`;
  } catch (error) { return `(proc info unavailable: ${error instanceof Error ? error.message.slice(0, 80) : 'error'})`; }
};
const rawTs = () => { try { return readFileSync(join(agent.dir, 'raw.ts'), 'utf8').trim(); } catch { return '?'; } };
const injectAndRead = () => {
  try {
    const pid = readFileSync(join(agent.dir, 'agent.pid'), 'utf8').trim();
    const out = execFileSync('ps', ['-o', 'pid,args', '--ppid', pid], { encoding: 'utf8', timeout: 3000 });
    const catPid = out.split('\n').map((line) => line.trim().split(/\s+/)).find((cols) => cols[1] === 'cat')?.[0];
    // TIOCSTI: push one byte straight into the slave input queue; wakes a reader whose data is stuck upstream.
    const r = execFileSync('perl', ['-e', 'open(F,"<","/proc/$ARGV[0]/fd/0") or die "open: $!"; my $c="Q"; ioctl(F,0x5412,$c) or die "tiocsti: $!"; print "ok"', String(catPid)], { encoding: 'utf8', timeout: 3000 });
    execFileSync('sleep', ['1']);
    return `${r} stdin=${JSON.stringify(readFileSync(join(agent.dir, 'stdin.log'), 'latin1'))}`;
  } catch (error) { return `inject-failed:${error instanceof Error ? error.message.slice(0, 120) : ''}`; }
};
/** Arm A: same stub under a standalone pty.fork() harness (no Electron). Arm C: non-blocking read of the agent's slave. */
const armProbes = () => {
  const out: string[] = [];
  try {
    const dir = mkdtempSync(join(tmpdir(), 'zcc-armA-'));
    const script = join(dir, 'claude-stub.sh');
    writeFileSync(script, readFileSync(join(agent.dir, 'claude-stub.sh'), 'utf8'));
    const py = [
      'import pty,os,sys,time,fcntl,threading,select',
      'pid,m=pty.fork()',
      'if pid==0: os.execv("/bin/sh",["sh",sys.argv[1]])',
      'fcntl.fcntl(m,fcntl.F_SETFL,fcntl.fcntl(m,fcntl.F_GETFL)|os.O_NONBLOCK)',
      'def drain():',
      ' while True:',
      '  try:',
      '   select.select([m],[],[],1); os.read(m,4096)',
      '  except BlockingIOError: pass',
      '  except OSError: return',
      'threading.Thread(target=drain,daemon=True).start()',
      'time.sleep(2.5)',
      'for c in (b"one",b"two",b"three"):',
      ' os.write(m,b"\x1b[200~"+c+b"\x1b[201~"); time.sleep(0.4)',
      'time.sleep(0.5)',
      'print(open(os.path.join(os.path.dirname(sys.argv[1]),"stdin.log"),"rb").read())',
      'os.kill(pid,9)'
    ].join('\n');
    out.push(`armA=${execFileSync('python3', ['-c', py, script], { encoding: 'utf8', timeout: 15000 }).trim()}`);
  } catch (error) { out.push(`armA-failed:${error instanceof Error ? error.message.slice(0, 80) : ''}`); }
  try {
    const pid = readFileSync(join(agent.dir, 'agent.pid'), 'utf8').trim();
    const ps = execFileSync('ps', ['-o', 'pid,args', '--ppid', pid], { encoding: 'utf8', timeout: 3000 });
    const catPid = ps.split('\n').map((line) => line.trim().split(/\s+/)).find((cols) => cols[1] === 'cat')?.[0];
    out.push(`armC=${execFileSync('perl', ['-e', 'use Fcntl; sysopen(F,"/proc/$ARGV[0]/fd/0",O_RDONLY|O_NONBLOCK) or die "open: $!"; my $n=sysread(F,my $b,100); print defined($n)?"read $n:".unpack("H*",$b):"err $!"', String(catPid)], { encoding: 'utf8', timeout: 3000 })}`);
  } catch (error) { out.push(`armC-failed:${error instanceof Error ? error.message.slice(0, 80) : ''}`); }
  return out.join(' ');
};
const agentExitLog = () => { try { return readFileSync(join(agent.dir, 'agent-exit.log'), 'latin1'); } catch { return '(agent still running)'; } };

interface ProbeEvent { type: string; seq: number; agent: { id: string; status: string; state?: string; stateSource?: string } }
interface Probe { events: ProbeEvent[]; errors: string[] }

const test = base.extend<{ projectDir: string }>({
  projectDir: async ({}, use) => {
    const dir = mkdtempSync(join(tmpdir(), 'zcc-plugin-cli-agents-'));
    try { await use(dir); } finally { rmSync(dir, { recursive: true, force: true }); }
  },
  launchEnv: async ({ home }, use) => {
    // One copy declares `zcc.cliAgents`, the other (same code) does not.
    const install = (id: string, declare: boolean) => {
      const rootDir = join(home, 'cli-agents-plugins', id);
      cpSync(PROBE_DIR, rootDir, { recursive: true });
      const manifestPath = join(rootDir, 'package.json');
      const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as { name: string; zcc: Record<string, unknown> };
      manifest.name = `zcc-plugin-${id}`;
      if (!declare) delete manifest.zcc.cliAgents;
      writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
      return {
        id, version: '0.1.0', name: id, enabled: true, status: 'running', provenance: 'direct',
        sourceKind: 'path', source: `path:${rootDir}`, rootDir, serverEntry: './server.ts', appEntry: null,
        installedAt: Date.now(), updatedAt: Date.now()
      };
    };
    mkdirSync(join(home, '.zcc/plugins'), { recursive: true });
    writeFileSync(join(home, '.zcc/plugins/installed.json'), JSON.stringify({
      version: 1, plugins: [install(PLUGIN, true), install(UNDECLARED, false)]
    }));
    writeHomeConfig(home, { claudeBinary: agent.path, defaultHarness: 'claude', pluginSandbox: 'off' });
    await use({ ZCC_SERVER_PORT: String(PRODUCT_PORT) });
  }
});
test.use({ e2e: true });
test.setTimeout(120_000);
test.afterAll(() => agent.cleanup());

async function http(path: string, body?: unknown): Promise<{ status: number; json: Record<string, unknown> }> {
  const response = await fetch(`${PRODUCT_URL}${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  return { status: response.status, json: await response.json() as Record<string, unknown> };
}

test('plugin sees a CLI Agent as snapshot then ordered deltas, and dispose stops delivery', async ({ app, projectDir }) => {
  await waitForRunning(app.window, [PLUGIN, UNDECLARED]);
  const rpc = rpcOn(app.window, PLUGIN);
  await expect.poll(async () => (await fetch(`${PRODUCT_URL}/api/v1/health`).catch(() => null))?.ok ?? false, { timeout: 30_000 }).toBe(true);

  const project = await http('/api/v1/projects', { path: projectDir });
  const projectId = (project.json.project as { id: string }).id;

  // An agent that exists before the subscription arrives as a snapshot.
  const first = await http('/api/v1/cli-agents', { projectId, profile: 'claude', prompt: 'hold', title: '[zcc-live:e2e] before' });
  expect(first.status, JSON.stringify(first.json)).toBe(201);
  const firstId = (first.json.session as { id: string }).id;

  await rpc('subscribe', { projectId });
  await expect.poll(async () => (await rpc<Probe>('events')).events.some((e) => e.type === 'snapshot' && e.agent.id === firstId), { timeout: 20_000 }).toBe(true);
  expect(await rpc('get', { id: firstId })).toMatchObject({ id: firstId, projectId });
  expect((await rpc<Array<{ id: string }>>('list', { projectId })).map((a) => a.id)).toContain(firstId);

  // A later launch arrives as a delta, and its seq is strictly increasing.
  const second = await http('/api/v1/cli-agents', { projectId, profile: 'claude', prompt: 'later', title: '[zcc-live:e2e] after' });
  const secondId = (second.json.session as { id: string }).id;
  await expect.poll(async () => (await rpc<Probe>('events')).events.some((e) => e.agent.id === secondId), { timeout: 20_000 }).toBe(true);
  const seen = (await rpc<Probe>('events')).events;
  const seqs = seen.map((e) => e.seq);
  expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
  expect(new Set(seqs).size).toBe(seqs.length);
  expect(seen.find((e) => e.agent.id === secondId && e.type === 'snapshot')).toBeUndefined();

  // Stop it: `exited` is the last event for that id.
  await http(`/api/v1/cli-agents/${encodeURIComponent(secondId)}/stop`, {});
  await expect.poll(async () => (await rpc<Probe>('events')).events.some((e) => e.agent.id === secondId && e.type === 'exited'), { timeout: 30_000 }).toBe(true);
  const forSecond = (await rpc<Probe>('events')).events.filter((e) => e.agent.id === secondId);
  expect(forSecond.at(-1)?.type).toBe('exited');
  expect(forSecond.at(-1)?.agent.status).toBe('exited');

  // Dispose stops delivery.
  await rpc('dispose');
  const before = (await rpc<Probe>('events')).events.length;
  await http(`/api/v1/cli-agents/${encodeURIComponent(firstId)}/stop`, {});
  await new Promise((resolve) => setTimeout(resolve, 2_000));
  expect((await rpc<Probe>('events')).events.length).toBe(before);
});

interface WriteResult { ok: boolean; code?: string; value?: Record<string, unknown> }

const stdinLog = () => readFileSync(STDIN_LOG, 'latin1');
const resetStdinLog = () => writeFileSync(STDIN_LOG, '');
// Strips the bracketed-paste markers so the assertions read as "text, then Return".
const unframed = (raw: string) => raw.replace(/\x1b\[20[01]~/g, '');
// ~1,500 characters on one line with a unique tail, so "the sheet shows the full text" cannot pass on a truncated view.
const LONG_TEXT = `${Array.from({ length: 150 }, (_, i) => `word${i}`).join(' ')} END-OF-PROMPT-MARKER`;

async function setup(app: AppHandle, projectDir: string) {
  await waitForRunning(app.window, [PLUGIN, UNDECLARED]);
  await expect.poll(async () => (await fetch(`${PRODUCT_URL}/api/v1/health`).catch(() => null))?.ok ?? false, { timeout: 30_000 }).toBe(true);
  const project = await http('/api/v1/projects', { path: projectDir });
  const projectId = (project.json.project as { id: string }).id;
  const rpc = rpcOn(app.window, PLUGIN);
  const launchIdle = async (title: string) => {
    const launched = await http('/api/v1/cli-agents', { projectId, profile: 'claude', prompt: 'hold', title: `[zcc-live:e2e] ${title}` });
    expect(launched.status, JSON.stringify(launched.json)).toBe(201);
    const id = (launched.json.session as { id: string }).id;
    // Writes need the agent idle at its prompt (blocked-detector harness, idle state).
    await expect.poll(async () => (await rpc<{ state?: string }>('get', { id })).state, { timeout: 60_000 }).toMatch(/idle|done/);
    // The launcher sends its own startup frame to the PTY; only bytes written after this point are the plugin's.
    await new Promise((resolve) => setTimeout(resolve, 500));
    resetStdinLog();
    return id;
  };
  return { projectId, rpc, launchIdle };
}

/** Closes the pending main-process approval sheet without answering it (the window's close button / Cmd-W). */
async function dismissApprovalSheet(app: AppHandle, title: string): Promise<void> {
  const findAndClose = () => app.electron.evaluate(async ({ BrowserWindow }, title) => {
    const win = BrowserWindow.getAllWindows().find((w) => !w.isDestroyed() && w.getTitle() === 'Zana approval');
    if (!win || !(await win.webContents.executeJavaScript('document.body.innerText') as string).includes(title)) return false;
    win.close();
    return true;
  }, title);
  await expect.poll(findAndClose, { timeout: 60_000 }).toBe(true);
}

test('a plugin that did not declare zcc.cliAgents is denied both writes', async ({ app, projectDir }) => {
  const { projectId, launchIdle } = await setup(app, projectDir);
  const id = await launchIdle('undeclared');
  const rpc = rpcOn(app.window, UNDECLARED);
  for (const method of ['insertText', 'submitText']) {
    const result = await rpc<WriteResult>(method, { id, projectId, text: 'hello' });
    expect(result, method).toMatchObject({ ok: false, code: 'PERMISSION_DENIED' });
  }
  // The denial happens before main is asked: nothing reached the PTY and no sheet was drawn.
  await new Promise((resolve) => setTimeout(resolve, 500));
  expect(stdinLog()).toBe('');
});

test('insert stages text without Return and reports a pending draft; submit is then refused', async ({ app, projectDir }) => {
  const { projectId, rpc, launchIdle } = await setup(app, projectDir);
  // Main-process output and the isolated home's logs, for the failure dump below (a pty write error is only ever logged).
  let mainOutput = '';
  const grab = (chunk: unknown) => { mainOutput = (mainOutput + String(chunk)).slice(-30000); };
  app.electron.process()?.stderr?.on('data', grab);
  app.electron.process()?.stdout?.on('data', grab);
  const id = await launchIdle('insert');

  // A wrong project is the same NOT_FOUND as an unknown session.
  expect(await rpc<WriteResult>('insertText', { id, projectId: 'not-a-project', text: 'x' })).toMatchObject({ ok: false, code: 'NOT_FOUND' });
  expect(await rpc<WriteResult>('submitText', { id, projectId: 'not-a-project', text: 'x' })).toMatchObject({ ok: false, code: 'NOT_FOUND' });

  const first = await rpc<WriteResult>('insertText', { id, projectId, text: 'draft one' });
  expect(first).toMatchObject({ ok: true, value: { inserted: true, draftWasPending: false } });
  await expect.poll(() => unframed(stdinLog())).toBe('draft one');
  const second = await rpc<WriteResult>('insertText', { id, projectId, text: ' and two' });
  expect(second).toMatchObject({ ok: true, value: { inserted: true, draftWasPending: true } });
  try {
    await expect.poll(() => unframed(stdinLog())).toBe('draft one and two');
  } catch (error) {
    // A third insert tells a lost second write (third arrives) from a wedged input stream (nothing arrives).
    const third = await rpc<WriteResult>('insertText', { id, projectId, text: ' three' }).catch((e: unknown) => String(e));
    await new Promise((resolve) => setTimeout(resolve, 3000));
    throw new Error(`second insert never reached the agent: stdin.log=${JSON.stringify(stdinLog())} third=${JSON.stringify(third)} agent=${agentExitLog()} arms=${armProbes()} rawTs=${rawTs()} now=${Date.now()} proc=${catProcInfo()} tty=${ttyLog()} main=${JSON.stringify(mainOutput.split('\n').filter((line) => /pty|insert|write|EAGAIN|EIO|EBADF|error/i.test(line)).slice(-30))} homeLogs=${JSON.stringify(homeLogLines(app.home))}`, { cause: error });
  }
  expect(stdinLog()).not.toMatch(/[\r\n]/);

  // The prompt is dirty: submit is refused before any sheet is drawn, and nothing more is written.
  expect(await rpc<WriteResult>('submitText', { id, projectId, text: 'go' })).toMatchObject({ ok: false, code: 'DRAFT_PENDING' });
  expect(unframed(stdinLog())).toBe('draft one and two');
});

test('submit writes only after approval; deny, dismiss and a second concurrent submit write nothing', async ({ app, projectDir }) => {
  const { projectId, rpc, launchIdle } = await setup(app, projectDir);
  const id = await launchIdle('submit');
  const args = { id, projectId, text: LONG_TEXT };

  // Deny: the sheet shows the full text, the Project and a hash.
  const denied = rpc<WriteResult>('submitText', args);
  const sheet = await answerApprovalSheet(app, 'END-OF-PROMPT-MARKER', 'deny');
  expect(sheet).toContain(LONG_TEXT);
  expect(sheet).toContain('sha256');
  expect(sheet).toContain('Project');
  expect(await denied).toMatchObject({ ok: false, code: 'APPROVAL_DENIED' });
  expect(stdinLog()).toBe('');

  // Dismiss: closing the sheet without answering is a refusal too.
  const dismissed = rpc<WriteResult>('submitText', args);
  await dismissApprovalSheet(app, 'END-OF-PROMPT-MARKER');
  expect(await dismissed).toMatchObject({ ok: false, code: 'APPROVAL_DENIED' });
  expect(stdinLog()).toBe('');

  // Busy: a plugin has one approval open at a time, so a concurrent submit is refused without a second sheet.
  const both = Promise.all([rpc<WriteResult>('submitText', args), rpc<WriteResult>('submitText', args)]);
  await answerApprovalSheet(app, 'END-OF-PROMPT-MARKER', 'deny');
  expect((await both).map((result) => result.code).sort()).toEqual(['APPROVAL_BUSY', 'APPROVAL_DENIED']);
  expect(stdinLog()).toBe('');

  // Approve: the exact text lands once, followed by a single Return.
  const approved = rpc<WriteResult>('submitText', args);
  await answerApprovalSheet(app, 'END-OF-PROMPT-MARKER', 'approve');
  expect(await approved).toMatchObject({ ok: true, value: { submitted: true } });
  await expect.poll(() => unframed(stdinLog())).toBe(`${LONG_TEXT}\r`);
  expect(stdinLog().split(LONG_TEXT)).toHaveLength(2);
  expect(stdinLog().match(/\r/g)).toHaveLength(1);
});

test('submit answers APPROVAL_UNAVAILABLE when main has no window to draw the sheet on', async ({ app, projectDir }) => {
  const { projectId, launchIdle } = await setup(app, projectDir);
  const id = await launchIdle('unavailable');
  await app.electron.evaluate(({ BrowserWindow }) => { for (const win of BrowserWindow.getAllWindows()) win.destroy(); });
  const response = await fetch(`${PRODUCT_URL}/api/v1/plugin-apps/${PLUGIN}/rpc`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ method: 'submitText', args: { id, projectId, text: 'nobody home' } })
  });
  const body = await response.json() as { value?: WriteResult };
  expect(body.value, JSON.stringify(body)).toMatchObject({ ok: false, code: 'APPROVAL_UNAVAILABLE' });
  expect(stdinLog()).toBe('');
});
