import assert from 'node:assert/strict';
import test from 'node:test';
import * as diagnostics from 'node:diagnostics_channel';
import * as fs from 'node:fs';
import * as crypto from 'node:crypto';
import * as path from 'node:path';
import * as cp from 'node:child_process';
import { errorMonitor } from 'node:events';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { safeRequestMetrics } from './notion-request-metrics.mjs';
import { observeSourceTransport, sourceObserverPreloadSource, readSourceObservation, captureSourceProcessAncestry, explicitConsumerIdentity } from './skill-consumption-source-observer.mjs';
import { settleSource } from './skill-consumption-source-observer.mjs';

const secret = 'private-source-marker', privateUrl = 'https://private.example/secret-source';

test('OS ancestry requests only selected PID relationships and confirms their unchanged start identity', () => {
  const calls = [];
  const execFileSync = (file, args, options) => {
    assert.equal(file, '/bin/ps'); assert.deepEqual(args.slice(0, -1), ['-o', 'pid=', '-o', 'ppid=', '-o', 'lstart=', '-p']);
    assert.equal(options.env.LC_ALL, 'C'); assert.equal(options.env.TZ, 'UTC');
    const pids = args.at(-1).split(',').map(Number); calls.push(pids);
    return pids.map(pid => pid + ' ' + (pid === process.pid ? process.ppid : 1) + ' Sat Nov 21 12:00:00 2026').join('\n') + '\n';
  };
  const observed = captureSourceProcessAncestry({ execFileSync, stopPid: process.ppid, platform: 'darwin' });
  assert.equal(observed.complete, true);
  assert.deepEqual(calls, [[process.pid], [process.ppid], [process.pid, process.ppid]]);
  assert.equal(observed.samples.length, 2);
  assert.ok(BigInt(observed.finishedNs) >= BigInt(observed.startedNs));
});

test('unsupported, failed and unstable OS ancestry captures retain an explicit unknown result', () => {
  const unsupported = captureSourceProcessAncestry({ platform: 'win32', stopPid: process.ppid,
    execFileSync() { throw new Error('The unsupported platform must not run ps'); } });
  assert.equal(unsupported.complete, false); assert.equal(unsupported.reason, 'unsupported-platform');
  const failed = captureSourceProcessAncestry({ platform: 'linux', stopPid: process.ppid,
    execFileSync() { throw new Error('private argument must not enter evidence'); } });
  assert.equal(failed.complete, false); assert.equal(failed.reason, 'os-query-failed');
  assert.equal(JSON.stringify(failed).includes('private argument'), false);
  const changed = captureSourceProcessAncestry({ platform: 'darwin', stopPid: process.ppid,
    execFileSync(_file, args) {
      const pids = args.at(-1).split(',').map(Number);
      return pids.map(pid => pid + ' ' + (pid === process.pid ? process.ppid : 1)
        + (pids.length > 1 ? ' Sat Nov 21 12:00:01 2026' : ' Sat Nov 21 12:00:00 2026')).join('\n') + '\n';
    } });
  assert.equal(changed.complete, false); assert.equal(changed.reason, 'ancestor-identity-changed');
});

function requestMetrics() {
  const attempt = (number, status, responseBytes) => ({ event: 'attempt', attempt: number, kind: 'notion_metadata', method: 'POST',
    started_ms: number * 10, duration_ms: 4, outcome: status === 200 ? 'success' : 'failure',
    request_bytes: 12, response_bytes: responseBytes, http_status: status, request_id: privateUrl,
    rate_limit_reason: null, retry_after_seconds: status === 429 ? 0.005 : null, privateBody: secret });
  return { trace_enabled: true, total_requests: 2, trace_dropped: 0,
    trace: [{ event: 'wait', kind: 'queue', milliseconds: 2.5 }, attempt(1, 429, 9),
      { event: 'wait', kind: 'retry', milliseconds: 5 }, attempt(2, 200, 11)], credentials: secret };
}
function fixture({ metrics = requestMetrics(), body = secret, code = 7 } = {}) {
  const base = fs.mkdtempSync(path.join(tmpdir(), 'consumption-source-test-'));
  const cli = path.join(base, 'cli.mjs'), output = path.join(base, 'source.jsonl');
  fs.writeFileSync(cli, 'const value=' + JSON.stringify({ request_metrics: metrics, body }) + ';\n'
    + 'value.args=process.argv.slice(2); value.credential=process.env.SOURCE_TEST_SECRET;\n'
    + 'process.stdout.write(JSON.stringify(value)+"\\n"); process.exitCode=' + code + ';\n', { mode: 0o600 });
  return { base, cli, output };
}
function observe(item, extra = {}) {
  return observeSourceTransport({ diagnostics, fs, crypto, path, output: item.output, cliPath: item.cli,
    checkoutRoot: process.cwd(), clockId: 'source-test', safeRequestMetrics, errorMonitor, ...extra });
}
function consume(file, args, env = process.env) {
  const child = cp.spawn(process.execPath, [file, ...args], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  const stdout = [], stderr = [];
  child.stdout.on('data', chunk => stdout.push(Buffer.from(chunk)));
  child.stderr.on('data', chunk => stderr.push(Buffer.from(chunk)));
  return new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code, signal) => resolve({ code, signal, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() }));
  });
}

