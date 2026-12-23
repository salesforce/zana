import type { Plugin } from 'vite';

// Chromium uses WOFF2. Remove only KaTeX's redundant, same-face fallbacks
// before Vite resolves their URLs. A changed or incomplete list stays intact.
export function katexDesktopFonts() {
  return {
    name: 'katex-desktop-fonts',
    apply: 'build',
    enforce: 'pre',
    transform(css: string, id: string) {
      if (!/[\\/]katex[\\/]dist[\\/]katex\.min\.css$/.test(id)) return;
      return css.replace(
        /(src:url\((fonts\/KaTeX_[\w-]+)\.woff2\) format\("woff2"\)),url\(\2\.woff\) format\("woff"\),url\(\2\.ttf\) format\("truetype"\)/g,
        '$1'
      );
    }
  } satisfies Plugin;
}
