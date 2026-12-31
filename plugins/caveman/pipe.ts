import type { CompressionStats } from './model.js';
import { randomUUID } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { byteSize, compact, inputLimit, isFormat } from './compact.js';

const prefix = '--zcc-stdin=gzip:';
const lifetime = 10 * 60_000;
const pageSize = 16000;
type Scope = { projectId: string; threadId?: string; hostId?: string };
type Entry = Scope & { source: string; expires: number };

function decode(value: string | undefined) {
  if (!value?.startsWith(prefix))
    throw Error('Pipe UTF-8 output with --zcc-stdin last. Use a current Zana CLI.');
  const encoded = value.slice(prefix.length);
  if (encoded.length > 196608 || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded))
    throw Error('Invalid or oversized input.');
  try {
    const bytes = gunzipSync(Buffer.from(encoded, 'base64'), { maxOutputLength: inputLimit });
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw Error('Expected complete UTF-8 text up to 1 MiB.');
  }
}

function page(source: string, offset: number) {
  if (
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    offset >= source.length ||
    /[\uDC00-\uDFFF]/.test(source[offset])
  )
    throw Error('Invalid offset. Use the next offset from the previous page.');
  let end = Math.min(source.length, offset + pageSize);
  if (end < source.length && /[\uDC00-\uDFFF]/.test(source[end])) end--;
  return { text: source.slice(offset, end), next: end === source.length ? null : end };
}

// Preserve line endings. A range never falls through to an unrelated page.
function lineRange(source: string, range: string) {
  const match = /^([1-9]\d{0,5})-([1-9]\d{0,5})$/.exec(range);
  if (!match) throw Error('Use --lines FIRST-LAST with one-based line numbers.');
  const first = Number(match[1]),
    last = Number(match[2]);
  const lines = source.split('\n');
  const count = lines.length - Number(source.endsWith('\n'));
  if (first > last || last > count) throw Error('Line range outside the original.');
  const text = lines.slice(first - 1, last).join('\n') + (last < lines.length ? '\n' : '');
  if (text.length > pageSize) throw Error('Range too large. Use a smaller range or show ID [offset].');
  return { text, next: null };
}

export function createPipe() {
  const usage = new Map<string, CompressionStats>();
  const stats = (id: string): CompressionStats => ({
    ...(usage.get(id) ?? { calls: 0, compacted: 0, inputBytes: 0, outputBytes: 0, recoveredBytes: 0 }),
  });
  function record(id: string, inputBytes: number, outputBytes: number, compacted: boolean) {
    const current = stats(id);
    if (!usage.has(id) && usage.size >= 512) usage.delete(usage.keys().next().value!);
    usage.set(id, {
      ...current,
      calls: current.calls + 1,
      compacted: current.compacted + Number(compacted),
      inputBytes: current.inputBytes + inputBytes,
      outputBytes: current.outputBytes + outputBytes,
    });
  }
  const originals = new Map<string, Entry>();
  function clear(projectId?: string, threadId?: string) {
    if (!threadId) {
      if (projectId) usage.delete(projectId);
      else usage.clear();
    }
    for (const [id, row] of originals)
      if ((!projectId || projectId === row.projectId) && (!threadId || threadId === row.threadId))
        originals.delete(id);
  }
  function expire() {
    const now = Date.now();
    for (const [id, row] of originals) if (row.expires <= now) originals.delete(id);
  }
  function run(scope: Scope, argv: string[], json: boolean) {
    expire();
    const [verb, value, arg] = argv;
    if (verb === 'show') {
      if (
        arg === '--lines'
          ? argv.length !== 4
          : argv.length > 3 || (arg !== undefined && !/^\d{1,7}$/.test(arg))
      )
        throw Error('Use show ID [offset] or show ID --lines FIRST-LAST.');
      const row = originals.get(value);
      if (
        !row ||
        row.projectId !== scope.projectId ||
        row.threadId !== scope.threadId ||
        row.hostId !== scope.hostId
      )
        throw Error('Original unavailable in this scope or expired.');
      const result = arg === '--lines' ? lineRange(row.source, argv[3]) : page(row.source, Number(arg ?? 0));
      const stdout = json ? JSON.stringify(result) + '\n' : result.text;
      const totals = usage.get(scope.projectId);
      if (totals) totals.recoveredBytes += byteSize(stdout);
      return {
        exitCode: 0,
        stdout,
        ...(result.next !== null && !json
          ? { stderr: 'Next: zcc caveman show ' + value + ' ' + result.next + '\n' }
          : {}),
      };
    }
    if (argv.length !== 3 || !isFormat(value)) throw Error('Use compact tests|logs|search|diff --zcc-stdin.');
    const source = decode(arg);
    const result = compact(value, source);
    if (!result.compacted) {
      const stdout = json ? JSON.stringify({ ...result, reference: null }) + '\n' : source;
      record(scope.projectId, result.originalBytes, byteSize(stdout), false);
      return { exitCode: 0, stdout };
    }
    const reference = randomUUID();
    const expires = Date.now() + lifetime;
    const warnings = [
      result.omittedDiagnostics ? result.omittedDiagnostics + ' priority lines omitted' : '',
      result.clippedLines ? result.clippedLines + ' clipped' : '',
    ].filter(Boolean);
    const message =
      '[' +
      value +
      ' · ' +
      result.omittedLines +
      '/' +
      result.originalLines +
      ' lines omitted' +
      (warnings.length ? ' · ' + warnings.join(' · ') : '') +
      ']\n' +
      result.text +
      '\nOriginal (up to 10 min): zcc caveman show ' +
      reference +
      '\n';
    const stdout = json ? JSON.stringify({ ...result, reference, expires }) + '\n' : message;
    record(scope.projectId, result.originalBytes, byteSize(stdout), true);
    if (originals.size >= 16) originals.delete(originals.keys().next().value!);
    originals.set(reference, { ...scope, source, expires });
    return { exitCode: 0, stdout };
  }
  return { run, expire, clear, stats };
}
