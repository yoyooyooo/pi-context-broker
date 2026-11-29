import { expect, spyOn, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { activeNotionSession } from "./fixtures/active-notion-session";
import { withContextPreparationDeadline, type SourcePreparationScope } from "../src/skill-preparation";
import type { SourceMaterializationRequest, SourceMaterializationReceipt, SourceMemberCandidate } from "../src/source-materialization-contract";

/** The production index and host hooks run unchanged; only SDK operations and
 * the session are controlled. Real cross-PID SQLite/HTTP stays in the Pi gate. */
async function fixture(targetNames = ["root"], setup: Parameters<typeof activeNotionSession>[0] = {}) {
  const session = await activeNotionSession({ catalogMaxAgeMs: 300_000, ...setup });
  const { f } = session, scope = f.selected.sourceScope!;
  const root = session.record("root").preparationBinding!.record;
  const required = session.record("required").preparationBinding!.record;
  const candidate: SourceMemberCandidate = { type: "source_member", library_id: f.source.library!, scope,
    source_id: "registered-origin", member_key: "skills/root", expected_skill_id: "entry", registration_digest: "a".repeat(64),
    name: root.name, alias: root.alias, description: root.description, enabled: true, readiness: "materializable", record: root };
  const members = targetNames.map(name => {
    const record = session.record(name).preparationBinding!.record;
    if (record.locator.type !== "shared_skill") throw new Error("Expected a physical Skill");
    return { ...candidate, name, alias: name, member_key: "skills/" + name, expected_skill_id: record.locator.skill_id, record };
  });
  const management = "export const SOURCE_MATERIALIZATION_VERSION=1, PACKAGE_VERSION='current-source-fixture';let handler;export function configure(value){handler=value;}export async function materializeSource(input){return handler(input);}";
  const path = join(f.root, "src/ntn-skills-management.mjs");
  await writeFile(path, management);
  const manifestPath = join(f.root, "src/ntn-skills-runtime.json"), manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  await writeFile(manifestPath, JSON.stringify({ ...manifest, management_sha256: createHash("sha256").update(management).digest("hex") }));
  const manager: { configure(handler: (input: SourceMaterializationRequest) => Promise<SourceMaterializationReceipt>): void } = await import(pathToFileURL(path).href);
  let ready = false, persisted = true;
  const trace: string[] = [], consume = f.state.consume.bind(f.state), candidates = f.state.candidates.bind(f.state);
  let refresh: () => Promise<void> = async () => {}, consumeWait = refresh;
  let managementWait: (request: SourceMaterializationRequest) => Promise<void> = async () => {};
  manager.configure(async input => {
    trace.push("management"); await managementWait(input); ready = true; persisted = false;
    const member = members.find(value => value.expected_skill_id === input.target.expected_skill_id);
    if (!member) throw new Error("Unexpected materialization target");
    return { version: 1, request_id: input.request_id, library_id: input.library, scope, target: input.target,
      ...(input.authorization_root ? { authorization_root: input.authorization_root } : {}),
      status: "ready", operation_id: "source-materialization", records: member.record.id === required.id ? [required] : [member.record, required],
      affected_skill_ids: [...new Set([member.expected_skill_id, "required"])],
      source_revisions: [{ source_id: candidate.source_id, revision: "b".repeat(64) }], effects: { remote_writes: "management", projection: "none" } };
  });
  f.state.sourceMembers = async input => ({ version: 1, library_id: f.source.library, scope, coverage: "complete", candidates: members.filter(member => member.expected_skill_id === input.query || member.name === input.query), failures: [], effects: { remote_writes: "none" } });
  f.state.candidates = options => persisted ? candidates(options) : { kind: "miss", reason: "catalog_unavailable" };
  f.state.consume = async (input, options) => {
    trace.push(ready ? "consume" : "missing-current-schema");
    if (ready) await consumeWait();
    return ready ? consume(input, options) : session.failed("CURRENT_SKILL_NOT_READY", session.record("root"));
  };
  f.state.serviceSync = async () => {
    trace.push("service-sync");
    await refresh();
    persisted = true;
    return f.state.localView;
  };
  return { session, trace, root, required, scope, candidate, setSync: (run: () => Promise<void>) => { refresh = run; },
    setManagement: (run: (request: SourceMaterializationRequest) => Promise<void>) => { managementWait = run; }, setConsume: (run: () => Promise<void>) => { consumeWait = run; }, persisted: () => persisted };
}

const localCollisionBody = "Local-only fresh-member instructions. Never substitute these for the registered Source member.\n";

async function coldExplicitSession(mode: "remote" | "cache" | "expired-cache" | "offline" = "remote", localFailure = "CACHE_SCOPE_UNAVAILABLE",
  wait: () => Promise<void> = async () => {}) {
  const state = { observed: false, validatedAt: new Date(0).toISOString() };
  const session = await activeNotionSession({ warmCatalog: false, beforeStart(f) {
    const view = f.state.localView;
    // No credential scope or catalog has been observed at local startup.
    Object.defineProperty(f.state, "localView", { get() {
      if (!state.observed || localFailure !== "CACHE_SCOPE_UNAVAILABLE")
        throw Object.assign(new Error("Controlled cold local view"), { code: localFailure });
      return view;
    } });
    f.state.candidates = () => ({ kind: "miss", reason: "catalog_unavailable" });
    f.state.list = async () => {
      await wait();
      state.observed = true;
      const validatedAt = mode === "expired-cache" || mode === "offline" ? state.validatedAt
        : new Date(Date.now() - (mode === "cache" ? 1000 : 0)).toISOString();
      return { ...f.state.catalog, fetched_at: Date.parse(validatedAt), source: mode === "remote" ? "notion" : "local_cache",
        freshness: { ...f.state.catalog.freshness, policy: mode === "offline" ? "offline" : "max_age",
          validated_at: validatedAt, age_ms: Date.now() - Date.parse(validatedAt), stale: mode === "offline" } };
    };
  } });
  return { ...session, cold: state };
}

test.each(["remote", "cache"] as const)("cold first explicit dollar discovery (%s) qualifies its exact graph without a prior list or native V publication", async mode => {
  const session = await coldExplicitSession(mode);
  try {
    expect(session.f.calls.filter(call => call.operation === "list" || call.operation === "consume")).toHaveLength(0);
    const result = await session.turn("Use $root@notion", [], undefined, undefined, [], { status: 200 });
    expect(result.error).toBeUndefined(); expect(result.provider).toBe(true);
    expect(result.notices.filter(notice => notice.text.includes("Continuing without"))).toEqual([]);
    const serialized = JSON.stringify(result.payload);
    expect(serialized.split("Complete root instructions A.")).toHaveLength(2);
    expect(serialized.split("Complete required instructions A.")).toHaveLength(2);
    expect(session.f.calls.filter(call => call.operation === "list")).toHaveLength(1);
    expect(result.calls).toHaveLength(1);
    expect(session.selected().scopes.size).toBe(1);
    expect(session.f.state.localView.entries).toEqual([]);
  } finally { await session.close(); }
});

test.each(["use", "read"] as const)("cold first exact %s qualifies only its own explicit service result", async operation => {
  const session = await coldExplicitSession();
  try {
    expect(session.f.calls.some(call => call.operation === "list")).toBe(false);
    const result = await session.turn("Apply the supplied exact Skill reference.", [], undefined, undefined, [], {
      status: 200,
      beforeContext: async () => operation === "read" ? [await session.read(session.record("root").ref!)] : [{
        role: "toolResult", toolName: "notion_use", toolCallId: "cold-exact-use",
        ...await session.tool("notion_use").execute("cold-exact-use", { ref: session.record("root").ref }, undefined, undefined, session.ctx),
      }],
    });
    expect(result.error).toBeUndefined(); expect(result.provider).toBe(true);
    const serialized = JSON.stringify(result.payload);
    expect(serialized.split("Complete root instructions A.")).toHaveLength(2);
    expect(serialized.split("Complete required instructions A.")).toHaveLength(operation === "use" ? 2 : 1);
    expect(session.f.calls.filter(call => call.operation === "list")).toHaveLength(1);
    expect(result.calls).toHaveLength(1);
    expect(result.calls[0]?.input?.purpose).toBe(operation === "use" ? "use" : "inspect");
    expect(session.f.state.localView.entries).toEqual([]);
  } finally { await session.close(); }
});

test("cold explicit discovery cannot substitute a response from another Library", async () => {
  const session = await coldExplicitSession(), list = session.f.state.list;
  session.f.state.list = async options => ({ ...await list(options) as Record<string, unknown>, library_id: "00000000-0000-4000-8000-000000000098" });
  try {
    const result = await session.turn("Use $root@notion");
    expect(result.provider).toBe(true);
    expect(JSON.stringify(result.payload)).not.toContain("Complete root instructions A.");
    expect(result.calls.length).toBe(0); expect(session.selected().scopes.size).toBe(0);
  } finally { await session.close(); }
});

test("cold explicit discovery cannot change an already known source scope", async () => {
  const session = await coldExplicitSession(), list = session.f.state.list;
  session.cold.observed = true;
  await session.emit("session_start");
  session.f.state.reserve = async () => { throw Object.assign(new Error("Controlled cold view"), { code: "CACHE_SCOPE_UNAVAILABLE" }); };
  session.f.state.list = async options => ({ ...await list(options) as Record<string, unknown>, scope: "b".repeat(64) });
  try {
    const result = await session.turn("Use $root@notion");
    expect(JSON.stringify(result)).toContain("SOURCE_IDENTITY_MISMATCH");
    expect(JSON.stringify(result.payload)).not.toContain("Complete root instructions A.");
    expect(result.calls.length).toBe(0); expect(session.selected().scopes.size).toBe(0);
  } finally { await session.close(); }
});

test.each(["expired-cache", "offline"] as const)("cold explicit discovery cannot qualify a startup scope miss using %s evidence", async mode => {
  const session = await coldExplicitSession(mode);
  try {
    const result = await session.turn("Use $root@notion");
    expect(JSON.stringify(result)).toContain("CACHE_SCOPE_UNAVAILABLE");
    expect(JSON.stringify(result.payload)).not.toContain("Complete root instructions A.");
    expect(JSON.stringify(result.payload)).not.toContain("Complete required instructions A.");
    expect(result.calls.length).toBe(0); expect(session.selected().scopes.size).toBe(0);
  } finally { await session.close(); }
});

test("cold scope qualification from an earlier input cannot authorize a later expired cached reply", async () => {
  const session = await coldExplicitSession();
  try {
    const first = await session.turn("Use $root@notion");
    expect(JSON.stringify(first.payload)).toContain("Complete root instructions A.");
    session.cold.observed = false;
    session.f.state.list = () => ({ ...session.f.state.catalog, source: "local_cache",
      freshness: { ...session.f.state.catalog.freshness, validated_at: new Date(0).toISOString() } });
    const second = await session.turn("Use $independent@notion");
    expect(JSON.stringify(second)).toContain("CACHE_SCOPE_UNAVAILABLE");
    expect(JSON.stringify(second.payload)).not.toContain("Complete independent instructions A.");
    expect(second.calls).toEqual([]);
  } finally { await session.close(); }
});

test.each(["AUTH_REQUIRED", "ACCESS_DENIED"])("cold successful discovery cannot bypass an existing %s refusal", async code => {
  const session = await coldExplicitSession("remote", code);
  try {
    const result = await session.turn("Use $root@notion");
    expect(JSON.stringify(result)).toContain(code);
    expect(JSON.stringify(result.payload)).not.toContain("Complete root instructions A.");
    expect(result.calls.length).toBe(0); expect(session.selected().scopes.size).toBe(0);
  } finally { await session.close(); }
});

test.each(["abort", "session switch"] as const)("cold explicit discovery returned after %s never qualifies or delivers its graph", async mode => {
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const session = await coldExplicitSession("remote", "CACHE_SCOPE_UNAVAILABLE", async () => { entered.resolve(); await release.promise; });
  let pending: ReturnType<typeof session.turn> | undefined;
  try {
    pending = session.turn("Use $root@notion");
    await entered.promise;
    if (mode === "abort") session.ctx.abort?.();
    else { await session.emit("session_before_switch"); session.ctx.sessionManager!.getSessionId = () => "different-session"; }
    release.resolve();
    const result = await pending;
    expect(JSON.stringify(result.payload)).not.toContain("Complete root instructions A.");
    expect(JSON.stringify(result.payload)).not.toContain("Complete required instructions A.");
    expect(result.calls.length).toBe(0); expect(session.selected().scopes.size).toBe(0);
  } finally { release.resolve(); await pending; await session.close(); }
});

async function mixedSourceFixture() {
  const result = await fixture(["root"], { beforeStart(f) {
    const localRoot = join(f.root, "local-collision");
    mkdirSync(localRoot);
    writeFileSync(join(localRoot, "SKILL.md"), "---\nname: fresh-member\ndescription: Same-name local selection fixture\n---\n" + localCollisionBody);
    // Ordinary dollar discovery includes the complete local catalog, including
    // Skills that do not opt in to autoload. Do not hide the collision.
    writeFileSync(join(f.root, "config.json"), JSON.stringify({ skillRoots: [localRoot], requireAutoload: false, sources: [f.source] }));
  } });
  result.session.f.state.sourceMembers = async () => ({ version: 1, library_id: result.session.f.source.library,
    scope: result.scope, coverage: "complete", failures: [], effects: { remote_writes: "none" },
    candidates: [{ ...result.candidate, name: "fresh-member", alias: "fresh-member", record: undefined }] });
  return result;
}

test("a bare local collision supplies local instructions without Source discovery or management", async () => {
  const { session, trace } = await mixedSourceFixture();
  try {
    const result = await session.turn("Use $fresh-member");
    expect(result.error).toBeUndefined(); expect(result.provider).toBe(true);
    expect(JSON.stringify(result.payload)).toContain(localCollisionBody.trim());
    expect(JSON.stringify(result.payload)).not.toContain("Complete root instructions A.");
    expect(session.f.calls.filter(call => call.operation === "source-members")).toHaveLength(0);
    expect(trace).toEqual([]);
    expect(session.branch.filter(entry => entry.customType === "context-broker-materialization")).toHaveLength(0);
  } finally { await session.close(); }
});

test("a qualified Source-only selection crosses management and delivers its graph despite a local collision", async () => {
  const { session, trace } = await mixedSourceFixture();
  try {
    const result = await session.turn("Use $fresh-member@notion");
    expect(result.error).toBeUndefined(); expect(result.provider).toBe(true);
    expect(trace).toEqual(["management", "service-sync", "consume"]);
    expect(session.f.calls.filter(call => call.operation === "source-members")).toHaveLength(1);
    expect(JSON.stringify(result.payload)).toContain("Complete root instructions A.");
    expect(JSON.stringify(result.payload)).toContain("Complete required instructions A.");
    expect(JSON.stringify(result.payload)).not.toContain(localCollisionBody.trim());
    expect(session.branch.filter(entry => entry.customType === "context-broker-materialization")).toHaveLength(1);
  } finally { await session.close(); }
});

test("an unknown namespace never falls back to a same-name local Skill or materializes another Source", async () => {
  const { session, trace } = await mixedSourceFixture();
  try {
    const result = await session.turn("Use $fresh-member@missing-source");
    expect(session.f.calls.filter(call => call.operation === "source-members")).toHaveLength(0);
    expect(trace).toEqual([]);
    expect(JSON.stringify(result.payload)).not.toContain(localCollisionBody.trim());
    expect(JSON.stringify(result.payload)).not.toContain("Complete root instructions A.");
    expect(session.branch.filter(entry => entry.customType === "context-broker-materialization")).toHaveLength(0);
  } finally { await session.close(); }
});

test.each([false, true])("an incomplete Source directory (matching candidate: %s) remains a visible failure with no management or local fallback", async matched => {
  const { session, trace, candidate, scope } = await mixedSourceFixture();
  session.f.state.sourceMembers = async () => ({ version: 1, library_id: session.f.source.library, scope, coverage: "partial",
    candidates: matched ? [{ ...candidate, name: "fresh-member", alias: "fresh-member", record: undefined }] : [],
    failures: [{ source_id: "unavailable-origin", code: "SOURCE_GIT_RUNTIME_UNSUPPORTED" }], effects: { remote_writes: "none" } });
  try {
    const result = await session.turn("Use $fresh-member@notion").then(value => ({ value }), error => ({ error }));
    if (!("value" in result)) throw result.error;
    expect(result.value.provider).toBe(true);
    expect(result.value.notices.find(notice => notice.text.includes("CATALOG_INCOMPLETE"))).toMatchObject({ level: "warning" });
    expect(trace).toEqual([]);
    expect(session.f.calls.filter(call => call.operation === "source-members")).toHaveLength(1);
    expect(JSON.stringify(result)).not.toContain(localCollisionBody.trim());
    expect(JSON.stringify(result)).not.toContain("Complete root instructions A.");
    expect(session.branch.filter(entry => entry.customType === "context-broker-materialization")).toHaveLength(0);
  } finally { await session.close(); }
});

test("materialization synchronizes the service before exact consumption and retains unrelated discovery members", async () => {
  const { session, trace, persisted } = await fixture();
  try {
    const result = await session.turn("Use $root@notion");
    expect(result.error).toBeUndefined();
    expect(result.provider).toBe(true);
    expect(trace.slice(0, 4)).toEqual(["missing-current-schema", "management", "service-sync", "consume"]);
    expect(trace.filter(value => value === "service-sync")).toHaveLength(1);
    expect(persisted()).toBe(true);
    const snapshot = await session.f.boundary.readNotionCandidateSnapshot(session.f.source, session.f.root);
    expect(snapshot.kind).toBe("snapshot");
    if (snapshot.kind !== "snapshot") throw new Error("Expected the completed full catalog");
    expect(snapshot.candidates.map(candidate => candidate.origin === "notion" ? candidate.record.name : "unexpected").sort())
      .toEqual(["independent", "required", "root", "second"]);
    expect(JSON.stringify(result.payload)).toContain("Complete root instructions A.");
    expect(JSON.stringify(result.payload)).toContain("Complete required instructions A.");
    await session.tool("notion_list").execute("catalog-after-write", {}, undefined, undefined, session.ctx);
    expect(trace.filter(value => value === "service-sync")).toHaveLength(1);
  } finally { await session.close(); }
});

test("a failed post-management service sync cannot release preparation or deliver a body", async () => {
  const { session, trace, setSync } = await fixture();
  setSync(async () => { throw Object.assign(new Error("Controlled service failure"), { code: "CATALOG_INCOMPLETE" }); });
  try {
    const result = await session.turn("Use $root@notion").then(value => ({ value }), error => ({ error }));
    expect(trace).toEqual(["missing-current-schema", "management", "service-sync"]);
    expect(session.selected()?.scopes.size ?? 0).toBe(0);
    expect(JSON.stringify(result)).not.toContain("Complete root instructions A.");
  } finally { await session.close(); }
});

test.each(["abort", "session switch"] as const)("%s during service synchronization prevents late preparation publication and consumption", async mode => {
  const { session, trace, setSync } = await fixture();
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  setSync(async () => { entered.resolve(); await release.promise; });
  try {
    const pending = session.turn("Use $root@notion").then(value => ({ value }), error => ({ error }));
    await entered.promise;
    if (mode === "abort") session.ctx.abort?.();
    else session.ctx.sessionManager!.getSessionId = () => "switched-session";
    release.resolve();
    await pending;
    expect(trace).toEqual(["missing-current-schema", "management", "service-sync"]);
    expect(session.selected()?.scopes.size ?? 0).toBe(0);
  } finally { release.resolve(); await session.close(); }
});

test("a service scope rejection cannot release the materialized input", async () => {
  const { session, trace, setSync } = await fixture();
  setSync(async () => { throw Object.assign(new Error("Controlled scope rejection"), { code: "SOURCE_IDENTITY_MISMATCH" }); });
  try {
    await session.turn("Use $root@notion").then(value => ({ value }), error => ({ error }));
    expect(trace).toEqual(["missing-current-schema", "management", "service-sync"]);
    expect(session.selected()?.scopes.size ?? 0).toBe(0);
  } finally { await session.close(); }
});

test("an explicit metadata query leaves service synchronization owned by the accepted turn", async () => {
  const { session, trace, setSync } = await fixture();
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  let refreshes = 0;
  setSync(async () => { if (++refreshes === 1) { entered.resolve(); await release.promise; } });
  try {
    const pending = session.turn("Use $root@notion");
    await entered.promise;
    await session.tool("notion_list").execute("newer-metadata", { refresh: true }, undefined, undefined, session.ctx);
    release.resolve();
    const result = await pending;
    expect(result.error).toBeUndefined();
    expect(result.provider).toBe(true);
    expect(trace.filter(value => value === "management")).toHaveLength(1);
    expect(trace.filter(value => value === "service-sync")).toHaveLength(1);
    expect(trace.at(-1)).toBe("consume");
    expect(JSON.stringify(result.payload)).toContain("Complete root instructions A.");
    expect(JSON.stringify(result.payload)).toContain("Complete required instructions A.");
  } finally { release.resolve(); await session.close(); }
});


/** Drive the real production timers and monotonic clock without waiting minutes.
 * SDK/session boundaries remain the same as the other tests in this file. */
function preparationClock() {
  let now = 0;
  const nativeTimeout = globalThis.setTimeout, nativeClear = globalThis.clearTimeout;
  const timers = new Map<ReturnType<typeof setTimeout>, { at: number; run(): void }>();
  const firstTimer = Promise.withResolvers<void>();
  const clock = spyOn(performance, "now").mockImplementation(() => now);
  const timeout = spyOn(globalThis, "setTimeout").mockImplementation((callback, delay, ...args) => {
    if (delay === undefined || delay < 1_000) return nativeTimeout(callback, delay, ...args);
    const timer = nativeTimeout(() => {}, 2_147_483_647); timer.unref();
    timers.set(timer, { at: now + delay, run: () => callback(...args) });
    firstTimer.resolve();
    return timer;
  });
  const clear = spyOn(globalThis, "clearTimeout").mockImplementation(handle => {
    for (const timer of timers.keys()) if (timer === handle) timers.delete(timer);
    nativeClear(handle);
  });
  return {
    armed: firstTimer.promise,
    advance(ms: number) {
      const target = now + ms;
      for (;;) {
        const next = [...timers].filter(([, timer]) => timer.at <= target).sort((a, b) => a[1].at - b[1].at)[0];
        if (!next) break;
        now = next[1].at; timers.delete(next[0]); nativeClear(next[0]); next[1].run();
      }
      now = target;
    },
    jump(ms: number) { now += ms; },
    elapsed: () => now,
    restore() { for (const timer of timers.keys()) nativeClear(timer); clear.mockRestore(); timeout.mockRestore(); clock.mockRestore(); },
  };
}

test("authorized slow management and service synchronization and body checks share the preparation episode", async () => {
  const { session, trace, setManagement, setSync, setConsume } = await fixture();
  const clock = preparationClock();
  setManagement(async () => { clock.advance(53_000); });
  setSync(async () => { clock.advance(8_000); });
  setConsume(async () => { clock.advance(5_000); });
  try {
    const result = await session.turn("Use $root@notion");
    expect(clock.elapsed()).toBe(66_000);
    expect(result.error).toBeUndefined(); expect(result.provider).toBe(true);
    expect(trace.slice(0, 4)).toEqual(["missing-current-schema", "management", "service-sync", "consume"]);
    expect(JSON.stringify(result.payload)).toContain("Complete root instructions A.");
    expect(JSON.stringify(result.payload)).toContain("Complete required instructions A.");
  } finally { clock.restore(); await session.close(); }
});

test("same-session Stop cannot append a late management receipt after the context wait ends", async () => {
  const { session, trace, setManagement } = await fixture();
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  setManagement(async () => { entered.resolve(); await release.promise; });
  let pending: ReturnType<typeof session.turn> | undefined;
  try {
    pending = session.turn("Use $root@notion");
    await entered.promise; session.ctx.abort?.();
    const result = await pending;
    expect(result.provider).toBe(false);
    const before = structuredClone(session.branch);
    release.resolve(); await new Promise(resolve => setTimeout(resolve, 0));
    expect(trace).toEqual(["missing-current-schema", "management"]);
    expect(session.branch).toEqual(before);
    expect(session.branch.filter(entry => entry.type === "custom" && entry.customType === "context-broker-materialization")).toEqual([]);
    expect(session.selected()?.scopes.size ?? 0).toBe(0);
  } finally { release.resolve(); await pending; await session.close(); }
});


test.each(["management", "service-sync", "consume"] as const)("a stalled %s producer cannot outlive its cumulative context budget", async phase => {
  const { session, trace, setManagement, setSync, setConsume } = await fixture();
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const clock = preparationClock();
  const hold = async () => { entered.resolve(); await release.promise; };
  setManagement(phase === "management" ? hold : async () => { clock.advance(53_000); });
  if (phase === "service-sync") setSync(hold);
  if (phase === "consume") setConsume(hold);
  let pending: ReturnType<typeof session.turn> | undefined;
  try {
    pending = session.turn("Use $root@notion");
    await entered.promise;
    clock.advance(phase === "management" ? 600_001 : 180_001);
    const result = await pending;
    expect(result.aborted).toBe(false);
    expect(JSON.stringify(result.payload)).toContain("SOURCE_PREPARATION_TIMEOUT");
    expect(JSON.stringify(result.payload)).not.toContain("Complete root instructions A.");
    expect(JSON.stringify(result.payload)).not.toContain("Complete required instructions A.");
    expect(session.selected()?.scopes.size ?? 0).toBe(0);
    const before = structuredClone(session.branch);
    release.resolve(); await new Promise(resolve => setTimeout(resolve, 0));
    expect(session.branch).toEqual(before);
    expect(trace.filter(value => value === "management")).toHaveLength(1);
  } finally { release.resolve(); await pending; clock.restore(); await session.close(); }
});

test("directed discovery and service synchronization share the materialization episode instead of exhausting ordinary reads", async () => {
  const { session, trace, setManagement, setSync } = await fixture();
  const clock = preparationClock(), discover = session.f.state.sourceMembers;
  session.f.state.sourceMembers = async input => { clock.advance(30_000); return discover(input); };
  setManagement(async () => { clock.advance(53_000); });
  setSync(async () => { clock.advance(31_000); });
  try {
    const result = await session.turn("Use $root@notion");
    expect(clock.elapsed()).toBe(114_000);
    expect(result.error).toBeUndefined(); expect(result.provider).toBe(true);
    expect(trace).toEqual(["missing-current-schema", "management", "service-sync", "consume"]);
    expect(JSON.stringify(result.payload)).toContain("Complete root instructions A.");
    expect(JSON.stringify(result.payload)).toContain("Complete required instructions A.");
  } finally { clock.restore(); await session.close(); }
});

test("multiple explicit roots share one management allowance and cannot dispatch a root after it expires", async () => {
  const { session, trace, setManagement } = await fixture(["root", "second", "independent"]);
  const clock = preparationClock(), targets: string[] = [];
  setManagement(async request => { targets.push(request.target.expected_skill_id); clock.advance(targets.length === 1 ? 350_000 : 250_001); });
  try {
    const result = await session.turn("Use $root@notion $second@notion $independent@notion");
    expect(clock.elapsed()).toBe(600_001);
    expect(targets).toEqual(["entry", "second"]);
    expect(trace.filter(value => value === "management")).toHaveLength(2);
    expect(JSON.stringify(result.payload)).toContain("SOURCE_PREPARATION_TIMEOUT");
    expect(JSON.stringify(result.payload)).not.toContain("Complete root instructions A.");
    expect(session.selected()?.scopes.size ?? 0).toBe(0);
  } finally { clock.restore(); await session.close(); }
});

for (const phase of ["management", "service-sync", "consume"] as const)
test.each(["Stop", "session switch"] as const)("%s during " + phase + " prevents any late session or body publication", async mode => {
  const { session, setManagement, setSync, setConsume } = await fixture();
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const hold = async () => { entered.resolve(); await release.promise; };
  if (phase === "management") setManagement(hold);
  if (phase === "service-sync") setSync(hold);
  if (phase === "consume") setConsume(hold);
  let pending: ReturnType<typeof session.turn> | undefined;
  try {
    pending = session.turn("Use $root@notion"); await entered.promise;
    if (mode === "Stop") session.ctx.abort?.();
    else { await session.emit("session_before_switch", { reason: "new" }); session.ctx.sessionManager!.getSessionId = () => "new-session"; }
    const result = await pending;
    expect(JSON.stringify(result.payload)).not.toContain("Complete root instructions A.");
    expect(JSON.stringify(result.payload)).not.toContain("Complete required instructions A.");
    const before = structuredClone(session.branch);
    release.resolve(); await new Promise(resolve => setTimeout(resolve, 0));
    expect(session.branch).toEqual(before);
    expect(session.selected()?.scopes.size ?? 0).toBe(0);
  } finally { release.resolve(); await pending; await session.close(); }
});

test("fresh explicit discovery and normal graph consumption share the same preparation episode", async () => {
  const { session, trace, candidate, scope, setManagement } = await fixture();
  session.f.state.sourceMembers = async () => ({ version: 1, library_id: session.f.source.library, scope, coverage: "complete",
    candidates: [{ ...candidate, name: "fresh-member", alias: "fresh-member", record: undefined }], failures: [], effects: { remote_writes: "none" } });
  const clock = preparationClock();
  setManagement(async () => { clock.advance(65_000); });
  try {
    const result = await session.turn("Use $fresh-member@notion");
    expect(trace.slice(0, 3)).toEqual(["management", "service-sync", "consume"]);
    expect(result.error).toBeUndefined(); expect(result.provider).toBe(true);
    expect(JSON.stringify(result.payload)).toContain("Complete root instructions A.");
    expect(JSON.stringify(result.payload)).toContain("Complete required instructions A.");
  } finally { clock.restore(); await session.close(); }
});

test("expired read time cannot enter Source preparation when the timer callback has not run", async () => {
  const clock = preparationClock(), parent = new AbortController(); let dispatched = 0;
  try {
    await expect(withContextPreparationDeadline(parent.signal, async (_signal, budget) => {
      clock.jump(60_001);
      return budget.withSourcePreparation(async preparation => { preparation.begin(); dispatched++; return "unexpected"; });
    })).rejects.toMatchObject({ code: "SOURCE_PREPARATION_TIMEOUT" });
    expect(dispatched).toBe(0); expect(parent.signal.aborted).toBe(false);
  } finally { clock.restore(); }
});

test("an expired manager response still reaches fact invalidation while the context reports timeout", async () => {
  const clock = preparationClock(), parent = new AbortController(), received = Promise.withResolvers<void>();
  const receipts: string[] = [];
  try {
    await expect(withContextPreparationDeadline(parent.signal, async (signal, budget) => budget.withSourcePreparation(async preparation => {
      preparation.begin();
      const receipt = await preparation.withManagement(async () => {
        clock.jump(600_001); return "durable-receipt";
      });
      receipts.push(receipt); expect(signal.aborted).toBe(true); received.resolve();
    }))).rejects.toMatchObject({ code: "SOURCE_PREPARATION_TIMEOUT" });
    await received.promise;
    expect(receipts).toEqual(["durable-receipt"]); expect(parent.signal.aborted).toBe(false);
  } finally { clock.restore(); }
});

test("context completion checks elapsed time before accepting a producer ahead of its overdue timer", async () => {
  const clock = preparationClock();
  try {
    await expect(withContextPreparationDeadline(new AbortController().signal, async () => {
      clock.jump(60_001); return "overdue-content";
    })).rejects.toMatchObject({ code: "SOURCE_PREPARATION_TIMEOUT" });
  } finally { clock.restore(); }
});

test("a completed context closes preparation capability without aborting its successful read signal", async () => {
  let dispatched = 0;
  const { signal, budget } = await withContextPreparationDeadline(new AbortController().signal, async (signal, budget) => ({ signal, budget }));
  expect(signal.aborted).toBe(false);
  await expect(budget.withSourcePreparation(async preparation => { preparation.begin(); dispatched++; })).rejects.toMatchObject({ code: "SOURCE_ACTIVATION_CANCELLED" });
  expect(dispatched).toBe(0);
});

test("nested preparation scopes cannot dispatch or renew a context allowance", async () => {
  let dispatched = 0;
  await withContextPreparationDeadline(new AbortController().signal, async (_signal, budget) => {
    await budget.withSourcePreparation(async preparation => {
      preparation.begin();
      await expect(budget.withSourcePreparation(async preparation => { preparation.begin(); dispatched++; })).rejects.toMatchObject({ code: "SOURCE_ACTIVATION_CANCELLED" });
    });
  });
  expect(dispatched).toBe(0);
});


test("native root Requires repair carries the accepted preparation scope through dependency management", async () => {
  const { session, trace, root, required, candidate, scope, setManagement } = await fixture(["required"]);
  if (root.locator.type !== "shared_skill" || required.locator.type !== "shared_skill") throw new Error("Expected physical Skills");
  const authorization = { skill_id: root.locator.skill_id, page_id: root.locator.page_id, requires_digest: "e".repeat(64) };
  const dependency = { ...candidate, name: "required", alias: "required", expected_skill_id: required.locator.skill_id,
    member_key: "skills/required", record: required };
  session.f.state.sourceMembers = async input => ({ version: 1, library_id: session.f.source.library, scope, coverage: "complete",
    ...(input.requires_of ? { root, authorization_root: authorization } : {}), candidates: input.requires_of ? [dependency] : [],
    failures: [], effects: { remote_writes: "none" } });
  const clock = preparationClock();
  setManagement(async request => { expect(request.authorization_root).toEqual(authorization); clock.advance(65_000); });
  try {
    const result = await session.turn("Use $root@notion");
    expect(trace.slice(0, 4)).toEqual(["missing-current-schema", "management", "service-sync", "consume"]);
    expect(result.error).toBeUndefined(); expect(result.provider).toBe(true);
    expect(JSON.stringify(result.payload)).toContain("Complete root instructions A.");
    expect(JSON.stringify(result.payload)).toContain("Complete required instructions A.");
  } finally { clock.restore(); await session.close(); }
});


test("cold literal materialization keeps discovery, service synchronization and final consume in one bounded preparation", async () => {
  const listed = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const { session, trace, setManagement, setSync, setConsume } = await fixture(["root"], {
    warmCatalog: false,
    beforeStart(f) {
      const list = f.state.list.bind(f.state);
      let first = true;
      f.state.list = async options => {
        if (first) { first = false; listed.resolve(); await release.promise; }
        return list(options);
      };
    },
  });
  const clock = preparationClock(), consume = session.f.state.consume, discover = session.f.state.sourceMembers;
  let cold = true;
  session.f.state.consume = async (input, options) => {
    if (cold) { cold = false; clock.advance(13_309); }
    return consume(input, options);
  };
  session.f.state.sourceMembers = async input => { trace.push("source-discovery"); clock.advance(14_000); return discover(input); };
  setManagement(async () => { clock.advance(53_000); });
  setSync(async () => { clock.advance(36_000); });
  setConsume(async () => { clock.advance(15_000); });
  let pending: ReturnType<typeof session.turn> | undefined;
  try {
    expect(session.f.calls.some(call => call.operation === "consume")).toBe(false);
    pending = session.turn("Use $root@notion", [], undefined, undefined, [], { status: 200 });
    await listed.promise; await clock.armed;
    clock.advance(36_039); release.resolve();
    const result = await pending;
    expect(result.error).toBeUndefined(); expect(result.provider).toBe(true);
    expect(trace).toEqual(["missing-current-schema", "source-discovery", "management", "service-sync", "consume"]);
    expect(clock.elapsed()).toBe(167_348);
    expect(JSON.stringify(result.payload)).toContain("Complete root instructions A.");
    expect(JSON.stringify(result.payload)).toContain("Complete required instructions A.");
    expect(session.selected()?.scopes.size).toBe(1);
  } finally { release.resolve(); await pending; clock.restore(); await session.close(); }
});


test.each(["discovery", "management", "service-sync", "consume"] as const)("an overdue %s response cannot publish before its timer callback runs", async phase => {
  const { session, trace, setManagement, setSync, setConsume } = await fixture();
  const clock = preparationClock(), discover = session.f.state.sourceMembers;
  session.f.state.sourceMembers = async input => {
    if (phase === "discovery") clock.jump(180_001);
    else if (phase === "service-sync" || phase === "consume") clock.advance(100_000);
    return discover(input);
  };
  setManagement(async () => { if (phase === "management") clock.jump(600_001); else if (phase !== "discovery") clock.advance(100_000); });
  if (phase === "service-sync") setSync(async () => { clock.jump(180_001); });
  if (phase === "consume") setConsume(async () => { clock.jump(180_001); });
  try {
    const result = await session.turn("Use $root@notion");
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(JSON.stringify(result.payload)).toContain("SOURCE_PREPARATION_TIMEOUT");
    expect(JSON.stringify(result.payload)).not.toContain("Complete root instructions A.");
    expect(JSON.stringify(result.payload)).not.toContain("Complete required instructions A.");
    expect(session.selected()?.scopes.size ?? 0).toBe(0);
    expect(trace.includes("management")).toBe(phase !== "discovery");
    expect(trace.includes("service-sync")).toBe(phase === "service-sync" || phase === "consume");
    expect(trace.includes("consume")).toBe(phase === "consume");
    if (phase === "management") expect(session.branch.filter(entry => entry.customType === "context-broker-materialization")).toEqual([]);
  } finally { clock.restore(); await session.close(); }
});

test.each(["Stop", "session switch"] as const)("%s during directed discovery cannot dispatch a late manager", async mode => {
  const { session, trace } = await fixture();
  const discover = session.f.state.sourceMembers, entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  session.f.state.sourceMembers = async input => { entered.resolve(); await release.promise; return discover(input); };
  let pending: ReturnType<typeof session.turn> | undefined;
  try {
    pending = session.turn("Use $root@notion"); await entered.promise;
    if (mode === "Stop") session.ctx.abort?.();
    else { await session.emit("session_before_switch", { reason: "new" }); session.ctx.sessionManager!.getSessionId = () => "new-session"; }
    const result = await pending, before = structuredClone(session.branch);
    release.resolve(); await new Promise(resolve => setTimeout(resolve, 0));
    expect(trace).toEqual(["missing-current-schema"]);
    expect(session.branch).toEqual(before);
    expect(JSON.stringify(result.payload)).not.toContain("Complete root instructions A.");
    expect(session.selected()?.scopes.size ?? 0).toBe(0);
  } finally { release.resolve(); await pending; await session.close(); }
});

test.each(["unmatched", "blocked", "failed"] as const)("%s Source preparation returns the remaining read allowance to later ordinary work", async outcome => {
  const clock = preparationClock(), parent = new AbortController();
  try {
    await expect(withContextPreparationDeadline(parent.signal, async (signal, budget) => {
      clock.advance(59_000);
      try {
        await budget.withSourcePreparation(async preparation => {
          preparation.begin(); clock.advance(30_000);
          if (outcome === "failed") throw new Error("Discovery failed");
          return outcome;
        });
      } catch (error) { if (outcome !== "failed") throw error; }
      expect(signal.aborted).toBe(false);
      clock.advance(1_001);
    })).rejects.toMatchObject({ code: "SOURCE_PREPARATION_TIMEOUT" });
    expect(parent.signal.aborted).toBe(false);
  } finally { clock.restore(); }
});

test("queued preparation scopes and repeated begin calls share one cumulative finalization allowance", async () => {
  const clock = preparationClock(); let entered = 0;
  try {
    await expect(withContextPreparationDeadline(new AbortController().signal, async (_signal, budget) => {
      await budget.withSourcePreparation(async preparation => { entered++; preparation.begin(); clock.advance(100_000); });
      await budget.withSourcePreparation(async preparation => {
        entered++; preparation.begin(); clock.advance(40_000); preparation.begin(); clock.advance(40_001);
      });
      await budget.withSourcePreparation(async preparation => { preparation.begin(); entered++; });
    })).rejects.toMatchObject({ code: "SOURCE_PREPARATION_TIMEOUT" });
    expect(entered).toBe(2);
  } finally { clock.restore(); }
});

test("a returned scope cannot begin or expire the next input through a late checkpoint", async () => {
  const clock = preparationClock(); let previous: SourcePreparationScope | undefined;
  try {
    await expect(withContextPreparationDeadline(new AbortController().signal, async (signal, budget) => {
      await budget.withSourcePreparation(async preparation => { previous = preparation; preparation.begin(); });
      if (!previous) throw new Error("Expected a completed preparation scope");
      expect(() => previous!.begin()).toThrow("Skill preparation cancelled");
      await expect(previous.withDiscovery(async () => { throw new Error("Returned scope dispatched"); }))
        .rejects.toMatchObject({ code: "SOURCE_ACTIVATION_CANCELLED" });
      await expect(previous.withManagement(async () => { throw new Error("Returned scope dispatched"); }))
        .rejects.toMatchObject({ code: "SOURCE_ACTIVATION_CANCELLED" });
      await budget.withSourcePreparation(async preparation => {
        preparation.begin(); clock.jump(180_001);
        previous!.checkpoint();
        expect(signal.aborted).toBe(false);
        preparation.checkpoint();
        expect(signal.aborted).toBe(true);
      });
    })).rejects.toMatchObject({ code: "SOURCE_PREPARATION_TIMEOUT" });
  } finally { clock.restore(); }
});

test("overlapping preparation scopes reject before their producer runs", async () => {
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>(); let overlap = 0;
  await withContextPreparationDeadline(new AbortController().signal, async (_signal, budget) => {
    const pending = budget.withSourcePreparation(async preparation => { preparation.begin(); entered.resolve(); await release.promise; });
    try {
      await entered.promise;
      await expect(budget.withSourcePreparation(async preparation => { preparation.begin(); overlap++; }))
        .rejects.toMatchObject({ code: "SOURCE_ACTIVATION_CANCELLED" });
    } finally { release.resolve(); await pending; }
  });
  expect(overlap).toBe(0);
});

test("an already-ready member discovered from a literal miss still completes its preparation without a manager", async () => {
  const { session, trace, candidate, scope } = await fixture();
  const clock = preparationClock();
  session.f.state.sourceMembers = async () => {
    clock.advance(30_000);
    return { version: 1, library_id: session.f.source.library, scope, coverage: "complete", failures: [], effects: { remote_writes: "none" },
      candidates: [{ ...candidate, name: "fresh-member", alias: "fresh-member", readiness: "ready" }] };
  };
  session.f.state.consume = async input => { clock.advance(35_000); return session.ready(input); };
  try {
    const result = await session.turn("Use $fresh-member@notion");
    expect(clock.elapsed()).toBe(65_000);
    expect(result.error).toBeUndefined(); expect(result.provider).toBe(true);
    expect(trace).toEqual([]);
    expect(JSON.stringify(result.payload)).toContain("Complete root instructions A.");
    expect(JSON.stringify(result.payload)).toContain("Complete required instructions A.");
  } finally { clock.restore(); await session.close(); }
});


test("a 121s discovery and 163s management both finish before complete body publication", async () => {
  const { session, trace, candidate, scope, setManagement } = await fixture();
  const clock = preparationClock();
  // F03 observed 120833ms discovery and 163076ms management; use whole-second approximations.
  session.f.state.sourceMembers = async () => {
    trace.push("source-discovery"); clock.advance(121_000);
    return { version: 1, library_id: session.f.source.library, scope, coverage: "complete", failures: [], effects: { remote_writes: "none" },
      candidates: [{ ...candidate, name: "fresh-member", alias: "fresh-member", record: undefined }] };
  };
  setManagement(async () => { clock.advance(163_000); });
  try {
    const result = await session.turn("Use $fresh-member@notion", [], undefined, undefined, [], { status: 200 });
    await new Promise(resolve => setTimeout(resolve, 0));
    const payload = JSON.stringify(result.payload);
    console.log("source-preparation-121-163-observation", JSON.stringify({
      elapsed_ms: clock.elapsed(), trace, management_count: trace.filter(value => value === "management").length,
      ready_consume_count: trace.filter(value => value === "consume").length,
      sdk_consume_count: session.f.calls.filter(call => call.operation === "consume").length,
      timeout: payload.includes("SOURCE_PREPARATION_TIMEOUT"),
      root_body: payload.includes("Complete root instructions A."),
      required_body: payload.includes("Complete required instructions A."),
      selected_scopes: session.selected()?.scopes.size ?? 0,
    }));
    expect(clock.elapsed()).toBe(284_000);
    expect(trace.filter(value => value === "management")).toHaveLength(1);
    expect(payload).not.toContain("SOURCE_PREPARATION_TIMEOUT");
    expect(result.error).toBeUndefined(); expect(result.provider).toBe(true);
    expect(trace).toEqual(["source-discovery", "management", "service-sync", "consume"]);
    expect(payload).toContain("Complete root instructions A.");
    expect(payload).toContain("Complete required instructions A.");
    expect(session.selected()?.scopes.size).toBe(1);
  } finally { clock.restore(); await session.close(); }
});

test("management resumes the remaining finalization allowance without replenishing it", async () => {
  const clock = preparationClock();
  try {
    await expect(withContextPreparationDeadline(new AbortController().signal, async (signal, budget) =>
      budget.withSourcePreparation(async preparation => {
        preparation.begin(); clock.advance(100_000);
        await preparation.withManagement(async () => { clock.advance(163_000); });
        expect(signal.aborted).toBe(false);
        clock.advance(80_001);
      }))).rejects.toMatchObject({ code: "SOURCE_PREPARATION_TIMEOUT" });
    expect(clock.elapsed()).toBe(343_001);
  } finally { clock.restore(); }
});

test("queued inputs and repeated begin calls share one cumulative management allowance", async () => {
  const clock = preparationClock(); let entered = 0;
  try {
    await expect(withContextPreparationDeadline(new AbortController().signal, async (_signal, budget) => {
      await budget.withSourcePreparation(async preparation => {
        entered++; preparation.begin();
        await preparation.withManagement(async () => {
          clock.advance(300_000); preparation.begin(); clock.advance(50_000);
        });
      });
      await budget.withSourcePreparation(async preparation => {
        entered++; preparation.begin();
        await preparation.withManagement(async () => { clock.advance(250_001); });
      });
      await budget.withSourcePreparation(async preparation => { preparation.begin(); entered++; });
    })).rejects.toMatchObject({ code: "SOURCE_PREPARATION_TIMEOUT" });
    expect(entered).toBe(2); expect(clock.elapsed()).toBe(600_001);
  } finally { clock.restore(); }
});

test("management requires the current Source scope and rejects nested or overlapping producers", async () => {
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>(); let dispatched = 0;
  await withContextPreparationDeadline(new AbortController().signal, async (_signal, budget) =>
    budget.withSourcePreparation(async preparation => {
      const forbidden = async () => { dispatched++; };
      await expect(preparation.withManagement(forbidden)).rejects.toMatchObject({ code: "SOURCE_ACTIVATION_CANCELLED" });
      preparation.begin();
      const pending = preparation.withManagement(async () => {
        await expect(preparation.withManagement(forbidden)).rejects.toMatchObject({ code: "SOURCE_ACTIVATION_CANCELLED" });
        entered.resolve(); await release.promise;
      });
      try {
        await entered.promise;
        await expect(preparation.withManagement(forbidden)).rejects.toMatchObject({ code: "SOURCE_ACTIVATION_CANCELLED" });
      } finally { release.resolve(); await pending; }
    }));
  expect(dispatched).toBe(0);
});

test("a late management finally keeps its receipt without charging the next input's scope", async () => {
  const clock = preparationClock(), release = Promise.withResolvers<void>();
  let pending: Promise<string> | undefined;
  try {
    await expect(withContextPreparationDeadline(new AbortController().signal, async (signal, budget) => {
      await budget.withSourcePreparation(async preparation => {
        preparation.begin();
        pending = preparation.withManagement(async () => { await release.promise; return "durable-receipt"; });
      });
      await budget.withSourcePreparation(async preparation => {
        preparation.begin(); clock.jump(180_001);
        release.resolve();
        expect(await pending).toBe("durable-receipt");
        expect(signal.aborted).toBe(false);
        preparation.checkpoint();
        expect(signal.aborted).toBe(true);
      });
    })).rejects.toMatchObject({ code: "SOURCE_PREPARATION_TIMEOUT" });
  } finally { release.resolve(); await pending; clock.restore(); }
});


test("125s discovery leaves service synchronization and consume time for root and Requires", async () => {
  const { session, trace, candidate, scope, setManagement, setSync, setConsume } = await fixture();
  const clock = preparationClock();
  session.f.state.sourceMembers = async () => {
    trace.push("source-discovery"); clock.advance(125_000);
    return { version: 1, library_id: session.f.source.library, scope, coverage: "complete", failures: [], effects: { remote_writes: "none" },
      candidates: [{ ...candidate, name: "fresh-member", alias: "fresh-member", record: undefined }] };
  };
  setManagement(async () => { clock.advance(163_000); });
  setSync(async () => { clock.advance(36_000); });
  setConsume(async () => { clock.advance(30_000); });
  try {
    const result = await session.turn("Use $fresh-member@notion", [], undefined, undefined, [], { status: 200 });
    await new Promise(resolve => setTimeout(resolve, 0));
    const payload = JSON.stringify(result.payload);
    console.log("source-finalization-125-36-30-observation", JSON.stringify({
      elapsed_ms: clock.elapsed(), trace, timeout: payload.includes("SOURCE_PREPARATION_TIMEOUT"),
      root_body: payload.includes("Complete root instructions A."),
      required_body: payload.includes("Complete required instructions A."),
      selected_scopes: session.selected()?.scopes.size ?? 0,
    }));
    expect(clock.elapsed()).toBe(354_000);
    expect(trace).toEqual(["source-discovery", "management", "service-sync", "consume"]);
    expect(payload).not.toContain("SOURCE_PREPARATION_TIMEOUT");
    expect(result.error).toBeUndefined(); expect(result.provider).toBe(true);
    expect(payload).toContain("Complete root instructions A.");
    expect(payload).toContain("Complete required instructions A.");
    expect(session.selected()?.scopes.size).toBe(1);
  } finally { clock.restore(); await session.close(); }
});


test("metadata discovery across queued inputs and repeated begin shares one 180s balance", async () => {
  const clock = preparationClock(); let entered = 0;
  try {
    await expect(withContextPreparationDeadline(new AbortController().signal, async (_signal, budget) => {
      await budget.withSourcePreparation(async preparation => {
        preparation.begin(); entered++;
        await preparation.withDiscovery(async () => { clock.advance(100_000); });
        clock.advance(20_000);
      });
      await budget.withSourcePreparation(async preparation => {
        preparation.begin(); entered++;
        await preparation.withDiscovery(async () => {
          clock.advance(40_000); preparation.begin(); clock.advance(40_001);
        });
      });
      await budget.withSourcePreparation(async preparation => { preparation.begin(); entered++; });
    })).rejects.toMatchObject({ code: "SOURCE_PREPARATION_TIMEOUT" });
    expect(entered).toBe(2); expect(clock.elapsed()).toBe(200_001);
  } finally { clock.restore(); }
});

test("finalization shares its 180s balance across discovery and management transitions", async () => {
  const clock = preparationClock();
  try {
    await expect(withContextPreparationDeadline(new AbortController().signal, async (signal, budget) =>
      budget.withSourcePreparation(async preparation => {
        preparation.begin(); clock.advance(120_000);
        await preparation.withDiscovery(async () => { clock.advance(170_000); });
        await preparation.withManagement(async () => { clock.advance(100_000); });
        expect(signal.aborted).toBe(false);
        preparation.begin(); clock.advance(60_001);
      }))).rejects.toMatchObject({ code: "SOURCE_PREPARATION_TIMEOUT" });
    expect(clock.elapsed()).toBe(450_001);
  } finally { clock.restore(); }
});

test("four phase maxima cannot extend the independent 840s wall", async () => {
  const clock = preparationClock();
  try {
    await expect(withContextPreparationDeadline(new AbortController().signal, async (signal, budget) => {
      clock.advance(59_000);
      await budget.withSourcePreparation(async preparation => {
        preparation.begin();
        await preparation.withDiscovery(async () => { clock.advance(179_000); });
        await preparation.withManagement(async () => { clock.advance(500_000); });
        expect(signal.aborted).toBe(false);
        // Every individual bucket is below its limit; only the wall expires.
        clock.advance(102_001);
      });
    })).rejects.toMatchObject({ code: "SOURCE_PREPARATION_TIMEOUT" });
    expect(clock.elapsed()).toBe(840_001);
  } finally { clock.restore(); }
});

test("a wall-expired manager retains its known receipt before publication is refused", async () => {
  const clock = preparationClock(), settled = Promise.withResolvers<void>();
  const receipts: string[] = [];
  try {
    await expect(withContextPreparationDeadline(new AbortController().signal, async (signal, budget) => {
      clock.advance(59_000);
      await budget.withSourcePreparation(async preparation => {
        preparation.begin();
        await preparation.withDiscovery(async () => { clock.advance(179_000); });
        clock.advance(3_000);
        const receipt = await preparation.withManagement(async () => { clock.jump(599_001); return "durable-receipt"; });
        receipts.push(receipt); expect(signal.aborted).toBe(true); settled.resolve();
      });
    })).rejects.toMatchObject({ code: "SOURCE_PREPARATION_TIMEOUT" });
    await settled.promise;
    expect(receipts).toEqual(["durable-receipt"]); expect(clock.elapsed()).toBe(840_001);
  } finally { clock.restore(); }
});

test("a failed discovery returns to finalization without replenishing discovery", async () => {
  const clock = preparationClock();
  try {
    await expect(withContextPreparationDeadline(new AbortController().signal, async (signal, budget) =>
      budget.withSourcePreparation(async preparation => {
        preparation.begin();
        await expect(preparation.withDiscovery(async () => { clock.advance(100_000); throw new Error("directory failed"); })).rejects.toThrow("directory failed");
        clock.advance(100_000); expect(signal.aborted).toBe(false);
        await preparation.withDiscovery(async () => { clock.jump(80_001); });
        expect(signal.aborted).toBe(true);
      }))).rejects.toMatchObject({ code: "SOURCE_PREPARATION_TIMEOUT" });
    expect(clock.elapsed()).toBe(280_001);
  } finally { clock.restore(); }
});

test("discovery requires the accepted Source scope and cannot overlap either phase", async () => {
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>(); let dispatched = 0;
  await withContextPreparationDeadline(new AbortController().signal, async (_signal, budget) =>
    budget.withSourcePreparation(async preparation => {
      const forbidden = async () => { dispatched++; };
      await expect(preparation.withDiscovery(forbidden)).rejects.toMatchObject({ code: "SOURCE_ACTIVATION_CANCELLED" });
      preparation.begin();
      const pending = preparation.withDiscovery(async () => {
        await expect(preparation.withDiscovery(forbidden)).rejects.toMatchObject({ code: "SOURCE_ACTIVATION_CANCELLED" });
        await expect(preparation.withManagement(forbidden)).rejects.toMatchObject({ code: "SOURCE_ACTIVATION_CANCELLED" });
        entered.resolve(); await release.promise;
      });
      try {
        await entered.promise;
        await expect(preparation.withDiscovery(forbidden)).rejects.toMatchObject({ code: "SOURCE_ACTIVATION_CANCELLED" });
        await expect(preparation.withManagement(forbidden)).rejects.toMatchObject({ code: "SOURCE_ACTIVATION_CANCELLED" });
      } finally { release.resolve(); await pending; }
      await preparation.withManagement(async () => {
        await expect(preparation.withDiscovery(forbidden)).rejects.toMatchObject({ code: "SOURCE_ACTIVATION_CANCELLED" });
      });
    }));
  expect(dispatched).toBe(0);
});

test("a late discovery finally cannot charge or reopen the next input", async () => {
  const clock = preparationClock(), release = Promise.withResolvers<void>();
  let pending: Promise<string> | undefined;
  try {
    await expect(withContextPreparationDeadline(new AbortController().signal, async (signal, budget) => {
      await budget.withSourcePreparation(async preparation => {
        preparation.begin();
        pending = preparation.withDiscovery(async () => { await release.promise; return "late-directory"; });
      });
      await budget.withSourcePreparation(async preparation => {
        preparation.begin(); clock.jump(180_001);
        release.resolve(); expect(await pending).toBe("late-directory");
        expect(signal.aborted).toBe(false);
        preparation.checkpoint(); expect(signal.aborted).toBe(true);
      });
    })).rejects.toMatchObject({ code: "SOURCE_PREPARATION_TIMEOUT" });
  } finally { release.resolve(); await pending; clock.restore(); }
});

test("multiple explicit roots reuse the remaining discovery balance before dispatch", async () => {
  const { session, trace, setManagement } = await fixture(["root", "second"]);
  const clock = preparationClock(), discover = session.f.state.sourceMembers, targets: string[] = [];
  session.f.state.sourceMembers = async input => { clock.advance(100_000); return discover(input); };
  setManagement(async request => { targets.push(request.target.expected_skill_id); });
  try {
    const result = await session.turn("Use $root@notion $second@notion");
    const payload = JSON.stringify(result.payload);
    expect(targets).toEqual(["entry"]);
    expect(trace.filter(value => value === "management")).toHaveLength(1);
    expect(payload).toContain("SOURCE_PREPARATION_TIMEOUT");
    expect(payload).not.toContain("Complete root instructions A.");
    expect(payload).not.toContain("Complete required instructions A.");
    expect(session.selected()?.scopes.size ?? 0).toBe(0);
  } finally { clock.restore(); await session.close(); }
});

test("native root lookup and Requires discovery share the same cumulative balance", async () => {
  const { session, trace, root, required, candidate, scope } = await fixture(["required"]);
  if (root.locator.type !== "shared_skill" || required.locator.type !== "shared_skill") throw new Error("Expected physical Skills");
  const authorization = { skill_id: root.locator.skill_id, page_id: root.locator.page_id, requires_digest: "e".repeat(64) };
  const dependency = { ...candidate, name: "required", alias: "required", expected_skill_id: required.locator.skill_id,
    member_key: "skills/required", record: required };
  const clock = preparationClock(); let discoveries = 0;
  session.f.state.sourceMembers = async input => {
    discoveries++; clock.advance(input.requires_of ? 80_001 : 100_000);
    return { version: 1, library_id: session.f.source.library, scope, coverage: "complete",
      ...(input.requires_of ? { root, authorization_root: authorization } : {}), candidates: input.requires_of ? [dependency] : [],
      failures: [], effects: { remote_writes: "none" } };
  };
  try {
    const result = await session.turn("Use $root@notion");
    const payload = JSON.stringify(result.payload);
    expect(discoveries).toBe(2); expect(trace).toEqual(["missing-current-schema"]);
    expect(payload).toContain("SOURCE_PREPARATION_TIMEOUT");
    expect(payload).not.toContain("Complete root instructions A.");
    expect(payload).not.toContain("Complete required instructions A.");
    expect(session.selected()?.scopes.size ?? 0).toBe(0);
  } finally { clock.restore(); await session.close(); }
});

test("pure already-ready roots retain the original 60s ordinary read limit", async () => {
  const session = await activeNotionSession(), clock = preparationClock(), consume = session.f.state.consume;
  session.f.state.consume = async (input, options) => { clock.advance(60_001); return consume(input, options); };
  try {
    const result = await session.turn("Use $root@notion");
    const payload = JSON.stringify(result.payload);
    expect(payload).toContain("SOURCE_PREPARATION_TIMEOUT");
    expect(payload).not.toContain("Complete root instructions A.");
    expect(session.f.calls.filter(call => call.operation === "source-members")).toHaveLength(0);
    expect(session.branch.filter(entry => entry.customType === "context-broker-materialization")).toHaveLength(0);
    expect(session.selected()?.scopes.size ?? 0).toBe(0);
  } finally { clock.restore(); await session.close(); }
});
