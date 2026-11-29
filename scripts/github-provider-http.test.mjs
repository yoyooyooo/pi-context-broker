import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { loadGithubProviderBindings, verifyGithubProviderBindingFiles, validateGithubProviderBindingsRef } from './github-provider-http.mjs';
import { classifyDailyHttp } from './verify-pi-daily-installation.mjs';
import { validateCacheConfig } from './verify-pi-daily-cache.mjs';
import { dailyObserverPreloadSource, observedRows } from './pi-host-observation.mjs';

const hash = value => createHash('sha256').update(value).digest('hex');
const oid = body => createHash('sha1').update(`blob ${Buffer.byteLength(body)}\0`).update(body).digest('hex');
const uuid = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const library = uuid(1), page = uuid(2), sourcePage = uuid(3), content = '# Fixed Source\n\n完整正文。\n';
const file = { source_path: 'skills/fixture/SKILL.md', path: 'skills/fixture/SKILL.md',
  git_oid: oid(content), bytes: Buffer.byteLength(content), sha256: hash(content), mode: '100644' };
const parent = n => ({ type: 'data_source_id', data_source_id: uuid(n), database_id: uuid(n + 1) });
const capture = () => ({
  library_binding: { library_id: library,
    skills: { data_source_id: uuid(4), database_id: uuid(5) }, sources: { data_source_id: uuid(6), database_id: uuid(7) } },
  source: { page_id: sourcePage, parent: parent(6), archived: false, in_trash: false, operation: '',
    source_id: 'origin-fixture', revision: 'a'.repeat(64), skills_relation: { page_ids: [page] },
    accepted: { source_id: 'origin-fixture', page_id: sourcePage, revision: 'a'.repeat(64),
      upstream: 'https://github.com/example/skills', commit: 'b'.repeat(40),
      plan: { base: { source: { url: 'https://github.com/example/skills', commit: 'b'.repeat(40), files: [file] } } } } },
  new_owner: { page_id: page, parent: parent(4), archived: false, in_trash: false, operation: '',
    state: { name: 'ready' }, skill_id: 'fixture', main_file_id: 'fixed-main', origin_pages: [sourcePage],
    content: { kind: 'source', source_id: 'origin-fixture', revision: 'a'.repeat(64),
      source_path: file.source_path, bytes: file.bytes, sha256: file.sha256, mode: file.mode } },
});
async function save(path, value) {
  const bytes = Buffer.from(JSON.stringify(value)); await writeFile(path, bytes, { flag: 'wx', mode: 0o600 });
  return { path: await realpath(path), bytes: bytes.length, sha256: hash(bytes) };
}
async function bindingFiles(change = () => {}, legacy = false) {
  // Keep owned fixtures for inspection; neither tests nor their teardown remove them.
  const directory = await mkdtemp(join(tmpdir(), 'github-provider-binding-')), value = capture();
  change(value);
  if (legacy) { value.existing_owners = [value.new_owner]; delete value.new_owner; }
  const evidence = await save(join(directory, 'capture.json'), value);
  const input = await save(join(directory, 'bindings.json'), { version: 1, kind: 'ordinary-pi-github-provider-bindings', library,
    bindings: [legacy ? '/existing_owners/0' : '/new_owner', ...(value.second_owner ? ['/second_owner'] : [])]
      .map(owner_pointer => ({ evidence, library_pointer: '/library_binding', source_pointer: '/source', owner_pointer })) });
  return { input, evidence };
}

test('provider proof reads exact canonical capture refs for new or existing owners; config keeps the explicit three-field input', async () => {
  for (const legacy of [false, true]) {
    const { input } = await bindingFiles(undefined, legacy), proof = await loadGithubProviderBindings(input, library);
    assert.equal(proof.bindings[0].url, `https://api.github.com/repos/example/skills/git/blobs/${file.git_oid}`);
    assert.equal(proof.bindings[0].raw_url, `https://raw.githubusercontent.com/example/skills/${'b'.repeat(40)}/skills/fixture/SKILL.md`);
    assert.equal(proof.bindings[0].main_file, 'fixed-main'); assert.equal(proof.files.length, 2);
    await verifyGithubProviderBindingFiles(proof);
    const config = { version: 1, scope: 'ordinary-pi-cache-reuse', brokerRoot: '/ordinary/broker', evidenceRoot: '/owned/output',
      library, query: 'fixture', expectedMaxAgeMs: 3600000, githubProviderBindings: input };
    assert.deepEqual(validateCacheConfig(config).githubProviderBindings, input);
  }
  for (const input of [null, {}, { path: '/x', sha256: 'a'.repeat(64) }, { path: '/x', bytes: 2, sha256: 'a'.repeat(64), realpath: '/x' },
    { path: 'relative', bytes: 2, sha256: 'a'.repeat(64) }]) assert.throws(() => validateGithubProviderBindingsRef(input));
});

