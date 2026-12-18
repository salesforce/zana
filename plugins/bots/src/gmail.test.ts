import { describe, expect, it } from 'vitest';
import { gmailDeliveryEvents, gmailNeedsSignIn } from './gmail.js';
import type { BotRoutine } from './model.js';

describe('Gmail notifications', () => {
  it('recognizes pre-upgrade sign-in notices without interpreting ordinary mail or provider errors', () => {
    const routine: BotRoutine = { id: 'mail', prompt: 'Check Gmail', name: 'Mail', cron: '*/15 * * * *', enabled: true };
    const lastResult = "I couldn't check Gmail because the Google Workspace connector isn't signed in.";
    expect(gmailNeedsSignIn({ ...routine, lastResult })).toBe(false);
    expect(gmailNeedsSignIn({ ...routine, lastResult, lastAlert: 'pending' })).toBe(true);
    for (const [error, expected] of [
      ['Google Workspace isn’t connected.', true], ['Gmail failed. Reconnect your account.', true],
      ['Gmail search timed out', false], ['Sign in to the model provider', false]
    ] as const) {
      expect(gmailNeedsSignIn({ ...routine, runs: [{ at: 1, status: 'failed', error }] })).toBe(expected);
    }
  });

  it('recognizes mail across reordered batches and rejects invalid event lists', () => {
    const routine: BotRoutine = { id: 'mail', prompt: 'Check Gmail', name: 'Mail', cron: '*/15 * * * *', enabled: true };
    const thread = 'abcdef0123456789';
    const link = 'https://mail.google.com/mail/u/0/#all/' + thread;
    const batch = link + ' https://mail.google.com/mail/#inbox/aaaaaaaa';
    routine.gmailEvents = gmailDeliveryEvents(routine, batch, 'new-bbbbbbbb reminder-cccccccc');
    expect(gmailDeliveryEvents(routine, batch, 'reminder-cccccccc new-bbbbbbbb')).toBeUndefined();
    expect(gmailDeliveryEvents(routine, link)).toBeUndefined();
    expect(gmailDeliveryEvents(routine, link, 'new-dddddddd')).toContain('new-dddddddd');
    for (const ids of ['new-bbbbbbbb', 'new-invalid new-dddddddd', 'new-aaaaaaaa new-aaaaaaaa']) {
      expect(() => gmailDeliveryEvents(routine, batch, ids)).toThrow();
    }
  });
});
