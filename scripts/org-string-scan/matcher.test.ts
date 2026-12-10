import { describe, expect, it } from 'vitest';
import { inspect } from 'node:util';
import * as matcher from './matcher.mjs';
import { isAllowedPath, lineMatches, MAX_GLOB_WILDCARDS, MAX_PATTERN_LENGTH, MAX_PATTERNS, parsePatterns, scanText } from './matcher.mjs';

const S1 = 'ZZ-FAKE-ORG-1';
const S2 = 'ZZ-FAKE-HOST-2';

describe('parsePatterns', () => {
  it('parses literals, regexes, ident and allow-path with a frozen shape', () => {
    const parsed = parsePatterns(`# zana-org-scan v1\n# comment\n\n${S1}\nlit:${S2}\nre:zz-fake-[0-9]+\nident:ZZ-FAKE-PERSON\nident:re:zz-fake-id\nallow-path:docs/**\n`);
    expect(parsed.errors).toEqual([]);
    expect(parsed.version).toBe(1);
    expect(parsed.patterns).toHaveLength(3);
    expect(parsed.ident).toHaveLength(2);
    expect(parsed.allowPaths).toHaveLength(1);
    expect(Object.isFrozen(parsed)).toBe(true);
    expect(Object.isFrozen(parsed.patterns)).toBe(true);
    expect(Object.isFrozen(parsed.errors)).toBe(true);
    expect(Object.keys(parsed).sort()).toEqual(['allowPaths', 'errors', 'ident', 'ok', 'patterns', 'version']);
    expect(parsed.ok).toBe(true);
  });

  it('matches case-insensitively and escapes literals', () => {
    const { patterns } = parsePatterns('zz.fake+org\n');
    expect(scanText('ZZ.FAKE+ORG', patterns)).toEqual([{ line: 1 }]);
    expect(scanText('zzxfakeeorg', patterns)).toEqual([]);
  });

  it('handles BOM and CRLF, and keeps interior and trailing whitespace significant', () => {
    const parsed = parsePatterns(`﻿# zana-org-scan v1\r\n${S1}\r\nzz two words \r\n`);
    expect(parsed.errors).toEqual([]);
    expect(scanText('a zz two words b', parsed.patterns)).toEqual([{ line: 1 }]);
    expect(scanText('a zz two words', parsed.patterns)).toEqual([]);
    expect(scanText(`x ${S1}`, parsed.patterns)).toEqual([{ line: 1 }]);
  });

  it('treats # only at line start as a comment', () => {
    const parsed = parsePatterns(`zz-fake # tail\n #zz-lead\n`);
    expect(parsed.errors).toEqual([]);
    expect(parsed.patterns).toHaveLength(2);
  });

  it('rejects an unknown major version and any malformed line-1 header', () => {
    expect(parsePatterns('# zana-org-scan v2\n').errors).toEqual([{ line: 1 }]);
    expect(parsePatterns('zz-fake\n# zana-org-scan v2\n').errors).toEqual([]);
    for (const header of ['# zana-org-scan v', '# zana-org-scan vX', '# zana-org-scan v1.0', '# zana-org-scan version 1', '# zana-org-scan v1 extra', '# zana-org-scan v01x', '# zana-org-scan v0']) {
      const parsed = parsePatterns(`${header}\nzz-fake\n`);
      expect(parsed.errors, header).toEqual([{ line: 1 }]);
      expect(parsed.ok).toBe(false);
    }
  });

  it('tolerates trailing whitespace on the header, and BOM or CRLF before it', () => {
    for (const header of ['# zana-org-scan v1  ', '# zana-org-scan v1\t', '# zana-org-scan v1\r']) expect(parsePatterns(`${header}\nzz-fake\n`)).toMatchObject({ version: 1, errors: [] });
    expect(parsePatterns('# zana-org-scan\nzz-fake\n').version).toBe(null);
  });

  it('rejects empty ident bodies and patterns that match the empty string', () => {
    for (const bad of ['ident:', 'ident:re:', 'ident:lit:', 'ident:ab', 're:a*', 're:^', 're:$', 're:(?:)', 're:x?', 'lit:']) {
      expect(parsePatterns(`${bad}\n`).errors, bad).toEqual([{ line: 1 }]);
    }
  });

  it('exposes ok=false for invalid files so consumers cannot miss it', () => {
    expect(parsePatterns('re:(\n').ok).toBe(false);
    expect(parsePatterns('').ok).toBe(true);
  });

  it('hides compiled patterns from JSON, inspection and enumeration', () => {
    const parsed = parsePatterns(`${S1}\nident:${S2}\nallow-path:${S2}/**\n`);
    for (const entry of [...parsed.patterns, ...parsed.ident, ...parsed.allowPaths]) {
      expect(Object.keys(entry).sort()).toEqual(['line', 'test']);
      expect(JSON.stringify(entry)).toBe('"[redacted]"');
      expect(inspect(entry)).toBe('[redacted]');
      expect(entry.test.toString().includes(S1.toLowerCase())).toBe(false);
    }
    for (const text of [JSON.stringify(parsed), inspect(parsed, { depth: 6 }), String(parsed.patterns[0])]) {
      expect(text.toLowerCase().includes('zz-fake')).toBe(false);
    }
  });

  it('collapses repeated ** and rejects globs with too many wildcards', () => {
    const { allowPaths, errors } = parsePatterns(`allow-path:a/****/**/**/b\nallow-path:${'*x'.repeat(MAX_GLOB_WILDCARDS + 1)}\nallow-path:${'*x'.repeat(MAX_GLOB_WILDCARDS)}\n`);
    expect(errors).toEqual([{ line: 2 }]);
    expect(allowPaths).toHaveLength(2);
    expect(isAllowedPath('a/b', allowPaths)).toBe(true);
    expect(isAllowedPath('a/q/r/b', allowPaths)).toBe(true);
    expect(isAllowedPath('a/q/r/c', allowPaths)).toBe(false);
  });

  it('keeps a frozen exported surface for the CI consumer', () => {
    expect(Object.keys(matcher).sort()).toEqual([
      'FORMAT_MAJOR', 'MAX_GLOB_WILDCARDS', 'MAX_PATTERNS', 'MAX_PATTERN_LENGTH', 'MIN_LITERAL_LENGTH',
      'isAllowedPath', 'lineMatches', 'parsePatterns', 'scanText',
    ]);
    const parsed = parsePatterns(`${S1}\n`);
    expect(Object.keys(parsed)).toEqual(['version', 'patterns', 'ident', 'allowPaths', 'errors', 'ok']);
    expect(Object.keys(parsed.patterns[0]).sort()).toEqual(['line', 'test']);
    expect(scanText(`${S1}\n`, parsed.patterns)).toEqual([{ line: 1 }]);
    expect(Object.keys(parsePatterns('re:(\n').errors[0])).toEqual(['line']);
  });

  it('reports invalid lines by number only', () => {
    const parsed = parsePatterns(`${S1}\nre:(\nab\nre:a*\nre:\nlit:\nallow-path:\nident:\nre:${'x'.repeat(MAX_PATTERN_LENGTH + 1)}\nallow-path:${'x'.repeat(MAX_PATTERN_LENGTH + 1)}\n`);
    expect(parsed.errors.map((e) => e.line)).toEqual([2, 3, 4, 5, 6, 7, 8, 9, 10]);
    for (const error of parsed.errors) expect(Object.keys(error)).toEqual(['line']);
    expect(parsed.patterns).toHaveLength(1);
  });

  it('caps the pattern count', () => {
    const text = Array.from({ length: MAX_PATTERNS + 2 }, (_, i) => `zz-fake-${i}`).join('\n');
    const parsed = parsePatterns(text);
    expect(parsed.errors.map((e) => e.line)).toEqual([MAX_PATTERNS + 1, MAX_PATTERNS + 2]);
    expect(parsePatterns(undefined as unknown as string).patterns).toEqual([]);
  });

  it('supports unicode literals and non-bmp regexes', () => {
    const { patterns, errors } = parsePatterns('zz-fäke-örg\nre:zz-\\u{1F600}\n');
    expect(errors).toEqual([]);
    expect(scanText('ZZ-FÄKE-ÖRG', patterns)).toEqual([{ line: 1 }]);
    expect(scanText('zz-😀', patterns)).toEqual([{ line: 1 }]);
  });
});

