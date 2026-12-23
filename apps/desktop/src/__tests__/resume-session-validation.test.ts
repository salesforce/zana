import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { HARNESS_REGISTRATIONS } from '@zana-ai/zcc-host-daemon/harness/registry';
import {
  authorizeExternalResume,
  checkResumeAtSpawn,
  checkTrustedResumeId,
  isExternalResumePrincipal,
  projectExternalResume,
  validateExternalResume,
  verifyResumeOwnership
} from '../resume-session-validation.js';

const UUID = '3f2b8c1e-5a4d-4e6f-9b0a-1c2d3e4f5a6b';
const SES = 'ses_1AbC9xyz';
const LOCAL = 'host-local';
const project = { id: 'p1', path: '/work/p1', remote: undefined, hostId: undefined } as const;
const req = (profile: string, resumeSessionId: unknown, extra: Record<string, unknown> = {}) =>
  ({ profile, resumeSessionId, ...extra }) as never;
const failure = (result: { ok: boolean }) => (result.ok ? undefined : (result as { message: string }).message);

describe('validateExternalResume', () => {
  it('passes a request with no resume id untouched', () => {
    expect(validateExternalResume(req('claude', undefined), project, LOCAL)).toEqual({ ok: true });
  });

  it.each([
    ['claude', UUID], ['claude-yolo', UUID], ['codex', UUID], ['codex-resume', UUID.toUpperCase()],
    ['pi', UUID], ['opencode', SES], ['opencode-resume', SES],
    ['cursor', 'chat-1.x'], ['grok', 'any_floor:ok'], ['afcode', 'af-123']
  ])('accepts a %s id %s', (profile, id) => {
    expect(validateExternalResume(req(profile, id), project, LOCAL)).toEqual({ ok: true });
  });

  it.each([
    ['claude', 'ses_abc'], ['codex', 'not-a-uuid'], ['pi', SES],
    ['opencode', UUID], ['opencode', 'ses_'], ['opencode', 'ses_a-b']
  ])('rejects the %s id %s by its per-kind pattern', (profile, id) => {
    expect(failure(validateExternalResume(req(profile, id), project, LOCAL))).toMatch(/not a valid .* session id/);
  });

  it.each(['-x', '--resume', 'a b', 'a\tb', 'a\nb', 'a\0b', 'x'.repeat(129), '', '.', '..', '\u202Eabc'])(
    'rejects the malformed id %j at the floor for every kind', (id) => {
      for (const profile of ['claude', 'cursor', 'afcode']) {
        expect(failure(validateExternalResume(req(profile, id), project, LOCAL)), profile).toMatch(/resumeSessionId must be/);
      }
    });

  it('accepts a 128 character floor-only id', () => {
    expect(validateExternalResume(req('cursor', 'a'.repeat(128)), project, LOCAL)).toEqual({ ok: true });
  });

  it.each(['last', 'Latest', 'RECENT', 'continue'])('rejects the alias %s even for floor-only kinds', (id) => {
    for (const profile of ['cursor', 'grok', 'afcode']) {
      expect(failure(validateExternalResume(req(profile, id), project, LOCAL)), profile).toMatch(/exact provider session id/);
    }
  });

  it.each([42, null, {}, ['a']])('rejects a non-string id %j', (id) => {
    expect(failure(validateExternalResume(req('claude', id), project, LOCAL))).toBe('resumeSessionId must be a string');
  });

  it.each(['shell', 'mastracode'])('rejects profile %s as not resume capable', (profile) => {
    expect(failure(validateExternalResume(req(profile, UUID), project, LOCAL))).toBe('profile does not support resume');
  });

  it('rejects an unknown profile', () => {
    expect(failure(validateExternalResume(req('nope', UUID), project, LOCAL))).toBe('profile does not support resume');
  });

  it.each([
    [['--resume', UUID]], [['-r', UUID]], [['--continue']], [['-c']], [['--resume=' + UUID]], [['--session-id', UUID]],
    [['--session=x']], [['resume', UUID]], [['--model', 'x', '--resume', UUID]]
  ])('rejects resumeSessionId combined with the pin %j in extraArgs', (extraArgs) => {
    expect(failure(validateExternalResume(req('codex', UUID, { extraArgs }), project, LOCAL)))
      .toBe('resumeSessionId cannot be combined with a resume flag in extraArgs');
  });

  it('allows unrelated extraArgs', () => {
    expect(validateExternalResume(req('codex', UUID, { extraArgs: ['--model', 'gpt-5'] }), project, LOCAL)).toEqual({ ok: true });
  });

  it('rejects a remote (SSH) project', () => {
    expect(failure(validateExternalResume(req('codex', UUID), { ...project, remote: { host: 'box' } } as never, LOCAL)))
      .toMatch(/remote projects or machines/);
  });

  it('rejects a remote target machine and a project owned by another machine, as separate paths', () => {
    expect(failure(validateExternalResume(req('codex', UUID, { hostId: 'other' }), project, LOCAL))).toMatch(/remote projects or machines/);
    expect(failure(validateExternalResume(req('codex', UUID), { ...project, hostId: 'other' } as never, LOCAL))).toMatch(/remote projects or machines/);
    expect(validateExternalResume(req('codex', UUID, { hostId: LOCAL }), { ...project, hostId: LOCAL } as never, LOCAL)).toEqual({ ok: true });
  });

  it('checks the profile before the format and the format before the machine', () => {
    expect(failure(validateExternalResume(req('shell', '-x', { hostId: 'other' }), project, LOCAL))).toBe('profile does not support resume');
    expect(failure(validateExternalResume(req('codex', '-x', { hostId: 'other' }), project, LOCAL))).toMatch(/resumeSessionId must be/);
  });
});

