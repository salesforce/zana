import { describe, expect, it } from 'vitest';
import { threadSettingsConflictSchema, threadSettingsRequestSchema, threadSettingsResponseSchema } from '../src/index.js';

describe('thread settings contract', () => {
  it('accepts only the three current modes and rejects unknown keys', () => {
    for (const permissionMode of ['accept-edits', 'auto', 'full']) expect(threadSettingsRequestSchema.safeParse({ permissionMode }).success).toBe(true);
    expect(threadSettingsRequestSchema.safeParse({ permissionMode: 'workspace-write' }).success).toBe(false);
    expect(threadSettingsRequestSchema.safeParse({ permissionMode: 'auto', x: 1 }).success).toBe(false);
    expect(threadSettingsRequestSchema.safeParse({ permissionMode: 'auto', expectedRevision: -1 }).success).toBe(false);
    expect(threadSettingsRequestSchema.safeParse({ permissionMode: 'auto', expectedRevision: 3 }).success).toBe(true);
  });
  it('requires the explicit unconfirmed flag on the policy view', () => {
    const { unconfirmed: _drop, ...legacy } = { requested: 'auto', applied: 'auto', revision: 1, status: 'applied', reason: null, unconfirmed: false, updatedAt: 1 };
    expect(threadSettingsResponseSchema.safeParse({ ok: true, result: { status: 'offline', revision: 1 }, permissionPolicy: legacy }).success).toBe(false);
  });
  it('round-trips responses and conflicts', () => {
    const view = { requested: 'auto', applied: null, revision: 1, status: 'applying', reason: null, unconfirmed: true, updatedAt: 1 };
    expect(threadSettingsResponseSchema.safeParse({ ok: true, result: { status: 'offline', revision: 1 }, permissionPolicy: view, replayed: true }).success).toBe(true);
    expect(threadSettingsResponseSchema.safeParse({ ok: true, result: { status: 'restart-required', revision: 0, reason: 'x' }, permissionPolicy: null }).success).toBe(true);
    expect(threadSettingsConflictSchema.safeParse({ error: 'settings_applying', message: 'm', permissionPolicy: view }).success).toBe(true);
    expect(threadSettingsConflictSchema.safeParse({ error: 'other', message: 'm', permissionPolicy: view }).success).toBe(false);
  });
});
