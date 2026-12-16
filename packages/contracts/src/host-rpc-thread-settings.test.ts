import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  HOST_RPC_PROTOCOL_VERSION,
  HostRpcCommandSchema,
  HostRpcCommandTypeSchema,
  HostRpcResultSchemaByType,
  HostHelloOkMessageSchema,
  parseHostRpcResult
} from './host-rpc.js';

const base = {
  type: 'thread.settings.update',
  threadId: randomUUID(),
  environmentId: randomUUID(),
  projectId: 'p1',
  providerId: 'claude-code',
  revision: 4,
  fromMode: 'accept-edits',
  options: {
    permissionMode: 'full',
    permissionScope: 'full',
    approvalReviewer: null,
    permissionEscalation: null,
    sandboxEnabled: false,
    additionalWorkspaceWriteRoots: [],
    gitWritableRoots: ['/repo/.git']
  }
};

describe('thread.settings.update contract', () => {
  it('adds no handshake fields and keeps the protocol version a positive integer', () => {
    expect(Number.isInteger(HOST_RPC_PROTOCOL_VERSION)).toBe(true);
    expect(HOST_RPC_PROTOCOL_VERSION).toBeGreaterThanOrEqual(54);
    expect(HostRpcCommandTypeSchema.options).toContain('thread.settings.update');
    expect(Object.keys(HostHelloOkMessageSchema.shape)).not.toContain('threadSettings');
  });

  it('parses the command with the full option set', () => {
    expect(HostRpcCommandSchema.parse(base)).toMatchObject({ type: 'thread.settings.update', revision: 4 });
  });

  it('rejects unknown fields, bad options and a missing revision', () => {
    expect(HostRpcCommandSchema.safeParse({ ...base, extra: 1 }).success).toBe(false);
    expect(HostRpcCommandSchema.safeParse({ ...base, options: { ...base.options, permissionScope: 'workspace' } }).success).toBe(false);
    const { revision: _r, ...noRevision } = base;
    expect(HostRpcCommandSchema.safeParse(noRevision).success).toBe(false);
  });

  it('registers and parses each result status', () => {
    expect(HostRpcResultSchemaByType['thread.settings.update']).toBeDefined();
    expect(parseHostRpcResult('thread.settings.update', { status: 'unsupported', reason: 'no threadSettings' }))
      .toEqual({ status: 'unsupported', reason: 'no threadSettings' });
    expect(parseHostRpcResult('thread.settings.update', {
      status: 'applied', revision: 4, effective: base.options, interrupted: true, cancelledRequestIds: ['a']
    })).toMatchObject({ status: 'applied', interrupted: true });
    expect(() => parseHostRpcResult('thread.settings.update', { status: 'applied', revision: 4 })).toThrow();
  });
});
