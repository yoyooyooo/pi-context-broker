import { nativeFileRef, nativeSkillId, withNativeSnapshot } from "../src/native-reference";
import { expect, spyOn, test } from "bun:test";
import { createHash } from "node:crypto";
import * as filesystem from "node:fs/promises";
import { mkdir, mkdtemp, readFile, readdir, realpath, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { adoptInstalledEntry, localArtifact, verifyInstalledFile } from "../src/installed-entry";
import { installHostSkills } from "../src/host-skills";
import { createPiHostAdapter } from "./fixtures/pi-host";
import { hasLoadedSkill } from "../src/index";
import { sessionSourceSnapshot, sourceMessageText } from "../src/session-source-snapshot";
import { parseNativeReference } from "../src/native-reference";
import type { AgentMessage, ContentRecord, ExtensionAPI, ExtensionContext, SkillRecord } from "../src/types";

const hash = (value: string | Uint8Array) => createHash("sha256").update(value).digest("hex");
const ensure = async (path: string) => { await mkdir(path, { recursive: true }); };

async function entry(nested = false, resourceHasFileId = true) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "broker-entry-boundary-")));
  const id = "skill://owner?library=e7b5437d-6cd8-51fd-9db5-a13084be814d", snapshot = "s_" + hash("entry snapshot"), scope = hash("entry scope");
  const main = nested ? "instructions/SKILL.md" : "SKILL.md", resource = "references/guide.md";
  const ref = id;
  const content: ContentRecord = {
    id, kind: "skill", name: "owner", alias: "owner", description: "Entry boundary", default_context: false, enabled: true,
    entrypoint: main, ref: nativeFileRef(ref, String(main)),
    locator: { type: "shared_skill", library_id: "e7b5437d-6cd8-51fd-9db5-a13084be814d", skill_id: "owner", page_id: "00000000-0000-4000-8000-000000000001",
      database_id: "00000000-0000-4000-8000-000000000010", data_source_id: "00000000-0000-4000-8000-000000000011" },
  };
  const bytes = new Map([[main, Buffer.from("---\nname: owner\n---\nExact main instructions.\n")], [resource, Buffer.from("Exact resource bytes.\n")]]);
  const files = [...bytes].map(([path, bytes]) => ({ path, bytes: bytes.length, sha256: hash(bytes),
    ref: nativeFileRef(ref, String(path), String(snapshot)) }));
  const metadata: SkillRecord = { ...content, sourceId: "notion", source: "notion", sourceScope: scope,
    path: join(root, "metadata", "SKILL.md"), aliases: [], normalizedAliases: [], normalizedName: "owner", normalizedDescription: "Entry boundary", autoloadEnabled: false };
  const selected: SkillRecord = { ...metadata, body: bytes.get(main)!.toString("utf8"), snapshotId: snapshot, versionId: hash("version"),
    preparationBinding: { record: content, scope, snapshot_id: snapshot, version_id: hash("version"), body_sha256: hash(bytes.get(main)!), ref: files[0]!.ref },
    fileBindings: [
      { path: main, file_id: "main", page_id: content.locator.type === "shared_skill" ? content.locator.page_id : "" },
      ...(resourceHasFileId ? [{ path: resource, file_id: "guide", page_id: "00000000-0000-4000-8000-000000000002" }] : []),
    ],
  };
  const directory = join(root, "core-store", "packages", snapshot);
  await mkdir(dirname(join(directory, main)), { recursive: true });
  await writeFile(join(directory, main), bytes.get(main)!);
  const local = { artifact_id: snapshot, directory, entry_path: join(directory, main) };
  const adopted = await adoptInstalledEntry(selected, local, files);
  return { root, main, resource, metadata, selected: adopted, bytes, files, local };
}

