import { describe, expect, it } from 'vitest';
import { TERMINAL_THEME_IDS, type TerminalThemeId } from '@zana-ai/zcc-domain/terminal-themes';
import { resolveTerminalTheme } from './terminal-palettes.js';

describe('shared terminal palettes', () => {
  it('uses the app appearance for automatic, unset and stale settings', () => {
    for (const app of ['light', 'dark'] as const) {
      const expected = resolveTerminalTheme(app === 'light' ? 'github-light' : 'github-dark', app);
      for (const selected of [undefined, 'auto', 'retired-theme' as TerminalThemeId] as const) {
        expect(resolveTerminalTheme(selected, app)).toBe(expected);
      }
    }
  });

  it('resolves every explicit theme identically in both app appearances', () => {
    for (const theme of TERMINAL_THEME_IDS.filter(id => id !== 'auto')) {
      const palette = resolveTerminalTheme(theme, 'dark');
      expect(palette.foreground).toMatch(/^#[a-f0-9]{6}$/i);
      expect(palette.background).toMatch(/^#[a-f0-9]{6}$/i);
      expect(resolveTerminalTheme(theme, 'light')).toBe(palette);
    }
  });
});
