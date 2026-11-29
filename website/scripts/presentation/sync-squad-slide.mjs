// Run from the monorepo with node website/scripts/presentation/sync-squad-slide.mjs
// after changing the homepage demo. The press download must work from file://.
import { build, transform } from 'esbuild';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const website = fileURLToPath(new URL('../../', import.meta.url));
const deck = new URL('../../public/media/presentations/zana.html', import.meta.url);
const { outputFiles } = await build({
  absWorkingDir: website,
  entryPoints: ['scripts/presentation/squad-slide.tsx'],
  bundle: true,
  write: false,
  outfile: 'squad-slide.js',
  globalName: 'squadSlide',
  format: 'iife',
  jsx: 'automatic',
  // Keep CSS module names distinct from this deck’s one-letter global classes.
  minifySyntax: true,
  minifyWhitespace: true,
  define: { 'process.env.NODE_ENV': '"production"' },
  loader: { '.webp': 'dataurl' },
  plugins: [{
    name: 'embed-product-shots',
    setup(builder) {
      builder.onResolve({ filter: /^\/product-shots\// }, ({ path }) => ({
        path: join(website, 'public', path.split('?')[0]),
      }));
    },
  }],
});

let html = await readFile(deck, 'utf8');
for (const file of outputFiles) {
  const css = file.path.endsWith('.css');
  const tag = css ? 'style' : 'script';
  const id = css ? 'squad-demo-css' : 'squad-demo-js';
  const pattern = new RegExp(`(<${tag} id="${id}">)[\\s\\S]*?(</${tag}>)`);
  if (!pattern.test(html)) throw new Error(`Missing ${id} in the press presentation`);
  const content = css ? file.text : (await transform(file.text, { minify: true })).code;
  html = html.replace(pattern, (_, start, end) => start + '\n' + content + end);
}
await writeFile(deck, html);
