// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { viewProfileCatalogSchema } from '@zana-ai/zcc-domain';
import { downloadBlob } from '../../lib/mermaidExport.js';
import { ENGINEERING, installViewProfile, profileCatalogue, type ViewProfile } from '../../lib/view-profiles.js';
import { portableViewProfile, ProfileTemplateExport } from './ProfileTemplateExport.js';
vi.mock('../../lib/mermaidExport.js', () => ({ downloadBlob: vi.fn() }));
afterEach(() => { cleanup(); localStorage.clear(); vi.clearAllMocks(); });

const edited: ViewProfile = {
  id: 'local-personal', name: 'Service team', home: 'assigned', basicHome: 'panel:notes/pad', provider: 'desk/cases',
  connectionId: 'private-org-id', source: { catalog: 'path:/internal/team', templateId: 'team-desk', version: '2.0.0' },
  providerSettings: { 'crm/sales': { connectionId: 'private-sales-id', showContext: false } },
  showContext: true, destinations: [
    { id: 'assigned', label: 'Assigned cases', visible: true }, { id: 'panel:notes/pad', visible: false, basic: true },
    { id: 'module:articles', visible: true }, { id: 'panel:optional/a', visible: false },
    { id: 'mode:crm/sales/pipeline', visible:true }, { id:'section:crm/sales', visible:true },
    { id: 'section:calendar/team', visible:true }, { id: 'mode:other/tools/summary', visible:false }
  ]
};
it('round trips Basic and Advanced layout and dependencies, excluding local identifiers and provenance', () => {
  const portable = portableViewProfile(edited, { id: 'desk', description: 'Case triage', version: '3.2.1' }, new Map([['desk', 'Service Desk']]));
  const parsed = viewProfileCatalogSchema.parse(JSON.parse(JSON.stringify(portable))).profiles[0]!;
  expect(parsed.requires).toEqual([{ pluginId: 'desk', name: 'Service Desk' }, { pluginId: 'notes', name: 'notes' }, { pluginId: 'articles', name: 'articles' },
    { pluginId:'crm', name:'crm' }, { pluginId:'calendar', name:'calendar' }]);
  for (const privateValue of ['private-org-id', 'private-sales-id', 'providerSettings', 'path:/internal/team', 'local-personal', 'team-desk']) expect(JSON.stringify(portable)).not.toContain(privateValue);
  expect(parsed.destinations).toEqual(edited.destinations);
  expect(parsed.basicHome).toBe(edited.basicHome);
  const id = installViewProfile(parsed);
  expect(profileCatalogue([]).find(p => p.id === id)).toMatchObject({ provider: edited.provider, name: edited.name, home: edited.home, basicHome: edited.basicHome, destinations: edited.destinations });
  expect(profileCatalogue([]).find(p => p.id === id)?.connectionId).toBeUndefined();
});
it('keeps edits when reselecting a view and resets the form if that view is removed', () => {
  const props = { selectedId: edited.id, onClose: vi.fn(), pluginNames: new Map<string, string>() };
  const { rerender } = render(<ProfileTemplateExport {...props} profiles={[ENGINEERING, edited]} />);
  const description = screen.getByLabelText('Description') as HTMLTextAreaElement;
  fireEvent.change(description, { target: { value: 'Team layout' } });
  const picker = screen.getByRole('button', { name: 'View' });
  fireEvent.click(picker);
  fireEvent.click(screen.getByRole('option', { name: edited.name, selected: true }));
  expect(description.value).toBe('Team layout');
  rerender(<ProfileTemplateExport {...props} profiles={[ENGINEERING]} />);
  expect(picker.textContent).toBe(ENGINEERING.name);
  expect(description.value).toBe('');
  expect((screen.getByLabelText('Version') as HTMLInputElement).value).toBe('1.0.0');
});
it('exports the live sidebar order, implicit native items, and hidden defaults while omitting unused catalogue entries', async () => {
  const row = (id:string, visible:boolean, defaultVisible:boolean) => ({id, label:id, icon:'Blocks', available:true, visible, defaultVisible});
  const destinationsFor = vi.fn(() => [row('panel:charts/summary',true,false), row('app:agents',true,true),
    row('collection:projects',false,true), row('panel:private/debug',false,false)]);
  render(<ProfileTemplateExport profiles={[ENGINEERING]} selectedId={ENGINEERING.id} pluginNames={new Map()}
    destinationsFor={destinationsFor} onClose={vi.fn()} />);
  fireEvent.change(screen.getByLabelText('Description'), { target:{value:'My engineering sidebar'} });
  fireEvent.click(screen.getByRole('button', { name:'Download template' }));
  const [blob] = vi.mocked(downloadBlob).mock.calls[0]!;
  const listing = viewProfileCatalogSchema.parse(JSON.parse(await blob.text())).profiles[0]!;
  expect(listing.destinations.map(item => [item.id,item.visible])).toEqual([
    ['panel:charts/summary',true],['app:agents',true],['collection:projects',false],
  ]);
  expect(listing.requires).toEqual([{pluginId:'charts',name:'charts'}]);
});

