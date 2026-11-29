import { readFile, realpath } from "node:fs/promises";
import { basename, dirname, join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import type { ExtensionContext, SkillRecord } from "./types";

/** Pi 1.6's public hooks cannot replace its command registry. Keep the small host
 * bridge here: the actual CLI bundle, one loader array, one publication boundary.
 * No copied files, shadow command map, or system-prompt-only fallback. */
type NativeSkill = {
  name: string; description: string; filePath: string; baseDir: string;
  sourceInfo: { source: string; scope: "temporary"; origin: "top-level" };
  disableModelInvocation: boolean;
};
type Loader = { getSkills(): { skills: NativeSkill[] }; updateSkillsFromPaths(...args: unknown[]): unknown };
type Session = {
  sessionManager: object; resourceLoader: Loader;
  _promptPreflightCount: number;
  getActiveToolNames(): string[]; _rebuildSystemPrompt(names: string[]): unknown;
  _buildRuntime(...args: unknown[]): unknown;
};
type Mode = { session: Session; setupAutocompleteProvider(...args: unknown[]): unknown };
type Runtime = {
  AgentSession: { prototype: Session };
  DefaultResourceLoader: { prototype: Loader };
  InteractiveMode: { prototype: Mode };
};
type Projection = { skills: NativeSkill[]; owned: WeakSet<object>; roots: string[] };
type BridgeState = {
  sessions: WeakMap<object, Session>; modes: WeakMap<object, Mode>;
  projections: WeakMap<Loader, Projection>; installed: boolean;
};
const marker = Symbol.for("context-broker.pi-local-catalog.v1");
const source = "extension:context-broker-local-store";
const fail = () => Object.assign(new Error("Pi 1.6.0 local catalog bridge is unavailable; install the paired supported Pi runtime."), { code: "HOST_LOCAL_CATALOG_UNSUPPORTED" });
const object = (value: unknown): value is Record<PropertyKey, unknown> => value !== null && typeof value === "object";
function project(loader: Loader, view: Projection): void {
  const list = loader.getSkills().skills;
  if (!Array.isArray(list)) throw fail();
  const kept = list.filter(skill => !view.owned.has(skill) && skill.sourceInfo?.source !== source
    && !view.roots.some(root => resolve(skill.filePath).startsWith(root + sep))
    && !view.skills.some(managed => resolve(managed.filePath) === resolve(skill.filePath)));
  const names = new Set(kept.map(skill => skill.name));
  for (const skill of view.skills) {
    if (names.has(skill.name)) throw Object.assign(new Error("Managed and ordinary skills have the same native name: " + skill.name), { code: "SOURCE_HOST_NAME_CONFLICT" });
    names.add(skill.name);
  }
  list.splice(0, list.length, ...kept, ...view.skills);
}
export type PiLocalCatalog = {
  replace(ctx: ExtensionContext, records: readonly SkillRecord[], roots: readonly string[]): void;
  inputAvailable(ctx: ExtensionContext): boolean;
};
export function bindPiLocalCatalog(runtime: Runtime, state: BridgeState): PiLocalCatalog {
  if (!state.installed) {
    const build = runtime.AgentSession.prototype._buildRuntime;
    const update = runtime.DefaultResourceLoader.prototype.updateSkillsFromPaths;
    const setup = runtime.InteractiveMode.prototype.setupAutocompleteProvider;
    if (![build, update, setup, runtime.AgentSession.prototype._rebuildSystemPrompt].every(value => typeof value === "function")) throw fail();
    // The same runtime construction boundary runs at startup and /reload.
    // Reload does not call bindExtensions again on an existing AgentSession.
    runtime.AgentSession.prototype._buildRuntime = function (...args) {
      state.sessions.set(this.sessionManager, this);
      return build.apply(this, args);
    };
    runtime.DefaultResourceLoader.prototype.updateSkillsFromPaths = function (...args) {
      const result = update.apply(this, args), view = state.projections.get(this);
      if (view) project(this, view);
      return result;
    };
    runtime.InteractiveMode.prototype.setupAutocompleteProvider = function (...args) {
      state.modes.set(this.session.sessionManager, this);
      return setup.apply(this, args);
    };
    state.installed = true;
  }
  return {
    inputAvailable(ctx) {
      const session = ctx.sessionManager && state.sessions.get(ctx.sessionManager);
      if (!session || !Number.isSafeInteger(session._promptPreflightCount) || session._promptPreflightCount < 0) throw fail();
      // Pi's isIdle excludes asynchronous prompt preflight. A second RPC input
      // must not replace V while the first accepted input is still expanding.
      return session._promptPreflightCount <= 1;
    },
    replace(ctx, records, roots) {
      const session = ctx.sessionManager && state.sessions.get(ctx.sessionManager);
      if (!session) throw fail();
      const loader = session.resourceLoader, previous = state.projections.get(loader);
      const skills: NativeSkill[] = records.map(record => ({
        name: (record.token ?? record.name).replace(/[^a-z0-9-]/g, "-"),
        description: record.description, filePath: record.path, baseDir: dirname(record.path),
        sourceInfo: { source, scope: "temporary", origin: "top-level" }, disableModelInvocation: false,
      }));
      const view: Projection = { skills, roots: [...new Set([...(previous?.roots ?? []), ...roots.map(root => resolve(root))])], owned: previous?.owned ?? new WeakSet() };
      for (const skill of skills) view.owned.add(skill);
      // Validate the candidate before changing the ownership record.
      project(loader, view);
      state.projections.set(loader, view);
      session._rebuildSystemPrompt(session.getActiveToolNames());
      state.modes.get(session.sessionManager)?.setupAutocompleteProvider();
    },
  };
}
export async function installPiLocalCatalog(): Promise<PiLocalCatalog> {
  const globals = globalThis as Record<PropertyKey, unknown>;
  let value = globals[marker];
  if (value === undefined) {
    value = { sessions: new WeakMap(), modes: new WeakMap(), projections: new WeakMap(), installed: false } satisfies BridgeState;
    globals[marker] = value;
  }
  if (!object(value) || !(value.sessions instanceof WeakMap) || !(value.modes instanceof WeakMap)
    || !(value.projections instanceof WeakMap) || typeof value.installed !== "boolean") throw fail();
  const state = value as BridgeState;
  // "." exports unbundled constructors. CLI and RPC use bundle/index.js; patching
  // the public export would silently patch a different class.
  // Resolve the running executable, not a package beside Broker. Pi's extension
  // import alias and npm's dependency lookup do not prove constructor identity.
  const entry = process.argv[1] && await realpath(process.argv[1]);
  if (!entry || !["cli.js", "rpc-entry.js"].includes(basename(entry)) || basename(dirname(entry)) !== "bundle") throw fail();
  const root = dirname(dirname(dirname(entry)));
  const manifest: unknown = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
  if (!object(manifest) || manifest.name !== "@earendil-works/pi-coding-agent" || manifest.version !== "1.6.0") throw fail();
  const runtime = await import(pathToFileURL(join(root, "dist/bundle/index.js")).href) as Runtime;
  return bindPiLocalCatalog(runtime, state);
}

