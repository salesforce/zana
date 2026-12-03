import type { Locator } from '@playwright/test';
import { expect } from '../fixtures/app.js';
import type { App } from './herdr-fixture.js';

export async function paintedContrast(app: App, terminal: Locator, marker: string) {
  const rows = terminal.locator('.xterm-rows');
  await expect(rows).toContainText(marker);
  const bounds = await rows.evaluate((container, marker) => {
    for (const row of container.children) {
      const start = (row.textContent || '').indexOf(marker);
      if (start < 0) continue;
      const walk = row.ownerDocument.createTreeWalker(row, NodeFilter.SHOW_TEXT);
      let offset = 0;
      const range = row.ownerDocument.createRange();
      while (walk.nextNode()) {
        const node = walk.currentNode;
        const size = node.textContent?.length || 0;
        if (start >= offset && start < offset + size) range.setStart(node, start - offset);
        if (start + marker.length > offset && start + marker.length <= offset + size) {
          range.setEnd(node, start + marker.length - offset);
          const r = range.getBoundingClientRect();
          return { x: r.left, y: r.top, width: r.width, height: r.height };
        }
        offset += size;
      }
    }
    throw new Error('No painted range for ' + marker);
  }, marker);
  expect(bounds.width).toBeGreaterThan(55);
  const native = await app.electron.browserWindow(app.window);
  try {
    return await native.evaluate(async (win, bounds) => {
      const factor = win.webContents.getZoomFactor();
      const rect = {
        x: Math.floor(bounds.x * factor), y: Math.floor(bounds.y * factor),
        width: Math.ceil(bounds.width * factor), height: Math.ceil(bounds.height * factor),
      };
      const image = await win.webContents.capturePage(rect, { stayHidden: true, stayAwake: true });
      const pixels = image.toBitmap();
      const colors = new Map<number, number>();
      for (let i = 0; i + 3 < pixels.length; i += 4) {
        const rgb = pixels[i + 2] * 65536 + pixels[i + 1] * 256 + pixels[i];
        colors.set(rgb, (colors.get(rgb) || 0) + 1);
      }
      const luminance = (rgb: number) => {
        const parts = [(rgb >>> 16) & 255, (rgb >>> 8) & 255, rgb & 255].map(value => value / 255)
          .map(value => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
        return parts[0] * 0.2126 + parts[1] * 0.7152 + parts[2] * 0.0722;
      };
      const background = [...colors].sort((first, second) => second[1] - first[1])[0];
      if (!background) throw new Error('No pixels captured');
      const backgroundLuminance = luminance(background[0]);
      // Whole glyphs contribute many pixels of the same ink. Discard isolated
      // antialiasing fringes before measuring the luminance contrast.
      const minimumInkPixels = Math.max(5, Math.ceil(pixels.length / 4 * 0.002));
      let contrast = 1;
      for (const [rgb, count] of colors) {
        if (count < minimumInkPixels) continue;
        const ink = luminance(rgb);
        const ratio = (Math.max(backgroundLuminance, ink) + 0.05) / (Math.min(backgroundLuminance, ink) + 0.05);
        contrast = Math.max(contrast, ratio);
      }
      return contrast;
    }, bounds);
  } finally { await native.dispose(); }
}
