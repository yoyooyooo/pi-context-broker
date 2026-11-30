import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, writeFile, mkdir, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { completeGraph, findSelection, runCacheSequence, validateCacheConfig, validateCacheReuse } from './verify-pi-daily-cache.mjs';
import { cacheGraph, loadImmediateReuse, selectedWireBodies, validateImmediateReuse, verifyImmediateReuseFiles } from './cache-reuse-proof.mjs';
import { captureGitAttribution, classifyGitObservations } from './ordinary-pi-git-attribution.mjs';

const library = '00000000-0000-4000-8000-000000000001';
const page = '00000000-0000-4000-8000-000000000002';
const hash = value => createHash('sha256').update(value).digest('hex');
const fresh = () => ({ validated_at: '2026-01-01T00:00:00.000Z', max_age_ms: 300000,
  age_ms: 1000, stale: false, current_eligibility_max_age_ms: 300000 });
function graph() {
  const node = (id, content, required) => ({ id, state: 'prepared', source: 'local_cache',
    record: { locator: { page_id: id === 'root' ? page : '00000000-0000-4000-8000-000000000003', library_id: library } },
    content, bytes: Buffer.byteLength(content), body_sha256: hash(content),
    binding: { scope: 'credential-library', snapshot_id: 'snapshot-' + id, version_id: 'version-' + id, body_sha256: hash(content) },
    required, freshness: fresh() });
  return { status: 'ready', scope: 'credential-library', roots: [{ id: 'root' }],
    required_closure: ['dependency'], required: [{ from: 'root', to: 'dependency' }],
    nodes: [node('root', '# Root\n\n完整正文。\n', [{ id: 'dependency' }]), node('dependency', '# Required\n\nComplete dependency.\n', [])] };
}
function receipts() {
  const baseGraph = graph();
  const phase = (name, pid) => ({
    phase: name, status: 'passed', host: { pid, observed_exit: true,
      entry: { sha256: 'pi-entry' }, package: { version: '1.6.0', root: '/ordinary/pi' }, node: { sha256: 'node' } },
    initial_session: { sessionId: 'session-' + name, messageCount: 0 },
    initial_branch: { selected_graphs: 0 }, final_branch: { session_file: '/owned/' + name + '.jsonl' },
    consume: { source_id: 'notion', library, http_requests: 0 },
    operations: [{ operation: 'consume' }, { operation: 'list' }],
    http: { consumption_requests: 0, notion_body_requests: 0, library_root_structure_requests: 0 },
    provider: { all_complete_bodies_present: true, requests: [{ sha256: 'actual-wire' }] },
    graph: { ...baseGraph, nodes: baseGraph.nodes.map(node => ({
      id: node.id, source: node.source, bytes: node.bytes, body_sha256: node.body_sha256,
      binding_scope: node.binding.scope, snapshot_id: node.binding.snapshot_id, version_id: node.binding.version_id,
      freshness: { ...node.freshness },
    })) },
  });
  return [phase('D', 101), phase('A', 102), phase('B', 103)];
}

test('ordinary cache configuration declares its own scope and expected TTL', () => {
  const config = { version: 1, scope: 'ordinary-pi-cache-reuse', brokerRoot: '/installed/broker',
    evidenceRoot: '/owned/proof', library, query: 'test-skill', expectedMaxAgeMs: 3600000 };
  assert.equal(validateCacheConfig(config).maxAgeMs, 3600000);
  for (const invalid of [
    { scope: 'project-scoped-candidate-precheck' }, { expectedMaxAgeMs: undefined },
    { expectedMaxAgeMs: 0 }, { evidenceRoot: 'relative' }, { pi: 'another-command' },
  ]) assert.throws(() => validateCacheConfig({ ...config, ...invalid }));
});

test('live alias comes from an unambiguous actual find notification', () => {
  const report = 'context-broker find:\n$test-skill@notion\n  kind: skill\n  source: notion\n  page: ' + page;
  assert.equal(findSelection([report], 'test-skill').page, page);
  assert.throws(() => findSelection([report.replace(page, 'missing-page')], 'test-skill'));
  assert.throws(() => findSelection([report, report.replace(page, library)], 'test-skill'), /ambiguity/);
});

