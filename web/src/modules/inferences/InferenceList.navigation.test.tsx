// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes, useLocation, useNavigate, useSearchParams } from "react-router";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Deployment } from "@swiss/lib/api";
import type { ResourceTableProps } from "../../../packages/ui/src/components/resource-table";
import { ModuleProvider } from "@/shell/module";
import type { InferenceCreateDialogProps } from "./components/InferenceCreateDialog";
import { InferenceList } from "./InferenceList";

type Row = Deployment & { key: string };
let table: ResourceTableProps<Row>;
let dialog: InferenceCreateDialogProps;
let currentSearch: string;
vi.mock("./components/InferenceCreateDialog", () => ({
  InferenceCreateDialog: (props: InferenceCreateDialogProps) => { dialog = props; return null; },
}));
vi.mock("@modelsphere/ui", async (original) => ({
  ...await original<typeof import("@modelsphere/ui")>(),
  ResourceTable: (props: ResourceTableProps<Row>) => { table = props; return null; },
}));

const rows: Deployment[] = [
  { release: "support", namespace: "models", model: "Qwen", route: "chat", status: "deployed" },
  { release: "batch", namespace: "models", model: "Llama", route: "offline", status: "failed" },
  { release: "support-copy", namespace: "staging", model: "Qwen", status: "deployed" },
];
const response = { deployments: rows, summary: { total: rows.length, catalogBehind: 0 } };
let root: Root;
let container: HTMLDivElement;
let client: QueryClient;
let sequence = 0;
let replaceFilters: (query: string) => void;

function List() {
  const [, setParams] = useSearchParams();
  const location = useLocation();
  currentSearch = location.search;
  replaceFilters = (query) => setParams(query, { replace: true, state: location.state });
  return <InferenceList />;
}
function Detail() {
  const location = useLocation();
  const navigate = useNavigate();
  return <button onClick={() => navigate(-1)}>{String(location.state?.fromList)}</button>;
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  client.setQueryData(["cluster"], { allowDeploy: false });
  client.setQueryData(["deployments", "dashboard", "all"], response);
  for (const page of [1, 2]) client.setQueryData(["deployments", "inferences", page, 25], response);
});
afterEach(async () => {
  await act(() => root.unmount());
  client.clear();
  container.remove();
});
async function mount(query = "") {
  await act(() => root.render(
    <QueryClientProvider client={client}>
      <ModuleProvider module={{ id: "inferences", title: "Inference", basePath: "/inferences", pages: [] }}>
        <MemoryRouter initialEntries={[{ pathname: "/inferences", search: query, key: `list-${sequence++}` }]}>
          <Routes>
            <Route path="/inferences" element={<List />} />
            <Route path="/inferences/:release/details" element={<Detail />} />
          </Routes>
        </MemoryRouter>
      </ModuleProvider>
    </QueryClientProvider>,
  ));
}

it.each([
  ["?q=SUPPORT", ["support", "support-copy"]],
  ["?q=qwen&namespace=models&state=applied", ["support"]],
  ["?q=%2Foffline%2F&state=failed", ["batch"]],
  ["?namespace=missing", []],
])("filters the complete inventory for %s", async (query, expected) => {
  await mount(query);
  expect(table.mode).toBe("static");
  expect(table.data.map((row) => row.release)).toEqual(expected);
});

it("restores the page and hidden columns after row navigation", async () => {
  await mount();
  await act(() => table.onPageChange?.(2));
  await act(() => table.onColumnVisibilityChange?.({ model: false }));
  await act(() => table.onRowClick?.(table.data[0]));
  expect(container.textContent).toBe("true");
  await act(() => container.querySelector("button")!.click());
  expect(table.page).toBe(2);
  expect(table.columnVisibility).toEqual({ model: false });
});

it("keeps hidden columns when changing and clearing filters", async () => {
  await mount();
  await act(() => table.onColumnVisibilityChange?.({ model: false }));
  // The clear action uses the same history replacement as the search controls.
  await act(() => table.onClearFilters?.());
  expect(table.columnVisibility).toEqual({ model: false });
  await act(() => replaceFilters("?q=Qwen"));
  expect(table.data.map((row) => row.release)).toEqual(["support", "support-copy"]);
  await act(() => table.onClearFilters?.());
  expect(table.mode).toBe("remote");
  expect(table.columnVisibility).toEqual({ model: false });
});

it.each([undefined, "custom.example.dev"])("hands off node files with label prefix %s and preserves list filters on close", async (prefix) => {
  client.setQueryData(["cluster"], { allowDeploy: true });
  const query = new URLSearchParams({
    deploy: "1", node: "gpu-01", localPath: "/models/Qwen3-8B", modelKey: "qwen3-8b",
    catalog: "default", model: "Qwen3-8B", variant: "sglang-tp1",
    q: "Qwen", namespace: "models",
  });
  query.append("state", "applied");
  query.append("state", "failed");
  if (prefix) query.set("labelPrefix", prefix);
  await mount(`?${query}`);
  expect(dialog).toMatchObject({
    open: true, initialCatalog: "default", initialModel: "Qwen3-8B", initialVariant: "sglang-tp1",
    initialLocalPath: "/models/Qwen3-8B", initialPinnedNode: "gpu-01",
    initialModelLabel: `${prefix ?? "model.modelsphere.dev"}/qwen3-8b`,
  });
  await act(() => dialog.onClose());
  expect(dialog.open).toBe(false);
  expect(currentSearch).toBe("?q=Qwen&namespace=models&state=applied&state=failed");
});

it("does not open a handoff wizard in read-only mode or without deploy=1", async () => {
  await mount("?deploy=1&node=gpu-01");
  expect(dialog.open).toBe(false);
  await act(() => client.setQueryData(["cluster"], { allowDeploy: true }));
  await vi.waitFor(() => expect(dialog.open).toBe(true));
  await act(() => replaceFilters("?deploy=0&node=gpu-01"));
  expect(dialog.open).toBe(false);
});
