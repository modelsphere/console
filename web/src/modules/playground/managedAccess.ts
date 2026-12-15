import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { request } from "@/shell";
import { api as router } from "@/modules/router/api";
import { api, type InferenceCredential } from "./api";
import type { Target } from "./targets";

export const MANUAL = "__paste__";
type OwnedKey = { id: string; name: string; masked: string };
type Access = { fleetUID: string; defaultName: string; keys: OwnedKey[] };
type Fleet = {
  metadata: { uid: string; generation: number };
  status?: { observedGeneration?: number; conditions?: { type: string; status: string; observedGeneration?: number }[] };
};

function ready(fleet: Fleet) {
  const generation = fleet.metadata.generation;
  return fleet.status?.observedGeneration === generation && ["Ready", "GatewaySynced"].every(type =>
    fleet.status?.conditions?.some(c => c.type === type && c.status === "True" && c.observedGeneration === generation));
}

export async function managedTargets(): Promise<Target[]> {
  // Fleet inventory is optional for accounts with use permission but no list permission.
  const [options, inventory] = await Promise.all([
    router.scopeOptions(),
    request<{ items: Fleet[] }>("GET", "/oapis/inference-fleets.modelsphere.dev/v1alpha1/model-fleets").catch(() => undefined),
  ]);
  const states = new Map(inventory?.items?.map(f => [f.metadata.uid, ready(f)]));
  return options.map(({ fleetUID, defaultName }) => ({
    id: fleetUID, label: defaultName, model: defaultName, kind: "router", ready: states.get(fleetUID) ?? true,
  }));
}

export function useManagedAccess(uid: string | undefined, target: Target | undefined) {
  const [choice, choose] = useState("");
  const [input, setInput] = useState("");
  const manual = choice === MANUAL;
  const access = useQuery({
    queryKey: ["playground", "model-access", uid, target?.id, target?.model],
    enabled: !!uid && !!target,
    gcTime: 0,
    retry: false,
    queryFn: async () => {
      const result = await request<Access>("GET", "/oapis/router.modelsphere.dev/v1alpha1/me/model-access?fleetUID=" + encodeURIComponent(target!.id));
      if (result.fleetUID !== target!.id || result.defaultName !== target!.model) throw new Error("Model changed");
      return result.keys;
    },
  });
  const keys = access.isSuccess ? access.data : [];
  const selected = keys.find(k => k.id === choice) ?? (keys.length === 1 ? keys[0] : undefined);
  const mode = manual ? MANUAL : selected?.id ?? "";
  useEffect(() => {
    if (!manual && access.isSuccess && !access.isFetching) choose(mode);
  }, [access.isSuccess, access.isFetching, manual, mode, target?.id]);

  const token = manual ? input.trim() : "";
  const [check, setCheck] = useState<{ token: string; model: string; status: "valid" | "denied" | "error" }>();
  const model = target?.model;
  useEffect(() => {
    setCheck(undefined);
    if (!token || !model) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const models = await api.models(token, controller.signal);
        if (!controller.signal.aborted) setCheck({ token, model, status: models.some(m => m.id === model) ? "valid" : "denied" });
      } catch {
        if (!controller.signal.aborted) setCheck({ token, model, status: "error" });
      }
    }, 350);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [model, token]);
  const status = check?.token === token && check.model === model ? check.status : undefined;
  const credential: InferenceCredential | undefined = !target ? undefined : manual
    ? status === "valid" ? token : undefined
    : selected && !access.isFetching ? { keyID: selected.id } : undefined;
  return { credential, keys, mode, choose, input, setInput, status, manual, access };
}
