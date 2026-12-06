import { z } from "zod";
import {
  permissionModeSchema,
  runtimePermissionPolicySchema,
} from "./shared-types.js";

/**
 * The FULL permission-class option set a running thread can change. Bridges
 * diff every field (mode, scope, reviewer, escalation, sandbox, roots), so a
 * mode-only payload would reset the rest. Shared by the host RPC command, the
 * bridge `thread/settings` request, and the thread policy view.
 */
const permissionExtrasSchema = z.object({
  sandboxEnabled: z.boolean().optional(),
  additionalWorkspaceWriteRoots: z.array(z.string().min(1).max(4096)).max(256),
  gitWritableRoots: z.array(z.string().min(1).max(4096)).max(256),
});

export const permissionPolicySchema = runtimePermissionPolicySchema.and(
  permissionExtrasSchema,
);
export type PermissionPolicy = z.infer<typeof permissionPolicySchema>;

const revisionSchema = z.number().int().min(0);
const reasonSchema = z.string().max(200);

/**
 * Exactly one outcome of `thread.settings.update`. `applied` is only reported
 * after nothing can run under the old policy (R6). `cancelledRequestIds` are
 * the exact permission-class approvals the bridge cancelled (R5).
 */
export const settingsUpdateResultSchema = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("applied"),
    revision: revisionSchema,
    effective: permissionPolicySchema,
    interrupted: z.boolean(),
    cancelledRequestIds: z.array(z.string().min(1).max(400)).max(1024),
  }),
  z.object({
    status: z.literal("applied-next-turn"),
    revision: revisionSchema,
    effective: permissionPolicySchema,
  }),
  z.object({
    status: z.literal("restart-required"),
    revision: revisionSchema,
    reason: reasonSchema,
  }),
  z.object({ status: z.literal("unsupported"), reason: reasonSchema }),
  z.object({
    status: z.literal("blocked-by-ceiling"),
    revision: revisionSchema,
    ceiling: permissionModeSchema,
  }),
  z.object({ status: z.literal("offline"), revision: revisionSchema }),
  z.object({
    status: z.literal("failed"),
    revision: revisionSchema,
    reason: reasonSchema,
  }),
]);
export type SettingsUpdateResult = z.infer<typeof settingsUpdateResultSchema>;
export type SettingsUpdateStatus = SettingsUpdateResult["status"];

/** Parameters shared by the host command and the bridge request. */
export const threadSettingsUpdateFieldsSchema = z.object({
  /** Monotonic per-thread revision; the idempotency key with the thread id. */
  revision: revisionSchema,
  /** Mode held before this change, when known; lets a bridge tell widening from narrowing. */
  fromMode: permissionModeSchema.optional(),
  options: permissionPolicySchema,
});
export type ThreadSettingsUpdateFields = z.infer<
  typeof threadSettingsUpdateFieldsSchema
>;
