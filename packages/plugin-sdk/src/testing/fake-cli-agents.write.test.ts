import { describe, expect, it } from 'vitest';
import { createFakeCliAgents } from './fake-cli-agents.js';
import { sanitizeForPrompt, validatePromptText, PROMPT_INSERT_MAX_CHARS } from '../internal/prompt-text.js';

const setup = (profile = 'claude') => {
  const { api, harness } = createFakeCliAgents(() => {}, () => {});
  harness.setAgents([{ id: 's1', projectId: 'p1', status: 'running', profile } as never]);
  return { api, harness };
};
const rejects = (promise: Promise<unknown>, code: string) => expect(promise).rejects.toMatchObject({ code, name: 'CliAgentWriteError' });

describe('fake cliAgents write surface', () => {
  it('records inserts and reports a pending draft on the second one', async () => {
    const { api, harness } = setup();
    expect(await api.insertText('s1', 'hello', { projectId: 'p1' })).toEqual({ inserted: true, draftWasPending: false });
    expect(await api.insertText('s1', 'more', { projectId: 'p1' })).toEqual({ inserted: true, draftWasPending: true });
    expect(harness.insertCalls.map(call => call.text)).toEqual(['hello', 'more']);
  });
  it('denies each token the plugin does not declare, and canSubmit follows', async () => {
    const { api, harness } = setup();
    harness.setGrants(['submit']);
    await rejects(api.insertText('s1', 'x', { projectId: 'p1' }), 'PERMISSION_DENIED');
    harness.setGrants(['insert']);
    await rejects(api.submitText('s1', 'x', { projectId: 'p1' }), 'PERMISSION_DENIED');
    expect(api.canSubmit()).toBe(false);
    harness.setGrants(['insert', 'submit']);
    expect(api.canSubmit()).toBe(true);
    harness.setCanSubmit(false);
    expect(api.canSubmit()).toBe(false);
  });
  it('maps bad args and unknown sessions', async () => {
    const { api } = setup();
    await rejects(api.insertText('', 'x', { projectId: 'p1' }), 'BAD_ARGS');
    await rejects(api.insertText('s1', 5 as never, { projectId: 'p1' }), 'BAD_ARGS');
    await rejects(api.insertText('s1', 'x', {} as never), 'BAD_ARGS');
    await rejects(api.insertText('s1', 'x', { projectId: 'other' }), 'NOT_FOUND');
    await rejects(api.insertText('nope', 'x', { projectId: 'p1' }), 'NOT_FOUND');
  });
  it('runs the real validator: control bytes, length, newline by profile', async () => {
    const { api, harness } = setup();
    await rejects(api.insertText('s1', 'a\u001b[31m', { projectId: 'p1' }), 'INVALID_TEXT');
    await rejects(api.insertText('s1', 'a\nb', { projectId: 'p1' }), 'INVALID_TEXT');
    await rejects(api.insertText('s1', 'x'.repeat(PROMPT_INSERT_MAX_CHARS + 1), { projectId: 'p1' }), 'TEXT_TOO_LONG');
    expect(harness.insertCalls).toHaveLength(0);
  });
  it('refuses harnesses production does not support, and newline only for bracketed profiles', async () => {
    const oc = setup('opencode');
    await expect(oc.api.insertText('s1', 'hi', { projectId: 'p1' })).rejects.toMatchObject({ code: 'AGENT_BUSY', reason: 'harness_unsupported' });
    await expect(oc.api.submitText('s1', 'hi', { projectId: 'p1' })).rejects.toMatchObject({ code: 'AGENT_BUSY', reason: 'harness_unsupported' });
    oc.harness.setPromptTextProfiles(['opencode']);
    await rejects(oc.api.insertText('s1', 'a\nb', { projectId: 'p1' }), 'INVALID_TEXT');
    oc.harness.setBracketedPasteProfiles(['opencode']);
    await expect(oc.api.insertText('s1', 'a\nb', { projectId: 'p1' })).resolves.toMatchObject({ inserted: true });
  });
  it('tracks the draft per session', async () => {
    const { api, harness } = setup();
    harness.setAgents([
      { id: 's1', projectId: 'p1', status: 'running', profile: 'claude' } as never,
      { id: 's2', projectId: 'p1', status: 'running', profile: 'claude' } as never,
    ]);
    await api.insertText('s1', 'draft', { projectId: 'p1' });
    await expect(api.submitText('s2', 'go', { projectId: 'p1' })).resolves.toEqual({ submitted: true });
    expect(await api.insertText('s2', 'x', { projectId: 'p1' })).toEqual({ inserted: true, draftWasPending: false });
    await rejects(api.submitText('s1', 'go', { projectId: 'p1' }), 'DRAFT_PENDING');
    harness.setDirty(false, 's1');
    await expect(api.submitText('s1', 'go', { projectId: 'p1' })).resolves.toEqual({ submitted: true });
  });
  it('scripts a one-shot denial', async () => {
    const { api, harness } = setup();
    harness.denyNext('RATE_LIMITED', { retryAfterMs: 900 });
    await expect(api.insertText('s1', 'x', { projectId: 'p1' })).rejects.toMatchObject({ code: 'RATE_LIMITED', retryAfterMs: 900 });
    await expect(api.insertText('s1', 'x', { projectId: 'p1' })).resolves.toMatchObject({ inserted: true });
  });
  it('submit: approval answers, dirty draft, and recording', async () => {
    const { api, harness } = setup();
    await api.submitText('s1', 'go', { projectId: 'p1' });
    expect(harness.submitCalls).toEqual([{ id: 's1', text: 'go', projectId: 'p1' }]);
    harness.answerApproval('deny');
    await rejects(api.submitText('s1', 'go', { projectId: 'p1' }), 'APPROVAL_DENIED');
    harness.answerApproval('timeout');
    await rejects(api.submitText('s1', 'go', { projectId: 'p1' }), 'APPROVAL_TIMEOUT');
    harness.answerApproval('approve');
    harness.setDirty(true);
    await rejects(api.submitText('s1', 'go', { projectId: 'p1' }), 'DRAFT_PENDING');
  });
});

describe('prompt-text helpers', () => {
  it('sanitizeForPrompt replaces rejected code points and normalizes newlines', () => {
    expect(sanitizeForPrompt('a\u001bb\tc')).toBe('a b\tc');
    expect(sanitizeForPrompt('a\r\nb\rc')).toBe('a b c');
    expect(sanitizeForPrompt('a\r\nb\rc', { allowNewline: true })).toBe('a\nb\nc');
    expect(validatePromptText(sanitizeForPrompt('x\u0000y\u001b'), { mode: 'insert', allowNewline: false, clean: true })).toBeNull();
  });
});
