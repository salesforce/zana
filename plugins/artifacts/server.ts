import type { ZccPluginApi } from '@zana-ai/zcc-plugin-sdk';
import { z } from 'zod';
import { artifactFormat, artifactTitle, MAX_ARTIFACT_BYTES } from './contract.js';
import { createArtifactStore } from './store.js';

const project = z.object({ projectId: z.string().min(1).max(256) });
const version = z.number().int().min(1).max(50);
const id = z.uuid();
const title = z.string().trim().min(1).max(160);
const path = z.string().min(1).max(4096);
const text = z.string().min(1).max(MAX_ARTIFACT_BYTES);
const format = z.enum(['html', 'md']);
const revision = z.object({ id, expectedVersion: version });
const source = project.extend({
  kind: z.enum(['workspace', 'thread-storage']),
  threadId: z.string().nullable(),
  environmentId: z.string().nullable(),
  hostId: z.string().optional()
});

export default function register(zcc: ZccPluginApi) {
  const store = createArtifactStore(zcc.storage.database());

  async function authorize(projectId: string) {
    if (!(await zcc.sdk.projects.list()).some(item => item.id === projectId)) throw new Error('Project not found');
  }

  async function saveFile(file: string, scope: z.infer<typeof source>, target?: z.infer<typeof revision>) {
    await authorize(scope.projectId);
    const format = artifactFormat(file);
    const result = await zcc.sdk.files.readProject({ path: file, source: scope });
    if (result.sizeBytes > MAX_ARTIFACT_BYTES) throw new Error('Artifact file exceeds 1 MiB');
    const bytes = Buffer.from(result.content, result.contentEncoding);
    const content = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    return store.save(scope.projectId, artifactTitle(file), format, content, target);
  }

  zcc.rpc.method('list', async input => {
    const { projectId } = project.parse(input);
    await authorize(projectId);
    return store.list(projectId);
  });
  zcc.rpc.method('read', async input => {
    const args = project.extend({ id, version: version.optional() }).parse(input);
    await authorize(args.projectId);
    return store.read(args.projectId, args.id, args.version);
  });
  zcc.rpc.method('saveFile', input => {
    const args = z.object({ path, source }).parse(input);
    return saveFile(args.path, args.source);
  });
  zcc.rpc.method('import', async input => {
    const args = project.extend({ fileName: path, content: text, revision: revision.optional() }).parse(input);
    await authorize(args.projectId);
    return store.save(args.projectId, artifactTitle(args.fileName), artifactFormat(args.fileName), args.content, args.revision);
  });

  const parameters = z.discriminatedUnion('action', [
    z.object({ action: z.literal('list') }),
    z.object({ action: z.literal('read'), id, version: version.optional() }),
    z.object({ action: z.literal('save'), title, format, content: text }),
    z.object({ action: z.literal('revise'), id, expectedVersion: version, format, content: text }),
    z.object({ action: z.literal('save_file'), path, source: z.enum(['workspace', 'thread-storage']), revision: revision.optional() })
  ]);
  zcc.agents.registerTool({
    name: 'artifacts',
    description: 'List, read, save and revise local HTML and Markdown artifacts in this project. Use save_file to capture a file from this thread.',
    parameters,
    async execute(input, { projectId, threadId }) {
      const args = parameters.parse(input);
      await authorize(projectId);
      switch (args.action) {
        case 'list': return store.list(projectId);
        case 'read': return store.read(projectId, args.id, args.version);
        case 'save': return store.save(projectId, args.title, args.format, args.content);
        case 'revise': return store.save(projectId, '', args.format, args.content, args);
        case 'save_file': return saveFile(args.path, { kind: args.source, projectId, threadId, environmentId: null }, args.revision);
      }
    }
  });
}
