// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BasicProjectShortcut } from './BasicProjectShortcut.js';
import { MobileNavDismiss } from '../mobile-nav-context.js';

const { enterProjectFocus, setBasicUiMode } = vi.hoisted(() => ({
  enterProjectFocus: vi.fn(),
  setBasicUiMode: vi.fn(),
}));
vi.mock('../../store.js', () => ({
  useUi: (select: (state: unknown) => unknown) => select({ enterProjectFocus }),
  useData: (select: (state: unknown) => unknown) => select({ projects: [
    { id: 'local', name: 'Local checkout', path: '/src/local' },
    { id: 'remote', name: 'Remote checkout', path: '/mirror', remote: { remotePath: '/server/remote' } },
  ] }),
}));
vi.mock('../../lib/basic-ui.js', () => ({ setBasicUiMode }));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('Basic project shortcut', () => {
  it('searches registered projects and opens the selected project in Advanced', () => {
    render(<BasicProjectShortcut />);
    fireEvent.click(screen.getByRole('button', { name: 'Projects' }));
    const list = screen.getByRole('listbox', { name: 'Projects' });
    fireEvent.change(screen.getByPlaceholderText('Search projects'), { target: { value: '/server/remote' } });
    expect(within(list).queryByRole('option', { name: /Local checkout/ })).toBeNull();
    fireEvent.click(within(list).getByRole('option', { name: /Remote checkout/ }));
    expect(enterProjectFocus).toHaveBeenCalledExactlyOnceWith('remote');
    expect(setBasicUiMode).toHaveBeenCalledExactlyOnceWith('advanced');
  });

  it('closes the mobile Basic drawer after opening a project', () => {
    const dismiss = vi.fn();
    render(<MobileNavDismiss.Provider value={dismiss}>
      <BasicProjectShortcut />
    </MobileNavDismiss.Provider>);
    fireEvent.click(screen.getByRole('button', { name: 'Projects' }));
    const picker = screen.getByRole('dialog');
    fireEvent.click(within(picker).getByRole('button', { name: /Local checkout/ }));
    expect(setBasicUiMode).toHaveBeenCalledExactlyOnceWith('advanced');
    expect(enterProjectFocus).toHaveBeenCalledExactlyOnceWith('local');
    expect(dismiss).toHaveBeenCalledOnce();
  });
});
