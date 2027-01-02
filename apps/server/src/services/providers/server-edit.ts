import { z } from 'zod';
import {
  ProjectEditRequestSchema,
  HostReadProjectTextResultSchema,
  HostHarnessEditResultSchema,
} from '@zana-ai/zcc-contracts/host-rpc';
import type { DynamicTool } from '@zana-ai/zcc-domain/thread-runtime';
import { binding } from './server-machine-tools.js';
import { approvedAction, answer, type ActionScope } from './server-actions.js';
export const editTool: DynamicTool = {
  name: 'project_edit',
  alwaysListed: true,
  description:
    'Request a reviewed text create, replace or unique exact edit. Use the revision of a complete range read, a new operation UUID and a Project-relative path. Large previews are refused.',
  inputSchema: z.toJSONSchema(ProjectEditRequestSchema),
};
const visible = (s: string) => JSON.stringify(s).replace(/ {2,}/g, (v) => '\\u0020'.repeat(v.length));
export async function projectEdit(scope: ActionScope, raw: unknown) {
  const { ctx, thread, pluginId } = scope;
  const allowed = () => ctx.plugins?.getSettings(pluginId)?.values.allowEdits === true;
  const target = binding(ctx, thread),
    parsed = ProjectEditRequestSchema.safeParse(raw);
  if (!target || !parsed.success || !allowed()) return answer({ status: 'unavailable' }, false);
  const input = parsed.data,
    change = input.change;
  const session = ctx.hostHub.getSession(target.hostId);
  const current = () => {
    const live = binding(ctx, thread);
    return (
      !!session &&
      scope.current() &&
      allowed() &&
      live?.root === target.root &&
      live.hostId === target.hostId &&
      ctx.hostHub.getSession(target.hostId) === session
    );
  };
  if (!current()) return answer({ status: 'offline' }, false);
  const lines = [target.hostId, target.root, input.path];
  if (change.operation === 'edit') lines.push('- ' + visible(change.before), '+ ' + visible(change.after));
  else {
    if (change.operation === 'replace') {
      const prior = HostReadProjectTextResultSchema.parse(
        await ctx.hostHub.callHostOnlineRpc({
          hostId: target.hostId,
          timeoutMs: 5000,
          command: {
            type: 'host.read_project_text',
            root: target.root,
            relPath: input.path,
            range: { offset: 0 },
          },
        }),
      );
      if (!prior.range?.complete || prior.range.revision !== change.revision)
        return answer({ status: 'conflict' }, false);
      lines.push('- ' + visible(prior.content));
    }
    lines.push('+ ' + visible(change.content));
  }
  const details = lines.flatMap((line) => line.match(/.{1,180}/gu) ?? []);
  if (details.length > 8 || details.some((line) => line.length > 240))
    return answer({ status: 'preview too large, submit a smaller exact edit' }, false);
  return approvedAction(
    { ...scope, current },
    {
      operationId: input.operationId,
      input,
      action: editTool.name,
      target: thread.projectId,
      targetLabel: thread.projectId,
      subject: change.operation + ' · ' + input.path.slice(0, 165),
      details,
      revision: () => target,
      apply: async () => {
        const result = HostHarnessEditResultSchema.parse(
          await ctx.hostHub.callHostOnlineRpc({
            hostId: target.hostId,
            timeoutMs: 10000,
            command: { type: 'host.harness_edit', root: target.root, request: input },
          }),
        );
        return { revision: result.revision };
      },
    },
  );
}
