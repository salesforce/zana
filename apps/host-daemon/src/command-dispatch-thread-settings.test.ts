import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { createCommandRuntime, dispatchHostCommand } from './command-dispatch.js';
import { HostCommandError } from './host-command-error.js';

const options = {
  permissionMode: 'full',
  permissionScope: 'full',
  approvalReviewer: null,
  permissionEscalation: null,
  additionalWorkspaceWriteRoots: [],
  gitWritableRoots: []
} as const;

function command(threadId: string, extra: Record<string, unknown> = {}) {
  return {
    type: 'thread.settings.update' as const,
    threadId,
    environmentId: randomUUID(),
    projectId: 'fixture',
    providerId: 'claude',
    revision: 6,
    options,
    ...extra
  };
}

describe('thread.settings.update dispatch', () => {
  it('routes to the runtime handler with the full option set and returns its result verbatim', async () => {
    const result = { status: 'applied' as const, revision: 6, effective: options, interrupted: true, cancelledRequestIds: ['r1'] };
    const updateThreadSettings = vi.fn().mockResolvedValue(result);
    const runtime = createCommandRuntime({ updateThreadSettings });
    const threadId = randomUUID();
    runtime.threads.set(threadId, { environmentId: randomUUID(), providerId: 'claude' });
    await expect(dispatchHostCommand(runtime, command(threadId, { fromMode: 'accept-edits' }))).resolves.toEqual(result);
    expect(updateThreadSettings).toHaveBeenCalledWith({ threadId, revision: 6, fromMode: 'accept-edits', options });
    await dispatchHostCommand(runtime, command(threadId));
    expect(updateThreadSettings).toHaveBeenLastCalledWith({ threadId, revision: 6, options });
  });

  it('answers unsupported, never success, when the host has no handler', async () => {
    const runtime = createCommandRuntime({});
    const threadId = randomUUID();
    runtime.threads.set(threadId, { environmentId: randomUUID(), providerId: 'claude' });
    await expect(dispatchHostCommand(runtime, command(threadId))).resolves.toMatchObject({ status: 'unsupported' });
  });

  it('rejects a thread this host does not run', async () => {
    const updateThreadSettings = vi.fn();
    const runtime = createCommandRuntime({ updateThreadSettings });
    await expect(dispatchHostCommand(runtime, command(randomUUID()))).rejects.toBeInstanceOf(HostCommandError);
    expect(updateThreadSettings).not.toHaveBeenCalled();
  });
});
