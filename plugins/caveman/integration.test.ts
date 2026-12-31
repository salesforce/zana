import { cpSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { expect, it } from 'vitest';
import {
  appendConversationThreadEvent,
  createConversationThread,
  createEnvironment,
  upsertHost,
} from '@zana-ai/zcc-db';
import { attachProductPluginService } from '../../apps/server/src/http/product-plugins.js';
import { startProductServer } from '../../apps/server/src/http/product-server.js';
import { packConversationSessionTooling } from '../../apps/server/src/services/threads/conversation-session-tools.js';
import { rules, usageType } from './model.js';

it('loads the built worker, scopes real session instructions, reads persisted usage and rolls back', async () => {
  const root = mkdtempSync(join(tmpdir(), 'caveman-product-'));
  const bundledRoot = join(root, 'bundled'),
    pluginRoot = join(bundledRoot, 'caveman');
  mkdirSync(pluginRoot, { recursive: true });
  for (const file of ['app.js', 'app.meta.json', 'server.mjs', 'server.meta.json', 'package.json'])
    cpSync(join(import.meta.dirname, file), join(pluginRoot, file));
  const server = await startProductServer({
    dataDir: join(root, 'data'),
    origins: { serverPort: 0, devAppPort: 5173 },
  });
  const { ctx } = server;
  try {
    const path = join(root, 'example');
    mkdirSync(path);
    const project = await ctx.projects.add(path);
    const projectId = project.id;
    const host = upsertHost(ctx.db, { name: 'Caveman test', hostKeyHash: 'caveman-test' });
    const environment = createEnvironment(ctx.db, {
      projectId,
      hostId: host.id,
      path,
      workspaceProvisionType: 'unmanaged',
      status: 'ready',
    });
    const create = (visibility: 'visible' | 'hidden' = 'visible') =>
      createConversationThread(ctx.db, {
        projectId,
        hostId: host.id,
        providerId: 'codex',
        status: 'starting',
        visibility,
        environmentId: environment.id,
      }).id;
    const pack = (threadId: string) => packConversationSessionTooling(ctx, { threadId, projectId });
    const plugins = await attachProductPluginService(ctx, { bundledRoot });
    await plugins.install('builtin:caveman', { enable: true });
    const status = () => plugins.callRpc('caveman', 'project', { op: 'stats', projectId });
    expect(await status()).toMatchObject({ mode: 'off' });
    expect((await pack(create())).instructions ?? '').not.toContain(rules.concise);
    expect(await plugins.runCliCommand('caveman', ['on'], { projectId })).toMatchObject({ exitCode: 0 });
    expect((await pack(create('hidden'))).instructions ?? '').not.toContain(rules.concise);
    const threadId = create();
    expect((await pack(threadId)).instructions).toContain(rules.compact);
    appendConversationThreadEvent(ctx.db, {
      threadId,
      type: usageType,
      payload: {
        event: {
          tokenUsage: {
            total: { inputTokens: 500, cachedInputTokens: 440, outputTokens: 23, reasoningOutputTokens: 6 },
          },
        },
      },
    });
    await plugins.emitToolSettled({
      projectId,
      threadId,
      invocationId: 'command-a',
      providerId: 'codex',
      toolName: 'codex.command',
      state: 'succeeded',
      durationMs: 5,
      outputBytes: 64,
      output: 'private',
    });
    await plugins.emitThreadEvent({ name: 'thread.idle', threadId, projectId, providerId: 'codex' });
    await expect
      .poll(status)
      .toMatchObject({ measured: 1, fresh: 60, output: 23, groups: [{ category: 'commands', bytes: 64 }] });
    await plugins.reload('caveman');
    expect(await status()).toMatchObject({ mode: 'compact', measured: 1 });
    await plugins.disable('caveman');
    expect((await pack(create())).instructions ?? '').not.toContain(rules.concise);
    await plugins.enable('caveman');
    expect(await plugins.runCliCommand('caveman', ['off'], { projectId })).toMatchObject({ exitCode: 0 });
    expect((await pack(create())).instructions ?? '').not.toContain(rules.concise);
    await plugins.remove('caveman');
    expect((await pack(create())).instructions ?? '').not.toContain(rules.concise);
  } finally {
    await server.close();
    rmSync(root, { recursive: true, force: true });
  }
}, 30000);
