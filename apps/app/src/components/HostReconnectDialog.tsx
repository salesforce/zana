import { lazy, Suspense, type ComponentProps } from 'react';
import type { Host } from '@zana-ai/zcc-domain/thread-runtime';
import { HostSshIdentityDialog } from './HostSshIdentityDialog.js';

const MachineReconnect = lazy(async () => ({ default: (await import('../plugins/MachineSetup.js')).MachineReconnect }));

export type ReconnectTarget = { hostId: string; name: string; offerMethods?: boolean };

export function HostReconnectDialog({ target, hosts, onClose, onSubmit }: {
  target: ReconnectTarget;
  hosts: Host[];
} & Omit<ComponentProps<typeof HostSshIdentityDialog>, 'hostName'>) {
  const ssh = <HostSshIdentityDialog hostName={target.name} onClose={onClose} onSubmit={onSubmit} />;
  if (!target.offerMethods) return ssh;
  return <Suspense fallback={<span role="status">Loading connection options…</span>}>
    <MachineReconnect key={target.hostId} target={target} hosts={hosts} close={onClose} ssh={ssh} />
  </Suspense>;
}
