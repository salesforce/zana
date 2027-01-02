import { experimental_compareVersions as compareVersions } from "@zana-ai/zcc-plugin-sdk/provider-bridge";
import { z } from "zod";
import { parseModelsResponse } from "../models.js";
import type { CodexAppServerConnection } from "./app-server-connection.js";

const toolSearchProvider = z.object({
  config: z.object({
    model_provider: z.enum(["openai", "zcc-account-pool"]).nullish(),
    model: z.string().min(1).nullish(),
  }),
});

const DISCOVERY_TIMEOUT_MS = 2_000;

// Some releases accept a namespace but never expose it to the model.
export async function supportsToolDiscovery(
  connection: CodexAppServerConnection,
  initializeResult: unknown,
  cwd: string,
  selectedModel: string | undefined,
): Promise<boolean> {
  const agent = z.object({ userAgent: z.string() }).safeParse(initializeResult);
  if (!agent.success) return false;
  const version = /^[^/\s]+\/(\d+\.\d+\.\d+(?:-[\w.-]+)?)(?:\s|$)/u.exec(agent.data.userAgent)?.[1];
  if (!version || compareVersions(version, "0.167.0") < 0) return false;
  try {
    // Both RPCs start together and each connection request removes its own
    // pending entry on timeout. Late replies cannot change this session.
    const [{ config }, catalog] = await Promise.all([
      connection.request({
        method: "config/read",
        params: { cwd, includeLayers: false },
        resultSchema: toolSearchProvider,
        timeoutMs: DISCOVERY_TIMEOUT_MS,
      }),
      connection.request({
        method: "model/list",
        params: {},
        resultSchema: z.unknown(),
        timeoutMs: DISCOVERY_TIMEOUT_MS,
      }),
    ]);
    const models = parseModelsResponse(catalog);
    const model = selectedModel ?? config.model ?? models.find((item) => item.isDefault)?.model;
    return models.some((item) => item.model === model);
  } catch {
    return false;
  }
}
