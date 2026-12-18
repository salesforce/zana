// Sign a private copy of the Electron runtime. Never re-sign pnpm's shared
// dependency, the packaged app, or the runtime used by the E2E runner.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const bundleId = 'ai.zana.command-center.dev';
const codesign = '/usr/bin/codesign';
const run = (file, args) => execFileSync(file, args, { encoding: 'utf8', timeout: 120_000, stdio: ['ignore', 'pipe', 'pipe'] });

export function developmentIdentity(list, selection) {
  const identities = list.split('\n').flatMap(line => {
    const match = line.match(/^\s*\d+\) ([a-f\d]{40}) "(Apple Development: [^"]+)"\s*$/i);
    return match && (selection === 'auto' || selection.toUpperCase() === match[1].toUpperCase() || selection === match[2])
      ? [match[1]] : [];
  });
  if (identities.length !== 1) {
    throw new Error('Select one valid Apple Development identity with ZCC_DEV_SIGN_IDENTITY. List identities with security find-identity -v -p codesigning.');
  }
  return identities[0];
}

export function prepareSignedDevElectron(root, selection, {
  execute = run, cacheRoot = join(homedir(), 'Library', 'Caches', 'ZanaDev')
} = {}) {
  const identity = developmentIdentity(execute('/usr/bin/security', ['find-identity', '-v', '-p', 'codesigning']), selection);
  const electron = join(root, 'node_modules', 'electron');
  const source = join(electron, 'dist', 'Electron.app');
  const icon = join(root, 'resources', 'icon.icns');
  const key = createHash('sha256').update('dev-sign-v1').update(identity)
    .update(readFileSync(join(electron, 'dist', 'version'))).update(process.arch)
    .update(readFileSync(icon)).digest('hex').slice(0, 24);
  const destination = join(cacheRoot, key);
  const app = join(destination, 'Zana Dev.app');
  const executable = join(app, 'Contents', 'MacOS', 'Electron');
  const verify = path => execute(codesign, ['--verify', '--deep', '--strict', '-R',
    `=identifier "${bundleId}" and certificate leaf = H"${identity}"`, path]);
  if (existsSync(app)) {
    verify(app);
    return executable;
  }

  mkdirSync(cacheRoot, { recursive: true, mode: 0o700 });
  const staging = mkdtempSync(join(cacheRoot, '.sign-'));
  try {
    const copy = join(staging, 'Zana Dev.app');
    execute('/usr/bin/ditto', ['--noextattr', source, copy]);
    const contents = join(copy, 'Contents');
    const plist = join(contents, 'Info.plist');
    for (const [name, value] of Object.entries({
      CFBundleIdentifier: bundleId, CFBundleName: 'Zana Dev', CFBundleDisplayName: 'Zana Dev'
    })) execute('/usr/bin/plutil', ['-replace', name, '-string', value, plist]);
    // Keep CFBundleExecutable = Electron so Electron still loads the dev entry.
    copyFileSync(icon, join(contents, 'Resources', 'electron.icns'));
    const sign = path => execute(codesign, ['--force', '--sign', identity, '--timestamp=none', path]);
    const frameworks = join(contents, 'Frameworks');
    const version = join(frameworks, 'Electron Framework.framework', 'Versions', 'A');
    for (const file of readdirSync(join(version, 'Libraries'))) {
      if (file.endsWith('.dylib')) sign(join(version, 'Libraries', file));
    }
    sign(join(version, 'Helpers', 'chrome_crashpad_handler'));
    for (const name of readdirSync(frameworks)) {
      if (name.endsWith('.framework') || name.endsWith('.app')) sign(join(frameworks, name));
    }
    sign(copy);
    verify(copy);
    try { renameSync(staging, destination); }
    catch (error) {
      // A concurrent dev launch can publish the same signed build first.
      if (!['EEXIST', 'ENOTEMPTY'].includes(error.code)) throw error;
      verify(app);
    }
    return executable;
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}