test('actual consumption graph must include complete root and transitive Requires bodies within the original TTL', () => {
  const run = g => completeGraph({ value: { status: 'ready', preparation: g } }, { page }, { library, maxAgeMs: 300000 });
  assert.equal(run(graph()).prepared.length, 2);
  for (const mutate of [
    g => { g.nodes.pop(); },
    g => { g.nodes[1].content = '# Required'; },
    g => { g.nodes[1].binding.body_sha256 = 'wrong'; },
    g => { g.nodes[1].freshness.age_ms = 300000; },
    g => { g.nodes[1].freshness.max_age_ms = 3600000; },
    g => { g.nodes[0].record.locator.library_id = page; },
    g => { g.nodes[1].required = [{ id: 'missing-transitive-node' }]; },
  ]) {
    const g = graph(); mutate(g); assert.throws(() => run(g));
  }
});

test('fresh ordinary Pi sessions reuse original root and Requires versions, including during separately counted root-structure refresh', () => {
  const phases = receipts();
  validateCacheReuse(...phases, 300000);
  phases[2].http.notion_body_requests = 2;
  phases[2].http.library_root_structure_requests = 2;
  validateCacheReuse(...phases, 300000);
});

test('ordinary cache receipt rejects per-process reuse, hidden revalidation, missing wire and changed original identity', () => {
  const mutations = [
    ([, a, b]) => { b.host.pid = a.host.pid; },
    ([, a, b]) => { b.initial_session.sessionId = a.initial_session.sessionId; },
    ([,, b]) => { b.initial_branch.selected_graphs = 1; },
    ([,, b]) => { b.host.observed_exit = false; },
    ([,, b]) => { b.host.package.version = 'another-Pi'; },
    ([,, b]) => { b.consume.http_requests = 1; },
    ([,, b]) => { b.http.consumption_requests = 1; },
    ([,, b]) => { b.operations.push({ operation: 'library' }); },
    ([,, b]) => { b.http.notion_body_requests = 1; },
    ([,, b]) => { b.graph.nodes[1].source = 'remote'; },
    ([,, b]) => { b.graph.nodes[1].freshness.validated_at = '2026-01-01T00:00:01.000Z'; },
    ([,, b]) => { b.graph.nodes[1].snapshot_id = 'refreshed'; },
    ([,, b]) => { b.graph.nodes[1].body_sha256 = 'another-body'; },
    ([,, b]) => { b.graph.nodes.pop(); },
    ([,, b]) => { b.graph.scope = 'another-credential'; },
    ([,, b]) => { b.provider.all_complete_bodies_present = false; },
    ([,, b]) => { b.provider.requests = []; },
  ];
  for (const mutate of mutations) {
    const phases = receipts(); mutate(phases);
    assert.throws(() => validateCacheReuse(...phases, 300000));
  }
});

