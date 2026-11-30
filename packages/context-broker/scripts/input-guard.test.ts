import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import contextBroker, { configuredRules, parseInvocations, matchDiscoveryRecord } from "../src/index";
import { createPiHostAdapter } from "../src/pi-host-adapter";
import { activeNotionSession } from "./fixtures/active-notion-session";
import { softMissRegressions } from "./soft-miss-regressions.test";
import type { ExtensionAPI, SkillRecord } from "../src/types";
import type { HostCapabilities } from "../src/host-adapter";

async function localAdmissionRegressions(_root: string): Promise<void> {
  const remote = new Set(["list", "consume", "read", "read-resources", "content-search", "source-members", "service-sync"]);
  const h = await activeNotionSession({ warmCatalog: false });
  try {
    assert.equal(h.f.calls.some(call => remote.has(call.operation)), false,
      "Cold session admission uses the local view and reserves references without remote discovery");
    for (const text of ["ordinary first turn", "Code: `$root@notion`", "```text\n$root@notion\n```", "\\$root@notion", "Amounts 10 and variable `$HOME`"]) {
      const start = h.f.calls.length, turn = await h.turn(text);
      assert.equal(turn.provider, true); assert.equal(turn.error, undefined);
      assert.equal(h.f.calls.slice(start).some(call => remote.has(call.operation)), false,
        "Ordinary input and literal examples cannot start remote Skill work");
      assert.equal(JSON.stringify(turn.payload).includes(h.record("root").body!.trim()), false);
    }
    const held = Promise.withResolvers<void>(), entered = Promise.withResolvers<void>();
    const list = h.f.state.list.bind(h.f.state);
    h.f.state.list = async options => { entered.resolve(); await held.promise; return list(options); };
    const controller = new AbortController();
    const pending = h.tool("notion_list").execute("explicit-held", {}, controller.signal, undefined, h.ctx).catch(error => error);
    await entered.promise;
    const ordinary = await h.turn("Continue ordinary conversation while explicit discovery is pending.");
    assert.equal(ordinary.provider, true); assert.equal(ordinary.error, undefined);
    controller.abort();
    assert.equal((await pending).code, "SOURCE_ACTIVATION_CANCELLED");
    const branch = JSON.stringify(h.branch);
    held.resolve(); await new Promise(resolve => setImmediate(resolve));
    assert.equal(JSON.stringify(h.branch), branch, "A cancelled explicit discovery cannot publish a selection later");
  } finally { await h.close(); }
  for (const boundary of ["cancel", "session"] as const) {
    const selected = await activeNotionSession();
    const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
    try {
      selected.f.state.consume = async input => { entered.resolve(); await release.promise; return selected.ready(input); };
      const controller = new AbortController();
      const pending = selected.tool("notion_use").execute("late-body", { ref: selected.record("root").ref }, controller.signal, undefined, selected.ctx)
        .then(value => ({ value }), error => ({ error }));
      await entered.promise;
      if (boundary === "cancel") controller.abort();
      else await selected.emit("session_before_switch");
      const result = await pending;
      assert.ok("error" in result, "Cancelled acquisition must settle before its producer");
      const branch = JSON.stringify(selected.branch);
      release.resolve(); await new Promise(resolve => setImmediate(resolve));
      assert.equal(JSON.stringify(selected.branch), branch);
      assert.equal(selected.selected().scopes.size, 0, "No late graph becomes an accepted task selection");
    } finally { release.resolve(); await selected.close(); }
  }
  for (const code of ["RATE_LIMITED", "NOTION_UNAVAILABLE", "ACCESS_DENIED", "CURRENT_SOURCE_NOT_READY"]) {
    const failed = await activeNotionSession({ warmCatalog: false });
    try {
      failed.f.state.list = async () => { throw Object.assign(new Error("Controlled discovery failure"), { code }); };
      const result = await failed.tool("notion_list").execute("explicit-failed", { refresh: true }, undefined, undefined, failed.ctx);
      assert.ok(JSON.stringify(result).includes(code));
      const ordinary = await failed.turn("Continue without unavailable remote Skills.");
      assert.equal(ordinary.provider, true); assert.equal(ordinary.error, undefined); assert.equal(ordinary.aborts, 0);
      assert.equal(JSON.stringify(ordinary.payload).includes(failed.record("root").body!.trim()), false);
      assert.equal(failed.f.calls.some(call => call.operation === "consume" || call.operation === "local-consume"), false);
    } finally { await failed.close(); }
  }
}

const root = await realpath(await mkdtemp(join(tmpdir(), "broker-input-guard-")));
try {
  let registered = 0;
  const api: ExtensionAPI = { on() { registered++; } };
  await assert.rejects(contextBroker({ ...api, pi: {} } as unknown as ExtensionAPI), { code: "HOST_UNSUPPORTED" });
  const invalid = { ...createPiHostAdapter(api), paths: { host: "omp" } } as unknown as HostCapabilities;
  await assert.rejects(contextBroker(api, invalid), { code: "HOST_UNSUPPORTED" });
  assert.equal(registered, 0, "A foreign host cannot enter through the Pi manifest fallback or an injected adapter");
  await localAdmissionRegressions(root);
  const rules = configuredRules({});
  for (const text of ["`$missing@unknownsource`", "```text\n$missing@unknownsource\n```", "~~~\n$missing@unknownsource\n~~~", "\\$missing@unknownsource", "prefix$missing@unknownsource", "``a `$missing@unknownsource` b``"]) {
    assert.deepEqual(parseInvocations(text, rules), [], `Literal example must not execute: ${text}`);
  }
  for (const ref of ["设计@notion", "namespace/design", "design@scope", "design@id@scope"]) {
    assert.equal(parseInvocations(`Use $${ref} please`, rules)[0]?.query, ref);
  }
  assert.equal(parseInvocations("\\\\$design@scope", rules).length, 0, "An attached escaped-backslash sequence is not a standalone invocation");
  assert.equal(parseInvocations("中文😀正文$design@scope，请执行", rules)[0]?.query, "design@scope", "A candidate accepted after Chinese prose must also activate on submission");
  const selected = { name: "设计", selectionToken: "设计@notion", token: "namespace/design" } as SkillRecord;
  assert.equal(matchDiscoveryRecord("设计@notion", [selected]).decision, "inject");
  assert.equal(matchDiscoveryRecord("namespace/design", [selected]).decision, "inject");

  await softMissRegressions(root);
  console.log("input guard behavior ok: Pi-only entry boundary, local admission, cancellation, literal input and source failures");
} finally {
  if (process.platform === "darwin") execFileSync("/usr/bin/trash", [root]);
}
