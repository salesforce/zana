// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TerminalSession } from '@zana-ai/zcc-domain/product';
import type { HarnessAdapterDescriptor } from '@zana-ai/zcc-domain/harness-adapter';
import { TabBar } from './TabBar';

const descriptors = vi.hoisted(() => ({
  value: [] as HarnessAdapterDescriptor[]
}));
vi.mock('../hooks/useHarnessDescriptors.js', () => ({ useHarnessDescriptors: () => descriptors.value }));

const d = (id: string, label: string, extra: Partial<HarnessAdapterDescriptor> = {}) =>
  ({ id, label, agentDefaultEligible: true, ...extra }) as HarnessAdapterDescriptor;
const tab = (over: Partial<TerminalSession>) =>
  ({ id: 't1', projectId: 'p1', title: 'Cursor', status: 'running', profile: 'cursor', ...over }) as unknown as TerminalSession;
const show = (t: TerminalSession, remote?: boolean) =>
  render(<TabBar projectId="p1" remote={remote} tabs={[t]} activeTabId={t.id} onSelect={() => {}} onClose={() => {}} onNewTerminal={() => {}} />);

afterEach(() => { cleanup(); descriptors.value = []; });

describe('TabBar harness presentation', () => {
  it('titles a default Cursor tab Grok Build when cursor-agent runs the Grok engine, locally only', () => {
    descriptors.value = [d('cursor', 'Grok Build'), d('grok', 'Grok Build', { supersededBy: 'cursor' })];
    show(tab({}));
    expect(screen.getByText('Grok Build', { selector: '.tab-title' })).toBeTruthy();
    expect(screen.getByLabelText('Close Grok Build')).toBeTruthy();
    cleanup();
    show(tab({}), true);
    expect(screen.getByText('Cursor', { selector: '.tab-title' })).toBeTruthy();
    cleanup();
    show(tab({ title: 'My notes' }));
    expect(screen.getByText('My notes', { selector: '.tab-title' })).toBeTruthy();
  });

  it('leaves a legacy Cursor tab alone', () => {
    descriptors.value = [d('cursor', 'Cursor'), d('grok', 'Grok Build')];
    show(tab({}));
    expect(screen.getByText('Cursor', { selector: '.tab-title' })).toBeTruthy();
  });
});
