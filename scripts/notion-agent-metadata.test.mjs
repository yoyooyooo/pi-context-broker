import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { verifyNotionAgentMetadataLookup } from './notion-agent-analysis.mjs';

// Verifier fixtures exercise rejection paths; they are not real-model evidence.
function fixture() {
  const files = new Map(), hash = bytes => createHash('sha256').update(bytes).digest('hex');
  const artifact = (path, value) => {
    const bytes = Buffer.from(JSON.stringify(value)); files.set(path, bytes);
    return { path, bytes: bytes.length, sha256: hash(bytes) };
  };
  const stamp = ms => new Date(Date.UTC(2026, 10, 22) + ms).toISOString();
  const library = '01234567-89ab-cdef-0123-456789abcdef';
  const item = { kind: 'notion', name: 'shipment-review-fixture', owner: 'skill://skill-target?library=' + library, pageId: 'target-page', scope: 'a'.repeat(64) };
  const records = [{ ref: 'sr:target', name: item.name, source: 'notion', availability: 'available', default_context: false }];
  const value = { ok: true, state: 'known', count: 1, total_count: 1, has_more: false, next_cursor: null,
    freshness: { sources: [{ source: 'notion', policy: 'refresh', validated_at: stamp(24000), age_ms: 2000, max_age_ms: 60000, stale: false }] },
    coverage: { exhaustive: true, sources: [{ source: 'notion', exhaustive: true }] }, records, failures: [] };
  const priorSelection = { scopes: [{ scope: 'unrelated', bindings: [{ owner: 'fixed', version: 'A' }] }], active: [] };
  const previous = { analysis: { turnId: 'disabled', assertions: [{ kind: 'metadata-lookup', status: 'passed', details: {
    object: 'target', state: 'absent', source: 'notion', query: item.name, sessionId: 'session', pid: 42,
    resultMonotonicNs: '2000000000', freshness: { ...value.freshness.sources[0], validated_at: stamp(1000), age_ms: 1000 },
  } }] }, observed: { session: { branchEntries: [{ id: 'first-user' }, { id: 'first-final' }] }, selection: priorSelection } };
  const eventResult = { actor: 'fixture-controller', status: 'passed', completed: { at: stamp(21000), monotonicNs: '21000000000' },
    result: { row: { id: 'target-page', properties: { Enabled: { type: 'checkbox', checkbox: true } } } } };
  const event = { afterTurn: 'disabled', event: { kind: 'set-enabled', object: 'target', enabled: true },
    finishedNs: '21000000000', result: eventResult };
  const native = { id: 'result', message: { role: 'toolResult', toolCallId: 'call', toolName: 'notion_list', isError: false } };
  const call = { id: 'call', name: 'notion_list', arguments: { query: item.name, refresh: true }, deliveryToolCallId: 'call',
    native: { resultEntryId: native.id }, event: { pid: 42, monotonicNs: '22000000000' }, result: { isError: false, monotonicNs: '26000000000' } };
  const payload = { messages: [] };
  const view = { version: 1, scope: item.scope, library_id: library, entries: [] };
  const viewResponse = { version: 2, transport: 'sdk', requestId: 'view', operation: 'local-view', status: 'completed', resultObserved: true, value: view };
  const localView = { requestId: 'view', operation: 'local-view', pid: 42, completedNs: '1000000000', sourceId: 'notion', library };
  const observed = { visibility: { source: { sourceId: 'notion', library }, localViews: [localView] },
    session: { sessionId: 'session', branchEntries: [...previous.observed.session.branchEntries, native] },
    selection: structuredClone(priorSelection), tasks: [], metadataContinuation: {} };
  const currentRequest = { pid: 42, monotonicNs: '27000000000', nativeCatalogText: '', metadataText: '', selection: { shortRefs: [{ ref: 'sr:target',
    target: { kind: 'candidate', identity: { source: 'notion', id: item.owner, scope: item.scope } } }] } };
  const delivery = { requests: [currentRequest] };
  const source = [
    { phase: 'started', kind: 'sdk', operation: 'list', source_id: 'notion', requestId: 'list', monotonicNs: '23000000000' },
    { phase: 'attempt', requestId: 'list', request_kind: 'notion_metadata', outcome: 'success' },
    { phase: 'completed', requestId: 'list', status: 'completed' },
  ];
  observed.source = [{ phase: 'started', kind: 'sdk', operation: 'local-view', pid: 42, requestId: 'sdk:42:view', source_id: 'notion', library, monotonicNs: '500000000' },
    { phase: 'completed', kind: 'sdk', operation: 'local-view', pid: 42, requestId: 'sdk:42:view', source_id: 'notion', library, monotonicNs: '1100000000', status: 'completed' }];
  let deliver = true, projectWire = messages => messages, previousPayload;
  const seal = () => {
    localView.artifact = artifact('/owned/local-view.json', viewResponse);
    const content = [{ type: 'text', text: JSON.stringify(value) }]; native.message.content = content;
    native.message.details = { ...value, records: value.records.map(record => ({ id: item.owner, scope: item.scope, ...record })) };
    call.result.contentArtifact = artifact('/owned/result.json', content);
    payload.messages = projectWire(deliver ? [{ role: 'tool', tool_call_id: call.deliveryToolCallId, content: content[0].text }] : []);
    currentRequest.nativeCatalogText = payload.messages.filter(message => ['system', 'developer'].includes(message.role)).map(message => message.content).join('\n');
    const wire = artifact('/owned/payload.json', payload); Object.assign(currentRequest, wire);
    delivery.requests = [currentRequest];
    observed.tasks = [{ phase: 'provider_payload', sha256: wire.sha256, bytes: wire.bytes, payloadFile: wire.path }];
    if (previousPayload) {
      const prior = artifact('/owned/prior-payload.json', previousPayload);
      delivery.requests.unshift({ ...prior, selection: structuredClone(currentRequest.selection) });
      observed.tasks.unshift({ phase: 'provider_payload', sha256: prior.sha256, bytes: prior.bytes, payloadFile: prior.path });
    }
    const { artifact: _artifact, ...rawEvent } = eventResult;
    eventResult.artifact = artifact('/owned/fixture-event.json', rawEvent);
    observed.metadataContinuation.previous = artifact('/owned/prior-analysis.json', previous);
    observed.metadataContinuation.events = [artifact('/owned/event.json', event)];
  };
  const expected = { kind: 'metadata-lookup', object: 'target', state: 'present', outsideDefaults: true, afterTurn: 'disabled' };
  const run = async () => { seal(); return verifyNotionAgentMetadataLookup(expected, observed, { private: { objects: { target: item } } }, {
    attempts: [call], delivery, source, readArtifact: async path => { assert.ok(files.has(path)); return files.get(path); },
  }); };
  return { observed, value, source, expected, previous, call, event, eventResult, delivery, run, native, view, item,
    skipDelivery: () => { deliver = false; }, projectWire: project => { projectWire = project; },
    priorPayload: value => { previousPayload = value; } };
}

