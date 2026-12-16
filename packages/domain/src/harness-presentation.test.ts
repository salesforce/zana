import { describe, expect, it } from 'vitest';
import {
  harnessPresentation,
  presentDescriptor,
  presentedFamily,
  presentedProfile,
  unpresentDescriptor,
  type HarnessAdapterDescriptor
} from './harness-adapter.js';

const row = (family: 'cursor' | 'grok' | 'claude', installed: boolean, engine?: 'grok') => ({ family, installed, ...(engine ? { engine } : {}) });

describe('harnessPresentation', () => {
  it('shows only the standalone Grok Build when its binary is installed (both present, same binary)', () => {
    expect(harnessPresentation([row('cursor', true, 'grok'), row('grok', true)])).toEqual({
      supersededBy: { cursor: 'grok' },
      labels: {}
    });
  });

  it('hides Cursor behind the standalone binary even when cursor-agent is the legacy CLI', () => {
    expect(harnessPresentation([row('cursor', true), row('grok', true)]).supersededBy).toEqual({ cursor: 'grok' });
  });

  it('shows cursor-agent as Grok Build, and hides the absent standalone entry, when only cursor-agent is Grok', () => {
    expect(harnessPresentation([row('cursor', true, 'grok'), row('grok', false)])).toEqual({
      supersededBy: { grok: 'cursor' },
      labels: { cursor: 'Grok Build' }
    });
  });

  it('keeps Cursor as Cursor for the legacy CLI with no Grok binary', () => {
    expect(harnessPresentation([row('cursor', true), row('grok', false)])).toEqual({ supersededBy: {}, labels: {} });
  });

  it('changes nothing when Cursor is not installed, or the roster lacks either row', () => {
    expect(harnessPresentation([row('cursor', false, 'grok'), row('grok', false)])).toEqual({ supersededBy: {}, labels: {} });
    expect(harnessPresentation([row('claude', true)])).toEqual({ supersededBy: {}, labels: {} });
    expect(harnessPresentation([])).toEqual({ supersededBy: {}, labels: {} });
  });

  it('does not hide a missing alias row when the standalone is installed', () => {
    expect(harnessPresentation([row('grok', true)])).toEqual({ supersededBy: {}, labels: {} });
  });

  it('relabels without hiding when the standalone row is absent entirely', () => {
    expect(harnessPresentation([row('cursor', true, 'grok')])).toEqual({ supersededBy: {}, labels: { cursor: 'Grok Build' } });
  });
});

describe('saved values under a presentation', () => {
  const hidden = { supersededBy: { cursor: 'grok' } } as const;

  it('displays a saved Cursor family as Grok Build and leaves others alone', () => {
    expect(presentedFamily('cursor', hidden)).toBe('grok');
    expect(presentedFamily('claude', hidden)).toBe('claude');
    expect(presentedFamily('cursor', { supersededBy: {} })).toBe('cursor');
  });

  it('re-homes saved Cursor profiles on the shown family, keeping the suffix', () => {
    expect(presentedProfile('cursor', hidden)).toBe('grok');
    expect(presentedProfile('cursor-resume', hidden)).toBe('grok-resume');
    expect(presentedProfile('cursor-yolo', hidden)).toBe('grok-yolo');
    expect(presentedProfile('claude-yolo', hidden)).toBe('claude-yolo');
    expect(presentedProfile('cursor', { supersededBy: {} })).toBe('cursor');
  });

  it('does not treat a family that merely starts with the hidden name as hidden', () => {
    expect(presentedProfile('cursorish' as never, hidden)).toBe('cursorish');
  });
});

describe('presentDescriptor', () => {
  const descriptor = { id: 'cursor', label: 'Cursor' } as HarnessAdapterDescriptor;

  it('relabels and marks superseded, without mutating', () => {
    const out = presentDescriptor(descriptor, { supersededBy: { cursor: 'grok' }, labels: { cursor: 'Grok Build' } });
    expect(out).toMatchObject({ label: 'Grok Build', supersededBy: 'grok' });
    expect(descriptor).toEqual({ id: 'cursor', label: 'Cursor' });
  });

  it('returns the same object when the presentation does not touch it', () => {
    expect(presentDescriptor(descriptor, { supersededBy: {}, labels: {} })).toBe(descriptor);
  });
});

describe('unpresentDescriptor', () => {
  const cursor = { id: 'cursor', label: 'Cursor' } as HarnessAdapterDescriptor;
  const grok = { id: 'grok', label: 'Grok Build' } as HarnessAdapterDescriptor;

  it('undoes presentDescriptor for the relabelled alias and the hidden standalone', () => {
    const presentation = { supersededBy: { grok: 'cursor' as const }, labels: { cursor: 'Grok Build' } };
    expect(unpresentDescriptor(presentDescriptor(cursor, presentation))).toEqual(cursor);
    expect(unpresentDescriptor(presentDescriptor(grok, presentation))).toEqual(grok);
    const hiddenAlias = presentDescriptor(cursor, { supersededBy: { cursor: 'grok' }, labels: {} });
    expect(unpresentDescriptor(hiddenAlias)).toEqual(cursor);
  });

  it('returns an unpresented descriptor as is', () => {
    expect(unpresentDescriptor(cursor)).toBe(cursor);
    expect(unpresentDescriptor(grok)).toBe(grok);
    const other = { id: 'claude', label: 'Grok Build' } as HarnessAdapterDescriptor;
    expect(unpresentDescriptor(other)).toBe(other);
  });
});
