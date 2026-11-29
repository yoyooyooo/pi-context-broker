import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { seedMetadataRetirement, metadataRetirementState, observeMetadataRetirement, readMetadataRetirementEvidence, assertMetadataRetirementEvidence } from './notion-sdk-pi-metadata-retirement.mjs';

const hash = value => createHash('sha256').update(value).digest('hex');
function store() {
  const base = mkdtempSync(join(tmpdir(), 'source-metadata-retirement-')), path = join(base, 'state.sqlite');
  const scope = 'a'.repeat(64), library = '00000000-0000-4000-8000-000000000002', selection = '8'.repeat(64);
  const current = { scope, library_id: library, fetched_at: '2026-11-27T00:00:00.000Z', generation: 1, records: [], rejected_records: [], denied_sources: [],
    coverage: { method: 'explicit_library', exhaustive: true, failed_sources: [] },
    databases: [{ alias: 'library', database_id: '00000000-0000-4000-8000-000000000003',
      shared_library: { version: 2, library_id: library, operation_id: 'library-current',
        skills: { database_id: '00000000-0000-4000-8000-000000000003' } } }] };
  const db = new DatabaseSync(path);
  db.exec('PRAGMA application_id=1314147907;\n'
    + 'CREATE TABLE catalogs(scope TEXT,selection TEXT,generation INTEGER,payload TEXT,PRIMARY KEY(scope,selection));\n'
    + 'CREATE TABLE cache_fences(scope TEXT,identity TEXT,generation INTEGER,retired_through INTEGER,PRIMARY KEY(scope,identity));\n'
    + 'CREATE TABLE identities(id TEXT PRIMARY KEY,scope TEXT);');
  db.prepare('INSERT INTO identities VALUES(?,?)').run('auth', scope);
  db.prepare('INSERT INTO catalogs VALUES(?,?,?,?)').run(scope, selection, 1, JSON.stringify(current));
  db.prepare('INSERT INTO cache_fences VALUES(?,?,?,?)').run(scope, 'catalog-' + selection, 1, 0);
  db.close();
  return { base, path, scope, library, selection, current };
}
function evidence() {
  const f = store(), seed = seedMetadataRetirement(f), piPid = 700;
  seed.seeded_monotonic_ns = '50';
  const closed = structuredClone(seed.after), target = closed.catalogs.find(row => row.selection === f.selection);
  const advanced = { ...f.current, generation: 2, fetched_at: '2026-11-27T00:00:01.000Z' };
  target.generation = 2; target.payload = JSON.stringify(advanced); target.payload_sha256 = hash(target.payload);
  closed.fences.find(row => row.identity === 'catalog-' + f.selection).generation = 2;
  const afterRetire = structuredClone(closed);
  const affected = [...seed.inserted.filter(row => row.role.startsWith('affected-')), { ...seed.target, generation: 2 }];
  for (const row of affected) {
    afterRetire.catalogs = afterRetire.catalogs.filter(item => item.scope !== row.scope || item.selection !== row.selection);
    afterRetire.fences.find(item => item.scope === row.scope && item.identity === 'catalog-' + row.selection).retired_through = row.generation;
  }
  const rebuiltAt = generation => {
    const state = structuredClone(afterRetire), payload = JSON.stringify({ ...f.current, generation });
    state.catalogs.push({ scope: f.scope, selection: f.selection, generation, payload, payload_sha256: hash(payload) });
    state.fences.find(row => row.scope === f.scope && row.identity === 'catalog-' + f.selection).generation = generation;
    return state;
  };
  const snapshot = (kind, event, time, state) => ({ observer_pid: piPid, observer_monotonic_ns: String(time), kind,
    event: { ...event, kind, observer_pid: piPid, observer_monotonic_ns: String(time - 1) }, state });
  const snapshots = [
    snapshot('manager_transport', { event: 'close', child_pid: 800, code: 0, signal: null }, 100, closed),
    snapshot('context-broker.notion-materialization', { event: 'result', status: 'ready', phase: 'management' }, 200, afterRetire),
    snapshot('context-broker.notion-sdk', { operation: 'service-sync', event: 'end', id: 'service-sync', status: 'completed' }, 240, rebuiltAt(3)),
    snapshot('context-broker.notion-sdk-result', { operation: 'list', id: 'complete-list', value: { ...structuredClone(f.current), generation: 4,
      freshness: { policy: 'refresh', stale: false } } }, 400, rebuiltAt(4)),
  ];
  return { seed, piPid, snapshots, events: [...snapshots.slice(0, 3).map(row => row.event),
    { kind: 'context-broker.notion-sdk-result', operation: 'consume', observer_pid: piPid, observer_monotonic_ns: '300', value: { status: 'ready' } },
    { kind: 'context-broker.notion-sdk', operation: 'list', event: 'start', id: 'complete-list', observer_pid: piPid, observer_monotonic_ns: '350' },
    snapshots[3].event,
    { kind: 'context-broker.notion-sdk', operation: 'list', event: 'end', id: 'complete-list', status: 'completed', observer_pid: piPid, observer_monotonic_ns: '410' }],
  frames: [{ type: 'message_start', message: { role: 'user', content: '$root Apply this Skill.' } },
    { type: 'agent_end' }, { type: 'agent_settled', aborted: false },
    { type: 'message_start', message: { role: 'user', content: 'Refresh the explicit directory.' } },
    { type: 'tool_execution_start', toolCallId: 'post-retirement-list', toolName: 'notion_list', args: { refresh: true } },
    { type: 'tool_execution_end', toolCallId: 'post-retirement-list', isError: false }],
  source: [{ phase: 'materialize', method: 'GET', status: 200, terminal: 'finished', request_bytes_complete: true, response_bytes_complete: true,
    started_monotonic_ns: '355', ended_monotonic_ns: '380' }] };
}

