import type { PluginSdkProject, PluginSdkProjectMachine, ZccPluginApi } from '@zana-ai/zcc-plugin-sdk/server';

type HostApi = Pick<ZccPluginApi, 'sdk' | 'pluginId'> & Partial<Pick<ZccPluginApi, 'services'>>;
type Attribution = { pluginId: string; label: string };
export type BotHostMachine = PluginSdkProjectMachine & { hosting?: Attribution };
export type BotHostProject = Pick<PluginSdkProject, 'id' | 'name' | 'quickAgent' | 'local'> & {
  executionMachines?: BotHostMachine[];
};

/** Optional display metadata only. The host supplies every routable identity and status. */
export interface BotHostProvider {
  botHostProvider(): { version: 1; label: string; hostIds: string[] } | Promise<{ version: 1; label: string; hostIds: string[] }>;
}

function checked(raw: unknown) {
  if (!raw || typeof raw !== 'object') return;
  const { version, label, hostIds } = raw as Record<string, unknown>;
  if (version !== 1 || typeof label !== 'string' || !label.trim() || label.length > 64 ||
    /[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/u.test(label) ||
    !Array.isArray(hostIds) || hostIds.length > 1024 ||
    hostIds.some(id => typeof id !== 'string' || !id || id.length > 256)) return;
  return { label: label.trim(), ids: new Set<string>(hostIds) };
}

export class BotHosts {
  private readonly providers = new Map<string, number>();
  private readonly pending = new Map<string, Promise<unknown>>();

  constructor(private readonly api: HostApi) {}

  /** A registration is a hint to query that plugin's own service, never a grant or a supplied callback. */
  register(id: unknown) {
    if (typeof id !== 'string' || !/^[a-z0-9][a-z0-9-]{0,99}$/.test(id) || id === this.api.pluginId)
      throw new Error('Invalid hosting plugin ID.');
    this.expire();
    if (this.providers.size >= 32 && !this.providers.has(id)) throw new Error('Too many hosting plugins.');
    this.providers.set(id, Date.now() + 90_000);
  }

  private expire() {
    for (const [id, until] of this.providers) if (until <= Date.now()) this.providers.delete(id);
  }

  private async read(id: string) {
    const services = this.api.services;
    if (!services) return;
    // Keep only one request in flight per plugin even when a provider stalls.
    let request = this.pending.get(id);
    if (!request) {
      request = Promise.resolve().then(() => services.use<BotHostProvider>(id).botHostProvider())
        .catch(() => undefined).finally(() => this.pending.delete(id));
      this.pending.set(id, request);
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const raw = await Promise.race([request, new Promise<undefined>(resolve => {
        timer = setTimeout(() => resolve(undefined), 750);
      })]);
      return checked(raw);
    } finally {
      clearTimeout(timer);
    }
  }

  async projects(): Promise<BotHostProject[]> {
    const projects = await this.api.sdk.projects.list();
    this.expire();
    const labels = new Map<string, Attribution | null>();
    const claims = await Promise.all([...this.providers.keys()].map(async pluginId => [pluginId, await this.read(pluginId)] as const));
    for (const [pluginId, claim] of claims) {
      if (!claim) continue;
      for (const id of claim.ids) {
        // Conflicting claims leave the native machine visible without attribution.
        labels.set(id, labels.has(id) ? null : { pluginId, label: claim.label });
      }
    }
    return projects.map(({ id, name, quickAgent, local, executionMachines }) => ({
      id, name: name || id, quickAgent, local,
      executionMachines: executionMachines?.map(({ id, name, connected, isDefault }) => {
        const hosting = local && isDefault ? null : labels.get(id);
        return { id, name, connected, isDefault, ...(hosting && { hosting }) };
      })
    }));
  }

  async list(projectId?: string) {
    return (await this.projects()).filter(p => !projectId || p.id === projectId).flatMap(p =>
      (p.executionMachines ?? []).map(({ id, name, ...rest }) => ({
        projectId: p.id, project: p.name, hostId: id, machine: name, ...rest
      })));
  }
}
