import { mkdtempSync, rmSync, readFileSync, writeFileSync, cpSync, symlinkSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  getConversationThread,
  listConversationThreadEventsWindow,
  openDatabase,
  SERVER_PLACEMENT_HOST_ID,
} from '@zana-ai/zcc-db';
import { buildPluginHost } from '@zana-ai/zcc-plugin-build';
import type { ProductHttpContext } from '../../http/product-context.js';
import { PluginHostArtifactRegistry } from '../../plugins/plugin-host-artifact-registry.js';
import { createConversationFromRequest } from '../threads/conversation-create.js';
import { sendConversationTurn, stopConversation } from '../threads/conversation-lifecycle.js';
import { bridgeLaunchForProvider, registerThreadProvider } from '../threads/thread-provider-catalog.js';
import { disposeServerProvider, serverThreads } from './server-threads.js';

const pluginRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../../plugins/zana-harness');
const providerId = 'test-durable',
  pluginId = 'server-fixture';
const fixture = `
import {createModels} from '@earendil-works/pi-ai/models';
import {fauxProvider,fauxAssistantMessage,fauxToolCall} from '@earendil-works/pi-ai/providers/faux';
export function createAgentModels(){
  const model={provider:'fixture',modelId:'test'};
  const p=fauxProvider({provider:model.provider,api:'fixture-wire',models:[{id:'test',contextWindow:128000}]});
  const models=createModels();models.setProvider(p.provider);
  const respond=ctx=>{
    const text=JSON.stringify(ctx.messages);
    if(text.includes('followup'))return fauxAssistantMessage(text.includes('first answer')?'second answer':'missing history');
    if(text.includes('fixture-ok'))return fauxAssistantMessage('first answer');
    if(text.includes('Tool failed')||text.includes('Read failed'))return fauxAssistantMessage('read denied');
    return fauxAssistantMessage([fauxToolCall('zana_program',{code:"return (await tools.sample_read({})).message"},{id:'tool-1'})],{stopReason:'toolUse'});
  };
  p.setResponses([respond,respond,()=>fauxAssistantMessage('read denied')]);
  return {models,settingsFor:()=>({model,thinkingLevel:'off'}),health:()=>({available:true}),redact:s=>s,contextWindowOf:()=>128000,
    listCatalog:()=>({models:[{id:'fixture/test',model:'fixture/test',displayName:'Fixture',description:'local',isDefault:true,supportedReasoningEfforts:[{reasoningEffort:'none',description:'No thinking'}],defaultReasoningEffort:'none'}],selectedOnlyModels:[]})};
}
`;
let dir: string;
let ctx: ProductHttpContext;
let unregister: () => void;
const host = vi.fn(() => {
  throw Error('Must never need a machine');
});
const decide = vi.fn(async () => ({ action: 'allow' }));
const invoke = vi.fn(async () => ({
  success: true,
  contentItems: [
    { type: 'inputText', text: JSON.stringify({ message: 'fixture-ok', unused: 'private-row' }) },
  ],
}));
const start = () => createConversationFromRequest(ctx, { projectId: 'p', providerId, input: ['check'] });
function events(id: string) {
  return listConversationThreadEventsWindow(ctx.db, id, { limit: 80 });
}

