import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { SheetBody, SheetFooter } from "./sheet";

it("gives sheet bodies the standard insets and independent scrolling", () => {
  const body = renderToStaticMarkup(<SheetBody />);
  for (const style of ["px-5", "py-4", "min-h-0", "flex-1", "overflow-y-auto"]) {
    expect(body).toContain(style);
  }
});

it("right-aligns footer actions in a wrapping row with a separator", () => {
  const footer = renderToStaticMarkup(<SheetFooter />);
  for (const style of ["flex-row", "flex-wrap", "justify-end", "border-t", "border-border", "shrink-0"]) {
    expect(footer).toContain(style);
  }
});

it("allows callers to override layout for specialized sheets", () => {
  const footer = renderToStaticMarkup(<SheetFooter className="flex-col flex-nowrap justify-start border-t-0" />);
  expect(footer).toContain("flex-col flex-nowrap justify-start border-t-0");
  expect(footer).not.toContain("flex-row");
  expect(footer).not.toContain("justify-end");
});
