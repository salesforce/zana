import { describe, expect, it, vi } from 'vitest';
import { callSdk, sdkTools } from './sdk-tools.js';
import { createSessionTools } from './tools.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

describe('selected project SDK', () => {
  it('does not synthesize a capability unless the host offers it', () => {
    expect(sdkTools([])).toEqual([]);
    expect(sdkTools([{ name: 'project_overview', namespace: 'other' }])).toEqual([]);
    const run = vi.fn();
    expect(() => callSdk('fake', {}, run)).toThrow();
    expect(() => callSdk('zana', { method: 'self', threadId: 'other' }, run)).toThrow();
    expect(run).not.toHaveBeenCalled();
  });
  it('routes the facade through one authorized nested call and preserves structured results', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'zh-sdk-'));
    const dispatch = vi.fn(async () => ({
      success: true,
      contentItems: [{ type: 'inputText', text: JSON.stringify({ threads: [{ title: 'Shared' }] }) }],
    }));
    const session = createSessionTools({
      directory,
      mode: 'code-only',
      dispatch,
      dynamicTools: [
        {
          name: 'project_overview',
          programNamespace: 'project',
          description: 'Project data',
          inputSchema: { type: 'object' },
        },
      ],
    });
    try {
      await session.start();
      const tool = session.tools.find((t) => t.name === 'zana_program')!;
      const result = await tool.execute(
        {
          code: 'const r=await tools.zana({method:"threads.list",args:{limit:1}});return r.threads[0].title',
        },
        new AbortController().signal,
        'call',
      );
      expect(result).toEqual('Shared');
      expect(dispatch).toHaveBeenCalledOnce();
      expect(dispatch.mock.calls[0]!.slice(0, 2)).toEqual([
        'program.project.project_overview',
        { method: 'threads.list', args: { limit: 1 } },
      ]);
    } finally {
      await session.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
