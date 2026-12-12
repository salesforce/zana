import { describe, expect, it } from 'vitest';
import { PEER_DIALOG_PREVIEW_CHARS, peerDeliverDetail } from '../peer-deliver-dialog.js';

describe('peerDeliverDetail', () => {
  it('quotes a short message in full', () => {
    const out = peerDeliverDetail('Review parser.ts', 'Reviewer', false);
    expect(out).toContain('“Review parser.ts”');
    expect(out).toContain('Starts work with Reviewer’s tools and permissions.');
    expect(out).not.toContain('more characters');
    expect(out).not.toContain('Resumes');
  });
  it('truncates a long message and points to the card', () => {
    const out = peerDeliverDetail('x'.repeat(6000), 'R', false);
    expect(out).toContain(`(+${6000 - PEER_DIALOG_PREVIEW_CHARS} more characters: read the full message on the card.)`);
    expect(out.length).toBeLessThan(600);
  });
  it('mentions resuming a stopped thread', () => {
    expect(peerDeliverDetail('hi', 'R', true)).toContain('Resumes the stopped thread. Starts work');
  });
  it('flattens control characters and newlines', () => {
    const out = peerDeliverDetail('a\n\n\tb\u0007c', 'R', false);
    expect(out).toContain('“a b c”');
  });
});
