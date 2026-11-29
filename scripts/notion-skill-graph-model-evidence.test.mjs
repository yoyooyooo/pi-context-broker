import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as crypto from 'node:crypto';
import * as path from 'node:path';
import { channel } from 'node:diagnostics_channel';
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { graphSourceViews, observeGraphSdk, graphSourceAccounting } from './notion-skill-graph-model-evidence.mjs';
import { skillIdentity, skillFileRef } from './skill-ref-fixture.mjs';
import { safeRequestMetrics } from './notion-default-context.mjs';
import { systemTempRoot } from './verification-paths.mjs';
const hash = value => crypto.createHash('sha256').update(value).digest('hex');
const canonical = value => value === null || typeof value !== 'object' ? JSON.stringify(value) : Array.isArray(value)
  ? '[' + value.map(canonical).join(',') + ']' : '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}';
const save = (file, value) => writeFile(file, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 });
const lines = async file => (await readFile(file, 'utf8')).trim().split('\n').filter(Boolean).map(JSON.parse);
const emptyMetrics = { trace_enabled: true, total_requests: 0, trace_dropped: 0, trace: [] };
const fixtureLibrary = '22222222-3333-4444-8555-666666666666';

function sourceFixture(owner = 'root', resources = [{ path: 'guide.md', content: 'Complete resource bytes.\n' }]) {
  const body = '# Complete source\nUse the resource when needed.\n', resource = resources[0].content;
  const scope = 'a'.repeat(64), snapshot = 's_' + hash(body), version = hash('version-controlled');
  const id = skillIdentity(fixtureLibrary, owner), uuid = '11111111-2222-4333-8444-555555555555';
  const rootRef = skillFileRef(id, 'SKILL.md');
  const record = { id, ref: rootRef, kind: 'skill', entrypoint: 'SKILL.md', name: 'Root', alias: 'root', description: 'Controlled complete source', enabled: true,
    locator: { type: 'shared_skill', library_id: fixtureLibrary, skill_id: owner, database_id: uuid, data_source_id: uuid, page_id: uuid }, default_context: true };
  const ref = name => skillFileRef(id, name, snapshot);
  const files = [{ path: 'SKILL.md', bytes: Buffer.byteLength(body), sha256: hash(body), mode: '100644', ref: ref('SKILL.md', 'file-main') },
    ...resources.map((file, index) => ({ path: file.path, bytes: Buffer.byteLength(file.content), sha256: hash(file.content), mode: '100644', ref: ref(file.path, index ? 'file-resource-' + index : 'file-guide') }))];
  const bindings = files.map((file, index) => ({ path: file.path, file_id: index ? index === 1 ? 'file-guide' : 'file-resource-' + (index - 1) : 'file-main', page_id: index ? 'resource-page-' + index : uuid }));
  const binding = { scope, record, snapshot_id: snapshot, version_id: version, body_sha256: hash(body), ref: files[0].ref };
  const node = { id, state: 'prepared', record, path: 'SKILL.md', ref: files[0].ref, content: body, bytes: Buffer.byteLength(body), body_sha256: hash(body), binding, files, required: [], candidates: [], references: [] };
  const manifest = { complete: true, scope, snapshot_id: snapshot, version_id: version, record, entrypoint: 'SKILL.md',
    files: files.map(({ ref, ...file }) => file), file_bindings: bindings };
  const entry = { id, local: { artifact_id: snapshot, directory: '/state/packages/' + snapshot + '/tree', entry_path: '/state/packages/' + snapshot + '/tree/SKILL.md' }, manifest, manifest_sha256: hash(canonical(manifest)), source_body: { kind: 'verified_snapshot_entry', ref: node.ref,
    path: node.path, bytes: node.bytes, sha256: node.body_sha256, range: { start: 1, end: body.split('\n').length, total_lines: body.split('\n').length }, has_more: false },
    materialization: { status: 'all_files_ready', paths: files.map(file => file.path) }, projection: { status: 'identity', compiler: 'source-identity/v1',
      source_body_sha256: hash(body), projection_sha256: hash(body), relations_sha256: hash('relations'), bytes: node.bytes } };
  const value = { version: 2, status: 'ready', preparation: { status: 'ready', purpose: 'inspect', scope, roots: [{ id }], nodes: [node], required: [] }, entries: [entry] };
  return { body, resource, contents: [{ path: 'SKILL.md', content: body }, ...resources], scope, snapshot, version, id, rootRef, record, files, bindings, binding, node, manifest, entry, value };
}