test('metadata seed keeps the current row, no body, two other current selections and independent canaries', () => {
  const f = store(), seed = seedMetadataRetirement(f);
  assert.equal(seed.before.catalogs.length, 1); assert.equal(seed.after.catalogs.length, 5);
  assert.deepEqual(seed.after.packages, []);
  assert.deepEqual(seed.after.catalogs.find(row => row.selection === f.selection), seed.before.catalogs[0]);
  assert.equal(seed.inserted.filter(row => row.role.startsWith('affected-')).length, 2);
  assert.throws(() => seedMetadataRetirement(f));
  assert.deepEqual(metadataRetirementState(f.path), seed.after);
});

test('metadata-only seeding detects actual published core packages without a retired body table', () => {
  const f = store(), artifact = 's_' + 'a'.repeat(64), directory = join(f.base, 'packages', artifact);
  mkdirSync(join(directory, 'tree'), { recursive: true });
  writeFileSync(join(directory, 'tree', 'SKILL.md'), 'Original body\n');
  const manifest = Buffer.from(JSON.stringify({ snapshot_id: artifact }));
  writeFileSync(join(directory, 'manifest.json'), manifest);
  assert.deepEqual(metadataRetirementState(f.path).packages,
    [{ artifact_id: artifact, manifest_bytes: manifest.length, manifest_sha256: hash(manifest) }]);
  assert.throws(() => seedMetadataRetirement(f), /must not preload installed bodies/);
});

test('passive snapshots retain complete original state bytes and independently reject tampering', () => {
  const f = store(); seedMetadataRetirement(f);
  observeMetadataRetirement(join(f.base, 'metadata-retirement-config.json'), 'manager_transport', { event: 'close', child_pid: 9, code: 0, signal: null });
  const original = readMetadataRetirementEvidence(f.base);
  assert.equal(original.snapshots.length, 1);
  assert.deepEqual(original.snapshots[0].state, original.seed.after);
  const index = JSON.parse(readFileSync(join(f.base, 'metadata-retirement/snapshots.jsonl'), 'utf8').trim());
  writeFileSync(join(f.base, 'metadata-retirement', index.file), '{}\n');
  assert.throws(() => readMetadataRetirementEvidence(f.base));
});

