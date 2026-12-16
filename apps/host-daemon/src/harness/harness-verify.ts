/**
 * Verification is declared beside each harness registration. This runner only
 * executes the common bounded version probe and projects renderer-safe rows.
 */

import { runProviderCliCommand } from '../provider-cli-health.js';
import type { AppConfig, HarnessFamily, HarnessVerifyResult } from '@zana-ai/zcc-domain/product';
import { nodePrefixBinDirs } from '../env.js';
import { resolveHarnessCommand, verificationSearchPath } from './harness-command.js';
import { HARNESS_REGISTRATIONS } from './registry.js';
import {
  UNVERSIONED_HARNESS,
  comparableCliVersion,
  engineTaggedVersion,
  resolveProbedHarnessVersion,
  type HarnessEngine
} from './version-floor.js';

export { resolveHarnessCommand, verificationSearchPath, type ResolveHarnessCommandOptions } from './harness-command.js';

export {
  UNVERSIONED_HARNESS,
  comparableCliVersion,
  harnessPackageVersion,
  normalizeHarnessVersion,
  resolveProbedHarnessVersion,
  versionFloorDecision
} from './version-floor.js';

function runVersion(
  cmd: string,
  args: readonly string[],
  searchPath: string,
  // Settings probes all installed harnesses concurrently. Leave enough headroom
  // for real CLI startup while the app or test suite is under CPU contention.
  timeoutMs = 20_000
): Promise<{ ok: boolean; out: string }> {
  return runProviderCliCommand({ command: cmd, args, timeoutMs }, { ...process.env, PATH: searchPath })
    .then((result) => ({
      ok: result.errorMessage === null && result.exitCode === 0,
      out: result.stdout.trim() || result.stderr.trim()
    }));
}

/**
 * Structured launch preflight needs a version string. Prefer the parsed
 * semver; if the probe succeeded but the banner is non-numeric, still treat
 * the harness as present so CLI Agents are not blocked while threads work.
 */
export function verifiableHarnessVersion(
  row: Pick<HarnessVerifyResult, 'installed' | 'normalizedVersion' | 'version'> & { engine?: HarnessEngine } | undefined
): string | undefined {
  if (!row?.installed) return undefined;
  const version = comparableCliVersion(row.normalizedVersion)
    ?? comparableCliVersion(row.version)
    ?? UNVERSIONED_HARNESS;
  // Keep the real number and name the engine, so each evidence floor is judged against that engine's own reviews.
  return row.engine ? engineTaggedVersion(row.engine, version) : version;
}

/**
 * Launch preflight only needs the selected family. Probe that one CLI instead
 * of waiting on every registered `--version` (the Settings roster API).
 */
export async function installedHarnessVersion(
  config: AppConfig,
  adapterId: string
): Promise<string | undefined> {
  return verifiableHarnessVersion(await probeHarness(config, adapterId));
}

/** Share one in-flight/completed lookup per adapter for a single launch. */
export function memoizeInstalledVersion(
  lookup: (adapterId: string) => Promise<string | undefined>
): (adapterId: string) => Promise<string | undefined> {
  const pending = new Map<string, Promise<string | undefined>>();
  return (adapterId) => {
    const existing = pending.get(adapterId);
    if (existing) return existing;
    const next = lookup(adapterId);
    pending.set(adapterId, next);
    return next;
  };
}

/**
 * Presence is enough to activate a harness, matching BB's installed-ACP-agent
 * rule: a found CLI is usable unless the operator explicitly hid it. Unset
 * config + installed ⇒ on. Explicit `false` stays off. Explicit `true` keeps
 * the enabled-but-missing Settings state.
 */
export function harnessEnabledFromProbe(input: {
  alwaysEnabled?: boolean;
  configEnabled?: boolean;
  installed: boolean;
}): boolean {
  if (input.alwaysEnabled === true) return true;
  if (input.configEnabled === false) return false;
  if (input.configEnabled === true) return true;
  return input.installed;
}

/** A roster row; `engine` names the product behind a binary that is not its family's own. */
type ProbedHarness = HarnessVerifyResult;

async function probeHarnessRegistration(
  registration: (typeof HARNESS_REGISTRATIONS)[number],
  config: AppConfig,
  searchPath: string
): Promise<ProbedHarness> {
  const verification = registration.verification!;
  const profile = registration.defaultProfileId ?? registration.profiles[0]!.id;
  const { command: launchCommand } = registration.implementation.resolveLaunch(profile, config, false);
  const command = resolveHarnessCommand(launchCommand, searchPath);
  const probe = await runVersion(command, verification.versionArgs, searchPath);
  const configEnabled = verification.enabledConfigKey !== undefined
    ? config[verification.enabledConfigKey as keyof AppConfig] as boolean | undefined
    : undefined;
  const enabled = harnessEnabledFromProbe({
    alwaysEnabled: verification.alwaysEnabled,
    configEnabled,
    installed: probe.ok
  });
  const normalizedVersion = probe.ok
    ? resolveProbedHarnessVersion(probe.out, command, nodePrefixBinDirs())
    : undefined;
  const engine = probe.ok ? registration.probeEngine?.(probe.out) : undefined;
  return {
    ...(engine ? { engine } : {}),
    family: registration.id as HarnessFamily,
    label: registration.label,
    binary: command,
    enabled,
    alwaysEnabled: verification.alwaysEnabled === true,
    installed: probe.ok,
    version: normalizedVersion,
    normalizedVersion,
    installHint: verification.installHint
  };
}

async function probeHarness(
  config: AppConfig,
  adapterId: string
): Promise<ProbedHarness | undefined> {
  const registration = HARNESS_REGISTRATIONS.find(
    (candidate) => candidate.id === adapterId && candidate.verification !== undefined
  );
  if (!registration) return undefined;
  return probeHarnessRegistration(registration, config, verificationSearchPath());
}

/** Verify every registered binary harness against its registration metadata. */
export async function verifyHarnesses(config: AppConfig): Promise<HarnessVerifyResult[]> {
  const searchPath = verificationSearchPath();
  const registrations = HARNESS_REGISTRATIONS.filter((registration) => registration.verification !== undefined);
  const probed = await Promise.all(
    registrations.map((registration) => probeHarnessRegistration(registration, config, searchPath))
  );
  return probed;
}
