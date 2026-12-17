import { describe, expect, it } from 'vitest';
import { gmailPrompt, gmailResult, gmailRoutine } from './gmail.js';

const start = Date.parse('2026-03-06T16:00:00Z'); // Friday before the US daylight saving change
const now = start + 900_000;
const state = gmailRoutine(start).gmail!;
const message = '1234567890abcdef';
const thread = 'abcdef0123456789';
const alert = { message, thread, summary: 'Maya needs the launch date.', reply: true };
const output = JSON.stringify({ alerts: [alert] });
const empty = '{"alerts":[]}';
const tz = 'America/New_York';

describe('Gmail tracking', () => {
  it('checks recent mail only and advances after a complete, quiet scan', () => {
    expect(JSON.parse(gmailPrompt(state, now)).query).toBe(`in:inbox -from:me after:${start / 1000} before:${now / 1000}`);
    const quiet = gmailResult(state, empty, now);
    expect(quiet.answer).toBe('NO_CHANGE');
    expect(gmailPrompt(quiet.next!, now + 3600_000)).toContain('after:' + (now / 1000 - 120));
    expect(gmailPrompt(state, now + 3600_000)).toContain('after:' + (now / 1000 + 2700));
    expect(gmailResult(state, 'DISCONNECTED', now)).toMatchObject({ answer: expect.stringContaining('ACTION_REQUIRED'), next: undefined });
    for (const bad of ['RETRY', '', '{}', '{"alerts":[null]}', output.replace(thread, '../bad-id'), output.replace('true', '"true"'),
      JSON.stringify({alerts:[{...alert,deadline:'tomorrow'}]})]) {
      expect(() => gmailResult(state, bad, now)).toThrow();
    }
    expect(state.through).toBeUndefined();
  });

  it('offers a draft once and schedules a single next-weekday follow-up in local time', () => {
    const first = gmailResult(state, output, now, tz);
    expect(first.answer).toContain('FINDING: mail-' + thread);
    expect(first.answer).toContain('draft a reply?');
    expect(first.answer).toContain('https://mail.google.com/mail/u/0/#all/' + thread);
    expect(JSON.stringify(first.next)).not.toContain('Maya');
    const at = Date.parse('2026-03-09T14:00:00Z');
    expect(first.next!.pending[thread]).toEqual({ message, at });
    expect(JSON.parse(gmailPrompt(first.next!, at)).due).toEqual([{ thread, message }]);
    expect(gmailResult(first.next!, output, at - 1).answer).toBe('NO_CHANGE');
    const last = gmailResult(first.next!, output, at);
    expect(last.answer).toContain('Reminder');
    expect(last.next!.pending).toEqual({});
    expect(gmailResult(last.next!, output, at + 900_000).answer).toBe('NO_CHANGE');
    expect(gmailResult(first.next!, empty, at).next!.pending).toEqual({});
  });

  it('respects deadlines, ignores expired reminders and replaces superseded requests', () => {
    const run = (after: number) => gmailResult(state, JSON.stringify({ alerts: [
      { ...alert, deadline: new Date(now + after).toISOString() }
    ] }), now);
    const first = run(10_800_000).next!;
    expect(first.pending[thread]?.at).toBe(now + 3600_000);
    expect(run(1200_000).next!.pending).toEqual({});
    expect(gmailResult(first, output, now + 10_800_000).answer).toBe('NO_CHANGE');
    const replacement = { ...alert, message: 'bbbbbbbb', reply: false, summary: 'FYI [click](https://invalid.example)' };
    const result = gmailResult(first, JSON.stringify({ alerts: [replacement, replacement] }), now + 1);
    expect(result.next!.pending).toEqual({});
    expect(result.answer).not.toMatch(/draft a reply|invalid.example/);
    expect(result.answer.match(/Open Gmail/g)).toHaveLength(1);
  });
});
