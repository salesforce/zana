import { useMemo, useState } from 'react';
import { PopoverPicklist } from '@zana-ai/zcc-ui/popover-picklist';
import { compact, formats, byteSize, inputLimit, type Format } from './compact.js';
import type { CompressionStats } from './model.js';

const examples = {
  tests:
    Array.from({ length: 80 }, (_, i) => 'PASS parser-' + i + '.test.ts').join('\n') +
    '\nFAIL session.test.ts:42\nExpected 3 attempts, received 2\nTests 1 failed | 80 passed',
  logs: 'INFO Polling worker\n'.repeat(120) + 'WARN Retry delayed\nERROR job failed at worker.ts:78',
  search:
    Array.from({ length: 80 }, (_, i) => 'src/router.ts:' + (i + 1) + ': route()').join('\n') +
    '\nsrc/app.ts:38: route()',
  diff:
    'diff --git a/router.ts b/router.ts\n--- a/router.ts\n+++ b/router.ts\n@@ -1,40 +1,40 @@\n' +
    ' unchanged\n'.repeat(39) +
    '-return false\n+return true',
};
const commands = {
  tests: 'pnpm test 2>&1',
  logs: 'cat build.log',
  search: 'rg -n route src',
  diff: 'git diff',
};
const row = { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8 } as const;
const output = {
  background: 'var(--bg-base)',
  whiteSpace: 'pre-wrap',
  overflowWrap: 'anywhere',
  overflow: 'auto',
  fontSize: 12,
  borderRadius: 8,
  padding: 12,
  maxHeight: 220,
} as const;
const muted = { color: 'var(--text-muted)', lineHeight: 1.5 };
export function CompressionPreview({ stats }: { stats: CompressionStats }) {
  const [format, setFormat] = useState<Format>('tests');
  const [paste, setPaste] = useState<string | null>(null);
  const [full, setFull] = useState(false);
  const source = paste ?? examples[format];
  const result = useMemo(() => {
    try {
      return compact(format, source);
    } catch {
      return null;
    }
  }, [format, source]);
  return (
    <section aria-label="Compression">
      <h2 style={{ fontSize: 15, margin: 0 }}>Input compression</h2>
      {stats.calls > 0 ? (
        <p style={muted}>
          {stats.compacted} of {stats.calls} piped results shortened · {stats.inputBytes.toLocaleString()}{' '}
          bytes in · {stats.outputBytes.toLocaleString()} bytes out · {stats.recoveredBytes.toLocaleString()}{' '}
          bytes retrieved since enabling or reloading.
        </p>
      ) : (
        <p style={muted}>
          Pipe noisy output through Caveman before the agent reads it. Other commands are unchanged.
        </p>
      )}
      <div style={row}>
        <PopoverPicklist
          ariaLabel="Output format"
          value={format}
          searchable={false}
          options={formats.map((value) => ({ value, label: value[0].toUpperCase() + value.slice(1) }))}
          onChange={(v) => {
            setFormat(v);
            setFull(false);
          }}
        />
        <button
          onClick={() => {
            setPaste(paste === null ? '' : null);
            setFull(false);
          }}
        >
          {paste === null ? 'Paste text' : 'Use sample'}
        </button>
      </div>
      <pre style={output}>
        {'set -o pipefail\n' + commands[format] + ' | zcc caveman compact ' + format + ' --zcc-stdin'}
      </pre>
      {paste !== null && (
        <textarea
          aria-label="Text to preview"
          placeholder="Paste output here. Preview stays in this panel."
          value={paste}
          maxLength={inputLimit}
          onChange={(e) => setPaste(e.currentTarget.value)}
          style={{ width: '100%', minHeight: 88, resize: 'vertical' }}
        />
      )}
      <div style={row}>
        <button aria-pressed={!full} onClick={() => setFull(false)}>
          Summary
        </button>
        <button aria-pressed={full} onClick={() => setFull(true)}>
          Original
        </button>
        <small aria-live="polite" style={muted}>
          {paste === null ? 'Sample' : 'Local preview'}
          {result
            ? ' · ' +
              result.originalBytes.toLocaleString() +
              ' → ' +
              byteSize(result.text).toLocaleString() +
              ' bytes before the CLI footer'
            : ''}
        </small>
      </div>
      {result ? (
        <>
          <pre tabIndex={0} aria-label="Output preview" style={output}>
            {full ? source : result.text}
          </pre>
          <small style={muted}>
            {result.compacted
              ? result.omittedLines +
                ' lines omitted · ' +
                result.clippedLines +
                ' clipped · ' +
                result.omittedDiagnostics +
                ' priority lines omitted.'
              : 'Kept in full.'}
          </small>
        </>
      ) : (
        <p role="alert">Use plain text up to 1 MiB and 100,000 lines.</p>
      )}
      <p style={muted}>
        Keep secrets out of the pipe. Shortened originals stay in plugin memory for up to 10 minutes. Use the
        returned <code>show</code> command to inspect them.
      </p>
    </section>
  );
}
