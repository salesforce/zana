import { z } from 'zod';
import type { RemoteTaskProvider } from '../../../packages/plugin-sdk/src/remote-compute.js';
import { boundedJson, name, targetParallelism, type Binding } from '../contracts.js';
import { controlThread, type ControlInput } from './thread-control.js';

export const agentSettings = {
  agent: name,
  model: z.string().regex(/^[\w.:/-]{1,128}$/).optional(),
  reasoningLevel: z.enum(['none', 'low', 'medium', 'high', 'xhigh', 'ultracode', 'max', 'ultra']).optional(),
  permissionMode: z.enum(['accept-edits', 'auto']).default('accept-edits')
};

type EnrolledProvider = RemoteTaskProvider & { control(input: ControlInput & { requestId?: string }): Promise<unknown> };

export function enrolled(target: Binding, transport = fetch, dedicatedCheckout?: string): EnrolledProvider {
  const { host, agent, port, parallelism, model, reasoningLevel, permissionMode, targetThread } = z.strictObject({
    ...agentSettings, host: z.uuid(), port: z.coerce.number().int().min(1024).max(65535), parallelism: targetParallelism,
    targetThread: z.uuid().optional()
  }).parse(target.settings);
  if (targetThread && (parallelism !== 1 || dedicatedCheckout)) throw new Error('A pinned Thread requires a dedicated serial destination');
  const request = async (path: string, signal: AbortSignal, body?: unknown) => {
    const response = await transport(`http://127.0.0.1:${port}/api/v1/${path}`, {
      signal, redirect: 'error', method: body ? 'POST' : 'GET',
      headers: { 'content-type': 'application/json' }, body: JSON.stringify(body)
    });
    return boundedJson(response, 4 * 1024 * 1024);
  };
  const thread = async (id: string, signal: AbortSignal, input?: unknown) => {
    if (targetThread && id !== targetThread) throw new Error('Wrong Thread');
    const path = `threads/${z.uuid().parse(id)}`;
    const reply = await request(input ? targetThread ? `${path}/send` : 'threads' : path, signal, input);
    return z.object({ thread: z.object({
      id: z.literal(id), projectId: z.literal(target.project), hostId: z.literal(host), originPluginId: z.literal('sdk'),
      providerId: z.literal(agent), ...(dedicatedCheckout ? { cwd: z.literal(dedicatedCheckout) } : { isWorktree: z.literal(true) }),
      ...(targetThread ? { archivedAt: z.null(), hasPendingPeerReview: z.literal(false) } : {}),
      status: z.enum(['pending', 'starting', 'active', 'stopping', 'idle', 'error']),
      hasPendingInteraction: z.boolean(), activity: z.object({ activeBackgroundCommandCount: z.number().optional(),
        activeBackgroundAgentCount: z.number().optional(), activeWorkflowCount: z.number().optional(),
        activePlanModeCount: z.number().optional(), activeGoalCount: z.number().optional() }).optional()
    }) }).parse(reply).thread;
  };
  const busy = (activity: Awaited<ReturnType<typeof thread>>['activity']) => targetThread
    ? !activity || Object.keys(activity).length !== 5 || Object.values(activity).some(count => count !== 0)
    : !!activity?.activeBackgroundCommandCount;
  const requireIdle = async (signal: AbortSignal) => {
    if (!targetThread) return;
    const row = await thread(targetThread, signal);
    if (row.status !== 'idle' || row.hasPendingInteraction || busy(row.activity)) {
      throw new Error('Pinned Thread unavailable');
    }
  };
  const marker = (id: string) => `[remote-work:${z.uuid().parse(id)}] `;
  return {
    identity: 'enrolled-v1', agent, nativeThread: true,
    description: `Thread · ${agent} · ${host} · ${targetThread ? `existing ${targetThread}` : dedicatedCheckout ? 'dedicated checkout' : 'isolated worktree'} · ${permissionMode}`,
    parallelism,
    async control(input) {
      const { taskId, signal, requestId } = input;
      if (targetThread || (requestId !== undefined && requestId !== taskId)) throw new Error('Wrong task');
      const path = `threads/${z.uuid().parse(taskId)}/live-control`;
      const binding = { projectId: target.project, hostId: host, providerId: agent, checkout: dedicatedCheckout ?? null };
      return controlThread(input, command => request(path, signal, { binding, command }));
    },
    async preflight({ signal }) {
      const projects = z.object({ projects: z.array(z.object({
        id: z.string(), hostId: z.string().nullish(), path: z.string().optional(), remote: z.unknown().optional(), quickAgent: z.boolean().optional()
      })) }).parse(await request('projects', signal));
      const hosts = z.array(z.object({ id: z.string(), status: z.string(), isPrimary: z.boolean() })).parse(await request('hosts', signal));
      if (!projects.projects.some(row => row.id === target.project && row.hostId === host && row.remote == null && !row.quickAgent && (!dedicatedCheckout || row.path === dedicatedCheckout))
        || !hosts.some(row => row.id === host && !row.isPrimary && row.status === 'connected')) throw new Error('Remote Project unavailable');
      await requireIdle(signal);
    },
    async submit({ requestId, signal, prompt }) {
      if (targetThread) {
        await requireIdle(signal);
        const row = await thread(targetThread, signal, { text: marker(requestId) + prompt, mode: 'start', permissionMode, model, reasoningLevel });
        if (!['starting', 'active'].includes(row.status)) throw new Error('Unconfirmed Thread start');
        return targetThread;
      }
      return (await thread(requestId, signal, {
        id: requestId, projectId: target.project, hostId: host, providerId: agent, prompt,
        title: `Remote work ${requestId.slice(0, 8)}`, origin: 'sdk', permissionMode, model, reasoningLevel,
        environment: { kind: dedicatedCheckout ? 'unmanaged' : 'worktree' }
      })).id;
    },
    async recover({ requestId, signal }) { return targetThread ? undefined : (await thread(requestId, signal)).id; },
    previews: targetThread ? undefined : async ({ taskId, signal }) => {
      await thread(taskId, signal);
      const outline = await request(`threads/${taskId}/conversation-outline`, signal);
      const { items } = z.object({ items: z.array(z.object({ role: z.string(), preview: z.string() })) }).parse(outline);
      return items.filter(item => item.role === 'assistant').slice(-8).map(item => item.preview.slice(0, 1024));
    },
    async observe({ taskId, signal, requestId }) {
      const row = await thread(taskId, signal);
      if (row.hasPendingInteraction) return { state: 'waiting' };
      if (row.status === 'error') return { state: 'failed' };
      if (row.status !== 'idle' || busy(row.activity)) return { state: 'running' };
      const outline = await request(`threads/${taskId}/conversation-outline`, signal);
      const { items } = z.object({ items: z.array(z.object({ role: z.string(), preview: z.string() })) }).parse(outline);
      if (targetThread) {
        const start = items.map(item => item.role).lastIndexOf('user');
        if (start < 0 || !items[start].preview.startsWith(marker(requestId))) return { state: 'failed', summary: 'Thread ownership changed or unconfirmed' };
        items.splice(0, start + 1);
      }
      const summary = items.reverse().find(item => item.role === 'assistant')?.preview.slice(0, 8192);
      return summary ? { state: 'succeeded', summary } : { state: 'failed', summary: 'Thread ended without a report' };
    },
    stop: targetThread ? undefined : async ({ taskId, signal }) => {
      const row = await thread(taskId, signal);
      if (row.status !== 'active' && row.status !== 'starting') throw new Error('Thread is not running');
      await request(`threads/${taskId}/stop`, signal, {});
    }
  };
}