test('Source/body binding rejects missing or inconsistent original ownership, revision and fixed Git evidence', async () => {
  for (const change of [
    v => { v.library_binding.library_id = uuid(99); }, v => { v.source.parent = parent(8); },
    v => { v.new_owner.parent = parent(8); }, v => { v.new_owner.state.name = 'pending'; },
    v => { v.new_owner.main_file_id = ''; }, v => { v.new_owner.origin_pages = []; },
    v => { v.source.skills_relation.page_ids = []; }, v => { v.source.operation = 'active'; },
    v => { v.source.accepted.revision = 'c'.repeat(64); }, v => { v.new_owner.content.source_id = 'another'; },
    v => { v.new_owner.content.sha256 = 'c'.repeat(64); }, v => { v.source.accepted.plan.base.source.files = []; },
    v => { v.source.accepted.plan.base.source.files = [file, file]; },
    v => { v.source.accepted.plan.base.source.commit = 'c'.repeat(40); },
    v => { v.source.accepted.upstream = v.source.accepted.plan.base.source.url = 'https://github.com/example/skills?token=unrecorded'; },
    v => { v.source.accepted.upstream = v.source.accepted.plan.base.source.url = 'https://user:secret@github.com/example/skills'; },
  ]) {
    const { input } = await bindingFiles(change); await assert.rejects(loadGithubProviderBindings(input, library));
  }
  const { input, evidence } = await bindingFiles(), proof = await loadGithubProviderBindings(input, library);
  await assert.rejects(loadGithubProviderBindings({ ...input, bytes: input.bytes + 1 }, library));
  await writeFile(evidence.path, 'changed'); await assert.rejects(verifyGithubProviderBindingFiles(proof));
});

function observations(proof, bodyText = content, transport = 'api') {
  const expected = proof.bindings[0], file = expected;
  const pid = 10, requestId = 'sdk:10:consume', url = transport === 'raw' ? expected.raw_url : expected.url;
  const record = { id: `skill://${expected.skill}?library=${library}`, kind: 'skill', locator: { ...parent(4), type: 'shared_skill',
    page_id: expected.page, library_id: library, skill_id: expected.skill } };
  const ref = `skill://${expected.skill}/SKILL.md?library=${library}&snapshot=s_fixed`;
  const manifest = { complete: true, record, scope: 'scope', snapshot_id: 's_fixed', version_id: 'v_fixed',
    entrypoint: 'SKILL.md', files: [{ path: 'SKILL.md', bytes: file.bytes, sha256: file.sha256, mode: file.mode }] };
  const node = { id: record.id, kind: 'skill', state: 'prepared', record, path: 'SKILL.md', content: bodyText,
    ref, bytes: file.bytes, body_sha256: file.sha256,
    binding: { record, scope: 'scope', snapshot_id: manifest.snapshot_id, version_id: manifest.version_id, body_sha256: file.sha256, ref } };
  const consumes = [
    { event: 'start', pid },
    { event: 'result', pid, id: 'consume', operation: 'consume', value: { status: 'ready',
      effects: { remote_writes: 'none', author_content: 'unchanged' }, preparation: { status: 'ready', scope: 'scope', nodes: [node] },
      entries: [{ id: record.id, manifest, source_body: { kind: 'verified_snapshot_entry', ref, path: 'SKILL.md',
        bytes: file.bytes, sha256: file.sha256, range: { start: 1, end: 3, total_lines: 3 }, has_more: false } }] } },
    { event: 'end', pid, complete: true, errors: 0, count: 1 },
  ];
  const operation = { phase: 'started', kind: 'sdk', pid, requestId, operation: 'consume', library, source_id: 'notion', sourceMonotonicNs: '1000' };
  const attempt = { phase: 'attempt', requestId, request_kind: 'provider', attempt: 1, request_id: null,
    http_status: null, method: 'GET', outcome: 'success', request_bytes: 0, response_bytes: file.bytes, started_ms: 10, duration_ms: 20 };
  const source = { complete: true, errors: [], events: [{ phase: 'source_observer_start', pid }, operation, attempt,
    { phase: 'metrics', requestId, observed: true, complete: true, total_requests: 1 },
    { ...operation, phase: 'completed', status: 'completed', sdkStarted: true, errorCode: null, sourceMonotonicNs: '4000' },
    { phase: 'source_observer_end', pid, complete: true }] };
  const raw = { pid, id: '10:1', origin: new URL(url).origin, path: new URL(url).pathname,
    provider_url: url, method: 'GET', started_ms: 11 };
  const observed = [{ event: 'http_created', ...raw, monotonic_ns: '2000' },
    { event: 'http_start', ...raw, request_bytes: 0, request_sha256: hash('') },
    { event: 'http_end', pid, id: raw.id, status: 200, response_request_id: null, ended_ms: 29,
      provider_body: { version: 1, kind: 'github-blob-body', url, encoding: 'identity', raw_bytes: file.bytes,
        raw_sha256: file.sha256, bytes: file.bytes, sha256: file.sha256, complete: true, ended_monotonic_ns: '3000' } },
    { event: 'process_exit', pid, code: 0 }, { event: 'http_observer_end', pid, errors: 0, complete: true, pending: [] }];
  return { source, observed, consumes, proof };
}
const classify = f => classifyDailyHttp(f.observed, new Set(), new Set([10]), {
  sourceObservation: f.source, githubProviderConsumes: f.consumes, githubProviderBindings: f.proof,
  sdkAttemptPolicy: 'recovered-metadata-rate-limit',
});

