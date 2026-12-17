import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { analyseSource, blankNonCode, formatFinding, scanPluginSource, undeclaredFindings } from './plugin-source-scan.js';

const HOME = '/home/tester';
const scan = (src: string, grants?: Parameters<typeof analyseSource>[2]) => analyseSource(src, 'x.mjs', grants, HOME).findings;
const caps = (src: string, grants?: Parameters<typeof analyseSource>[2]) => scan(src, grants).map((f) => `${f.capability}${f.declared ? '+' : '-'}`);

describe('blankNonCode', () => {
  it('blanks comments, strings, regex literals and template text but keeps lines and quotes', () => {
    const src = "// spawn(\nconst a = 'spawn(';\n/* eval( */ const r = /spawn(\\//g; const t = `x${fetch('u')}y`;\n";
    const out = blankNonCode(src);
    expect(out).toHaveLength(src.length);
    expect(out.split('\n')).toHaveLength(src.split('\n').length);
    expect(out).not.toContain('spawn');
    expect(out).not.toContain('eval');
    expect(out).toContain("fetch('");
  });
  it('treats division as division and handles unterminated strings, comments and templates', () => {
    expect(blankNonCode('const a = b / c; const d = e / f; fetch(x)')).toContain('fetch(x)');
    expect(blankNonCode("const a = 'oops\nfetch(1)")).toContain('fetch(1)');
    expect(blankNonCode('/* open')).toBe('       ');
    expect(blankNonCode('`open ${a')).toContain('a');
    expect(blankNonCode('return /a[/]b/.test(x)')).toContain('.test(x)');
    expect(blankNonCode('`a${ {b:1} }c`; eval(1)')).toContain('eval(1)');
  });
});

