import { describe, expect, it } from 'vitest';
import { isCliFriendlyMode } from './product.js';

describe('isCliFriendlyMode', () => {
  it('is off when the key is absent, false or missing config', () => {
    expect(isCliFriendlyMode({})).toBe(false);
    expect(isCliFriendlyMode({ cliFriendlyModeEnabled: false })).toBe(false);
    expect(isCliFriendlyMode(undefined)).toBe(false);
    expect(isCliFriendlyMode(null)).toBe(false);
  });
  it('is on only for a real true', () => {
    expect(isCliFriendlyMode({ cliFriendlyModeEnabled: true })).toBe(true);
    // @ts-expect-error a persisted string must not enable the mode
    expect(isCliFriendlyMode({ cliFriendlyModeEnabled: 'true' })).toBe(false);
  });
});
