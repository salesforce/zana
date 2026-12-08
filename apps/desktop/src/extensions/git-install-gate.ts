import { installPolicyViolation } from '@zana-ai/zcc-server/plugins/install-policy';

/** Install-policy gate for the extension-sdk `installExtensionFromGit` capability. Throws when refused. */
export function assertGitInstallAllowed(folderInstallEnabled: boolean): void {
  const violation = installPolicyViolation({ kind: 'git' }, folderInstallEnabled);
  if (violation) throw new Error(violation);
}

/** Install-policy gate for creating a local extension. Returns the IPC refusal, or null when allowed. */
export function createLocalPolicyRefusal(folderInstallEnabled: boolean): { ok: false; code: 'INSTALL_POLICY'; message: string } | null {
  const violation = installPolicyViolation({ kind: 'create-local' }, folderInstallEnabled);
  return violation ? { ok: false, code: 'INSTALL_POLICY', message: violation } : null;
}
