// Operator-side benchmark code only. No candidate source is imported into Node or Zana.
import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, isAbsolute } from 'node:path';
import { randomUUID } from 'node:crypto';
import { grade } from './cases.mjs';

const MAX_BYTES = 64 * 1024;
const validText = (text) => typeof text === 'string' && Buffer.byteLength(text) <= MAX_BYTES;
const flags = [
  'run',
  '--no-config',
  '--no-prompt',
  '--no-remote',
  '--no-npm',
  '--no-lock',
  '--cached-only',
  '--v8-flags=--max-old-space-size=64',
  '-',
];

// The Deno entry point is fixed. It imports only a data URL, with no permissions,
// in a fresh directory. No answer keys or provider configuration are sent.
async function probe(source, task, { deno, signal, timeoutMs = 3000 }) {
  if (!deno || !isAbsolute(deno)) throw Error('Supply an absolute path to the Deno 2 executable');
  const dir = await mkdtemp(join(tmpdir(), 'caveman-evaluate-'));
  const marker = randomUUID();
  const script = [
    'const write=console.log.bind(console), encode=JSON.stringify.bind(JSON);',
    'const finish=values=>write(' + JSON.stringify(marker) + '+encode(values));',
    'try {',
    'const mod=await import("data:text/javascript;base64,' + Buffer.from(source).toString('base64') + '");',
    'const outputs=[];',
    'for (const input of ' + JSON.stringify(task.checks.map(([input]) => input)) + ') {',
    'outputs.push(await mod[' + JSON.stringify(task.name) + '](input));',
    '} finish(outputs);',
    '} catch {finish(null)}',
  ].join('\n');
  try {
    return await new Promise((resolve, reject) => {
      const child = execFile(
        deno,
        flags,
        {
          cwd: dir,
          windowsHide: true,
          timeout: timeoutMs,
          signal,
          killSignal: 'SIGKILL',
          maxBuffer: MAX_BYTES,
          env: {
            HOME: dir,
            DENO_DIR: join(dir, 'cache'),
            DENO_NO_UPDATE_CHECK: '1',
            DENO_NO_PROMPT: '1',
            NO_COLOR: '1',
          },
        },
        (error, stdout) => {
          if (signal?.aborted) return reject(signal.reason);
          if (error) {
            if (error.killed || error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') return resolve(null);
            return reject(Error('Isolated evaluator unavailable or exited unexpectedly'));
          }
          if (!stdout.startsWith(marker)) return resolve(null);
          try {
            resolve(JSON.parse(stdout.slice(marker.length)));
          } catch {
            resolve(null);
          }
        },
      );
      child.stdin.on('error', () => {
        /* Child exit is handled above. */
      });
      child.stdin.end(script);
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export async function evaluate(task, { files, reply }, options = {}) {
  if (!validText(reply) || !files || typeof files !== 'object' || Array.isArray(files))
    throw Error('Incomplete candidate');
  const names = Object.keys(files);
  if (
    names.length > 12 ||
    names.some((name) => !/^[a-zA-Z0-9_.-]{1,100}$/.test(name) || !validText(files[name]))
  )
    throw Error('Unsupported candidate file set');
  const changed = [...new Set([...Object.keys(task.files), ...names])].filter(
    (name) =>
      !Object.hasOwn(files, name) || !Object.hasOwn(task.files, name) || task.files[name] !== files[name],
  );
  if (task.required) return { automatic: grade(task, { changed, reply }), changed };
  if (changed.length !== 1 || changed[0] !== 'main.mjs' || !Object.hasOwn(files, 'main.mjs'))
    return { automatic: false, changed };
  const values = await probe(files['main.mjs'], task, options);
  return { automatic: grade(task, { changed, values }), changed };
}
