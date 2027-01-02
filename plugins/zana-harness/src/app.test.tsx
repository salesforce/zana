// @vitest-environment happy-dom
import { render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import harness from '../app.tsx';
import { ModelAccounts } from './ModelAccounts.js';

it('registers the account panel and an identifiable provider icon together', async () => {
  const settingsSection = vi.fn();
  const experimental_providerIcon = vi.fn();
  await harness.setup({
    slots: { settingsSection, experimental_providerIcon },
  } as unknown as Parameters<typeof harness.setup>[0]);
  expect(settingsSection).toHaveBeenCalledWith({
    id: 'model-accounts',
    title: 'Model accounts',
    component: ModelAccounts,
  });
  const { providerId, icon: Icon } = experimental_providerIcon.mock.calls[0]![0];
  expect(providerId).toBe('zana-harness');
  const { rerender } = render(<Icon />);
  expect(screen.getByTitle('Zana Harness').parentElement?.getAttribute('width')).toBe('14');
  rerender(<Icon size={24} className="provider-icon" />);
  const icon = screen.getByTitle('Zana Harness').parentElement;
  expect(icon?.getAttribute('width')).toBe('24');
  expect(icon?.getAttribute('class')).toBe('provider-icon');
});
