import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ENTRY = 'bin/pnpm.mjs';

// pnpm's exports map resolves only its bare name, to package.json.
/** pnpm's JS entry travels with the CLI; it never depends on the shell's PATH. */
export function resolveBundledPnpmCli(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  const resources = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  const candidates = [
    join(here, '../runtime/pnpm', ENTRY),
    ...(resources ? [join(resources, 'zcc-cli/runtime/pnpm', ENTRY)] : []),
    join(here, '../../packages/cli/dist/runtime/pnpm', ENTRY),
    join(here, '../../../packages/cli/dist/runtime/pnpm', ENTRY)
  ];
  for (const candidate of candidates) if (existsSync(candidate)) return candidate;
  const require = createRequire(import.meta.url);
  return join(dirname(require.resolve('pnpm')), ENTRY);
}

/**
 * Flags every bundled-pnpm invocation shares. `--ignore-workspace` stops pnpm
 * adopting a surrounding workspace, `hoisted` keeps the flat node_modules the
 * callers resolve from, `copy` stops store hard links letting an installed
 * package rewrite files other installs share, and the zero release age keeps
 * resolution equal to the registry metadata the installer already checked.
 */
export const PNPM_ISOLATION_FLAGS = [
  '--ignore-workspace',
  '--ignore-scripts',
  '--config.node-linker=hoisted',
  '--config.minimum-release-age=0',
  '--config.package-import-method=copy'
] as const;

/** Connection settings npm reads from `npm_config_*` that pnpm 11 only reads from `pnpm_config_*`. */
const FORWARDED_NPM_CONFIG = new Set([
  'registry', 'proxy', 'https_proxy', 'http_proxy', 'noproxy', 'no_proxy', 'cafile', 'strict_ssl', 'local_address'
]);

/**
 * The `pnpm_config_*` equivalents of the user's `npm_config_*` connection
 * settings (registry, proxy, TLS). pnpm ignores the npm spelling, so without
 * this an enterprise registry set through the environment is silently lost.
 * An explicit `pnpm_config_*` value wins. Scoped registries and auth tokens
 * keep coming from `.npmrc`, which pnpm reads natively.
 */
export function pnpmConfigEnvFromNpm(env: NodeJS.ProcessEnv): Record<string, string> {
  const mapped: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    const match = /^npm_config_(.+)$/i.exec(key);
    if (!match || value === undefined) continue;
    const name = match[1]!.toLowerCase().replaceAll('-', '_');
    const target = `pnpm_config_${name}`;
    if (FORWARDED_NPM_CONFIG.has(name) && !Object.keys(env).some(other => other.toLowerCase() === target)) mapped[target] = value;
  }
  return mapped;
}
