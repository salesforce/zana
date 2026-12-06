import { describe, expect, it } from "vitest";
import {
  permissionPolicySchema,
  settingsUpdateResultSchema,
  threadSettingsUpdateFieldsSchema,
} from "./permission-settings.js";

const accept = {
  permissionMode: "accept-edits",
  permissionScope: "workspace",
  approvalReviewer: "user",
  permissionEscalation: "ask",
  additionalWorkspaceWriteRoots: ["/a"],
  gitWritableRoots: [],
} as const;
const full = {
  permissionMode: "full",
  permissionScope: "full",
  approvalReviewer: null,
  permissionEscalation: null,
  sandboxEnabled: false,
  additionalWorkspaceWriteRoots: [],
  gitWritableRoots: [],
} as const;

describe("permissionPolicySchema", () => {
  it("accepts the full option set", () => {
    expect(permissionPolicySchema.parse(accept)).toMatchObject(accept);
    expect(permissionPolicySchema.parse(full)).toMatchObject(full);
  });
  it("rejects an inconsistent mode and scope, and missing roots", () => {
    expect(permissionPolicySchema.safeParse({ ...accept, permissionScope: "full" }).success).toBe(false);
    const { gitWritableRoots: _g, ...noRoots } = accept;
    expect(permissionPolicySchema.safeParse(noRoots).success).toBe(false);
  });
});

describe("settingsUpdateResultSchema", () => {
  const ok: unknown[] = [
    { status: "applied", revision: 3, effective: full, interrupted: false, cancelledRequestIds: ["r1"] },
    { status: "applied-next-turn", revision: 3, effective: accept },
    { status: "restart-required", revision: 3, reason: "x" },
    { status: "unsupported", reason: "no capability" },
    { status: "blocked-by-ceiling", revision: 1, ceiling: "accept-edits" },
    { status: "offline", revision: 1 },
    { status: "failed", revision: 1, reason: "stopped" },
  ];
  it.each(ok.map((r) => [(r as { status: string }).status, r]))("parses %s", (_n, r) => {
    expect(settingsUpdateResultSchema.parse(r)).toMatchObject(r as object);
  });
  it("rejects unknown status, missing fields, bad ceiling, oversize reason", () => {
    expect(settingsUpdateResultSchema.safeParse({ status: "superseded", revision: 1 }).success).toBe(false);
    expect(settingsUpdateResultSchema.safeParse({ status: "applied", revision: 1, effective: full }).success).toBe(false);
    expect(settingsUpdateResultSchema.safeParse({ status: "blocked-by-ceiling", revision: 1, ceiling: "root" }).success).toBe(false);
    expect(settingsUpdateResultSchema.safeParse({ status: "failed", revision: 1, reason: "x".repeat(201) }).success).toBe(false);
    expect(settingsUpdateResultSchema.safeParse({ status: "failed", revision: -1, reason: "x" }).success).toBe(false);
  });
});

describe("threadSettingsUpdateFieldsSchema", () => {
  it("parses with and without fromMode", () => {
    expect(threadSettingsUpdateFieldsSchema.parse({ revision: 1, options: accept }).fromMode).toBeUndefined();
    expect(threadSettingsUpdateFieldsSchema.parse({ revision: 2, fromMode: "full", options: accept }).fromMode).toBe("full");
  });
  it("rejects a bad fromMode", () => {
    expect(threadSettingsUpdateFieldsSchema.safeParse({ revision: 1, fromMode: "x", options: accept }).success).toBe(false);
  });
});
