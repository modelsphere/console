import { describe, expect, it } from "vitest";
import { DIRECTIVES, DIRECTIVES_BY_KEY, SLO_OWNED, VIDEO_ONLY, rejectKey } from "./routeDirectives";

describe("routeDirectives", () => {
  it("offers max_body_size on LLM routes and does not treat it as video-only", () => {
    const entry = DIRECTIVES_BY_KEY.get("max_body_size");
    expect(entry).toMatchObject({
      key: "max_body_size",
      group: "Routing",
      kind: "text",
    });
    expect(DIRECTIVES).toContainEqual(entry);
    expect(VIDEO_ONLY).not.toContain("max_body_size");
    expect(rejectKey("max_body_size", [])).toBe("");
  });

  it("rejects empty, malformed, duplicate, SLO-owned, and video-only keys", () => {
    expect(rejectKey("  ", [])).not.toBe("");
    expect(rejectKey("Bad-Key", [])).not.toBe("");
    expect(rejectKey("max_body_size", ["max_body_size"])).not.toBe("");
    for (const key of SLO_OWNED) expect(rejectKey(key, [])).not.toBe("");
    for (const key of ["proxy_timeout", "auth", "rate_limit"]) expect(rejectKey(key, [])).not.toBe("");
  });
});
