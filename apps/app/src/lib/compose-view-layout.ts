import { resolveProfileBotPins, type ProfileBotDirectory } from './profile-bots.js';
import { modeDestinationId, type ProfileDestination } from './profile-destinations.js';
import { DEFAULT_VIEW, type ViewProfile } from './view-profiles.js';

/** A link inside a contributed page can open any record belonging to that provider. */
export function includesViewProvider(view: ViewProfile, provider: string): boolean {
  return view.provider === provider || view.destinations.some(row => row.visible &&
    (row.id === 'section:' + provider || row.id === 'panel:' + provider || row.id.startsWith('mode:' + provider + '/')));
}

export function settingsForViewProvider(view: ViewProfile, provider: string) {
  return view.provider === provider
    ? { connectionId: view.connectionId, showContext: view.showContext }
    : view.providerSettings?.[provider] ?? {};
}

function copiedDestinationId(id: string, source: string, target: string): string {
  if (!id.includes(':')) return modeDestinationId(target, source, id);
  const localPrefix = 'mode:' + target + '/';
  return id.startsWith(localPrefix) ? id.slice(localPrefix.length) : id;
}

/** Resolve both views against the same installed catalogue; retain the target's identity. */
export function copyViewLayout(source: ViewProfile, target: ViewProfile, rowsFor: (profile: ViewProfile) => ProfileDestination[],
  bots: ProfileBotDirectory) {
  if (!source.pinnedBots && (bots.loading || bots.errors.length)) {
    throw new Error('The bot list is unavailable. Try copying this layout once the list has loaded.');
  }
  const home = copiedDestinationId(source.home, source.provider, target.provider);
  const basicHome = source.basicHome && copiedDestinationId(source.basicHome, source.provider, target.provider);
  const basicSidebarOrder = source.basicSidebarOrder?.map(id => copiedDestinationId(id, source.provider, target.provider));
  const destinations = rowsFor(source).map(row => ({
    id: copiedDestinationId(row.id, source.provider, target.provider), label: row.label, visible: row.visible, basic: row.basic,
  }));
  const providerSettings = { ...source.providerSettings };
  if (source.provider !== DEFAULT_VIEW.provider) providerSettings[source.provider] = settingsForViewProvider(source, source.provider);
  const primary = providerSettings[target.provider];
  delete providerSettings[target.provider];
  const connectionId = primary?.connectionId;
  const context = primary?.showContext ?? true;
  const rows = rowsFor({ ...target, home, destinations, connectionId, providerSettings, showContext: context });
  return { home, basicHome, basicSidebarOrder, rows, pins: resolveProfileBotPins(source, bots), context, connectionId, providerSettings };
}