// This controls the external core producer in host-only tests. It has no cache,
// publication or retry algorithm; production Broker never receives a writer.
async function installFixtureResource(record: SkillRecord, path: string, _ensure: typeof ensure,
  produce: (file: { path: string; bytes: number; sha256: string; ref: string }, output: string) => Promise<void>, signal?: AbortSignal) {
  const file = record.entryManifest?.files.find(file => file.path === path);
  if (!file) throw new Error("Unexpected fixture resource");
  const output = join(record.entryManifest!.root, path);
  await mkdir(dirname(output), { recursive: true });
  if (!await stat(output).then(() => true, () => false)) await produce(file, output);
  await verifyInstalledFile(output, file, signal);
  const paths = [...new Set([...record.entryManifest!.materialized_paths, path])];
  record.entryManifest = { ...record.entryManifest!, materialized_paths: paths,
    local_files_ready: record.entryManifest!.files.every(file => paths.includes(file.path)) };
  return output;
}

test("core artifact adoption verifies exact bytes and creates no Broker tree or receipt", async () => {
  const f = await entry(), before = await readdir(f.local.directory);
  const value = await adoptInstalledEntry(f.selected, f.local, f.files);
  expect(value.path).toBe(f.local.entry_path);
  expect(await readFile(value.path)).toEqual(f.bytes.get(f.main)!);
  expect(await readdir(f.local.directory)).toEqual(before);
  expect(await stat(join(f.root, "cache")).then(() => true, () => false)).toBe(false);
  expect(value.entryManifest?.materialized_paths).toEqual([f.main]);
  await writeFile(f.local.entry_path, "corrupt");
  await expect(adoptInstalledEntry(f.selected, f.local, f.files)).rejects.toMatchObject({ code: "SOURCE_OUTPUT_CONFLICT" });
  expect(await readFile(f.local.entry_path, "utf8")).toBe("corrupt");
});

test("installed adoption rejects a foreign path, symlink, missing file and cancelled read without repair", async () => {
  for (const changed of [{ directory: "/other" }, { entry_path: "/other/SKILL.md" }, { artifact_id: "legacy" }]) {
    const f = await entry();
    expect(() => localArtifact({ ...f.local, ...changed }, f.main)).toThrow();
  }
  const f = await entry(), alias = join(f.root, "alias");
  await symlink(f.local.directory, alias, "dir");
  await expect(adoptInstalledEntry(f.selected, { ...f.local, directory: alias, entry_path: join(alias, f.main) }, f.files))
    .rejects.toMatchObject({ code: "SOURCE_CACHE_UNSAFE" });
  const missing = { ...f.local, directory: join(f.root, "missing"), entry_path: join(f.root, "missing", f.main) };
  await expect(adoptInstalledEntry(f.selected, missing, f.files)).rejects.toBeDefined();
  expect(await stat(missing.directory).then(() => true, () => false)).toBe(false);
  const signal = new AbortController(); signal.abort();
  await expect(adoptInstalledEntry(f.selected, f.local, f.files, signal.signal)).rejects.toBeDefined();
  expect(await readFile(f.local.entry_path)).toEqual(f.bytes.get(f.main)!);
});

