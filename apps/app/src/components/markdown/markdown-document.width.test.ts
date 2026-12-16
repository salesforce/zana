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

  it('uses the thread prose type scale, which the preview rules out-rank', () => {
    const thread = (selector: string) => ruleBody(globalCss, `.thread-timeline-row ${selector}`)?.match(/font-size:\s*(\d+px)/)?.[1];
    const mine = (selector: string) => ruleBody(documentCss, `${fill}${selector}`)?.match(/font-size:\s*(\d+px)/)?.[1];
    for (const selector of ['', ' h1', ' h2', ' h3', ' h4']) {
      const inbox = `.inbox-md${selector}`;
      expect(mine(selector)).toBeDefined();
      expect(mine(selector)).toBe(thread(inbox));
    }
  });

  it('uses the thread line height', () => {
    const lineHeight = (body?: string) => body?.match(/line-height:\s*([\d.]+)/)?.[1];
    expect(lineHeight(ruleBody(documentCss, fill))).toBeDefined();
    expect(lineHeight(ruleBody(documentCss, fill))).toBe(lineHeight(ruleBody(globalCss, '.thread-timeline-row .inbox-md')));
  });

  it('out-ranks both caps that would otherwise narrow it', () => {
    const caps = ['.thread-file-preview .inbox-md', '.explorer-md-preview .inbox-md'];
    for (const cap of caps) {
      expect(ruleBody(globalCss, cap)).toMatch(/max-width:/);
      expect(specificity(fill)).toBeGreaterThan(specificity(cap));
    }
  });
});
