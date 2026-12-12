// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { PopoverPicklist } from '../PopoverPicklist.js';

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const options = [
  { value: 'alpha', label: 'alpha' },
  { value: 'beta', label: 'beta' }
];

// jsdom does not ignore focus() on hidden elements the way browsers do, so
// record whether the menu was still unplaced when focus was requested.
function trackFocus() {
  const calls: { element: HTMLElement; menuHidden: boolean }[] = [];
  const original = HTMLElement.prototype.focus;
  vi.spyOn(HTMLElement.prototype, 'focus').mockImplementation(function (this: HTMLElement, opts?: FocusOptions) {
    const menu = this.closest<HTMLElement>('[role="listbox"]');
    calls.push({ element: this, menuHidden: menu?.style.visibility === 'hidden' });
    original.call(this, opts);
  });
  return calls;
}

it('focuses the search input once the menu is placed, so typing filters immediately', () => {
  const calls = trackFocus();
  render(<PopoverPicklist ariaLabel="Project" value="beta" options={options} onChange={vi.fn()} />);
  fireEvent.click(screen.getByRole('button', { name: 'Project' }));

  const search = screen.getByRole('textbox', { name: 'Search…' });
  expect(document.activeElement).toBe(search);
  expect(calls.filter((call) => call.element === search).every((call) => !call.menuHidden)).toBe(true);
});

it('focuses the listbox when the picklist is not searchable', () => {
  render(<PopoverPicklist ariaLabel="Mode" value="alpha" options={options} onChange={vi.fn()} searchable={false} />);
  expect(screen.getByRole('button', { name: 'Mode' }).getAttribute('aria-haspopup')).toBe('listbox');
  fireEvent.click(screen.getByRole('button', { name: 'Mode' }));
  expect(document.activeElement).toBe(screen.getByRole('listbox', { name: 'Mode' }));
});

it('switches grouped options without committing, keeps common choices and resets on dismiss', () => {
  const onChange = vi.fn();
  render(<PopoverPicklist ariaLabel="Model" value="alpha" searchable={false} groupTabsLabel="Harness"
    options={[{value:'none',label:'None'}, {...options[0]!,group:'First'}, {...options[1]!,group:'Second'}]} onChange={onChange} />);
  const trigger = screen.getByRole('button', {name:'Model'});
  expect(trigger.getAttribute('aria-haspopup')).toBe('dialog');
  fireEvent.click(trigger);
  const dialog = screen.getByRole('dialog');
  expect(document.activeElement).toBe(screen.getByRole('listbox', { name: 'Model' }));
  expect(screen.queryByRole('option',{name:'beta'})).toBeNull();
  fireEvent.click(screen.getByRole('tab',{name:'Second'}));
  expect(document.activeElement).toBe(screen.getByRole('listbox', { name: 'Model' }));
  expect(screen.getByRole('option',{name:'None'})).toBeTruthy();
  expect(screen.queryByRole('option',{name:'alpha'})).toBeNull();
  fireEvent.keyDown(dialog,{key:'Escape'});
  expect(onChange).not.toHaveBeenCalled();
  fireEvent.click(trigger);
  expect(screen.getByRole('tab',{name:'First',selected:true})).toBeTruthy();
  fireEvent.keyDown(screen.getByRole('dialog'),{key:'ArrowLeft'});
  expect(screen.getByRole('tab',{name:'Second',selected:true})).toBeTruthy();
  fireEvent.keyDown(screen.getByRole('dialog'),{key:'Enter'});
  expect(onChange).toHaveBeenCalledWith('beta');
  fireEvent.click(trigger);
  fireEvent.keyDown(screen.getByRole('dialog'),{key:'ArrowRight'});
  fireEvent.click(screen.getByRole('option',{name:'beta'}));
  expect(onChange).toHaveBeenCalledTimes(2);
});

it('refocuses the search input on reopen and returns focus to the trigger on close', () => {
  render(<PopoverPicklist ariaLabel="Project" value="beta" options={options} onChange={vi.fn()} />);
  const trigger = screen.getByRole('button', { name: 'Project' });
  fireEvent.click(trigger);
  fireEvent.keyDown(screen.getByRole('textbox', { name: 'Search…' }), { key: 'Escape' });
  expect(document.activeElement).toBe(trigger);
  fireEvent.click(trigger);
  expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Search…' }));
});