test("native resource tools read exact manifest paths and report materialization without claiming main delivery", async () => {
  const f = await entry();
  const events = new Map<string, Array<(event: never, ctx: ExtensionContext) => unknown>>();
  const api = { on(name: string, listener: (event: never, ctx: ExtensionContext) => unknown) { events.set(name, [...events.get(name) ?? [], listener]); } } as ExtensionAPI;
  const ctx: ExtensionContext = { cwd: f.root, hasUI: false, mode: "rpc" };
  const requested: string[] = [];
  let mainReads = 0;
  await installHostSkills(api, { config: {}, getRecords: async () => ({ records: [f.metadata], failures: [] }),
    loadRecord: async () => { mainReads++; return f.selected; },
    loadResource: async (record, path, _ctx, signal) => {
      requested.push(path);
      return installFixtureResource(record, path, ensure, async (file, output) => { await writeFile(output, f.bytes.get(file.path)!); }, signal);
    },
  }, createPiHostAdapter(api));
  const emit = async (name: string, event: unknown) => { const result = []; for (const listener of events.get(name) ?? []) result.push(await listener(event as never, ctx)); return result; };
  await emit("session_start", {});
  const input = { path: f.files[1]!.ref };
  const pending = emit("tool_call", { toolName: "read", toolCallId: "resource", input });
  expect(mainReads).toBe(0); expect(requested).toEqual([]);
  expect(input.path).toBe(f.files[1]!.ref);
  const admission = await pending;
  expect(admission, JSON.stringify(admission)).not.toContainEqual(expect.objectContaining({ block: true }));
  expect(mainReads).toBe(1);
  expect(input.path).toBe(join(f.selected.entryManifest!.root, f.resource));
  expect(requested).toEqual([f.resource]);
  const content = [{ type: "text" as const, text: f.bytes.get(f.resource)!.toString("utf8") }];
  const returned = await emit("tool_result", { toolName: "read", toolCallId: "resource", input, content, isError: false, details: { original: true } });
  const result = returned.find((value): value is { details: Record<string, unknown> } => !!value && typeof value === "object" && "details" in value)!;
  expect(result.details.original).toBe(true);
  expect(result.details.contextBrokerRead).toBeUndefined();
  expect(result.details.contextBrokerResource).toMatchObject({
    version: 2, id: f.selected.id, scope: f.selected.sourceScope, snapshot_id: f.selected.snapshotId,
    delivery: { start: 0, end: content[0]!.text.length, encoding: "raw" },
    file_id: "guide", path: f.resource, ref: f.files[1]!.ref, bytes: f.files[1]!.bytes, sha256: f.files[1]!.sha256,
    delivered_complete_text: true, loaded: false,
  });
  const history: AgentMessage[] = [{ role: "toolResult", toolName: "read", toolCallId: "resource", isError: false, content, details: result.details }];
  expect(hasLoadedSkill(history, f.selected)).toBe(false);
  await emit("tool_call", { toolName: "read", toolCallId: "partial", input: { path: f.files[1]!.ref } });
  const partial = await emit("tool_result", { toolName: "read", toolCallId: "partial", content: [{ type: "text", text: "Exact" }], isError: false });
  expect(JSON.stringify(partial)).toContain('"delivered_complete_text":false');
  await emit("tool_call", { toolName: "read", toolCallId: "old", input: { path: f.files[1]!.ref } });
  await emit("session_switch", { type: "session_switch" });
  expect(await emit("tool_result", { toolName: "read", toolCallId: "old", content, isError: false })).toEqual([undefined]);
});

test("a completed cold resource cannot authorize an old read after a controlled session cancellation", async () => {
  const f = await entry(), completed = Promise.withResolvers<string>(), release = Promise.withResolvers<void>();
  const events = new Map<string, Array<(event: never, ctx: ExtensionContext) => unknown>>();
  const api = { on(name: string, listener: (event: never, ctx: ExtensionContext) => unknown) { events.set(name, [...events.get(name) ?? [], listener]); } } as ExtensionAPI;
  const ctx: ExtensionContext = { cwd: f.root, hasUI: false, mode: "rpc" };
  await installHostSkills(api, { config: {}, getRecords: async () => ({ records: [f.metadata], failures: [] }),
    loadRecord: async () => f.selected,
    loadResource: async (record, path, _ctx, signal) => {
      const output = await installFixtureResource(record, path, ensure, async (file, output) => { await writeFile(output, f.bytes.get(file.path)!); }, signal);
      completed.resolve(output);
      // The source has completed. The old host consumer still must recheck its
      // lifetime when this already completed result is admitted.
      await release.promise;
      return output;
    },
  }, createPiHostAdapter(api));
  const emit = async (name: string, event: unknown) => { const values = []; for (const listener of events.get(name) ?? []) values.push(await listener(event as never, ctx)); return values; };
  await emit("session_start", {});
  const original = f.files[1]!.ref, input = { path: original };
  const pending = emit("tool_call", { toolName: "read", toolCallId: "old-resource", input });
  const output = await completed.promise;
  expect(await readFile(output)).toEqual(f.bytes.get(f.resource)!);
  expect(f.selected.entryManifest?.local_files_ready).toBe(true);
  await emit("session_before_branch", { type: "session_before_branch" });
  release.resolve();
  const returned = await pending;
  expect(input.path).toBe(original);
  const blocked = returned.find((value): value is { block: true; reason: string; admission?: Record<string, unknown> } => !!value && typeof value === "object" && "block" in value);
  expect(blocked?.admission).toBeDefined();
  expect(blocked!.admission!.generation_current).toBeGreaterThan(blocked!.admission!.generation_started as number);
  expect(JSON.parse(blocked!.reason).admission).toEqual(blocked!.admission);
  expect(blocked!.reason).not.toContain(original);
  expect(blocked).toMatchObject({ block: true, admission: {
    version: 1, phase: "hook", stage: "admission", code: "SOURCE_ACTIVATION_CANCELLED", signal_aborted: true,
    generation_started: expect.any(Number), generation_current: expect.any(Number),
  } });
  const content = [{ type: "text" as const, text: f.bytes.get(f.resource)!.toString("utf8") }];
  expect(await emit("tool_result", { toolName: "read", toolCallId: "old-resource", input, content, isError: false })).toEqual([undefined]);
});