test('named metadata discovery requires a real refreshed hit in the same warm session', async () => {
  const f = fixture(), proof = await f.run();
  assert.equal(proof.state, 'present'); assert.equal(proof.continuation.elapsedMs, 20000);
  assert.equal(proof.continuation.pinsUnchanged, true); assert.deepEqual(proof.continuation.requests, ['list']);
});

test('metadata absence is a complete available-directory miss, with no body or page-existence claim', async () => {
  const f = fixture(); delete f.expected.afterTurn; f.expected.state = 'absent';
  Object.assign(f.value, { count: 0, total_count: 0, records: [] });
  assert.equal((await f.run()).state, 'absent');
});

test('metadata lookup requires the complete original tool result, including Unicode description and identity', async t => {
  const changes = [
    ['missing description', value => { delete value.records[0].description; }],
    ['different description', value => { value.records[0].description = '另一说明'; }],
    ['changed availability', value => { value.records[0].availability = 'disabled'; }],
    ['changed freshness', value => { value.freshness.sources[0].age_ms = 0; }],
    ['extra field', value => { value.records[0].extra = true; }],
  ];
  const intact = fixture(); intact.value.records[0].description = '说明 & <原文> 字面 &lt;';
  assert.equal((await intact.run()).state, 'present');
  for (const [name, change] of changes) await t.test(name, async () => {
    const f = fixture(); f.value.records[0].description = '说明 & <原文> 字面 &lt;';
    f.projectWire(messages => { const value = JSON.parse(messages[0].content); change(value); return [{ ...messages[0], content: JSON.stringify(value) }]; });
    await assert.rejects(f.run(), error => error.code === 'METADATA_NOT_DELIVERED');
  });
  const wrongCall = fixture(); wrongCall.projectWire(messages => [{ ...messages[0], tool_call_id: 'other' }]);
  await assert.rejects(wrongCall.run(), error => error.code === 'METADATA_NOT_DELIVERED');
});

test('non-Default metadata checks the actual native owner and path rather than a colliding name', async () => {
  const populate = (f, owner) => {
    const artifact = 's_' + 'b'.repeat(64), directory = '/owned/store/packages/' + artifact + '/tree', path = directory + '/SKILL.md';
    f.view.entries = [{ id: owner, record: { id: owner, name: f.item.name, kind: 'skill', enabled: true, default_context: true,
      entrypoint: 'SKILL.md', locator: { type: 'shared_skill', library_id: f.view.library_id } },
      local: { artifact_id: artifact, directory, entry_path: path }, requires: [] }];
    f.projectWire(messages => [{ role: 'system', content: '<available_skills><skill><name>' + f.item.name
      + '</name><location>' + path + '</location></skill></available_skills>' }, ...messages]);
  };
  const other = fixture(); populate(other, 'another-owner');
  assert.equal((await other.run()).state, 'present');
  const leaked = fixture(); populate(leaked, leaked.item.owner);
  await assert.rejects(leaked.run(), error => error.code === 'DEFAULT_CONTEXT_LEAK');
});

