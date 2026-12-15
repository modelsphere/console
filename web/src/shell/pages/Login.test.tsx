import { describe, expect, it } from "vitest";
import { resolveLoginRedirect } from "@/shell/pages/Login";

describe("resolveLoginRedirect", () => {
  it("prefers the redirect query parameter when it is a safe relative path", () => {
    expect(resolveLoginRedirect("?redirect=%2Fmodel-files%3Ftab%3Dlocal", { from: "/playground" })).toBe("/model-files?tab=local");
  });

  it("falls back to router state.from when the query parameter is absent", () => {
    expect(resolveLoginRedirect("", { from: "/inference-fleets/models#ready" })).toBe("/inference-fleets/models#ready");
  });

  it("rejects external, protocol-relative, and /login targets", () => {
    expect(resolveLoginRedirect("?redirect=https%3A%2F%2Fevil.example%2Fpwn", null)).toBe("/");
    expect(resolveLoginRedirect("?redirect=%2F%2Fevil.example%2Fpwn", null)).toBe("/");
    expect(resolveLoginRedirect("?redirect=%2Flogin%3Fredirect%3D%2F", { from: "/login" })).toBe("/");
  });

  it("falls back to / when no redirect target is provided", () => {
    expect(resolveLoginRedirect("", null)).toBe("/");
  });
});
