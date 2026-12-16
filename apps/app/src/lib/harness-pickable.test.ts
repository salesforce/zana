import { describe, expect, it } from 'vitest';
import type { HarnessAdapterDescriptor } from '@zana-ai/zcc-domain/harness-adapter';
import {
  descriptorsForProject,
  isHiddenFamily,
  isHiddenProfile,
  presentedFamilyLabel,
  presentedProviderLabel,
  presentedSessionTitle,
  pickableHarnessDescriptors,
  shownHarnessId,
  shownProfileId,
  shownProfileLabel,
  withSupersededFamilies
} from './harness-pickable';

const d = (id: string, label: string, extra: Partial<HarnessAdapterDescriptor> = {}) =>
  ({ id, label, agentDefaultEligible: true, ...extra }) as HarnessAdapterDescriptor;

const bothPresent = [d('claude', 'Claude'), d('cursor', 'Cursor', { supersededBy: 'grok' }), d('grok', 'Grok Build')];
const cursorIsGrok = [d('cursor', 'Grok Build'), d('grok', 'Grok Build', { supersededBy: 'cursor' })];
const legacy = [d('cursor', 'Cursor'), d('grok', 'Grok Build')];

describe('pickableHarnessDescriptors', () => {
  it('drops superseded and ineligible descriptors', () => {
    expect(pickableHarnessDescriptors(bothPresent).map((e) => e.id)).toEqual(['claude', 'grok']);
    expect(pickableHarnessDescriptors(cursorIsGrok).map((e) => e.id)).toEqual(['cursor']);
    expect(pickableHarnessDescriptors([d('shell', 'Shell', { agentDefaultEligible: false })])).toEqual([]);
  });

  it('keeps both rows for legacy Cursor beside an uninstalled Grok', () => {
    expect(pickableHarnessDescriptors(legacy).map((e) => e.label)).toEqual(['Cursor', 'Grok Build']);
  });
});

describe('shownHarnessId', () => {
  it('displays a saved Cursor value as Grok Build only while Cursor is hidden', () => {
    expect(shownHarnessId('cursor', bothPresent)).toBe('grok');
    expect(shownHarnessId('cursor', cursorIsGrok)).toBe('cursor');
    expect(shownHarnessId('cursor', legacy)).toBe('cursor');
  });

  it('passes empty, unknown and unloaded values through', () => {
    expect(shownHarnessId('', bothPresent)).toBe('');
    expect(shownHarnessId('mystery', bothPresent)).toBe('mystery');
    expect(shownHarnessId('cursor', null)).toBe('cursor');
    expect(shownHarnessId('cursor', undefined)).toBe('cursor');
  });
});

describe('profiles', () => {
  it('maps saved Cursor profiles to Grok Build ones while hidden and labels them without "Cursor"', () => {
    expect(isHiddenProfile('cursor-yolo', bothPresent)).toBe(true);
    expect(shownProfileId('cursor-resume', bothPresent)).toBe('grok-resume');
    expect(shownProfileLabel('cursor', bothPresent)).toBe('Grok Build');
    expect(shownProfileLabel('cursor-yolo', bothPresent)).toBe('Grok Build YOLO');
  });

  it('relabels the Cursor profiles when cursor-agent is Grok and the standalone is hidden', () => {
    expect(isHiddenProfile('cursor', cursorIsGrok)).toBe(false);
    expect(isHiddenProfile('grok', cursorIsGrok)).toBe(true);
    expect(shownProfileLabel('cursor', cursorIsGrok)).toBe('Grok Build');
    expect(shownProfileLabel('cursor-resume', cursorIsGrok)).toBe('Grok Build Resume');
    expect(shownProfileLabel('cursor-yolo', cursorIsGrok)).toBe('Grok Build YOLO');
  });

  it('keeps Cursor labels for legacy Cursor, and for an unloaded roster', () => {
    expect(shownProfileLabel('cursor-yolo', legacy)).toBe('Cursor YOLO');
    expect(shownProfileLabel('cursor', [])).toBe('Cursor');
    expect(isHiddenProfile('cursor', [])).toBe(false);
    expect(shownProfileLabel('claude-yolo', bothPresent)).toBe('Claude YOLO');
  });
});

describe('withSupersededFamilies', () => {
  const installed = { availability: { enabled: true, installed: true } };
  const hiddenCursor = [d('cursor', 'Cursor', { supersededBy: 'grok', ...installed }), d('grok', 'Grok Build')];
  const hiddenGrok = [d('cursor', 'Grok Build'), d('grok', 'Grok Build', { supersededBy: 'cursor', ...installed })];
  it('lets a saved hidden family resolve while the shown one is available and its own binary is installed', () => {
    expect(withSupersededFamilies(['claude', 'grok'], hiddenCursor)).toEqual(['claude', 'grok', 'cursor']);
    expect(withSupersededFamilies(['cursor'], hiddenGrok)).toEqual(['cursor', 'grok']);
  });

  it('does not treat the replacement as proof the hidden family can launch (Grok installed, cursor-agent missing)', () => {
    const missing = [d('cursor', 'Cursor', { supersededBy: 'grok', availability: { enabled: true, installed: false } }), d('grok', 'Grok Build')];
    expect(withSupersededFamilies(['claude', 'grok'], missing)).toEqual(['claude', 'grok']);
    expect(withSupersededFamilies(['claude', 'grok'], bothPresent)).toEqual(['claude', 'grok']);
  });

  it('adds nothing when the shown family is unavailable, for legacy Cursor, or for an unloaded roster', () => {
    expect(withSupersededFamilies(['claude'], hiddenCursor)).toEqual(['claude']);
    expect(withSupersededFamilies(['cursor', 'grok'], legacy)).toEqual(['cursor', 'grok']);
    expect(withSupersededFamilies(['cursor', 'grok'], hiddenCursor)).toEqual(['cursor', 'grok']);
    expect(withSupersededFamilies(['grok'], [])).toEqual(['grok']);
  });
});

