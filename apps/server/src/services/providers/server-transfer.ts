import { createHash, randomUUID } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import { z } from 'zod';
import { HostHarnessTransferResultSchema, TransferPathSchema } from '@zana-ai/zcc-contracts/host-rpc';
import type { DynamicTool } from '@zana-ai/zcc-domain/thread-runtime';
import { answer, approvedAction, type ActionScope } from './server-actions.js';
import { binding } from './server-machine-tools.js';
import { readUpload, uploadName } from '../threads/server-image-input.js';

const input = z.union([
  z.strictObject({ action: z.literal('list') }),
  z.strictObject({
    action: z.literal('save'),
    operationId: z.uuid(),
    id: z.string().length(64),
    path: TransferPathSchema,
  }),
]);
export const transferTool: DynamicTool = {
  name: 'project_attachment',
  alwaysListed: true,
  description:
    'List recent uploads attached to this thread or request a reviewed save to a new Project file. Saving does not parse or execute the attachment.',
  inputSchema: z.toJSONSchema(input),
};
const digest = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
export const imageTool: DynamicTool = {
  name: 'project_image',
  programNamespace: 'media',
  alwaysListed: true,
  description:
    'List or view a recent image uploaded to this thread. Pass its id to view. Only direct and foreground-only scripts with yield_after_ms null can view pictures.',
  inputSchema: z.toJSONSchema(z.strictObject({ id: z.string().length(64).optional() })),
};
export async function transfer(scope: ActionScope, raw: unknown) {
  const { ctx, thread, signal } = scope;
  const can = () => ctx.plugins?.getSettings(scope.pluginId)?.values.allowTransfers === true;
  const parse = input.safeParse(raw);
  if (!parse.success || !can() || signal.aborted) return answer({ status: 'unavailable' }, false);
  const args = parse.data;
  const list = () => uploads(scope);
  if (args.action === 'list') return answer({ attachments: list() });
  const ref = list().find((item) => item.id === args.id);
  const route = binding(ctx, thread);
  if (!ref || !route) return answer({ status: 'unavailable' }, false);
  const session = ctx.hostHub.getSession(route.hostId);
  const current = () => {
    const latest = binding(ctx, thread);
    return (
      !!session &&
      can() &&
      scope.current() &&
      !signal.aborted &&
      latest?.root === route.root &&
      latest.hostId === route.hostId &&
      ctx.hostHub.getSession(route.hostId) === session
    );
  };
  if (!current()) return answer({ status: 'offline' }, false);
  const load = async () =>
    readUpload(await realpath(ctx.dataDir), thread.projectId, ref.name, 4194304, true);
  const initial = await load();
  const sha256 = digest(initial),
    bytes = initial.length;
  const details = [ref.name, route.hostId, route.root, args.path, bytes + ' bytes'];
  if (details.some((d) => d.length > 240)) return answer({ status: 'unavailable' }, false);
  return approvedAction(
    { ...scope, current },
    {
      action: transferTool.name,
      operationId: args.operationId,
      input: args,
      target: thread.projectId,
      targetLabel: thread.projectId,
      subject: 'Save attachment to a new file',
      details,
      revision: () => [route, sha256],
      apply: async () => {
        const data = await load();
        if (!list().some((r) => r.id === args.id) || digest(data) !== sha256) throw Error();
        const transferId = randomUUID();
        const send = async (operation: 'append' | 'commit' | 'cancel', offset: number, chunk = '') =>
          HostHarnessTransferResultSchema.parse(
            await ctx.hostHub.callHostOnlineRpc({
              hostId: route.hostId,
              timeoutMs: 8000,
              command: {
                type: 'host.harness_transfer',
                root: route.root,
                transferId,
                operation,
                offset,
                chunk,
                path: args.path,
                sha256,
                bytes,
              },
            }),
          );
        try {
          for (let offset = 0; offset < bytes || offset === 0; offset += 65536) {
            if (!current()) throw Error();
            const block = data.subarray(offset, offset + 65536);
            const progress = await send('append', offset, block.toString('base64'));
            if (progress.complete || progress.bytes !== offset + block.length) throw Error();
          }
          if (!current()) throw Error();
          const receipt = await send('commit', bytes);
          if (!receipt.complete || receipt.bytes !== bytes) throw Error();
          return { id: args.id, revision: sha256, bytes, path: args.path };
        } catch {
          await send('cancel', 0).catch(() => {});
          throw Error('Transfer not confirmed');
        }
      },
    },
  );
}

function uploads({ ctx, thread }: ActionScope) {
  const rows = ctx.db.sqlite
    .prepare(
      `WITH recent AS (SELECT payload FROM thread_events WHERE thread_id=? AND type='client/turn/requested' ORDER BY sequence DESC LIMIT 30)
   SELECT DISTINCT json_extract(p.value,'$.path') AS name FROM recent r, json_each(r.payload,'$.input') p WHERE json_extract(p.value,'$.type') IN ('localImage','localFile')
   AND json_extract(p.value,'$.hostId') IS NULL AND coalesce(json_extract(p.value,'$.sourceProjectId'),?)=? LIMIT 24`,
    )
    .all(thread.id, thread.projectId, thread.projectId) as { name: string }[];
  return rows
    .filter((r) => typeof r.name === 'string' && uploadName.test(r.name) && r.name.length <= 255)
    .map(({ name }) => ({ name, id: digest(JSON.stringify([thread.id, thread.projectId, name])) }));
}

export async function showImage(scope: ActionScope, input: unknown) {
  const { ctx, thread, signal } = scope;
  const { prepareImage, saveDerivative } = await import('../threads/server-image-derivative.js');
  const enabled = () =>
    scope.current() &&
    !signal.aborted &&
    ctx.plugins?.getSettings(scope.pluginId)?.values.allowImageInput === true;
  try {
    if (!enabled()) throw Error();
    const { id } = z.strictObject({ id: z.string().length(64).optional() }).parse(input);
    const refs = uploads(scope).filter((r) => /\.(png|jpe?g|webp)$/i.test(r.name));
    if (!id) return answer({ images: refs });
    const ref = refs.find((r) => r.id === id);
    if (!ref) throw Error();
    const root = await realpath(ctx.dataDir);
    const image = await prepareImage(
      await readUpload(root, thread.projectId, ref.name, 12 * 1024 * 1024),
      1024 * 1024,
      signal,
    );
    const path = await saveDerivative(root, thread.projectId, image);
    if (!enabled() || !uploads(scope).some((r) => r.id === id)) throw Error();
    return {
      success: true,
      contentItems: [
        {
          type: 'inputText' as const,
          text: JSON.stringify({ path, width: image.width, height: image.height, resized: image.resized }),
        },
        {
          type: 'inputImage' as const,
          imageUrl: 'data:image/' + image.format + ';base64,' + image.bytes.toString('base64'),
        },
      ],
    };
  } catch {
    return answer({ status: 'Image unavailable' }, false);
  }
}
