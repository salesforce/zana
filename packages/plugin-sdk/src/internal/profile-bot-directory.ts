import type { PluginProfileBotDirectory } from '../app-contract.js';

export function validateProfileBotDirectory(kind: string, value: PluginProfileBotDirectory | undefined) {
  if (value !== undefined && (!value || typeof value.list !== 'function' || typeof value.open !== 'function'
    || value.changeChannel !== undefined && (typeof value.changeChannel !== 'string' || !value.changeChannel.trim() || value.changeChannel.length > 128)
    || value.recordThread !== undefined && typeof value.recordThread !== 'function'
    || value.inlineSidebarPins !== undefined && value.inlineSidebarPins !== true)) {
    throw new Error(`${kind}: invalid profile bot directory`);
  }
  return value;
}
