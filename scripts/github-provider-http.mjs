import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, realpath } from 'node:fs/promises';
import { isAbsolute } from 'node:path';

const sha256 = value => createHash('sha256').update(value).digest('hex');
const uuid = value => typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u.test(value);
const sha = (value, length = 64) => typeof value === 'string' && new RegExp(`^[a-f0-9]{${length}}$`, 'u').test(value);
const positive = value => Number.isSafeInteger(value) && value > 0;
const relative = value => typeof value === 'string' && value.length > 0 && !value.includes('\\')
  && value.split('/').every(part => part && part !== '.' && part !== '..');
const ns = value => { assert.match(value ?? '', /^[0-9]+$/u); return BigInt(value); };
const blobOid = body => createHash('sha1').update(`blob ${body.length}\0`).update(body).digest('hex');

export function validateGithubProviderBindingsRef(value) {
  assert.deepEqual(Object.keys(value ?? {}).sort(), ['bytes', 'path', 'sha256']);
  assert.ok(isAbsolute(value.path) && positive(value.bytes) && sha(value.sha256), 'Exact provider binding FileRef required');
  return value;
}

async function readBound(value) {
  validateGithubProviderBindingsRef(value);
  assert.equal(await realpath(value.path), value.path, 'Provider evidence must use its canonical path');
  const bytes = await readFile(value.path);
  assert.equal(bytes.length, value.bytes); assert.equal(sha256(bytes), value.sha256, 'Provider evidence changed');
  return JSON.parse(bytes.toString('utf8'));
}

function pointer(value, path) {
  assert.ok(typeof path === 'string' && path.startsWith('/') && !/~(?:[^01]|$)/u.test(path), 'Exact evidence JSON pointer required');
  for (const raw of path.slice(1).split('/')) {
    const key = raw.replace(/~1/gu, '/').replace(/~0/gu, '~');
    assert.ok(value !== null && typeof value === 'object' && Object.hasOwn(value, key), 'Missing provider evidence pointer');
    value = value[key];
  }
  return value;
}

function sourceBinding(document, item, library) {
  const boundLibrary = pointer(document, item.library_pointer);
  const source = pointer(document, item.source_pointer), owner = pointer(document, item.owner_pointer);
  assert.equal(boundLibrary.library_id, library);
  for (const [row, table] of [[source, boundLibrary.sources], [owner, boundLibrary.skills]]) {
    assert.ok(uuid(row.page_id) && uuid(table?.database_id) && uuid(table?.data_source_id));
    assert.deepEqual(row.parent, { type: 'data_source_id', data_source_id: table.data_source_id, database_id: table.database_id });
    assert.equal(row.archived, false); assert.equal(row.in_trash, false); assert.equal(row.operation, '');
  }
  assert.equal(owner.state?.name, 'ready');
  assert.ok(typeof owner.skill_id === 'string' && owner.skill_id && typeof owner.main_file_id === 'string' && owner.main_file_id);
  assert.ok(Array.isArray(owner.origin_pages) && owner.origin_pages.filter(page => page === source.page_id).length === 1);
  assert.ok(Array.isArray(source.skills_relation?.page_ids)
    && source.skills_relation.page_ids.filter(page => page === owner.page_id).length === 1);
  const accepted = source.accepted, content = owner.content;
  assert.equal(accepted?.source_id, source.source_id); assert.equal(accepted.page_id, source.page_id);
  assert.ok(typeof source.source_id === 'string' && source.source_id && sha(source.revision));
  assert.equal(accepted.revision, source.revision);
  assert.equal(content?.kind, 'source'); assert.equal(content.source_id, source.source_id); assert.equal(content.revision, source.revision);
  assert.ok(relative(content.source_path) && positive(content.bytes) && sha(content.sha256));
  const plan = accepted.plan?.base?.source;
  assert.equal(plan?.url, accepted.upstream); assert.equal(plan.commit, accepted.commit); assert.ok(sha(accepted.commit, 40));
  const repository = new URL(accepted.upstream);
  assert.equal(repository.origin, 'https://github.com');
  assert.ok(!repository.username && !repository.password && !repository.search && !repository.hash);
  const match = /^\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/u.exec(repository.pathname);
  assert.ok(match && !['.', '..'].includes(match[1]) && !['.', '..'].includes(match[2]));
  assert.equal(repository.href, accepted.upstream, 'Source repository must be canonical');
  assert.ok(Array.isArray(plan.files) && plan.files.length);
  const files = plan.files.filter(file => file.source_path === content.source_path);
  assert.equal(files.length, 1, 'Source Main must name one fixed upstream blob');
  const file = files[0];
  assert.ok(sha(file.git_oid, 40)); assert.equal(file.bytes, content.bytes); assert.equal(file.sha256, content.sha256);
  assert.equal(file.mode, content.mode);
  assert.ok(['100644', '100755'].includes(file.mode));
  return { library, page: owner.page_id, skill: owner.skill_id, main_file: owner.main_file_id,
    database_id: owner.parent.database_id, data_source_id: owner.parent.data_source_id,
    source_id: source.source_id, source_page: source.page_id, revision: source.revision,
    repository: repository.href, commit: accepted.commit, source_path: content.source_path,
    git_oid: file.git_oid, bytes: file.bytes, sha256: file.sha256, mode: file.mode,
    url: `https://api.github.com/repos/${match[1]}/${match[2]}/git/blobs/${file.git_oid}`,
    raw_url: `https://raw.githubusercontent.com/${match[1]}/${match[2]}/${accepted.commit}/${content.source_path.split('/').map(encodeURIComponent).join('/')}`,
    evidence: item.evidence, library_pointer: item.library_pointer, source_pointer: item.source_pointer, owner_pointer: item.owner_pointer };
}

