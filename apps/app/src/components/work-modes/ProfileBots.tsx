import { ArrowDown, ArrowUp, Bot, ChevronRight, Pin, Plus, SlidersHorizontal, X } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { MAX_PROFILE_BOT_PINS, type ProfileBotRef } from '@zana-ai/zcc-domain';
import { botRef, botRefKey, resolveProfileBotPins, type ProfileBot, type ProfileBotDirectory } from '../../lib/profile-bots.js';
import { getPluginPanelRoutePath, getThreadRoutePath } from '../../lib/route-paths.js';
import { useMobileNavDismiss } from '../mobile-nav-context.js';
import { useUi } from '../../store.js';
import type { ViewProfile } from '../../lib/view-profiles.js';

function BotIcon({ bot }: { bot?: ProfileBot }) {
  const color = bot?.color && /^#[0-9a-f]{6}$/i.test(bot.color) ? bot.color : undefined;
  return <span className="profile-bot-icon" style={{ color }}><Bot size={15} aria-hidden="true" /></span>;
}
function DirectoryErrors({ directory }: { directory: ProfileBotDirectory }) {
  return directory.errors.length ? <p className="profile-bot-note" role="status">
    Couldn’t load {directory.errors.join(', ')}. <button type="button" className="link-btn" onClick={directory.refresh}>Retry</button>
  </p> : null;
}
export function ProfileBotsSection({ profile, directory, edit }: {
  profile: ViewProfile; directory: ProfileBotDirectory; edit(): void;
}) {
  const navigate = useNavigate();
  const dismissMobileNav = useMobileNavDismiss();
  const bodyId = useId();
  const request = useRef(0);
  const [opening, setOpening] = useState('');
  const [error, setError] = useState('');
  useEffect(() => () => { ++request.current; }, []);
  const pins = resolveProfileBotPins(profile, directory);
  const known = new Map(directory.bots.map(bot => [botRefKey(botRef(bot)), bot]));
  // Persisted like every other collapsible sidebar section (SectionHeader) so
  // the state survives remounts — e.g. navigating away and back used to reset
  // this to expanded even though the chevron looked collapsed right before.
  const sectionKey = `profile-bots:${profile.id}`;
  const expanded = !useUi((s) => !!s.collapsedSections[sectionKey]);
  const toggleSection = useUi((s) => s.toggleSection);
  const [pinnedOnly, setPinnedOnly] = useState(false);
  const pinnedKeys = new Set(pins.map(botRefKey));
  const rows = [...pins.flatMap(ref => known.get(botRefKey(ref)) ?? []),
    ...(pinnedOnly ? [] : directory.bots.filter(bot => !pinnedKeys.has(botRefKey(botRef(bot)))))];
  const open = async (bot: ProfileBot) => {
    const provider = directory.providers.find(panel => panel.pluginId === bot.contributorId)?.experimental_profileBots;
    if (!provider) return;
    const token = ++request.current;
    setOpening(botRefKey(botRef(bot))); setError('');
    try {
      const threadId = await provider.open(bot.contributorId, bot.id);
      if (request.current === token) {
        await navigate(getThreadRoutePath(threadId), { state: { viewProfileId: profile.id } });
        dismissMobileNav?.();
      }
    } catch (cause) {
      if (request.current === token) setError(cause instanceof Error ? cause.message : 'Could not open this bot.');
    } finally { if (request.current === token) setOpening(''); }
  };
  return <section className="profile-bot-section" aria-label="Bots">
    <div className="profile-bot-heading">
      <button type="button" className="sidebar-projects-heading" aria-controls={bodyId} aria-expanded={expanded} onClick={() => toggleSection(sectionKey)}>Bots <ChevronRight size={14}/></button>
      <button type="button" className="icon-btn" aria-label="Pinned only" title="Pinned only" aria-pressed={pinnedOnly} onClick={() => setPinnedOnly(!pinnedOnly)}><Pin size={14}/></button>
      <button type="button" className="icon-btn" aria-label="Edit pinned bots" onClick={edit}><SlidersHorizontal size={14} /></button>
    </div>
    <div id={bodyId} data-sidebar-collection-body hidden={!expanded}>
      {expanded && <>{rows.map(bot => {
        const key = botRefKey(botRef(bot));
        return <button type="button" key={key} className="profile-bot-link" aria-busy={opening === key}
          disabled={opening === key} onClick={() => { void open(bot); }}>
          <BotIcon bot={bot}/><span>{bot.name}</span>{pinnedKeys.has(key) && <Pin size={12} aria-hidden="true"/>}
        </button>;
      })}
      {!rows.length && <p className="profile-bot-note">{directory.loading ? 'Loading bots…' : pinnedOnly ? 'No pinned bots.' : 'No bots yet.'}</p>}
      {directory.providers.map(provider =>
        <Link key={provider.pluginId} className="profile-bot-directory" state={{ viewProfileId: profile.id }} onClick={() => dismissMobileNav?.()} to={getPluginPanelRoutePath({pluginId:provider.pluginId,path:provider.path ?? provider.id})}>
          {directory.providers.length === 1 ? 'All bots' : provider.title}<ChevronRight size={12} aria-hidden="true" />
        </Link>)}
      </>}
    </div>
    <DirectoryErrors directory={directory} />
    {error && <p className="profile-bot-note" role="alert">{error}</p>}
  </section>;
}
export function ProfileBotPicker({ profile, directory, pins, onChange, focus }: {
  profile: ViewProfile; directory: ProfileBotDirectory; pins: ProfileBotRef[] | undefined;
  onChange(value: ProfileBotRef[] | undefined): void; focus: boolean;
}) {
  const [query, setQuery] = useState('');
  const [announcement, announce] = useState('');
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!focus) return;
    // Let the editor capture its opener before moving focus to the search field.
    const frame = requestAnimationFrame(() => input.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [focus]);
  const selected = resolveProfileBotPins({ provider: profile.provider, pinnedBots: pins }, directory);
  const known = new Map(directory.bots.map(bot => [botRefKey(botRef(bot)), bot]));
  const keys = new Set(selected.map(botRefKey));
  const matches = directory.bots.filter(bot => !keys.has(botRefKey(botRef(bot))) && bot.name.toLowerCase().includes(query.trim().toLowerCase()));
  function move(from: number, to: number) {
    const next = [...selected];
    const [item] = next.splice(from, 1);
    next.splice(to, 0, item!);
    onChange(next);
    announce(`${known.get(botRefKey(item!))?.name ?? item!.botId} moved to position ${to + 1} of ${selected.length}.`);
  }
  return <fieldset className="profile-destinations profile-bot-picker"><legend>Pinned bots</legend>
    <span className="sr-only" aria-live="polite">{announcement}</span>
    {selected.map((ref, i) => {
      const key = botRefKey(ref), bot = known.get(key), label = bot?.name ?? ref.botId;
      return <div key={key} className="profile-destination"><BotIcon bot={bot}/><span title={label}>{label}
        {!bot && <small> · {directory.loading ? 'Loading' : 'Unavailable'}</small>}</span>
        <button type="button" className="icon-btn" aria-label={`Move ${label} up`} disabled={!i} onClick={() => move(i, i - 1)}><ArrowUp size={14}/></button>
        <button type="button" className="icon-btn" aria-label={`Move ${label} down`} disabled={i === selected.length - 1} onClick={() => move(i, i + 1)}><ArrowDown size={14}/></button>
        <button type="button" className="icon-btn" aria-label={`Unpin ${label}`} onClick={() => onChange(selected.filter((_, j) => j !== i))}><X size={14}/></button>
      </div>;
    })}
    {directory.providers.length > 0 && <>
      <input ref={input} aria-label="Find bots to pin" placeholder="Find bots to pin" type="search" value={query} onChange={event => setQuery(event.target.value)} />
      <div className="profile-bot-options">
        {matches.map(bot => <div key={botRefKey(botRef(bot))} className="profile-destination">
          <BotIcon bot={bot}/><span>{bot.name}
            {directory.bots.some(other => other !== bot && other.name === bot.name) &&
              <small> · {bot.contributorId} / {bot.projectId} / {bot.id}</small>}
          </span>
          <button type="button" className="btn small" aria-label={`Pin ${bot.name}`} disabled={selected.length >= MAX_PROFILE_BOT_PINS}
            onClick={() => onChange([...selected, botRef(bot)])}><Plus size={12}/> Pin</button>
        </div>)}
        {!matches.length && <p className="profile-bot-note">{directory.loading ? 'Loading bots…' : 'No matching bots to add.'}</p>}
      </div>
    </>}
    {selected.length >= MAX_PROFILE_BOT_PINS && <p className="profile-bot-note">This view has the maximum of {MAX_PROFILE_BOT_PINS} pinned bots.</p>}
    {pins !== undefined && <button type="button" className="btn small" onClick={() => onChange(undefined)}>Restore suggestions</button>}
    <DirectoryErrors directory={directory} />
  </fieldset>;
}
