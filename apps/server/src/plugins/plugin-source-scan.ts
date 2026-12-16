import { readFile, readdir, realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { isWithin } from '@zana-ai/zcc-path-confine';
import type { PluginSandboxGrants } from '@zana-ai/zcc-domain';
import { declaresSandboxGrants } from './plugin-sandbox.js';

/**
 * Static scan for plugin worker code that reaches beyond its declared `zcc.sandbox` grants (H7 S6, #1150). It runs
 * before a plugin does: at local-folder install and in `scripts/plugin-sandbox-lint.ts`. It is a tripwire for honest
 * mistakes and lazy over-reach, NOT a security boundary; the OS sandbox is the boundary.
 *
 * What is scanned: the files reachable from `zcc.server` through relative `import`/`export ... from`/`require`/`import()`
 * with a literal specifier (other process entries `zcc.app`, `zcc.host`, `zcc.pty` and tests are never reached). With no
 * readable `package.json` or server entry every non-test source file under the root is scanned instead.
 * Dependencies in `node_modules` are not scanned.
 *
 * Method: a small tokenizer blanks comments, regex literals and string/template text (keeping line numbers), then regexes
 * run over the blanked code, reading literals back from the original text. No AST: the repo's TypeScript 7 has no JS
 * compiler API and no JS parser is a direct dependency.
 *
 * Capabilities: `exec` (process-spawning modules, Bun.spawn, spawn-family calls), `fs` (fs calls whose first argument is a
 * literal absolute or `~` path outside scratch dirs, and any `homedir()`/`HOME` use), `net` (fetch, http(s)/net/tls/dgram/
 * dns/ws/undici/axios/got imports, WebSocket), `dynamic-code` (the eval family, the Function constructor, `vm`, a
 * `require`/`import()` whose specifier is not a single string literal), `addon` (`.node` files, `process.dlopen`, known
 * native packages).
 *
 * `declared` is true when grants cover it: exec when the literal command's basename is in `grants.exec` (a non-literal
 * command is covered by any non-empty `exec`); net when `grants.net === true`; fs when the literal sits under a granted
 * root (`~/` is expanded), a home lookup is covered by any granted root under home. `dynamic-code` and `addon` have no
 * grant and are never declared. An exception-only block (`exception` set and no grant field) keeps the legacy profile, so
 * every finding counts as declared; a block that declares grants is checked against them even with an `exception` beside
 * them. fs reads are covered by `fs.read` or `fs.write` roots, fs writes only by `fs.write` roots. No block at all means
 * nothing is declared (callers decide whether to scan at all).
 *
 * KNOWN MISSES (by design, not fixable without full data flow): aliased or computed names (`const s = cp['spa'+'wn']`,
 * `const { spawn: run } = ...`, `globalThis['ev'+'al']`), paths built at runtime (`join(root, '..', '..')`, env-derived
 * paths, relative literals that climb out), `require` obtained under another name (`createRequire(...)` bound to a name
 * other than `require`), code inside template-literal `${}` text that is itself a string, code run from strings, imports
 * hidden behind a dynamically built function, native modules loaded by a dependency, bundled or minified code (flagged
 * only when it matches), calls through `ctx`/`api` facades (`api.fetch`), shell strings that start another binary (a
 * pipeline is matched on its first word), and regex-literal detection errors after unusual punctuation. Unreadable or
 * over-size (2 MiB) files are reported as an undeclared `dynamic-code` finding rather than skipped.
 */

export type SourceCapability = 'exec' | 'fs' | 'net' | 'dynamic-code' | 'addon';
export type Finding = { file: string; line: number; capability: SourceCapability; declared: boolean; detail: string };

const MAX_FILES = 2_000;
const MAX_FILE_BYTES = 2 * 1024 * 1024;
const SOURCE_EXT = /\.(?:[cm]?[jt]s|[jt]sx)$/u;
const TEST_FILE = /(?:\.(?:test|spec)\.[^/]+$|(?:^|\/)(?:__tests__|__mocks__|node_modules|\.git)(?:\/|$))/u;
const RESOLVE_EXT = ['', '.ts', '.tsx', '.mts', '.cts', '.js', '.mjs', '.cjs', '.jsx'];
const EXEC_MODULES = new Set(['child_process', 'execa', 'cross-spawn', 'shelljs', 'node-pty']);
const NET_MODULES = new Set(['http', 'https', 'http2', 'net', 'tls', 'dgram', 'dns', 'dns/promises', 'ws', 'undici', 'node-fetch', 'axios', 'got', 'socket.io-client']);
const ADDON_MODULES = new Set(['better-sqlite3', 'node-gyp-build', 'bindings', 'ffi-napi', 'koffi']);
const SCRATCH_PREFIXES = ['/tmp', '/private/tmp', '/var/folders', '/private/var/folders', '/dev'];

/** Blank comments, regex literals and string/template text; keep quotes, code and every newline so offsets and lines line up. */
export function blankNonCode(src: string): string {
  const out = src.split('');
  const blank = (from: number, to: number) => { for (let k = from; k < to; k++) if (src[k] !== '\n') out[k] = ' '; };
  const templates: number[] = [];
  let depth = 0;
  let prev = '';
  let prevWord = '';
  let i = 0;
  const readTemplate = (start: number): number => {
    let k = start;
    while (k < src.length) {
      const c = src[k];
      if (c === '\\') { k += 2; continue; }
      if (c === '`') { blank(start, k); return k + 1; }
      if (c === '$' && src[k + 1] === '{') { blank(start, k + 2); templates.push(depth); depth++; return k + 2; }
      k++;
    }
    blank(start, k);
    return k;
  };
  while (i < src.length) {
    const c = src[i]!;
    const next = src[i + 1];
    if (c === '/' && next === '/') { const end = src.indexOf('\n', i); const to = end < 0 ? src.length : end; blank(i, to); i = to; continue; }
    if (c === '/' && next === '*') { const end = src.indexOf('*/', i + 2); const to = end < 0 ? src.length : end + 2; blank(i, to); i = to; continue; }
    if (c === '"' || c === "'") {
      let k = i + 1;
      while (k < src.length && src[k] !== c && src[k] !== '\n') k += src[k] === '\\' ? 2 : 1;
      blank(i + 1, Math.min(k, src.length));
      i = Math.min(k + 1, src.length); prev = c; prevWord = ''; continue;
    }
    if (c === '`') { i = readTemplate(i + 1); prev = '`'; prevWord = ''; continue; }
    if (c === '/') {
      const regexStart = prev === '' || '(,=:[!&|?{};+-*%<>~^'.includes(prev) || ['return', 'typeof', 'case', 'in', 'of', 'delete', 'void', 'throw'].includes(prevWord);
      if (regexStart) {
        let k = i + 1; let inClass = false;
        while (k < src.length && src[k] !== '\n') {
          const d = src[k]!;
          if (d === '\\') { k += 2; continue; }
          if (d === '[') inClass = true; else if (d === ']') inClass = false; else if (d === '/' && !inClass) break;
          k++;
        }
        if (src[k] === '/') { blank(i + 1, k); i = k + 1; prev = '/'; prevWord = ''; continue; }
      }
    }
    if (c === '{') depth++;
    else if (c === '}') {
      if (templates.length && templates[templates.length - 1] === depth - 1) {
        templates.pop(); depth--;
        i = readTemplate(i + 1); prev = '`'; prevWord = ''; continue;
      }
      depth--;
    }
    if (/\s/u.test(c)) { i++; continue; }
    if (/[\w$]/u.test(c)) { prevWord = /[\w$]/u.test(prev) ? prevWord + c : c; } else prevWord = '';
    prev = c; i++;
  }
  return out.join('');
}

function lineAt(starts: number[], index: number): number {
  let lo = 0; let hi = starts.length - 1;
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (starts[mid]! <= index) lo = mid; else hi = mid - 1; }
  return lo + 1;
}

