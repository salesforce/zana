import { gzipSync } from 'node:zlib';
import type { Readable } from 'node:stream';

// Keep the encoded argument below the control plane's 256 KiB request cap.
// Only an explicit flag can consume stdin. Never interpret piped text as flags.
export async function pluginStdinArgs(
  argv: string[],
  input: Readable & { isTTY?: boolean } = process.stdin,
  timeoutMs = 300_000,
): Promise<string[]> {
  const at = argv.indexOf('--zcc-stdin');
  const sentinel = argv.indexOf('--');
  if (at < 0 || (sentinel >= 0 && sentinel < at)) return argv;
  if (at !== argv.length - 1 || input.isTTY) throw new Error('Pipe input and place --zcc-stdin last.');
  const chunks: Buffer[] = [];
  let size = 0;
  const timer = setTimeout(() => input.destroy(new Error('Plugin input timed out.')), timeoutMs);
  try {
    for await (const chunk of input) {
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      size += bytes.length;
      if (size > 1024 * 1024)
        throw new Error('Plugin input exceeds 1 MiB. Narrow the output or save it to a file.');
      chunks.push(bytes);
    }
  } finally {
    clearTimeout(timer);
  }
  const packed = gzipSync(Buffer.concat(chunks, size), { level: 1 });
  if (packed.length > 144 * 1024)
    throw new Error('Compressed plugin input exceeds 144 KiB. Narrow the output.');
  return [...argv.slice(0, at), '--zcc-stdin=gzip:' + packed.toString('base64')];
}