const at = milliseconds => new Date(Date.parse('2026-11-29T02:00:00.000Z') + milliseconds).toISOString();
async function firstFixture() {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'cache-first-proof-')));
  const save = async (name, value, lines = false) => {
    const path = join(directory, name), bytes = Buffer.from(lines ? value.map(row => JSON.stringify(row)).join('\n') + '\n' : JSON.stringify(value));
    await writeFile(path, bytes); return { path, bytes: bytes.length, sha256: hash(bytes) };
  };
  const g = graph();
  for (const node of g.nodes) {
    node.ref = 'skill://' + node.id + '/SKILL.md?library=' + library + '&snapshot=' + node.binding.snapshot_id;
    node.binding.ref = node.ref; node.record.id = node.id; node.record.name = node.id;
    node.record.alias = node.id === 'root' ? 'test-skill' : 'required'; node.record.locator.skill_id = node.id;
    node.freshness = { ...node.freshness, validated_at: at(900), policy: 'refresh', policy_source: 'product' };
  }
  g.roots[0].ref = g.nodes[0].ref;
  const session = [{ type: 'session', id: 'first-session' }, ...g.nodes.map((node, index) => ({ type: 'custom', customType: 'context-broker-short-ref',
    data: { version: 1, ref: 'sr:S' + (index ? 'b' : 'a').repeat(22), target: { kind: 'selected',
      identity: { id: node.id, source: 'notion', scope: node.binding.scope, locator: node.record.locator },
      ref: node.ref, snapshot_id: node.binding.snapshot_id, version_id: node.binding.version_id, body_sha256: node.body_sha256 } } }))];
  await save('native-session.jsonl', session, true);
  const xml = text => text.replace(/[&<>]/gu, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[character]);
  const wire = { messages: [{ role: 'user', content: g.nodes.map((node, index) =>
    '<context-broker-record kind="skill" name="' + node.record.name + '" ref="' + session[index + 1].data.ref + '">\n<body>\n' + xml(node.content) + '\n</body>\n</context-broker-record>').join('\n') }] };
  const provider = await save('provider-wire-1.json', wire);
  const sdk = await save('sdk-settlement.jsonl', ['start', 'end'].map(event => ({ observer_pid: 100, pid: 100, id: 'consume-first', event, operation: 'consume' })), true);
  const host = { pid: 100, observed_exit: true, exit_code: 0,
    entry: { realpath: '/ordinary/pi/cli.js', sha256: hash('entry') }, node: { realpath: '/ordinary/node', sha256: hash('node') },
    package: { name: '@earendil-works/pi-coding-agent', version: '1.6.0', root: '/ordinary/pi', manifest: { sha256: hash('package') } } };
  const serializer = { serializer: { path: '/ordinary/serializer.js', sha256: hash('serializer') }, api_package: { sha256: hash('api') } };
  // Actual F11/F12 report shape, with machine paths normalized. Autoload is
  // the FileIdentity itself, not { entry: FileIdentity }.
  const autoload = { path: '/ordinary/broker/src/index.ts', realpath: '/ordinary/broker/src/index.ts',
    bytes: 142366, sha256: 'fce7bc59a8158bee042914e4e5b8a6d8a140413472f7fba0ad76296f505935fd' };
  const launcher = { path: '/ordinary/bin/pi', realpath: '/ordinary/pi-shim',
    bytes: 639, sha256: '6617e459ff67a93c7161dab844e62fb78e966fad5ed041637ec635279c52af16' };
  const identity = { host: { launcher: { ...launcher } }, files: [{ ...autoload }] };
  const first = { version: 1, kind: 'ordinary-pi-first-reference', status: 'consumer_path_passed',
    host: { launcher }, autoload,
    target: { library, query: 'test-skill', skill: 'root', page }, input: '$test-skill@notion Apply this Skill to this task.',
    launch: { cwd: '/ordinary/project', args: ['--mode', 'rpc', '--session-dir', join(directory, 'sessions')], normal_extensions_and_skills: true },
    consume: { graph: g, request_id: 'consume-first' }, observed_host: host,
    initial_session: { sessionId: 'first-session', sessionFile: join(directory, 'sessions/first.jsonl'), messageCount: 0, isStreaming: false, isCompacting: false },
    final_session: { sessionId: 'first-session', sessionFile: join(directory, 'sessions/first.jsonl'), isStreaming: false, isCompacting: false, pendingMessageCount: 0 },
    started_at: at(0), prompt_completed_at: at(1000), completed_at: at(1100),
    sdk_settlement: { status: 'settled', pending_ids: [], errors: [], source_path: sdk.path, observed_bytes: sdk.bytes, observed_sha256: sdk.sha256 },
    serializer, provider: { kind: 'controlled-loopback', all_complete_bodies_present: true, requests: [provider], actual_installed_serializer: serializer } };
  await save('lifecycle.json', [{ event: 'spawn', pid: 100, monotonicNs: '10' }, { event: 'close', pid: 100, code: 0, signal: null, monotonicNs: '20' }]);
  await save('processes.jsonl', [{ event: 'spawn', pid: 100, cwd: first.launch.cwd, args: first.launch.args, at: at(0) },
    { event: 'close', pid: 100, cwd: first.launch.cwd, args: first.launch.args, at: at(1050), code: 0, signal: null, observedExit: true }], true);
  const opt = { library, query: 'test-skill', maxAgeMs: 300000, cwd: first.launch.cwd };
  const writeResult = value => save('result.json', value).then(result => ({ result }));
  return { directory, first, identity, session, wire, save, writeResult, opt, binding: await writeResult(first) };
}

