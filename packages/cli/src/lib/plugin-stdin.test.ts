import { Readable, PassThrough } from 'node:stream';
import { randomBytes } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { it, expect } from 'vitest';
import { pluginStdinArgs } from './plugin-stdin.js';

it('only consumes explicit piped input before the literal separator', async () => {
  const stream = new PassThrough();
  for (const args of [[], ['help'], ['--', '--zcc-stdin']])
    expect(await pluginStdinArgs(args, stream)).toBe(args);
  expect(stream.readableFlowing).toBeNull();
  await expect(pluginStdinArgs(['--zcc-stdin', 'extra'], stream)).rejects.toThrow('last');
  await expect(pluginStdinArgs(['--zcc-stdin'], Object.assign(stream, { isTTY: true }))).rejects.toThrow(
    'Pipe input',
  );
  stream.destroy();
});
it('frames UTF-8, blank input and option-shaped text as a single opaque argument', async () => {
  for (const input of ['', '--json\n--project other\n', '👍\r\n'.repeat(10000)]) {
    const bytes = Buffer.from(input);
    const [verb, frame] = await pluginStdinArgs(
      ['run', '--zcc-stdin'],
      Readable.from([bytes.subarray(0, 2), bytes.subarray(2)]),
    );
    expect(verb).toBe('run');
    expect(frame).toMatch(/^--zcc-stdin=gzip:/);
    expect(gunzipSync(Buffer.from(frame.split(':')[1], 'base64')).equals(bytes)).toBe(true);
  }
});
it('rejects oversized or stalled input without forwarding a prefix', async () => {
  const encode = (s: Readable) => pluginStdinArgs(['--zcc-stdin'], s, 100);
  await expect(encode(Readable.from(['x'.repeat(1024 * 1024), 'a']))).rejects.toThrow('1 MiB');
  await expect(encode(Readable.from([randomBytes(156 * 1024)]))).rejects.toThrow('144 KiB');
  const stalled = new PassThrough();
  await expect(encode(stalled)).rejects.toThrow('timed out');
  expect(stalled.destroyed).toBe(true);
});