test('SDK evidence views bind original complete bodies and manifests without inventing CLI operations', () => {
  const fixture = sourceFixture(), receipt = { transport: 'sdk', requestId: 'observed-consume', operation: 'consume', status: 'completed', resultObserved: true, value: fixture.value };
  const original = JSON.stringify(receipt), views = graphSourceViews([receipt]);
  assert.equal(views.preparations.length, 1); assert.equal(views.entries.length, 1);
  assert.equal(views.entries[0].operation, 'consume'); assert.equal(views.entries[0].requestId, receipt.requestId);
  assert.equal(views.entries[0].value.content, fixture.body); assert.equal(Object.hasOwn(views.entries[0], 'command'), false);
  assert.equal(JSON.stringify(receipt), original);
  for (const mutate of [value => { value.entries.pop(); }, value => { value.entries[0].manifest.scope = 'another'; },
    value => { value.entries[0].manifest_sha256 = 'b'.repeat(64); }, value => { value.preparation.nodes[0].content += 'truncated'; },
    value => { value.entries[0].source_body.has_more = true; }, value => { value.entries[0].source_body.range.start = 2; },
    value => { value.entries[0].materialization.paths = []; }]) {
    const changed = structuredClone(receipt); mutate(changed.value); assert.throws(() => graphSourceViews([changed]));
  }
  assert.equal(graphSourceViews([{ ...receipt, resultObserved: false }]).entries.length, 0);
});

