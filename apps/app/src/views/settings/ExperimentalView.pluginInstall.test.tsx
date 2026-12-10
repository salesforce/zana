// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { AppConfig } from '@zana-ai/zcc-domain/product';
import { ExperimentalView } from './ExperimentalView.js';

const base: AppConfig = {
  version: 1,
  theme: 'system',
  shell: '/bin/zsh',
  claudeBinary: 'claude',
  fontSize: 13,
  lastProjectId: null,
  worktreeIsolationDefault: true
};

afterEach(cleanup);

it.each([undefined, false, true])('persists the plugin folder-install opt-in, off by default (%s)', enabled => {
  const update = vi.fn();
  render(<ExperimentalView config={{ ...base, pluginFolderInstallEnabled: enabled }} onConfigDraft={vi.fn()} onUpdate={update} />);
  const toggle = screen.getByRole('switch', { name: 'Install plugins from a local folder' });
  expect(toggle.getAttribute('aria-checked')).toBe(String(enabled ?? false));
  fireEvent.click(toggle);
  expect(update).toHaveBeenCalledExactlyOnceWith({ pluginFolderInstallEnabled: !(enabled ?? false) });
});
