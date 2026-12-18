import { z } from 'zod';
import type { MachineTransport, RemoteProviderRegistration, RemoteSandboxBackend } from '../../../packages/plugin-sdk/src/remote-compute.js';
import type { MachineStore } from '../machine-store.js';
import { managed, managedSettings, type ManagedRuntime } from './managed.js';

const operations = ['preflight', 'create', 'find', 'inspect', 'exec', 'write', 'snapshot', 'deleteSnapshot', 'terminate'] as const satisfies readonly (keyof MachineTransport)[];
const connection = z.strictObject({
  accountIdentity: z.string().min(1).max(512).refine(value => value.trim() === value),
  accepts: z.custom<ReturnType<RemoteSandboxBackend['configure']>['accepts']>(value => typeof value === 'function'),
  capacity: z.strictObject({ cpu: z.number().positive(), memoryMiB: z.number().int().positive() }),
  transport: z.custom<MachineTransport>(value => {
    const transport = value as Partial<MachineTransport> | undefined;
    return operations.every(key => typeof transport?.[key] === 'function') &&
      (transport?.restore === undefined || typeof transport.restore === 'function') &&
      (transport?.close === undefined || typeof transport.close === 'function');
  }),
  credentialParts: z.array(z.string().min(1)).optional()
});

export function sandboxProvider(backend: RemoteSandboxBackend, credential: (account: string) => string,
  store: () => MachineStore, runtime?: ManagedRuntime): RemoteProviderRegistration {
  if (typeof backend.configure !== 'function') throw new Error('Invalid sandbox backend');
  return { id: backend.id, version: backend.version, create(target) {
    const config = managedSettings.parse(target.settings);
    const { agent, image, relayHost, sourceAccount } = config;
    if (sourceAccount === target.account) throw new Error('Separate source credential required');
    const settings = Object.fromEntries(Object.entries(target.settings).filter(([key]) => !Object.hasOwn(managedSettings.shape, key)));
    let secret: string | undefined;
    const sourceToken = sourceAccount && credential(sourceAccount);
    const configured = backend.configure({ agent, image, relayHost, settings, credential: () => {
      secret ??= credential(target.account);
      if (secret === sourceToken) throw new Error('Separate source credential required');
      return secret;
    } });
    try {
      const { accountIdentity, capacity, transport, accepts, credentialParts } = connection.parse(configured);
      if (sourceToken && credentialParts?.includes(sourceToken)) throw new Error('Separate source credential required');
      return managed(target, config, { ...runtime, store, transport, accepts, accountIdentity, capacity, sourceToken });
    } catch (error) {
      if (typeof configured?.transport?.close === 'function') configured.transport.close();
      throw error;
    }
  } };
}
