import { request } from "@/shell";

export interface FleetOption {
  fleetUID: string;
  namespace: string;
  fleetName: string;
  defaultName: string;
}

export interface ApiKey {
  id: string;
  name: string;
  description?: string;
  maskedValue: string;
  // Only legacy keys use the list of model names.
  models?: string[];
  fleetUIDs?: string[];
  fleets?: (FleetOption & { state: string })[];
  state?: "creating" | "active" | "deleting" | "deleted";
  revision?: number;
  createdBy: string;
  createdAt: string;
  expiresAt?: string;
  expired: boolean;
}
type KeyInput = { name: string; description?: string; expiresInDays: number };
type Created = ApiKey & { value?: string };

const ROUTER_API = "/oapis/router.modelsphere.dev/v1alpha1";
const keyPath = (self: boolean) => self ? `${ROUTER_API}/me/apikeys` : `${ROUTER_API}/apikeys`;

export const api = {
  listKeys: (self: boolean) => request<{ items: ApiKey[] }>("GET", keyPath(self)),
  getKey: (id: string) => request<ApiKey>("GET", `${keyPath(true)}/${encodeURIComponent(id)}`),
  createLegacyKey: (input: KeyInput & { models?: string[] }) => request<Created>("POST", keyPath(false), input),
  createKey: (input: KeyInput & { fleetUIDs: string[] }, requestID: string) =>
    request<Created>("POST", keyPath(true), input, { "Idempotency-Key": requestID }),
  updateKey: (id: string, revision: number, fleetUIDs: string[]) =>
    request<ApiKey>("PATCH", `${keyPath(true)}/${encodeURIComponent(id)}`, { fleetUIDs }, { "If-Match": `"${revision}"` }),
  deleteKey: (id: string, self: boolean) => request<void>("DELETE", `${keyPath(self)}/${encodeURIComponent(id)}`),
  models: async () => (await request<{ data?: { id: string }[] }>("GET", "/v1/models")).data ?? [],
  scopeOptions: async () => (await request<{ items: FleetOption[] }>("GET", `${keyPath(true)}/scope-options`)).items,
};