// These are independently captured facts. The observed request URL is never an
// input to the expected repository, owner or blob identity.
export async function loadGithubProviderBindings(input, library) {
  assert.ok(uuid(library));
  const document = await readBound(input);
  assert.equal(document.version, 1); assert.equal(document.kind, 'ordinary-pi-github-provider-bindings');
  assert.equal(document.library, library); assert.ok(Array.isArray(document.bindings) && document.bindings.length > 0);
  const files = new Map([[input.path, input]]), bindings = [];
  for (const item of document.bindings) {
    const evidence = await readBound(item.evidence);
    if (files.has(item.evidence.path)) assert.deepEqual(files.get(item.evidence.path), item.evidence);
    files.set(item.evidence.path, item.evidence);
    bindings.push(sourceBinding(evidence, item, library));
  }
  assert.equal(new Set(bindings.map(row => row.page)).size, bindings.length, 'Duplicate provider owner binding');
  return { input, files: [...files.values()], bindings };
}

export async function verifyGithubProviderBindingFiles(proof) {
  for (const file of proof.files) await readBound(file);
}

function consumedBodies(consumes, operation, bindings) {
  assert.ok(Array.isArray(consumes) && consumes.every(row => row.pid === operation.pid));
  assert.equal(consumes[0]?.event, 'start'); assert.equal(consumes.at(-1)?.event, 'end');
  assert.equal(consumes.filter(row => row.event === 'start').length, 1);
  assert.equal(consumes.filter(row => row.event === 'end').length, 1);
  assert.ok(consumes.every(row => ['start', 'result', 'end'].includes(row.event)));
  assert.equal(consumes.at(-1).complete, true); assert.equal(consumes.at(-1).errors, 0);
  const results = consumes.filter(row => row.event === 'result');
  assert.equal(consumes.at(-1).count, results.length);
  const matches = results.filter(row => `sdk:${row.pid}:${row.id}` === operation.requestId && row.operation === 'consume');
  assert.equal(matches.length, 1, 'Provider request needs its original complete consume result');
  const value = matches[0].value, graph = value?.preparation;
  assert.equal(value?.status, 'ready'); assert.equal(graph?.status, 'ready');
  assert.equal(value.effects?.remote_writes, 'none'); assert.equal(value.effects?.author_content, 'unchanged');
  assert.ok(Array.isArray(graph.nodes) && Array.isArray(value.entries));
  assert.equal(new Set(value.entries.map(entry => entry.id)).size, value.entries.length);
  const bodies = [];
  for (const node of graph.nodes.filter(row => row.state === 'prepared')) {
    const expected = bindings.filter(row => row.library === operation.library && row.page === node.record?.locator?.page_id);
    if (!expected.length) continue;
    assert.equal(expected.length, 1); const binding = expected[0], locator = node.record.locator;
    assert.equal(node.kind, 'skill'); assert.equal(node.record.kind, 'skill'); assert.equal(node.id, node.record.id);
    assert.equal(locator.type, 'shared_skill');
    assert.equal(locator.library_id, binding.library); assert.equal(locator.skill_id, binding.skill);
    assert.equal(locator.database_id, binding.database_id); assert.equal(locator.data_source_id, binding.data_source_id);
    const entries = value.entries.filter(entry => entry.id === node.id); assert.equal(entries.length, 1);
    const entry = entries[0], body = entry.source_body, manifest = entry.manifest;
    assert.equal(manifest?.complete, true); assert.deepEqual(manifest.record, node.record);
    assert.deepEqual(node.binding?.record, node.record); assert.equal(manifest.scope, graph.scope); assert.equal(node.binding.scope, graph.scope);
    assert.ok(typeof graph.scope === 'string' && graph.scope);
    for (const key of ['snapshot_id', 'version_id']) {
      assert.ok(typeof manifest[key] === 'string' && manifest[key]);
      assert.equal(manifest[key], node.binding[key]);
    }
    assert.equal(body?.kind, 'verified_snapshot_entry'); assert.equal(body.has_more, false);
    assert.equal(body.range?.start, 1); assert.ok(positive(body.range?.total_lines)); assert.equal(body.range.end, body.range.total_lines);
    assert.equal(body.ref, node.ref); assert.equal(node.binding.ref, node.ref);
    assert.equal(body.path, node.path); assert.equal(manifest.entrypoint, node.path);
    assert.ok(relative(node.path) && (binding.source_path === node.path || binding.source_path.endsWith('/' + node.path)));
    assert.equal(typeof node.content, 'string'); const bytes = Buffer.from(node.content, 'utf8');
    assert.equal(bytes.length, binding.bytes); assert.equal(sha256(bytes), binding.sha256); assert.equal(blobOid(bytes), binding.git_oid);
    assert.equal(body.bytes, bytes.length); assert.equal(node.bytes, bytes.length);
    assert.equal(body.sha256, binding.sha256); assert.equal(node.body_sha256, binding.sha256); assert.equal(node.binding.body_sha256, binding.sha256);
    const main = manifest.files.filter(file => file.path === node.path); assert.equal(main.length, 1);
    assert.equal(main[0].bytes, bytes.length); assert.equal(main[0].sha256, binding.sha256);
    assert.equal(main[0].mode, binding.mode);
    bodies.push({ ...binding, id: node.id, path: node.path, ref: node.ref, scope: graph.scope,
      snapshot_id: manifest.snapshot_id, version_id: manifest.version_id });
  }
  assert.ok(bodies.length, 'Provider consume has no independently bound Source Main body');
  return bodies;
}

