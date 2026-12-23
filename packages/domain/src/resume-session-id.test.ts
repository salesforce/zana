import { describe, expect, it } from 'vitest';
import {
  checkResumeSessionId,
  checkResumeSessionIdFloor,
  RESUME_UUID_PATTERN
} from './resume-session-id.js';
import { profileHasNativeResume } from './launch-provider.js';

const UUID = '3f2b8c1e-5a4d-4e6f-9b0a-1c2d3e4f5a6b';

describe('resume session id floor', () => {
  it.each([
    UUID, 'ses_AbC123', 'a', 'A.b_c:d-e', 'x'.repeat(128), '0'
  ])('accepts %s', (id) => {
    expect(checkResumeSessionIdFloor(id)).toBeUndefined();
    expect(checkResumeSessionId(id)).toBeUndefined();
  });

  it.each([
    '', '-x', '--resume', 'a b', 'a\tb', 'a\nb', 'a\0b', 'x'.repeat(129), '.', '..', '.hidden', '_x', ':x',
    '\u202Eabc', 'caf\u00e9', `{${UUID}}`, 'a/b', 'a;b', '$(x)'
  ])('rejects %j', (id) => {
    expect(checkResumeSessionIdFloor(id)).toMatch(/resumeSessionId must be/);
  });

  it.each([undefined, null, 5, {}, ['a'], true])('rejects non-string %j', (id) => {
    expect(checkResumeSessionIdFloor(id)).toBeDefined();
    expect(checkResumeSessionId(id)).toBeDefined();
  });

  it.each(['last', 'LATEST', 'Recent', 'continue'])('rejects the alias %s without rejecting the floor', (id) => {
    expect(checkResumeSessionIdFloor(id)).toBeUndefined();
    expect(checkResumeSessionId(id)).toMatch(/exact provider session id/);
  });

  it('matches UUIDs in any case and nothing else', () => {
    expect(RESUME_UUID_PATTERN.test(UUID)).toBe(true);
    expect(RESUME_UUID_PATTERN.test(UUID.toUpperCase())).toBe(true);
    for (const bad of [`{${UUID}}`, UUID + 'x', 'x' + UUID, UUID.slice(1), 'ses_abc']) expect(RESUME_UUID_PATTERN.test(bad)).toBe(false);
  });
});

describe('profileHasNativeResume', () => {
  it('is true for resume-capable harness profiles and false for shell and Mastra Code', () => {
    for (const profile of ['claude', 'claude-yolo', 'codex-resume', 'opencode', 'pi', 'cursor', 'grok', 'afcode'] as const) {
      expect(profileHasNativeResume(profile), profile).toBe(true);
    }
    for (const profile of ['shell', 'mastracode'] as const) expect(profileHasNativeResume(profile), profile).toBe(false);
  });
});
