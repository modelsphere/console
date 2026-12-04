// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DetailLoadState, type DetailLoadStateProps } from "../index";

let container: HTMLDivElement;
let root: Root;
const onBack = vi.fn();
const onRetry = vi.fn();
const onTabChange = vi.fn();
const props: DetailLoadStateProps = {
  title: "Qwen service", backLabel: "Services", onBack,
  tabs: [{ value: "overview", label: "Overview" }, { value: "members", label: "Members" }],
  tab: "overview", onTabChange,
};

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(() => root.unmount());
  container.remove();
});

it("keeps the detail title, back navigation and tabs while showing the loading skeleton", async () => {
  await act(() => root.render(<DetailLoadState {...props} />));
  expect(container.textContent).toContain("Qwen service");
  expect(container.querySelector('[data-slot="skeleton"]')).not.toBeNull();
  expect(container.querySelectorAll('[role="tab"]')).toHaveLength(2);
  const back = [...container.querySelectorAll("button")].find((button) => button.textContent?.includes("Services"))!;
  await act(() => back.click());
  expect(onBack).toHaveBeenCalledOnce();
  const members = [...container.querySelectorAll<HTMLElement>('[role="tab"]')].find((tab) => tab.textContent === "Members")!;
  await act(() => members.click());
  expect(onTabChange).toHaveBeenCalledWith("members");
});

it.each(["forbidden", "unavailable", "error"] as const)("shows the %s state in place of the skeleton", async (situation) => {
  await act(() => root.render(<DetailLoadState {...props} situation={situation} message="Cannot load this service" onRetry={situation === "error" ? onRetry : undefined} />));
  expect(container.textContent).toContain("Cannot load this service");
  expect(container.textContent).toContain("Qwen service");
  expect(container.querySelector('[data-slot="skeleton"]')).toBeNull();
  if (situation === "error") {
    const retry = [...container.querySelectorAll("button")].find((button) => button.textContent?.includes("重试"))!;
    await act(() => retry.click());
    expect(onRetry).toHaveBeenCalledOnce();
  }
});
