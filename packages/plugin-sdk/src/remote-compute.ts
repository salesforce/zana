export type RemoteOutcome = 'running' | 'waiting' | 'succeeded' | 'failed' | 'cancelled';

export interface RemoteObservation {
  state: RemoteOutcome;
  summary?: string;
  branch?: string;
  link?: string;
}

export interface RemoteOperation {
  readonly requestId: string;
  readonly signal: AbortSignal;
  readonly allocationId?: string;
  readonly checkoutId?: string;
}

export interface RemoteResource extends RemoteOperation {
  readonly resourceId: string;
}

export interface RemoteTaskProvider {
  close?(): void;
  readonly identity: string;
  readonly description: string;
  readonly agent?: string;
  readonly nativeThread?: boolean;
  readonly parallelism?: number;
  preflight?(operation: RemoteOperation): Promise<void>;
  submit(operation: RemoteOperation & { prompt: string; resourceId?: string; checkpoint?: Uint8Array }): Promise<string>;
  observe(operation: RemoteResource & { taskId: string }): Promise<RemoteObservation>;
  previews?(operation: RemoteResource & { taskId: string }): Promise<string[]>;
  stop?(operation: RemoteResource & { taskId: string }): Promise<void>;
  recover?(operation: RemoteOperation): Promise<string | undefined>;
  machine?: RemoteMachineProvider;
}

export interface RemoteMachineLease {
  key: string;
  cpu: number;
  memoryMiB: number;
  minutes: number;
}

export interface MachineTransport {
  close?(): void;
  preflight(signal: AbortSignal): Promise<void>;
  create(input: RemoteMachineLease & { image: string }, signal: AbortSignal): Promise<string>;
  restore?(input: RemoteMachineLease & { snapshot: string }, signal: AbortSignal): Promise<string>;
  find(key: string, signal: AbortSignal): Promise<string | undefined>;
  inspect(id: string, signal: AbortSignal): Promise<'running' | 'stopped' | 'missing'>;
  exec(id: string, argv: string[], stdin: Uint8Array | undefined, signal: AbortSignal): Promise<string>;
  write(id: string, path: string, bytes: Uint8Array, signal: AbortSignal): Promise<void>;
  snapshot(id: string, ttlDays: number, signal: AbortSignal): Promise<string>;
  deleteSnapshot(id: string, signal: AbortSignal): Promise<void>;
  terminate(id: string, signal: AbortSignal): Promise<void>;
}

export interface RemoteSandboxBackend {
  readonly version: 1;
  readonly id: string;
  configure(input: {
    agent: string;
    image: string;
    relayHost: string;
    settings: Readonly<Record<string, string>>;
    credential(): string;
  }): {
    accountIdentity: string;
    capacity: { cpu: number; memoryMiB: number };
    transport: MachineTransport;
    accepts(kind: 'machine' | 'snapshot', reference: string): boolean;
    credentialParts?: readonly string[];
  };
}

export interface RemoteProviderRegistration {
  readonly version: 1;
  readonly id: string;
  create(target: { id: string; project: string; account: string; provider: string; settings: Record<string, string> }): RemoteTaskProvider;
}

export interface RemoteMachineProvider {
  readonly leaseMinutes?: number;
  readonly reusePerSchedule?: boolean;
  readonly persistentCheckout?: boolean;
  readonly checkpointFork?: boolean;
  describe?(operation: RemoteResource): { hostId: string; projectId: string; leaseExpires?: number; snapshotExpires?: number } | undefined;
  create(operation: RemoteOperation): Promise<string>;
  inspect(operation: RemoteResource): Promise<'ready' | 'paused' | 'released'>;
  reconcile(operation: RemoteOperation): Promise<string | undefined>;
  suspend(operation: RemoteResource): Promise<void>;
  resume(operation: RemoteResource): Promise<void>;
  release(operation: RemoteResource): Promise<void>;
  artifact?(operation: RemoteResource, kind: 'patch' | 'log' | 'preview'): Promise<Uint8Array>;
}

export interface RemotePlanner {
  propose(objective: string, targets: readonly string[], signal: AbortSignal): Promise<unknown>;
}