test('an explicitly present malformed immediate mode never falls back to D/A/B', () => {
  const config = { version: 1, scope: 'ordinary-pi-cache-reuse', brokerRoot: '/installed/broker', evidenceRoot: '/owned/proof', library, query: 'test-skill', expectedMaxAgeMs: 300000 };
  for (const immediateReuse of [null, false, {}, { result: {} }, { result: { path: 'relative', sha256: hash('result') } }, { result: { path: '/owned/result', sha256: 'missing' } }])
    assert.throws(() => validateCacheConfig({ ...config, immediateReuse }));
  assert.equal(validateCacheConfig(config).immediateReuse, undefined);
});

test('immediate input replays actual closed first delivery, selected session refs, and complete provider bytes', async () => {
  const fixture = await firstFixture();
  const delivery = await loadImmediateReuse(fixture.binding, fixture.opt, { now: Date.parse(at(1200)) });
  assert.equal(delivery.selection.selection, 'test-skill@notion');
  assert.equal(delivery.graph.nodes.length, 2);
  assert.ok(delivery.files.some(ref => ref.path.endsWith('/provider-wire-1.json')));
  await verifyImmediateReuseFiles(delivery);
  await writeFile(join(fixture.directory, 'provider-wire-1.json'), '{}');
  await assert.rejects(() => verifyImmediateReuseFiles(delivery));
});

test('first proof refuses misleading success summaries before a reuse process can start', async () => {
  const fixture = await firstFixture();
  const mutations = [
    first => { first.status = 'passed'; }, first => { delete first.target; },
    first => { first.target.page = library; }, first => { first.target.library = page; },
    first => { first.target.query = 'another'; }, first => { first.input = '$root Apply this Skill.'; },
    first => { first.input += ' $another@notion'; }, first => { first.observed_host.observed_exit = false; },
    first => { delete first.observed_host.node; }, first => { first.final_session.sessionId = 'stale-session'; },
    first => { first.consume.graph.nodes.pop(); }, first => { first.consume.graph.nodes[0].content += ' changed'; },
    first => { first.consume.graph.roots[0].ref += '-other'; }, first => { first.sdk_settlement.status = 'unknown'; },
    first => { first.provider.requests = []; }, first => { first.provider.all_complete_bodies_present = false; },
    first => { first.completed_at = at(900); }, first => { first.prompt_completed_at = at(400000); },
  ];
  for (const mutate of mutations) {
    const first = structuredClone(fixture.first); mutate(first);
    await assert.rejects(() => fixture.writeResult(first).then(binding => loadImmediateReuse(binding, fixture.opt, { now: Date.parse(at(1200)) })));
  }
  const binding = await fixture.writeResult(fixture.first);
  await assert.rejects(() => loadImmediateReuse(binding, fixture.opt, { now: Date.parse(at(301000)) }), /expired/);
  await assert.rejects(() => loadImmediateReuse({ result: { ...binding.result, sha256: hash('wrong result') } }, fixture.opt, { now: Date.parse(at(1200)) }), /hash changed/);
  await fixture.save('lifecycle.json', [{ event: 'spawn', pid: 100, monotonicNs: '10' }]);
  await assert.rejects(() => loadImmediateReuse(binding, fixture.opt, { now: Date.parse(at(1200)) }));
});

test('equal body hashes cannot borrow another selected reference or a body in an unrelated provider envelope', async () => {
  const fixture = await firstFixture();
  const session = structuredClone(fixture.session); session[1].data.target.identity.locator.page_id = library;
  await fixture.save('native-session.jsonl', session, true);
  await assert.rejects(() => loadImmediateReuse(fixture.binding, fixture.opt, { now: Date.parse(at(1200)) }), /selected session reference/);
  await fixture.save('native-session.jsonl', fixture.session, true);
  const wire = structuredClone(fixture.wire); wire.messages[0].content = wire.messages[0].content.replace('sr:S' + 'a'.repeat(22), 'sr:S' + 'z'.repeat(22));
  const first = structuredClone(fixture.first); first.provider.requests = [await fixture.save('provider-wire-1.json', wire)];
  await assert.rejects(() => fixture.writeResult(first).then(binding => loadImmediateReuse(binding, fixture.opt, { now: Date.parse(at(1200)) })), /selected record/);
  const duplicate = [...fixture.session, structuredClone(fixture.session[1])];
  assert.throws(() => selectedWireBodies(fixture.first.consume.graph.nodes, duplicate), /Ambiguous/);
});

