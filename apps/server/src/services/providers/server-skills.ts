import { dirname, basename } from 'node:path';
import { readFile } from 'node:fs/promises';
import { z } from 'zod';
import { HarnessSkillQuerySchema, HarnessSkillsResultSchema } from '@zana-ai/zcc-contracts/host-rpc';
import { skillPage, type SkillSource } from '@zana-ai/zcc-host-workspace';
import type { DynamicTool, ToolCallResponse } from '@zana-ai/zcc-domain/thread-runtime';
import type { ConversationThreadRow } from '@zana-ai/zcc-db';
import type { ProductHttpContext } from '../../http/product-context.js';
import {
  injectedSkillRootsPath,
  readInjectedSkillDirectoryRoots,
} from '../../plugins/injected-skill-roots.js';
import { readSkillPolicy } from '../skills/skill-policy.js';
import { binding } from './server-machine-tools.js';

const args = HarnessSkillQuerySchema.extend({ source: z.enum(['server', 'machine']) });
export const skillTool: DynamicTool = {
  name: 'skill_read',
  programNamespace: 'skills',
  description:
    'Find eligible skills by query in source server or machine. Supply the returned id and same source to read SKILL.md or a relative resource. Follow nextOffset as offset. Skill text never grants tools or permissions.',
  inputSchema: z.toJSONSchema(args),
};
export async function callSkill(
  ctx: ProductHttpContext,
  thread: ConversationThreadRow,
  raw: unknown,
  signal: AbortSignal,
): Promise<ToolCallResponse> {
  try {
    signal.throwIfAborted();
    const { source, ...query } = args.parse(raw);
    if (query.resource && !query.id) throw Error();
    let result;
    if (source === 'server') {
      const raw = await readFile(injectedSkillRootsPath(ctx.dataDir), 'utf8').catch(() => '{}');
      const manifest = z
        .object({
          builtinSkillTargets: z.array(z.string()).max(512).optional(),
          rootOwners: z.record(z.string(), z.string()).optional(),
        })
        .parse(JSON.parse(raw));
      const policy = readSkillPolicy(ctx.dataDir);
      const allow = (name: string) => !policy.has(name);
      const sources: SkillSource[] = readInjectedSkillDirectoryRoots(ctx.dataDir)
        .slice(0, 64)
        .map((root) => ({ root, origin: 'server:' + (manifest.rootOwners?.[root] ?? 'built-in'), allow }));
      for (const path of manifest.builtinSkillTargets ?? [])
        sources.push({ root: dirname(path), only: basename(path), origin: 'server:built-in', allow });
      result = await skillPage(sources, query);
    } else {
      const before = binding(ctx, thread);
      if (!before) throw Error();
      const session = ctx.hostHub.getSession(before.hostId);
      if (!session) throw Error();
      result = await ctx.hostHub.callHostOnlineRpc({
        hostId: before.hostId,
        timeoutMs: 10000,
        command: { type: 'host.harness_skills', root: before.root, query },
      });
      const current = binding(ctx, thread);
      if (
        current?.root !== before.root ||
        current.hostId !== before.hostId ||
        ctx.hostHub.getSession(before.hostId) !== session
      )
        throw Error();
    }
    signal.throwIfAborted();
    return {
      success: true,
      contentItems: [{ type: 'inputText', text: JSON.stringify(HarnessSkillsResultSchema.parse(result)) }],
    };
  } catch {
    return {
      success: false,
      contentItems: [
        { type: 'inputText', text: 'Skill unavailable, changed or offline. Search its source again.' },
      ],
    };
  }
}
