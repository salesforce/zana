#!/usr/bin/env node
/**
 * Self-hosted assistant coordinator. Use a dedicated persistent database and
 * terminate HTTPS at an approved reverse proxy on this machine. Enrollment
 * prints no secrets. Transfer each file only to its named device.
 */
import { constants } from 'node:fs';
import { mkdir, open, realpath, rename, rm, rmdir } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { openContinuityCoordinator } from '../website/connect/continuity-service.mjs';
import { ContinuityError } from '../website/connect/continuity-authority.mjs';

const usage = `Set CONTINUITY_DATABASE_URL to a dedicated PostgreSQL URL or an absolute local test database path.
node scripts/continuity-coordinator.mjs init --account <id> --url <https://host/v1/continuity> --output <new-directory> --name <laptop> --name <backup> [--name <second-backup>]
node scripts/continuity-coordinator.mjs serve --port <loopback-port>
node scripts/continuity-coordinator.mjs add --controller <controller.json> --name <backup> --output <new-directory>
node scripts/continuity-coordinator.mjs quarantine --controller <controller.json> --output <new-directory>
node scripts/continuity-coordinator.mjs reconcile --controller <rotated-controller.json> --confirm-reconciled`;

async function controllerFile(path) {
  if (!path || !isAbsolute(path) || await realpath(path) !== path) throw new ContinuityError('invalid_controller');
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await file.stat();
    if (!info.isFile() || info.nlink !== 1 || info.size > 16384 ||
        info.uid !== process.getuid?.() || (info.mode & 0o7777) !== 0o600) throw new ContinuityError('invalid_controller');
    const buf = Buffer.alloc(16385);
    const { bytesRead } = await file.read(buf);
    if (bytesRead !== info.size) throw new ContinuityError('invalid_controller');
    const config = JSON.parse(buf.subarray(0, bytesRead).toString('utf8'));
    if (config.version !== 1 || config.role !== 'controller' || !/^[\w-]{43}$/.test(config.key) ||
        typeof config.url !== 'string' || config.key === config.token) throw new ContinuityError('invalid_controller');
    return config;
  } finally { await file.close(); }
}

async function writeGrants(output, run) {
  if (!output || !isAbsolute(output) || output !== resolve(output) ||
      await realpath(dirname(output)) !== dirname(output)) throw new ContinuityError('invalid_directory');
  // Never merge credentials with a pre-existing directory. Write and sync
  // each grant before committing its credential hash to the database.
  await mkdir(output, { mode: 0o700 });
  const written = [];
  const write = async (device, priority) => {
    const path = join(output, priority ? 'standby-' + priority + '.json' : 'controller.json');
    const temp = path + '.' + randomUUID();
    const file = await open(temp, 'wx', 0o600);
    written.push(temp);
    try {
      await file.writeFile(JSON.stringify(device) + '\n');
      await file.sync();
    } finally { await file.close(); }
    await rename(temp, path);
    written.push(path);
    const directory = await open(output, constants.O_DIRECTORY | constants.O_NOFOLLOW | constants.O_RDONLY);
    try { await directory.sync(); } finally { await directory.close(); }
  };
  try {
    return await run(write);
  } catch (error) {
    await Promise.all(written.map(file => rm(file, { force: true })));
    await rmdir(output).catch(() => {});
    throw error;
  }
}

async function manage(service, command, args) {
  const string = { type: 'string' };
  if (command === 'init') {
    const { values: { account, url, output, name } } = parseArgs({
      args, options: { account: string, url: string, output: string, name: { ...string, multiple: true } }
    });
    return writeGrants(output, async write => {
      const configs = await service.provision({ accountId: account, url, names: name }, async devices => {
        for (const [index, config] of devices.entries()) await write(config, index);
      });
      return { status: 'provisioned', devices: configs.length };
    });
  }
  const { values } = parseArgs({
    args,
    options: {
      controller: string,
      ...(command === 'reconcile' ? { 'confirm-reconciled': { type: 'boolean' } } : { output: string }),
      ...(command === 'add' && { name: string })
    }
  });
  const device = await controllerFile(values.controller);
  const grant = { assistantId: device.assistantId, deviceId: device.deviceId, token: device.token };
  if (command === 'reconcile') {
    return service.administer(grant, { action: command, confirmed: values['confirm-reconciled'] });
  }
  return writeGrants(values.output, write => service.administer(grant, { action: command, name: values.name },
    ({ deviceId, priority, token }) => write({
      version: 1, url: device.url, assistantId: device.assistantId, deviceId, token, key: device.key,
      role: priority ? 'standby' : 'controller'
    }, priority)));
}

export async function main(argv, databaseUrl = process.env.CONTINUITY_DATABASE_URL) {
  const [command, ...args] = argv;
  if (!['init', 'serve', 'add', 'quarantine', 'reconcile'].includes(command) || !databaseUrl ||
      (!isAbsolute(databaseUrl) && !/^postgres(ql)?:\/\//.test(databaseUrl))) throw new ContinuityError('invalid_options');
  const service = await openContinuityCoordinator({ databaseUrl });
  let running = false;
  try {
    if (command !== 'serve') return await manage(service, command, args);
    const { values: { port } } = parseArgs({ args, options: { port: { type: 'string' } } });
    if (!port || !/^(0|[1-9][0-9]{0,4})$/.test(port) || Number(port) > 65535) throw new ContinuityError('invalid_port');
    const url = await service.listen({ port: Number(port) });
    running = true;
    return { status: 'ready', url, close: service.close };
  } finally {
    if (!running) await service.close();
  }
}

export async function runCli(argv, host = process, output = console) {
  try {
    const { close, ...result } = await main(argv, host.env.CONTINUITY_DATABASE_URL);
    if (close) {
      const shutdown = () => {
        host.off('SIGINT', shutdown);
        host.off('SIGTERM', shutdown);
        return close().catch(() => { host.exitCode = 1; });
      };
      host.once('SIGINT', shutdown);
      host.once('SIGTERM', shutdown);
    }
    output.log(JSON.stringify(result));
  } catch (error) {
    const code = error instanceof ContinuityError ? error.code :
      error.code === 'EEXIST' ? 'directory_exists' : 'startup_failed';
    output.error('Coordinator failed (' + code + ').\n' + usage);
    host.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.umask(0o077);
  await runCli(process.argv.slice(2));
}