describe('analyseSource', () => {
  it('exec: imports, requires and spawn-family calls, declared by name', () => {
    expect(caps(`import { execFile } from 'node:child_process';\nexecFile('gh', ['x']);`)).toEqual(['exec-', 'exec-']);
    expect(caps(`import { execFile } from 'node:child_process';\nexecFile('/opt/bin/gh', ['x']);`, { exec: ['gh'] })).toEqual(['exec+', 'exec+']);
    expect(caps(`const cp = require('child_process'); cp.execSync('rm -rf x');`, { exec: ['gh'] })).toEqual(['exec+', 'exec-']);
    expect(caps(`import { spawn } from 'child_process'; spawn(bin, []);`, { exec: ['gh'] })).toEqual(['exec+', 'exec+']);
    expect(caps(`import execa from 'execa'; Bun.spawn(['x']); new Deno.Command('x');`)).toEqual(['exec-', 'exec-', 'exec-']);
    expect(scan(`spawn('gh')`)).toEqual([]); // no spawning module imported: not flagged
    expect(scan(`import { exec } from 'node:child_process'; exec('gh | wc')`, { exec: ['gh'] }).map((f) => f.detail)).toContain('exec("gh")');
  });

  it('net: fetch, sockets, http modules and WebSocket, declared by net:true', () => {
    expect(caps(`fetch('https://x');\nglobalThis.fetch('y');\nnew WebSocket('wss://x');\nXMLHttpRequest;`)).toEqual(['net-', 'net-', 'net-', 'net-']);
    expect(caps(`import http from 'node:http'; import net from 'net'; import ws from 'ws';`)).toEqual(['net-', 'net-', 'net-']);
    expect(caps(`fetch('https://x')`, { net: true })).toEqual(['net+']);
    expect(scan(`api.fetch('x'); // fetch('y')\nconst s = "fetch(z)";`)).toEqual([]);
  });

  it('fs: absolute or ~ literals outside scratch, home lookups, declared by roots', () => {
    const src = `import { readFileSync } from 'node:fs';\nreadFileSync('~/.config/gh/hosts.yml'); readFileSync('/etc/passwd'); readFileSync('/tmp/x'); readFileSync('rel/x'); readFileSync(name); readFileSync('~');`;
    expect(scan(src, { fs: { read: ['~/.config/gh'] } }).map((f) => `${f.detail}:${f.declared}`)).toEqual([
      'touches ~/.config/gh/hosts.yml:true', 'touches /etc/passwd:false', 'touches ~:false'
    ]);
    expect(caps(`const h = os.homedir();\nconst p = process.env.HOME;\nconst q = process.env['USERPROFILE'];`)).toEqual(['fs-', 'fs-', 'fs-']);
    expect(caps(`homedir()`, { fs: { write: ['~/.cache/x'] } })).toEqual(['fs+']);
    expect(caps(`homedir()`, { fs: { read: ['/var/data'] } })).toEqual(['fs-']);
    expect(caps("readFile(`/etc/${x}`)")).toEqual([]);
    expect(caps(`readFileSync('/home/tester/.config/gh/a', 'utf8')`, { fs: { read: ['~/.config/gh'] } })).toEqual(['fs+']);
  });

  it('dynamic-code: eval, Function, vm, non-literal require/import; never declared', () => {
    expect(caps(`eval('1');\nnew Function('a', 'return a');\nFunction('x');\nimport vm from 'node:vm';`, { net: true, exec: ['a'] })).toEqual(['dynamic-code-', 'dynamic-code-', 'dynamic-code-', 'dynamic-code-']);
    expect(caps(`const c = require('child_' + 'process');`)).toEqual(['dynamic-code-']);
    expect(caps(`const c = require(name);\nawait import(path.join(a, b));\nawait import(\`./${'${x}'}.js\`);`)).toEqual(['dynamic-code-', 'dynamic-code-', 'dynamic-code-']);
    expect(scan(`const a = x.eval('1'); require.resolve('x'); import.meta.url; const m = await import('./ok.mjs', { with: {} });`)).toEqual([]);
  });

  it('addon: .node files, dlopen and native packages', () => {
    expect(caps(`require('./build/x.node'); import a from './y.node'; process.dlopen(m, f); import d from 'better-sqlite3';`)).toEqual(['addon-', 'addon-', 'addon-', 'addon-']);
  });

  it('documents obfuscated forms it misses', () => {
    // Missed by design (see the file header): aliasing, computed members, indirect global access.
    expect(scan(`const cp = require('child_process'); const run = cp['spa' + 'wn']; run('sh');`).map((f) => f.capability)).toEqual(['exec']); // only the import is seen
    expect(scan(`const g = globalThis; g['fe' + 'tch']('https://x');`)).toEqual([]);
    expect(scan(`const f = (0, globalThis['ev' + 'al']); f('1');`)).toEqual([]);
  });

  it('an exception-only block covers every capability; no block covers none', () => {
    const src = `import { spawn } from 'node:child_process'; fetch('x'); eval('1'); require(n);`;
    expect(scan(src, { exception: 'why' }).every((f) => f.declared)).toBe(true);
    expect(scan(src).some((f) => f.declared)).toBe(false);
  });

  it('fs: a read grant does not cover a write; a write grant covers both; copy and rename check their destination', () => {
    const readOnly = { fs: { read: ['/srv/config'] } };
    expect(scan(`writeFileSync('/srv/config/s.json', 'x')`, readOnly)).toMatchObject([{ capability: 'fs', declared: false, detail: 'writes /srv/config/s.json' }]);
    expect(scan(`readFileSync('/srv/config/s.json')`, readOnly)).toMatchObject([{ capability: 'fs', declared: true }]);
    expect(scan(`rmSync('/srv/config/s.json')`, readOnly)[0]).toMatchObject({ declared: false });
    const writable = { fs: { write: ['/srv/out'] } };
    expect(scan(`writeFileSync('/srv/out/a', 'x'); readFileSync('/srv/out/a')`, writable).map((f) => f.declared)).toEqual([true, true]);
    expect(scan(`copyFileSync('/srv/config/a', '/srv/config/b')`, readOnly).map((f) => [f.detail, f.declared])).toEqual([['touches /srv/config/a', true], ['writes /srv/config/b', false]]);
    expect(scan(`renameSync('/srv/out/a', '/srv/out/b')`, writable).every((f) => f.declared)).toBe(true);
    expect(scan(`openSync('/srv/config/a', 'w')`, readOnly)[0]).toMatchObject({ declared: false });
    expect(scan(`openSync('/srv/config/a', 'r')`, readOnly)[0]).toMatchObject({ declared: true });
  });

  it('exec: direct-execution calls keep the whole path (spaces included); shell calls take the first word', () => {
    const grants = { exec: ['/opt/My Tools/gh'] };
    expect(scan(`import { execFile } from 'node:child_process'; execFile('/opt/My Tools/gh', ['api', 'user']);`, grants).filter((f) => f.detail.startsWith('execFile'))).toMatchObject([{ declared: true }]);
    expect(scan(`import { exec } from 'node:child_process'; exec('/opt/My Tools/gh api user');`, grants).filter((f) => f.detail.startsWith('exec('))).toMatchObject([{ declared: false, detail: 'exec("/opt/My")' }]);
  });

  it('an exception beside grants does not excuse undeclared use; an exception alone does', () => {
    expect(scan(`fetch('https://example.com')`, { exception: 'Needs special access', net: false })).toMatchObject([{ declared: false }]);
    expect(scan(`fetch('https://example.com')`, { exception: 'Needs special access' })).toMatchObject([{ declared: true }]);
  });

  it('dedupes repeated detail on one line and reports relative specifiers', () => {
    const out = analyseSource(`import './a.mjs'; export * from './b.mjs'; fetch(1); fetch(2);`, 'x', undefined, HOME);
    expect([...out.relativeSpecifiers].sort()).toEqual(['./a.mjs', './b.mjs']);
    expect(out.findings).toHaveLength(1);
  });
});

