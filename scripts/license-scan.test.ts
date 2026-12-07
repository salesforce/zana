import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ALLOWED_LICENSES,
  formatReport,
  isAllowedExpression,
  loadExceptions,
  loadOverrides,
  main,
  matchesName,
  scan,
} from './license-scan.mjs';

const dirs: string[] = [];
function tempFile(name: string, content: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'license-scan-'));
  dirs.push(dir);
  const path = join(dir, name);
  writeFileSync(path, content);
  return path;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('Category A allowlist', () => {
  it.each(['MIT-0', 'BSD-1-Clause', 'BSL-1.0', 'CC-BY-2.0', 'CC-BY-2.5', 'Apache-1.1', 'Zlib'])('allows %s', (id) => {
    expect(ALLOWED_LICENSES.has(id)).toBe(true);
  });

  it.each(['MPL-2.0', 'EPL-2.0', 'Artistic-2.0', 'LGPL-3.0-or-later', 'GPL-3.0-only', 'AGPL-3.0-only', 'Unknown'])(
    'rejects %s',
    (id) => {
      expect(ALLOWED_LICENSES.has(id)).toBe(false);
    },
  );
});

describe('isAllowedExpression', () => {
  it.each(Array.from(ALLOWED_LICENSES))('allows %s', (id) => {
    expect(isAllowedExpression(id)).toBe(true);
  });

  it.each([
    ['(BSD-3-Clause OR GPL-2.0)', true],
    ['MIT OR GPL-3.0-or-later', true],
    ['(MPL-2.0 OR Apache-2.0)', true],
    ['(MIT OR X11)', true],
    ['MIT AND Apache-2.0', true],
    ['MIT AND GPL-3.0-only', false],
    ['GPL-3.0-only OR MPL-2.0', false],
    ['EPL-2.0 OR GPL-3.0-or-later', false],
    ['mit or isc', false],
    ['MIT OR ISC', true],
    ['(MIT OR GPL-2.0) AND ISC', true],
    ['(MIT OR GPL-2.0) AND GPL-3.0-only', false],
    ['MIT OR GPL-2.0 AND GPL-3.0-only', true],
  ])('evaluates %s -> %s', (expression, expected) => {
    expect(isAllowedExpression(expression)).toBe(expected);
  });

  it.each(['Unknown', 'LGPL-3.0-or-later', 'MPL-2.0', 'Artistic-2.0', 'Apache-2.0 WITH LLVM-exception'])(
    'rejects %s',
    (expression) => {
      expect(isAllowedExpression(expression)).toBe(false);
    },
  );

  it.each(['', '   ', '(', ')', 'MIT OR', 'AND MIT', '(MIT', 'MIT)', 'MIT ISC', '()'])(
    'rejects malformed %j',
    (expression) => {
      expect(isAllowedExpression(expression)).toBe(false);
    },
  );

  it('rejects a non-string license', () => {
    expect(isAllowedExpression(undefined as unknown as string)).toBe(false);
  });

  it('honours a custom allowlist', () => {
    expect(isAllowedExpression('MPL-2.0', new Set(['MPL-2.0']))).toBe(true);
  });
});

describe('matchesName', () => {
  it('matches exact names', () => {
    expect(matchesName('elkjs', 'elkjs')).toBe(true);
    expect(matchesName('elkjs', 'elkjs-extra')).toBe(false);
  });
  it('matches a trailing wildcard on any suffix, including none', () => {
    expect(matchesName('lightningcss*', 'lightningcss')).toBe(true);
    expect(matchesName('lightningcss*', 'lightningcss-linux-x64-gnu')).toBe(true);
    expect(matchesName('@img/sharp-libvips-*', '@img/sharp-libvips-linux-x64')).toBe(true);
    expect(matchesName('@img/sharp-libvips-*', '@img/sharp-libwebp')).toBe(false);
  });
});