test('public spawn observation preserves exact argv, environment, stdout, exit and spawn function while retaining retries', async t => {
  const item = fixture(), spawn = cp.spawn, args = ['list', privateUrl], env = { ...process.env, SOURCE_TEST_SECRET: secret };
  const expected = await consume(item.cli, args, env);
  const observer = observe(item); t.after(observer.finish);
  const actual = await consume(item.cli, args, env); observer.finish();
  assert.deepEqual(actual, expected); assert.equal(actual.code, 7); assert.equal(cp.spawn, spawn);
  assert.deepEqual(JSON.parse(actual.stdout).args, args); assert.equal(JSON.parse(actual.stdout).credential, secret);
  const trace = await readSourceObservation(item.output);
  assert.equal(trace.complete, true); assert.deepEqual(trace.errors, []);
  assert.equal(trace.events.filter(row => row.phase === 'started' && row.kind === 'cli').length, 1);
  assert.equal(trace.events.filter(row => row.phase === 'child-started').length, 1);
  assert.deepEqual(trace.events.filter(row => row.phase === 'attempt').map(row => [row.attempt, row.http_status, row.response_bytes]), [[1,429,9],[2,200,11]]);
  assert.deepEqual(trace.events.filter(row => row.phase === 'wait').map(row => [row.wait_kind,row.milliseconds]), [['queue',2.5],['retry',5]]);
  const end = trace.events.find(row => row.phase === 'completed');
  assert.equal(end.code, 7); assert.equal(end.signal, null); assert.equal(end.stdoutComplete, true);
  assert.equal(end.stdoutBytes, Buffer.byteLength(actual.stdout));
  assert.equal(end.stdoutSha256, crypto.createHash('sha256').update(actual.stdout).digest('hex'));
  const raw = fs.readFileSync(item.output, 'utf8');
  for (const value of [secret, privateUrl, item.cli]) assert.equal(raw.includes(value), false);
  assert.equal(fs.statSync(item.output).mode & 0o777, 0o600);
});

test('an unconsumed stdout remains paused and unobserved; overflow and absent metrics stay unknown', async t => {
  const item = fixture(), observer = observe(item); t.after(observer.finish);
  const child = cp.spawn(process.execPath, [item.cli, 'list'], { stdio: ['ignore', 'pipe', 'ignore'] });
  const closed = new Promise((resolve, reject) => { child.once('error', reject); child.once('close', resolve); });
  await new Promise(resolve => child.once('spawn', resolve));
  assert.equal(child.stdout.readableFlowing, null); assert.equal(child.stdout.listenerCount('data'), 0);
  child.stdout.resume(); // The caller elects to drain only after the passive check.
  await closed; observer.finish();
  const rows = (await readSourceObservation(item.output)).events;
  assert.equal(rows.find(row => row.phase === 'completed').stdoutObserved, false);
  assert.equal(rows.find(row => row.phase === 'metrics').total_requests, null);
  for (const [name, config, extra] of [['overflow', { body: 'x'.repeat(2048) }, { maxStdoutBytes: 128 }], ['absent', { metrics: null }, {}]]) {
    await t.test(name, async () => {
      const local = fixture(config), current = observe(local, extra);
      try { await consume(local.cli, ['list']); } finally { current.finish(); }
      const events = (await readSourceObservation(local.output)).events;
      const metric = events.find(row => row.phase === 'metrics');
      assert.equal(metric.observed, false); assert.equal(metric.complete, false); assert.equal(metric.total_requests, null);
      assert.equal(events.find(row => row.phase === 'completed').stdoutOverflow, name === 'overflow');
    });
  }
});

function publishSdk(id, event, extra = {}) {
  const value = { version: 1, id, event, operation: 'consume', pid: process.pid, monotonic_ns: process.hrtime.bigint().toString(), ...extra };
  const before = JSON.stringify(value);
  diagnostics.channel('context-broker.notion-sdk').publish(Object.freeze(value));
  assert.equal(JSON.stringify(value), before);
}

test('consumer identity binds only three explicit absolute roots and never guesses ordinary defaults', () => {
  const hash = value => crypto.createHash('sha256').update(value).digest('hex');
  const roots = { NTN_SKILLS_HOME: '/private/state', NTN_SKILLS_CONFIG_HOME: '/private/config', NTN_SKILLS_CACHE_HOME: '/private/cache' };
  assert.equal(explicitConsumerIdentity(roots, path, hash), hash(JSON.stringify(Object.values(roots))).slice(0, 24));
  for (const key of Object.keys(roots)) {
    const missing = { ...roots }; delete missing[key]; assert.equal(explicitConsumerIdentity(missing, path, hash), null);
    assert.equal(explicitConsumerIdentity({ ...roots, [key]: 'relative' }, path, hash), null);
    assert.notEqual(explicitConsumerIdentity({ ...roots, [key]: roots[key] + '/other' }, path, hash), explicitConsumerIdentity(roots, path, hash));
  }
});

