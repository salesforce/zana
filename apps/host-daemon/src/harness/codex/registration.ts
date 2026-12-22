import { createCodexHistory } from './history.js';
import type { HarnessRegistration } from '../registration.js';
import { RESUME_UUID_PATTERN } from '@zana-ai/zcc-domain/resume-session-id';
import { CodexProvider } from './provider.js';
import { discoverCodexModels, invalidateCodexModels } from '../codex-model-catalog.js';
import { CodexTranscriptAdapter } from './session.js';
import { probeCodexHookTrust } from './hook-trust.js';

const implementation = new CodexProvider();

export const codexHarness: HarnessRegistration = {
  id: 'codex',
  modelCatalog: { providerId: 'codex', invalidate: invalidateCodexModels },
  createHistoryAdapter: createCodexHistory,
  historyIconId: 'codex',
  label: 'Codex',
  profiles: [
    { id: 'codex', posture: 'default' },
    { id: 'codex-resume', posture: 'resume' },
    { id: 'codex-yolo', posture: 'unrestricted' }
  ],
  defaultProfileId: 'codex',
  implementation,
  renderRemoteCommand: (input) => implementation.buildRemoteCommand(input),
  resumeSessionIdPattern: RESUME_UUID_PATTERN,
  nativeConversationResume: (nativeConversationId) =>
    nativeConversationId ? { profile: 'codex-resume', resumeSessionId: nativeConversationId } : undefined,
  nativeConversationId: (session) => session.codexSessionId,
  nativeSessionPatch: (nativeConversationId) =>
    nativeConversationId ? { kind: 'codex', codexSessionId: nativeConversationId } : undefined,
  restoreProjection: ({ session, extraArgs }) => ({
    profile: 'codex-resume',
    extraArgs: extraArgs?.length ? [...extraArgs] : undefined,
    resumeSessionId: session.codexSessionId
  }),
  createTranscriptAdapter: () => new CodexTranscriptAdapter(),
  supportedScopes: ['local', 'remote'],
  verification: {
    enabledConfigKey: 'harnessCodexEnabled',
    installHint: 'npm i -g @openai/codex',
    versionArgs: ['--version']
  },
  async refreshCatalog({ binary, normalizedVersion }) {
    const key = `${binary}:${normalizedVersion ?? ''}`;
    const [models, trust] = await Promise.all([discoverCodexModels(binary, key), probeCodexHookTrust(binary, key)]);
    implementation.setDiscoveredModels(models);
    implementation.setHookTrustMode(trust.mode, binary);
    if (trust.mode !== 'scoped') {
      console.warn(`[codex] scoped hook trust unavailable (${trust.reason ?? 'unverified'}); using global --dangerously-bypass-hook-trust`);
    }
  }
};
