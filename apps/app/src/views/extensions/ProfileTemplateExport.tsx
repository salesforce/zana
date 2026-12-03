import { PopoverPicklist } from '../../components/ui/PopoverPicklist.js';
import { useState } from 'react';
import { profileBotSuggestionsSchema, type ProfileBotSuggestion, type ProfileBotRef, viewDestinationPluginId, viewProfileCatalogSchema, type ViewProfileCatalog, type ViewProfileListing } from '@zana-ai/zcc-domain';
import { Modal } from '../../components/Modal.js';
import { downloadBlob } from '../../lib/mermaidExport.js';
import { useProfileBotDirectory, resolveProfileBotPins, type ProfileBot } from '../../lib/profile-bots.js';
import { layoutDestinations, type ProfileDestination } from '../../lib/profile-destinations.js';
import type { ViewProfile } from '../../lib/view-profiles.js';

export function portableViewProfile(profile: ViewProfile, metadata: { id: string; version: string; description: string }, pluginNames: Map<string, string>): ViewProfileCatalog {
  const dependencies = new Set<string>();
  if (profile.provider !== 'engineering') dependencies.add(profile.provider.split('/')[0]!);
  for (const row of profile.destinations) {
    if (!row.visible && !row.basic) continue;
    const owner = viewDestinationPluginId(row.id);
    if (owner) dependencies.add(owner);
  }
  const listing: ViewProfileListing = {
    id: metadata.id, version: metadata.version, description: metadata.description, name: profile.name,
    home: profile.home, ...(profile.basicHome && { basicHome: profile.basicHome }), provider: profile.provider, showContext: profile.showContext,
    destinations: profile.destinations.map(row => ({ id: row.id, visible: row.visible, ...(row.basic !== undefined && { basic: row.basic }), ...(row.label ? { label: row.label } : {}) })),
    requires: [...dependencies].map(pluginId => ({ pluginId, name: pluginNames.get(pluginId) ?? pluginId }))
  };
  return viewProfileCatalogSchema.parse({ schemaVersion: 1, profiles: [listing] });
}

export function portableBotSuggestions(pins: readonly ProfileBotRef[], directory: readonly ProfileBot[]): ProfileBotSuggestion[] {
  const suggestions: ProfileBotSuggestion[] = [];
  for (const pin of pins) {
    const bot = directory.find(row => row.contributorId === pin.contributorId && row.id === pin.botId);
    if (!bot?.templateKey || suggestions.some(s => s.contributorId === pin.contributorId && s.templateKey === bot.templateKey)) continue;
    // Derive the export label from the portable key, since a local bot name may contain customer details.
    const label = bot.templateKey.replace(/-/g, ' ').replace(/\b[a-z]/g, char => char.toUpperCase()).slice(0, 80);
    suggestions.push({ contributorId: pin.contributorId, templateKey: bot.templateKey, label });
  }
  return suggestions;
}

function exportDraft(profile: ViewProfile) {
  return {
    profileId: profile.id,
    id: profile.source?.templateId ?? (profile.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'my-view'),
    version: profile.source?.version ?? '1.0.0',
    description: '',
    error: '',
    downloaded: false
  };
}

export function ProfileTemplateExport({ profiles, selectedId, pluginNames, destinationsFor, onClose }: {
  profiles: ViewProfile[]; selectedId: string; pluginNames: Map<string, string>; onClose(): void;
  destinationsFor?(profile: ViewProfile): ProfileDestination[];
}) {
  const [draft, setDraft] = useState(() => exportDraft(profiles.find(row => row.id === selectedId) ?? profiles[0]!));
  const profile = profiles.find(row => row.id === draft.profileId) ?? profiles[0]!;
  if (draft.profileId !== profile.id) setDraft(exportDraft(profile));
  const { id, version, description, error, downloaded } = draft;
  const update = (fields: Partial<typeof draft>) => setDraft(current => ({ ...current, ...fields }));
  const directory = useProfileBotDirectory();
  const suggestions = portableBotSuggestions(resolveProfileBotPins(profile, directory), directory.bots);
  function downloadSuggestions() {
    try {
      const catalog = profileBotSuggestionsSchema.parse({ schemaVersion: 1, profiles: [{ id: id.trim(), version: version.trim(), bots: suggestions }] });
      downloadBlob(new Blob([JSON.stringify(catalog, null, 2) + '\n'], { type: 'application/json' }), 'profile-bot-suggestions.json');
      update({ error: '', downloaded: true });
    } catch {
      update({ error: 'Check the template ID, version and bot template keys before downloading suggestions.' });
    }
  }
  function download() {
    try {
      let layout = profile;
      if (destinationsFor) {
        const saved = new Set(profile.destinations.map(item => item.id));
        const rows = destinationsFor(profile).filter(item => item.visible || item.defaultVisible || saved.has(item.id));
        layout = { ...profile, destinations: layoutDestinations(rows, profile.home) };
      }
      const catalog = portableViewProfile(layout, { id: id.trim(), version: version.trim(), description }, pluginNames);
      downloadBlob(new Blob([JSON.stringify(catalog, null, 2) + '\n'], { type: 'application/json' }), 'view-profiles.json');
      onClose();
    } catch (error) {
      update({ error: error instanceof RangeError ? error.message : 'Use a lowercase ID with letters, numbers, or hyphens, and a numeric version such as 1.0.0. Check that Home is a visible page.' });
    }
  }
  return <Modal title="Export a view" onClose={onClose} footer={<>
    <button type="button" className="settings-btn" onClick={onClose}>Cancel</button>
    <button type="button" className="settings-btn primary" onClick={download} disabled={!id.trim() || !version.trim() || !description.trim()}>Download template</button>
  </>}>
    <div className="profile-template-export">
      <label>View
        <PopoverPicklist ariaLabel="View" value={profile.id} options={profiles.map(row => ({ value: row.id, label: row.name }))}
          onChange={next => {
            const selected = profiles.find(row => row.id === next);
            if (selected && selected.id !== profile.id) setDraft(exportDraft(selected));
          }} />
      </label>
      <label>Template ID<input className="settings-input" maxLength={96} value={id} onChange={e => update({ id: e.target.value })} /></label>
      <label>Version<input className="settings-input" maxLength={20} value={version} onChange={e => update({ version: e.target.value })} /></label>
      <label>Description<textarea className="settings-input" maxLength={500} placeholder="What work is this view for?" value={description} onChange={e => update({ description: e.target.value })} /></label>
      <p className="settings-help">Add the downloaded view-profiles.json beside your marketplace.json. The template contains the layout and its plugin requirements.</p>
      {suggestions.length > 0 && <div>
        <button type="button" className="settings-btn" onClick={downloadSuggestions}>Download bot suggestions</button>
        <p className="settings-help">Publish this companion alongside the layout to suggest {suggestions.map(s => s.label).join(', ')}.</p>
        {downloaded && <small role="status">Bot suggestions downloaded.</small>}
      </div>}
      {error && <p role="alert" className="modal-error">{error}</p>}
    </div>
  </Modal>;
}
