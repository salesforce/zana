/**
 * Exact-session resume for an EXTERNAL caller (`POST /api/v1/cli-agents`, the
 * `zcc` control plane). `resumeSessionId` only selects which prior conversation
 * a CLI reopens, but it reaches a provider's argv and could reopen another
 * project's conversation, so main authorizes it here (rule 1) and the product
 * server's friendlier 400 is advisory.
 *
 * Restore and recovery callers carry ids main itself stored, so they are held to
 * the shared floor only (see `createTerminalConfined`). This module is the one
 * validator; it holds no per-harness switch (rule 6): each registration owns its
 * `resumeSessionIdPattern` and `nativeConversationResume` projection.
 */

import { realpathSync } from 'node:fs';
import type { CreateTerminalRequest, Project, Result } from '@zana-ai/zcc-domain/product';
import { checkResumeSessionId, checkResumeSessionIdFloor } from '@zana-ai/zcc-domain/resume-session-id';
import { registrationFor } from '@zana-ai/zcc-host-daemon/harness/registry';
import { extraArgsPinSession } from '@zana-ai/zcc-spawn-plan';

type ResumeRequest = Pick<CreateTerminalRequest, 'profile' | 'resumeSessionId' | 'extraArgs' | 'hostId'>;
type ResumeProject = Pick<Project, 'remote' | 'hostId'>;
export type ResumeCheck = { ok: true } | { ok: false; code: 'BAD_ARGS'; message: string };

const bad = (message: string): ResumeCheck => ({ ok: false, code: 'BAD_ARGS', message });

/** Floor only: for ids main stored itself (restore, recovery, history resume). */
export function checkTrustedResumeId(id: unknown): ResumeCheck {
  const problem = checkResumeSessionIdFloor(id);
  return problem ? bad(problem) : { ok: true };
}

/**
 * Synchronous checks, in order: resume-capable profile, id format (floor, alias,
 * per-harness pattern), no resume pin in `extraArgs`, local project and machine.
 */
export function validateExternalResume(
  req: ResumeRequest,
  project: ResumeProject | undefined,
  localHostId: string | undefined
): ResumeCheck {
  const id = req.resumeSessionId;
  if (id === undefined) return { ok: true };
  const registration = registrationFor(req.profile);
  if (typeof id !== 'string') return bad('resumeSessionId must be a string');
  if (!registration?.nativeConversationResume?.('x')) return bad('profile does not support resume');
  const problem = checkResumeSessionId(id);
  if (problem) return bad(problem);
  if (registration.resumeSessionIdPattern && !registration.resumeSessionIdPattern.test(id)) {
    return bad(`resumeSessionId is not a valid ${registration.label} session id`);
  }
  const args = req.extraArgs;
  if (extraArgsPinSession(args) || args?.[0] === 'resume') {
    return bad('resumeSessionId cannot be combined with a resume flag in extraArgs');
  }
  const wrongMachine = (req.hostId && req.hostId !== localHostId) || (project?.hostId && project.hostId !== localHostId);
  if (project?.remote || wrongMachine) return bad('resume is not available for remote projects or machines yet');
  return { ok: true };
}

/**
 * Rewrite a validated request into the profile's own resume dialect (claude and
 * cursor-style flags ride `extraArgs`, codex and opencode use a resume profile).
 * A permission posture other than default/resume has no resume twin, so it is refused.
 */
export function projectExternalResume<T extends ResumeRequest>(req: T): Result<T> {
  const registration = registrationFor(req.profile);
  const projection = req.resumeSessionId ? registration?.nativeConversationResume?.(req.resumeSessionId) : undefined;
  if (!registration || !projection) return { ok: false, code: 'BAD_ARGS', message: 'profile does not support resume' };
  const posture = registration.profiles.find((candidate) => candidate.id === req.profile)?.posture;
  if (posture !== 'default' && posture !== 'resume') {
    return { ok: false, code: 'BAD_ARGS', message: `profile ${req.profile} cannot resume; use ${registration.defaultProfileId}` };
  }
  const extraArgs = [...(req.extraArgs ?? []), ...(projection.extraArgs ?? [])];
  return {
    ok: true,
    value: {
      ...req,
      profile: projection.profile,
      extraArgs: extraArgs.length ? extraArgs : undefined,
      resumeSessionId: projection.resumeSessionId
    }
  };
}

export interface ResumeOwnershipDeps {
  validate(row: {
    rowId: string; source: string; nativeConversationId: string; projectId: string;
    projectPath: string; title: string; lastActiveAt: number | null;
  }): Promise<boolean>;
  realpath?(path: string): string;
}

/**
 * Ownership: the id must name a native conversation whose recorded project is
 * this project's realpath (the same read that backs History resume). Fails
 * closed, including for a harness with no native reader.
 */
export async function verifyResumeOwnership(
  req: ResumeRequest,
  project: Pick<Project, 'id' | 'path'>,
  deps: ResumeOwnershipDeps
): Promise<Result<true>> {
  const denied: Result<true> = { ok: false, code: 'RESUME_FORBIDDEN', message: 'session does not belong to this project' };
  const id = req.resumeSessionId;
  const registration = registrationFor(req.profile);
  if (!id || !registration) return denied;
  try {
    const owned = await deps.validate({
      rowId: '', source: registration.id, nativeConversationId: id, projectId: project.id,
      projectPath: (deps.realpath ?? realpathSync)(project.path), title: '', lastActiveAt: null
    });
    return owned ? { ok: true, value: true } : denied;
  } catch (error) {
    // Fail closed, but leave a trace: a reader failure is not the same as a foreign-project denial.
    console.warn(`[resume] ownership check failed for ${req.profile} in project ${project.id} (session ${id.slice(0, 8)}...): ${error instanceof Error ? error.message : String(error)}`);
    return denied;
  }
}

/** Whether a launch principal is the control plane (HTTP `POST /api/v1/cli-agents`, the `zcc` CLI). */
export function isExternalResumePrincipal(principalId: string): boolean {
  return principalId.startsWith('control-plane:');
}

/**
 * The async gate in front of a control-plane launch: validate, prove ownership,
 * then project into the profile's resume dialect. Returns the request to launch.
 */
export async function authorizeExternalResume<T extends ResumeRequest>(
  req: T,
  project: Pick<Project, 'id' | 'path' | 'remote' | 'hostId'>,
  localHostId: string | undefined,
  history: ResumeOwnershipDeps
): Promise<Result<T>> {
  const checked = validateExternalResume(req, project, localHostId);
  if (!checked.ok) return checked;
  const owned = await verifyResumeOwnership(req, project, history);
  if (!owned.ok) return owned;
  return projectExternalResume(req);
}

/**
 * The synchronous check inside `createTerminalConfined`, reached by every entry
 * point: the full validator for an external id, the shared floor for an id main
 * stored itself (restore, recovery, history resume).
 */
export function checkResumeAtSpawn(
  req: ResumeRequest,
  project: ResumeProject | undefined,
  localHostId: string | undefined,
  external: boolean
): ResumeCheck {
  if (req.resumeSessionId === undefined) return { ok: true };
  return external ? validateExternalResume(req, project, localHostId) : checkTrustedResumeId(req.resumeSessionId);
}
