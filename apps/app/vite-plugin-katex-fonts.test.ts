import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { expect, it } from 'vitest';
import { katexDesktopFonts } from './vite-plugin-katex-fonts.js';

const path = createRequire(import.meta.url).resolve('katex/dist/katex.min.css');
const css = readFileSync(path, 'utf8');
const plugin = katexDesktopFonts();

it('keeps every installed KaTeX face with its original WOFF2 URL and no legacy file references', () => {
  const faces = css.match(/@font-face\{[^}]+\}/g)!;
  const fonts = css.match(/url\([^)]+\.woff2\)/g)!;
  expect(fonts.length).toBeGreaterThan(0);
  expect(faces).toHaveLength(fonts.length);
  const result = plugin.transform(css, path)!;
  expect(result.match(/url\([^)]+\.woff2\)/g)).toEqual(fonts);
  expect(result.match(/@font-face\{/g)).toHaveLength(faces.length);
  expect(result).not.toMatch(/\.(woff|ttf)\)/);
  expect(result.replace(/@font-face\{[^}]+\}/g, '')).toBe(css.replace(/@font-face\{[^}]+\}/g, ''));
});

it('preserves incomplete or mixed lists and leaves other stylesheets alone', () => {
  const source = 'src:url(fonts/KaTeX_Main-Regular.woff2) format("woff2"),url(fonts/KaTeX_Other.woff) format("woff"),url(fonts/KaTeX_Other.ttf) format("truetype")';
  expect(plugin.transform(source, path)).toBe(source);
  expect(plugin.transform('src:url(fonts/only.ttf)', path)).toBe('src:url(fonts/only.ttf)');
  expect(plugin.transform(css, '/another-package/dist/katex.min.css')).toBeUndefined();
  expect(plugin.transform(css, 'C:\\node_modules\\katex\\dist\\katex.min.css')).toBe(plugin.transform(css, path));
});
