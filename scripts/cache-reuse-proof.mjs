import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, realpath } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { assertWireSources } from './provider-body-contract.mjs';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const time = value => { const result = Date.parse(value); assert.ok(Number.isFinite(result), 'A real completion time is required'); return result; };
const inside = (root, path) => { const local = relative(root, path); return local !== '..' && !local.startsWith('..' + sep) && !isAbsolute(local); };

export function validateImmediateReuseConfig(value) {
  assert.ok(value && typeof value === 'object' && !Array.isArray(value), 'immediateReuse must bind the actual first result');
  assert.deepEqual(Object.keys(value), ['result']);
  const ref = value.result;
  assert.ok(ref && typeof ref === 'object' && !Array.isArray(ref));
  assert.ok(Object.keys(ref).every(key => ['path', 'bytes', 'sha256'].includes(key)));
  assert.ok(typeof ref.path === 'string' && isAbsolute(ref.path) && resolve(ref.path) === ref.path);
  assert.match(ref.sha256 ?? '', /^[a-f0-9]{64}$/u);
  if (Object.hasOwn(ref, 'bytes')) assert.ok(Number.isSafeInteger(ref.bytes) && ref.bytes > 0);
  return { result: { ...ref } };
}

export function completeGraph(event, target, opt) {
  assert.equal(event.value?.status, 'ready', 'Skill consumption must complete');
  const graph = event.value.preparation;
  assert.equal(graph?.status, 'ready');
  assert.equal(graph.roots.length, 1);
  const prepared = graph.nodes.filter(node => node.state === 'prepared');
  const root = prepared.find(node => node.id === graph.roots[0].id);
  assert.ok(root);
  assert.equal(root.record?.locator?.page_id, target.page, 'Actual graph root must match the live selection');
  assert.equal(root.record?.locator?.library_id, opt.library);
  const required = new Set([...graph.roots.map(node => node.id), ...graph.required_closure]);
  assert.deepEqual([...new Set(prepared.map(node => node.id))].sort(), [...required].sort(), 'Every root and transitive Requires body must be prepared');
  assert.equal(prepared.length, required.size, 'Prepared node identities must be unique');
  for (const edge of graph.required) assert.ok(required.has(edge.from) && required.has(edge.to));
  for (const node of prepared) {
    assert.ok(typeof node.content === 'string' && node.content.length > 0);
    assert.equal(Buffer.byteLength(node.content), node.bytes);
    assert.equal(hash(node.content), node.body_sha256);
    assert.equal(node.binding.body_sha256, node.body_sha256);
    assert.ok(node.binding.scope && node.binding.snapshot_id);
    assert.ok(Number.isFinite(Date.parse(node.freshness?.validated_at)), 'Actual validation timestamp is required');
    assert.equal(node.freshness.max_age_ms, opt.maxAgeMs);
    assert.equal(node.freshness.stale, false);
    assert.ok(node.freshness.age_ms >= 0 && node.freshness.age_ms < opt.maxAgeMs);
    for (const child of node.required) assert.ok(required.has(child.id), 'An actual required edge is missing from the graph');
  }
  return { graph, prepared, root };
}

export function cacheGraph(graph, prepared) {
  return { scope: graph.scope, required: graph.required, roots: graph.roots, required_closure: graph.required_closure,
    nodes: prepared.map(node => ({ id: node.id, ref: node.ref, source: node.source, bytes: node.bytes,
      body_sha256: node.body_sha256, binding_scope: node.binding.scope, snapshot_id: node.binding.snapshot_id,
      version_id: node.binding.version_id, freshness: node.freshness })) };
}

