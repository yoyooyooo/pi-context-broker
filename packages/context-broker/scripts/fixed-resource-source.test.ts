import { nativeFileRef, nativeSkillId, withNativeSnapshot } from "../src/native-reference";
import { copyReferenceProtocol } from "./fixtures/skill-ref-fixture";
import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { cp, mkdir, mkdtemp, readFile, realpath, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { ContentRecord, SkillRecord, SourceConfig } from "../src/types";
import { noConsumptionWrites, type ConsumptionEffects, type ConsumptionPolicy } from "../src/consumption-effects";
import { DEFAULT_RESOURCE_READ_BUDGET, type ResourceReadBudget } from "../src/resource-read-types";

const hash = (value: string | Uint8Array) => createHash("sha256").update(value).digest("hex");
const exists = (path: string) => stat(path).then(() => true, () => false);

// Isolated bundled SDK fixtures exercise the source/storage boundary. They never
// replace the repository SDK or contact Notion; each copy owns its module cache.
async function fixture(options: { sdkVersion?: number; bytes?: Uint8Array; resourceEffectsVersion?: number | null } = {}) {
  const evidence = process.env.CONTEXT_BROKER_FIXED_RESOURCE_EVIDENCE ?? tmpdir();
  await mkdir(evidence, { recursive: true });
  const root = await realpath(await mkdtemp(join(evidence, "fixed-resource-source-")));
  await cp(new URL("../src", import.meta.url), join(root, "src"), { recursive: true });
  await symlink(fileURLToPath(new URL("../node_modules", import.meta.url)), join(root, "node_modules"), "dir");
  const resourceEffectsVersion = options.resourceEffectsVersion === undefined ? 1 : options.resourceEffectsVersion;
  const sdkPath = join(root, "src/ntn-skills-sdk.mjs");
  await writeFile(sdkPath, `
import { mkdir, stat, writeFile, symlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';
export const SKILL_REF_VERSION = 2, SDK_VERSION = ${options.sdkVersion ?? 4}, CONSUMER_CONTRACT_VERSION = 2, PACKAGE_VERSION = 'fixed-resource-fixture';
export const RESOURCE_READ_CONTRACT_VERSION = 2, CONSUMPTION_EFFECTS_VERSION = 1;
${resourceEffectsVersion === null ? "" : `export const RESOURCE_READ_EFFECTS_VERSION = ${resourceEffectsVersion};`}
export const calls = [];
export async function readLocalView() { throw Error('unexpected local view'); }
export async function readInstalled() { throw Error('unexpected installed main'); }
export async function consumeInstalled() { throw Error('unexpected installed consumption'); }
export async function serviceSync() { throw Error('unexpected synchronization'); }
export async function reserveLocalSelection() { throw Error('unexpected reservation'); }
export async function commitLocalSelection() { throw Error('unexpected reservation commit'); }
export async function releaseLocalSelection() { throw Error('unexpected reservation release'); }
async function produceResource() {
  const output = join(state.response.local.directory, state.response.path);
  await mkdir(dirname(output), {recursive:true});
  if (!await stat(output).then(()=>true,()=>false)) {
    if(state.symlink) await symlink(state.symlink,output);
    else await writeFile(output,state.bytes,{flag:'wx',mode:0o600});
  }
}
let state;
export function configure(value) { state = value; }
export async function selectLibrary() { throw new Error('library selection must not run for fixed resource reads'); }
export async function resolveLibrary() { throw new Error('library discovery must not run for fixed resource reads'); }
export function parseDuration() { return 0; }
export function consume() { throw new Error('main preparation must not run'); }
export function decodeConsumeResult() { throw new Error('main decoder must not run'); }
export function decodeResourceReadResult() { throw new Error('resource decoder must not run twice'); }
export async function readResources(input, options) {
  calls.push({ input, options });
  await produceResource();
  state.afterBatch?.();
  return state.batchBudgetOverride === undefined ? state.batchResponse : { ...state.batchResponse, budget: state.batchBudgetOverride };
}
export async function readSkill(target, options) {
  calls.push({ target, options });
  if(options.local !== true || options.output !== undefined) throw Error('Expected core local read');
  await produceResource();
  state.afterWrite?.();
  options.onRequestMetrics?.({ total_requests: 0, trace: [] });
  return { ...state.response, ...state.overrides };
}
export async function resolveReference(target, options) {
  calls.push({ operation: 'resolve', target, options });
  state.afterResolve?.();
  if (state.resolveError) throw state.resolveError;
  return state.relativeResponse;
}
`);
  await writeFile(join(root, "src/ntn-skills-runtime.json"), JSON.stringify({ ...(await copyReferenceProtocol(join(root, "src"))), version: 1, package: "ntn-skills", package_version: "fixed-resource-fixture",
    sdk_version: options.sdkVersion ?? 4, consumer_contract_version: 2, resource_read_contract_version: 2, consumption_effects_version: 1,
    ...(resourceEffectsVersion === null ? {} : { resource_read_effects_version: resourceEffectsVersion }) }));
  const sdk = await import(pathToFileURL(sdkPath).href);
  const boundary = await import(pathToFileURL(join(root, "src/notion-source.ts")).href);
  const id = "skill://owner?library=00000000-0000-4000-8000-000000000099", scope = hash("fixed resource scope"), version = hash("fixed resource version");
  const snapshot = "s_" + hash(JSON.stringify([scope, id, version])), prefix = id;
  const main = "SKILL.md", path = "references/guide.md", bytes = Buffer.from(options.bytes ?? Buffer.from("\ufeffExact resource.\r\nSecond line.\r\n"));
  const content: ContentRecord = { id, kind: "skill", name: "owner", alias: "owner", description: "Fixed resource fixture", default_context: false, enabled: true,
    entrypoint: main, ref: nativeFileRef(prefix, String(main)), locator: { type: "shared_skill", library_id: "00000000-0000-4000-8000-000000000099", skill_id: "owner",
      page_id: "00000000-0000-4000-8000-000000000001", database_id: "00000000-0000-4000-8000-000000000010", data_source_id: "00000000-0000-4000-8000-000000000011" } };
  const source: Extract<SourceConfig, { type: "notion" }> = { id: "notion", type: "notion", activation: { offline: true } };
  const record: SkillRecord = { ...content, source: "notion", sourceId: source.id, sourceScope: scope, path: join(root, "metadata/SKILL.md"),
    aliases: [], normalizedAliases: [], normalizedName: "owner", normalizedDescription: content.description, autoloadEnabled: false };
  const ref = nativeFileRef(prefix, String(path), String(snapshot));
  const resourceRoot = join(root, "core-store", "packages", snapshot);
  const local = { artifact_id: snapshot, directory: resourceRoot, entry_path: join(resourceRoot, main) };
  const response = { local, record: content, entrypoint: main, scope, snapshot_id: snapshot, version_id: version, path, ref, source: "local_snapshot",
    freshness: { policy: "pinned" }, materialization: { manifest_complete: true, local_files_ready: false, materialized_paths: [path], loaded: false },
    bytes: bytes.length, sha256: hash(bytes), entrypoint_sha256: hash("independent main commitment"),
    file_bindings: [{ file_id: "main", path: main, page_id: "00000000-0000-4000-8000-000000000001" },
      { file_id: "guide", path, page_id: "00000000-0000-4000-8000-000000000002" }] };
  const state = { bytes, response, overrides: {} as Record<string, unknown>, afterWrite: undefined as (() => void) | undefined,
    afterBatch: undefined as (() => void) | undefined, symlink: undefined as string | undefined, batchResponse: undefined as unknown,
    batchBudgetOverride: undefined as ResourceReadBudget | undefined, relativeResponse: undefined as unknown,
    afterResolve: undefined as (() => void) | undefined, resolveError: undefined as Error | undefined };
  sdk.configure(state);
  const read = (fixedRef = ref, signal?: AbortSignal) => boundary.readFixedNotionResource(record, fixedRef, source, root, signal);
  const readBatch = (policy?: ConsumptionPolicy, budget: ResourceReadBudget = DEFAULT_RESOURCE_READ_BUDGET, signal?: AbortSignal) => {
    const manifest = { complete: true, scope, snapshot_id: snapshot, version_id: version, record: content, entrypoint: main,
      file_bindings: response.file_bindings, files: [
        { path: main, bytes: Buffer.byteLength("independent main commitment"), sha256: response.entrypoint_sha256 },
        { path, bytes: bytes.length, sha256: hash(bytes) },
      ] };
    state.batchResponse ??= { version: 2, status: "ready", local, manifest, manifest_sha256: hash(JSON.stringify(manifest)),
      selection: { scope, owner: id, snapshot_id: snapshot, version_id: version }, budget,
      files: [{ requested_ref: ref, ref, path, file_id: "guide", bytes: bytes.length, sha256: hash(bytes), encoding: "utf8", content: bytes.toString("utf8") }],
      ...(resourceEffectsVersion === null ? {} : { effects: noConsumptionWrites() }) };
    return boundary.readNotionResources(record, [ref], budget, source, root, signal, policy);
  };
  return { root, obsoleteBrokerCache: join(root, "cache"), sdk, boundary, source, record, content, response, state, ref, prefix, snapshot, path, main, bytes, resourceRoot, read, readBatch };
}

test("batch source keeps zero-write effects and omits retired SDK options with exact fixed bytes", async () => {
  const f = await fixture(), observed: ConsumptionEffects[] = [];
  const result = await f.readBatch({ readOnly: true, observeEffects: effects => observed.push(effects) });
  expect(f.sdk.calls).toHaveLength(1);
  expect(f.sdk.calls[0]).toMatchObject({ input: { version: 2, refs: [f.ref] } });
  expect(f.sdk.calls[0].options).not.toHaveProperty("readOnly");
  expect(result.effects).toEqual(noConsumptionWrites()); expect(observed).toEqual([noConsumptionWrites()]);
  expect(result.files[0]).toMatchObject({ requested_ref: f.ref, ref: f.ref, file_id: "guide", bytes: f.bytes.length, sha256: hash(f.bytes), content: f.bytes.toString("utf8") });
  expect(result.selection).toEqual({ scope: f.record.sourceScope, owner: f.record.id, snapshot_id: f.snapshot, version_id: f.response.version_id });
  const effects = noConsumptionWrites();
  f.state.batchResponse = { version: 2, status: "failed", effects,
    error: Object.freeze({ code: "NOTION_READ_ONLY", message: "semantic write forbidden", details: { effects } }) };
  await expect(f.readBatch({ readOnly: true })).rejects.toMatchObject({ code: "NOTION_READ_ONLY", details: { effects } });
});

test("Source-relative resolution keeps the containing resource identity without materializing either owner", async () => {
  const f = await fixture(), ref = "skill://target/SKILL.md?library=00000000-0000-4000-8000-000000000099", observed: ConsumptionEffects[] = [];
  f.state.relativeResponse = { version: 1, from: f.ref, ref, effects: noConsumptionWrites() };
  expect(await f.boundary.resolveNotionRelativeReference(f.record, f.ref, "../../target/SKILL.md", f.source, f.root, undefined,
    { readOnly: true, observeEffects: value => observed.push(value) })).toBe(ref);
  expect(f.sdk.calls).toHaveLength(1);
  expect(f.sdk.calls[0]).toMatchObject({ operation: "resolve", target: "../../target/SKILL.md", options: { from: f.ref, offline: true } });
  expect(f.sdk.calls[0].options).not.toHaveProperty("output");
  expect(observed).toEqual([noConsumptionWrites()]); expect(await exists(f.obsoleteBrokerCache)).toBe(false);
});

test("Source-relative identity rejects mismatched bases, foreign libraries, malformed output and late cancellation", async () => {
  const f = await fixture(), ref = "skill://target/SKILL.md?library=00000000-0000-4000-8000-000000000099";
  const read = (signal?: AbortSignal) => f.boundary.resolveNotionRelativeReference(f.record, f.ref, "../../target/SKILL.md", f.source, f.root, signal);
  for (const changed of [{ version: 2 }, { from: nativeFileRef(f.prefix, "SKILL.md") }, { ref: "skill://target/SKILL.md?library=6a7531bf-74f8-56ac-8b86-703222d552b8" },
    { ref: "../target/SKILL.md" }, { ref: nativeFileRef(f.prefix, "SKILL.md") }, { ref: f.ref.replace(f.snapshot, "s_" + "c".repeat(64)) }]) {
    f.state.relativeResponse = { version: 1, from: f.ref, ref, effects: noConsumptionWrites(), ...changed };
    await expect(read()).rejects.toBeDefined();
  }
  f.state.relativeResponse = { version: 1, from: f.ref, ref: f.ref, effects: noConsumptionWrites() };
  expect(await read()).toBe(f.ref);
  f.state.resolveError = Object.assign(new Error("Source map changed"), { code: "CURRENT_SOURCE_CHANGED" });
  await expect(read()).rejects.toMatchObject({ code: "CURRENT_SOURCE_CHANGED" });
  f.state.resolveError = undefined;
  f.state.relativeResponse = { version: 1, from: f.ref, ref, effects: noConsumptionWrites() };
  const controller = new AbortController(); f.state.afterResolve = () => controller.abort();
  await expect(read(controller.signal)).rejects.toMatchObject({ code: "SOURCE_CANCELLED" });
  expect(f.sdk.calls.every((call: { operation?: string }) => call.operation === "resolve")).toBe(true);
  expect(await exists(f.obsoleteBrokerCache)).toBe(false);
});

test("the source boundary sends and verifies the same per-call resource budget", async () => {
  for (const timeBudgetMs of [30000, 120000]) {
    const f = await fixture(), budget = { ...DEFAULT_RESOURCE_READ_BUDGET, timeBudgetMs };
    const result = await f.readBatch({ readOnly: true }, budget);
    expect(f.sdk.calls).toHaveLength(1);
    expect(f.sdk.calls[0].input).toEqual({ version: 2, refs: [f.ref], budget });
    expect(result.budget).toEqual(budget);
    expect(result.files[0]).toMatchObject({ ref: f.ref, sha256: hash(f.bytes), bytes: f.bytes.length });
    expect(result.selection.snapshot_id).toBe(f.snapshot);
  }
});

test("a mismatched SDK resource budget never publishes files", async () => {
  const budget = { ...DEFAULT_RESOURCE_READ_BUDGET, timeBudgetMs: 120000 };
  for (const changed of [{ timeBudgetMs: 30000 }, { maxFiles: 17 }, { maxBytes: 1048577 }]) {
    const f = await fixture(); f.state.batchBudgetOverride = { ...budget, ...changed };
    await expect(f.readBatch({ readOnly: true }, budget)).rejects.toMatchObject({ code: "SOURCE_RESPONSE_INVALID" });
    expect(f.sdk.calls).toHaveLength(1); expect(f.sdk.calls[0].input.budget).toEqual(budget);
    expect(await exists(f.obsoleteBrokerCache)).toBe(false);
  }
});

test("an explicit resource time budget preserves cancellation and SDK timeout failures", async () => {
  const budget = { ...DEFAULT_RESOURCE_READ_BUDGET, timeBudgetMs: 120000 };
  const f = await fixture(), controller = new AbortController();
  f.state.afterBatch = () => controller.abort();
  await expect(f.readBatch({ readOnly: true }, budget, controller.signal)).rejects.toMatchObject({ code: "SOURCE_CANCELLED" });
  expect(await exists(f.obsoleteBrokerCache)).toBe(false); expect(f.sdk.calls).toHaveLength(1);
  const timed = await fixture(), effects = noConsumptionWrites();
  timed.state.batchResponse = { version: 2, status: "failed", effects,
    error: { code: "RESOURCE_TIME_BUDGET", message: "Complete resource operation timed out", details: { time_budget_ms: 120000 } } };
  await expect(timed.readBatch({ readOnly: true }, budget)).rejects.toMatchObject({ code: "RESOURCE_TIME_BUDGET" });
  expect(await exists(timed.obsoleteBrokerCache)).toBe(false); expect(timed.sdk.calls).toHaveLength(1);
});

test("a producer missing the current effects contract is rejected before any batch dispatch", async () => {
  const f = await fixture({ resourceEffectsVersion: null });
  await expect(f.readBatch({ readOnly: true })).rejects.toMatchObject({ code: "SOURCE_SDK_INCOMPATIBLE", details: { effects: noConsumptionWrites() } });
  expect(f.sdk.calls).toHaveLength(0); expect(await exists(f.obsoleteBrokerCache)).toBe(false);
  await expect(f.readBatch()).rejects.toMatchObject({ code: "SOURCE_SDK_INCOMPATIBLE" });
  expect(f.sdk.calls).toHaveLength(0);
});

test("one scalar local read publishes exact text with an independent owner commitment and no entry", async () => {
  const f = await fixture(), result = await f.read();
  expect(result.selection).toEqual({ scope: f.record.sourceScope, owner: f.record.id, snapshot_id: f.snapshot, version_id: f.response.version_id });
  expect(result.ownerBinding.body_sha256).toBe(f.response.entrypoint_sha256);
  expect(result.ownerBinding.ref).toBe(nativeFileRef(f.prefix, String(f.main), String(f.snapshot)));
  expect(result.file).toEqual({ requested_ref: f.ref, ref: f.ref, path: f.path, file_id: "guide", bytes: f.bytes.length, sha256: hash(f.bytes), output: join(f.resourceRoot, f.path) });
  expect(await readFile(result.file.output)).toEqual(f.bytes);
  expect(Object.keys(result).sort()).toEqual(["entrypoint", "file", "ownerBinding", "selection"]);
  expect(f.record.body).toBeUndefined(); expect(f.record.entryManifest).toBeUndefined();
  expect(await exists(join(f.resourceRoot, f.main))).toBe(false);
  expect(f.sdk.calls).toHaveLength(1); expect(f.sdk.calls[0]).toMatchObject({ target: f.ref, options: { offline: true } });
  expect(await f.read()).toEqual(result);
  await writeFile(result.file.output, "corrupt");
  await expect(f.read()).rejects.toMatchObject({ code: "SOURCE_OUTPUT_CONFLICT" });
});

test("scalar local preserves empty and binary resources beyond the batch maximum", async () => {
  for (const bytes of [Buffer.alloc(0), Buffer.alloc(16 * 1024 * 1024 + 7, 255)]) {
    const f = await fixture({ bytes }), result = await f.read();
    expect(await readFile(result.file.output)).toEqual(bytes);
    expect(result.file.bytes).toBe(bytes.length); expect(result.file.sha256).toBe(hash(bytes));
    expect(f.sdk.calls).toHaveLength(1);
    expect(f.sdk.calls[0].options.budget).toBeUndefined();
  }
});

test("fixed reads reject a former path and preserve the exact main route", async () => {
  const f = await fixture(), old = f.ref.replace(f.path, "former/guide.md");
  await expect(f.read(old)).rejects.toMatchObject({ code: "SOURCE_IDENTITY_MISMATCH" });
  const main = await fixture();
  main.state.response = { ...main.response, path: main.main, ref: nativeFileRef(main.prefix, String(main.main), String(main.snapshot)),
    sha256: hash(main.bytes), entrypoint_sha256: hash(main.bytes) };
  expect(await main.read(nativeFileRef(main.prefix, main.main, main.snapshot))).toBeUndefined();
  expect(main.sdk.calls).toHaveLength(1); expect(await exists(main.obsoleteBrokerCache)).toBe(false);
});

test("an old SDK fails explicitly and never publishes a resource or uses another transport", async () => {
  const f = await fixture({ sdkVersion: 3 });
  await expect(f.read()).rejects.toMatchObject({ code: "SOURCE_SDK_INCOMPATIBLE" });
  expect(f.sdk.calls).toHaveLength(0); expect(await exists(f.obsoleteBrokerCache)).toBe(false);
  const incompatible = await fixture({ sdkVersion: 5 });
  await expect(incompatible.read()).rejects.toMatchObject({ code: "SOURCE_SDK_INCOMPATIBLE" });
  expect(incompatible.sdk.calls).toHaveLength(0); expect(await exists(incompatible.resourceRoot)).toBe(false);
});

test("scalar local rejects foreign identities and malformed proof before adoption", async () => {
  const cases = [
    { override: { scope: hash("foreign") }, code: "SOURCE_IDENTITY_MISMATCH" },
    { override: { snapshot_id: "s_" + hash("foreign") }, code: "SOURCE_IDENTITY_MISMATCH" },
    { override: { entrypoint_sha256: "invalid" }, code: "SOURCE_RESPONSE_INVALID" },
    { override: { sha256: "invalid" }, code: "SOURCE_RESPONSE_INVALID" },
    { override: { local: { artifact_id: "legacy", directory: "/foreign", entry_path: "/foreign/SKILL.md" } }, code: "SOURCE_PREPARATION_INVALID" },
    { override: { bytes: -1 }, code: "SOURCE_RESPONSE_INVALID" },
    { override: { local: { artifact_id: "s_" + hash("foreign"), directory: "/foreign", entry_path: "/foreign/SKILL.md" } }, code: "SOURCE_IDENTITY_MISMATCH" },
    { override: { file_bindings: [{ file_id: "same", path: "references/guide.md", page_id: "00000000-0000-4000-8000-000000000001" }, { file_id: "same", path: "another.md", page_id: "00000000-0000-4000-8000-000000000002" }] }, code: "SOURCE_RESPONSE_INVALID" },
  ];
  for (const { override, code } of cases) {
    const f = await fixture(); f.state.overrides = override;
    await expect(f.read()).rejects.toMatchObject({ code });
    expect(await exists(f.obsoleteBrokerCache)).toBe(false);
  }
});

test("a fixed Source resource preserves its exact path proof without inventing a native File ID", async () => {
  const f = await fixture();
  f.state.overrides = { file_bindings: [] };
  const result = await f.read();
  expect(result!.file).toMatchObject({ path: f.path, ref: f.ref });
  expect(result!.file).not.toHaveProperty("file_id");
  expect(result!.ownerBinding.ref).toBe(nativeFileRef(f.prefix, f.main, f.snapshot));
});

test("corrupt or symlinked SDK local tree and cancellation never publish ready resource bytes", async () => {
  const corrupt = await fixture(); corrupt.state.bytes = Buffer.from("corrupt");
  await expect(corrupt.read()).rejects.toMatchObject({ code: "SOURCE_OUTPUT_CONFLICT" });
  expect(await exists(corrupt.obsoleteBrokerCache)).toBe(false);
  const linked = await fixture(), target = join(linked.root, "foreign-output");
  await writeFile(target, linked.bytes); linked.state.symlink = target;
  await expect(linked.read()).rejects.toMatchObject({ code: "SOURCE_CACHE_UNSAFE" });
  const cancelled = await fixture(), controller = new AbortController();
  cancelled.state.afterWrite = () => controller.abort();
  await expect(cancelled.read(cancelled.ref, controller.signal)).rejects.toMatchObject({ code: "SOURCE_CANCELLED" });
  expect(await exists(cancelled.obsoleteBrokerCache)).toBe(false);
  const before = await fixture();
  await expect(before.read(before.ref, controller.signal)).rejects.toMatchObject({ code: "SOURCE_CANCELLED" });
  expect(before.sdk.calls).toHaveLength(0); expect(await exists(before.obsoleteBrokerCache)).toBe(false);
});