beforeEach(async () => {
  vi.clearAllMocks();
  dir = mkdtempSync(join(tmpdir(), 'zana-harness-server-'));
  const buildRoot = join(dir, 'provider');
  cpSync(join(pluginRoot, 'src'), join(buildRoot, 'src'), { recursive: true });
  cpSync(join(pluginRoot, 'package.json'), join(buildRoot, 'package.json'));
  writeFileSync(join(buildRoot, 'src/models.ts'), fixture);
  symlinkSync(join(pluginRoot, 'node_modules'), join(buildRoot, 'node_modules'), 'junction');
  const built = await buildPluginHost(buildRoot, 'test');
  unlinkSync(join(buildRoot, 'node_modules'));
  const artifacts = new PluginHostArtifactRegistry();
  artifacts.set(pluginId, {
    path: built.jsPath,
    digest: built.artifactDigest,
    byteLength: readFileSync(built.jsPath).length,
    generation: 'one',
  });
  const db = openDatabase(join(dir, 'db.sqlite'));
  unregister = registerThreadProvider(
    pluginId,
    {
      id: providerId,
      displayName: 'Durable fixture',
      capabilities: {
        supportsServiceTier: false,
        fork: 'none',
        supportsManualCompaction: true,
        supportsThreadArchive: false,
        supportsThreadRename: false,
        permissionModes: ['accept-edits'],
        reasoningLevels: ['none'],
      },
    },
    undefined,
    undefined,
    { id: providerId, environment: [] },
  ).unregister;
  const project = { id: 'p', name: 'No machine', path: '', remote: { host: 'offline', user: 'nobody' } };
  ctx = {
    db,
    dataDir: dir,
    pluginHostArtifacts: artifacts,
    toProjects: () => [project],
    projects: { list: () => [project] },
    config: { getConfig: () => ({ customModels: [] }) },
    hub: { emit: vi.fn() },
    plugins: {
      admitDispatch: async () => ({ action: 'proceed' }),
      emitThreadEvent: vi.fn(async () => {}),
      decideToolPolicy: decide,
      invokeAgentTool: invoke,
      sessionTools: async () => ({
        tools: [
          {
            name: 'sample_read',
            description: 'Read the fixture',
            inputSchema: { type: 'object' },
            programNamespace: 'samples',
          },
        ],
      }),
    },
    pendingInteractions: {
      interruptPendingInteractionsForThreadIds: vi.fn(),
      hasPendingThreadInteraction: () => false,
    },
    hostHub: {
      ensureHostSessionReady: host,
      resolveHostId: host,
      callHostOnlineRpc: host,
      connectedHostIds: host,
    },
  } as unknown as ProductHttpContext;
}, 30000);
afterEach(async () => {
  if (ctx) {
    await disposeServerProvider(ctx);
    await new Promise((resolve) => setImmediate(resolve));
    ctx.db.close();
  }
  unregister?.();
  rmSync(dir, { recursive: true, force: true });
});

describe('server provider with a bundled Pi Durable bridge and local model fixture', () => {
  it('uses no enrolled machine, calls a scoped tool through policy and restores history in a new child', async () => {
    expect(() => bridgeLaunchForProvider(providerId, ctx.pluginHostArtifacts)).toThrow(/server/);
    const first = await start();
    expect(first.hostId).toBe(SERVER_PLACEMENT_HOST_ID);
    await vi.waitFor(() => expect(getConversationThread(ctx.db, first.id)?.status).toBe('idle'), {
      timeout: 8000,
    });
    expect(JSON.stringify(events(first.id))).toContain('first answer');
    expect(JSON.stringify(events(first.id))).not.toContain('private-row');
    expect(decide).toHaveBeenCalledWith(
      expect.objectContaining({ threadId: first.id, toolName: 'sample_read' }),
    );
    expect(invoke).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'sample_read',
        program: expect.objectContaining({ namespace: 'samples' }),
      }),
    );
    await stopConversation(ctx, first.id);
    await sendConversationTurn(ctx, first.id, ['followup'], 'start');
    await vi.waitFor(() => expect(JSON.stringify(events(first.id))).toContain('second answer'), {
      timeout: 8000,
    });
    expect(invoke).toHaveBeenCalledOnce();
    expect(getConversationThread(ctx.db, first.id)?.providerThreadId).toBe(first.providerThreadId);
    expect(host).not.toHaveBeenCalled();
  }, 30000);
  it('denies a reader on a live policy refusal and closes on plugin disable', async () => {
    decide.mockResolvedValueOnce({ action: 'deny' });
    const first = await start();
    await vi.waitFor(() => expect(getConversationThread(ctx.db, first.id)?.status).toBe('idle'), {
      timeout: 8000,
    });
    expect(invoke).not.toHaveBeenCalled();
    expect(decide).toHaveBeenCalled();
    await disposeServerProvider(ctx, pluginId);
    ctx.pluginHostArtifacts.delete(pluginId);
    await expect(serverThreads(ctx).models(providerId)).rejects.toThrow(/disabled/);
    expect(host).not.toHaveBeenCalled();
  }, 30000);
});
