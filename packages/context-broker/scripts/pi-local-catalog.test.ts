import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { bindPiLocalCatalog } from "../src/pi-local-catalog";
import { piNativeBody, restorePiNativeBody } from "../src/pi-native-body";
import { sourceBodyLoaded, sourceDeliveryReceipt, withSessionSourceReceipts } from "../src/session-source-snapshot";
import type { AgentMessage, ExtensionContext, ProjectedSessionEntry, SkillRecord } from "../src/types";

const hash = (value: string) => createHash("sha256").update(value).digest("hex");
type Skill = { name: string; description: string; filePath: string; baseDir: string; sourceInfo: { source: string; scope: "temporary"; origin: "top-level" }; disableModelInvocation: boolean };
function runtimeFixture(boundary: "startup" | "reload" = "startup") {
  class Loader {
    value = { skills: [] as Skill[] };
    getSkills() { return this.value; }
    updateSkillsFromPaths(...args: unknown[]) { this.value = { skills: args[0] as Skill[] }; }
  }
  class Session {
    sessionManager = {};
    _promptPreflightCount = 0;
    resourceLoader = new Loader();
    promptSkills: string[] = [];
    _buildRuntime() {}
    getActiveToolNames() { return ["read"]; }
    _rebuildSystemPrompt() { this.promptSkills = this.resourceLoader.getSkills().skills.map(skill => skill.filePath); }
  }
  class Mode {
    menu: string[] = [];
    constructor(readonly session: Session) {}
    setupAutocompleteProvider() { this.menu = this.session.resourceLoader.getSkills().skills.map(skill => skill.name); }
  }
  const state = { sessions: new WeakMap(), modes: new WeakMap(), projections: new WeakMap(), installed: false };
  const session = new Session(), mode = new Mode(session);
  if (boundary === "reload") session._buildRuntime();
  const bridge = bindPiLocalCatalog({ AgentSession: Session, DefaultResourceLoader: Loader, InteractiveMode: Mode }, state);
  if (boundary === "startup") session._buildRuntime();
  mode.setupAutocompleteProvider();
  const ctx = { sessionManager: session.sessionManager } as ExtensionContext;
  const skill = (name: string, filePath: string): Skill => ({ name, description: name, filePath, baseDir: filePath.slice(0, -9), sourceInfo: { source: "local", scope: "temporary", origin: "top-level" }, disableModelInvocation: false });
  const record = (name: string, path: string) => ({ name, description: name, path } as SkillRecord);
  return { bridge, session, mode, ctx, skill, record };
}

test("first reload adopts an existing session through the same runtime boundary as startup", () => {
  const f = runtimeFixture("reload"), manager = f.session.sessionManager;
  f.session.resourceLoader.updateSkillsFromPaths([f.skill("ordinary", "/ordinary/SKILL.md")]);
  expect(() => f.bridge.replace(f.ctx, [f.record("current", "/store/current/SKILL.md")], [])).toThrow("local catalog bridge is unavailable");
  f.session._buildRuntime();
  f.bridge.replace(f.ctx, [f.record("current", "/store/current/SKILL.md")], []);
  expect(f.session.sessionManager).toBe(manager);
  expect(f.mode.menu).toEqual(["ordinary", "current"]);
  expect(f.session.promptSkills).toEqual(["/ordinary/SKILL.md", "/store/current/SKILL.md"]);
});

test("one native registry removes managed symlinks and refreshes prompt and completion together", () => {
  const f = runtimeFixture(), ordinary = f.skill("ordinary", "/ordinary/SKILL.md");
  f.session.resourceLoader.updateSkillsFromPaths([ordinary, f.skill("old", "/managed/old/SKILL.md")]);
  f.bridge.replace(f.ctx, [f.record("current", "/store/current/SKILL.md")], ["/managed"]);
  expect(f.mode.menu).toEqual(["ordinary", "current"]);
  expect(f.session.promptSkills).toEqual(["/ordinary/SKILL.md", "/store/current/SKILL.md"]);
  f.bridge.replace(f.ctx, [f.record("next", "/store/next/SKILL.md")], ["/managed-next"]);
  expect(f.mode.menu).toEqual(["ordinary", "next"]);
  f.session.resourceLoader.updateSkillsFromPaths([ordinary, f.skill("old", "/managed/old/SKILL.md"), f.skill("next", "/managed-next/next/SKILL.md")]);
  expect(f.session.resourceLoader.getSkills().skills.map(skill => skill.name)).toEqual(["ordinary", "next"]);
  expect(f.session.resourceLoader.getSkills().skills[1].filePath).toBe("/store/next/SKILL.md");
});