/** Bind provider envelopes to this session's selected references, not just equal body bytes. */
export function selectedWireBodies(prepared, branch) {
  assert.ok(Array.isArray(branch));
  const events = branch.filter(row => row.type === 'custom' && row.customType === 'context-broker-short-ref').map(row => row.data);
  const refs = new Map();
  for (const event of events) {
    assert.equal(event.version, 1);
    assert.ok(!refs.has(event.ref), 'Ambiguous session short reference');
    refs.set(event.ref, event.target);
  }
  return prepared.map(node => {
    assert.equal(node.ref, node.binding.ref, 'The delivered node must retain its selected ref');
    assert.equal(node.record.id, node.id);
    const matches = [...refs].filter(([, target]) => target?.kind === 'selected' && target.identity?.id === node.id
      && target.ref === node.ref && target.snapshot_id === node.binding.snapshot_id
      && target.version_id === node.binding.version_id && target.body_sha256 === node.body_sha256
      && target.identity.scope === node.binding.scope && target.identity.source === 'notion'
      && target.identity.locator?.page_id === node.record.locator.page_id
      && target.identity.locator?.library_id === node.record.locator.library_id);
    assert.equal(matches.length, 1, 'Require one actual selected session reference for each delivered node');
    assert.match(matches[0][0], /^sr:S[A-Za-z0-9_-]{22}$/u);
    return { text: node.content, bytes: node.bytes, sha256: node.body_sha256, ref: matches[0][0], name: node.record.name };
  });
}