describe('checkTrustedResumeId and checkResumeAtSpawn', () => {
  it('holds a stored id to the floor only', () => {
    expect(checkTrustedResumeId(UUID)).toEqual({ ok: true });
    expect(checkTrustedResumeId('latest')).toEqual({ ok: true });
    expect(checkTrustedResumeId('--resume')).toMatchObject({ ok: false, code: 'BAD_ARGS' });
    expect(checkTrustedResumeId(undefined)).toMatchObject({ ok: false });
  });

  it('lets restore of a remote project and a pinned extraArgs through, but not a hostile id', () => {
    const remoteProject = { ...project, remote: { host: 'box' } } as never;
    expect(checkResumeAtSpawn(req('cursor', UUID, { extraArgs: ['--resume', UUID] }), remoteProject, LOCAL, false)).toEqual({ ok: true });
    expect(checkResumeAtSpawn(req('cursor', '-rf'), remoteProject, LOCAL, false)).toMatchObject({ ok: false });
  });

  it('applies the full validator when the id is external and skips a request with no id', () => {
    expect(checkResumeAtSpawn(req('codex', 'latest'), project, LOCAL, true)).toMatchObject({ ok: false });
    expect(checkResumeAtSpawn(req('codex', undefined), project, LOCAL, true)).toEqual({ ok: true });
    expect(checkResumeAtSpawn(req('codex', undefined), project, LOCAL, false)).toEqual({ ok: true });
  });

  it('accepts the real stored id of every resume-capable harness through the trusted floor', () => {
    const stored: Record<string, string> = { claude: UUID, codex: UUID, pi: UUID, cursor: UUID, grok: UUID, opencode: SES, afcode: 'af-1' };
    for (const registration of HARNESS_REGISTRATIONS.filter((r) => r.nativeConversationResume)) {
      expect(checkTrustedResumeId(stored[registration.id]), registration.id).toEqual({ ok: true });
      const projection = registration.nativeConversationResume!(stored[registration.id]!);
      expect(projection, registration.id).toBeDefined();
    }
  });
});

describe('projectExternalResume', () => {
  it('rides claude resume on extraArgs and drops the field', () => {
    const result = projectExternalResume(req('claude-resume', UUID, { extraArgs: ['--model', 'opus'] }));
    expect(result).toMatchObject({ ok: true, value: { profile: 'claude', extraArgs: ['--model', 'opus', '--resume', UUID], resumeSessionId: undefined } });
  });

  it('maps codex and opencode onto their resume profile and keeps the id', () => {
    expect(projectExternalResume(req('codex', UUID))).toMatchObject({ ok: true, value: { profile: 'codex-resume', resumeSessionId: UUID, extraArgs: undefined } });
    expect(projectExternalResume(req('opencode', SES))).toMatchObject({ ok: true, value: { profile: 'opencode-resume', resumeSessionId: SES } });
  });

  it('keeps cursor, pi and grok on their own profile with the id forwarded', () => {
    for (const profile of ['cursor', 'pi', 'grok']) {
      expect(projectExternalResume(req(profile, UUID))).toMatchObject({ ok: true, value: { profile, resumeSessionId: UUID } });
    }
  });

  it('refuses a yolo posture, which has no resume twin, and names the default profile', () => {
    for (const profile of ['claude-yolo', 'codex-yolo', 'opencode-yolo']) {
      const result = projectExternalResume(req(profile, UUID));
      expect(result).toMatchObject({ ok: false, code: 'BAD_ARGS' });
      expect(failure(result)).toMatch(new RegExp(`${profile} cannot resume; use ${profile.split('-')[0]}`));
    }
  });

  it('refuses a profile with no resume projection or no id', () => {
    expect(projectExternalResume(req('shell', UUID))).toMatchObject({ ok: false });
    expect(projectExternalResume(req('codex', undefined))).toMatchObject({ ok: false });
  });

  it('is stable when the projected request is projected again', () => {
    const once = projectExternalResume(req('codex', UUID));
    expect(once.ok && projectExternalResume(once.value)).toMatchObject({ ok: true, value: { profile: 'codex-resume', resumeSessionId: UUID } });
  });
});

