import { describe, expect, it } from 'vitest';
import type { WebPreferences } from 'electron';
import { hardenWebviewAttach, isAllowedWebviewSource } from './webview-policy.js';

describe('isAllowedWebviewSource', () => {
  it('allows exact about:blank and http(s) sources', () => {
    for (const src of ['about:blank', 'http://127.0.0.1:3000/', 'https://example.com/a']) {
      expect(isAllowedWebviewSource(src)).toBe(true);
    }
  });

  it('rejects file: sources, other schemes and missing sources', () => {
    for (const src of ['file:///tmp/a.html', 'FILE:///tmp/a.html', 'about:blank#x', 'about:srcdoc', 'javascript:alert(1)', 'app://x', '', undefined]) {
      expect(isAllowedWebviewSource(src)).toBe(false);
    }
  });
});

describe('hardenWebviewAttach', () => {
  it('forces safe preferences and drops the preload even for an allowed source', () => {
    const prefs = { contextIsolation: false, nodeIntegration: true, sandbox: false, preload: '/evil.js' };
    expect(hardenWebviewAttach(prefs, { src: 'https://example.com/' })).toBe(true);
    expect(prefs).toEqual({ contextIsolation: true, nodeIntegration: false, sandbox: true });
  });

  it('still hardens preferences while blocking a file: source', () => {
    const prefs = { nodeIntegration: true, preload: '/evil.js' } as WebPreferences;
    expect(hardenWebviewAttach(prefs, { src: 'file:///tmp/a.html' })).toBe(false);
    expect(prefs).toEqual({ contextIsolation: true, nodeIntegration: false, sandbox: true });
  });
});
