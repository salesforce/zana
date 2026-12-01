import { useSyncExternalStore } from 'react';
import { MAX_PROFILE_BOT_PINS, type ProfileBotRef } from '@zana-ai/zcc-domain';
import type { PluginNavPanelRegistration, PluginProfileBot } from '@zana-ai/zcc-plugin-sdk';
import { listNavPanels, subscribePluginSlots } from '../plugins/plugin-slots.js';
import { subscribeProductEvent } from './product-ws.js';
import type { ViewProfile } from './view-profiles.js';

export interface ProfileBot extends PluginProfileBot { contributorId: string }
export interface ProfileBotDirectory {
  bots: readonly ProfileBot[];
  providers: readonly PluginNavPanelRegistration[];
  errors: readonly string[];
  loading: boolean;
  refresh(): void;
}

export function botRef(bot: ProfileBot): ProfileBotRef {
  return { contributorId: bot.contributorId, botId: bot.id };
}
export function botRefKey(ref: ProfileBotRef): string {
  return JSON.stringify([ref.contributorId, ref.botId]);
}
export function resolveProfileBotPins(profile: Pick<ViewProfile, 'provider' | 'pinnedBots'>, directory: ProfileBotDirectory): ProfileBotRef[] {
  return profile.pinnedBots ?? directory.bots.filter(bot => bot.suggestedProfiles?.includes(profile.provider))
    .slice(0, MAX_PROFILE_BOT_PINS).map(botRef);
}

type Source = {
  panel: PluginNavPanelRegistration;
  bots: ProfileBot[];
  loading: boolean;
  pending: boolean;
  error: boolean;
  unsubscribe?: () => void;
};
const sources = new Map<string, Source>();
const listeners = new Set<() => void>();
let releaseSlots: (() => void) | undefined;
const refresh = () => { for (const source of sources.values()) void read(source); };
const empty: ProfileBotDirectory = { bots: [], providers: [], errors: [], loading: false, refresh };
let snapshot = empty;

function publish() {
  const rows = [...sources.values()];
  snapshot = { bots: rows.flatMap(row => row.bots), providers: rows.map(row => row.panel),
    errors: rows.filter(row => row.error).map(row => row.panel.title), loading: rows.some(row => row.loading), refresh };
  listeners.forEach(listener => listener());
}

async function read(source: Source) {
  if (source.loading) { source.pending = true; return; }
  source.loading = true;
  publish();
  const { panel } = source;
  try {
    const bots = await panel.experimental_profileBots!.list(panel.pluginId);
    const seen = new Set<string>();
    source.bots = [];
    for (const bot of bots) {
      if (!bot?.id || !bot.name || !bot.projectId || seen.has(bot.id)) continue;
      seen.add(bot.id);
      source.bots.push({ ...bot, contributorId: panel.pluginId });
    }
    source.error = false;
  } catch {
    source.bots = [];
    source.error = true;
  }
  if (sources.get(panel.pluginId) !== source) return;
  source.loading = false;
  if (source.pending) {
    source.pending = false;
    void read(source);
  } else publish();
}

function synchronize() {
  const providers = new Map<string, PluginNavPanelRegistration>();
  for (const panel of listNavPanels()) {
    if (panel.experimental_profileBots && !providers.has(panel.pluginId)) providers.set(panel.pluginId, panel);
  }
  for (const [id, source] of sources) {
    if (providers.get(id) === source.panel) continue;
    sources.delete(id);
    source.unsubscribe?.();
  }
  for (const [id, panel] of providers) {
    if (sources.has(id)) continue;
    const source: Source = { panel, bots: [], pending: false, loading: false, error: false };
    sources.set(id, source);
    const channel = panel.experimental_profileBots!.changeChannel;
    if (channel) source.unsubscribe = subscribeProductEvent<{pluginId: string; channel: string}>('plugin-signal', event => {
      if (event?.pluginId === id && event.channel === channel) void read(source);
    });
    void read(source);
  }
  publish();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (listeners.size === 1) {
    releaseSlots = subscribePluginSlots(synchronize);
    synchronize();
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size) return;
    releaseSlots?.();
    for (const source of sources.values()) source.unsubscribe?.();
    sources.clear();
    snapshot = empty;
  };
}

const idleSubscribe = () => () => {};
const getSnapshot = () => snapshot;
const getEmpty = () => empty;
export function useProfileBotDirectory(enabled = true): ProfileBotDirectory {
  return useSyncExternalStore(enabled ? subscribe : idleSubscribe, enabled ? getSnapshot : getEmpty, getEmpty);
}