for (const substituted of ["leaf", "parent"] as const) test(`resource admission rejects a ${substituted} symlink introduced during acquisition`, async () => {
  const f = await entry();
  const destination = join(f.selected.entryManifest!.root, f.resource), outside = join(f.root, "outside");
  await mkdir(outside);
  await writeFile(join(outside, "guide.md"), f.bytes.get(f.resource)!);
  const events = new Map<string, Array<(event: never, ctx: ExtensionContext) => unknown>>();
  const api = { on(name: string, listener: (event: never, ctx: ExtensionContext) => unknown) { events.set(name, [...events.get(name) ?? [], listener]); } } as ExtensionAPI;
  const ctx: ExtensionContext = { cwd: f.root, hasUI: false, mode: "rpc" };
  await installHostSkills(api, { config: {}, getRecords: async () => ({ records: [f.metadata], failures: [] }),
    loadRecord: async () => f.selected,
    loadResource: async () => {
      if (substituted === "parent") await symlink(outside, dirname(destination), "dir");
      else {
        await mkdir(dirname(destination));
        await symlink(join(outside, "guide.md"), destination);
      }
      return destination;
    },
  }, createPiHostAdapter(api));
  for (const listener of events.get("session_start") ?? []) await listener({} as never, ctx);
  const input = { path: f.files[1]!.ref }, admission = [];
  for (const listener of events.get("tool_call") ?? []) admission.push(await listener({ toolName: "read", toolCallId: "substitution", input } as never, ctx));
  expect(admission).toContainEqual(expect.objectContaining({ block: true, admission: expect.objectContaining({ stage: "path_validation", code: "SOURCE_REFERENCE_INVALID" }) }));
  expect(input.path).toBe(f.files[1]!.ref);
});

