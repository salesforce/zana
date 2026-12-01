import { PopoverPicklist } from '../../components/ui/PopoverPicklist.js';
import type { ProfileBotRef, ProfileBotSuggestion } from '@zana-ai/zcc-domain';
import type { ProfileBot } from '../../lib/profile-bots.js';

export type BotChoices = ReadonlyMap<string, string>;
export const suggestionKey = (suggestion: ProfileBotSuggestion) => suggestion.contributorId + ':' + suggestion.templateKey;

function candidates(suggestion: ProfileBotSuggestion, directory: readonly ProfileBot[]) {
  const local = directory.filter(bot => bot.contributorId === suggestion.contributorId);
  const exact = local.filter(bot => bot.templateKey === suggestion.templateKey);
  return { exact, choices: exact.length ? exact : local.filter(bot => !bot.templateKey) };
}

/** Each recipient explicitly chooses a local bot. Recheck eligibility at install time. */
export function selectedBotPins(suggestions: readonly ProfileBotSuggestion[], directory: readonly ProfileBot[], selected: BotChoices) {
  const pins: ProfileBotRef[] = [];
  for (const suggestion of suggestions) {
    const botId = selected.get(suggestionKey(suggestion));
    if (!botId) continue;
    if (!candidates(suggestion, directory).choices.some(bot => bot.id === botId)) {
      throw new Error('A selected bot is no longer available. Clear its selection or choose a different bot.');
    }
    if (!pins.some(pin => pin.contributorId === suggestion.contributorId && pin.botId === botId)) {
      pins.push({ contributorId: suggestion.contributorId, botId });
    }
  }
  return pins;
}

export function ProfileBotSuggestions({ suggestions, directory, loading, failed, selected, onSelect }: {
  suggestions: readonly ProfileBotSuggestion[]; directory: readonly ProfileBot[]; loading: boolean; failed: boolean;
  selected: BotChoices; onSelect(key: string, botId?: string): void;
}) {
  return <fieldset className="profile-template-bots">
    <legend>Suggested bots</legend>
    <p className="settings-help">Choose which installed bots to pin in this view.</p>
    {loading && <small role="status">Checking installed bots…</small>}
    {failed && <small role="status">Some bots are unavailable. You can edit pins after installation.</small>}
    {suggestions.map(suggestion => {
      const key = suggestionKey(suggestion);
      const chosen = selected.get(key);
      const { exact, choices } = candidates(suggestion, directory);
      return <div className="profile-suggested-bot" key={key}>
        <div><strong>{suggestion.label}</strong>
          {!loading && <small>{exact.length === 1 ? 'Installed · ' + exact[0]!.name : exact.length > 1 ? 'Multiple installed matches'
            : choices.length ? 'Choose a local bot manually' : 'No installed match'}</small>}
        </div>
        {chosen && !choices.some(bot => bot.id === chosen)
          ? <button type="button" className="settings-btn" onClick={() => onSelect(key)}>Clear unavailable selection</button>
          : exact.length === 1
            ? <label><input type="checkbox" aria-label={'Pin ' + suggestion.label} checked={chosen === exact[0]!.id}
                onChange={event => onSelect(key, event.target.checked ? exact[0]!.id : undefined)} /> Pin</label>
            : choices.length > 0 && <PopoverPicklist ariaLabel={'Choose local bot for ' + suggestion.label}
                value={chosen ?? ''} onChange={id => onSelect(key, id || undefined)} options={[
                  { value: '', label: 'Skip' },
                  ...choices.map(bot => ({
                    value: bot.id,
                    label: choices.some(other => other.id !== bot.id && other.name === bot.name) ? bot.name + ' · ' + bot.id : bot.name
                  }))
                ]} />}
      </div>;
    })}
  </fieldset>;
}
