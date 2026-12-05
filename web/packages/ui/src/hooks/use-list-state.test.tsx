// @vitest-environment happy-dom
import { act, type Dispatch, type SetStateAction } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it } from "vitest";
import { useListState } from "../index";

type View = { search: string; page: number; expanded: string[] };
let container: HTMLDivElement;
let root: Root;
let update: Dispatch<SetStateAction<View>>;
let sequence = 0;
let list: string;
const initial: View = { search: "", page: 1, expanded: [] };

function List({ entry, name = list }: { entry: string; name?: string }) {
  const [view, setView] = useListState(name, entry, initial);
  update = setView;
  return <output>{JSON.stringify(view)}</output>;
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  list = `list-${sequence++}`;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(() => root.unmount());
  container.remove();
});

it("restores filters, pagination and expanded rows when returning to the same history entry", async () => {
  await act(() => root.render(<List entry="history-a" />));
  const changed = { search: "qwen", page: 3, expanded: ["qwen-service"] };
  await act(() => update(changed));
  await act(() => root.unmount());
  root = createRoot(container);
  await act(() => root.render(<List entry="history-a" />));
  expect(JSON.parse(container.textContent!)).toEqual(changed);
});

it("starts a new history entry with defaults even when the list stays mounted", async () => {
  await act(() => root.render(<List entry="history-a" />));
  await act(() => update((view) => ({ ...view, page: view.page + 2 })));
  expect(JSON.parse(container.textContent!).page).toBe(3);
  await act(() => root.render(<List entry="history-b" />));
  expect(JSON.parse(container.textContent!)).toEqual(initial);
});

it("isolates different lists and preserves updates on normal rerenders", async () => {
  await act(() => root.render(<List entry="history-a" />));
  await act(() => update({ ...initial, search: "saved" }));
  await act(() => root.render(<List entry="history-a" />));
  expect(JSON.parse(container.textContent!).search).toBe("saved");
  await act(() => root.render(<List name={`${list}-other`} entry="history-a" />));
  expect(JSON.parse(container.textContent!)).toEqual(initial);
});
