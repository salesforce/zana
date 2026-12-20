import type { AutoModeInput } from './launch-provider.js';
import { harnessFamilyOf } from '@zana-ai/zcc-domain/launch-provider';

// A CLI can ask for a command decision even without a native Auto classifier.
// Never take over an explicit approval policy.
export function usesDefaultCommandPolicy({ profile, config, projectSettings, persona, harnessRouting, extraArgs }: AutoModeInput, globalArgs: readonly string[] = []) {
  const family = harnessFamilyOf(profile);
  const args = [...globalArgs, ...(projectSettings?.extraArgs ?? []), ...extraArgs];
  if (!family || config.autoModeEnabled === false || config.defaultExecutionState
    || (config.defaultPermissionMode && config.defaultPermissionMode !== 'default')
    || projectSettings?.permissionMode || projectSettings?.executionState || persona?.permissionMode || persona?.executionState
    || args.some(arg => /^(?:--permission-mode|--ask-for-approval|--sandbox|--config|--dangerously-skip-permissions)(?:=|$)|^-[asc]/.test(arg))) return false;
  return [config.harnessRouting, projectSettings?.harnessRouting, persona?.harnessRouting, harnessRouting].every(routing => {
    const settings = routing?.byAdapter?.[family];
    return !settings?.executionState && !settings?.executionTargetId && !settings?.compatibility?.permissionMode
      && !settings?.compatibility?.codexApproval && !settings?.compatibility?.codexSandbox;
  });
}

// Keep credentials and hook input off argv. Only a complete, exact reply can
// produce a decision. Empty stdout returns control to the CLI's native prompt.
export function squadCommandHook(url: string, fallback?: string): string {
  if (!/^http:\/\/127\.0\.0\.1:\d+\/hook\/squad-review\/[\w.-]+\/[\w.-]+$/.test(url)) throw new Error('Invalid Squad review endpoint');
  const output = (behavior: 'allow' | 'deny') => JSON.stringify({
    hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior,
      ...(behavior === 'deny' ? { message: 'The Squad coordinator denied this command.' } : {}) } }
  });
  return 'body=$(cat); result=""; ' +
    'if [ -n "$ZCC_SESSION_TOKEN" ]; then ' +
    'result=$(printf "%s\\n%s" "$ZCC_SESSION_TOKEN" "$body" | ' +
    `curl -q -fs --noproxy '*' -m 62 --data-binary @- '${url}') || result=""; fi; ` +
    `case "$result" in allow_once) printf '%s' '${output('allow')}' ;; deny) printf '%s' '${output('deny')}' ;; ` +
    (fallback ? `*) printf '%s' "$body" | ${fallback} ;; ` : '') + 'esac; exit 0';
}