/** Text of a literal opening at `quoteIndex` in the ORIGINAL source; undefined when it is not a plain literal (interpolation, newline). */
function literalAt(src: string, quoteIndex: number): string | undefined {
  const q = src[quoteIndex];
  if (q !== '"' && q !== "'" && q !== '`') return undefined;
  let k = quoteIndex + 1; let text = '';
  while (k < src.length && src[k] !== q) {
    if (src[k] === '\n' && q !== '`') return undefined;
    if (q === '`' && src[k] === '$' && src[k + 1] === '{') return undefined;
    if (src[k] === '\\') { text += src[k + 1] ?? ''; k += 2; continue; }
    text += src[k]; k++;
  }
  return src[k] === q ? text : undefined;
}

/** Index of the `)` closing the `(` at `open`, in blanked code. */
function closeParen(code: string, open: number): number {
  let depth = 0;
  for (let k = open; k < code.length; k++) {
    if (code[k] === '(') depth++;
    else if (code[k] === ')' && --depth === 0) return k;
  }
  return code.length;
}

/** A block that only explains an exception keeps the legacy profile; one that declares any grant is held to it. Same predicate as the sandbox launch. */
const isExceptionOnly = (grants: PluginSandboxGrants | undefined): boolean => grants?.exception !== undefined && !declaresSandboxGrants(grants);

