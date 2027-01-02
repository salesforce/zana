import type { CodeModeTool } from '@zana-ai/zcc-plugin-sdk/code-mode';
import { z } from 'zod';

const input = z.strictObject({
  method: z.string().min(1).max(64),
  args: z.union([z.string().max(96), z.record(z.string(), z.unknown())]).optional(),
});

/** This is a façade over an explicitly offered server capability. No access to a plugin SDK object. */
export function sdkTools(catalog: readonly CodeModeTool[]): CodeModeTool[] {
  if (!catalog.some((t) => t.name === 'project_overview' && t.namespace === 'project')) return [];
  return [
    {
      name: 'zana',
      namespace: 'project',
      description:
        "Read the current project's Zana SDK. Try {method:'help'}, {method:'help',args:'threads.list'} or {method:'self'}.",
      inputSchema: z.toJSONSchema(input),
    },
  ];
}

export function callSdk(
  name: string,
  args: Record<string, unknown>,
  invoke: (name: string, args: Record<string, unknown>) => Promise<unknown>,
) {
  if (name !== 'zana') throw new Error('Unknown SDK tool');
  return invoke('project_overview', input.parse(args));
}
