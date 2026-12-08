import { createHash } from "node:crypto";
import type { AgentRuntimeBridgeLaunch } from "./types.js";

type StableJsonValue =
  | string
  | number
  | boolean
  | null
  | StableJsonValue[]
  | { [key: string]: StableJsonValue };

function toStableJsonValue(value: unknown): StableJsonValue {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  ) {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => toStableJsonValue(item));
  }
  if (typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .filter((entry) => entry[1] !== undefined)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, entryValue]) => [key, toStableJsonValue(entryValue)]),
    );
  }
  throw new Error(`Cannot fingerprint value of type ${typeof value}.`);
}

function fingerprintStableJson(value: unknown): string {
  return createHash("sha256")
    .update(JSON.stringify(toStableJsonValue(value)))
    .digest("hex")
    .slice(0, 16);
}

/**
 * Process-key part for a bridge launch: which binary the adapter spawns, plus
 * the declaration facts it is built from (capabilities and provider-owned
 * launch statics). Bundled sources are keyed by id so they do not collide
 * with artifact digests.
 */
export function bridgeLaunchProcessKey(
  bridgeLaunch: AgentRuntimeBridgeLaunch,
): string {
  const source =
    bridgeLaunch.source.kind === "artifact"
      ? bridgeLaunch.source.digest.slice(0, 16)
      : `bundled:${bridgeLaunch.source.id}`;
  return `${source}.${fingerprintStableJson({
    capabilities: bridgeLaunch.capabilities,
    providerOptions: bridgeLaunch.providerOptions,
    envPassthrough: [...(bridgeLaunch.envPassthrough ?? [])].sort(),
    ...(bridgeLaunch.envPassthroughDefaults && Object.keys(bridgeLaunch.envPassthroughDefaults).length > 0
      ? { envPassthroughDefaults: bridgeLaunch.envPassthroughDefaults }
      : {}),
    ...(bridgeLaunch.environmentRevision ? { environmentRevision: bridgeLaunch.environmentRevision } : {}),
  })}`;
}