test('SDK observer retains actual return values and one complete metric receipt per invocation', async () => {
  const root = await mkdtemp(path.join(await systemTempRoot(), 'graph-sdk-observer-'));
  const responses = path.join(root, 'responses'), ledger = path.join(root, 'source.jsonl'); await mkdir(responses); await writeFile(ledger, '');
  const observer = observeGraphSdk({ channel, fs, paths: { ledger, responses, storeRoot: root }, safeMetrics: safeRequestMetrics });
  const fixture = sourceFixture();
  const publish = (id, operation, value, requestMetrics = emptyMetrics) => {
    channel('context-broker.notion-sdk').publish({ version: 1, event: 'start', id, operation, pid: process.pid });
    channel('context-broker.notion-sdk-result').publish({ version: 1, id, operation, value });
    channel('context-broker.notion-sdk').publish({ version: 1, event: 'end', id, operation, pid: process.pid, status: 'completed', sdk_started: true, metrics_observed: true, request_metrics: requestMetrics });
  };
  publish('catalog', 'list', { scope: fixture.scope, records: [fixture.record] });
  publish('manifest', 'files', fixture.value.entries[0].manifest);
  publish('consumption', 'consume', fixture.value);
  const resolution = { scope: fixture.scope, record: fixture.record, ref: fixture.files[1].ref };
  publish('resolution', 'resolve', resolution, { ...emptyMetrics, total_requests: 1, trace: [{ event: 'attempt', attempt: 1,
    kind: 'notion_metadata', method: 'POST', started_ms: 0, duration_ms: 1, outcome: 'success',
    request_bytes: 2, response_bytes: 37, http_status: 200, request_id: 'resolve-metadata', rate_limit_reason: null, retry_after_seconds: null }] });
  const cached = { kind: 'snapshot', libraryId: fixture.record.locator.library_id, scope: fixture.scope,
    verifiedAt: 1000, fetched_at: 1000, stale: true, coverage: 'complete', records: [fixture.record], denials: [], generation: 1 };
  publish('cached', 'candidates', cached);
  publish('selected-library', 'library-selection', fixture.record.locator.library_id);
  publish('library', 'library', { library_id: fixture.record.locator.library_id });
  observer.close();
  const receipts = await Promise.all(['catalog', 'manifest', 'consumption', 'resolution', 'cached', 'selected-library', 'library'].map(async id => JSON.parse(await readFile(path.join(responses, id + '.json'), 'utf8'))));
  assert.deepEqual(receipts[2].value, fixture.value);
  assert.deepEqual(graphSourceViews([receipts[1]]), { directories: [], localViews: [], preparations: [], entries: [], resources: [] }, 'File metadata is not a directory, prepared graph or delivered body');
  assert.deepEqual(receipts[3].value, resolution);
  assert.deepEqual(graphSourceViews([receipts[3]]), { directories: [], localViews: [], preparations: [], entries: [], resources: [] }, 'Resolving an identity does not read a body, prepare a graph or deliver a resource');
  assert.deepEqual(receipts[4].value, cached);
  assert.deepEqual(graphSourceViews(receipts.slice(4)), { directories: [], localViews: [], preparations: [], entries: [], resources: [] }, 'Cached candidates and Library operations do not prove a current directory, preparation or delivered body');
  const events = await lines(ledger), accounting = graphSourceAccounting(events, receipts, { sourceMode: 'sdk', requireConsumption: true });
  assert.deepEqual(accounting.sdk_calls, { 'local-reserve': 0, 'local-commit': 0, 'local-release': 0, 'local-view': 0, 'local-read': 0, 'local-consume': 0, 'service-sync': 0, 'library-selection': 1, library: 1, candidates: 1, list: 1, 'source-members': 0, files: 1, consume: 1, read: 0, 'read-resources': 0, resolve: 1, 'content-search': 0 }); assert.equal(accounting.actual_http_attempts, 1);
  assert.equal(accounting.source_results_observed, 7);
  for (const operation of ['candidates', 'library-selection']) {
    assert.throws(() => graphSourceAccounting(events, receipts.map(item => item.operation === operation ? { ...item, metrics: receipts[3].metrics } : item), { sourceMode: 'sdk' }), /local SDK operation cannot make HTTP requests/);
    assert.throws(() => graphSourceAccounting(events, receipts.map(item => item.operation === operation ? { ...item, metrics: null } : item), { sourceMode: 'sdk' }), /metrics/);
  }
  const contentEvents = [...events, { phase: 'sdk-start', requestId: 'content', operation: 'content-search' },
    { phase: 'sdk-end', requestId: 'content', operation: 'content-search' }];
  for (const metrics of [null, emptyMetrics]) {
    const contentReceipts = [...receipts, { transport: 'sdk', requestId: 'content', operation: 'content-search',
      status: 'completed', resultObserved: true, metrics, value: { kind: 'results', records: [] } }];
    const content = graphSourceAccounting(contentEvents, contentReceipts, { sourceMode: 'sdk' });
    assert.equal(content.sdk_calls['content-search'], 1);
    assert.equal(content.actual_http_attempts, null, 'REST metrics cannot supply an MCP HTTP total');
  }
  assert.throws(() => graphSourceAccounting(events.filter(event => event.requestId !== 'consumption'),
    receipts.filter(item => item.requestId !== 'consumption'), { sourceMode: 'sdk', requireConsumption: true }), /real consumer/);
  assert.throws(() => graphSourceAccounting(events.map(event => event.requestId === 'manifest' ? { ...event, operation: 'future-operation' } : event),
    receipts.map(item => item.requestId === 'manifest' ? { ...item, operation: 'future-operation' } : item), { sourceMode: 'sdk' }), /Unknown SDK operation/);
  assert.throws(() => graphSourceAccounting([], receipts, { sourceMode: 'sdk' }), /missing source observer/);
  assert.throws(() => graphSourceAccounting(events, receipts.map(item => ({ ...item, metrics: null })), { sourceMode: 'sdk' }), /metrics/);
  assert.throws(() => graphSourceAccounting(events, receipts.map(item => item.operation === 'resolve' ? { ...item, metrics: null } : item), { sourceMode: 'sdk' }), /metrics/);
  assert.throws(() => graphSourceAccounting(events, receipts.map(item => item.operation === 'resolve' ? { ...item, resultObserved: false, value: null } : item), { sourceMode: 'sdk' }), /actual return value/);
  assert.throws(() => graphSourceAccounting([...events, { phase: 'alternate-child-api', source: true }], receipts, { sourceMode: 'sdk' }), /CLI child/);
  assert.throws(() => graphSourceAccounting(events.filter(event => event.phase !== 'sdk-end'), receipts, { sourceMode: 'sdk' }), /must finish/);
  assert.throws(() => graphSourceAccounting(events.filter(event => event.phase !== 'sdk-end' || event.operation !== 'resolve'), receipts, { sourceMode: 'sdk' }), /must finish/);
});

