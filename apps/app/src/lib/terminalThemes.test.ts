import { describe, expect, it } from 'vitest';
import { resolveTerminalTheme as sharedPalette } from '@zana-ai/zcc-ui/terminal-palettes';
import { resolveTerminalTheme } from './terminalThemes.js';

describe('desktop terminal appearance', () => {
  it('uses the same automatic and explicit palettes as plugin terminal surfaces', () => {
    expect(resolveTerminalTheme(undefined, 'light')).toBe(sharedPalette('github-light', 'dark'));
    expect(resolveTerminalTheme('nord', 'light')).toBe(sharedPalette('nord', 'dark'));
  });
});