describe('verifyResumeOwnership', () => {
  const history = (owned: boolean | Error) => ({
    validate: vi.fn(async (_row: unknown) => { if (owned instanceof Error) throw owned; return owned; }),
    realpath: (path: string) => `/real${path}`
  });

  it('accepts an id the native reader proves belongs to this project, by realpath and harness source', async () => {
    const deps = history(true);
    await expect(verifyResumeOwnership(req('codex', UUID), project, deps)).resolves.toEqual({ ok: true, value: true });
    expect(deps.validate).toHaveBeenCalledWith(expect.objectContaining({
      source: 'codex', nativeConversationId: UUID, projectId: 'p1', projectPath: '/real/work/p1'
    }));
  });

  it.each([[false], [new Error('reader timed out')]])('denies a foreign-project id and a reader failure (%s)', async (outcome) => {
    await expect(verifyResumeOwnership(req('opencode', SES), project, history(outcome))).resolves.toEqual({
      ok: false, code: 'RESUME_FORBIDDEN', message: 'session does not belong to this project'
    });
  });

  it('logs a reader failure with a redacted session id and stays quiet for a plain denial', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      await verifyResumeOwnership(req('opencode', SES), project, history(false));
      expect(warn).not.toHaveBeenCalled();
      await verifyResumeOwnership(req('opencode', SES), project, history(new Error('reader timed out')));
      expect(warn).toHaveBeenCalledTimes(1);
      const line = String(warn.mock.calls[0]?.[0]);
      expect(line).toContain('reader timed out');
      expect(line).toContain('p1');
      expect(line).not.toContain(SES);
    } finally { warn.mockRestore(); }
  });

  it('fails closed when the profile has no registration or the id is empty', async () => {
    const deps = history(true);
    await expect(verifyResumeOwnership(req('nope', UUID), project, deps)).resolves.toMatchObject({ ok: false });
    await expect(verifyResumeOwnership(req('codex', undefined), project, deps)).resolves.toMatchObject({ ok: false });
    expect(deps.validate).not.toHaveBeenCalled();
  });

  it('uses the real filesystem realpath by default and fails closed when it throws', async () => {
    const validate = vi.fn(async () => true);
    await expect(verifyResumeOwnership(req('codex', UUID), { id: 'p1', path: '/no/such/dir-860' }, { validate })).resolves.toMatchObject({ ok: false });
    expect(validate).not.toHaveBeenCalled();
  });
});

describe('authorizeExternalResume', () => {
  const owned = { validate: vi.fn(async () => true), realpath: (p: string) => p };

  it('validates, proves ownership, then projects', async () => {
    await expect(authorizeExternalResume(req('claude', UUID), project, LOCAL, owned)).resolves.toMatchObject({
      ok: true, value: { profile: 'claude', extraArgs: ['--resume', UUID] }
    });
  });

  it('stops at validation without reading history, and at ownership without projecting', async () => {
    const validate = vi.fn(async () => false);
    await expect(authorizeExternalResume(req('codex', 'latest'), project, LOCAL, { validate })).resolves.toMatchObject({ ok: false, code: 'BAD_ARGS' });
    expect(validate).not.toHaveBeenCalled();
    await expect(authorizeExternalResume(req('codex', UUID), project, LOCAL, { validate, realpath: (p) => p }))
      .resolves.toMatchObject({ ok: false, code: 'RESUME_FORBIDDEN' });
    await expect(authorizeExternalResume(req('codex-yolo', UUID), project, LOCAL, owned)).resolves.toMatchObject({ ok: false, code: 'BAD_ARGS' });
  });
});

describe('isExternalResumePrincipal', () => {
  it('treats only control-plane principals as external', () => {
    expect(isExternalResumePrincipal('control-plane:operator')).toBe(true);
    expect(isExternalResumePrincipal('control-plane:orchestrator:s1')).toBe(true);
    expect(isExternalResumePrincipal('restore:cap-1')).toBe(false);
    expect(isExternalResumePrincipal('renderer')).toBe(false);
  });
});

describe('host wiring (source guard)', () => {
  const host = readFileSync(join(__dirname, '..', 'host.ts'), 'utf8');

  it('validates in createTerminalConfined and in the async launch gate, and never admits an external resume prompt unchecked', () => {
    expect(host).toContain('checkResumeAtSpawn(req, project, localHostId(), opts?.externalResume === true)');
    expect(host).toContain('isExternalResumePrincipal(principal.id)');
    expect(host).toContain('authorizeExternalResume(req, project, localHostId(), conversationHistory)');
    expect(host).toContain('(!req.resumeSessionId || externalResume)');
    expect(host).toContain('...(externalResume ? { externalResume: true as const } : {})');
  });
});