const expandHome = (path: string, home: string) => path === '~' ? home : path.startsWith('~/') ? join(home, path.slice(2)) : path;

/** The literal second argument of a call whose first argument is the string literal opening at `quoteAt`, if there is one. */
function secondLiteralArg(code: string, src: string, quoteAt: number): string | undefined {
  const close = code.indexOf(code[quoteAt]!, quoteAt + 1);
  if (close < 0) return undefined;
  const rest = code.slice(close + 1);
  const comma = rest.match(/^\s*,\s*(['"`])/u);
  return comma ? literalAt(src, close + 1 + comma[0].length - 1) : undefined;
}

export interface SourceAnalysis { findings: Finding[]; relativeSpecifiers: string[] }

/** Scan one file's text. Pure: used by `scanPluginSource` and directly by tests. */
export function analyseSource(src: string, file: string, grants: PluginSandboxGrants | undefined, home = homedir()): SourceAnalysis {
  const code = blankNonCode(src);
  const starts = [0];
  for (let i = 0; i < src.length; i++) if (src[i] === '\n') starts.push(i + 1);
  const legacy = isExceptionOnly(grants);
  const execNames = new Set((grants?.exec ?? []).map((entry) => basename(entry)));
  const writeRoots = (grants?.fs?.write ?? []).map((entry) => expandHome(entry, home));
  const readRoots = [...(grants?.fs?.read ?? []).map((entry) => expandHome(entry, home)), ...writeRoots];
  const findings: Finding[] = [];
  const relativeSpecifiers: string[] = [];
  const seen = new Set<string>();
  const add = (index: number, capability: SourceCapability, declared: boolean, detail: string) => {
    const line = lineAt(starts, index);
    const key = `${line}:${capability}:${detail}`;
    if (seen.has(key)) return;
    seen.add(key);
    findings.push({ file, line, capability, declared: legacy || declared, detail });
  };
  const execDeclaredBlanket = execNames.size > 0;
  let execBound = false;

  const onSpecifier = (index: number, spec: string) => {
    const bare = spec.startsWith('node:') ? spec.slice(5) : spec;
    if (spec.endsWith('.node')) return add(index, 'addon', false, `loads native addon ${spec}`);
    if (spec.startsWith('.')) { relativeSpecifiers.push(spec); return; }
    if (EXEC_MODULES.has(bare)) { execBound = true; return add(index, 'exec', execDeclaredBlanket, `imports ${spec}`); }
    if (NET_MODULES.has(bare)) return add(index, 'net', grants?.net === true, `imports ${spec}`);
    if (bare === 'vm') return add(index, 'dynamic-code', false, `imports ${spec}`);
    if (ADDON_MODULES.has(bare)) return add(index, 'addon', false, `imports native package ${spec}`);
  };

  // Static imports and re-exports.
  for (const m of code.matchAll(/(?<![.\w$])(?:import|export)\b[^;'"`()]*?\bfrom\s*(['"`])/gu)) {
    const spec = literalAt(src, m.index + m[0].length - 1);
    if (spec !== undefined) onSpecifier(m.index, spec);
  }
  for (const m of code.matchAll(/(?<![.\w$])import\s*(['"`])/gu)) {
    const spec = literalAt(src, m.index + m[0].length - 1);
    if (spec !== undefined) onSpecifier(m.index, spec);
  }
  // require(...) and import(...): literal specifier, otherwise dynamic code.
  for (const m of code.matchAll(/(?<![.\w$])(require|import)\s*\(/gu)) {
    const open = m.index + m[0].length - 1;
    const close = closeParen(code, open);
    const lead = code.slice(open + 1, close).search(/\S/u);
    const first = lead < 0 ? -1 : open + 1 + lead;
    const spec = first >= 0 && /['"`]/u.test(code[first]!) ? literalAt(src, first) : undefined;
    const end = spec === undefined ? -1 : code.indexOf(code[first]!, first + 1);
    const rest = end < 0 ? '' : code.slice(end + 1, close).trim();
    if (spec !== undefined && (rest === '' || rest.startsWith(','))) onSpecifier(m.index, spec);
    else add(m.index, 'dynamic-code', false, `${m[1]}() with a non-literal specifier`);
  }
  for (const m of code.matchAll(/\bprocess\s*\.\s*dlopen\b/gu)) add(m.index, 'addon', false, 'calls process.dlopen');

  // Process-spawning calls, only in files that import a spawning module.
  const spawnCall = /(?:(?<![.\w$])(spawn|spawnSync|execFile|execFileSync|execSync|fork|exec)|\.\s*(spawn|spawnSync|execFile|execFileSync|execSync|fork))\s*\(/gu;
  for (const m of code.matchAll(spawnCall)) {
    const name = m[1] ?? m[2]!;
    const open = m.index + m[0].length - 1;
    if (!execBound || (m[2] && /\bBun\s*$/u.test(code.slice(Math.max(0, m.index - 8), m.index)))) continue;
    const lead = code.slice(open + 1).search(/\S/u);
    const cmd = lead < 0 ? undefined : literalAt(src, open + 1 + lead);
    // spawn, execFile and fork take one executable path (spaces included); only exec and execSync run a shell command line.
    const bin = cmd === undefined ? undefined : name === 'exec' || name === 'execSync' ? cmd.trim().split(/\s+/u)[0] : cmd.trim();
    const covered = bin === undefined ? execDeclaredBlanket : execNames.has(basename(bin));
    add(m.index, 'exec', covered, bin === undefined ? `${name}() with a non-literal command` : `${name}(${JSON.stringify(bin)})`);
  }
  for (const m of code.matchAll(/(?<![.\w$])Bun\s*\.\s*spawn(?:Sync)?\s*\(|(?<![.\w$])new\s+Deno\s*\.\s*Command\s*\(/gu)) {
    add(m.index, 'exec', execDeclaredBlanket, `${m[0].replace(/\s+/gu, '').replace(/\($/u, '')}()`);
  }

  // net.
  for (const m of code.matchAll(/(?<![.\w$])fetch\s*\(|\bglobalThis\s*\.\s*fetch\b/gu)) add(m.index, 'net', grants?.net === true, 'calls fetch()');
  for (const m of code.matchAll(/(?<![.\w$])new\s+(WebSocket|EventSource)\s*\(|(?<![.\w$])XMLHttpRequest\b/gu)) add(m.index, 'net', grants?.net === true, `uses ${m[1] ?? 'XMLHttpRequest'}`);

  // dynamic code.
  for (const m of code.matchAll(/(?<![.\w$])eval\s*\(/gu)) add(m.index, 'dynamic-code', false, 'calls the eval function');
  for (const m of code.matchAll(/(?<![.\w$])(?:new\s+)?Function\s*\(/gu)) add(m.index, 'dynamic-code', false, 'calls the Function constructor');

  // fs outside the plugin root and data dir.
  const fsCall = /(?<![\w$])(readFile|readFileSync|writeFile|writeFileSync|appendFile|appendFileSync|createReadStream|createWriteStream|readdir|readdirSync|stat|statSync|lstat|lstatSync|mkdir|mkdirSync|rm|rmSync|rmdir|rmdirSync|unlink|unlinkSync|rename|renameSync|copyFile|copyFileSync|cp|cpSync|open|openSync|access|accessSync|existsSync|opendir|opendirSync|realpath|realpathSync|symlink|symlinkSync|chmod|chmodSync|utimes|watch|readlink|readlinkSync)\s*\(\s*(['"`])/gu;
  const covered = (abs: string, access: 'read' | 'write') => (access === 'write' ? writeRoots : readRoots).some((root) => isWithin(abs, root));
  const checkFs = (index: number, literal: string, access: 'read' | 'write') => {
    if (!(isAbsolute(literal) || literal === '~' || literal.startsWith('~/'))) return;
    const abs = expandHome(literal, home);
    if (SCRATCH_PREFIXES.some((prefix) => abs === prefix || abs.startsWith(`${prefix}/`))) return;
    add(index, 'fs', covered(abs, access), `${access === 'write' ? 'writes' : 'touches'} ${literal}`);
  };
  for (const m of code.matchAll(fsCall)) {
    const quoteAt = m.index + m[0].length - 1;
    const literal = literalAt(src, quoteAt);
    if (literal === undefined) continue;
    const op = m[1]!;
    const second = secondLiteralArg(code, src, quoteAt);
    // The first argument is the source for rename (it is removed), copy and symlink targets; writes need `fs.write`.
    const opensForWrite = (op === 'open' || op === 'openSync') && second !== undefined && /[wa+]/u.test(second);
    const writesFirst = /^(?:write|append|createWrite|mkdir|rm|rmdir|unlink|rename|chmod|utimes)/u.test(op) || opensForWrite;
    checkFs(m.index, literal, writesFirst ? 'write' : 'read');
    if (/^(?:rename|copyFile|cp)/u.test(op) && second !== undefined) checkFs(m.index, second, 'write');
    if (/^symlink/u.test(op) && second !== undefined) checkFs(m.index, second, 'write');
  }
  const underHome = [...readRoots, ...writeRoots].some((root) => isWithin(root, home));
  for (const m of code.matchAll(/(?<![.\w$])homedir\s*\(|\bos\s*\.\s*homedir\s*\(|\bprocess\s*\.\s*env\s*\.\s*(?:HOME|USERPROFILE)\b/gu)) {
    add(m.index, 'fs', underHome, 'reads the home directory');
  }
  for (const m of code.matchAll(/\bprocess\s*\.\s*env\s*\[\s*(['"])/gu)) {
    const name = literalAt(src, m.index + m[0].length - 1);
    if (name === 'HOME' || name === 'USERPROFILE') add(m.index, 'fs', underHome, 'reads the home directory');
  }
  return { findings, relativeSpecifiers };
}

async function resolveRelative(from: string, spec: string, base: string): Promise<string | undefined> {
  const target = resolve(dirname(from), spec);
  const stems = [target];
  const jsExt = target.match(/\.([cm]?)js$/u);
  if (jsExt) stems.push(target.slice(0, -jsExt[0].length) + `.${jsExt[1]}ts`, target.slice(0, -jsExt[0].length) + '.tsx');
  const candidates = stems.flatMap((stem) => [...RESOLVE_EXT.map((ext) => stem + ext), ...RESOLVE_EXT.slice(1).map((ext) => join(stem, `index${ext}`))]);
  for (const candidate of candidates) {
    try {
      const real = await realpath(candidate);
      if (!isWithin(real, base)) continue;
      if ((await stat(real)).isFile() && SOURCE_EXT.test(real)) return real;
    } catch { /* try the next candidate */ }
  }
  return undefined;
}

async function serverEntry(base: string): Promise<string | undefined> {
  try {
    const pkg = JSON.parse(await readFile(join(base, 'package.json'), 'utf8')) as { zcc?: { server?: unknown } };
    const entry = pkg.zcc?.server;
    if (typeof entry !== 'string') return undefined;
    return await resolveRelative(join(base, 'package.json'), entry.startsWith('.') ? entry : `./${entry}`, base);
  } catch { return undefined; }
}

async function walkSources(base: string): Promise<string[]> {
  const files: string[] = [];
  const stack = [base];
  while (stack.length && files.length < MAX_FILES) {
    const dir = stack.pop()!;
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      const rel = relative(base, full).split(sep).join('/');
      if (TEST_FILE.test(rel) || entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) stack.push(full);
      else if (SOURCE_EXT.test(entry.name) && !entry.name.endsWith('.d.ts')) files.push(full);
    }
  }
  return files;
}

/** Scan a plugin folder's server code against its declared grants. See the file header for scope and limits. */
export async function scanPluginSource(root: string, grants: PluginSandboxGrants | undefined): Promise<Finding[]> {
  const base = await realpath(root);
  const entry = await serverEntry(base);
  const queue: string[] = entry ? [entry] : await walkSources(base);
  const visited = new Set<string>();
  const findings: Finding[] = [];
  while (queue.length) {
    const file = queue.shift()!;
    if (visited.has(file)) continue;
    visited.add(file);
    const rel = relative(base, file).split(sep).join('/');
    if (visited.size > MAX_FILES) { findings.push({ file: rel, line: 1, capability: 'dynamic-code', declared: false, detail: `unscanned: more than ${MAX_FILES} files` }); break; }
    let text: string;
    try {
      if ((await stat(file)).size > MAX_FILE_BYTES) throw new Error('too large');
      text = await readFile(file, 'utf8');
    } catch {
      findings.push({ file: rel, line: 1, capability: 'dynamic-code', declared: isExceptionOnly(grants), detail: 'unscanned: file unreadable or over 2 MiB' });
      continue;
    }
    const result = analyseSource(text, rel, grants);
    findings.push(...result.findings);
    if (!entry) continue;
    for (const spec of result.relativeSpecifiers) {
      const next = await resolveRelative(file, spec, base);
      if (next && !TEST_FILE.test(relative(base, next).split(sep).join('/'))) queue.push(next);
    }
  }
  return findings.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
}

/** The findings a gate must refuse: not covered by the declared grants. */
export const undeclaredFindings = (findings: readonly Finding[]): Finding[] => findings.filter((finding) => !finding.declared);

export const formatFinding = (finding: Finding): string => `${finding.file}:${finding.line} ${finding.capability}: ${finding.detail}`;