test('explicit unavailable SDK attribution is distinct from a missing callback, undefined or invalid metrics', async t => {
  const item = fixture(), observer = observe(item); t.after(observer.finish);
  const cases = [
    { metrics_observed: true, request_metrics: null, reported: true, unavailable: true },
    { metrics_observed: false, request_metrics: null, reported: false, unavailable: false },
    { metrics_observed: true, request_metrics: undefined, reported: true, unavailable: false },
    { metrics_observed: true, request_metrics: { trace: ['invalid'] }, reported: true, unavailable: false },
  ];
  const ids = cases.map(value => {
    const id = crypto.randomUUID(); publishSdk(id, 'start');
    publishSdk(id, 'end', { ...value, status: 'cancelled', sdk_started: true, elapsed_ms: 1 }); return id;
  });
  observer.finish(); const trace = await readSourceObservation(item.output); assert.equal(trace.complete, true);
  for (const [index, id] of ids.entries()) {
    const metric = trace.events.find(row => row.phase === 'metrics' && row.requestId.endsWith(id));
    assert.equal(metric.reported, cases[index].reported); assert.equal(metric.unavailable, cases[index].unavailable);
    assert.equal(metric.observed, false); assert.equal(metric.complete, false); assert.equal(metric.total_requests, null);
  }
});
test('SDK observations retain explicit zero-attempt metrics and failed or pending calls without mutating diagnostics', async t => {
  const item = fixture(), observer = observe(item); t.after(observer.finish);
  const zero = crypto.randomUUID(), failure = crypto.randomUUID(), pending = crypto.randomUUID();
  publishSdk(zero, 'start');
  publishSdk(zero, 'end', { elapsed_ms: 0, status: 'completed', sdk_started: true, metrics_observed: true,
    request_metrics: { trace_enabled: true, total_requests: 0, trace_dropped: 0, trace: [] } });
  publishSdk(failure, 'start');
  publishSdk(failure, 'end', { elapsed_ms: 3, status: 'failed', error_code: 'STATE_UNAVAILABLE', sdk_started: false, metrics_observed: false, request_metrics: null });
  publishSdk(pending, 'start'); observer.finish();
  const trace = await readSourceObservation(item.output);
  assert.equal(trace.complete, false); assert.deepEqual(trace.errors, []);
  const metric = id => trace.events.find(row => row.phase === 'metrics' && row.requestId.endsWith(id));
  assert.equal(metric(zero).total_requests, 0); assert.equal(metric(zero).complete, true);
  assert.equal(metric(failure).total_requests, null); assert.equal(metric(failure).observed, false);
  assert.equal(trace.events.find(row => row.phase === 'completed' && row.requestId.endsWith(failure)).status, 'failed');
  assert.equal(trace.events.find(row => row.phase === 'completed' && row.requestId.endsWith(failure)).errorCode, 'STATE_UNAVAILABLE');
  assert.equal(Object.hasOwn(trace.events.find(row => row.phase === 'completed' && row.requestId.endsWith(zero)), 'errorCode'), false);
  assert.deepEqual(trace.events.at(-1).pendingRequestIds, ['sdk:' + process.pid + ':' + pending]);
  assert.equal(trace.events.at(-1).sdkStarts, 3); assert.equal(trace.events.at(-1).cliStarts, 0);
});

test('SDK routing attribution is retained exactly and never inferred when absent', async t => {
  const item = fixture(), observer = observe(item); t.after(observer.finish);
  const cases = [{ source_id: 'notion-eu', library: '01234567-89ab-cdef-0123-456789abcdef' }, { source_id: null, library: null }, {}];
  const ids = [];
  for (const attribution of cases) {
    const id = crypto.randomUUID(); ids.push(id);
    publishSdk(id, 'start', { operation: 'list', ...attribution, credential: secret });
    publishSdk(id, 'end', { operation: 'list', ...attribution, elapsed_ms: 1, status: 'completed', sdk_started: true,
      metrics_observed: true, request_metrics: { trace_enabled: true, total_requests: 0, trace_dropped: 0, trace: [] } });
  }
  observer.finish();
  const trace = await readSourceObservation(item.output);
  assert.equal(trace.complete, true);
  for (const [index, id] of ids.entries()) for (const row of trace.events.filter(row => ['started', 'completed'].includes(row.phase) && row.requestId.endsWith(id))) {
    assert.deepEqual(Object.fromEntries(['source_id', 'library'].filter(key => Object.hasOwn(row, key)).map(key => [key, row[key]])), cases[index]);
  }
  assert.equal(fs.readFileSync(item.output, 'utf8').includes(secret), false);
  const changed = reseal(trace.events.map(row => row.phase === 'completed' && row.requestId.endsWith(ids[0]) ? { ...row, source_id: 'different-source' } : row));
  const file = path.join(item.base, 'changed-source.jsonl');
  fs.writeFileSync(file, changed.map(row => JSON.stringify(row)).join('\n') + '\n');
  const replay = await readSourceObservation(file);
  assert.equal(replay.complete, false);
  assert.ok(replay.errors.includes('changed-sdk-source-attribution'));
});

