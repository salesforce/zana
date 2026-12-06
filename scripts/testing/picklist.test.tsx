// @vitest-environment jsdom
import { useState } from 'react';
import { act, cleanup, render, screen } from '@testing-library/react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PopoverPicklist } from '@zana-ai/zcc-ui/popover-picklist';
import { choosePicklistValue, clickAfterEffects, openPicklist } from './picklist';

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

  it('stops observing after a successful open and after a click that throws', () => {
    const disconnect = vi.spyOn(MutationObserver.prototype, 'disconnect');
    render(<Field />);
    openPicklist(screen.getByRole('button', { name: 'Colour' }));
    expect(disconnect).toHaveBeenCalledTimes(1);

    const broken = document.createElement('button');
    broken.setAttribute('aria-label', 'Broken');
    broken.setAttribute('aria-haspopup', 'listbox');
    broken.setAttribute('aria-expanded', 'false');
    broken.dispatchEvent = () => { throw new Error('dispatch failed'); };
    document.body.appendChild(broken);
    expect(() => openPicklist(broken)).toThrow('dispatch failed');
    expect(disconnect).toHaveBeenCalledTimes(2);
    broken.remove();
    disconnect.mockRestore();
  });

  it('opens a picklist that was clicked before its passive effects ran', async () => {
    // Mounted outside act() and clicked between commit and passive effects, as when a
    // poll lands during findBy*. A raw click leaves aria-expanded=false; the helper must still open it.
    const env = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
    const previous = env.IS_REACT_ACT_ENVIRONMENT;
    env.IS_REACT_ACT_ENVIRONMENT = false;
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    try {
      root.render(<PopoverPicklist ariaLabel="Early" value="" options={options} onChange={() => {}} />);
      const trigger = await new Promise<HTMLElement>((resolve) => {
        const observer = new MutationObserver(() => {
          const found = host.querySelector<HTMLElement>('button');
          if (found) { observer.disconnect(); resolve(found); }
        });
        observer.observe(host, { childList: true, subtree: true });
      });
      env.IS_REACT_ACT_ENVIRONMENT = previous;
      expect(openPicklist(trigger).getAttribute('role')).toBe('listbox');
    } finally {
      env.IS_REACT_ACT_ENVIRONMENT = previous;
      act(() => root.unmount());
      host.remove();
    }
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

  it('clickAfterEffects opens a picklist trigger', () => {
    render(<Field />);
    const trigger = screen.getByRole('button', { name: 'Colour' });
    clickAfterEffects(trigger);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByRole('option', { name: 'Alpha' })).toBeTruthy();
  });
});
