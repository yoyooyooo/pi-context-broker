import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { currentNotionFixture } from "./fixtures/current-notion-source";
import type { AutocompleteProvider, ExtensionAPI, ExtensionContext, NativeSkillSearchDefinition } from "../src/types";

async function within<T>(pending: Promise<T>, description: string): Promise<T> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([pending, new Promise<never>((_resolve, reject) => {
      timeout = setTimeout(() => reject(new Error("Timed out: " + description)), 5_000);
    })]);
  } finally { clearTimeout(timeout); }
}

const fixture = await currentNotionFixture("skill", { name: "ui-alpha" }), root = fixture.root;
const moduleAt = (name: string) => pathToFileURL(join(root, "src", name + ".ts")).href;
const { default: contextBroker }: typeof import("../src/index") = await import(moduleAt("index"));
const { createPiHostAdapter }: typeof import("../src/pi-host-adapter") = await import(moduleAt("pi-host-adapter"));
const { buildDollarRegistryForContext }: typeof import("../src/dollar") = await import(moduleAt("dollar"));
const environmentKeys = ["CONTEXT_BROKER_CONFIG", "CONTEXT_BROKER_ROOTS", "CONTEXT_BROKER_EXTRA_ROOTS", "CONTEXT_BROKER_DISCOVERY_CATALOGS", "CONTEXT_BROKER_EXTRA_DISCOVERY_CATALOGS", "CONTEXT_BROKER_HOST"];
const previous = new Map(environmentKeys.map(key => [key, process.env[key]]));
const entered = Promise.withResolvers<AbortSignal>(), release = Promise.withResolvers<void>();
let closeSession = async () => {};
try {
  for (const [path, bytes] of fixture.bytes) {
    const target = join(fixture.local.directory, path);
    await mkdir(dirname(target), { recursive: true }); await writeFile(target, bytes);
  }
  const publishLocal = (name: string) => {
    const record = { ...fixture.record, name, alias: name, default_context: true };
    fixture.state.catalog = { ...fixture.state.catalog, records: [record], count: 1,
      fetched_at: Date.now(), freshness: { ...fixture.state.catalog.freshness, validated_at: new Date().toISOString() } };
    fixture.state.localView = { ...fixture.state.localView, generation: fixture.state.localView.generation + 1,
      revision: name, entries: [{ id: record.id, record, local: fixture.local, requires: [] }] };
  };
  publishLocal("ui-alpha");
  const config = join(root, "config.json");
  await writeFile(config, JSON.stringify({ skillRoots: [], sources: [fixture.source] }));
  for (const key of environmentKeys) delete process.env[key];
  process.env.CONTEXT_BROKER_CONFIG = config; process.env.CONTEXT_BROKER_HOST = "pi";
  const nativePrompt = async (name: string) => {
    const directory = join(root, name); await mkdir(directory);
    const path = join(directory, "SKILL.md");
    await writeFile(path, "---\nname: " + name + "\ndescription: Native " + name + "\n---\nNative body\n");
    return "<skill><name>" + name + "</name><description>Native " + name + "</description><location>" + path + "</location></skill>";
  };
  const firstPrompt = await nativePrompt("native-first"), nextPrompt = await nativePrompt("native-next");
  const listeners = new Map<string, Array<(event: never, ctx: ExtensionContext) => unknown>>();
  const providers: AutocompleteProvider[] = [], notices: string[] = [];
  const current: AutocompleteProvider = { async getSuggestions() { return null; }, applyCompletion: (lines, cursorLine, cursorCol) => ({ lines, cursorLine, cursorCol }) };
  const ui = { addAutocompleteProvider(factory: (provider: AutocompleteProvider) => AutocompleteProvider) { providers.push(factory(current)); }, notify(message: string) { notices.push(message); } };
  let retired = false, retiredReads = 0;
  const first = new Proxy<ExtensionContext>({ cwd: root, ui, getSystemPrompt: () => firstPrompt,
    sessionManager: { getSessionId: () => "first", getBranch: () => [] } }, {
    get(target, key, receiver) { if (retired) { retiredReads++; throw new Error("Retired context"); } return Reflect.get(target, key, receiver); },
  });
  const next: ExtensionContext = { cwd: root, ui, getSystemPrompt: () => nextPrompt,
    sessionManager: { getSessionId: () => "next", getBranch: () => [] } };
  let metadataTool: NativeSkillSearchDefinition | undefined;
  const api: ExtensionAPI = { on(name, handler) { listeners.set(name, [...listeners.get(name) ?? [], handler as (event: never, ctx: ExtensionContext) => unknown]); },
    registerTool(tool) { if (tool.name === "notion_list") metadataTool = tool; } };
  const emit = async (name: string, ctx: ExtensionContext) => {
    for (const listener of listeners.get(name) ?? []) await listener({ type: name } as never, ctx);
  };
  const registry = new Map<string | undefined, readonly string[]>();
  const adapter = createPiHostAdapter(api, undefined, { inputAvailable: () => true, replace(ctx, records) { registry.set(ctx.sessionManager?.getSessionId?.(), records.map(record => record.name)); } });
  closeSession = () => within(emit("session_shutdown", next), "session cleanup");
  await contextBroker(api, adapter);
  assert.ok(metadataTool); assert.deepEqual(fixture.calls, [], "Registration has no discovery or service work");
  await emit("session_start", first);
  assert.equal(fixture.calls.some(call => ["list", "consume", "read", "service-sync"].includes(call.operation)), false,
    "Ordinary cold startup adopts only the installed local view");
  assert.deepEqual(registry.get("first"), ["ui-alpha"]);
  assert.equal(providers.length, 1);
  const provider = providers[0]!;
  assert.ok((await provider.getSuggestions(["$"], 0, 1))?.items.some(item => item.value === "$ui-alpha@notion"));
  await emit("session_before_switch", first);
  assert.ok((await provider.getSuggestions(["$"], 0, 1))?.items.some(item => item.value === "$native-first"));
  const oldScope = provider.getCompletionScope!();
  publishLocal("refreshed-skill"); retired = true;
  await emit("session_switch", next); await emit("session_start", next);
  assert.notEqual(provider.getCompletionScope!(), oldScope);
  assert.deepEqual(registry.get("next"), ["refreshed-skill"]);
  assert.equal(providers.length, 1, "The editor retains one provider across sessions");
  const replacement = await provider.getSuggestions(["$"], 0, 1);
  assert.ok(replacement?.items.some(item => item.value === "$refreshed-skill@notion"));
  assert.ok(replacement?.items.some(item => item.value === "$native-next"));
  assert.ok(!replacement?.items.some(item => item.value === "$native-first"));
  assert.deepEqual(notices, []); assert.equal(retiredReads, 0);
  assert.ok(fixture.calls.some(call => call.operation === "local-release"), "Actual session replacement releases its old instance");
  const pendingRegistry = Promise.withResolvers<[]>(); let helperRetired = false;
  const merged = buildDollarRegistryForContext({ getSystemPrompt() { if (helperRetired) throw new Error("stale helper ctx"); return nextPrompt; } }, pendingRegistry.promise);
  helperRetired = true; pendingRegistry.resolve([]);
  assert.deepEqual((await merged).map(record => record.name), ["native-next"]);

  // Only an explicit remote query can own a pending catalog producer. Shutdown
  // cancels its consumer immediately and never adopts the delayed result.
  let settled = false;
  fixture.state.list = async options => {
    assert.ok(options.signal); entered.resolve(options.signal);
    try { await release.promise; return fixture.state.catalog; } finally { settled = true; }
  };
  const pending = metadataTool.execute("explicit-pending", { query: "remote", refresh: true }, undefined, undefined, next)
    .then(value => ({ value }), error => ({ error }));
  const signal = await within(entered.promise, "explicit catalog query");
  await closeSession(); assert.equal(signal.aborted, true); assert.equal(settled, false);
  const afterShutdown = notices.slice(); release.resolve();
  const outcome = await within(pending, "cancelled query result");
  assert.ok("error" in outcome); assert.equal(settled, true); assert.deepEqual(notices, afterShutdown);
  assert.equal(retiredReads, 0);
  console.log("Local view menu adoption, session replacement, and explicit remote cancellation passed");
} finally {
  release.resolve(); await closeSession();
  for (const [key, value] of previous) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
}
