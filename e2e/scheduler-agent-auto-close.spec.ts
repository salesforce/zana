import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, expect, launchApp, closeApp } from './fixtures/app.js';

const MODEL_CLI = fileURLToPath(new URL('./fixtures/claude-model-cli.cjs', import.meta.url));

for (const { remote, missingStop } of [
  { remote: false, missingStop: false },
  { remote: true, missingStop: false },
  { remote: false, missingStop: true }
]) {
  const completion = missingStop ? 'the agent reports completion and goes idle without Stop' : 'the Stop hook fires';
  test(`scheduled Claude closes when ${completion} (${remote ? 'SSH' : 'local'})`, async ({ home }) => {
    test.skip(process.platform === 'win32', 'The Claude Stop hook uses a POSIX shell');
    test.setTimeout(120_000);
    const bin = join(home, 'bin');
    const data = join(home, '.zcc');
    const checkout = join(home, 'checkout');
    const finish = join(home, 'finish-turn');
    const projectId = 'scheduled-claude-project';
    for (const dir of [bin, data, checkout]) mkdirSync(dir, { recursive: true });
    writeFileSync(join(data, 'projects.json'), JSON.stringify([{
      id: projectId, name: 'Scheduled Claude', path: checkout, createdAt: 1, lastActiveAt: 1,
      ...(remote ? { remote: { host: 'scheduler-fixture', remotePath: checkout } } : {})
    }]));

    const claude = join(bin, 'claude');
    writeFileSync(claude, `#!${process.execPath}
const { existsSync } = require('node:fs');
const { spawn } = require('node:child_process');
const args = process.argv.slice(2);
if (args.includes('--version')) {
  console.log('2.1.296 (Claude Code)');
  process.exit(0);
}
if (args.includes('--input-format')) {
  require(${JSON.stringify(MODEL_CLI)});
  return;
}
const mcp = args[args.indexOf('--mcp-config') + 1];
const url = process.env.ZCC_MCP_URL ?? JSON.parse(mcp).mcpServers['zcc-inbox'].url;
const settings = JSON.parse(args[args.indexOf('--settings') + 1]);
const report = {
  jsonrpc: '2.0', id: 1, method: 'tools/call',
  params: { name: 'schedule_report', arguments: { summary: 'Work complete', status: 'success' } }
};
fetch(url, {
  method: 'POST',
  headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
  body: JSON.stringify(report)
}).then(async response => {
  const text = await response.text();
  if (!response.ok || !text.includes('Report attached to this run.')) throw Error(text);
  const waitForFinish = setInterval(() => {
    if (!existsSync(${JSON.stringify(finish)})) return;
    clearInterval(waitForFinish);
    if (${missingStop}) {
      process.stdout.write(String.fromCharCode(27) + ']0;✳ Claude Code' + String.fromCharCode(7));
      return;
    }
    const hook = settings.hooks.Stop[0].hooks[0].command;
    const child = spawn('/bin/sh', ['-c', hook], { stdio: ['pipe', 'inherit', 'inherit'] });
    child.stdin.end(JSON.stringify({ stop_hook_active: false }));
  }, 25);
}).catch(error => { console.error(error); process.exit(1); });
// Model the interactive CLI staying alive until Zana closes the session.
setInterval(() => {}, 1000);
`, { mode: 0o700 });

    // Execute the generated remote command and forward its loopback callbacks
    // to Electron. The stub uses no SSH accounts, credentials, or real agent.
    writeFileSync(join(bin, 'ssh'), `#!${process.execPath}
const { createServer, connect } = require('node:net');
const { spawn } = require('node:child_process');
const args = process.argv.slice(2);
const start = () => {
  const child = spawn('/bin/sh', ['-c', args.at(-1)], {
    env: { ...process.env, PATH: ${JSON.stringify(bin)} + ':/usr/bin:/bin' }, stdio: 'inherit'
  });
  child.on('exit', code => process.exit(code ?? 1));
};
const forward = args.indexOf('-R');
if (forward < 0) start();
else {
  const [listenPort, targetHost, targetPort] = args[forward + 1].split(':');
  const server = createServer(socket => {
    const upstream = connect(Number(targetPort), targetHost);
    socket.pipe(upstream).pipe(socket);
    socket.on('error', () => upstream.destroy());
    upstream.on('error', () => socket.destroy());
  });
  server.listen(Number(listenPort), '127.0.0.1', start);
}
`, { mode: 0o700 });
    const loginShell = join(bin, 'login-shell');
    writeFileSync(loginShell, '#!/bin/sh\nprintf "__ZCC_PATH_START__%s__ZCC_PATH_END__" "$PATH"\n', { mode: 0o700 });

    const app = await launchApp(home, {
      e2e: true,
      env: { PATH: `${bin}:${process.env.PATH}`, SHELL: loginShell, ZDOTDIR: home },
      initialConfig: { claudeBinary: claude, lastProjectId: projectId, remoteMcpEnabled: remote, tmuxScope: 'off' }
    });
    try {
      const id = await app.window.evaluate(async projectId => {
        const created = await window.cc.scheduler.create({
          name: 'Claude auto-close', projectId, profile: 'claude', prompt: 'Finish the work and file a report.',
          every: '1h', enabled: false, autoCloseOnFinish: true
        });
        if (!created.ok) throw new Error(created.message);
        const launched = await window.cc.scheduler.runNow(created.value.id);
        if (!launched.ok) throw new Error(launched.message);
        return created.value.id;
      }, projectId);
      const latestRun = () => app.window.evaluate(async id => {
        const tasks = await window.cc.scheduler.list();
        return tasks.find(task => task.id === id)?.status.runs[0];
      }, id);
      await expect.poll(latestRun, { timeout: 20_000 }).toMatchObject({ report: 'Work complete' });
      const running = await latestRun();
      expect(running?.finishedAt).toBeUndefined();
      expect(running?.durationMs).toBeUndefined();

      writeFileSync(finish, '');

      await expect.poll(latestRun, { timeout: 30_000 }).toMatchObject({
        result: 'success', report: 'Work complete', finishedAt: expect.any(String), durationMs: expect.any(Number)
      });
      const sessions = await app.window.evaluate(projectId => window.cc.terminals.list(projectId), projectId);
      expect(sessions.map(session => session.id)).not.toContain(running?.sessionId);
    } finally {
      await closeApp(app.electron);
    }
  });
}
