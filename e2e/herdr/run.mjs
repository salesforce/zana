import { spawn } from 'node:child_process';
import { access, cp, mkdtemp, rm } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findExecutable } from '../../plugins/herdr-preview/workbench.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const plugin = resolve(here, '../../plugins/herdr-preview');
const argv = process.argv.slice(2);
const flags = new Set(argv.filter(arg => arg.startsWith('--')));
const positional = argv.filter(arg => !arg.startsWith('--'));
const modes = ['--legacy-host', '--agent-terminal', '--agents-view'];
if (flags.has('--help') || positional.length > 1 || modes.filter(flag => flags.has(flag)).length > 1 ||
    [...flags].some(flag => !['--build', '--screenshots', ...modes].includes(flag))) {
  console.log('Usage: node e2e/herdr/run.mjs [Zana checkout] [--build] [--screenshots] [--legacy-host | --agent-terminal | --agents-view]');
  process.exit(flags.has('--help') ? 0 : 2);
}
if (process.platform === 'win32') throw new Error('The live Herdr socket test runs on macOS or Linux.');
const checkout = resolve(positional[0] || process.env.ZCC_CHECKOUT || process.cwd());
await access(join(checkout, 'e2e', 'fixtures', 'app.ts')).catch(() => {
  throw new Error('Pass the Zana Command Center checkout to this test runner.');
});
await access(join(plugin, 'app.js')).catch(() => { throw new Error('Build the Herdr plugin app.js before testing.'); });
const binary = await findExecutable('herdr', process.env.HERDR_E2E_BIN);
const pi = await findExecutable('pi', process.env.HERDR_E2E_PI_BIN);
const codex = flags.has('--agent-terminal') ? await findExecutable('codex', process.env.HERDR_E2E_CODEX_BIN) : undefined;

// Relative fixture imports must resolve in the host checkout. Copy just the test
// sources into a unique directory so concurrent Electron runs remain independent.
const temporary = await mkdtemp(join(checkout, 'e2e', 'herdr-external-'));
try {
  let spec = 'workbench.spec.ts';
  if (flags.has('--agent-terminal')) spec = 'agent-terminal.spec.ts';
  if (flags.has('--agents-view')) spec = 'agents-view.spec.ts';
  for (const filename of [spec, 'herdr-fixture.ts', 'painted-contrast.ts']) {
    await cp(join(here, filename), join(temporary, filename));
  }
  const command = flags.has('--build') ? 'test:e2e' : 'test:e2e:only';
  const args = [command, '--', relative(checkout, join(temporary, spec)), '--workers=1', '--reporter=line'];
  const child = spawn('pnpm', args, {
    cwd: checkout, stdio: 'inherit',
    env: { ...process.env, HERDR_E2E_PLUGIN_DIR: plugin, HERDR_E2E_BIN: binary,
      HERDR_E2E_PI_BIN: pi,
      ...(codex ? { HERDR_E2E_CODEX_BIN: codex } : {}),
      HERDR_E2E_SCREENSHOTS: flags.has('--screenshots') ? '1' : '0',
      HERDR_E2E_LEGACY_HOST: flags.has('--legacy-host') ? '1' : '0' },
  });
  const interrupt = () => child.kill('SIGINT');
  const terminate = () => child.kill('SIGTERM');
  process.once('SIGINT', interrupt);
  process.once('SIGTERM', terminate);
  try {
    process.exitCode = await new Promise((done, reject) => {
      child.once('error', reject);
      child.once('exit', (code, signal) => done(code ?? (signal === 'SIGINT' ? 130 : 1)));
    });
  } finally {
    process.off('SIGINT', interrupt);
    process.off('SIGTERM', terminate);
  }
} finally {
  await rm(temporary, { recursive: true, force: true });
}
