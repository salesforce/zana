import { randomUUID } from 'node:crypto';
import type { ZccPluginApi } from '@zana-ai/zcc-plugin-sdk/server';
import type { Bot } from './model.js';
import { sanitizeVisibleText } from './monitor.js';
import { botScopeKey } from './vault/items.js';

export interface SharedNote {
  id: string;
  version: number;
  text: string;
  deleted?: boolean;
}

// Plugin services have no caller identity. The private Memory collection can be
// exported only during a one-use request initiated here for this assistant.
const grants = new Map<string, string>();

export function consumeContinuityGrant(ticket: string) {
  const scope = grants.get(ticket);
  grants.delete(ticket);
  if (!scope) throw new Error('Invalid assistant memory request.');
  return scope;
}

export async function sharedNotes(zcc: Pick<ZccPluginApi, 'services'>, bot: Bot): Promise<SharedNote[]> {
  if (!bot.isPrimaryAssistant || !bot.instanceId || !(await zcc.services?.has('memory'))) return [];
  const ticket = randomUUID();
  grants.set(ticket, botScopeKey(bot));
  try {
    const source = zcc.services.use<{ continuityNotes(ticket: string): SharedNote[] }>('memory');
    const notes = await source.continuityNotes(ticket);
    if (!Array.isArray(notes) || notes.length > 64) throw new Error('Invalid assistant memory snapshot.');
    return notes.map(({ id, version, text, deleted }) => {
      if (typeof id !== 'string' || id.length > 160 || !Number.isSafeInteger(version) || typeof text !== 'string')
        throw new Error('Invalid assistant memory snapshot.');
      return {
        id,
        version,
        text: deleted ? '' : sanitizeVisibleText(text).slice(0, 1200),
        ...(deleted && { deleted: true })
      };
    });
  } finally {
    grants.delete(ticket);
  }
}
