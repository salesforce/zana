/** @vitest-environment happy-dom */
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Team } from '@zana-ai/zcc-domain/product';
import { choosePicklistValue } from '../../../../scripts/testing/picklist.js';
import { SquadEditor } from './SquadEditor.js';

const save = vi.hoisted(() => vi.fn());
vi.mock('../lib/product-client.js', () => ({ product: { teams: { save } } }));
vi.mock('./ImprovePromptButton.js', () => ({ ImprovePromptButton: () => null }));
vi.mock('../store.js', () => {
  const state = {
    personas: [
      { id: 'lead', name: 'Lead', modelLevel: 'medium' },
      { id: 'dev', name: 'Engineer', roles: ['developer'], description: 'Implements changes.' },
      { id: 'qa', name: 'Reviewer', modelLevel: 'high', model: 'test-model', reasoningLevel: 'high',
        roles: ['review'], skills: [], mcpServers: [] }
    ],
    projects: [], pushToast: vi.fn()
  };
  const select = (selector: (s: typeof state) => unknown) => selector(state);
  return { usePersonas: select, useData: select, useUi: select };
});

const team: Team = {
  id: 'user:test', source: 'user', name: 'Review Squad', transport: 'CLI', orchestratorPersonaId: 'lead',
  slots: [{ personaId: 'dev' }, { personaId: 'lead' }, { personaId: 'qa', label: 'Audit', roles: ['security'] }]
};
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
const map = () => within(screen.getByRole('region', { name: 'Squad configuration map' }));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); save.mockReset(); });

describe('Squad configuration map', () => {
  it('edits a worker in place, retaining its original slot and routing tags through a round trip', async () => {
    save.mockResolvedValue({ ok: true, value: team });
    render(<SquadEditor team={team} mode="edit" onClose={vi.fn()} />);
    click('Map');
    expect(map().getByText('3 agents · 1 coordinator')).toBeTruthy();
    expect(map().getByRole('button', { name: /Engineer developer/ })).toBeTruthy();
    click(/^Audit/);
    expect(map().getByText('test-model')).toBeTruthy();
    expect(map().getAllByText('Always-allowed only')).toHaveLength(2);
    expect(map().getByText('Reviewer')).toBeTruthy();
    expect(map().queryByText('review')).toBeNull();
    click('Add one worker');
    fireEvent.click(map().getByLabelText('Start when needed'));
    fireEvent.click(map().getByLabelText('Fresh session per unit'));
    expect(map().getByText('2 at launch · 2 on demand')).toBeTruthy();
    click('Roster');
    const quantities = screen.getAllByRole('spinbutton', { name: 'Tab count' }) as HTMLInputElement[];
    expect(quantities.map(q => q.value)).toEqual(['1', '1', '2']);
    fireEvent.change(quantities[0]!, { target: { value: '3' } });
    click('Map');
    expect(map().getByText('4 at launch · 2 on demand')).toBeTruthy();
    click('Save');
    await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    expect(save.mock.calls[0]![0].slots).toEqual([
      { personaId: 'dev', quantity: 3 }, { personaId: 'lead', quantity: 1 },
      { personaId: 'qa', label: 'Audit', roles: ['security'], quantity: 2, startOnDemand: true, freshContextPerUnit: true }
    ]);
  });

  it('shows a standalone coordinator once and keeps a builtin read-only until override', () => {
    render(<SquadEditor team={{ ...team, source: 'builtin', slots: [{ personaId: 'dev', quantity: 2 }] }}
      mode="view" onClose={vi.fn()} />);
    click('Map');
    expect(map().getByText('3 agents · 1 coordinator')).toBeTruthy();
    expect(map().queryByRole('checkbox')).toBeNull();
    expect(map().queryByRole('button', { name: 'Add one worker' })).toBeNull();
    click('Edit override');
    click(/^Lead/);
    expect(map().queryByRole('button', { name: 'Add one worker' })).toBeNull();
    expect(map().queryByRole('checkbox')).toBeNull();
    click(/^Engineer/);
    click('Remove one worker');
    expect(map().getByText('2 agents · 1 coordinator')).toBeTruthy();
    expect(map().getByRole('button', { name: 'Remove one worker' }).hasAttribute('disabled')).toBe(true);
  });

  it('respects Modern mode, and counts duplicate worker slots and a repeated coordinator correctly', () => {
    render(<SquadEditor team={{ ...team, transport: 'MODERN', limits: { maxConcurrent: 3 },
      slots: [{ personaId: 'lead', quantity: 2 }, { personaId: 'dev' }, { personaId: 'lead' },
        { personaId: 'dev', quantity: 16, label: 'Second', startOnDemand: true }] }}
      mode="edit" onClose={vi.fn()} />);
    expect(screen.getByText('· 18 tabs')).toBeTruthy();
    click('Map');
    expect(map().getByText('18 agents · 1 coordinator')).toBeTruthy();
    expect(map().getByText(/exceeds the limit of 3/)).toBeTruthy();
    expect(map().queryByRole('checkbox')).toBeNull();
    click(/^Second/);
    expect(map().getByRole('button', { name: 'Add one worker' }).hasAttribute('disabled')).toBe(true);
    click('Roster');
    choosePicklistValue(screen.getByLabelText('Squad launch mode'), 'CLI');
    click('Map');
    expect(map().getByText('2 at launch · 16 on demand')).toBeTruthy();
  });

  it('adds a worker when all personas are in use and maps duplicate workers separately', () => {
    render(<SquadEditor team={team} mode="edit" onClose={vi.fn()} />);
    click('Add slot');
    click('Map');
    expect(map().getByText('4 agents · 1 coordinator')).toBeTruthy();
    expect(map().getAllByRole('button', { name: /^Engineer/ })).toHaveLength(2);
  });

  it('handles empty and missing-persona rosters without inventing a coordinator or dirtying the draft', () => {
    const close = vi.fn();
    const confirm = vi.fn(() => false);
    vi.stubGlobal('confirm', confirm);
    const view = render(<SquadEditor team={null} mode="edit" onClose={close} />);
    click('Map');
    click('Open roster');
    expect(screen.getByText(/No slots yet/)).toBeTruthy();
    view.unmount();
    render(<SquadEditor team={{ ...team, orchestratorPersonaId: undefined, slots: [{ personaId: 'gone' }] }}
      mode="edit" onClose={close} />);
    click('Map');
    expect(map().getByText('1 agent · No coordinator')).toBeTruthy();
    expect(map().getByText('Unknown persona · gone')).toBeTruthy();
    click('Cancel');
    expect(close).toHaveBeenCalledOnce();
    expect(confirm).not.toHaveBeenCalled();
    click('Add one worker');
    click('Cancel');
    expect(confirm).toHaveBeenCalledOnce();
    expect(close).toHaveBeenCalledOnce();
  });
});