test('contradictory SDK source attribution remains an observation error', async t => {
  const item = fixture(), observer = observe(item); t.after(observer.finish);
  const id = crypto.randomUUID(), library = '01234567-89ab-cdef-0123-456789abcdef';
  publishSdk(id, 'start', { source_id: 'source-a', library });
  publishSdk(id, 'end', { source_id: 'source-b', library, elapsed_ms: 1, status: 'completed', sdk_started: true,
    metrics_observed: true, request_metrics: { trace_enabled: true, total_requests: 0, trace_dropped: 0, trace: [] } });
  observer.finish();
  const trace = await readSourceObservation(item.output);
  assert.equal(trace.complete, false);
  assert.equal(trace.events.filter(row => row.phase === 'completed').length, 0);
  assert.equal(trace.events.filter(row => row.phase === 'observer_error').length, 1);
});

for (const operation of ['library-selection', 'library', 'list', 'source-members', 'files', 'read-resources', 'resolve']) test('one ' + operation + ' is one observed SDK operation with its complete request ledger', async t => {
  const item = fixture(), observer = observe(item); t.after(observer.finish);
  const id = crypto.randomUUID();
  publishSdk(id, 'start', { operation });
  publishSdk(id, 'end', { operation, elapsed_ms: 4, status: 'completed', sdk_started: true,
    metrics_observed: true, request_metrics: requestMetrics() });
  observer.finish();
  const trace = await readSourceObservation(item.output);
  assert.equal(trace.complete, true); assert.deepEqual(trace.errors, []);
  assert.equal(trace.events.at(-1).sdkStarts, 1); assert.equal(trace.events.at(-1).operations, 1);
  assert.deepEqual(trace.events.filter(row => ['started', 'completed'].includes(row.phase)).map(row => row.operation), [operation, operation]);
  assert.equal(trace.events.filter(row => row.phase === 'attempt').length, 2);
  assert.equal(trace.events.find(row => row.phase === 'metrics').total_requests, 2);
});

test('candidate snapshots retain exact local SDK attribution and zero-request metrics without candidate bodies', async t => {
  const item = fixture(), observer = observe(item); t.after(observer.finish);
  const id = crypto.randomUUID(), operation = 'candidates', source_id = 'source-a';
  const library = '01234567-89ab-cdef-0123-456789abcdef';
  publishSdk(id, 'start', { operation, source_id, library, candidates: [{ body: secret, url: privateUrl }] });
  publishSdk(id, 'end', { operation, source_id, library, elapsed_ms: 1, status: 'completed', sdk_started: true,
    metrics_observed: true, request_metrics: { trace_enabled: true, total_requests: 0, trace_dropped: 0, trace: [], credentials: secret } });
  observer.finish();
  const trace = await readSourceObservation(item.output);
  assert.equal(trace.complete, true); assert.deepEqual(trace.errors, []);
  assert.deepEqual(trace.events.filter(row => ['started', 'completed'].includes(row.phase))
    .map(row => ({ operation: row.operation, source_id: row.source_id, library: row.library })),
  [{ operation, source_id, library }, { operation, source_id, library }]);
  assert.equal(trace.events.filter(row => ['attempt', 'wait'].includes(row.phase)).length, 0);
  const metrics = trace.events.find(row => row.phase === 'metrics');
  assert.equal(metrics.observed, true); assert.equal(metrics.complete, true); assert.equal(metrics.total_requests, 0);
  const saved = fs.readFileSync(item.output, 'utf8');
  assert.equal(saved.includes(secret), false); assert.equal(saved.includes(privateUrl), false);
});

test('candidate HTTP remains observed evidence instead of being hidden as a local zero-request result', async t => {
  const item = fixture(), observer = observe(item); t.after(observer.finish);
  const id = crypto.randomUUID(), operation = 'candidates';
  publishSdk(id, 'start', { operation });
  publishSdk(id, 'end', { operation, elapsed_ms: 4, status: 'completed', sdk_started: true,
    metrics_observed: true, request_metrics: requestMetrics() });
  observer.finish();
  const trace = await readSourceObservation(item.output);
  assert.equal(trace.complete, true); assert.deepEqual(trace.errors, []);
  assert.equal(trace.events.filter(row => row.phase === 'attempt').length, 2);
  assert.equal(trace.events.find(row => row.phase === 'metrics').total_requests, 2);
});

test('an unknown SDK operation remains an observation error instead of a complete zero-cost ledger', async t => {
  const item = fixture(), observer = observe(item); t.after(observer.finish);
  const id = crypto.randomUUID(), operation = 'future-operation';
  publishSdk(id, 'start', { operation });
  publishSdk(id, 'end', { operation, elapsed_ms: 0, status: 'completed', sdk_started: true,
    metrics_observed: true, request_metrics: { trace_enabled: true, total_requests: 0, trace_dropped: 0, trace: [] } });
  observer.finish();
  const trace = await readSourceObservation(item.output);
  assert.equal(trace.complete, false);
  assert.equal(trace.events.filter(row => row.phase === 'observer_error').length, 2);
  assert.equal(trace.events.at(-1).errors, 2);
  assert.equal(trace.events.filter(row => row.phase === 'metrics').length, 0);
});