describe('scanText', () => {
  const { patterns } = parsePatterns(`${S1}\n`);
  it('returns ascending unique 1-based lines', () => {
    expect(scanText(`a\n${S1}\nb\n${S1} ${S1}\n`, patterns)).toEqual([{ line: 2 }, { line: 4 }]);
    expect(Object.isFrozen(scanText(S1, patterns)[0])).toBe(true);
  });
  it('is stateless across calls (no global flag)', () => {
    for (let i = 0; i < 3; i += 1) expect(scanText(S1, patterns)).toEqual([{ line: 1 }]);
  });
  it('returns nothing for empty patterns and never leaks the value', () => {
    expect(scanText(S1, [])).toEqual([]);
    expect(scanText(S1, undefined as never)).toEqual([]);
    expect(JSON.stringify(scanText(S1, patterns)).includes(S1)).toBe(false);
  });
  it('tests over-long lines whole, so long regex matches and anchors behave as written', () => {
    const filler = 'x'.repeat(10_000);
    for (const offset of [0, 1, 4090, 4096, 9990]) {
      const line = `${filler.slice(0, offset)}${S1}${filler.slice(offset)}`;
      expect(lineMatches(line, patterns), String(offset)).toBe(true);
    }
    expect(lineMatches(filler, patterns)).toBe(false);
    const { patterns: long } = parsePatterns('re:begin.{5000}end\nre:^anchor\n');
    expect(lineMatches(`${'q'.repeat(3500)}begin${'y'.repeat(5000)}end`, long)).toBe(true);
    expect(lineMatches(`${'q'.repeat(5000)}anchor`, long)).toBe(false);
    expect(scanText(`${S1}${filler}\nclean\nok ${S1}`, patterns)).toEqual([{ line: 1 }, { line: 3 }]);
  });

  it('ignores a trailing CR so end-anchored patterns match CRLF text', () => {
    const { patterns: anchored } = parsePatterns('re:zz-fake$\n');
    expect(scanText('a zz-fake\r\nb zz-fake\r\nclean\r\n', anchored)).toEqual([{ line: 1 }, { line: 2 }]);
    expect(lineMatches('zz-fake\r', anchored)).toBe(true);
  });
});

describe('isAllowedPath', () => {
  const { allowPaths } = parsePatterns('allow-path:docs/**\nallow-path:*.snap\nallow-path:a/**/b?.txt\nallow-path:x.y\n');
  it('globs', () => {
    expect(isAllowedPath('docs/a/b.md', allowPaths)).toBe(true);
    expect(isAllowedPath('top.snap', allowPaths)).toBe(true);
    expect(isAllowedPath('dir/top.snap', allowPaths)).toBe(false);
    expect(isAllowedPath('a/b1.txt', allowPaths)).toBe(true);
    expect(isAllowedPath('a/c/d/b1.txt', allowPaths)).toBe(true);
    expect(isAllowedPath('xzy', allowPaths)).toBe(false);
    expect(isAllowedPath('src/a.ts', allowPaths)).toBe(false);
  });
  it('does not blow up on a many-wildcard glob against a long path', () => {
    const { allowPaths } = parsePatterns('allow-path:*a*a*a*a*a*a*a*a\n');
    const started = Date.now();
    expect(isAllowedPath(`${'a'.repeat(30)}b`, allowPaths)).toBe(false);
    expect(Date.now() - started).toBeLessThan(5000);
  });
});
