// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ResourceTable, type ResourceExpandable } from "../index";

type Row = { id: string; name: string };
const rows = [{ id: "a", name: "Service A" }, { id: "b", name: "Service B" }];
const onExpandedChange = vi.fn();
let container: HTMLDivElement;
let root: Root;

async function render(options: Partial<ResourceExpandable<Row>> = {}, data = rows) {
  await act(() => root.render(<ResourceTable data={data} columns={[{ key: "name", title: "Service" }]} rowKey="id"
    pagination={false} showColumnToggle={false}
    expandable={{ render: (row) => <button>Member {row.id}</button>, onExpandedChange, ...options }} />));
}

function row(id: string) {
  return [...container.querySelectorAll<HTMLTableRowElement>("tbody > tr")].find((element) => element.querySelector("td") && element.textContent?.includes(`Service ${id.toUpperCase()}`))!;
}

async function pointer(element: Element, type: "pointerenter" | "pointerleave", pointerType = "mouse", relatedTarget: EventTarget | null = null) {
  await act(() => element.dispatchEvent(new PointerEvent(type === "pointerenter" ? "pointerover" : "pointerout", { bubbles: true, pointerType, relatedTarget })));
}

async function advance(milliseconds: number) {
  await act(() => vi.advanceTimersByTime(milliseconds));
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers();
  onExpandedChange.mockClear();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
});

it("keeps click expansion as the default and ignores hover without an explicit trigger", async () => {
  await render();
  await pointer(row("a"), "pointerenter");
  await advance(600);
  expect(container.textContent).not.toContain("Member a");
  await act(() => row("a").querySelector("button")!.click());
  expect(container.textContent).toContain("Member a");
  expect(onExpandedChange).toHaveBeenLastCalledWith(["a"]);
  await act(() => row("a").querySelector("button")!.click());
  expect(container.textContent).not.toContain("Member a");
});

it("temporarily expands after a mouse dwell without changing controlled expansion keys", async () => {
  await render({ trigger: "hover", expandedKeys: [] });
  await pointer(row("a"), "pointerenter");
  await advance(499);
  expect(container.textContent).not.toContain("Member a");
  await advance(1);
  expect(container.textContent).toContain("Member a");
  expect(row("a").querySelector("button")!.getAttribute("aria-expanded")).toBe("true");
  expect(onExpandedChange).not.toHaveBeenCalled();
  await pointer(row("a"), "pointerleave");
  await advance(180);
  expect(container.textContent).not.toContain("Member a");
});

it("cancels brief hovers and ignores touch and pen pointers", async () => {
  await render({ trigger: "hover" });
  await pointer(row("a"), "pointerenter");
  await advance(100);
  await pointer(row("a"), "pointerleave");
  await advance(600);
  expect(container.textContent).not.toContain("Member a");
  for (const type of ["touch", "pen"]) {
    await pointer(row("a"), "pointerenter", type);
    await advance(600);
    expect(container.textContent).not.toContain("Member a");
  }
});

it("keeps the panel open while entering it or using its keyboard controls", async () => {
  await render({ trigger: "hover" });
  const source = row("a");
  await pointer(source, "pointerenter");
  await advance(500);
  const panel = source.nextElementSibling!;
  await pointer(source, "pointerleave", "mouse", panel);
  await pointer(panel, "pointerenter", "mouse", source);
  await advance(600);
  expect(container.textContent).toContain("Member a");
  await act(() => panel.querySelector("button")!.focus());
  await pointer(panel, "pointerleave");
  await advance(180);
  expect(container.textContent).toContain("Member a");
  await act(() => panel.querySelector("button")!.blur());
  expect(container.textContent).not.toContain("Member a");
});

it("retains pinned rows and keyboard/click controls in hover mode", async () => {
  await render({ trigger: "hover", defaultExpandedKeys: ["a"] });
  await pointer(row("a"), "pointerenter");
  await advance(500);
  await pointer(row("a"), "pointerleave");
  await advance(180);
  expect(container.textContent).toContain("Member a");
  await act(() => row("b").querySelector("button")!.click());
  expect(onExpandedChange).toHaveBeenLastCalledWith(["a", "b"]);
  expect(container.textContent).toContain("Member b");
});

it("temporarily replaces a pinned panel in single mode and restores it on leave", async () => {
  await render({ trigger: "hover", mode: "single", defaultExpandedKeys: ["a"] });
  await pointer(row("b"), "pointerenter");
  await advance(500);
  expect(container.textContent).not.toContain("Member a");
  expect(container.textContent).toContain("Member b");
  await pointer(row("b"), "pointerleave");
  await advance(180);
  expect(container.textContent).toContain("Member a");
  expect(container.textContent).not.toContain("Member b");
});

it("does not expand forbidden rows or rows removed while their hover is pending", async () => {
  await render({ trigger: "hover", rowExpandable: (item) => item.id !== "a" });
  expect(row("a").querySelector("button")).toBeNull();
  await pointer(row("a"), "pointerenter");
  await advance(500);
  expect(container.textContent).not.toContain("Member a");
  await pointer(row("b"), "pointerenter");
  await render({ trigger: "hover" }, [rows[0]]);
  await advance(500);
  await render({ trigger: "hover" });
  expect(container.textContent).not.toContain("Member b");
});