test('content-search lifecycle is observed while unmeasured MCP HTTP stays unknown', async t => {
  const item = fixture(), observer = observe(item); t.after(observer.finish);
  const id = crypto.randomUUID(), operation = 'content-search';
  publishSdk(id, 'start', { operation });
  publishSdk(id, 'end', { operation, elapsed_ms: 1, status: 'completed', sdk_started: true,
    metrics_observed: false, request_metrics: null });
  observer.finish();
  const trace = await readSourceObservation(item.output);
  assert.equal(trace.complete, true); assert.deepEqual(trace.errors, []);
  assert.deepEqual(trace.events.filter(row => ['started', 'completed'].includes(row.phase)).map(row => row.operation), [operation, operation]);
  const metrics = trace.events.find(row => row.phase === 'metrics');
  assert.equal(metrics.observed, false); assert.equal(metrics.complete, false); assert.equal(metrics.total_requests, null);
});

test('evidence write failure cannot escape a source event or change host exit behavior', async () => {
  const item = fixture(); let writes = 0;
  const observer = observe(item, { fs: { ...fs, writeSync(...args) {
    if (writes++ > 0) throw new Error('fixture disk failure');
    return fs.writeSync(...args);
  } } });
  assert.doesNotThrow(() => publishSdk(crypto.randomUUID(), 'start'));
  assert.doesNotThrow(observer.finish);
  const trace = await readSourceObservation(item.output);
  assert.equal(trace.complete, false); assert.ok(trace.errors.includes('missing-end-boundary'));
});

test('serialized preload runs only in the intended owner and leaves the inheriting CLI child unchanged', async () => {
  const item = fixture({ code: 0 }), owner = path.join(item.base, 'owner.mjs'), preload = path.join(item.base, 'preload.mjs');
  fs.writeFileSync(owner, "import {spawn} from 'node:child_process';\nconst child=spawn(process.execPath,[" + JSON.stringify(item.cli)
    + ",'list'],{stdio:['ignore','pipe','pipe']}); child.stdout.on('data',chunk=>process.stdout.write(chunk));"
    + "child.stderr.on('data',chunk=>process.stderr.write(chunk));child.on('error',()=>{process.exitCode=90});child.on('close',code=>{process.exitCode=code});\n");
  fs.writeFileSync(preload, sourceObserverPreloadSource({ output: item.output, checkoutRoot: process.cwd(), clockId: 'preload-test',
    cliPath: item.cli, ownerEntry: owner, ownerParentPid: process.pid }));
  const expected = await consume(owner, [], { ...process.env, NODE_OPTIONS: '', SOURCE_TEST_SECRET: secret });
  const actual = await consume(owner, [], { ...process.env, NODE_OPTIONS: '--import=' + pathToFileURL(preload).href, SOURCE_TEST_SECRET: secret });
  assert.deepEqual(actual, expected);
  const trace = await readSourceObservation(item.output);
  assert.equal(trace.complete, true); assert.equal(trace.events.filter(row => row.phase === 'source_observer_start').length, 1);
  assert.equal(trace.events.at(-1).operations, 1); assert.equal(trace.events.at(-1).cliStarts, 1);
});

function reseal(rows) {
  let previous = null;
  return rows.map((row, index) => {
    const { eventSha256, ...body } = row;
    const next = { ...body, sequence: index + 1, previousSha256: previous };
    previous = crypto.createHash('sha256').update(JSON.stringify(next)).digest('hex');
    return { ...next, eventSha256: previous };
  });
}
test('partial, malformed, missing-attempt and missing-close ledgers remain available but cannot pass completeness', async t => {
  const item = fixture(), observer = observe(item); await consume(item.cli, ['list']); observer.finish();
  const original = fs.readFileSync(item.output, 'utf8'), trace = (await readSourceObservation(item.output)).events;
  const cases = [
    ['partial-line', original.slice(0, -1)], ['null', 'null\n'], ['array', '[]\n'], ['invalid-json', '{\n'],
    ['missing-end', trace.slice(0, -1)],
    ['missing-attempt', reseal(trace.filter(row => row.phase !== 'attempt' || row.attempt !== 2))],
    ['missing-close', reseal(trace.filter(row => row.phase !== 'completed'))],
    ['wrong-clock', reseal(trace.map(row => row.phase === 'metrics' ? { ...row, clockId: 'another' } : row))],
    ['duplicate-close', reseal(trace.flatMap(row => row.phase === 'completed' ? [row, row] : [row]))],
  ];
  for (const [name, rows] of cases) await t.test(name, async () => {
    const file = path.join(item.base, name + '.jsonl');
    const raw = typeof rows === 'string' ? rows : rows.map(row => JSON.stringify(row)).join('\n') + '\n';
    fs.writeFileSync(file, raw);
    const result = await readSourceObservation(file);
    assert.equal(result.complete, false); assert.ok(result.errors.length > 0);
    assert.equal(fs.readFileSync(file, 'utf8'), raw);
  });
  const missing = await readSourceObservation(path.join(item.base, 'never-started.jsonl'));
  assert.equal(missing.complete, false); assert.deepEqual(missing.events, []);
  assert.throws(() => observe(item, { output: path.join(item.base, 'rejected.jsonl'), checkoutRoot: item.base }), /OUTSIDE_CHECKOUT/);
});

