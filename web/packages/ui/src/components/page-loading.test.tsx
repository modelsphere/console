import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { LoadingBlock } from "./loading-block";
import { LoadingOverlay } from "./loading-overlay";

describe("page loading indicators", () => {
  it.each([["initial load", <LoadingBlock />], ["refresh", <LoadingOverlay loading />]])(
    "renders an accessible icon without visible text during %s", (_, indicator) => {
      const html = renderToStaticMarkup(indicator);
      expect(html).toMatch(/role="status" aria-label="[^"]+"/);
      expect(html.replace(/<[^>]+>/g, "").trim()).toBe("");
    },
  );

  it("removes the overlay when the refresh finishes", () => {
    expect(renderToStaticMarkup(<LoadingOverlay loading={false} />)).toBe("");
  });
});
