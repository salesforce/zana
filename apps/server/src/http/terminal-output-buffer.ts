export const PRODUCT_TERMINAL_OUTPUT_MAX_BYTES = 256 * 1024;

export interface BoundedTerminalOutput {
  text: string;
  truncated: boolean;
}

export function appendBoundedTerminalOutput(
  current: BoundedTerminalOutput | undefined,
  chunk: string,
  maxBytes = PRODUCT_TERMINAL_OUTPUT_MAX_BYTES
): BoundedTerminalOutput {
  const next = `${current?.text ?? ''}${chunk}`;
  const overflow = Buffer.byteLength(next) - maxBytes;
  if (overflow <= 0) return { text: next, truncated: current?.truncated ?? false };

  // In steady state a short frame evicts just a few characters. Avoid a
  // full UTF-8 encode/decode of the retained 256 KiB on every append.
  if (overflow <= 32 * 1024 && Number.isSafeInteger(maxBytes) && maxBytes >= 0) {
    let start = 0;
    for (let dropped = 0; dropped < overflow;) {
      const code = next.codePointAt(start)!;
      dropped += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
      start += code < 0x10000 ? 1 : 2;
    }
    // The old UTF-8 round trip also replaced unpaired surrogates when
    // trimming. Use the native string operation on Node 22 and Electron.
    const tail = next.slice(start) as string & { toWellFormed?: () => string };
    return { text: tail.toWellFormed?.() ?? Buffer.from(tail).toString(), truncated: true };
  }
  return { text: utf8Tail(Buffer.from(next), maxBytes), truncated: true };
}

export function terminalOutputSlice(
  buffer: BoundedTerminalOutput | undefined,
  tailBytes?: number
): BoundedTerminalOutput {
  const text = buffer?.text ?? '';
  const truncated = buffer?.truncated ?? false;
  if (tailBytes === undefined || !Number.isFinite(tailBytes) || tailBytes < 0) {
    return { text, truncated };
  }
  const encoded = Buffer.from(text, 'utf8');
  if (encoded.byteLength <= tailBytes) return { text, truncated };
  return {
    text: utf8Tail(encoded, tailBytes),
    truncated: true
  };
}

/** Discard an incomplete leading code point instead of emitting replacement bytes. */
function utf8Tail(bytes: Buffer, requested: number): string {
  const limit = Math.max(0, Math.floor(requested));
  let start = Math.max(0, bytes.length - limit);
  while (start < bytes.length && (bytes[start]! & 0xc0) === 0x80) start++;
  return bytes.subarray(start).toString('utf8');
}