function immediatePhases(delivery) {
  const values = receipts();
  for (const phase of values) {
    phase.host = { ...structuredClone(delivery.first.observed_host), pid: phase.host.pid };
    phase.initial_session.sessionFile = '/owned/session-' + phase.phase;
    phase.input = delivery.first.input;
    phase.http.sdk_requests = 0; phase.http.all_target_requests = 0;
    phase.graph = structuredClone(delivery.graph);
    for (const node of phase.graph.nodes) { node.source = 'local_cache'; node.freshness.policy = 'default'; node.freshness.policy_source = 'product'; }
  }
  values[0].selection = delivery.selection;
  for (const [phase, start, end] of [[values[1], 1200, 1300], [values[2], 1400, 1500], [values[0], 1600, 1700]]) {
    phase.started_at = at(start); phase.completed_at = at(end);
  }
  return values;
}

test('immediate reuse enforces the real F/A/B identity, total HTTP zero, original validation time and post-B diagnostics', async () => {
  const fixture = await firstFixture();
  const delivery = await loadImmediateReuse(fixture.binding, fixture.opt, { now: Date.parse(at(1200)) });
  const check = phases => { validateCacheReuse(...phases, 300000); return validateImmediateReuse(delivery, ...phases); };
  assert.equal(check(immediatePhases(delivery)).status, 'passed');
  const mutations = [
    ([d]) => { d.selection = { ...d.selection, page: library }; },
    ([d]) => { d.started_at = at(1150); },
    ([, a]) => { a.started_at = at(1000); },
    ([,, b]) => { b.started_at = at(1250); },
    ([,, b]) => { b.completed_at = at(301000); },
    ([, a]) => { a.host.pid = delivery.first.observed_host.pid; },
    ([, a]) => { a.initial_session.sessionId = delivery.first.initial_session.sessionId; },
    ([, a]) => { a.initial_session.sessionFile = delivery.first.initial_session.sessionFile; },
    ([, a]) => { a.host.node.sha256 = hash('other runtime'); },
    ([, a]) => { a.input = '$skill://root Apply this Skill.'; },
    ([, a]) => { a.http.sdk_requests = 1; a.http.all_target_requests = 1; a.http.directory_requests = 1; },
    ([,, b]) => { b.http.all_target_requests = 1; b.http.metadata_requests = 1; },
    ([,, b]) => { b.http.all_target_requests = 1; b.http.notion_body_requests = 1; b.http.library_root_structure_requests = 1; },
    ([, a, b]) => { for (const phase of [a, b]) phase.graph.nodes[0].freshness.validated_at = at(1100); },
    ([, a, b]) => { for (const phase of [a, b]) phase.graph.nodes[0].snapshot_id = 'renewed'; },
    ([, a, b]) => { for (const phase of [a, b]) phase.graph.nodes[0].ref += '-other'; },
    ([, a, b]) => { for (const phase of [a, b]) phase.graph.nodes[0].freshness.current_eligibility_max_age_ms = 3600000; },
    ([, a, b]) => { for (const phase of [a, b]) phase.graph.nodes[0].freshness.policy_source = 'default'; },
  ];
  for (const mutate of mutations) { const phases = immediatePhases(delivery); mutate(phases); assert.throws(() => check(phases)); }
});

