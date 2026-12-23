import type { ZccPluginApi } from '@zana-ai/zcc-plugin-sdk/server';
import { ownerAuthority, ownerCheckUrl } from './owner-authority.js';

type Context = Pick<ZccPluginApi, 'host' | 'sdk'>;
type Request = { op: string; sessionId: string; [field: string]: unknown };
export type ContinuityInspection =
  | { installed: false }
  | {
      installed: true;
      assistantId: string;
      deviceId: string;
      role: 'controller' | 'standby';
      project: boolean;
      projectId?: string;
      frozen?: boolean;
    };

const unavailable = () => new Error('The primary continuity device is unavailable.');

export function continuityCall(zcc: Context, input: Request & { op: 'inspect' }): Promise<ContinuityInspection>;
export function continuityCall(zcc: Context, input: Request & { op: 'read' }): Promise<{ text: string }>;
export function continuityCall(
  zcc: Context,
  input: Request & { op: 'releaseLocal'; epoch: number; revision: number }
): Promise<{ released: true }>;
export function continuityCall(zcc: Context, input: Request): Promise<unknown>;
export async function continuityCall(zcc: Context, input: Request): Promise<unknown> {
  const primary = await zcc.sdk.system.defaultHost();
  if (!primary?.id) throw unavailable();
  // An unconstrained call can resolve to the only remaining online machine,
  // including a remote execution daemon. Always explicitly select the primary.
  const client = await zcc.host.experimental_client();
  const runtime = ownerAuthority ? 'standby' : 'controller';
  const send = (args: Request) =>
    client.call('continuity', { ...args, runtime }, { hostId: primary.id, timeoutMs: 10000 });
  if (ownerAuthority && (input.op === 'read' || (input.op === 'beat' && input.ready === true))) {
    const installed = (await send({ op: 'inspect', sessionId: input.sessionId })) as ContinuityInspection;
    if (
      !installed?.installed ||
      installed.role !== 'standby' ||
      !installed.projectId ||
      !ownerCheckUrl ||
      !/^http:\/\/127\.0\.0\.1:\d{1,5}\/turn$/.test(ownerCheckUrl)
    )
      throw unavailable();
    const reply = await fetch(ownerCheckUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
      body: JSON.stringify({ authority: ownerAuthority, projectId: installed.projectId, hostId: primary.id })
    }).catch(() => null);
    if (reply?.status !== 204) throw unavailable();
  }
  return send(input);
}