for (const resourceHasFileId of [true, false]) for (const scheduling of ["sequential", "concurrent"] as const) test(`${resourceHasFileId ? "File ID" : "owner path"} ${scheduling} resource reads through an exact ref and advertised tree path deliver one provider body`, async () => {
  const f = await entry(false, resourceHasFileId);
  const events = new Map<string, Array<(event: never, ctx: ExtensionContext) => unknown>>();
  const api = { on(name: string, listener: (event: never, ctx: ExtensionContext) => unknown) { events.set(name, [...events.get(name) ?? [], listener]); } } as ExtensionAPI;
  const ctx: ExtensionContext = { cwd: f.root, hasUI: false, mode: "rpc" }, requested: string[] = [];
  let release!: () => void;
  const bothEntered = new Promise<void>(resolve => { release = resolve; });
  const host = await installHostSkills(api, { config: {}, getRecords: async () => ({ records: [f.metadata], failures: [] }),
    loadRecord: async () => f.selected,
    loadResource: async (record, path, _ctx, signal) => {
      requested.push(path);
      if (scheduling === "concurrent") {
        if (requested.length === 2) release();
        await bothEntered;
      }
      return installFixtureResource(record, path, ensure, async (file, output) => { await writeFile(output, f.bytes.get(file.path)!); }, signal);
    },
  }, createPiHostAdapter(api));
  const emit = async (name: string, event: unknown) => { const values = []; for (const listener of events.get(name) ?? []) values.push(await listener(event as never, ctx)); return values; };
  await emit("session_start", {});
  await host.prepare(f.metadata, ctx);
  const read = async (path: string, toolCallId: string): Promise<AgentMessage> => {
    const input = { path };
    const admission = await emit("tool_call", { toolName: "read", toolCallId, input });
    expect(admission, JSON.stringify(admission)).not.toContainEqual(expect.objectContaining({ block: true }));
    const content = [{ type: "text" as const, text: await readFile(input.path, "utf8") }];
    const returned = await emit("tool_result", { toolName: "read", toolCallId, input, content, isError: false });
    const annotated = returned.find((value): value is { details: unknown } => !!value && typeof value === "object" && "details" in value)!;
    expect(annotated).toBeDefined();
    return { role: "toolResult", toolName: "read", toolCallId, isError: false, content, details: annotated.details };
  };
  const reference = f.files[1]!.ref, advertisedPath = join(f.selected.entryManifest!.root, f.resource);
  const history = scheduling === "concurrent"
    ? await Promise.all([read(reference, "resource-ref"), read(advertisedPath, "resource-path")])
    : [await read(reference, "resource-ref"), await read(advertisedPath, "resource-path")];
  for (const message of history) {
    const proof = (message.details as { contextBrokerResource: Record<string, unknown> }).contextBrokerResource;
    expect(proof).toMatchObject({ ref: reference, path: f.resource, delivered_complete_text: true, loaded: false });
    expect(proof.file_id).toBe(resourceHasFileId ? "guide" : undefined);
    expect(parseNativeReference(String(proof.ref))).not.toHaveProperty("fileId");
    expect(Object.hasOwn(JSON.parse(JSON.stringify(proof)), "file_id")).toBe(resourceHasFileId);
  }
  const stored = JSON.stringify(history);
  const context = (await emit("context", { messages: history })).find((value): value is { messages: AgentMessage[] } => !!value && typeof value === "object" && "messages" in value)!;
  expect(requested).toEqual([f.resource, f.resource]);
  expect(context.messages.filter(message => sourceMessageText(message.content) === f.bytes.get(f.resource)!.toString("utf8"))).toHaveLength(1);
  expect(context.messages.map(message => message.toolCallId)).toEqual(["resource-ref", "resource-path"]);
  expect(JSON.stringify(history)).toBe(stored);
  expect(hasLoadedSkill(context.messages, f.selected)).toBe(false);
  expect(sessionSourceSnapshot(context.messages, f.selected)).toBeUndefined();
});

test("a nested main can read a sibling-directory resource from its exact immutable tree path", async () => {
  const f = await entry(true);
  const events = new Map<string, Array<(event: never, ctx: ExtensionContext) => unknown>>();
  const api = { on(name: string, listener: (event: never, ctx: ExtensionContext) => unknown) { events.set(name, [...events.get(name) ?? [], listener]); } } as ExtensionAPI;
  const ctx: ExtensionContext = { cwd: f.root, hasUI: false, mode: "rpc" }, requested: string[] = [];
  const host = await installHostSkills(api, { config: {}, getRecords: async () => ({ records: [f.metadata], failures: [] }),
    loadRecord: async () => f.selected,
    loadResource: async (record, path, _ctx, signal) => {
      requested.push(path);
      return installFixtureResource(record, path, ensure, async (file, output) => { await writeFile(output, f.bytes.get(file.path)!); }, signal);
    },
  }, createPiHostAdapter(api));
  for (const listener of events.get("session_start") ?? []) await listener({} as never, ctx);
  await host.prepare(f.metadata, ctx);
  const input = { path: join(dirname(f.selected.path), "..", f.resource) };
  for (const listener of events.get("tool_call") ?? []) await listener({ toolName: "read", toolCallId: "sibling", input } as never, ctx);
  expect(requested).toEqual([f.resource]);
  expect(await readFile(input.path)).toEqual(f.bytes.get(f.resource)!);
});

