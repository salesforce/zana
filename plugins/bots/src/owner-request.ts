/** The controller sends ids and bounded payloads only. The host supplies the trusted Project root. */
export type OwnerRequest = {
  action: 'status' | 'relaunch' | 'enable' | 'configure' | 'disable' | 'sync' | 'run' | 'task' | 'threads' | 'thread';
  ownerId?: string;
  linkId?: string;
  generation?: string;
  botInstanceId?: string;
  payload?: unknown;
};
