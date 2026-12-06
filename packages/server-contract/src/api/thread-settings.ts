import { z } from "zod";
import {
  permissionModeSchema,
  settingsUpdateResultSchema,
} from "@zana-ai/zcc-domain/thread-runtime";

/**
 * POST /api/v1/threads/:id/settings: change the permission policy of an existing thread
 * without sending a prompt. Widening needs the desktop-signed `x-zcc-ui-settings-proof`
 * header (bound to thread id and target mode); agent callers may only narrow their own thread.
 */
export const THREAD_SETTINGS_PROOF_HEADER = "x-zcc-ui-settings-proof";

export const threadSettingsRequestSchema = z
  .object({
    /** Strict: the deprecated `workspace-write` alias is not accepted here. */
    permissionMode: permissionModeSchema,
    /** Revision the caller last saw; a mismatch returns 409 `revision_conflict` with the current view. */
    expectedRevision: z.number().int().min(0).optional(),
  })
  .strict();
export type ThreadSettingsRequest = z.infer<typeof threadSettingsRequestSchema>;

export const threadPermissionPolicyStatusSchema = z.enum([
  "applying",
  "applied",
  "applied-next-turn",
  "restart-required",
  "failed",
  "blocked-by-ceiling",
  "offline",
]);

/**
 * Requested vs applied permission state of a thread. `null` on the thread view means no
 * acknowledged policy exists yet (render a neutral "Unconfirmed" chip, never a guessed mode).
 * Clients accept a view only when `revision` is >= the one they hold.
 */
export const threadPermissionPolicyViewSchema = z.object({
  requested: permissionModeSchema,
  /** Null until the first acknowledged apply. */
  applied: permissionModeSchema.nullable(),
  revision: z.number().int().min(0),
  status: threadPermissionPolicyStatusSchema,
  /** Bounded, sanitized, single line. */
  reason: z.string().max(200).nullable(),
  /**
   * True when the applied mode cannot be trusted: it is unknown, or the last change failed with an
   * unknown outcome (host/server restart or disconnect, timeout). Render "Unconfirmed", not a mode.
   */
  unconfirmed: z.boolean(),
  updatedAt: z.number(),
});
export type ThreadPermissionPolicyView = z.infer<typeof threadPermissionPolicyViewSchema>;

/** G2 fallback copy selector for `unsupported` results: nothing was sent and no policy row exists. */
export const threadSettingsFallbackSchema = z.enum(["next-message", "resolve-approval-first"]);

export const threadSettingsResponseSchema = z.object({
  ok: z.literal(true),
  /** Exactly one of the seven outcomes (R3). */
  result: settingsUpdateResultSchema,
  permissionPolicy: threadPermissionPolicyViewSchema.nullable(),
  /** Present with `unsupported` results (host or provider lacks `thread.settings.update`). */
  fallback: threadSettingsFallbackSchema.optional(),
  /** True when the stored result of an identical earlier request was returned. */
  replayed: z.boolean().optional(),
});
export type ThreadSettingsResponse = z.infer<typeof threadSettingsResponseSchema>;

export const threadSettingsConflictCodeSchema = z.enum([
  "settings_applying",
  "revision_conflict",
  "permission_mode_mismatch",
]);
export const threadSettingsConflictSchema = z.object({
  error: threadSettingsConflictCodeSchema,
  message: z.string(),
  permissionPolicy: threadPermissionPolicyViewSchema.nullable(),
});
export type ThreadSettingsConflict = z.infer<typeof threadSettingsConflictSchema>;
