import type { PluginSdkProject, ZccPluginApi } from '@zana-ai/zcc-plugin-sdk/server';
import { BotValidationError } from './model.js';

/** Only this pre-dispatch error is safe to retry. A failed spawn may already have started work. */
export class MachineOfflineError extends BotValidationError {}

export function projectMachine(project: PluginSdkProject | undefined, hostId?: string) {
  return project?.executionMachines?.find(row => hostId ? row.id === hostId : row.isDefault);
}

/** Persist the actual remote machine, so a re-enrolled Project cannot silently move a bot. */
export function remotePin(project: PluginSdkProject | undefined, hostId?: string) {
  if (hostId || project?.local !== false) return hostId;
  const machine = projectMachine(project);
  if (!machine) throw new BotValidationError('Connect this Project to a registered machine before choosing it for a bot.');
  return machine.id;
}

export function connectedTarget(project: PluginSdkProject | undefined, hostId?: string) {
  const machine = projectMachine(project, hostId);
  if (!project || !machine) {
    throw new BotValidationError('The bot’s machine or project checkout is unavailable. Check its Machine setting.');
  }
  if (!machine.connected) throw new MachineOfflineError(`${machine.name} is offline. Try again when it reconnects.`);
  return { projectId: project.id, hostId: machine.id };
}

export async function runsOnServer(sdk: ZccPluginApi['sdk'], providerId: string | undefined) {
  return !!providerId && (await sdk.providers.list().catch(() => [])).some(row => row.id === providerId && row.placement === 'server' && row.available);
}

/** Both new conversations and their children require a host-attested Project checkout. */
export async function topicTarget(sdk: ZccPluginApi['sdk'], projectId: string, hostId?: string) {
  const project = (await sdk.projects.list()).find(row => row.id === projectId);
  if (project && project.local === undefined) {
    throw new BotValidationError('Update Zana to verify this Project’s machine before starting a topic.');
  }
  return connectedTarget(project, hostId);
}