function localChild(file, args, options = {}) {
  const child = cp.spawn(file, args, { stdio: ['ignore', 'pipe', 'pipe'], ...options });
  const stdout = [], stderr = [], errors = [];
  child.stdout?.on('data', chunk => stdout.push(Buffer.from(chunk)));
  child.stderr?.on('data', chunk => stderr.push(Buffer.from(chunk)));
  child.on('error', error => errors.push(error.code));
  const closed = new Promise(resolve => child.once('close', (code, signal) => resolve({
    code, signal, errors, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString(),
  })));
  return { child, closed };
}

test('unmatched direct children retain identity and natural lifecycle without observing their transport or changing execution', async t => {
  const item = fixture(), args = ['-e', 'process.stdout.write(process.argv[1]); process.stderr.write(process.env.SOURCE_TEST_SECRET); process.exitCode=7', privateUrl];
  const env = { ...process.env, SOURCE_TEST_SECRET: secret }, expected = await localChild(process.execPath, args, { env }).closed;
  const spawn = cp.spawn, observer = observe(item); t.after(observer.finish);
  const child = localChild(process.execPath, args, { env }), actual = await child.closed; observer.finish();
  assert.deepEqual(actual, expected); assert.equal(cp.spawn, spawn);
  const trace = await readSourceObservation(item.output), start = trace.events.find(row => row.phase === 'unmatched_child_start');
  assert.equal(trace.complete, true); assert.deepEqual(trace.errors, []);
  assert.equal(start.parentPid, process.pid); assert.equal(start.transport, 'unknown');
  assert.equal(start.argvSha256, crypto.createHash('sha256').update(JSON.stringify(child.child.spawnargs)).digest('hex'));
  assert.equal(start.argumentCount, child.child.spawnargs.length);
  const lifecycle = trace.events.filter(row => row.childId === start.childId);
  assert.deepEqual(lifecycle.map(row => row.phase), ['unmatched_child_start', 'unmatched_child_spawn', 'unmatched_child_exit', 'unmatched_child_close']);
  assert.ok(lifecycle.slice(1).every(row => row.parentPid === process.pid && row.childPid === child.child.pid));
  assert.equal(lifecycle.at(-1).code, 7); assert.equal(lifecycle.at(-1).signal, null);
  assert.equal(trace.unmatchedChildLifecycle.complete, true); assert.equal(trace.unmatchedChildLifecycle.closes, 1);
  assert.equal(trace.events.at(-1).unmatchedChildren, 1); assert.deepEqual(trace.events.at(-1).pendingChildIds, []);
  assert.equal(trace.events.filter(row => ['started','metrics','completed'].includes(row.phase)).length, 0);
  const raw = fs.readFileSync(item.output, 'utf8');
  for (const value of [secret, privateUrl, args[1], process.execPath]) assert.equal(raw.includes(value), false);
});

test('an unmatched spawn failure has an error and close, no invented PID, spawn or exit', async t => {
  const item = fixture(), observer = observe(item); t.after(observer.finish);
  const actual = await localChild(path.join(item.base, 'missing-executable'), []).closed; observer.finish();
  assert.deepEqual(actual.errors, ['ENOENT']);
  const trace = await readSourceObservation(item.output), lifecycle = trace.events.filter(row => row.childId);
  assert.deepEqual(lifecycle.map(row => row.phase), ['unmatched_child_start','unmatched_child_error','unmatched_child_close']);
  assert.equal(lifecycle[1].code, 'ENOENT'); assert.equal(lifecycle[1].childPid, null); assert.equal(lifecycle[2].childPid, null);
  assert.equal(lifecycle[2].code, actual.code); assert.equal(trace.complete, true);
  assert.equal(trace.unmatchedChildLifecycle.spawns, 0); assert.equal(trace.unmatchedChildLifecycle.exits, 0);
  assert.equal(trace.unmatchedChildLifecycle.errors, 1); assert.equal(trace.unmatchedChildLifecycle.closes, 1);
});

test('real AbortSignal cancellation records error, exit and close without treating them as duplicate completion', async t => {
  const item = fixture(), controller = new AbortController(), observer = observe(item); t.after(observer.finish);
  const value = localChild(process.execPath, ['-e', 'setTimeout(()=>{},10000)'], { signal: controller.signal });
  await new Promise(resolve => value.child.once('spawn', resolve)); controller.abort();
  const actual = await value.closed; observer.finish();
  assert.deepEqual(actual.errors, ['ABORT_ERR']); assert.equal(actual.signal, 'SIGTERM');
  const trace = await readSourceObservation(item.output);
  assert.equal(trace.complete, true); assert.deepEqual(trace.errors, []);
  assert.deepEqual(trace.events.filter(row => row.childId).map(row => row.phase),
    ['unmatched_child_start','unmatched_child_spawn','unmatched_child_error','unmatched_child_exit','unmatched_child_close']);
  assert.equal(trace.unmatchedChildLifecycle.errors, 1); assert.equal(trace.unmatchedChildLifecycle.closes, 1);
});

