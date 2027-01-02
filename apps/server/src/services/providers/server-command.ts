import { z } from 'zod';
import {
  HostHarnessCommandResultSchema,
  ReviewedCommandInputSchema,
} from '@zana-ai/zcc-contracts/host-rpc';
import type { DynamicTool } from '@zana-ai/zcc-domain/thread-runtime';
import { approvedAction, answer, type ActionScope } from './server-actions.js';
import { binding } from './server-machine-tools.js';

const request = z.union([
  ReviewedCommandInputSchema,
  z.strictObject({ control: z.literal('status'), operationId: z.uuid() }),
]);
export const commandTool: DynamicTool = {
  name: 'project_command',
  alwaysListed: true,
  description:
    'Request one reviewed shell command on this Project machine. Use a UUID operationId. Inspect an interrupted operation with control status and the same ID. Use a single line of visible text. Repeated spaces are preserved.',
  inputSchema: z.toJSONSchema(request),
};
// Approval text is whitespace-normalized. Quote each chunk independently
// and escape repeated spaces so the reviewed text is reversible and never
// splits a Unicode code point. Only the original string goes to the shell.
function commandPreview(command: string) {
  const lines: string[] = [];
  let line = '';
  let offset = 0;
  for (const char of command) {
    const repeated = char === ' ' && (command[offset - 1] === ' ' || command[offset + 1] === ' ');
    const text = repeated ? '\\u0020' : JSON.stringify(char).slice(1, -1);
    offset += char.length;
    if (line.length + text.length > 238) {
      lines.push('"' + line + '"');
      line = '';
    }
    line += text;
  }
  lines.push('"' + line + '"');
  return lines;
}

export async function projectCommand(scope: ActionScope, raw: unknown) {
  const { thread, ctx, signal, pluginId } = scope;
  const check = () =>
    ctx.plugins?.getSettings(pluginId)?.values.allowCommands === true && binding(ctx, thread);
  const route = check();
  const parsed = request.safeParse(raw);
  if (!route || !parsed.success || signal.aborted) return answer({ status: 'unavailable' }, false);
  const session = ctx.hostHub.getSession(route.hostId);
  if (!session) return answer({ status: 'offline' }, false);
  const input = parsed.data;
  const live = () => {
    const now = check();
    return (
      !!now &&
      now.root === route.root &&
      now.hostId === route.hostId &&
      session === ctx.hostHub.getSession(route.hostId)
    );
  };
  const rpc = (
    req: z.infer<typeof ReviewedCommandInputSchema> | { control: 'stop' | 'status'; operationId: string },
  ) =>
    ctx.hostHub.callHostOnlineRpc({
      hostId: route.hostId,
      timeoutMs: 'control' in req ? 5000 : (req.timeoutMs ?? 30000) + 6000,
      command: { type: 'host.harness_command', issuedAt: Date.now(), threadId: thread.id, root: route.root, request: req },
    });
  if ('control' in input) {
    const result = HostHarnessCommandResultSchema.parse(await rpc(input));
    return live() ? answer(result) : answer({ status: 'unavailable' }, false);
  }
  const details = [
    'Machine ' + route.hostId,
    'Directory ' + route.root + (input.cwd ? '/' + input.cwd : ''),
    'Runs with your user permissions. The process can access files and the network.',
    ...commandPreview(input.command),
  ];
  if (details.length > 8 || details.some((d) => d.length > 240)) return answer({ status: 'approval-too-large' }, false);
  let output: unknown;
  const receipt = await approvedAction(
    { ...scope, current: () => scope.current() && live() },
    {
      operationId: input.operationId,
      action: commandTool.name,
      target: thread.projectId,
      targetLabel: thread.projectId,
      subject: 'Run this command for up to ' + (input.timeoutMs ?? 30000) + ' ms? Read quoted lines together. Each \\u0020 represents a space.',
      details,
      input,
      revision: () => route,
      apply: async () => {
        const cancel = () => void rpc({ control: 'stop', operationId: input.operationId }).catch(() => {});
        signal.addEventListener('abort', cancel, { once: true });
        try {
          signal.throwIfAborted();
          const result = HostHarnessCommandResultSchema.parse(await rpc(input));
          if (
            !live() ||
            result.state === 'unknown' ||
            result.state === 'running' ||
            result.state === 'missing'
          )
            throw Error();
          output = { operationId: input.operationId, ...result };
          return { id: input.operationId, revision: result.state };
        } finally {
          signal.removeEventListener('abort', cancel);
        }
      },
    },
  );
  return output && receipt.success ? answer(output) : receipt;
}
