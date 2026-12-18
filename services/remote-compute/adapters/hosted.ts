import { z } from 'zod';
import type { RemoteTaskProvider } from '../../../packages/plugin-sdk/src/remote-compute.js';
import { boundedJson, handle, type Binding } from '../contracts.js';
import { source } from './source.js';

const states = {
  queued: 'running', in_progress: 'running', completed: 'succeeded', failed: 'failed',
  idle: 'waiting', waiting_for_user: 'waiting', timed_out: 'failed', cancelled: 'cancelled'
} as const;

export function hosted(target: Binding, token: string, transport = fetch): RemoteTaskProvider {
  const { repository, ref } = z.strictObject(source).parse(target.settings);
  const endpoint = `https://api.github.com/agents/repos/${repository}/tasks`;
  const call = async (suffix: string, signal: AbortSignal, body?: unknown) => {
    const response = await transport(endpoint + suffix, {
      signal, redirect: 'error', method: body ? 'POST' : 'GET', body: JSON.stringify(body),
      headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json',
        'content-type': 'application/json', 'x-github-api-version': '2026-03-10' }
    });
    return boundedJson(response);
  };
  return {
    identity: 'github-agent-tasks-v1', agent: 'copilot', description: `GitHub Copilot · ${repository}@${ref} · provider controls · no automatic PR`,
    async preflight({ signal }) {
      if (!token.trim()) throw new Error('Missing account');
      z.object({ tasks: z.array(z.unknown()) }).parse(await call('?per_page=1', signal));
    },
    async submit({ prompt, signal }) {
      return z.object({ id: handle }).parse(await call('', signal, { prompt, base_ref: ref, create_pull_request: false })).id;
    },
    async observe({ taskId, signal }) {
      const response = await call(`/${handle.parse(taskId)}`, signal);
      const task = z.object({ id: z.literal(taskId), state: z.enum(Object.keys(states) as (keyof typeof states)[]),
        sessions: z.array(z.object({ head_ref: z.string().max(255).nullish() })).optional() }).parse(response);
      return { state: states[task.state], branch: task.sessions?.at(-1)?.head_ref ?? undefined,
        link: `https://github.com/${repository}/copilot/tasks/${taskId}` };
    }
  };
}