test('actual classifier includes a uniquely bound GitHub body in baseline SDK and Source totals without inventing SDK response fields', async () => {
  const { input } = await bindingFiles(), proof = await loadGithubProviderBindings(input, library);
  const result = classify(observations(proof));
  assert.equal(result.source.length, 1); assert.equal(result.sdk.length, 1); assert.equal(result.unattributedHostHttp.length, 0);
  const actual = result.sdk[0].attribution;
  assert.equal(actual.request_id, null); assert.equal(actual.http_status, null); assert.equal(actual.request_kind, 'provider');
  assert.equal(actual.provider_binding.response_status, 200); assert.equal(actual.provider_binding.git_oid, file.git_oid);
  assert.equal(actual.provider_binding.page, page); assert.equal(actual.provider_binding.snapshot_id, 's_fixed');
});

test('raw GitHub uses the independently accepted commit and SDK-encoded source path', async () => {
  const sourcePath = 'skills/目录 space?#%/SKILL.md';
  const { input } = await bindingFiles(v => {
    v.new_owner.content.source_path = sourcePath;
    v.source.accepted.plan.base.source.files = [{ ...file, source_path: sourcePath, path: sourcePath }];
  });
  const proof = await loadGithubProviderBindings(input, library);
  assert.equal(proof.bindings[0].raw_url,
    `https://raw.githubusercontent.com/example/skills/${'b'.repeat(40)}/skills/%E7%9B%AE%E5%BD%95%20space%3F%23%25/SKILL.md`);
  const result = classify(observations(proof, content, 'raw'));
  assert.equal(result.sdk.length, 1); assert.equal(result.source.length, 1); assert.equal(result.unattributedHostHttp.length, 0);
  assert.equal(result.sdk[0].attribution.provider_binding.raw_url, proof.bindings[0].raw_url);
  assert.equal(result.sdk[0].attribution.provider_binding.git_oid, file.git_oid);
  for (const [from, to] of [['/example/', '/foreign/'], ['b'.repeat(40), 'c'.repeat(40)],
    ['/skills/', '/another/'], ['b'.repeat(40), 'main'], ['%20space', '%20different']]) {
    const value = observations(proof, content, 'raw');
    for (const row of value.observed.slice(0, 2)) {
      row.path = row.path.replace(from, to); row.provider_url = row.provider_url.replace(from, to);
    }
    value.observed[2].provider_body.url = value.observed[2].provider_body.url.replace(from, to);
    assert.throws(() => classify(value), /one complete independent/u);
  }
});