describe('scan', () => {
  const data = {
    MIT: [{ name: 'a', versions: ['1.0.0'] }],
    'MPL-2.0': [
      { name: 'lightningcss', versions: ['1.0.0'] },
      { name: 'other-mpl', versions: ['2.0.0'] },
    ],
    '(MIT OR GPL-2.0)': [{ name: 'dual', versions: ['3.0.0'] }],
    Unknown: [{ name: 'sdk-like' }],
  };

  it('grandfathers only exact name + license matches and reports the rest', () => {
    const result = scan(data, [
      { name: 'lightningcss*', license: 'MPL-2.0' },
      { name: 'sdk-like', license: 'Unknown' },
      { name: 'gone', license: 'Artistic-2.0' },
    ]);
    expect(result.total).toBe(5);
    expect(result.grandfathered.map((g) => g.name).sort()).toEqual(['lightningcss', 'sdk-like']);
    expect(result.violations).toEqual([{ license: 'MPL-2.0', name: 'other-mpl', versions: ['2.0.0'] }]);
    expect(result.unusedExceptions).toEqual(['gone (Artistic-2.0)']);
  });

  it('fails a grandfathered package when its license changes', () => {
    const result = scan({ 'GPL-3.0-only': [{ name: 'sdk-like', versions: ['2.1.0'] }] }, [
      { name: 'sdk-like', license: 'Unknown' },
    ]);
    expect(result.violations).toHaveLength(1);
  });

  it('defaults to no exceptions and sorts violations by name', () => {
    const result = scan({ Unknown: [{ name: 'b' }, { name: 'a' }] });
    expect(result.violations.map((v) => v.name)).toEqual(['a', 'b']);
    expect(result.violations[0].versions).toEqual([]);
  });
});

describe('scan overrides', () => {
  const override = { name: 'khroma', version: '2.1.0', license: 'MIT', evidence: 'license file is MIT' };
  const unknown = (versions?: string[]) => ({ Unknown: [{ name: 'khroma', versions }] });

  it('corrects an Unknown package on an exact name + version match', () => {
    const result = scan(unknown(['2.1.0']), [], [override]);
    expect(result.violations).toEqual([]);
    expect(result.overridden).toEqual([{ name: 'khroma', license: 'MIT' }]);
  });

  it('fails when the installed version has no override', () => {
    expect(scan(unknown(['2.2.0']), [], [override]).violations).toHaveLength(1);
  });

  it('fails when any one of several installed versions has no override', () => {
    expect(scan(unknown(['2.1.0', '2.2.0']), [], [override]).violations).toHaveLength(1);
  });

  it('passes when every installed version has an override', () => {
    const second = { ...override, version: '2.2.0' };
    expect(scan(unknown(['2.1.0', '2.2.0']), [], [override, second]).violations).toEqual([]);
  });

  it('fails when versions are missing from the pnpm output', () => {
    expect(scan(unknown(undefined), [], [override]).violations).toHaveLength(1);
    expect(scan(unknown([]), [], [override]).violations).toHaveLength(1);
  });

  it('does not override a package pnpm reports with a real license', () => {
    const result = scan({ 'GPL-3.0-only': [{ name: 'khroma', versions: ['2.1.0'] }] }, [], [override]);
    expect(result.violations).toHaveLength(1);
    expect(result.overridden).toEqual([]);
  });

  it('does not accept an override whose license is not allowlisted', () => {
    const bad = { ...override, license: 'GPL-3.0-only' };
    expect(scan(unknown(['2.1.0']), [], [bad]).violations).toHaveLength(1);
  });

  it('does not match a different package name', () => {
    expect(scan({ Unknown: [{ name: 'other', versions: ['2.1.0'] }] }, [], [override]).violations).toHaveLength(1);
  });
});

describe('formatReport', () => {
  it('summarises a clean scan without a failure section', () => {
    const text = formatReport({ total: 2, violations: [], grandfathered: [], unusedExceptions: [] });
    expect(text).toBe('License scan: 2 production packages, 0 violation(s), 0 grandfathered.');
  });

  it('lists applied license overrides', () => {
    const text = formatReport({
      total: 1,
      violations: [],
      grandfathered: [],
      overridden: [{ name: 'khroma', license: 'MIT' }],
      unusedExceptions: [],
    });
    expect(text).toContain('License overrides applied (scripts/license-overrides.json): khroma (MIT)');
  });

  it('lists violations, the allowlist and unused exceptions', () => {
    const text = formatReport({
      total: 3,
      violations: [{ license: 'GPL-3.0-only', name: 'bad', versions: ['1.0.0', '2.0.0'] }],
      grandfathered: [],
      unusedExceptions: ['gone (MPL-2.0)'],
    });
    expect(text).toContain('FAIL bad@1.0.0,2.0.0: GPL-3.0-only');
    expect(text).toContain('Category A SPDX ids in scripts/license-allowlist.json');
    expect(text).toContain('license-exceptions.json');
    expect(text).toContain('Unused exceptions on this platform (not an error): gone (MPL-2.0)');
  });
});

