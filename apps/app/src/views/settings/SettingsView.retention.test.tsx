// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const set = vi.hoisted(() => vi.fn());
vi.mock('../../lib/product-client.js', () => ({ product: {
  config: { get: vi.fn(async () => ({ cliFriendlyModeEnabled: true, cliFinishedRetention: { maxCount: 10 } })), set, onChanged: () => () => {} },
  hosts: { list: vi.fn(async () => []), onChanged: () => () => {} },
  app: { homedir: vi.fn(async () => '/home/u') },
  openers: { openIn: vi.fn(async () => undefined) }
} }));
vi.mock('@/components/ui/PopoverPicklist', () => ({
  PopoverPicklist: (props: any) => (
    <select aria-label={props.ariaLabel} value={props.value} onChange={(event) => props.onChange(event.target.value)}>
      {props.options?.map((opt: any) => <option key={opt.value} value={opt.value}>{opt.label}</option>)}
    </select>
  ),
}));
import { useData, useUi } from '@/store';
import { SettingsView } from './SettingsView';

beforeEach(() => {
  set.mockReset();
  set.mockImplementation(async (patch: object) => patch);
  useData.setState({ cliFinishedRetention: undefined });
  useUi.setState({ settingsTab: 'agents', settingsAnchor: null });
});
afterEach(cleanup);

it('mirrors a retention change made in Settings into the store', async () => {
  render(<MemoryRouter initialEntries={['/settings']}><SettingsView /></MemoryRouter>);
  await waitFor(() => expect((screen.getByLabelText('Keep last') as HTMLSelectElement).value).toBe('10')); // stored policy loaded, so 20 loosens and needs no preview
  fireEvent.change(screen.getByLabelText('Keep last'), { target: { value: '20' } });
  await waitFor(() => expect(useData.getState().cliFinishedRetention).toEqual({ maxCount: 20 }));
  expect(set).toHaveBeenCalledWith({ cliFinishedRetention: { maxCount: 20 } });
});
