import type { CodexPromptClient } from '@zana-ai/zcc-llm';
import type { RuntimeSupervisor } from './runtime/runtime-supervisor.js';

/** Desktop main reaches the Codex login through the product server, which owns the host connection. */
export function createDesktopCodexClient(
  runtime: () => Pick<RuntimeSupervisor, 'llmCodex'> | null | undefined
): CodexPromptClient {
  const connected = () => {
    const current = runtime();
    if (!current) throw new Error('Codex is unavailable while Zana is starting');
    return current;
  };
  return {
    async complete(request) {
      const result = await connected().llmCodex({ action: 'complete', ...request });
      if (result.action !== 'complete') throw new Error('Codex returned an invalid response');
      return result.text;
    },
    async status() {
      try {
        const result = await connected().llmCodex({ action: 'status' });
        if (result.action !== 'status') return { available: false, reason: 'host-offline' };
        return { available: result.available, ...(result.reason ? { reason: result.reason } : {}) };
      } catch (error) {
        console.warn(`[llm] codex status check failed: ${error instanceof Error ? error.message : String(error)}`);
        return { available: false, reason: 'host-offline' };
      }
    }
  };
}