test('metadata retirement fences the actual latest generation while the service rebuilds one catalog and later explicit refresh remains independent', () => {
  const result = assertMetadataRetirementEvidence(evidence());
  assert.equal(result.affected_catalogs_retired, 2);
  assert.equal(result.seed_generation, 1); assert.equal(result.prior_generation, 2);
  assert.equal(result.synchronized_generation, 3); assert.equal(result.refreshed_generation, 4);
});
const mutations = [
  ['missing old row at actual manager close', value => { value.snapshots[0].state.catalogs = []; }],
  ['affected current selection not retired', value => { value.snapshots[1].state.catalogs.push(value.seed.after.catalogs.find(row => row.selection === value.seed.inserted[0].selection)); }],
  ['target catalog not retired', value => { value.snapshots[1].state.catalogs.push(value.seed.before.catalogs[0]); }],
  ['old fence not retired', value => { value.snapshots[1].state.fences.find(row => row.identity === 'catalog-' + value.seed.inserted[0].selection).retired_through = 0; }],
  ['foreign catalog modified', value => { value.snapshots[1].state.catalogs.find(row => row.scope === 'f'.repeat(64)).payload += ' '; }],
  ['unrelated same-scope fence modified', value => { value.snapshots[1].state.fences.find(row => row.identity === 'catalog-' + value.seed.inserted[2].selection).retired_through = 13; }],
  ['missing complete refresh', value => { value.snapshots.pop(); }],
  ['refresh before finalization', value => { value.snapshots[3].observer_monotonic_ns = '150'; }],
  ['consume before service synchronization', value => { value.events.find(row => row.operation === 'consume').observer_monotonic_ns = '220'; }],
  ['explicit refresh before selected consumption', value => { value.events.find(row => row.operation === 'consume').observer_monotonic_ns = '450'; }],
  ['service republishes a retired catalog generation', value => {
    value.snapshots[2].state.catalogs = value.snapshots[2].state.catalogs.filter(row => row.selection !== value.seed.target.selection);
    value.snapshots[2].state.catalogs.push(value.seed.before.catalogs[0]);
  }],
  ['fence retires only the seed instead of the actual manager-close generation', value => {
    value.snapshots[1].state.fences.find(row => row.identity === 'catalog-' + value.seed.target.selection).retired_through = 1;
  }],
  ['explicit refresh silently replaced with a cached observation', value => { value.snapshots[3].event.value.freshness.policy = 'max_age'; }],
  ['stale explicit refresh', value => { value.snapshots[3].event.value.freshness.stale = true; }],
  ['returned record from another Library', value => { value.snapshots[3].event.value.records.push({ locator: { library_id: 'foreign' } }); }],
  ['missing explicit RPC', value => { value.frames.splice(4, 1); }],
  ['same-activity continuation instead of the next input', value => { value.frames[2].type = 'agent_end'; }],
  ['nonzero actual manager exit', value => { value.snapshots[0].event.code = 1; }],
  ['signal pretending to be exit zero', value => { value.snapshots[0].event.signal = 'SIGTERM'; }],
  ['failed finalization pretending to be ready', value => { value.snapshots[1].event.status = 'failed'; }],
  ['observer error', value => { value.events.push({ kind: 'metadata_retirement_observer_error' }); }],
  ['missing actual readback HTTP', value => { value.source = []; }],
  ['snapshot detached from actual SDK events', value => { value.events.shift(); }],
  ['partial returned catalog', value => { value.snapshots[3].event.value.coverage.exhaustive = false; }],
  ['HTTP before retirement', value => { value.source[0].started_monotonic_ns = '150'; }],
  ['body prewarming', value => { value.seed.before.packages = [{ artifact_id: 's_' + 'a'.repeat(64) }]; }],
];
for (const [name, mutate] of mutations) test('metadata retirement evidence rejects ' + name, () => {
  const value = evidence(); mutate(value); assert.throws(() => assertMetadataRetirementEvidence(value));
});