describe('loadExceptions', () => {
  it('loads the committed exceptions file with no grandfathered packages', () => {
    const exceptions = loadExceptions();
    expect(exceptions).toHaveLength(0);
    expect(exceptions.some((e) => e.name.startsWith('@anthropic-ai/claude-agent-sdk'))).toBe(false);
    expect(exceptions.some((e) => e.name === 'npm')).toBe(false);
    expect(exceptions.some((e) => e.name.startsWith('lightningcss'))).toBe(false);
    expect(exceptions.some((e) => e.name.startsWith('@img/sharp-libvips'))).toBe(false);
    expect(exceptions.some((e) => e.name === 'khroma')).toBe(false);
    expect(exceptions.some((e) => e.name === 'elkjs')).toBe(false);
    expect(exceptions.every((e) => e.name && e.license)).toBe(true);
  });

  it('rejects a file without an exceptions array', () => {
    expect(() => loadExceptions(tempFile('e.json', '{}'))).toThrow(/must be an array/);
  });

  it('rejects an entry missing name or license', () => {
    const path = tempFile('e.json', JSON.stringify({ exceptions: [{ name: 'x' }] }));
    expect(() => loadExceptions(path)).toThrow(/string "name" and "license"/);
  });
});

describe('loadOverrides', () => {
  it('loads the committed overrides file with khroma pinned to MIT', () => {
    const overrides = loadOverrides();
    expect(overrides).toEqual([expect.objectContaining({ name: 'khroma', version: '2.1.0', license: 'MIT' })]);
  });

  it('rejects a file without an overrides array', () => {
    expect(() => loadOverrides(tempFile('o.json', '{}'))).toThrow(/must be an array/);
  });

  it.each([
    [{ name: 'x', version: '1.0.0', license: 'MIT' }],
    [{ name: 'x', version: '1.0.0', license: 'MIT', evidence: '  ' }],
    [{ name: 'x', license: 'MIT', evidence: 'e' }],
  ])('rejects an incomplete entry %#', (entry) => {
    const path = tempFile('o.json', JSON.stringify({ overrides: [entry] }));
    expect(() => loadOverrides(path)).toThrow(/"evidence"/);
  });
});

describe('main', () => {
  const run = (argv: string[]) => {
    const log = vi.fn();
    const err = vi.fn();
    return { code: main(argv, log, err), log, err };
  };

  it('exits 0 when every package is allowed', () => {
    const input = tempFile('ok.json', JSON.stringify({ MIT: [{ name: 'a' }], 'Apache-2.0': [{ name: 'b', versions: ['1.0.0'] }] }));
    const { code, log, err } = run(['--input', input]);
    expect(code).toBe(0);
    expect(log).toHaveBeenCalledOnce();
    expect(err).not.toHaveBeenCalled();
  });

  it('exits 1 when the proprietary Claude Agent SDK returns to the production tree (#1048)', () => {
    const input = tempFile('sdk.json', JSON.stringify({ Unknown: [{ name: '@anthropic-ai/claude-agent-sdk', versions: ['1.0.0'] }] }));
    expect(run(['--input', input]).code).toBe(1);
  });

  it('exits 1 when lightningcss returns to the production tree (#1046)', () => {
    const input = tempFile('lcss.json', JSON.stringify({ 'MPL-2.0': [{ name: 'lightningcss', versions: ['1.32.0'] }] }));
    expect(run(['--input', input]).code).toBe(1);
  });

  it('exits 0 and reports the committed khroma override', () => {
    const input = tempFile('khroma.json', JSON.stringify({ Unknown: [{ name: 'khroma', versions: ['2.1.0'] }] }));
    const { code, log } = run(['--input', input]);
    expect(code).toBe(0);
    expect(log.mock.calls[0][0]).toContain('khroma (MIT)');
  });

  it('exits 1 for khroma at a version without an override', () => {
    const input = tempFile('khroma.json', JSON.stringify({ Unknown: [{ name: 'khroma', versions: ['9.9.9'] }] }));
    expect(run(['--input', input]).code).toBe(1);
  });

  it('exits 1 and reports an unapproved package', () => {
    const input = tempFile('bad.json', JSON.stringify({ 'GPL-3.0-only': [{ name: 'copyleft', versions: ['1.0.0'] }] }));
    const { code, err } = run(['--input', input]);
    expect(code).toBe(1);
    expect(err.mock.calls[0][0]).toContain('FAIL copyleft@1.0.0: GPL-3.0-only');
  });

  it('exits 2 when the input is missing or not JSON', () => {
    expect(run(['--input', join(tmpdir(), 'does-not-exist-license-scan.json')]).code).toBe(2);
    const { code, err } = run(['--input', tempFile('x.json', 'not json')]);
    expect(code).toBe(2);
    expect(err.mock.calls[0][0]).toContain('could not read license data');
  });
});
