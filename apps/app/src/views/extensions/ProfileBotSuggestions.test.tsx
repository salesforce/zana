// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ProfileBotSuggestions, selectedBotPins, suggestionKey } from './ProfileBotSuggestions.js';

afterEach(cleanup);
it('recovers an unavailable choice and rejects it at install time', () => {
  const suggested = { contributorId: 'publisher', templateKey: 'review', label: 'Reviewer' };
  const foreign = { id: 'same-id', contributorId: 'other', projectId: 'project', name: 'Reviewer', templateKey: 'review' };
  const selected = new Map([[suggestionKey(suggested), 'same-id']]);
  const onSelect = vi.fn();
  render(<ProfileBotSuggestions suggestions={[suggested]} directory={[foreign]} loading={false} failed selected={selected} onSelect={onSelect} />);
  expect(screen.getByRole('status').textContent).toContain('unavailable');
  expect(screen.getByText('No installed match')).toBeTruthy();
  expect(() => selectedBotPins([suggested], [foreign], selected)).toThrow('no longer available');
  fireEvent.click(screen.getByRole('button', { name: 'Clear unavailable selection' }));
  expect(onSelect).toHaveBeenCalledWith(suggestionKey(suggested));
});
