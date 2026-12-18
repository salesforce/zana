import type { RemoteProviderRegistration, RemoteSandboxBackend } from '../../packages/plugin-sdk/src/remote-compute.js';
import { ProviderRegistry } from './contracts.js';
import type { MachineStore } from './machine-store.js';
import { enrolled } from './adapters/enrolled.js';
import { hosted } from './adapters/hosted.js';
import { modalBackend } from './adapters/modal.js';
import { sandboxProvider } from './adapters/backend.js';
import type { ManagedRuntime } from './adapters/managed.js';

export interface ControllerProviders {
  sandboxes?: readonly RemoteSandboxBackend[];
  tasks?: readonly RemoteProviderRegistration[];
}

export function providers(credential: (account: string) => string, store: () => MachineStore,
  extensions: ControllerProviders = {}, runtime?: ManagedRuntime) {
  const registry = new ProviderRegistry()
    .register({ id: 'enrolled', version: 1, create: target => enrolled(target) })
    .register({ id: 'github', version: 1, create: target => hosted(target, credential(target.account)) });
  for (const backend of [modalBackend, ...(extensions.sandboxes ?? [])]) {
    registry.register(sandboxProvider(backend, credential, store, runtime));
  }
  for (const task of extensions.tasks ?? []) registry.register(task);
  return registry;
}
