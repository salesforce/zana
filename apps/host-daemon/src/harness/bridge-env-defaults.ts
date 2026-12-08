/**
 * Host-configured defaults for a provider bridge's declared env passthrough.
 *
 * A bridge declares the host variables it reads (`env.passthrough`); some of
 * them name the native CLI it drives. Settings holds that CLI's configured
 * binary for PTY launches, so a Modern thread must see the same binary when
 * the variable itself is unset. Keyed by variable name, never by provider id.
 *
 * Precedence mirrors the PTY launch (`harnesses.byId.<id>.binary` over the
 * legacy `<id>Binary` field). An explicit host variable wins: the runtime only
 * applies a default for a name the host env leaves unset, and an entry is
 * skipped while a variable that overrides it (`shadowedBy`) is set. Only an
 * absolute path is mapped; a bare command name stays a PATH lookup, which the
 * bridge already does itself.
 */
import { isAbsolute } from 'node:path';
import type { AppConfig } from '@zana-ai/zcc-domain/product';

interface ConfiguredBinaryEnv {
  /** Host variables the bridge reads ahead of this one. */
  shadowedBy: readonly string[];
  binary(config: AppConfig): string | undefined;
}

const CONFIGURED_BINARY_ENV: Readonly<Record<string, ConfiguredBinaryEnv>> = {
  ZCC_CLAUDE_CODE_EXECUTABLE: {
    shadowedBy: ['BB_CLAUDE_CODE_EXECUTABLE'],
    binary: (config) => config.harnesses?.byId?.claude?.binary || config.claudeBinary
  }
};

export function bridgeEnvPassthroughDefaults(
  config: AppConfig,
  envPassthrough: readonly string[] | undefined,
  hostEnv: NodeJS.ProcessEnv = process.env
): Record<string, string> | undefined {
  const defaults: Record<string, string> = {};
  for (const name of envPassthrough ?? []) {
    if (!Object.hasOwn(CONFIGURED_BINARY_ENV, name)) continue;
    const entry = CONFIGURED_BINARY_ENV[name]!;
    if (entry.shadowedBy.some((shadow) => hostEnv[shadow]?.trim())) continue;
    const binary = entry.binary(config)?.trim();
    if (!binary || !isAbsolute(binary) || /[\0\r\n]/u.test(binary)) continue;
    defaults[name] = binary;
  }
  return Object.keys(defaults).length > 0 ? defaults : undefined;
}
