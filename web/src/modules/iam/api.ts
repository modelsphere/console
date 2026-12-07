import { request } from "@/shell";

export interface User {
  name: string;
  email?: string;
  displayName?: string;
  description?: string;
  groups?: string[];
  state?: string;
  lastLoginTime?: string;
}

export interface UserInput {
  name: string;
  email?: string;
  displayName?: string;
  description?: string;
  groups?: string[];
  password?: string;
}

export interface PolicyRule {
  verbs: string[];
  apiGroups: string[];
  resources: string[];
  resourceNames?: string[];
}

export interface Role {
  name: string;
  rules: PolicyRule[];
  uiPermissions?: string[];
}

export interface Subject {
  kind: string;
  name: string;
  apiGroup?: string;
}

export interface Binding {
  name: string;
  role: string;
  subjects: Subject[];
}

export interface LoginRecord {
  name: string;
  time: string;
  user: string;
  type?: string;
  provider?: string;
  sourceIP?: string;
  success: boolean;
  reason?: string;
  userAgent?: string;
}

const IAM_API = "/oapis/iam.theriseunion.io/v1alpha1";

export const api = {
  listUsers: () => request<{ items: User[] }>("GET", `${IAM_API}/users`),
  getUser: (name: string) => request<User>("GET", `${IAM_API}/users/${name}`),
  createUser: (u: UserInput) => request<User>("POST", `${IAM_API}/users`, u),
  updateUser: (name: string, u: UserInput) => request<User>("PUT", `${IAM_API}/users/${name}`, u),
  deleteUser: (name: string) => request<void>("DELETE", `${IAM_API}/users/${name}`),

  listRoles: () => request<{ items: Role[] }>("GET", `${IAM_API}/iamroles`),
  createRole: (r: { name: string; rules: PolicyRule[]; uiPermissions?: string[] }) =>
    request<Role>("POST", `${IAM_API}/iamroles`, r),
  deleteRole: (name: string) => request<void>("DELETE", `${IAM_API}/iamroles/${name}`),

  listBindings: () => request<{ items: Binding[] }>("GET", `${IAM_API}/iamrolebindings`),
  createBinding: (b: { name: string; role: string; subjects: Subject[] }) =>
    request<Binding>("POST", `${IAM_API}/iamrolebindings`, b),
  deleteBinding: (name: string) => request<void>("DELETE", `${IAM_API}/iamrolebindings/${name}`),

  listLoginRecords: (user?: string) =>
    request<{ items: LoginRecord[] }>(
      "GET",
      `${IAM_API}/loginrecords${user ? `?user=${encodeURIComponent(user)}` : ""}`,
    ),
};
