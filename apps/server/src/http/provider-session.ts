import { profileHasNativeResume } from '@zana-ai/zcc-domain/launch-provider';
import type { TerminalSession } from '@zana-ai/zcc-domain/product';

/** Informational open set; to resume, pass `profile` + `providerSessionId`, never the kind. */
export interface ProviderSession {
  id: string;
  kind: string;
}

export type ProviderSessionIdState = 'pending' | 'detected' | 'unsupported';

export type ProviderSessionSource = Pick<
  TerminalSession,
  'profile' | 'claudeSessionId' | 'codexSessionId' | 'openCodeSessionId' | 'nativeConversationId'
>;

/**
 * The session field each kind of provider id is stored in. Keyed by the field
 * main stamps, not by harness, so a new harness that reuses a field needs no
 * change here (rule 6: no per-harness switch in core).
 */
const ID_FIELDS: ReadonlyArray<readonly [keyof ProviderSessionSource, string]> = [
  ['nativeConversationId', 'native'],
  ['codexSessionId', 'codex'],
  ['openCodeSessionId', 'opencode'],
  ['claudeSessionId', 'claude']
];

/** The provider-owned conversation id main has recorded for this session, if any. */
export function providerSessionOf(session: ProviderSessionSource): ProviderSession | undefined {
  for (const [field, kind] of ID_FIELDS) {
    const value = session[field];
    if (typeof value === 'string' && value.length > 0) return { id: value, kind };
  }
  return undefined;
}

/**
 * `detected` once an id is recorded; `pending` while a resume-capable harness
 * has not reported one (it can stay pending for the agent's whole life);
 * `unsupported` for profiles that cannot resume (a plain shell, Mastra Code).
 */
export function providerSessionIdState(session: ProviderSessionSource): ProviderSessionIdState {
  if (providerSessionOf(session)) return 'detected';
  return profileHasNativeResume(session.profile) ? 'pending' : 'unsupported';
}

const MAX_LAUNCH_MODEL = 128;

/**
 * The model named on the launch command line (`--model x`, `-m x`, `--model=x`,
 * `-m=x`; the last one wins). Launch-time only: it never reflects a model the
 * agent switched to later. A flag with no value, or whose next token is another
 * flag, names no model.
 */
export function launchModelOf(extraArgs: readonly string[] | undefined): string | undefined {
  if (!extraArgs) return undefined;
  let model: string | undefined;
  for (let i = 0; i < extraArgs.length; i += 1) {
    const arg = extraArgs[i]!;
    let value: string | undefined;
    if (arg === '--model' || arg === '-m') {
      const next = extraArgs[i + 1];
      if (typeof next === 'string' && !next.startsWith('-')) { value = next; i += 1; }
    } else if (arg.startsWith('--model=')) value = arg.slice('--model='.length);
    else if (arg.startsWith('-m=')) value = arg.slice('-m='.length);
    else continue;
    if (value !== undefined) model = value.trim().length > 0 ? value.trim().slice(0, MAX_LAUNCH_MODEL) : undefined;
  }
  return model;
}