test('the actual phase dispatcher starts immediate consumption before diagnostics and stops on first failure', async () => {
  const fixture = await firstFixture();
  const delivery = await loadImmediateReuse(fixture.binding, fixture.opt, { now: Date.parse(at(1200)) });
  for (const prior of [undefined, delivery]) {
    const calls = [];
    const phases = immediatePhases(delivery);
    const result = await runCacheSequence({ delivery: prior, identity: fixture.identity, serializerFor: async () => fixture.first.serializer,
      freezeSelection: async selection => assert.deepEqual(selection, delivery.selection),
      runPhase: async (name, selection) => {
        calls.push(name); if (name !== 'D') assert.deepEqual(selection, delivery.selection);
        return phases.find(phase => phase.phase === name);
      } });
    assert.deepEqual(calls, prior ? ['A', 'B', 'D'] : ['D', 'A', 'B']); assert.equal(result.d.phase, 'D');
  }
  const calls = [];
  await assert.rejects(() => runCacheSequence({ delivery, identity: fixture.identity, serializerFor: async () => fixture.first.serializer, freezeSelection: async () => {},
    runPhase: async name => { calls.push(name); throw Error('consumption failed'); } }), /consumption failed/);
  assert.deepEqual(calls, ['A']);
  for (const failingPhase of ['A', 'B']) for (const request of ['directory_requests', 'metadata_requests', 'library_root_structure_requests']) {
    const phases = immediatePhases(delivery), calls = [];
    const receipt = phases.find(phase => phase.phase === failingPhase);
    receipt.http[request] = 1; receipt.http.all_target_requests = 1; receipt.http.sdk_requests = 1;
    await assert.rejects(() => runCacheSequence({ delivery, identity: fixture.identity, serializerFor: async () => fixture.first.serializer, freezeSelection: async () => {},
      runPhase: async name => { calls.push(name); return phases.find(phase => phase.phase === name); } }), /target Source HTTP/);
    assert.deepEqual(calls, failingPhase === 'A' ? ['A'] : ['A', 'B']);
  }
});


test('cache-run preflight rejects changed or malformed first Broker identities before any successor work', async () => {
  const fixture = await firstFixture();
  const accepted = await loadImmediateReuse(fixture.binding, fixture.opt, { now: Date.parse(at(1200)) });
  const mutations = [
    first => { delete first.autoload; },
    first => { first.autoload = null; },
    first => { first.autoload = { entry: first.autoload }; },
    first => { first.autoload = [first.autoload]; },
    first => { first.autoload.path = '/different/broker/src/index.ts'; },
    first => { first.autoload.realpath = '/different/broker/src/index.ts'; },
    first => { first.autoload.sha256 = hash('different Broker bytes'); },
    first => { first.autoload.bytes++; },
    first => { first.autoload.extra = 'unknown identity shape'; },
    first => { first.host.launcher.sha256 = hash('different Pi launcher'); },
  ];
  for (const mutate of mutations) {
    const delivery = structuredClone(accepted), calls = []; mutate(delivery.first);
    await assert.rejects(() => runCacheSequence({ delivery, identity: fixture.identity,
      serializerFor: async () => { calls.push('serializer'); return fixture.first.serializer; },
      freezeSelection: async () => { calls.push('selection'); },
      runPhase: async name => { calls.push(name); return immediatePhases(delivery).find(phase => phase.phase === name); },
    }), /Broker|launcher/);
    assert.deepEqual(calls, [], 'An invalid first identity must stop before serializer, selection, A, B or D');
  }
  const identity = structuredClone(fixture.identity);
  identity.files.push({ ...identity.files[0] });
  await assert.rejects(() => runCacheSequence({ delivery: accepted, identity,
    serializerFor: async () => assert.fail('Ambiguous loaded module reached serializer'),
  }), /different Broker/);
});

