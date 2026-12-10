import { type AvailableModel } from "@zana-ai/zcc-plugin-sdk/provider-bridge";
import { buildClaudeCodeModels } from "../model-list.js";
import { withInitializedClaude } from "./initialization-probe.js";
import { translateMissingClaudeCliCatalogError } from "./missing-cli-error.js";

const MODEL_PROBE_TIMEOUT_MS = 30_000;

/** The model catalog from an initialize-only `claude` run; no turn, nothing persisted. */
export async function listClaudeCodeBridgeModels(
  env: NodeJS.ProcessEnv = process.env,
): Promise<{
  models: AvailableModel[];
  selectedOnlyModels: AvailableModel[];
}> {
  try {
    return await withInitializedClaude(
      async (_session, initialization) => {
        const catalog = buildClaudeCodeModels(initialization.models);
        if (catalog.models.length === 0) {
          throw new Error("Claude Code returned an empty model catalog");
        }
        return catalog;
      },
      { env, timeoutMs: MODEL_PROBE_TIMEOUT_MS },
    );
  } catch (error) {
    throw translateMissingClaudeCliCatalogError(error);
  }
}

interface ClaudeCodeBridgeModelListMemoOptions {
  list?: () => ReturnType<typeof listClaudeCodeBridgeModels>;
  now?: () => number;
  ttlMs: number;
}

export function createClaudeCodeBridgeModelListMemo({
  list = listClaudeCodeBridgeModels,
  now = Date.now,
  ttlMs,
}: ClaudeCodeBridgeModelListMemoOptions): () => ReturnType<
  typeof listClaudeCodeBridgeModels
> {
  type Catalog = Awaited<ReturnType<typeof listClaudeCodeBridgeModels>>;
  let settled: { catalog: Catalog; expiresAt: number } | null = null;
  let pending: Promise<Catalog> | null = null;
  return () => {
    if (settled !== null && settled.expiresAt > now()) {
      return Promise.resolve(settled.catalog);
    }
    settled = null;
    if (pending !== null) {
      return pending;
    }
    const probe = list()
      .then((catalog) => {
        settled = { catalog, expiresAt: now() + ttlMs };
        return catalog;
      })
      .finally(() => {
        if (pending === probe) {
          pending = null;
        }
      });
    pending = probe;
    return probe;
  };
}
