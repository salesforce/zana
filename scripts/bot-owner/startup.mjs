import { execFile } from 'node:child_process';
import { mkdir, lstat, realpath, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { writeAtomic } from './runtime.mjs';

const run = promisify(execFile);
const label = 'ai.zana.bot-owner';
const unit = 'zana-bot-owner.service';
const xml = (text) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
const quote = (text) =>
  '"' + text.replaceAll('\\', '\\\\').replaceAll('"', '\\"').replaceAll('%', '%%').split('$').join('$$') + '"';

export function startupFile(config, home = homedir()) {
  const { node, entry, startup } = config;
  if ([node, entry].some((value) => /[\r\n\0]/.test(value))) throw new Error('Invalid installation path.');
  if (startup === 'systemd')
    return {
      path: join(home, '.config/systemd/user', unit),
      text: `[Unit]
Description=Zana bot owner
After=network.target
StartLimitIntervalSec=120
StartLimitBurst=6

[Service]
Type=simple
ExecStart=${quote(node)} ${quote(entry)} serve
Restart=on-failure
RestartSec=15
TimeoutStopSec=30
UMask=0077

[Install]
WantedBy=default.target
`
    };
  if (startup === 'launchd')
    return {
      path: join(home, 'Library/LaunchAgents', label + '.plist'),
      text: `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
  <key>Label</key><string>${label}</string>
  <key>ProgramArguments</key><array><string>${xml(node)}</string><string>${xml(entry)}</string><string>serve</string></array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
  <key>ThrottleInterval</key><integer>15</integer>
</dict></plist>
`
    };
  throw new Error('Choose a supported user service manager.');
}

export async function checkManager(config, exec = run, home = homedir()) {
  const file = startupFile(config, home);
  if (
    await lstat(file.path).catch((error) => {
      if (error.code !== 'ENOENT') throw error;
      return null;
    })
  ) {
    throw new Error('A startup definition already exists. No file was replaced.');
  }
  try {
    const opts = { timeout: 8000, maxBuffer: 4096 };
    if (config.startup === 'systemd')
      await exec('/usr/bin/systemctl', ['--user', 'show', '--property=Version', '--value'], opts);
    else await exec('/bin/launchctl', ['managername'], opts);
  } catch {
    throw new Error('The user service manager is unavailable. Install with manual startup instead.');
  }
}

export async function manage(config, command, exec = run, home = homedir()) {
  const file = startupFile(config, home);
  const invoke = (bin, ...args) => exec(bin, args, { timeout: 20000, maxBuffer: 65536 });
  if (command === 'install') {
    const parent = dirname(file.path);
    await mkdir(parent, { mode: 0o700, recursive: true });
    if ((await realpath(parent)) !== parent) throw new Error('Use a real service directory in your home.');
    if (
      await lstat(file.path).catch((e) => {
        if (e.code !== 'ENOENT') throw e;
        return null;
      })
    ) {
      throw new Error('A startup definition already exists. No file was replaced.');
    }
    await writeAtomic(file.path, file.text);
  } else {
    const info = await lstat(file.path);
    if (
      !info.isFile() ||
      info.uid !== process.getuid() ||
      info.mode & 0o022 ||
      info.size !== Buffer.byteLength(file.text) ||
      (await readFile(file.path, 'utf8')) !== file.text
    )
      throw new Error('The startup definition changed. Check the installation.');
  }
  if (config.startup === 'systemd') {
    if (command === 'install') await invoke('/usr/bin/systemctl', '--user', 'daemon-reload');
    return invoke('/usr/bin/systemctl', '--user', ...(command === 'install' ? ['enable', '--now'] : [command]), unit);
  }
  const domain = 'gui/' + process.getuid();
  if (command === 'stop') return invoke('/bin/launchctl', 'bootout', domain + '/' + label);
  if (command === 'start') {
    const loaded = await invoke('/bin/launchctl', 'print', domain + '/' + label).then(
      () => true,
      () => false
    );
    if (loaded) return invoke('/bin/launchctl', 'kickstart', domain + '/' + label);
  }
  return invoke('/bin/launchctl', 'bootstrap', domain, file.path);
}