it.each(['native', 'aria'])('keeps the menu and keyboard focus inside a %s modal', kind => {
  const picker = <PopoverPicklist ariaLabel="Project" value="alpha" options={options} onChange={vi.fn()} />;
  const dismiss = vi.fn();
  const onKeyDown = (event: { key: string }) => { if (event.key === 'Escape') dismiss(); };
  render(kind === 'native' ? <dialog open onKeyDown={onKeyDown}>{picker}</dialog> : <div role="dialog" aria-modal="true" onKeyDown={onKeyDown}>{picker}</div>);
  const dialog = screen.getByRole('dialog');
  const trigger = screen.getByRole('button', { name: 'Project' });
  fireEvent.keyDown(trigger, { key: 'ArrowDown' });
  expect(dialog.contains(screen.getByRole('listbox'))).toBe(true);
  expect(dialog.contains(document.activeElement)).toBe(true);
  const search = screen.getByRole('textbox', { name: 'Search…' });
  fireEvent.keyDown(search, { key: 'Escape' });
  expect(document.activeElement).toBe(trigger);
  expect(dismiss).not.toHaveBeenCalled();
  expect(screen.getByRole('dialog')).toBe(dialog);
  fireEvent.click(trigger);
  // Normal browser Tab handling should proceed from the trigger.
  expect(fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Tab' })).toBe(true);
  expect(document.activeElement).toBe(trigger);
  expect(screen.queryByRole('listbox')).toBeNull();
});

it('lets Escape close the picker before a containing dialog handles document capture', () => {
  const dismiss = vi.fn();
  document.addEventListener('keydown', dismiss, true);
  try {
    render(<dialog open><PopoverPicklist ariaLabel="Mode" value="alpha" options={options} onChange={vi.fn()} /></dialog>);
    const trigger = screen.getByRole('button', { name: 'Mode' });
    fireEvent.click(trigger);
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Escape' });
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(document.activeElement).toBe(trigger);
    expect(dismiss).not.toHaveBeenCalled();
    fireEvent.keyDown(trigger, { key: 'Escape' });
    expect(dismiss).toHaveBeenCalledTimes(1);
  } finally {
    document.removeEventListener('keydown', dismiss, true);
  }
});

it('preserves focus moved by a selection, and ignores choices when the form becomes disabled', () => {
  const next = document.createElement('button');
  document.body.append(next);
  const onChange = vi.fn(() => next.focus());
  const field = (disabled: boolean) => <fieldset disabled={disabled}>
    <PopoverPicklist ariaLabel="Project" value="alpha" options={options} onChange={onChange} />
  </fieldset>;
  try {
    const { rerender } = render(field(false));
    fireEvent.click(screen.getByRole('button', { name: 'Project' }));
    rerender(field(true));
    fireEvent.click(screen.getByRole('option', { name: 'beta' }));
    expect(onChange).not.toHaveBeenCalled();
    rerender(field(false));
    fireEvent.click(screen.getByRole('option', { name: 'beta' }));
    expect(onChange).toHaveBeenCalledWith('beta');
    expect(document.activeElement).toBe(next);
  } finally {
    next.remove();
  }
});

it('keeps the menu anchored when the surrounding panel scrolls or the viewport resizes', () => {
  render(<div data-testid="pane"><PopoverPicklist ariaLabel="Project" value="beta" options={options} onChange={vi.fn()} /></div>);
  const trigger = screen.getByRole('button', {name: 'Project'});
  const rect = (top: number) => ({ top, bottom: top + 30, left: 50, right: 250, width: 200, height: 30 }) as DOMRect;
  const bounds = vi.spyOn(trigger, 'getBoundingClientRect').mockReturnValue(rect(150));
  fireEvent.click(trigger);
  const menu = screen.getByRole('listbox');
  expect(menu.style.top).toBe('184px');
  bounds.mockReturnValue(rect(90));
  fireEvent.scroll(screen.getByTestId('pane'));
  expect(menu.style.top).toBe('124px');
  bounds.mockReturnValue(rect(window.innerHeight - 40));
  fireEvent.resize(window);
  expect(menu.style.bottom).toBe('44px');
});

it('anchors the menu to its parent when the trigger is narrower than the control', () => {
  render(<div data-testid="anchor"><PopoverPicklist anchorToParent ariaLabel="Project" value="beta" options={options} onChange={vi.fn()} /></div>);
  const parent = screen.getByTestId('anchor');
  vi.spyOn(parent, 'getBoundingClientRect').mockReturnValue(new DOMRect(50, 80, 250, 32));
  fireEvent.click(screen.getByRole('button', { name: 'Project' }));
  expect(screen.getByRole('listbox').style.top).toBe('116px');
  expect(screen.getByRole('listbox').style.left).toBe('50px');
});