test('local V observation retains its actual record and local paths without claiming a consume', () => {
  const fixture = sourceFixture();
  const view = { version: 1, scope: fixture.scope, library_id: fixtureLibrary, generation: 2, revision: 'current',
    entries: [{ id: fixture.id, record: fixture.record, local: fixture.entry.local, requires: [] }], pending: [], failed: [] };
  const receipts = ['local-view', 'local-reserve'].map(operation => ({ transport: 'sdk', operation, requestId: operation,
    status: 'completed', resultObserved: true, value: operation === 'local-reserve' ? { view, reservation_id: 'real-reservation', expires_at: 1000 } : view }));
  const actual = graphSourceViews(receipts);
  assert.deepEqual(actual.localViews.map(row => row.view), [view, view]);
  assert.deepEqual(actual.directories, []); assert.deepEqual(actual.entries, []); assert.deepEqual(actual.preparations, []);
});

test('retired combined catalog and old consume/resource contracts cannot become current evidence', () => {
  const base = { transport: 'sdk', status: 'completed', resultObserved: true, requestId: 'observed' };
  assert.throws(() => graphSourceViews([{ ...base, operation: 'list', value: { version: 1, catalog: {}, directory: {} } }]));
  const fixture = sourceFixture();
  assert.throws(() => graphSourceViews([{ ...base, operation: 'consume', value: { ...fixture.value, version: 1 } }]));
  assert.throws(() => graphSourceViews([{ ...base, operation: 'read-resources', value: { version: 1, status: 'ready' } }]));
});

test('current resource evidence preserves complete Unicode and escaped bytes with its exact owner and fixed file identities', () => {
  const fixture = sourceFixture('resource', [{ path: 'guide.md', content: '雪\r\n"quoted" <tag> & text\n' }, { path: 'empty.md', content: '' }]);
  const files = fixture.contents.slice(1).map((item, index) => ({ ...fixture.files[index + 1], content: item.content,
    encoding: 'utf8', requested_ref: fixture.files[index + 1].ref, file_id: fixture.bindings[index + 1].file_id }));
  const value = { version: 2, status: 'ready', local: fixture.entry.local,
    selection: { scope: fixture.scope, owner: fixture.id, snapshot_id: fixture.snapshot, version_id: fixture.version },
    manifest: fixture.manifest, manifest_sha256: fixture.entry.manifest_sha256, files };
  const receipt = { transport: 'sdk', operation: 'read-resources', requestId: 'resource-only', status: 'completed', resultObserved: true, value };
  const view = graphSourceViews([receipt]);
  assert.equal(view.resources.length, 1); assert.deepEqual(view.entries, []); assert.deepEqual(view.preparations, []);
  assert.deepEqual(view.resources[0].value.files, files);
  for (const alter of [
    value => { value.files[0].content = 'truncated'; },
    value => { value.files.push(value.files[0]); },
    value => { value.selection.owner = 'foreign'; },
    value => { value.files[0].file_id = 'another'; },
    value => { value.files[0].ref = value.files[0].ref.replace(value.selection.snapshot_id, 's_' + 'f'.repeat(64)); },
    value => { value.manifest_sha256 = 'f'.repeat(64); },
  ]) { const changed = structuredClone(receipt); alter(changed.value); assert.throws(() => graphSourceViews([changed])); }
});
