/** Display-only projection. Device files, credentials and opaque checkpoints stay on the trusted host. */
export interface ContinuityView {
  installed: boolean;
  connected: boolean;
  activated: boolean;
  paused: boolean;
  retired: boolean;
  binding?: string;
  pending?: {
    requestId: string;
    message: string;
    kind: 'message' | 'assignment' | 'reminder';
    topicId?: string;
    runAt?: number;
    path?: string;
  };
  phase?: 'activating' | 'active' | 'retiring';
  role?: 'controller' | 'standby';
  deviceId?: string;
  ownerId?: string | null;
  active?: boolean;
  epoch?: number;
  expiresAt?: number;
  lastSyncAt?: number;
  revision?: number;
  drainingTo?: string | null;
  returnMode?: 'automatic' | 'manual';
  project?: boolean;
  textRoutines?: Array<{ id: string; name: string }>;
  reason?: string;
  devices: Array<{
    id: string;
    name: string;
    priority: number;
    ready: boolean;
    lastSeenAt: number;
    revoked: boolean;
  }>;
  events: Array<{ at: number; kind: string; deviceId?: string }>;
  blocked: string[];
  items: Array<{
    id: string;
    kind: 'assignment' | 'routine' | 'reminder' | 'message' | 'event' | 'effect' | 'job';
    status: 'queued' | 'claimed' | 'dispatched' | 'completed' | 'review' | 'cancelled';
    createdAt: number;
    updatedAt: number;
    title: string;
    message?: string;
    result?: string;
    reason?: string;
    runAt?: number;
    deviceId?: string;
    topicId?: string;
  }>;
}