async function gitFixture() {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'cache-git-proof-')));
  await mkdir(join(directory, 'plugin/bundle'), { recursive: true });
  const file = async (name, text) => { const path = join(directory, name); await writeFile(path, text); return { path, bytes: Buffer.byteLength(text), sha256: hash(text) }; };
  const config = { version: 1, kind: 'ordinary-pi-git-attribution', cwd: '/ordinary/project', piRoot: '/ordinary/pi',
    observer: await file('observer.mjs', 'passive observer'), git: await file('git', 'reviewed executable'),
    plugin: { kind: 'pi-subagents-watchdog-baseline', package: await file('plugin/package.json', JSON.stringify({ name: 'pi-subagents', version: '0.90.0' })),
      captureModule: await file('plugin/bundle/capture.js', 'reviewed capture implementation'), sessionModule: await file('plugin/bundle/session.js', 'reviewed session binding') } };
  const captured = await captureGitAttribution(config);
  const before = { ...captured, started_monotonic_ns: '1', completed_monotonic_ns: '2' }, after = { ...captured, started_monotonic_ns: '900', completed_monotonic_ns: '901' };
  const stack = [
    'at childProcess.ChildProcess.spawn (' + pathToFileURL(config.observer.path).href + ':51:21)',
    'at spawn (node:child_process:860:9)', 'at execFile (node:child_process:352:17)',
    'at ' + config.plugin.captureModule.path + ':4192:1480', 'at new Promise (<anonymous>)',
    'at startWatchdogDiffBaselineCapture (' + config.plugin.captureModule.path + ':4192:1416)',
    'at ' + config.plugin.sessionModule.path + ':8214:1956',
    'at registeredHandler (file:///ordinary/pi/dist/bundle/chunks/runtime.js:693:6776)',
    'at ExtensionRunner.emit (file:///ordinary/pi/dist/bundle/chunks/runtime.js:508:20148)',
    'at async AgentSession.bindExtensions (file:///ordinary/pi/dist/bundle/chunks/runtime.js:873:17303)',
  ];
  const ledgers = ['A', 'B', 'D'].map((phase, index) => {
    const pid = 100 + index, argv = ['git', '-C', config.cwd, 'rev-parse', '--show-toplevel', 'HEAD'];
    const rows = [{ event: 'observer-start' }, { event: 'process-spawn', child_pid: pid + 100, git: true, executable: 'git',
      git_executable: { ...config.git }, argv, argv_sha256: hash(JSON.stringify(argv)), cwd: config.cwd, call_stack: [...stack], active_sdk: [] },
    { event: 'process-close', child_pid: pid + 100, git: true, code: 0, signal: null },
    { event: 'observer-end', code: 0, complete: true, errors: 0, sdk_pending: 0, git_pending: 0 }]
      .map((row, position) => ({ pid, cache_phase: phase, sequence: position + 1, monotonic_ns: String(100 + index * 100 + position), ...row }));
    return { path: join(directory, phase + '.jsonl'), sha256: hash(JSON.stringify(rows)), rows };
  });
  return { config, before, after, ledgers };
}

test('Git attribution preserves known local calls and rejects unknown argv, stack, actual executable, lifetime or code drift', async () => {
  const fixture = await gitFixture(), classify = value => classifyGitObservations(value.config, value.before, value.after, value.ledgers);
  const good = classify(fixture); assert.equal(good.status, 'passed');
  assert.deepEqual(good.counts, { source: 0, known_local: 3, unknown: 0 }); assert.equal(good.events.length, 3);
  for (const mutate of [
    row => { row.argv[3] = 'fetch'; row.argv_sha256 = hash(JSON.stringify(row.argv)); },
    row => { row.call_stack.pop(); }, row => { row.call_stack[5] = row.call_stack[5].replace('startWatchdogDiffBaselineCapture', 'unknownFunction'); },
    row => { row.cwd = '/other/repository'; }, row => { row.git_executable = null; },
    row => { row.git_executable = { ...row.git_executable, sha256: hash('different PATH executable') }; },
  ]) {
    const value = structuredClone(fixture); mutate(value.ledgers[0].rows[1]);
    const result = classify(value); assert.equal(result.status, 'failed'); assert.equal(result.counts.unknown, 1); assert.equal(result.events.length, 3);
  }
  const source = structuredClone(fixture); source.ledgers[0].rows[1].active_sdk = [{ operation: 'consume' }];
  assert.equal(classify(source).counts.source, 1);
  const close = structuredClone(fixture); close.ledgers[0].rows[2].event = 'unrelated'; assert.equal(classify(close).counts.unknown, 1);
  const timing = structuredClone(fixture); timing.after.started_monotonic_ns = '150'; assert.throws(() => classify(timing));
  const drift = structuredClone(fixture); drift.after.files[2].sha256 = hash('changed plugin'); assert.throws(() => classify(drift));
  await writeFile(fixture.config.plugin.captureModule.path, 'changed code');
  await assert.rejects(() => captureGitAttribution(fixture.config), /changed/);
});
