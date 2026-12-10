import type { HostBridgeLaunch, HostRuntimeSnapshot, ProviderHealthResult, ProviderListModelsResult, ThreadSettingsUpdateResult } from '@zana-ai/zcc-contracts/host-rpc';
import type { PromptInput, ReasoningLevel } from '@zana-ai/zcc-domain/thread-runtime';
import type { ReapIdleProviderSessionsArgs, ReapIdleProviderSessionsResult } from '@zana-ai/zcc-agent-runtime';
import type {
  ThreadArchiveInput,
  ThreadResumeInput,
  ThreadSettingsUpdateInput,
  ThreadRewindPrepareInput,
  ThreadWorkInput
} from './command-dispatch.js';

export interface ThreadRuntimeAdapter {
  listModels(input: {
    providerId: string;
    bridgeLaunch: HostBridgeLaunch;
    cwd?: string;
    lazy?: boolean;
  }): Promise<ProviderListModelsResult>;
  providerHealth(input: {
    providerId: string;
    bridgeLaunch: HostBridgeLaunch;
    cwd?: string;
  }): Promise<ProviderHealthResult>;
  startWork(input: ThreadWorkInput): Promise<{ providerThreadId?: string; sessionRestorable?: boolean } | void>;
  submitTurn(input: {
    threadId: string;
    input: PromptInput[];
    mode?: string;
    model?: string;
    reasoningLevel?: ReasoningLevel;
    serviceTier?: string;
    acpMode?: string;
    clientRequestId?: string;
    permissionMode?: 'accept-edits' | 'auto' | 'full';
    claudeCodePermissionMode?: 'plan';
    providerOptions?: Record<string, unknown>;
    permissionEscalation?: 'ask' | 'deny';
    expectedTurnId?: string;
  }): Promise<void>;
  resumeWork(input: ThreadResumeInput): Promise<{ providerThreadId?: string; nativeLoaded?: boolean } | void>;
  resizeWork(input: { threadId: string; cols: number; rows: number }): Promise<void>;
  writeWork(input: { threadId: string; data: string }): Promise<void>;
  stopWork(input: { threadId: string }): Promise<void>;
  cancelPlan?(input: { threadId: string; expectedTurnId: string }): Promise<boolean>;
  stopBackgroundTask?(input: { threadId: string; itemId: string }): Promise<boolean>;
  /** Hold a thread's live provider session out of the idle sweep until `retainUntilMs` (epoch ms; 0 clears). */
  retainThread?(input: { threadId: string; retainUntilMs: number }): Promise<void>;
  prepareRewind(input: ThreadRewindPrepareInput): Promise<{ providerThreadId: string }>;
  discardRewind(input: { leaseId: string; environmentId: string }): Promise<void>;
  renameWork(input: { threadId: string; title: string }): Promise<void>;
  archiveWork(input: ThreadArchiveInput): Promise<void>;
  unarchiveWork(input: ThreadArchiveInput): Promise<void>;
  clearGoal(input: { threadId: string }): Promise<{ cleared: boolean }>;
  /** Change a live thread's permission policy without a prompt; idempotent on (threadId, revision). */
  updateThreadSettings?(input: ThreadSettingsUpdateInput): Promise<ThreadSettingsUpdateResult>;
  reapIdleProviderSessions(args: ReapIdleProviderSessionsArgs): Promise<ReapIdleProviderSessionsResult>;
  refreshSkillCatalog(): Promise<void>;
  getRuntimeSnapshot?(): HostRuntimeSnapshot;
  listLoadedEnvironments(): string[];
  dispose(): Promise<void>;
}
