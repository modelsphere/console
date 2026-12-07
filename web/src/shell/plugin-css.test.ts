import { describe, expect, it } from "vitest";
import { compileMergedPluginCss } from "@/shell/plugin-css";

describe("merged plugin Tailwind compiler", () => {
  it("compiles host + multi-plugin candidates into one ordered stylesheet with custom variants and semantic tokens", async () => {
    const css = await compileMergedPluginCss([
      ["lg:block", "bg-primary/10", "data-open:opacity-100", "dark:bg-input/30"],
      ["hidden", "rounded-lg", "rounded-l-none", "bg-surface-page"],
    ]);

    expect(css).toContain("@layer utilities");
    expect(css).toContain(".bg-surface-page");
    expect(css).toContain("var(--surface-page)");
    expect(css).toContain(".bg-primary\\/10");
    expect(css).toContain("var(--primary)");
    expect(css).toContain('[data-state="open"]');
    expect(css).toContain(".dark");
    expect(css).not.toContain("prefers-color-scheme: dark");

    // Tailwind guarantees base utility before responsive variant and shorthand before longhand.
    expect(css.indexOf(".hidden")).toBeLessThan(css.indexOf(".lg\\:block"));
    expect(css.indexOf(".rounded-lg")).toBeLessThan(css.indexOf(".rounded-l-none"));
  });
});
