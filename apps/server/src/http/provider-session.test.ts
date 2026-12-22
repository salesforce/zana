import { describe, expect, it } from 'vitest';
import { launchModelOf, providerSessionIdState, providerSessionOf } from './provider-session.js';

describe('providerSessionOf', () => {
  it.each([
    [{ nativeConversationId: 'n1' }, { id: 'n1', kind: 'native' }],
    [{ codexSessionId: 'c1' }, { id: 'c1', kind: 'codex' }],
    [{ openCodeSessionId: 'ses_1' }, { id: 'ses_1', kind: 'opencode' }],
    [{ claudeSessionId: 'cl1' }, { id: 'cl1', kind: 'claude' }],
    [{ nativeConversationId: 'n1', claudeSessionId: 'cl1' }, { id: 'n1', kind: 'native' }]
  ])('reads %j', (fields, expected) => {
    expect(providerSessionOf({ profile: 'claude', ...fields })).toEqual(expected);
  });

  it('returns undefined when nothing is recorded or the id is empty', () => {
    expect(providerSessionOf({ profile: 'codex' })).toBeUndefined();
    expect(providerSessionOf({ profile: 'codex', codexSessionId: '' })).toBeUndefined();
  });
});

describe('providerSessionIdState', () => {
  it('is detected once an id exists, pending for a resume-capable harness, unsupported otherwise', () => {
    expect(providerSessionIdState({ profile: 'codex', codexSessionId: 'c1' })).toBe('detected');
    expect(providerSessionIdState({ profile: 'codex' })).toBe('pending');
    expect(providerSessionIdState({ profile: 'opencode-resume' })).toBe('pending');
    expect(providerSessionIdState({ profile: 'shell' })).toBe('unsupported');
    expect(providerSessionIdState({ profile: 'mastracode' })).toBe('unsupported');
  });
});

describe('launchModelOf', () => {
  it.each([
    [['--model', 'opus'], 'opus'],
    [['-m', 'gpt-5'], 'gpt-5'],
    [['--model=opus'], 'opus'],
    [['-m=gpt-5'], 'gpt-5'],
    [['--effort', 'high', '--model', 'a', 'prompt'], 'a'],
    [['--model', 'first', '--model', 'second'], 'second'],
    [['--model', 'first', '--model'], 'first'],
    [['--model=a', '-m', 'b'], 'b'],
    [['--model=  padded  '], 'padded']
  ])('parses %j as %s', (args, expected) => {
    expect(launchModelOf(args)).toBe(expected);
  });

  it.each([
    [undefined], [[]], [['--model']], [['-m']], [['--model', '--other']], [['--model=']], [['-m=']], [['--model=   ']],
    [['--models', 'x']], [['--effort', 'high']], [['model', 'x']]
  ])('finds no model in %j', (args) => {
    expect(launchModelOf(args as string[] | undefined)).toBeUndefined();
  });

  it('keeps a later empty value from resurrecting an earlier one and truncates to 128 chars', () => {
    expect(launchModelOf(['--model', 'a', '--model='])).toBeUndefined();
    expect(launchModelOf(['--model', 'x'.repeat(300)])).toHaveLength(128);
  });
});
