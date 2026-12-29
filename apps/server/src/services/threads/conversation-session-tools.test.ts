import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ProductHttpContext } from '../../http/product-context.js';
import { packConversationSessionTooling } from './conversation-session-tools.js';
import {
  holdThreadProviderStartup,
  THREAD_PROVIDER_STARTUP_WAIT_MS,
  trackThreadProviderStartup,
  waitForPluginStartup
} from './thread-provider-catalog.js';
import { HOST_SHARE_TOOL_NAMES, HOST_SESSION_INSTRUCTION } from './host-session-tools.js';
import { HOST_PREVIEW_FILE_TOOL_NAME } from './host-preview-file-tool.js';

describe('packConversationSessionTooling', () => {
  it('adds the server user file after existing guidance and excludes restricted sessions', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'thread-instructions-'));
    try {
      const ctx = { dataDir } as ProductHttpContext;
      const args = { threadId: 'thr-1', projectId: 'proj-1' };
      writeFileSync(join(dataDir, 'AGENTS.md'), 'Prefer short replies.');
      expect((await packConversationSessionTooling(ctx, args)).instructions)
        .toBe(HOST_SESSION_INSTRUCTION + '\n\nUser instructions from <dataDir>/AGENTS.md\nPrefer short replies.');
      expect((await packConversationSessionTooling(ctx, { ...args, automatedSkillIds: [] })).instructions)
        .toBe(HOST_SESSION_INSTRUCTION);
    } finally { rmSync(dataDir, { recursive: true, force: true }); }
  });

  it('still offers SHARE host tools when plugins are absent', async () => {
    const packed = await packConversationSessionTooling({} as ProductHttpContext, {
      threadId: 'thr-1',
      projectId: 'proj-1'
    });
    expect(packed.dynamicTools?.map((tool) => tool.name)).toEqual([...HOST_SHARE_TOOL_NAMES]);
    expect(packed.instructions).toBe(HOST_SESSION_INSTRUCTION);
  });

  it('passes a configure context with threadId and projectId to sessionTools', async () => {
    const seen: unknown[] = [];
    await packConversationSessionTooling(
      {
        plugins: {
          sessionTools: async (ctx) => {
            seen.push(ctx);
            return { tools: [] };
          }
        }
      } as unknown as ProductHttpContext,
      { threadId: 'thr-1', projectId: 'proj-1' }
    );
    expect(seen).toEqual([expect.objectContaining({
      threadId: 'thr-1',
      projectId: 'proj-1',
      origin: { kind: null, pluginId: null }
    })]);
  });

  it('packs project metadata onto configure context when the store is present', async () => {
    const seen: unknown[] = [];
    await packConversationSessionTooling(
      {
        plugins: {
          sessionTools: async (ctx) => {
            seen.push(ctx);
            return { tools: [] };
          }
        },
        projects: {
          list: () => [{ id: 'proj-1', name: 'Demo', path: '/tmp/demo' }]
        }
      } as unknown as ProductHttpContext,
      { threadId: 'thr-1', projectId: 'proj-1' }
    );
    expect(seen).toEqual([expect.objectContaining({
      project: { id: 'proj-1', name: 'Demo' }
    })]);
  });

  it('merges plugin tools after the host SHARE tools', async () => {
    const packed = await packConversationSessionTooling(
      {
        plugins: {
          sessionTools: async () => ({
            tools: [{ name: 'sf_soql', description: 'SOQL', inputSchema: { type: 'object' } }],
            instructions: 'Use sf_soql.'
          })
        }
      } as unknown as ProductHttpContext,
      { threadId: 'thr-1', projectId: 'proj-1' }
    );
    expect(packed.dynamicTools?.map((tool) => tool.name)).toEqual([
      ...HOST_SHARE_TOOL_NAMES,
      'sf_soql'
    ]);
    expect(packed.instructions).toContain('Use sf_soql.');
    expect(packed.instructions).toContain('preview_file');
  });

  it('still offers SHARE host tools when plugin sessionTools throws', async () => {
    const packed = await packConversationSessionTooling(
      {
        plugins: {
          sessionTools: async () => {
            throw new Error('configure failed');
          }
        }
      } as unknown as ProductHttpContext,
      { threadId: 'thr-1', projectId: 'proj-1' }
    );
    expect(packed.dynamicTools?.[0]?.name).toBe(HOST_PREVIEW_FILE_TOOL_NAME);
    expect(packed.dynamicTools?.map((tool) => tool.name)).toEqual([...HOST_SHARE_TOOL_NAMES]);
    expect(packed.instructions).toBe(HOST_SESSION_INSTRUCTION);
  });

  it('drops a plugin tool that collides with a host SHARE name', async () => {
    const packed = await packConversationSessionTooling(
      {
        plugins: {
          sessionTools: async () => ({
            tools: [{ name: 'inbox_push', description: 'plugin copy', inputSchema: {} }]
          })
        }
      } as unknown as ProductHttpContext,
      { threadId: 'thr-1', projectId: 'proj-1' }
    );
    expect(packed.dynamicTools?.filter((tool) => tool.name === 'inbox_push')).toHaveLength(1);
    expect(packed.dynamicTools?.find((tool) => tool.name === 'inbox_push')?.description).toContain('inbox');
  });

  describe('during plugin startup', () => {
    afterEach(() => {
      vi.useRealTimers();
      vi.restoreAllMocks();
      trackThreadProviderStartup(Promise.resolve());
    });

    it('collects plugin tools only after plugin startup settles', async () => {
      vi.useFakeTimers();
      const release = holdThreadProviderStartup();
      const active = ['provider-pi'];
      const sessionTools = vi.fn(async () => ({
        tools: active.map((name) => ({ name: `${name}_tool`, description: name, inputSchema: { type: 'object' } }))
      }));
      const packing = packConversationSessionTooling(
        { plugins: { sessionTools } } as unknown as ProductHttpContext,
        { threadId: 'thr-1', projectId: 'proj-1' }
      );
      await vi.advanceTimersByTimeAsync(1_000);
      expect(sessionTools).not.toHaveBeenCalled();
      active.push('ask-user-question');
      release();
      const packed = await packing;
      expect(sessionTools).toHaveBeenCalledTimes(1);
      expect(packed.dynamicTools?.map((tool) => tool.name)).toEqual(expect.arrayContaining([
        'provider-pi_tool',
        'ask-user-question_tool'
      ]));
    });

    it('does not report a settled startup as timed out on later turns', async () => {
      vi.useFakeTimers();
      const release = holdThreadProviderStartup();
      const waiting = waitForPluginStartup();
      release();
      expect(await waiting).toBe(true);
      await vi.advanceTimersByTimeAsync(THREAD_PROVIDER_STARTUP_WAIT_MS + 1);
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const sessionTools = vi.fn(async () => ({ tools: [] }));
      await packConversationSessionTooling(
        { plugins: { sessionTools } } as unknown as ProductHttpContext,
        { threadId: 'thr-late', projectId: 'proj-1' }
      );
      expect(sessionTools).toHaveBeenCalledOnce();
      expect(warn).not.toHaveBeenCalled();
    });

    it('stops warning once a slow activation eventually finishes', async () => {
      vi.useFakeTimers();
      const release = holdThreadProviderStartup();
      const waiting = waitForPluginStartup(10);
      await vi.advanceTimersByTimeAsync(10);
      expect(await waiting).toBe(false);
      expect(await waitForPluginStartup(10)).toBe(false);
      release();
      await Promise.resolve();
      expect(await waitForPluginStartup(10)).toBe(true);
    });

    it('does not let a previous activation clear a newer startup', async () => {
      vi.useFakeTimers();
      const earlier = holdThreadProviderStartup();
      const newer = holdThreadProviderStartup();
      earlier();
      await Promise.resolve();
      const waiting = waitForPluginStartup(10);
      await vi.advanceTimersByTimeAsync(10);
      expect(await waiting).toBe(false);
      newer();
    });

    it('starts with the tools activated so far and warns when startup outlasts the bound', async () => {
      vi.useFakeTimers();
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      trackThreadProviderStartup(new Promise(() => {}));
      const sessionTools = vi.fn(async () => ({ tools: [] }));
      const packing = packConversationSessionTooling(
        { plugins: { sessionTools } } as unknown as ProductHttpContext,
        { threadId: 'thr-1', projectId: 'proj-1' }
      );
      await vi.advanceTimersByTimeAsync(THREAD_PROVIDER_STARTUP_WAIT_MS);
      await packing;
      expect(sessionTools).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledWith(
        `[threads] plugin startup still running after ${THREAD_PROVIDER_STARTUP_WAIT_MS}ms; `
        + 'thread thr-1 (project proj-1) starts with the plugin tools activated so far'
      );
    });

    it('does not wait on plugin startup when plugins are absent', async () => {
      vi.useFakeTimers();
      trackThreadProviderStartup(new Promise(() => {}));
      const packed = await packConversationSessionTooling({} as ProductHttpContext, {
        threadId: 'thr-1',
        projectId: 'proj-1'
      });
      expect(packed.dynamicTools?.map((tool) => tool.name)).toEqual([...HOST_SHARE_TOOL_NAMES]);
      expect(vi.getTimerCount()).toBe(0);
    });
  });

  it('packs run_in_terminal only when the experiment is on', async () => {
    const off = await packConversationSessionTooling({} as ProductHttpContext, {
      threadId: 'thr-1',
      projectId: 'proj-1'
    });
    expect(off.dynamicTools?.map((tool) => tool.name)).not.toContain('run_in_terminal');
    expect(off.instructions).not.toContain('run_in_terminal');
    const on = await packConversationSessionTooling(
      { config: { getConfig: () => ({ inAppAgentTerminalsEnabled: true }) } } as unknown as ProductHttpContext,
      { threadId: 'thr-1', projectId: 'proj-1' }
    );
    expect(on.dynamicTools?.map((tool) => tool.name)).toContain('run_in_terminal');
    expect(on.instructions).toContain('run_in_terminal');
  });
});
