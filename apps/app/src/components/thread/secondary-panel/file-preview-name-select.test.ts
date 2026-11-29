import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

function readCss(relative: string): string {
  return readFileSync(fileURLToPath(new URL(relative, import.meta.url)), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
}

/** Declarations of every block whose selector list contains `selector`, as property -> value. */
function declarationsFor(css: string, selector: string): Map<string, string> {
  const declarations = new Map<string, string>();
  for (const [, selectors, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (!selectors.split(',').some(item => item.trim() === selector)) continue;
    for (const declaration of body.split(';')) {
      const separator = declaration.indexOf(':');
      if (separator > 0) declarations.set(declaration.slice(0, separator).trim(), declaration.slice(separator + 1).trim());
    }
  }
  return declarations;
}

const globalCss = readCss('../../../styles/global.css');
const errorCss = readCss('./file-preview-error.css');

describe('file preview name selection', () => {
  it.each([
    ['the header path', globalCss, '.thread-file-preview-path'],
    ['the fallback title', errorCss, '.thread-file-preview-fallback h2']
  ])('lets the user select the file name in %s', (_label, css, selector) => {
    const declarations = declarationsFor(css, selector);
    expect(declarations.get('user-select')).toBe('text');
    expect(declarations.get('-webkit-user-select')).toBe('text');
    expect(declarations.get('cursor')).toBe('text');
  });
});