/** Narrow fallback for the GitHub producer whose metrics omit response IDs.
 * Timing narrows a body/Source identity match; it never supplies that identity. */
export function bindGithubProviderHttp(observed, events, attempts, hostPids, consumes, proof, servicePids = new Set()) {
  const matches = new Map();
  if (!attempts.length) return matches;
  assert.ok(proof?.bindings?.length, 'Missing independent GitHub Source/body bindings');
  for (const { operation, attempt } of attempts) {
    assert.equal(operation.kind, 'sdk'); assert.equal(operation.operation, 'consume'); assert.ok(hostPids.has(operation.pid));
    assert.equal(attempt.request_kind, 'provider'); assert.equal(attempt.request_id, null); assert.equal(attempt.http_status, null);
    // Metrics attempts inherit their process through the original SDK requestId;
    // the producer does not repeat a pid on each trace entry.
    assert.ok(positive(attempt.attempt)); assert.equal(attempt.requestId, operation.requestId);
    if (Object.hasOwn(attempt, 'pid')) assert.equal(attempt.pid, operation.pid);
    assert.equal(attempt.method, 'GET'); assert.equal(attempt.outcome, 'success'); assert.equal(attempt.request_bytes, 0);
    assert.ok(positive(attempt.response_bytes) && Number.isFinite(attempt.started_ms) && attempt.started_ms >= 0
      && Number.isFinite(attempt.duration_ms) && attempt.duration_ms > 0);
    const completed = events.filter(row => row.phase === 'completed' && row.requestId === operation.requestId);
    assert.equal(completed.length, 1); assert.equal(completed[0].status, 'completed'); assert.equal(completed[0].errorCode, null);
    const startNs = ns(operation.sourceMonotonicNs), endNs = ns(completed[0].sourceMonotonicNs); assert.ok(startNs < endNs);
    const bodies = consumedBodies(consumes, operation, proof.bindings);
    const candidates = [];
    for (const request of observed.filter(row => row.event === 'http_start' && (row.pid === operation.pid || servicePids.has(row.pid))
      && ['https://api.github.com', 'https://raw.githubusercontent.com'].includes(row.origin))) {
      const created = observed.filter(row => row.event === 'http_created' && row.pid === request.pid && row.id === request.id);
      const terminals = observed.filter(row => ['http_end', 'http_error'].includes(row.event) && row.pid === request.pid && row.id === request.id);
      if (created.length !== 1 || terminals.length !== 1 || terminals[0].event !== 'http_end') continue;
      const initial = created[0], terminal = terminals[0], body = terminal.provider_body;
      if (!body || body.version !== 1 || body.kind !== 'github-blob-body' || body.complete !== true || terminal.status !== 200
        || terminal.response_request_id !== null || request.method !== 'GET' || initial.method !== 'GET'
        || initial.origin !== request.origin || initial.path !== request.path || initial.provider_url !== request.provider_url
        || body.url !== request.provider_url || body.url !== request.origin + request.path
        || request.request_bytes !== 0 || request.request_sha256 !== sha256('')
        || !positive(body.raw_bytes) || body.raw_bytes > 16 * 1024 * 1024 || !sha(body.raw_sha256)
        || !positive(body.bytes) || body.bytes > 16 * 1024 * 1024 || !sha(body.sha256)
        || !['identity', 'gzip', 'deflate', 'br'].includes(body.encoding)) continue;
      if (body.encoding === 'identity' && (body.raw_bytes !== body.bytes || body.raw_sha256 !== body.sha256)) continue;
      if (request.started_ms !== initial.started_ms || !Number.isFinite(terminal.ended_ms)
        || attempt.started_ms > request.started_ms || request.started_ms >= terminal.ended_ms
        || terminal.ended_ms > attempt.started_ms + attempt.duration_ms) continue;
      if (ns(initial.monotonic_ns) >= ns(body.ended_monotonic_ns)
        || !servicePids.has(request.pid) && (startNs > ns(initial.monotonic_ns) || ns(body.ended_monotonic_ns) > endNs)) continue;
      const owners = bodies.filter(owner => [owner.url, owner.raw_url].includes(body.url) && owner.bytes === body.bytes
        && owner.sha256 === body.sha256 && attempt.response_bytes === body.bytes);
      if (owners.length !== 1) continue;
      candidates.push({ request, terminal, owner: owners[0] });
    }
    assert.equal(candidates.length, 1, 'Provider attempt needs one complete independent GitHub body and owner match');
    const candidate = candidates[0], pid = candidate.request.pid;
    // Both fixed transports belong to this owner. Count failed/truncated API or
    // raw requests too; a transport switch cannot conceal a retry. Different
    // independently bound Requires bodies may overlap in the same operation.
    const ownerUrls = [candidate.owner.url, candidate.owner.raw_url].map(url => new URL(url));
    const creations = observed.filter(row => row.event === 'http_created' && row.pid === pid
      && ownerUrls.some(url => row.origin === url.origin && row.path === url.pathname)
      && Number.isFinite(row.started_ms) && row.started_ms >= attempt.started_ms
      && row.started_ms <= attempt.started_ms + attempt.duration_ms);
    assert.equal(creations.length, 1, 'Provider attempt has ambiguous original GitHub requests, including failed retries');
    const exits = observed.filter(row => row.event === 'process_exit' && row.pid === pid);
    const ends = observed.filter(row => row.event === 'http_observer_end' && row.pid === pid);
    assert.equal(exits.length, 1); assert.equal(exits[0].code, 0); assert.equal(ends.length, 1);
    assert.equal(ends[0].complete, true); assert.equal(ends[0].errors, 0); assert.deepEqual(ends[0].pending, []);
    const key = `${pid}:${candidate.request.id}`;
    const existing = matches.get(key);
    if (existing) {
      assert.ok(servicePids.has(pid), 'Two SDK provider attempts cannot claim one HTTP request');
      assert.equal(existing.providerBinding.sha256, candidate.owner.sha256);
      assert.equal(existing.operation.library, operation.library);
      existing.owners.push(operation);
      continue;
    }
    matches.set(key, { operation, attempt, owners: [operation], key: `provider:${pid}:${candidate.request.id}`,
      providerBinding: { kind: 'fixed-github-consume-body', ...candidate.owner, response: candidate.terminal.provider_body,
        response_status: candidate.terminal.status, http_id: candidate.request.id, operation_request_id: operation.requestId,
        binding_input: proof.input } });
  }
  return matches;
}
