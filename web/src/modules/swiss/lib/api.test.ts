import { beforeEach, describe, expect, it, vi } from "vitest";

const sent = vi.hoisted(() => [] as { path: string; body: unknown }[]);
vi.mock("@swiss/lib/host", () => ({
  apiPath: (p: string) => p,
  hostFetch: async (input: string, init?: RequestInit) => {
    sent.push({ path: input, body: JSON.parse(String(init?.body)) });
    return new Response("{}", { status: 200 });
  },
}));

const { concurrencyLock, deployApi } = await import("./api");

describe("deployApi applyFlags", () => {
  beforeEach(() => {
    sent.length = 0;
  });

  it("rides the diff, the install and the apply", async () => {
    const flags = { skipSchemaValidation: true, createNamespace: true, forceConflicts: true };
    await deployApi.diff({ planHash: "h", applyFlags: flags });
    await deployApi.install("h", "why", "helm", flags);
    await deployApi.apply("h", { expectRevision: 3 }, "why", flags);
    expect(sent).toEqual([
      { path: "/api/diff", body: { planHash: "h", applyFlags: flags } },
      { path: "/api/install", body: { planHash: "h", note: "why", applyWith: "helm", applyFlags: flags } },
      // The deprecated copy too, which is all a swissd older than applyFlags reads.
      { path: "/api/apply", body: { planHash: "h", expectRevision: 3, note: "why", forceConflicts: true, applyFlags: flags } },
    ]);
  });

  it("sends the deprecated forceConflicts on its own when asked", async () => {
    await deployApi.apply("h", { expectRevision: 3 }, undefined, undefined, true);
    expect(sent[0].body).toEqual({ planHash: "h", expectRevision: 3, forceConflicts: true });
  });

  it("is left out when there are none", async () => {
    await deployApi.apply("h", { expectRevision: 3 });
    expect(sent[0].body).toEqual({ planHash: "h", expectRevision: 3 });
  });

  it("posts expectGeneration for an LLMService and leaves expectRevision out", async () => {
    await deployApi.apply("h", { expectGeneration: 7 }, "why");
    expect(sent[0].body).toEqual({ planHash: "h", expectGeneration: 7, note: "why" });
  });
});

describe("deployApi rollback applyFlags", () => {
  beforeEach(() => {
    sent.length = 0;
  });

  it("rides the revision dry run and the rollback", async () => {
    const flags = { skipSchemaValidation: true };
    await deployApi.diffRevision("models", "r", 4, flags);
    await deployApi.rollback("models", "r", 4, { expectRevision: 6 }, "why", flags);
    expect(sent).toEqual([
      { path: "/api/releases/models/r/revisions/4/diff", body: { applyFlags: flags } },
      { path: "/api/releases/models/r/rollback", body: { toRevision: 4, expectRevision: 6, note: "why", applyFlags: flags } },
    ]);
  });

  it("posts expectGeneration for an LLMService rollback", async () => {
    await deployApi.rollback("models", "r", 4, { expectGeneration: 8 }, "why");
    expect(sent[0].body).toEqual({ toRevision: 4, expectGeneration: 8, note: "why" });
  });
});

describe("concurrencyLock", () => {
  const cases: { name: string; in: Parameters<typeof concurrencyLock>[0]; want: ReturnType<typeof concurrencyLock> }[] = [
    { name: "helm apply sends the diff revision", in: { backend: "helm", diff: { revision: 4 } }, want: { expectRevision: 4 } },
    { name: "helm apply does not fall back to status revision", in: { backend: "helm", diff: { revision: 4 }, live: { revision: 9 } }, want: { expectRevision: 4 } },
    { name: "helm apply with no diff revision asserts nothing", in: { backend: "helm", live: { revision: 9 } }, want: {} },
    { name: "helm rollback falls back to status revision", in: { backend: "helm", rollback: true, live: { revision: 9 } }, want: { expectRevision: 9 } },
    { name: "helm rollback prefers the diff", in: { backend: "helm", rollback: true, diff: { revision: 4 }, live: { revision: 9 } }, want: { expectRevision: 4 } },
    { name: "helm rollback with nothing sends 0", in: { backend: "helm", rollback: true }, want: { expectRevision: 0 } },
    { name: "llmsvc apply sends generation from the diff", in: { backend: "llmsvc", diff: { revision: 4, generation: 8 }, live: { revision: 4, generation: 1 } }, want: { expectGeneration: 8 } },
    { name: "llmsvc falls back to status generation when the diff omitted it", in: { backend: "llmsvc", diff: { revision: 4 }, live: { generation: 8 } }, want: { expectGeneration: 8 } },
    { name: "generation on the diff is the llmsvc lock without a backend", in: { diff: { revision: 4, generation: 8 } }, want: { expectGeneration: 8 } },
    { name: "llmsvc rollback sends generation", in: { backend: "llmsvc", rollback: true, diff: { revision: 4, generation: 8 }, live: { revision: 4 } }, want: { expectGeneration: 8 } },
    { name: "llmsvc with no generation asserts nothing", in: { backend: "llmsvc", diff: { revision: 4 }, live: { revision: 4 } }, want: {} },
    { name: "generation 0 is still the lock", in: { backend: "llmsvc", diff: { revision: 1, generation: 0 } }, want: { expectGeneration: 0 } },
  ];
  for (const c of cases) {
    it(c.name, () => {
      expect(concurrencyLock(c.in)).toEqual(c.want);
    });
  }
});