test('one owner cannot hide failed or truncated attempts by switching between API and raw transports', async () => {
  const { input } = await bindingFiles(), proof = await loadGithubProviderBindings(input, library);
  for (const transport of ['api', 'raw']) {
    for (const terminal of ['failed', 'truncated', 'complete']) {
      const value = observations(proof, content, transport);
      const other = observations(proof, content, transport === 'api' ? 'raw' : 'api');
      const extra = structuredClone(other.observed.slice(0, 3)).map(row => ({ ...row, id: '10:other-transport' }));
      if (terminal === 'failed') { extra[2].event = 'http_error'; delete extra[2].provider_body; }
      if (terminal === 'truncated') extra[2].provider_body.complete = false;
      value.observed.push(...extra);
      assert.throws(() => classify(value), /ambiguous original GitHub|one complete independent/u);
    }
  }
});

test('GitHub attribution rejects absent, ambiguous, foreign, incomplete or unclosed evidence', async () => {
  const { input } = await bindingFiles(), proof = await loadGithubProviderBindings(input, library);
  const changes = [
    f => { delete f.proof; }, f => { delete f.observed[2].provider_body; },
    f => { f.observed[2].provider_body.complete = false; }, f => { f.observed[2].provider_body.raw_sha256 = 'c'.repeat(64); },
    f => { f.observed[2].provider_body.sha256 = 'c'.repeat(64); }, f => { f.observed[2].provider_body.bytes++; },
    f => { f.observed[2].provider_body.encoding = 'unknown'; }, f => { f.observed[2].status = 206; },
    f => { f.observed[2].response_request_id = 'unexpected'; }, f => { f.observed[2].event = 'http_error'; },
    f => { f.observed[0].pid = 11; }, f => { f.observed[1].request_bytes = 1; },
    f => { f.observed[0].monotonic_ns = '900'; }, f => { f.observed[2].provider_body.ended_monotonic_ns = '4001'; },
    f => { f.observed[2].ended_ms = 31; }, f => { f.source.events[2].started_ms = 12; },
    f => { f.source.events[2].response_bytes++; }, f => { f.source.events[2].request_kind = 'notion_metadata'; },
    f => { f.source.events[2].requestId = 'sdk:11:foreign'; },
    f => { f.source.events[2].pid = 11; },
    f => { f.source.events[2].method = 'POST'; }, f => { f.source.events[4].status = 'failed'; },
    f => { f.source.events[3].complete = false; }, f => { f.observed[3].code = 1; },
    f => { f.observed[4].pending = ['10:unfinished']; }, f => { f.consumes[2].complete = false; },
    f => { f.consumes[1].id = 'another'; }, f => { f.consumes[1].value.effects.remote_writes = 'unknown'; },
    f => { f.consumes[1].value.preparation.nodes[0].record.locator.page_id = uuid(9); },
    f => { f.consumes[1].value.preparation.nodes[0].content += 'changed'; },
    f => { f.consumes[1].value.preparation.nodes[0].binding.snapshot_id = 'another'; },
    f => { f.consumes[1].value.entries[0].source_body.has_more = true; },
    f => { f.consumes[1].value.entries[0].source_body.ref = 'another'; },
    f => { f.consumes[1].value.entries[0].manifest.files[0].bytes++; },
    f => { f.consumes[1].value.entries[0].manifest.files[0].mode = '120000'; },
    f => { for (const key of ['url', 'raw_url']) f.proof.bindings[0][key] = f.proof.bindings[0][key].replace('/example/', '/another/'); },
    f => { f.proof.bindings[0].git_oid = 'c'.repeat(40); },
    f => { f.observed.push(...structuredClone(f.observed.slice(0, 3)).map(row => ({ ...row, id: '10:2' }))); },
    f => { f.observed.push({ ...f.observed[0], id: '10:failed' }, { ...f.observed[2], id: '10:failed', event: 'http_error' }); },
    f => { f.observed.push(...structuredClone(f.observed.slice(0, 3)).map(row => ({ ...row, id: '10:partial',
      ...(row.provider_body ? { provider_body: { ...row.provider_body, complete: false } } : {}) }))); },
    f => { f.observed.push(structuredClone(f.observed[0])); },
    f => { f.source.events.splice(3, 0, { ...f.source.events[2], attempt: 2 }); f.source.events[4].total_requests = 2; },
    f => { f.consumes[1].value.preparation.nodes.push(structuredClone(f.consumes[1].value.preparation.nodes[0])); },
  ];
  for (const transport of ['api', 'raw']) for (const [index, change] of changes.entries()) {
    const value = structuredClone(observations(proof, content, transport));
    change(value);
    assert.throws(() => classify(value), undefined, `${transport} rejection ${index}`);
  }
});