it('downloads a validated sidecar under the required filename', async () => {
  const close = vi.fn();
  render(<ProfileTemplateExport profiles={[ENGINEERING, edited]} selectedId="missing" onClose={close} pluginNames={new Map()} />);
  expect((screen.getByLabelText('Template ID') as HTMLInputElement).value).toBe('engineering');
  const profilePicker = screen.getByRole('button', { name: 'View', exact: true });
  fireEvent.click(profilePicker);
  fireEvent.click(screen.getByRole('option', { name: edited.name }));
  expect(document.activeElement).toBe(profilePicker);
  expect(profilePicker.textContent).toBe(edited.name);
  expect((screen.getByLabelText('Version') as HTMLInputElement).value).toBe('2.0.0');
  const button = screen.getByRole('button', { name: 'Download template' });
  expect((button as HTMLButtonElement).disabled).toBe(true);
  fireEvent.change(screen.getByLabelText('Description'), { target: { value: 'Case triage' } });
  fireEvent.change(screen.getByLabelText('Version'), { target: { value: 'wrong' } });
  fireEvent.click(button);
  expect(screen.getByRole('alert').textContent).toContain('numeric version');
  expect(downloadBlob).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText('Version'), { target: { value: '3.0.0' } });
  fireEvent.change(screen.getByLabelText('Template ID'), { target: { value: 'published-desk' } });
  fireEvent.click(button);
  const [blob, name] = vi.mocked(downloadBlob).mock.calls[0]!;
  expect(name).toBe('view-profiles.json');
  const contents = await blob.text();
  expect(viewProfileCatalogSchema.parse(JSON.parse(contents)).profiles[0]).toMatchObject({ id: 'published-desk', name: edited.name, version: '3.0.0' });
  expect(close).toHaveBeenCalledOnce();
});

it('exports portable template keys in pin order and omits local bot details', async () => {
  const { portableBotSuggestions } = await import('./ProfileTemplateExport.js');
  const bots = [
    { id: 'private1', name: 'Customer renewal', projectId: 'internal', contributorId: 'helpers', templateKey: 'deal-review' },
    { id: 'private2', name: 'Team calls', projectId: 'internal', contributorId: 'helpers', templateKey: 'deal-review' },
    { id: 'private3', name: 'Local', projectId: 'internal', contributorId: 'helpers' },
    { id: 'private4', name: 'Check', projectId: 'internal', contributorId: 'helpers', templateKey: 'check' }
  ];
  expect(portableBotSuggestions(['private4', 'private1', 'private2', 'private3', 'deleted'].map(botId => ({ contributorId: 'helpers', botId })), bots)).toEqual([
    { contributorId: 'helpers', templateKey: 'check', label: 'Check' }, { contributorId: 'helpers', templateKey: 'deal-review', label: 'Deal Review' }
  ]);
});

it('downloads a separate validated suggestions companion without exposing the local ID or name', async () => {
  const directory = await import('../../lib/profile-bots.js');
  const selected: ViewProfile = { ...edited, pinnedBots: [{ contributorId: 'helpers', botId: 'private-customer-bot' }] };
  const mock = vi.spyOn(directory, 'useProfileBotDirectory').mockReturnValue({
    bots: [{ contributorId: 'helpers', id: 'private-customer-bot', name: 'Internal revenue', projectId: 'private-project', templateKey: 'case-triage' }],
    loading: false, errors: [], providers: [], refresh: vi.fn()
  });
  try {
    const close = vi.fn();
    render(<ProfileTemplateExport profiles={[selected]} selectedId={selected.id} onClose={close} pluginNames={new Map()} />);
    const button = screen.getByRole('button', { name: 'Download bot suggestions' });
    fireEvent.change(screen.getByLabelText('Version'), { target: { value: 'latest' } });
    fireEvent.click(button);
    expect(screen.getByRole('alert').textContent).toContain('template ID');
    expect(downloadBlob).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('Version'), { target: { value: '3.0.0' } });
    fireEvent.click(button);
    const [blob, name] = vi.mocked(downloadBlob).mock.calls[0]!;
    expect(name).toBe('profile-bot-suggestions.json');
    expect(JSON.parse(await blob.text())).toEqual({ schemaVersion: 1, profiles: [{ id: 'team-desk', version: '3.0.0',
      bots: [{ contributorId: 'helpers', templateKey: 'case-triage', label: 'Case Triage' }] }] });
    expect(close).not.toHaveBeenCalled();
    expect(screen.getByRole('status').textContent).toContain('downloaded');
  } finally { mock.mockRestore(); }
});