test('direct-child exit does not stand in for close while a descendant still holds stdio', async t => {
  const item = fixture(), observer = observe(item); t.after(observer.finish);
  const script = 'const {spawn}=require("node:child_process"); spawn(process.execPath,["-e",\'setTimeout(()=>process.stdout.write("tail"),250)\'],{stdio:["ignore",1,2]}).unref()';
  const value = localChild(process.execPath, ['-e', script]);
  await new Promise(resolve => value.child.once('exit', resolve));
  const during = await readSourceObservation(item.output, { final: false });
  assert.equal(during.unmatchedChildLifecycle.exits, 1); assert.equal(during.unmatchedChildLifecycle.closes, 0);
  assert.equal(during.unmatchedChildLifecycle.complete, false); assert.equal(during.unmatchedChildLifecycle.pendingChildIds.length, 1);
  const actual = await value.closed; observer.finish();
  assert.equal(actual.stdout, 'tail');
  const after = await readSourceObservation(item.output);
  assert.equal(after.complete, true); assert.equal(after.unmatchedChildLifecycle.starts, 1);
  assert.equal(after.unmatchedChildLifecycle.closes, 1); assert.equal(after.unmatchedChildLifecycle.descendants, 'unobserved');
});

test('unknown-child observation does not resume stdout and a premature owner finish retains pending identity', async t => {
  const item = fixture(), observer = observe(item); t.after(observer.finish);
  const child = cp.spawn(process.execPath, ['-e', 'setTimeout(()=>process.stdout.write("late"),100)'], { stdio:['ignore','pipe','ignore'] });
  const closed = new Promise(resolve => child.once('close', resolve));
  await new Promise(resolve => child.once('spawn', resolve));
  assert.equal(child.stdout.listenerCount('data'), 0); assert.equal(child.stdout.readableFlowing, null);
  observer.finish(); child.stdout.resume(); await closed;
  const trace = await readSourceObservation(item.output);
  assert.equal(trace.complete, false); assert.deepEqual(trace.errors, []);
  assert.equal(trace.unmatchedChildLifecycle.closes, 0); assert.equal(trace.unmatchedChildLifecycle.pendingChildIds.length, 1);
  assert.deepEqual(trace.events.at(-1).pendingChildIds, trace.unmatchedChildLifecycle.pendingChildIds);
});

test('error monitoring preserves an otherwise unhandled child error and owner failure', async () => {
  const item = fixture(), owner = path.join(item.base, 'unhandled-owner.mjs'), preload = path.join(item.base, 'unhandled-preload.mjs');
  fs.writeFileSync(owner, 'import {spawn} from "node:child_process"; spawn(' + JSON.stringify(path.join(item.base, 'missing-executable')) + ',[],{stdio:"ignore"});\n');
  fs.writeFileSync(preload, sourceObserverPreloadSource({ output:item.output, checkoutRoot:process.cwd(), clockId:'unhandled-test',
    cliPath:item.cli, ownerEntry:owner, ownerParentPid:process.pid }));
  const actual = await localChild(process.execPath, [owner], { env:{...process.env,NODE_OPTIONS:'--import='+pathToFileURL(preload).href} }).closed;
  assert.equal(actual.code, 1); assert.match(actual.stderr, /Unhandled 'error' event/);
  const trace = await readSourceObservation(item.output);
  assert.equal(trace.complete, false); assert.deepEqual(trace.errors, []);
  assert.equal(trace.unmatchedChildLifecycle.errors, 1); assert.equal(trace.unmatchedChildLifecycle.closes, 0);
});

test('missing, duplicate, cross-parent and inconsistent unknown-child terminal records are rejected', async t => {
  const item = fixture(), observer = observe(item); await localChild(process.execPath, ['-e','process.exitCode=0']).closed; observer.finish();
  const trace = (await readSourceObservation(item.output)).events;
  const cases = [
    ['missing-spawn', trace.filter(row => row.phase !== 'unmatched_child_spawn')],
    ['missing-exit', trace.filter(row => row.phase !== 'unmatched_child_exit')],
    ['missing-close', trace.filter(row => row.phase !== 'unmatched_child_close')],
    ['duplicate-close', trace.flatMap(row => row.phase === 'unmatched_child_close' ? [row,row] : [row])],
    ['cross-parent', trace.map(row => row.phase === 'unmatched_child_close' ? {...row,parentPid:row.parentPid+1} : row)],
    ['wrong-child-pid', trace.map(row => row.phase === 'unmatched_child_close' ? {...row,childPid:row.childPid+1} : row)],
    ['changed-exit-code', trace.map(row => row.phase === 'unmatched_child_close' ? {...row,code:7} : row)],
    ['wrong-close-count', trace.map(row => row.phase === 'source_observer_end' ? {...row,unmatchedChildCloses:0} : row)],
    ['unknown-contract', trace.map(row => row.phase === 'source_observer_start' ? {...row,unmatchedChildLifecycleVersion:2} : row)],
  ];
  for (const [name, rows] of cases) await t.test(name, async () => {
    const file = path.join(item.base, name+'.jsonl'), raw = reseal(rows).map(row=>JSON.stringify(row)).join('\n')+'\n';
    fs.writeFileSync(file,raw); const actual = await readSourceObservation(file);
    assert.equal(actual.complete,false); assert.ok(actual.errors.length>0); assert.equal(fs.readFileSync(file,'utf8'),raw);
  });
});