test('the same content in another repository cannot borrow an independent Source identity', async () => {
  const { input } = await bindingFiles(v => {
    v.source.accepted.upstream = v.source.accepted.plan.base.source.url = 'https://github.com/another/skills';
  });
  const proof = await loadGithubProviderBindings(input, library), value = observations(proof);
  for (const row of value.observed.slice(0, 2)) {
    row.path = row.path.replace('/another/', '/example/'); row.provider_url = row.provider_url.replace('/another/', '/example/');
  }
  value.observed[2].provider_body.url = value.observed[2].provider_body.url.replace('/another/', '/example/');
  assert.throws(() => classify(value), /original GitHub requests|one complete independent/u);
});

test('different independently bound Required Main blobs may overlap without concealing same-blob retries', async () => {
  const secondBody = '# Another Main\n\nThis separate required body has a different length.\n';
  const secondFile = { ...file, source_path: 'skills/required/SKILL.md', path: 'skills/required/SKILL.md',
    bytes: Buffer.byteLength(secondBody), sha256: hash(secondBody), git_oid: oid(secondBody) };
  const { input } = await bindingFiles(v => {
    v.second_owner = { ...structuredClone(v.new_owner), page_id: uuid(8), skill_id: 'required', main_file_id: 'required-main',
      content: { ...v.new_owner.content, source_path: secondFile.source_path, bytes: secondFile.bytes, sha256: secondFile.sha256 } };
    v.source.skills_relation.page_ids.push(uuid(8)); v.source.accepted.plan.base.source.files.push(secondFile);
  });
  const proof = await loadGithubProviderBindings(input, library), value = observations(proof);
  const second = observations({ ...proof, bindings: [proof.bindings[1]] }, secondBody, 'raw');
  value.consumes[1].value.preparation.nodes.push(second.consumes[1].value.preparation.nodes[0]);
  value.consumes[1].value.entries.push(second.consumes[1].value.entries[0]);
  value.source.events.splice(3, 0, { ...second.source.events[2], attempt: 2 }); value.source.events[4].total_requests = 2;
  value.observed.push(...second.observed.slice(0, 3).map(row => ({ ...row, id: '10:2' })));
  const result = classify(value); assert.equal(result.sdk.length, 2);
  assert.deepEqual(new Set(result.sdk.map(row => row.attribution.provider_binding.page)), new Set([page, uuid(8)]));
});