/** Read the completed consumption envelope only. Manager/Store admission remains the first action's responsibility. */
export async function loadImmediateReuse(value, opt, { now = Date.now() } = {}) {
  const binding = validateImmediateReuseConfig(value), directory = dirname(binding.result.path), files = [];
  const read = async (ref, parse = JSON.parse) => {
    assert.ok(isAbsolute(ref.path) && inside(directory, ref.path), 'First evidence must remain in its owned result directory');
    assert.equal(await realpath(ref.path), ref.path, 'First evidence must not redirect through a symlink');
    const bytes = await readFile(ref.path), actual = { path: ref.path, bytes: bytes.length, sha256: hash(bytes) };
    if (ref.sha256 !== undefined) assert.equal(actual.sha256, ref.sha256, 'First evidence hash changed');
    if (ref.bytes !== undefined) assert.equal(actual.bytes, ref.bytes, 'First evidence length changed');
    files.push(actual); return parse(bytes.toString('utf8'));
  };
  const first = await read(binding.result);
  assert.equal(first.version, 1); assert.equal(first.kind, 'ordinary-pi-first-reference');
  assert.equal(first.status, 'consumer_path_passed', 'The first consumption must have actually passed');
  assert.equal(first.target?.library, opt.library); assert.equal(first.target?.query, opt.query);
  assert.match(first.target.page ?? '', /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u);
  const literal = '$' + opt.query + '@notion';
  assert.ok(typeof first.input === 'string' && first.input.startsWith(literal + ' '), 'Use the actual source-qualified first input');
  assert.deepEqual(first.input.match(/\$[^\s]+/gu), [literal], 'Ambiguous first input');
  assert.equal(first.launch?.cwd, opt.cwd); assert.equal(first.launch.normal_extensions_and_skills, true);
  const selection = { selection: literal.slice(1), kind: 'skill', source: 'notion', page: first.target.page };
  const proof = completeGraph({ value: { status: 'ready', preparation: first.consume?.graph } }, selection, opt);
  assert.equal(proof.root.record.alias, opt.query);
  assert.equal(proof.root.record.locator.skill_id, first.target.skill);
  assert.equal(proof.graph.roots[0].ref, proof.root.ref);
  for (const node of proof.prepared) {
    const ref = new URL(node.ref);
    assert.equal(ref.protocol, 'skill:'); assert.equal(ref.hostname, node.record.locator.skill_id);
    assert.equal(ref.searchParams.get('library'), node.record.locator.library_id);
    assert.equal(ref.searchParams.get('snapshot'), node.binding.snapshot_id);
  }
  const host = first.observed_host;
  assert.ok(Number.isSafeInteger(host?.pid) && host.pid > 0);
  assert.equal(host.observed_exit, true); assert.equal(host.exit_code, 0);
  for (const key of ['entry', 'node']) {
    assert.ok(typeof host[key]?.realpath === 'string' && isAbsolute(host[key].realpath));
    assert.match(host[key].sha256 ?? '', /^[a-f0-9]{64}$/u);
  }
  assert.equal(host.package?.name, '@earendil-works/pi-coding-agent');
  assert.ok(typeof host.package.version === 'string' && isAbsolute(host.package.root));
  assert.match(host.package.manifest?.sha256 ?? '', /^[a-f0-9]{64}$/u);
  assert.equal(first.initial_session?.messageCount, 0);
  assert.equal(first.initial_session.isStreaming, false); assert.equal(first.initial_session.isCompacting, false);
  assert.ok(first.initial_session.sessionId && first.initial_session.sessionFile);
  assert.equal(first.final_session?.sessionId, first.initial_session.sessionId);
  assert.equal(first.final_session.sessionFile, first.initial_session.sessionFile);
  assert.equal(first.final_session.isStreaming, false); assert.equal(first.final_session.isCompacting, false);
  assert.equal(first.final_session.pendingMessageCount, 0);
  const started = time(first.started_at), prompted = time(first.prompt_completed_at), completed = time(first.completed_at);
  assert.ok(started <= prompted && prompted <= completed && completed <= now && now - prompted < 300000,
    'First result is expired, future-dated, or out of order');
  const lifecycle = await read({ path: join(directory, 'lifecycle.json') });
  assert.equal(lifecycle.length, 2);
  assert.equal(lifecycle[0].event, 'spawn'); assert.equal(lifecycle[1].event, 'close');
  assert.ok(lifecycle.every(row => row.pid === host.pid));
  assert.equal(lifecycle[1].code, 0); assert.equal(lifecycle[1].signal, null);
  assert.ok(BigInt(lifecycle[1].monotonicNs) >= BigInt(lifecycle[0].monotonicNs));
  const rows = text => text.split('\n').filter(Boolean).map(JSON.parse);
  const processes = await read({ path: join(directory, 'processes.jsonl') }, rows);
  assert.equal(processes.length, 2);
  assert.deepEqual(processes.map(row => row.event), ['spawn', 'close']);
  for (const row of processes) {
    assert.equal(row.pid, host.pid); assert.equal(row.cwd, opt.cwd); assert.deepEqual(row.args, first.launch.args);
  }
  assert.equal(processes[1].observedExit, true); assert.equal(processes[1].code, 0); assert.equal(processes[1].signal, null);
  assert.ok(time(processes[1].at) <= completed && time(processes[1].at) >= prompted);
  const settled = first.sdk_settlement;
  assert.equal(settled?.status, 'settled'); assert.deepEqual(settled.pending_ids, []); assert.deepEqual(settled.errors, []);
  const sdk = await read({ path: settled.source_path, bytes: settled.observed_bytes, sha256: settled.observed_sha256 }, rows);
  const pending = new Map(), ended = new Set();
  for (const event of sdk) {
    assert.equal(event.observer_pid, host.pid); assert.equal(event.pid, host.pid);
    assert.ok(typeof event.id === 'string' && event.id.length > 0);
    if (event.event === 'start') { assert.ok(!pending.has(event.id) && !ended.has(event.id)); pending.set(event.id, event.operation); }
    else { assert.equal(event.event, 'end'); assert.equal(pending.get(event.id), event.operation); pending.delete(event.id); ended.add(event.id); }
  }
  assert.equal(pending.size, 0); assert.ok(ended.size > 0);
  assert.ok(sdk.some(event => event.event === 'end' && event.operation === 'consume' && event.id === first.consume.request_id));
  const session = await read({ path: join(directory, 'native-session.jsonl') }, rows);
  assert.equal(session[0]?.type, 'session'); assert.equal(session[0].id, first.initial_session.sessionId);
  const bodies = selectedWireBodies(proof.prepared, session);
  assert.equal(first.provider?.kind, 'controlled-loopback'); assert.equal(first.provider.all_complete_bodies_present, true);
  assert.ok(Array.isArray(first.provider.requests) && first.provider.requests.length > 0);
  for (const ref of first.provider.requests) {
    assert.match(ref.sha256 ?? '', /^[a-f0-9]{64}$/u); assert.ok(Number.isSafeInteger(ref.bytes) && ref.bytes > 0);
    assertWireSources(await read(ref), bodies);
  }
  assert.deepEqual(first.serializer, first.provider.actual_installed_serializer);
  assert.ok(first.serializer?.serializer?.sha256 && first.serializer?.api_package?.sha256, 'Actual installed serializer identity is required');
  for (const node of proof.prepared) assert.ok(time(node.freshness.validated_at) <= prompted);
  return { first, selection, graph: cacheGraph(proof.graph, proof.prepared), files, prompt: first.input };
}

export async function verifyImmediateReuseFiles(delivery) {
  for (const ref of delivery.files) {
    const bytes = await readFile(ref.path);
    assert.equal(bytes.length, ref.bytes); assert.equal(hash(bytes), ref.sha256, 'First evidence changed during reuse');
  }
}

