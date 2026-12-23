import { describe, expect, it } from 'vitest';
import {
  appendBoundedTerminalOutput,
  PRODUCT_TERMINAL_OUTPUT_MAX_BYTES,
  terminalOutputSlice
} from './terminal-output-buffer.js';

describe('bounded terminal output', () => {
  it('appends until the cap then drops from the front', () => {
    const first = appendBoundedTerminalOutput(undefined, 'hello ', 10);
    expect(first).toEqual({ text: 'hello ', truncated: false });
    const second = appendBoundedTerminalOutput(first, 'world!!', 10);
    expect(second.truncated).toBe(true);
    expect(Buffer.byteLength(second.text, 'utf8')).toBeLessThanOrEqual(10);
    expect(second.text.endsWith('world!!')).toBe(true);
  });

  it('tails a prefix of the buffer', () => {
    const buffer = { text: 'abcdef', truncated: false };
    expect(terminalOutputSlice(buffer, 3)).toEqual({ text: 'def', truncated: true });
    expect(terminalOutputSlice(undefined)).toEqual({ text: '', truncated: false });
  });

  it('uses the product cap by default', () => {
    expect(PRODUCT_TERMINAL_OUTPUT_MAX_BYTES).toBe(256 * 1024);
  });
});

it('does not inflate a byte cap or corrupt UTF-8 while trimming scrollback', () => {
  const text = '🙂é';
  for (let limit = 0; limit < 7; limit++) {
    const appended = appendBoundedTerminalOutput(undefined, text, limit);
    const tailed = terminalOutputSlice({ text, truncated: false }, limit);
    for (const result of [appended, tailed]) {
      expect(Buffer.byteLength(result.text)).toBeLessThanOrEqual(limit);
      expect(result.text).not.toContain('�');
    }
  }
});

it('matches byte-based replay when short frames displace partial or unmatched code points', () => {
  const frames = ['01234', 'é', '⌚', '🚀', '\x1b[3m', '\0', '\ud800', '\udc00', '中\udfff', 'X'.repeat(50_000)];
  for (const limit of [0, 1, 3, 4, 7, 15, 33, 256, 33_000]) {
    let tail: ReturnType<typeof appendBoundedTerminalOutput> | undefined;
    for (const frame of [...frames, ...frames.slice(0, -1)]) {
      const expected = terminalOutputSlice({ text: (tail?.text ?? '') + frame, truncated: tail?.truncated ?? false }, limit);
      tail = appendBoundedTerminalOutput(tail, frame, limit);
      expect(tail).toEqual(expected);
    }
  }
});
