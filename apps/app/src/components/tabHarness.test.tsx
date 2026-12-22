// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';

import { cleanup, render } from '@testing-library/react';
import { harnessTabParts } from './tabHarness.js';

afterEach(cleanup);

vi.mock('./thread/pickers/ProviderIcon.js', () => ({
  ProviderIcon: ({ providerId }: { providerId: string }) => <i data-provider={providerId} />
}));

const providerOf = (mark: React.ReactNode) => {
  const { container } = render(<>{mark}</>);
  return container.querySelector('[data-provider]')?.getAttribute('data-provider') ?? null;
};

describe('harnessTabParts', () => {
  it('maps agent profiles to their family provider and label', () => {
    const claude = harnessTabParts({ profile: 'claude' });
    expect(claude.label).toBe('Claude Code');
    expect(claude.yolo).toBe(false);
    expect(providerOf(claude.mark)).toBe('claude-code');
    expect(providerOf(harnessTabParts({ profile: 'codex' }).mark)).toBe('codex');
  });

  it('keeps the family mark for resume and YOLO and flags posture', () => {
    const resume = harnessTabParts({ profile: 'codex-resume' });
    expect(resume.label).toBe('Codex (Resume)');
    expect(providerOf(resume.mark)).toBe('codex');
    const yolo = harnessTabParts({ profile: 'claude-yolo' });
    expect(yolo.label).toBe('Claude Code (YOLO)');
    expect(yolo.name).toBe('Claude Code');
    expect(yolo.yolo).toBe(true);
    expect(providerOf(yolo.mark)).toBe('claude-code');
    const { container } = render(<>{yolo.mark}</>);
    expect(container.querySelector('.application-tab-harness--yolo')).toBeTruthy();
  });

  it('uses the profile icon for shell', () => {
    const shell = harnessTabParts({ profile: 'shell' });
    expect(shell.label).toBe('Shell');
    expect(providerOf(shell.mark)).toBeNull();
    expect(render(<>{shell.mark}</>).container.querySelector('svg')).toBeTruthy();
  });

  it('degrades for unknown profiles without a mark or dangling suffix', () => {
    const unknown = harnessTabParts({ profile: 'mystery-agent' });
    expect(unknown.label).toBe('Mystery Agent');
    expect(unknown.mark).toBeUndefined();
  });

  it('returns nothing for empty input', () => {
    expect(harnessTabParts({}).label).toBe('');
    expect(harnessTabParts({ profile: '' }).mark).toBeUndefined();
    expect(harnessTabParts({ providerId: '' }).mark).toBeUndefined();
  });

  it('uses the thread provider id and humanizes unknown ids', () => {
    const thread = harnessTabParts({ providerId: 'claude-code' });
    expect(thread.label).toBe('Claude Code');
    expect(providerOf(thread.mark)).toBe('claude-code');
    expect(harnessTabParts({ providerId: 'acp-cursor' }).label).toBe('Cursor');
    expect(harnessTabParts({ providerId: 'acme-bot' }).label).toBe('Acme Bot');
  });

  it('prefers the profile over a provider id', () => {
    expect(harnessTabParts({ profile: 'codex', providerId: 'claude-code' }).name).toBe('Codex');
  });

  it('presents Cursor as Grok Build, with the mark and label agreeing', () => {
    const descriptors = [
      { id: 'cursor', label: 'Cursor', supersededBy: 'grok' },
      { id: 'grok', label: 'Grok Build' }
    ] as never;
    const parts = harnessTabParts({ profile: 'cursor-yolo', descriptors });
    expect(parts.name).toBe('Grok Build');
    expect(parts.label).toBe('Grok Build (YOLO)');
    expect(providerOf(parts.mark)).toBe('acp-grok');
    expect(harnessTabParts({ profile: 'cursor' }).name).toBe('Cursor');
  });
});