test('passive GitHub observer preserves real consumer bytes and bounded raw/decoded hashes without storing payloads', { timeout: 30000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'github-provider-observer-')), observation = join(directory, 'observation');
  await mkdir(observation);
  const selected = createRequire(process.env.NTN_SKILLS_BUILD_ENTRY ?? new URL('../packages/context-broker/package.json', import.meta.url));
  const entry = createRequire(selected.resolve('@effect/platform-node/package.json')).resolve('undici');
  const preload = dailyObserverPreloadSource({ directory: observation, cliEntry: join(directory, 'unused-cli.js') });
  const child = `
    const fs=require('node:fs'),http=require('node:http'),net=require('node:net'),zlib=require('node:zlib'),crypto=require('node:crypto');
    const client=require(${JSON.stringify(entry)}),retainedFetch=client.fetch,retainedGlobalFetch=globalThis.fetch;
    new Function('require',${JSON.stringify(preload)})(require);
    const marker='UNRECORDED_GITHUB_BODY_完整正文',small=Buffer.from(marker.repeat(32)),large=Buffer.alloc(16*1024*1024+1,65);
    const hash=b=>crypto.createHash('sha256').update(b).digest('hex');
    const cases=['identity','gzip','deflate','br','unknown','truncated','decoded-limit','raw-limit','json-wrapper','query','foreign-origin',
      'raw-identity','raw-gzip','raw-deflate','raw-br','raw-truncated','raw-branch','raw-query','raw-encoded-path','raw-encoded-slash'];
    let index=0;const originals=[],consumed=[];
    const server=http.createServer((req,res)=>{
      const name=cases[index++],kind=name.startsWith('raw-')&&name!=='raw-limit'?name.slice(4):name;
      const body=kind==='decoded-limit'||kind==='raw-limit'?large:kind==='json-wrapper'?Buffer.from(JSON.stringify({sha:'a'.repeat(40),encoding:'base64',content:small.toString('base64')})):small;
      const encoding=kind==='decoded-limit'||kind==='truncated'?'gzip':['identity','gzip','deflate','br','unknown'].includes(kind)?kind:'identity';
      let raw=encoding==='gzip'?zlib.gzipSync(body):encoding==='deflate'?zlib.deflateSync(body):encoding==='br'?zlib.brotliCompressSync(body):body;
      if(kind==='truncated')raw=raw.subarray(0,raw.length-8);
      originals.push({name,encoding,raw_bytes:raw.length,raw_sha256:hash(raw),bytes:body.length,sha256:hash(body)});
      res.writeHead(200,{'content-encoding':encoding,'content-type':'text/plain','x-unrecorded':'UNRECORDED_HEADER'});res.end(raw);
    });
    (async()=>{await new Promise(r=>server.listen(0,'127.0.0.1',r));
      const agent=new client.Agent({connect:(options,callback)=>{const socket=net.connect(server.address().port,'127.0.0.1');socket.once('connect',()=>callback(null,socket));socket.once('error',callback);return socket;}});
      try{for(const name of cases){const raw=name.startsWith('raw-')&&name!=='raw-limit';
        const origin=name==='foreign-origin'?'https://unrelated.example':raw?'https://raw.githubusercontent.com':'https://api.github.com';
        const sourcePath=name==='raw-encoded-path'?'skills/'+encodeURIComponent('目录 space?#%')+'/SKILL.md':name==='raw-encoded-slash'?'skills%2Ffixture/SKILL.md':'skills/fixture/SKILL.md';
        const path=raw?'/example/skills/'+(name==='raw-branch'?'main':'b'.repeat(40))+'/'+sourcePath:'/repos/example/skills/git/blobs/'+ 'a'.repeat(40);
        const response=await retainedFetch(origin+path+(['query','raw-query'].includes(name)?'?private=UNRECORDED_QUERY':''),{dispatcher:agent});
        try{const body=Buffer.from(await response.arrayBuffer());consumed.push({name,bytes:body.length,sha256:hash(body)});}catch(error){if(!['truncated','raw-truncated'].includes(name))throw error;consumed.push({name,failed:true});}
      }}finally{await agent.close();await new Promise(r=>server.close(r));}
      if(client.fetch!==retainedFetch||globalThis.fetch!==retainedGlobalFetch)throw Error('Fetch changed');
      fs.writeFileSync(${JSON.stringify(join(directory, 'consumer.json'))},JSON.stringify({originals,consumed,fetch_unchanged:true}),{flag:'wx'});
    })().catch(error=>{console.error(error);process.exitCode=1;});
  `;
  const script = join(directory, 'client.cjs'); await writeFile(script, child, { flag: 'wx' });
  const started_at = new Date().toISOString(), childResult = spawnSync(process.execPath, [script], { timeout: 25000, stdio: 'pipe' });
  await writeFile(join(directory, 'stdout.log'), childResult.stdout); await writeFile(join(directory, 'stderr.log'), childResult.stderr);
  await save(join(directory, 'native-close.json'), { pid: childResult.pid, argv: [process.execPath, script], started_at,
    completed_at: new Date().toISOString(), code: childResult.status, signal: childResult.signal, error: childResult.error?.message ?? null });
  assert.equal(childResult.status, 0, childResult.stderr.toString()); assert.equal(childResult.signal, null);
  const consumer = JSON.parse(await readFile(join(directory, 'consumer.json'), 'utf8')), rows = await observedRows(observation);
  const ends = rows.filter(row => row.event === 'http_end'); assert.equal(ends.length, 20);
  for (const i of [0, 1, 2, 3, 11, 12, 13, 14, 18]) {
    const expected = consumer.originals[i], actual = ends[i].provider_body;
    assert.equal(actual.complete, true);
    for (const key of ['encoding', 'raw_bytes', 'raw_sha256', 'bytes', 'sha256']) assert.equal(actual[key], expected[key]);
    assert.equal(consumer.consumed[i].sha256, actual.sha256);
  }
  for (const i of [4, 5, 6, 7, 15]) assert.equal(ends[i].provider_body.complete, false);
  assert.equal(ends[8].provider_body.complete, true);
  assert.notEqual(ends[8].provider_body.sha256, ends[0].provider_body.sha256, 'JSON wrappers cannot impersonate raw Source bodies');
  for (const i of [9, 10, 16, 17, 19]) assert.equal(ends[i].provider_body, undefined);
  assert.equal(rows.find(row => row.event === 'http_observer_end').complete, true);
  assert.ok(!JSON.stringify(rows).includes('UNRECORDED_'), 'No payload, arbitrary header or query is persisted');
});
