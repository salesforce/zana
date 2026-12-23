import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const DISABLED_CLAUDE_BINARY = fileURLToPath(new URL('./isolated-cli-bin/claude', import.meta.url));

/**
 * CLI health checks resolve bare harness names (claude, opencode, codex, cursor-agent, agent),
 * independently of app configuration. The guard sits ahead of the inherited CLI directories but
 * behind any directory a spec prepends itself, such as a fake `opencode` or `codex` on PATH.
 */
export function isolatedClaudePath(path: string | undefined, allowLiveClaude = false): string | undefined {
  if (allowLiveClaude) return path;
  const guard = dirname(DISABLED_CLAUDE_BINARY);
  const inherited = process.env.PATH ?? '';
  const current = path ?? '';
  // A spec prepends its own directories to the inherited PATH; keep those first.
  const head = inherited && current.endsWith(inherited) ? current.slice(0, current.length - inherited.length) : '';
  const tail = head ? inherited : current;
  return [head.split(delimiter).filter(Boolean).join(delimiter), guard, tail].filter(Boolean).join(delimiter);
}

/**
 * Isolated homes have no macOS login keychain, so `@salesforce/core` would ask macOS to
 * create one and open a "Keychain Not Found" dialog. The generic keychain keeps the key in
 * the isolated home's `.sfdx/key.json`. A preserved real HOME keeps its real keychain.
 */
export function isolatedKeychainEnv(preserveHome: boolean): Record<string, string> {
  return preserveHome ? {} : { SF_USE_GENERIC_UNIX_KEYCHAIN: 'true' };
}

/**
 * A preserved real HOME also drops a value inherited from the parent shell, or the real
 * home would get a new `.sfdx/key.json` that cannot decrypt its org logins. A spec's own value wins.
 */
export function dropInheritedKeychainEnv(env: Record<string, string>, preserveHome: boolean, explicit: Record<string, string> = {}): void {
  if (preserveHome && explicit.SF_USE_GENERIC_UNIX_KEYCHAIN === undefined) delete env.SF_USE_GENERIC_UNIX_KEYCHAIN;
}

/** Isolated homes have no login keychain. Never discover a real Claude by default. */
export function writeAppConfig(
  home: string,
  initialConfig: Record<string, unknown> = {},
  allowLiveClaude = false,
): void {
  writeIsolatedConfig(join(home, '.zcc'), initialConfig, allowLiveClaude);
}

/** Standalone owner processes use a separate data root. Seed the same isolated
 * fake-provider defaults as launchApp, only after verifying the test install. */
export function writeBotOwnerTestConfig(home: string): void {
  const root = join(home, '.zcc-bot-owner');
  const installation = JSON.parse(readFileSync(join(root, 'installation.json'), 'utf8'));
  if (installation.testOnly !== true) throw new Error('Expected a test-only bot owner.');
  writeIsolatedConfig(join(root, 'data'), { defaultThreadProviderId: 'fake' }, false);
}

function writeIsolatedConfig(dir: string, initialConfig: Record<string, unknown>, allowLiveClaude: boolean): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const configPath = join(dir, 'config.json');
  const exists = existsSync(configPath);
  // Relaunches retain settings changed by the test, including explicit fake CLIs.
  const config: Record<string, unknown> = exists
    ? JSON.parse(readFileSync(configPath, 'utf8'))
    : { walkthroughCompleted: true, setupDismissed: true,
      // Isolated runs quit with live sessions; the quit prompt would block teardown and
      // pop a dialog on the developer's desktop. Specs that test the prompt opt back in.
      confirmQuitOnLiveSessions: false,
      onboarding: {
        version: 2, profileId: 'salesforce-employees', audience: 'general',
        steps: { harness: 'done', workplace: 'skipped', bundle: 'skipped', advanced: 'done' },
        completedAt: '2026-01-01T00:00:00Z'
      },
      // #1214 PR 8: user builds enforce the plugin sandbox; e2e hosts default it off, sandbox specs opt in via initialConfig.
      pluginSandbox: 'off',
      ...initialConfig };
  if (!allowLiveClaude && config.claudeBinary === undefined) {
    config.claudeBinary = DISABLED_CLAUDE_BINARY;
    writeFileSync(configPath, JSON.stringify(config, null, 2));
  } else if (!exists) {
    writeFileSync(configPath, JSON.stringify(config, null, 2));
  }
}
