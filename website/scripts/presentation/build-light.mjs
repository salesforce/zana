// From the monorepo root: node website/scripts/presentation/build-light.mjs
// Generate all three downloadable/preview assets from the canonical dark deck.
import { readFile, writeFile } from 'node:fs/promises';
import { chromium } from '@playwright/test';
import sharp from 'sharp';

const assets = new URL('../../public/media/presentations/', import.meta.url);
const asset = name => new URL(name, assets);
const dark = await readFile(asset('zana.html'), 'utf8');
const theme = await readFile(new URL('light.css', import.meta.url), 'utf8');
const light = dark.replace('</head>', () => '<style id="light-edition">\n' + theme + '</style>\n</head>');
const htmlFile = asset('zana-light.html');
await writeFile(htmlFile, light);

const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1600, height: 900 }, offline: true });
  await page.goto(htmlFile.href);
  // Assemble the PDF from the live, fully built state of each slide. Text and
  // links stay native in the PDF, including the links on the closing slide.
  await page.addStyleTag({ content: `
    *, *::before, *::after { animation: none !important; transition: none !important; }
    .hud, .notes { display: none !important; }
    @page { size: 1600px 900px; margin: 0; }
    @media print {
      * { print-color-adjust: exact; }
      html, body { height: auto; overflow: visible; }
      .sheet { position: relative; isolation: isolate; overflow: clip; width: 1600px; height: 900px; break-inside: avoid; break-after: page; background: var(--bg); }
      .sheet:last-child { break-after: auto; }
      /* Center the cover copy in page coordinates before print fragmentation. */
      .sheet .hero .copy { top: 0; bottom: 0; transform: none; display: flex; flex-direction: column; align-items: flex-start; justify-content: center; }
      .sheet > .slide, .sheet > .bg, .sheet > .prog, .sheet > .brandfoot { position: absolute; }
    }
  ` });
  await page.evaluate(async () => {
    await document.fonts.ready;
    await Promise.all([...document.images].map(image => image.decode()));
  });
  await writeFile(asset('zana-light-cover.webp'), await sharp(await page.screenshot()).webp({ quality: 88 }).toBuffer());

  const pages = await page.evaluateHandle(() => document.createDocumentFragment());
  const total = await page.locator('#stage > .slide').count();
  for (let n = 0; n < total; n++) {
    const slide = page.locator('#stage > .slide.on');
    if (await slide.getAttribute('id') === 'squad-slide') {
      await slide.getByText('2 agents working', { exact: true }).waitFor();
      await slide.getByRole('button', { name: 'Pause', exact: true }).click();
    }
    await page.evaluate(fragment => {
      const sheet = document.createElement('div');
      sheet.className = 'sheet';
      for (const node of document.querySelectorAll('#stage > :is(.bg, .prog, .slide.on, .brandfoot)')) {
        sheet.append(node.cloneNode(true));
      }
      fragment.append(sheet);
    }, pages);
    if (n + 1 < total) await page.keyboard.press('ArrowRight');
  }
  await page.evaluate(fragment => document.body.replaceChildren(fragment), pages);
  await pages.dispose();
  await writeFile(asset('zana-light.pdf'), await page.pdf({ printBackground: true, preferCSSPageSize: true }));
} finally {
  await browser.close();
}