test('a real detached bash child closes normally but retains unknown transport', { skip:process.platform==='win32' }, async t => {
  const item=fixture(),observer=observe(item);t.after(observer.finish);
  const value=localChild('/bin/bash',['-c','printf "%s" "$1"','_',secret],{detached:true});
  const actual=await value.closed;observer.finish();
  assert.equal(actual.code,0);assert.equal(actual.stdout,secret);
  const trace=await readSourceObservation(item.output),start=trace.events.find(row=>row.phase==='unmatched_child_start');
  assert.equal(trace.complete,true);assert.equal(start.detached,true);assert.equal(start.transport,'unknown');
  assert.equal(trace.unmatchedChildLifecycle.closes,1);assert.equal(trace.unmatchedChildLifecycle.descendants,'unobserved');
  assert.equal(trace.events.filter(row=>row.phase==='metrics'||row.phase==='attempt').length,0);
  assert.equal(fs.readFileSync(item.output,'utf8').includes(secret),false);
});

test('source quiet boundary waits for the observed unknown child close and records its identity', async t => {
  const item=fixture(),observer=observe(item);t.after(observer.finish);
  const value=localChild(process.execPath,['-e','setTimeout(()=>{},1000)']);
  let closed=false;value.closed.then(()=>{closed=true});
  const boundary=await settleSource(item.output,'sdk'),closedAtBoundary=closed;
  await value.closed;observer.finish();
  const trace=await readSourceObservation(item.output),start=trace.events.find(row=>row.phase==='unmatched_child_start');
  assert.equal(closedAtBoundary,true);assert.equal(boundary.quiet,true);assert.deepEqual(boundary.childIds,[start.childId]);
  assert.equal(trace.unmatchedChildLifecycle.complete,true);
});

test('legacy unmatched starts remain readable without inventing lifecycle receipts', async () => {
  const item=fixture(),observer=observe(item);await localChild(process.execPath,['-e','process.exitCode=0']).closed;observer.finish();
  const events=(await readSourceObservation(item.output)).events;
  const legacy=events.filter(row=>['source_observer_start','unmatched_child_start','source_observer_end'].includes(row.phase)).map(row=>{
    const value={...row};
    if(value.phase==='source_observer_start')delete value.unmatchedChildLifecycleVersion;
    if(value.phase==='unmatched_child_start') {
      for(const key of ['childId','parentPid','childPid','argvSha256','detached'])delete value[key];
      value.kind='observer';
    }
    if(value.phase==='source_observer_end') {delete value.unmatchedChildCloses;delete value.pendingChildIds;}
    return value;
  });
  const file=path.join(item.base,'legacy.jsonl');fs.writeFileSync(file,reseal(legacy).map(row=>JSON.stringify(row)).join('\n')+'\n');
  const actual=await readSourceObservation(file);
  assert.equal(actual.complete,true);assert.deepEqual(actual.errors,[]);assert.equal(actual.unmatchedChildLifecycle,null);
  assert.equal(actual.events.at(-1).unmatchedChildren,1);
});


test('directory inventory proof is attached to the actual passive child ledger without changing output or privacy', async t => {
  const { captureDirectoryInventorySpawn } = await import('./notion-agent-inventory-evidence.mjs');
  const item = fixture(), cwd = fs.realpathSync(item.base), env = { PATH: '/bin:/usr/bin', SOURCE_TEST_SECRET: secret };
  const expected = await localChild('/bin/bash', ['-c', 'pwd'], { cwd, env }).closed;
  const original = cp.spawn, observer = observe(item, { captureDirectoryInventorySpawn }); t.after(observer.finish);
  const actual = await localChild('/bin/bash', ['-c', 'pwd'], { cwd, env }).closed;
  await localChild('/bin/bash', ['-c', 'pwd'], { cwd, env: { ...env, BASH_ENV: '/unreviewed/startup' } }).closed;
  observer.finish();
  assert.deepEqual(actual, expected); assert.equal(cp.spawn, original);
  const trace = await readSourceObservation(item.output), starts = trace.events.filter(row => row.phase === 'unmatched_child_start');
  assert.equal(trace.complete, true); assert.deepEqual(trace.errors, []); assert.equal(starts.length, 2);
  assert.equal(starts[0].directoryInventory.kind, 'bounded-directory-inventory');
  assert.equal(starts[0].directoryInventory.cwd, cwd);
  assert.equal(starts[1].directoryInventory, undefined);
  const close = trace.events.find(row => row.phase === 'unmatched_child_close' && row.childId === starts[0].childId);
  assert.equal(close.directoryInventoryUnchanged, true);
  assert.equal(starts[0].transport, 'unknown');
  assert.equal(fs.readFileSync(item.output, 'utf8').includes(secret), false);
});
