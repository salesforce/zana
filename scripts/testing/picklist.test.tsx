// @vitest-environment jsdom
import { useState } from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PopoverPicklist } from '@zana-ai/zcc-ui/popover-picklist';
import { choosePicklistValue, openPicklist } from './picklist';

const options = [
  { value: 'a', label: 'Alpha' },
  { value: 'b', label: 'Beta', disabled: true }
];

afterEach(cleanup);

function Field({ onChange = () => {}, remountKey = 'one' }: { onChange?: (v: string) => void; remountKey?: string }) {
  const [value, setValue] = useState('');
  return (
    <PopoverPicklist
      key={remountKey}
      ariaLabel="Colour"
      value={value as 'a'}
      options={options}
      onChange={(v) => { setValue(v); onChange(v); }}
    />
  );
}

describe('picklist test helper', () => {
  it('opens and chooses a value', () => {
    const onChange = vi.fn();
    render(<Field onChange={onChange} />);
    choosePicklistValue(screen.getByRole('button', { name: 'Colour' }), 'a');
    expect(onChange).toHaveBeenCalledWith('a');
  });

  it('reuses an already-open menu', () => {
    render(<Field />);
    const trigger = screen.getByRole('button', { name: 'Colour' });
    const first = openPicklist(trigger);
    expect(openPicklist(trigger)).toBe(first);
  });

  it('re-resolves a trigger that was replaced by a remount', () => {
    const { rerender } = render(<Field remountKey="one" />);
    const stale = screen.getByRole('button', { name: 'Colour' });
    rerender(<Field remountKey="two" />);
    expect(stale.isConnected).toBe(false);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(openPicklist(stale).getAttribute('role')).toBe('listbox');
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('"Colour" was replaced after capture'));
    warn.mockRestore();
  });

  it('does not guess between several live triggers with the same label', () => {
    const { rerender } = render(<Field remountKey="one" />);
    const stale = screen.getByRole('button', { name: 'Colour' });
    rerender(<div><Field remountKey="two" /><Field remountKey="three" /></div>);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(() => openPicklist(stale)).toThrow(/Colour \(detached/);
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it('reports trigger state when the menu cannot open', () => {
    render(<PopoverPicklist ariaLabel="Locked" value="" options={options} onChange={() => {}} disabled />);
    expect(() => openPicklist(screen.getByRole('button', { name: 'Locked' })))
      .toThrow(/Could not open picklist: Locked \(connected, disabled, aria-expanded=false\)/);
  });

  it('reports that a menu never opened: the click is seen but aria-expanded never changes', () => {
    render(<PopoverPicklist ariaLabel="Locked" value="" options={options} onChange={() => {}} disabled />);
    let message = '';
    try { openPicklist(screen.getByRole('button', { name: 'Locked' })); } catch (error) { message = (error as Error).message; }
    expect(message).toMatch(/events=\[.*click@button.*\]/);
    expect(message).toContain('ariaExpandedHistory=[false]');
    expect(message).toContain('sameTriggerStillMounted=true');
    expect(message).toContain('liveTriggersWithLabel=1');
    expect(message).toContain('listboxesInDocument=0');
  });

  it('reports that a menu opened and was closed again before the helper looked', () => {
    function Flicker() {
      return (
        <button
          type="button"
          aria-haspopup="listbox"
          aria-label="Flicker"
          aria-expanded="false"
          onClick={(event) => {
            const button = event.currentTarget;
            button.setAttribute('aria-expanded', 'true');
            button.setAttribute('aria-expanded', 'false');
          }}
        />
      );
    }
    render(<Flicker />);
    let message = '';
    try { openPicklist(screen.getByRole('button', { name: 'Flicker' })); } catch (error) { message = (error as Error).message; }
    expect(message).toContain('ariaExpandedHistory=[false -> true -> false]');
  });

  it('stops observing after a successful open', () => {
    render(<Field />);
    const trigger = screen.getByRole('button', { name: 'Colour' });
    const remove = vi.spyOn(document, 'removeEventListener');
    openPicklist(trigger);
    expect(remove.mock.calls.map(([name]) => name)).toEqual(expect.arrayContaining(['mousedown', 'pointerdown', 'keydown', 'click']));
    remove.mockRestore();
  });

  it('reports a detached trigger with no live replacement', () => {
    const orphan = document.createElement('button');
    orphan.setAttribute('aria-label', 'Gone');
    expect(() => openPicklist(orphan)).toThrow(/Gone \(detached/);
    const unlabeled = document.createElement('button');
    expect(() => openPicklist(unlabeled)).toThrow(/Could not open picklist/);
  });

  it('rejects disabled or missing options', () => {
    render(<Field />);
    const trigger = screen.getByRole('button', { name: 'Colour' });
    expect(() => choosePicklistValue(trigger, 'b')).toThrow(/option unavailable: b/);
    expect(() => choosePicklistValue(trigger, 'zzz')).toThrow(/option unavailable: zzz/);
  });
});
