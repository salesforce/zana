// @vitest-environment jsdom
import { expect, it, vi } from "vitest";

vi.unmock("./styles");
vi.mock("./generated.css", () => ({
  default: ".tasks-detail-tabs { display: flex }",
}));

it("refreshes the existing stylesheet in place when the plugin is reloaded", async () => {
  const old = document.createElement("style");
  old.id = "tasks-styles";
  old.textContent = ".old {}";
  document.head.append(old);
  await import("./styles");
  expect(document.querySelectorAll("#tasks-styles")).toHaveLength(1);
  expect(document.getElementById("tasks-styles")).toBe(old);
  expect(old.textContent).toContain(".tasks-detail-tabs");
});

it("installs one stylesheet on first load", async () => {
  vi.resetModules();
  await import("./styles");
  expect(document.querySelectorAll("head > style#tasks-styles")).toHaveLength(
    1,
  );
});

it("preserves the stylesheet text node when the same build reloads", async () => {
  vi.resetModules();
  await import("./styles");
  const sheet = document.getElementById("tasks-styles")!;
  const original = sheet.firstChild;
  expect(original).toBeTruthy();
  vi.resetModules();
  await import("./styles");
  expect(document.getElementById("tasks-styles")?.firstChild).toBe(original);
});
