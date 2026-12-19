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

/** Specificity as [ids, classes + attributes + pseudo-classes, elements]; :not() counts its argument. */
function specificity(selector: string): [number, number, number] {
  const total: [number, number, number] = [0, 0, 0];
  const add = (part: [number, number, number]) => part.forEach((n, i) => { total[i] += n; });
  const withoutNot = selector.replace(/:not\(([^)]*)\)/g, (_match, inner: string) => { add(specificity(inner)); return ''; });
  total[0] += withoutNot.match(/#[\w-]+/g)?.length ?? 0;
  total[1] += withoutNot.match(/\.[\w-]+|\[[^\]]*\]|:(?!:)[\w-]+/g)?.length ?? 0;
  total[2] += withoutNot.replace(/\[[^\]]*\]/g, '').match(/(?:^|[\s>+~])[a-z][\w-]*/gi)?.length ?? 0;
  return total;
}
const outranks = (a: string, b: string) => {
  const [x, y] = [specificity(a), specificity(b)];
  return x[0] !== y[0] ? x[0] > y[0] : x[1] !== y[1] ? x[1] > y[1] : x[2] > y[2];
};

describe('rendered markdown document width', () => {
  const documentCss = read('markdown-document.css');
  const globalCss = read('../../styles/global.css');
  const fill = '.md-document .md-document-preview .inbox-md';
  const typed = '.md-document:not(.library-view[data-mobile-pane] *) .md-document-preview .inbox-md';
  const mobileCss = read('../../views/library/library/mobile-library.css');
  const mobileRule = '.library-view[data-mobile-pane] .inbox-md';

  it('removes the max-width cap for the document preview', () => {
    expect(ruleBody(documentCss, fill)).toMatch(/max-width:\s*none/);
  });

  it('uses the thread prose type scale, which the preview rules out-rank', () => {
    const thread = (selector: string) => ruleBody(globalCss, `.thread-timeline-row ${selector}`)?.match(/font-size:\s*(\d+px)/)?.[1];
    const mine = (selector: string) => ruleBody(documentCss, `${typed}${selector}`)?.match(/font-size:\s*(\d+px)/)?.[1];
    for (const selector of ['', ' h1', ' h2', ' h3', ' h4']) {
      const inbox = `.inbox-md${selector}`;
      expect(mine(selector)).toBeDefined();
      expect(mine(selector)).toBe(thread(inbox));
    }
  });

  it('uses the thread line height', () => {
    const lineHeight = (body?: string) => body?.match(/line-height:\s*([\d.]+)/)?.[1];
    expect(lineHeight(ruleBody(documentCss, typed))).toBeDefined();
    expect(lineHeight(ruleBody(documentCss, typed))).toBe(lineHeight(ruleBody(globalCss, '.thread-timeline-row .inbox-md')));
  });

  it('out-ranks both caps that would otherwise narrow it', () => {
    const caps = ['.thread-file-preview .inbox-md', '.explorer-md-preview .inbox-md'];
    for (const cap of caps) {
      expect(ruleBody(globalCss, cap)).toMatch(/max-width:/);
      expect(outranks(fill, cap)).toBe(true);
    }
  });

  it('counts attribute selectors and :not() when comparing specificity', () => {
    expect(specificity(mobileRule)).toEqual([0, 3, 0]);
    expect(specificity(fill)).toEqual([0, 3, 0]);
    expect(specificity(typed)).toEqual([0, 5, 0]);
  });

  it('does not tie with the compact Library type rule: that rule is excluded from the preview type rules', () => {
    // The compact Library sets its own font-size and line-height at the same specificity as `fill`.
    expect(ruleBody(mobileCss, mobileRule)).toMatch(/font-size:\s*16px/);
    expect(ruleBody(documentCss, fill)).not.toMatch(/font-size|line-height/);
    // So the type rules must not apply inside it, whatever the bundle order.
    expect(typed).toContain(':not(.library-view[data-mobile-pane] *)');
    expect(typed).toContain('.library-view[data-mobile-pane]');
  });
});
