// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { createElement } from 'react';
import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { experimental_MachineSetup } from '@zana-ai/zcc-plugin-sdk/app';
import { installPluginRuntime } from './plugin-runtime.js';

vi.mock('../hooks/useHosts.js', () => ({ useHosts: () => [] }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it('loads the connection methods from the machine setup SDK component', async () => {
  vi.stubGlobal('__ZCC_HOST_REACT__', React);
  vi.stubGlobal('__ZCC_PLUGIN_RUNTIME__', undefined);
  installPluginRuntime();
  render(createElement(experimental_MachineSetup, { onClose: vi.fn() }));
  expect(screen.getByRole('status').textContent).toContain('Loading connection options');
  expect(await screen.findByRole('group', { name: 'Connection methods' })).toBeTruthy();
  expect(screen.getByRole('button', { name: /Add machine/ })).toBeTruthy();
});