test('metadata verifier rejects cached misses, partial results, wrong identities and unproved refresh', async t => {
  const cases = [
    ['no named query', f => { f.call.arguments.query = 'another'; }, 'NAMED_METADATA_LOOKUP_MISSING'],
    ['content mode is not metadata', f => { f.call.arguments.search_in = 'content'; }, 'NAMED_METADATA_LOOKUP_MISSING'],
    ['refresh omitted', f => { delete f.call.arguments.refresh; }, 'METADATA_REFRESH_NOT_REQUESTED'],
    ['refresh false', f => { f.call.arguments.refresh = false; }, 'METADATA_REFRESH_NOT_REQUESTED'],
    ['cached miss', f => { f.value.records = []; }, 'METADATA_TARGET_MISSING'],
    ['partial coverage', f => { f.value.coverage.exhaustive = false; }, 'METADATA_COVERAGE_INCOMPLETE'],
    ['failed source', f => { f.value.failures = [{ source: 'notion' }]; }, 'METADATA_COVERAGE_INCOMPLETE'],
    ['stale metadata', f => { f.value.freshness.sources[0].stale = true; }, 'METADATA_RESULT_STALE'],
    ['unknown validation', f => { f.value.freshness.sources[0].validated_at = null; }, 'METADATA_FRESHNESS_UNKNOWN'],
    ['cache policy', f => { f.value.freshness.sources[0].policy = 'max_age'; }, 'METADATA_REFRESH_POLICY_MISMATCH'],
    ['offline policy', f => { f.value.freshness.sources[0].policy = 'offline'; }, 'METADATA_REFRESH_POLICY_MISMATCH'],
    ['wrong owner', f => { f.delivery.requests[0].selection.shortRefs[0].target.identity.id = 'other'; }, 'METADATA_WRONG_OWNER'],
    ['Default target', f => { f.value.records[0].default_context = true; }, 'DEFAULT_CONTEXT_LEAK'],
    ['not delivered', f => f.skipDelivery(), 'METADATA_NOT_DELIVERED'],
    ['process restart', f => { f.call.event.pid = 43; }, 'METADATA_SESSION_REPLACED'],
    ['old TTL elapsed', f => { f.previous.analysis.assertions[0].details.freshness.age_ms = 50000; }, 'METADATA_TTL_PRECONDITION_MISSED'],
    ['missing enable', f => { f.event.event.enabled = false; }, 'METADATA_EXTERNAL_EVENT_UNPROVEN'],
    ['enable before first lookup', f => { f.event.finishedNs = '1000000000'; }, 'METADATA_EVENT_TIMING_MISSING'],
    ['enable at first result', f => { f.event.finishedNs = '2000000000'; }, 'METADATA_EVENT_TIMING_MISSING'],
    ['another page enabled', f => { f.eventResult.result.row.id = 'another-page'; }, 'METADATA_ENABLE_READBACK_MISMATCH'],
    ['enable did not land', f => { f.eventResult.result.row.properties.Enabled.checkbox = false; }, 'METADATA_ENABLE_READBACK_MISMATCH'],
    ['old validation reused', f => { f.value.freshness.sources[0].validated_at = new Date(Date.UTC(2026, 10, 22) + 1000).toISOString(); }, 'METADATA_NOT_REFRESHED'],
    ['refresh without HTTP', f => { f.source.splice(1, 1); }, 'METADATA_REFRESH_HTTP_MISSING'],
    ['failed refresh HTTP', f => { f.source[1].outcome = 'failure'; }, 'METADATA_REFRESH_HTTP_MISSING'],
    ['selection changed', f => { f.observed.selection.scopes[0].bindings[0].version = 'B'; }, 'METADATA_CHANGED_SELECTION'],
  ];
  for (const [name, change, code] of cases) await t.test(name, async () => {
    const f = fixture(); change(f); await assert.rejects(f.run(), error => error.code === code);
  });
});


test('the first complete miss also requires a fresh online observation', async () => {
  const f = fixture(); delete f.expected.afterTurn; f.expected.state = 'absent';
  Object.assign(f.value, { count: 0, total_count: 0, records: [] });
  f.value.freshness.sources[0].policy = 'offline';
  await assert.rejects(f.run(), error => error.code === 'METADATA_REFRESH_POLICY_MISMATCH');
});