describe('isHiddenFamily', () => {
  it('flags only the family shown in place of another', () => {
    expect(isHiddenFamily('cursor', bothPresent)).toBe(true);
    expect(isHiddenFamily('grok', bothPresent)).toBe(false);
    expect(isHiddenFamily('cursor', legacy)).toBe(false);
    expect(isHiddenFamily('', bothPresent)).toBe(false);
  });
});

describe('descriptorsForProject', () => {
  it('keeps the presentation for a local project and an unknown project', () => {
    expect(descriptorsForProject(bothPresent, { remote: undefined })).toBe(bothPresent);
    expect(descriptorsForProject(cursorIsGrok, undefined)).toBe(cursorIsGrok);
  });

  it('restores the registered families and names for a remote project', () => {
    const remote = { remote: { host: 'devbox' } };
    const hidden = descriptorsForProject(bothPresent, remote);
    expect(hidden.find((entry) => entry.id === 'cursor')).toMatchObject({ label: 'Cursor' });
    expect(hidden.some((entry) => entry.supersededBy)).toBe(false);
    expect(pickableHarnessDescriptors(hidden).map((entry) => entry.id)).toEqual(['claude', 'cursor', 'grok']);
    const relabelled = descriptorsForProject(cursorIsGrok, remote);
    expect(relabelled.map((entry) => [entry.id, entry.label, entry.supersededBy])).toEqual([
      ['cursor', 'Cursor', undefined], ['grok', 'Grok Build', undefined]
    ]);
    expect(shownHarnessId('cursor', relabelled)).toBe('cursor');
    expect(isHiddenFamily('grok', relabelled)).toBe(false);
  });

  it('returns the same list when nothing is presented, and never touches other families', () => {
    expect(descriptorsForProject(legacy, { remote: { host: 'x' } })).toBe(legacy);
    expect(descriptorsForProject(bothPresent, { remote: { host: 'x' } }).find((entry) => entry.id === 'claude')).toBe(bothPresent[0]);
  });
});

describe('presentedSessionTitle', () => {
  it('shows the product name on a session still carrying its profile title, never on a renamed one', () => {
    expect(presentedSessionTitle('Cursor', 'cursor', cursorIsGrok)).toBe('Grok Build');
    expect(presentedSessionTitle('Cursor YOLO', 'cursor-yolo', cursorIsGrok)).toBe('Grok Build YOLO');
    expect(presentedSessionTitle('Fix the login bug', 'cursor', cursorIsGrok)).toBe('Fix the login bug');
    expect(presentedSessionTitle('Cursor', 'cursor', legacy)).toBe('Cursor');
    expect(presentedSessionTitle('Cursor', 'cursor', [])).toBe('Cursor');
    expect(presentedSessionTitle('Cursor', 'cursor', null)).toBe('Cursor');
    expect(presentedSessionTitle('Claude Code', 'claude', cursorIsGrok)).toBe('Claude Code');
    expect(presentedSessionTitle('Cursor', undefined, cursorIsGrok)).toBe('Cursor');
  });
});

describe('presentedFamilyLabel', () => {
  it('relabels only a family in a superseded pair, from the registry rather than a hardcoded id', () => {
    expect(presentedFamilyLabel('cursor', cursorIsGrok)).toBe('Grok Build');
    expect(presentedFamilyLabel('cursor', bothPresent)).toBe('Grok Build');
    expect(presentedFamilyLabel('cursor', legacy)).toBeUndefined();
    // A long display name that merely differs from the registered one is not a presentation.
    expect(presentedFamilyLabel('claude', [d('claude', 'Claude Code'), ...cursorIsGrok])).toBeUndefined();
    // Another pair is handled by the same data.
    expect(presentedFamilyLabel('pi', [d('pi', 'Pi', { supersededBy: 'codex' }), d('codex', 'Codex')])).toBe('Codex');
    expect(presentedFamilyLabel(null, cursorIsGrok)).toBeUndefined();
    expect(presentedFamilyLabel('cursor', undefined)).toBeUndefined();
  });
});

describe('presentedProviderLabel', () => {
  it('names Grok Build for a Cursor provider when presentation shows it in Cursor\'s place', () => {
    for (const id of ['acp-cursor', 'cursor', 'cursor-yolo']) {
      expect(presentedProviderLabel(id, cursorIsGrok)).toBe('Grok Build');
      expect(presentedProviderLabel(id, bothPresent)).toBe('Grok Build');
    }
  });
  it('keeps the registered name on legacy Cursor, remote raw descriptors, other providers and missing data', () => {
    expect(presentedProviderLabel('acp-cursor', legacy)).toBeUndefined();
    expect(presentedProviderLabel('acp-cursor', descriptorsForProject(cursorIsGrok, { remote: true }))).toBeUndefined();
    expect(presentedProviderLabel('claude-code', cursorIsGrok)).toBeUndefined();
    expect(presentedProviderLabel('acp-cursorish', cursorIsGrok)).toBeUndefined();
    expect(presentedProviderLabel(null, cursorIsGrok)).toBeUndefined();
    expect(presentedProviderLabel('acp-cursor', [])).toBeUndefined();
  });
});
