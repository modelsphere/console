import { request } from "@/shell";

export interface ApiKey {
  id: string;
  name: string;
  description?: string;
  maskedValue: string;
  models?: string[];
  createdBy: string;
  createdAt: string;
  expiresAt?: string;
  expired: boolean;
}

export interface ApiKeyInput {
  name: string;
  description?: string;
  // 0 is never.
  expiresInDays: number;
  // Absent is every model.
  models?: string[];
}

const ROUTER_API = "/oapis/router.modelsphere.dev/v1alpha1";

export const api = {
  listKeys: () => request<{ items: ApiKey[] }>("GET", `${ROUTER_API}/apikeys`),
  // value is the plaintext key, returned by this response only.
  createKey: (k: ApiKeyInput) => request<ApiKey & { value: string }>("POST", `${ROUTER_API}/apikeys`, k),
  deleteKey: (id: string) => request<void>("DELETE", `${ROUTER_API}/apikeys/${encodeURIComponent(id)}`),
  // What a key can be limited to: the models the router's backend serves.
  models: async () => (await request<{ data?: { id: string }[] }>("GET", "/v1/models")).data ?? [],
};
