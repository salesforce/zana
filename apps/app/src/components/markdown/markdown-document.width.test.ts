import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(join(here, rel), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

function ruleBody(css: string, selector: string): string | undefined {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return css.match(new RegExp(`(?:^|\\})\\s*${escaped}\\s*\\{([^}]*)\\}`))?.[1];
}

const specificity = (selector: string) => selector.split('.').length - 1;

describe('rendered markdown document width', () => {
  const documentCss = read('markdown-document.css');
  const globalCss = read('../../styles/global.css');
  const fill = '.md-document .md-document-preview .inbox-md';

  it('removes the max-width cap for the document preview', () => {
    expect(ruleBody(documentCss, fill)).toMatch(/max-width:\s*none/);
  });

  it('out-ranks both caps that would otherwise narrow it', () => {
    const caps = ['.thread-file-preview .inbox-md', '.explorer-md-preview .inbox-md'];
    for (const cap of caps) {
      expect(ruleBody(globalCss, cap)).toMatch(/max-width:/);
      expect(specificity(fill)).toBeGreaterThan(specificity(cap));
    }
  });
});