async function aliasedEntryHost() {
  const f = await entry();
  const alias = join(f.root, "os-alias");
  await symlink(f.root, alias, "dir");
  const events = new Map<string, Array<(event: never, ctx: ExtensionContext) => unknown>>();
  const api = { on(name: string, listener: (event: never, ctx: ExtensionContext) => unknown) { events.set(name, [...events.get(name) ?? [], listener]); } } as ExtensionAPI;
  const ctx: ExtensionContext = { cwd: f.root, hasUI: false, mode: "rpc" }, requested: string[] = [];
  const host = await installHostSkills(api, { config: {}, getRecords: async () => ({ records: [f.metadata], failures: [] }),
    loadRecord: async () => f.selected,
    loadResource: async (record, path, _ctx, signal) => {
      requested.push(path);
      return installFixtureResource(record, path, ensure, async (file, output) => { await writeFile(output, f.bytes.get(file.path)!); }, signal);
    },
  }, createPiHostAdapter(api));
  for (const listener of events.get("session_start") ?? []) await listener({} as never, ctx);
  await host.prepare(f.metadata, ctx);
  const aliasedRoot = join(alias, relative(f.root, f.selected.entryManifest!.root));
  return { ...f, aliasedRoot, requested, async read(path: string) {
    const input = { path }, results = [];
    for (const listener of events.get("tool_call") ?? []) results.push(await listener({ toolName: "read", toolCallId: "aliased", input } as never, ctx));
    return { input, results };
  } };
}

test("an outer filesystem alias resolves an unmaterialized declared resource and preserves read suffixes", async () => {
  const f = await aliasedEntryHost();
  const destination = join(f.selected.entryManifest!.root, f.resource);
  expect(await stat(destination).then(() => true, () => false)).toBe(false);
  const first = await f.read(join(f.aliasedRoot, f.resource));
  expect(first.input.path).toBe(destination);
  expect(f.requested).toEqual([f.resource]);
  expect(await readFile(first.input.path)).toEqual(f.bytes.get(f.resource)!);
  const ranged = await f.read(join(f.aliasedRoot, f.resource) + "?snapshot=" + f.selected.snapshotId + ":2");
  expect(ranged.input.path).toBe(destination + ":2");
});

test("an outer alias cannot authorize an undeclared file or a path escaping the immutable tree", async () => {
  const f = await aliasedEntryHost();
  for (const path of [f.aliasedRoot + "/not-in-manifest.md", f.aliasedRoot + "/../outside.md"]) {
    const result = await f.read(path);
    expect(JSON.stringify(result.results)).toContain("FILE_NOT_FOUND");
  }
  expect(f.requested).toEqual([]);
});

test("an outer alias never hides a symlink below the verified entry root", async () => {
  const f = await aliasedEntryHost();
  const outside = join(f.root, "outside");
  await mkdir(outside);
  await writeFile(join(outside, "guide.md"), f.bytes.get(f.resource)!);
  await symlink(outside, join(f.selected.entryManifest!.root, "references"), "dir");
  const result = await f.read(join(f.aliasedRoot, f.resource));
  expect(JSON.stringify(result.results)).toContain("SOURCE_CACHE_UNSAFE");
  expect(f.requested).toEqual([]);
  expect(await readFile(join(outside, "guide.md"))).toEqual(f.bytes.get(f.resource)!);
});