test("a native name collision keeps the last complete catalog and ordinary skill", () => {
  const f = runtimeFixture();
  f.session.resourceLoader.updateSkillsFromPaths([f.skill("ordinary", "/ordinary/SKILL.md")]);
  f.bridge.replace(f.ctx, [f.record("accepted", "/store/accepted/SKILL.md")], []);
  expect(() => f.bridge.replace(f.ctx, [f.record("ordinary", "/store/conflict/SKILL.md")], [])).toThrow("same native name");
  expect(f.mode.menu).toEqual(["ordinary", "accepted"]);
  expect(f.session.promptSkills).toEqual(["/ordinary/SKILL.md", "/store/accepted/SKILL.md"]);
  expect(f.session.resourceLoader.getSkills().skills.map(skill => skill.name)).toEqual(["ordinary", "accepted"]);
});

test("overlapping input preflight cannot admit another native catalog", () => {
  const f = runtimeFixture();
  expect(f.bridge.inputAvailable(f.ctx)).toBe(true);
  f.session._promptPreflightCount = 1;
  expect(f.bridge.inputAvailable(f.ctx)).toBe(true);
  f.session._promptPreflightCount = 2;
  expect(f.bridge.inputAvailable(f.ctx)).toBe(false);
  f.session._promptPreflightCount = 1;
  expect(f.bridge.inputAvailable(f.ctx)).toBe(true);
});

test.each([
  "\ufeff---\r\nname: exact\r\n---\r\n\r\n正文 <xml> & 😀\r\nsecond\rthird\r\n",
  "plain body\r\n",
  "---\nname: empty\n---\n",
])("native expansion proves its original bytes without sending a second root body", body => {
  const projected = piNativeBody(body);
  expect(restorePiNativeBody(projected.body, projected.remainder)).toBe(body);
  const record = { source: "filesystem", sourceId: "local", name: "exact", path: "/store/exact/SKILL.md", body } as SkillRecord;
  const prompt = `<skill name="exact" location="/store/exact/SKILL.md">\nReferences are relative to /store/exact.\n\n${projected.body}\n</skill>\n\napply`;
  const proof = sourceDeliveryReceipt(record, prompt, "pi-native");
  expect(proof).toBeDefined();
  const messages: AgentMessage[] = [{ role: "user", content: prompt }, { role: "custom", customType: "context-broker", content: [],
    details: { nativePromptSha256: hash(prompt), records: [proof] } }];
  expect(sourceBodyLoaded(messages, record)).toBe(true);
  expect(sourceBodyLoaded([{ ...messages[0]!, content: prompt + "changed" }, messages[1]!], record)).toBe(false);
  if (projected.body) {
    const altered = prompt.replace(projected.body, "different body");
    expect(sourceBodyLoaded([{ role: "user", content: altered }, { ...messages[1]!, details: { nativePromptSha256: hash(altered), records: [proof] } }], record)).toBe(false);
  }
});

test("a persisted native user edit retires its old empty before-start receipt", () => {
  const original = "native root", edited = original + "\n\nrequired instructions";
  const old: AgentMessage = { role: "custom", customType: "context-broker", content: [], details: { nativePromptSha256: hash(original), records: [] } };
  const data = { nativePromptSha256: hash(edited), records: [] };
  const entries = [{ sourceEntry: { type: "custom", customType: "context-broker", id: "receipt", data }, messages: [] }] as ProjectedSessionEntry[];
  const messages = withSessionSourceReceipts([{ role: "user", content: edited }, old], entries);
  expect(messages).toEqual([{ role: "user", content: edited }, { role: "custom", customType: "context-broker", content: [], details: data }]);
});
