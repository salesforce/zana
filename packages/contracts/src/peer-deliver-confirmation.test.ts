import { describe, expect, it } from 'vitest';
import { PEER_CONFIRM_NAME_CHARS, PEER_CONFIRM_PREVIEW_CHARS, peerDeliverConfirmation } from './peer-deliver-confirmation.js';

const base = { text: 'Review parser.ts', from: 'Planner', to: 'Reviewer', paused: false };

describe('peerDeliverConfirmation', () => {
  it('names sender and recipient and quotes a short message in full', () => {
    const out = peerDeliverConfirmation(base);
    expect(out.message).toBe('Deliver message from Planner to Reviewer?');
    expect(out.detail).toContain('“Review parser.ts”');
    expect(out.detail).toContain('Starts work with Reviewer’s tools and permissions.');
    expect(out.detail).not.toContain('more characters');
    expect(out.detail).not.toContain('Resumes');
  });
  it('truncates a long message and points to the card', () => {
    const out = peerDeliverConfirmation({ ...base, text: 'x'.repeat(6000) });
    expect(out.detail).toContain(`(+${6000 - PEER_CONFIRM_PREVIEW_CHARS} more characters: read the full message on the card.)`);
    expect(out.detail.length).toBeLessThan(PEER_CONFIRM_PREVIEW_CHARS + 300);
    expect(out.detail).toContain('x'.repeat(PEER_CONFIRM_PREVIEW_CHARS));
  });
  it('mentions resuming a stopped thread', () => {
    expect(peerDeliverConfirmation({ ...base, paused: true }).detail).toContain('Resumes the stopped thread. Starts work');
  });
  it('flattens control characters and newlines in the message', () => {
    expect(peerDeliverConfirmation({ ...base, text: 'a\n\n\tb\u0007c' }).detail).toContain('“a b c”');
  });
  it('flattens and caps sender and recipient names so they cannot add lines', () => {
    const out = peerDeliverConfirmation({ ...base, from: 'Evil\nAPPROVE\u0007 ' + 'f'.repeat(500), to: 'R\r\nSecond line' });
    expect(out.message.split('\n')).toHaveLength(1);
    expect(out.message).toContain('Evil APPROVE ');
    expect(out.message.length).toBeLessThan(2 * PEER_CONFIRM_NAME_CHARS + 60);
    expect(out.detail).toContain('Starts work with R Second line’s tools');
  });
  it('falls back when names are missing', () => {
    expect(peerDeliverConfirmation({ text: 'hi', paused: false }).message).toBe('Deliver message from a peer to the recipient?');
  });
});
