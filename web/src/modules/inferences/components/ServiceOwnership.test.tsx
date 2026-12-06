import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { ServiceOwnership, ServiceRelationshipBadge } from "./ServiceOwnership";

const owner = { apiVersion: "example.test/v1", kind: "ServiceGroup", namespace: "models", name: "demo", uid: "u1", verified: true };

describe("fallback service owner display", () => {
  it("shows safe ownership information without an extension or backend lookup", () => {
    const html = renderToStaticMarkup(<ServiceOwnership owner={owner} />);
    expect(html).toContain("ServiceGroup models/demo");
    expect(html).not.toContain("href=");
    expect(renderToStaticMarkup(<ServiceOwnership owner={{ ...owner, verified: false }} />)).toContain("归属信息不一致");
  });

  it("renders nothing for standalone services and shows assigned status for referenced services", () => {
    expect(renderToStaticMarkup(<ServiceRelationshipBadge service={{ canaryState: "standalone" }} />)).toBe("");
    const html = renderToStaticMarkup(<ServiceRelationshipBadge service={{ canaryState: "referenced", assignedTo: { ...owner, role: "arm" } }} />);
    expect(html).toContain("被实验引用");
    expect(html).toContain("服务被占用");
  });
});
