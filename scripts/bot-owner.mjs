#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { realpath } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import lockfile from 'proper-lockfile';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { entry, install, ownerEnvironment, serve, status } from './bot-owner/runtime.mjs';
import { checkManager, manage } from './bot-owner/startup.mjs';
import { ownerDirectory, readInstallation, requestOwner } from '../plugins/bots/src/owner-transport.ts';

const dir = ownerDirectory();
const contact = (op) => requestOwner(dir, { operator: op }, AbortSignal.timeout(5000));
const show = (value) => console.log(JSON.stringify(value));
export async function main(argv) {
  if (!['darwin', 'linux'].includes(process.platform))
    throw new Error('The bot owner currently requires Linux or macOS.');
  const [command, ...args] = argv;
  if (command === 'install') {
    const { values } = parseArgs({
      args,
      options: {
        project: { type: 'string', multiple: true },
        provider: { type: 'string', multiple: true },
        startup: { type: 'string', default: 'manual' }
      }
    });
    if (values.startup !== 'manual' && values.startup !== (process.platform === 'linux' ? 'systemd' : 'launchd')) {
      throw new Error('Choose manual startup or the user service manager for this platform.');
    }
    if (values.startup !== 'manual') {
      await checkManager({ startup: values.startup, node: process.execPath, entry });
    }
    const config = await install({
      projects: values.project ?? [],
      selected: values.provider,
      startup: values.startup
    });
    if (config.startup === 'manual') return show(status(config, 'stopped'));
    await manage(config, 'install');
    return await waitForStart(config);
  }
  if (args.length || !['status', 'serve', 'start', 'stop', 'relaunch'].includes(command)) {
    throw new Error(
      'Usage: node scripts/bot-owner.mjs install --project /absolute/path [--provider codex] [--startup manual|systemd|launchd] | serve | start | status | relaunch | stop'
    );
  }
  const config = await readInstallation(dir);
  if (!config && command === 'status') return show({ ownerId: '', startup: 'manual', status: 'uninstalled' });
  if (!config || config.entry !== (await realpath(entry)))
    throw new Error('Run install from a trusted Zana checkout first.');
  if (command === 'serve') return await serve(config);
  const running = await contact('status');
  if (running && running.ownerId !== config.ownerId) throw new Error('The installed owner identity changed.');
  if (command === 'status') return show(running ?? status(config, 'stopped'));
  if (command === 'stop') {
    if (config.startup !== 'manual') await manage(config, 'stop');
    else if (running) await contact('stop');
    const end = Date.now() + 25000;
    while (await lockfile.check(dir, { realpath: false, lockfilePath: join(dir, 'running.lock'), stale: 30000 })) {
      if (Date.now() >= end) throw new Error('The bot service has not confirmed shutdown.');
      await sleep(200);
    }
    return show(status(config, 'stopped'));
  }
  if (running) return show(running);
  if (config.startup !== 'manual') await manage(config, 'start');
  else {
    const child = spawn(config.node, [config.entry, 'serve'], {
      windowsHide: true,
      detached: true,
      stdio: 'ignore',
      cwd: dirname(dirname(config.entry)),
      env: ownerEnvironment(config)
    });
    await once(child, 'spawn');
    child.unref();
  }
  await waitForStart(config);
}

async function waitForStart(config) {
  const deadline = Date.now() + 75000;
  while (Date.now() < deadline) {
    const running = await contact('status');
    if (running?.ownerId === config.ownerId) return show(running);
    await sleep(350);
  }
  throw new Error('The bot service did not become ready. Inspect status before retrying.');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.umask(0o077);
  main(process.argv.slice(2)).catch((error) => {
    console.error(
      error.code
        ? 'Owner operation failed (' + error.code + '). Check the installation and service manager.'
        : error.message
    );
    process.exitCode = 1;
  });
}
