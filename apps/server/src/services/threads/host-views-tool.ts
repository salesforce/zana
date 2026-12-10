import { z } from 'zod';
import { viewCommandInputSchema } from '@zana-ai/zcc-domain';
import type { DynamicTool, ToolCallResponse } from '@zana-ai/zcc-domain/thread-runtime';
import type { ProductHttpContext } from '../../http/product-context.js';
import { runViewOperation } from '../../http/product-views.js';
import { pluginToolResultToResponse } from '../../plugins/plugin-agent-tools.js';

export const VIEWS_TOOL_NAME = 'views';
export const HOST_VIEWS_INSTRUCTION =
  'Use `views` to inspect and manage the user’s Zana Views when asked. List first to find exact IDs. Read a View before editing its layout, and use its revision. Obtain explicit confirmation before deleting a personal View.';
export const HOST_VIEWS_TOOL: DynamicTool = {
  name: VIEWS_TOOL_NAME,
  description: 'List or inspect Zana Views, change a layout, duplicate, show or hide in the switcher, set the startup View, or delete a personal View after explicit confirmation. Changes apply to the owner’s shared View settings.',
  inputSchema: z.toJSONSchema(viewCommandInputSchema) as DynamicTool['inputSchema'],
  presentation: { label: { pending: 'Managing Views', completed: 'Managed Views' }, icon: { glyph: 'LayoutGrid' } },
};

export async function invokeHostViewsTool(ctx: ProductHttpContext, input: unknown): Promise<ToolCallResponse> {
  try {
    return pluginToolResultToResponse(VIEWS_TOOL_NAME, await runViewOperation(ctx, input));
  } catch (error) {
    return pluginToolResultToResponse(VIEWS_TOOL_NAME, { ok: false, error: error instanceof Error ? error.message : 'View operation failed.' });
  }
}