const stable = graph => graph.nodes.map(node => ({ id: node.id, ref: node.ref, bytes: node.bytes,
  body_sha256: node.body_sha256, binding_scope: node.binding_scope, snapshot_id: node.snapshot_id, version_id: node.version_id,
  validated_at: node.freshness.validated_at, max_age_ms: node.freshness.max_age_ms,
  profile_fingerprint: node.freshness.profile_fingerprint, current_eligibility_max_age_ms: node.freshness.current_eligibility_max_age_ms,
})).sort((a, b) => a.id.localeCompare(b.id));

/** Apply the immediate contract as soon as each consumption process closes. */
export function validateImmediateConsumption(delivery, phase) {
  const { first, graph } = delivery;
  assert.ok(['A', 'B'].includes(phase.phase));
  assert.equal(phase.status, 'passed');
  assert.equal(phase.host.observed_exit, true); assert.equal(phase.host.exit_code, 0);
  for (const key of ['entry', 'package', 'node']) assert.deepEqual(phase.host[key], first.observed_host[key], 'First and reuse must use the same observed Pi/runtime');
  assert.notEqual(phase.host.pid, first.observed_host.pid);
  assert.notEqual(phase.initial_session.sessionId, first.initial_session.sessionId);
  assert.notEqual(phase.initial_session.sessionFile, first.initial_session.sessionFile);
  assert.ok(time(phase.started_at) >= time(first.completed_at) && time(phase.completed_at) >= time(phase.started_at));
  assert.ok(time(phase.completed_at) - time(first.prompt_completed_at) < 300000, 'Reuse must complete within five minutes of first prompt completion');
  assert.equal(phase.input, first.input, 'Reuse must submit the original ordinary literal');
  assert.equal(phase.http.all_target_requests, 0, 'Immediate reuse must not issue any target Source HTTP');
  assert.equal(phase.http.sdk_requests, 0, 'Immediate reuse must not refresh directory or metadata');
  assert.equal(phase.consume.http_requests, 0);
  assert.ok(phase.graph.nodes.every(node => node.source === 'local_cache'));
  for (const node of phase.graph.nodes) {
    const original = graph.nodes.find(item => item.id === node.id);
    assert.ok(original);
    assert.deepEqual([original.freshness.policy, original.freshness.policy_source], ['refresh', 'product']);
    assert.deepEqual([node.freshness.policy, node.freshness.policy_source], ['default', 'product']);
  }
  for (const key of ['scope', 'roots', 'required', 'required_closure']) assert.deepEqual(phase.graph[key], graph[key]);
  assert.deepEqual(stable(phase.graph), stable(graph), 'Reuse changed the first body, ref, version, snapshot, or validation time');
}

export function validateImmediateReuse(delivery, d, a, b) {
  const { first, selection } = delivery;
  assert.deepEqual(d.selection, selection, 'Post-consumption find must confirm the actual first selection');
  const phases = [a, b, d];
  assert.deepEqual(phases.map(phase => phase.phase), ['A', 'B', 'D']);
  assert.equal(new Set([first.observed_host.pid, ...phases.map(phase => phase.host.pid)]).size, 4);
  assert.equal(new Set([first.initial_session.sessionId, ...phases.map(phase => phase.initial_session.sessionId)]).size, 4);
  assert.equal(new Set([first.initial_session.sessionFile, ...phases.map(phase => phase.initial_session.sessionFile)]).size, 4);
  let previous = time(first.completed_at);
  for (const phase of phases) {
    assert.equal(phase.host.observed_exit, true); assert.equal(phase.host.exit_code, 0);
    for (const key of ['entry', 'package', 'node']) assert.deepEqual(phase.host[key], first.observed_host[key], 'First and reuse must use the same observed Pi/runtime');
    assert.ok(time(phase.started_at) >= previous && time(phase.completed_at) >= time(phase.started_at), 'Require F close, A close, B close, then D');
    previous = time(phase.completed_at);
  }
  for (const phase of [a, b]) validateImmediateConsumption(delivery, phase);
  const elapsed = time(b.completed_at) - time(first.prompt_completed_at);
  assert.ok(elapsed >= 0 && elapsed < 300000, 'B must complete within five minutes of first prompt completion');
  return { status: 'passed', B_minus_first_prompt_completed_ms: elapsed, first_result: delivery.files[0], order: ['F', 'A', 'B', 'D'] };
}
