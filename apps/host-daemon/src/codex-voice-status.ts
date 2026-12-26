import type { CodexVoiceStatusResult } from '@zana-ai/zcc-contracts/host-rpc';
import { readCodexAuthCredentials, resolveCodexHome, type CodexAuthReadOptions } from './codex-auth.js';
import { codexAuthFileExists, readCodexStoreConfig } from './codex-auth-storage.js';

// Cheap readiness probe for the composer's mic button. It never reads the OS
// credential store: starting Codex and reading OS credentials can take seconds
// and may require OS authorization. Keyring-backed logins are reported as
// `unverified` and resolved by the native Codex interface on first use.
// `login` also checks that a file-backed login is complete, not that Codex still accepts it.
export async function probeCodexVoiceStatus(
  options: CodexAuthReadOptions = {},
  credentialSource?: 'login'
): Promise<CodexVoiceStatusResult> {
  const env = options.env ?? process.env;
  if (credentialSource !== 'login' && env.OPENAI_API_KEY?.trim()) return { state: 'ready' };
  const codexHome = resolveCodexHome(options);
  try {
    const { mode } = await readCodexStoreConfig(codexHome);
    if (mode === 'keyring') return { state: 'unverified' };
    if (mode === 'ephemeral') return { state: 'missing' };
    const ready = credentialSource === 'login'
      // A null keyring makes auto mode read only the file.
      ? await readCodexAuthCredentials({ ...options, readKeyring: async () => null }).then(() => true, () => false)
      : await codexAuthFileExists(codexHome);
    if (ready) return { state: 'ready' };
    return { state: mode === 'auto' ? 'unverified' : 'missing' };
  } catch {
    return { state: 'missing' };
  }
}
