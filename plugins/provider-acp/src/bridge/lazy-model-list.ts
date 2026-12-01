/**
 * Session-free model listing for background (lazy) refreshes. ACP-native
 * discovery opens a throwaway provider session per probe; agents that ship a
 * cheap list CLI (`discoveryListCommand`) answer a background refresh from it
 * instead and return basic models (id = display name, no reasoning probe).
 */

import { execFile } from "node:child_process";
import type { AvailableModel } from "@zana-ai/zcc-plugin-sdk/provider-bridge";
import type { AcpConfigOption } from "../wire.js";
import { buildModelCatalogFromConfigOptions } from "./model-catalog.js";

export interface LazyModelListCommand {
  command: string;
  args: string[];
}

/** One model id per line; blank lines and lines with whitespace are noise. */
export function parseLazyModelIds(stdout: string): string[] {
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const line of stdout.split("\n")) {
    const id = line.trim();
    if (id.length === 0 || /\s/.test(id) || seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
  }
  return ids;
}

/** Basic rows: id = model = display name, default reasoning, first is default. */
export function buildBasicModels(ids: readonly string[]): AvailableModel[] {
  const option = {
    id: "model",
    type: "select",
    category: "model",
    options: ids.map((value) => ({ value, name: value })),
  } as AcpConfigOption;
  return buildModelCatalogFromConfigOptions(option);
}

/**
 * Run the list CLI and return basic models. Rejects when the command fails,
 * times out, or lists nothing: the caller keeps its previous catalog and must
 * not fall back to a session.
 */
export function loadLazyModels(args: {
  list: LazyModelListCommand;
  cwd: string;
  env: Record<string, string | undefined>;
  timeoutMs: number;
}): Promise<AvailableModel[]> {
  return new Promise((resolve, reject) => {
    execFile(
      args.list.command,
      args.list.args,
      {
        cwd: args.cwd,
        env: args.env as NodeJS.ProcessEnv,
        timeout: args.timeoutMs,
        windowsHide: true,
      },
      (error, stdout) => {
        if (error) {
          reject(
            new Error(
              `lazy model list "${args.list.command}" failed: ${error.message}`,
            ),
          );
          return;
        }
        const models = buildBasicModels(parseLazyModelIds(stdout));
        if (models.length === 0) {
          reject(
            new Error(`lazy model list "${args.list.command}" printed no models`),
          );
          return;
        }
        resolve(models);
      },
    );
  });
}