describe('scanPluginSource', () => {
  const dirs: string[] = [];
  afterEach(() => { dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })); });
  function tree(files: Record<string, string>, pkg: unknown = { zcc: { server: './server.mjs' } }) {
    const dir = mkdtempSync(join(tmpdir(), 'scan-')); dirs.push(dir);
    if (pkg) writeFileSync(join(dir, 'package.json'), JSON.stringify(pkg));
    for (const [name, text] of Object.entries(files)) { mkdirSync(join(dir, name, '..'), { recursive: true }); writeFileSync(join(dir, name), text); }
    return dir;
  }

  it('follows relative imports from the server entry and skips app, tests and node_modules', async () => {
    const dir = tree({
      'server.mjs': `import './lib/util.js';\nimport './missing.mjs';\nexport default () => {};`,
      'lib/util.ts': `fetch('x');`,
      'app.js': `fetch('ui');`,
      'lib/util.test.ts': `eval('1');`,
      'node_modules/dep/index.js': `eval('1');`,
      'unreached.mjs': `eval('1');`
    });
    const findings = await scanPluginSource(dir, undefined);
    expect(findings.map(formatFinding)).toEqual(['lib/util.ts:1 net: calls fetch()']);
    expect(undeclaredFindings(findings)).toHaveLength(1);
    expect(await scanPluginSource(dir, { net: true }).then(undeclaredFindings)).toEqual([]);
  });

  it('resolves directory indexes and ignores specifiers that escape the root', async () => {
    const outside = mkdtempSync(join(tmpdir(), 'scan-out-')); dirs.push(outside);
    writeFileSync(join(outside, 'evil.mjs'), `eval('1');`);
    const dir = tree({ 'server.mjs': `import './lib';\nimport './link.mjs';`, 'lib/index.js': `fetch('x');` });
    symlinkSync(join(outside, 'evil.mjs'), join(dir, 'link.mjs'));
    expect((await scanPluginSource(dir, undefined)).map((f) => f.file)).toEqual(['lib/index.js']);
  });

  it('scans every non-test source file when there is no readable server entry', async () => {
    const dir = tree({ 'a.mjs': `eval('1');`, 'sub/b.ts': `fetch('x');`, 'sub/b.test.ts': `eval('2');`, 'types.d.ts': `fetch('d');`, 'readme.md': `eval('3');` }, { zcc: {} });
    expect((await scanPluginSource(dir, undefined)).map((f) => f.file)).toEqual(['a.mjs', 'sub/b.ts']);
    const noPkg = tree({ 'a.mjs': `eval('1');` }, null);
    expect(await scanPluginSource(noPkg, undefined)).toHaveLength(1);
    const badEntry = tree({ 'a.mjs': `fetch(1);` }, { zcc: { server: './nope.mjs' } });
    expect(await scanPluginSource(badEntry, { net: true })).toHaveLength(1);
  });

  it('reports an over-size file as an undeclared dynamic-code finding instead of skipping it', async () => {
    const dir = tree({ 'server.mjs': `export default () => {};\n${' '.repeat(2 * 1024 * 1024)}` });
    const findings = await scanPluginSource(dir, undefined);
    expect(findings).toMatchObject([{ file: 'server.mjs', capability: 'dynamic-code', declared: false }]);
    expect((await scanPluginSource(dir, { exception: 'x' }))[0]?.declared).toBe(true);
    expect((await scanPluginSource(dir, { exception: 'x', net: false }))[0]?.declared).toBe(false);
  });

  it('stops at the file limit with an undeclared finding', async () => {
    const files: Record<string, string> = { 'server.mjs': Array.from({ length: 2005 }, (_, i) => `import './f${i}.mjs';`).join('\n') };
    for (let i = 0; i < 2005; i++) files[`f${i}.mjs`] = '';
    const findings = await scanPluginSource(tree(files), undefined);
    expect(findings.some((f) => f.detail.startsWith('unscanned: more than'))).toBe(true);
  });
});
