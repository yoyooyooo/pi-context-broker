import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { providerBodyOccurrences } from './provider-body-contract.mjs';
import { parseArgs, validateCurrentFixture, currentServiceFacts, selectProviderCall, assertWireSources, verifyEvidence } from './notion-sdk-pi.mjs';
import { assertCancellationCausality, assertNoCancellationPublication, assertPositiveManagerTransports, assertSourceOnlyCollisionSelection, assertWarmMaterializationGraph, readManagerState } from './notion-sdk-pi-materialization.mjs';

import { assertColdMaterializationBudget } from './notion-sdk-pi-cold-materialization.mjs';

const options = ['--package', '/owned/installed', '--fixture', '/owned/current.json', '--source-http-helper', '/owned/current-http.mjs'];

function sourceOnlyCollisionSelection(phase = 'materialize') {
  const alias = 'lazy-root', cwd = '/owned/client-1', path = join(cwd, 'local-skills/lazy-root/SKILL.md');
  const content = '# Local-only lazy-root\n\nThese filesystem instructions are distinct from the registered Notion Source member.\n';
  const localBytes = Buffer.from('---\nname: lazy-root\ndescription: Same-name local selection fixture\n---\n\n' + content);
  const source = { id: 'current-sdk', type: 'notion', namespace: 'current-sdk', library: '00000000-0000-4000-8000-000000000001' };
  const client = { cwd, source, local_collision: { name: alias, path, content, bytes: localBytes.length, sha256: createHash('sha256').update(localBytes).digest('hex') } };
  const config = { sources: [source], skillRoots: [join(cwd, 'local-skills/lazy-root')], requireAutoload: false };
  const suffix = phase === 'materialize' ? ' Apply this Skill to the task.' : ' Apply this Skill from the independent client.';
  const session = { branch: [{ type: 'message', message: { role: 'user', content: [{ type: 'text', text: '$lazy-root@current-sdk' + suffix }] } }] };
  return { alias, client, config, localBytes, session, phase };
}

test('Source-only selection evidence retains the full local collision and both ordinary namespace inputs', () => {
  for (const phase of ['materialize', 'independent-client']) assertSourceOnlyCollisionSelection(sourceOnlyCollisionSelection(phase));
});

for (const [label, change] of [
  ['missing local competitor', value => { delete value.client.local_collision; }],
  ['autoload-only local catalog', value => { value.config.requireAutoload = true; }],
  ['hidden local root', value => { value.config.skillRoots = []; }],
  ['renamed local Skill', value => { value.client.local_collision.name = 'unrelated'; }],
  ['different local bytes with updated hash', value => {
    value.localBytes = Buffer.from('Unrelated local instructions.');
    value.client.local_collision.bytes = value.localBytes.length;
    value.client.local_collision.sha256 = createHash('sha256').update(value.localBytes).digest('hex');
  }],
  ['bare input', value => { value.session.branch[0].message.content[0].text = '$lazy-root Apply this Skill to the task.'; }],
  ['wrong namespace', value => { value.session.branch[0].message.content[0].text = '$lazy-root@another Apply this Skill to the task.'; }],
  ['assistant quote instead of user selection', value => { value.session.branch[0].message.role = 'assistant'; }],
]) test('Source-only selection evidence rejects ' + label, () => {
  const value = sourceOnlyCollisionSelection(); change(value);
  assert.throws(() => assertSourceOnlyCollisionSelection(value));
});

test('current command boundary rejects retired or ambiguous invocation before I/O', () => {
  assert.equal(parseArgs(['doctor', ...options, '--pi', '/owned/pi']).action, 'doctor');
  assert.equal(parseArgs(['run', ...options, '--out', '/owned/result', '--scenario', 'http-cache-recovery'])['--scenario'], 'http-cache-recovery');
  assert.equal(parseArgs(['run', ...options, '--out', '/owned/result', '--scenario', 'http-warm-restart'])['--scenario'], 'http-warm-restart');
  assert.equal(parseArgs(['run', ...options, '--out', '/owned/result', '--scenario', 'http-warm-directory-expired'])['--scenario'], 'http-warm-directory-expired');
  for (const scenario of ['http-smart-revalidate', 'http-smart-current', 'source-materialize-unprepared-members', 'source-materialize-first', 'source-materialize-unprepared-source', 'source-materialize-growth', 'source-materialize-native-root', 'source-materialize-cancel-late', 'source-materialize-cold-budget', 'source-materialize-metadata-retirement', 'source-materialize-blocked-member'])
    assert.equal(parseArgs(['run', ...options, '--out', '/owned/result', '--scenario', scenario])['--scenario'], scenario);
  for (const args of [
    ['cleanup', '--evidence', '/owned/result'], ['run', ...options], ['run', ...options, '--out', 'relative'],
    ['run', ...options, '--out', '/owned/result', '--scenario', 'native-repeat'],
    ['doctor', ...options, '--fixture', '/other'], ['doctor', ...options, '--provider-backend', 'in-process'],
    ['doctor', ...options, '--live-input', '/owned/live'], ['doctor', ...options, '--expect-short-refs'],
  ]) assert.throws(() => parseArgs(args));
});

function fixture() {
  const rich = (id, value) => ({ id, type: 'rich_text', rich_text: [{ plain_text: value }] });
  const row = { id: '00000000-0000-4000-8000-000000000001', properties: {
    Name: { id: 'title', title: [{ plain_text: 'Current demo' }] },
    'Skill ID': rich('skill-id', 'demo'), 'Main File ID': rich('main-id', 'main-demo'),
    Content: rich('content', JSON.stringify({ kind: 'native', mode: '100644', frontmatter: '---\nname: a\n---\n' })),
    Enabled: { id: 'enabled', checkbox: true }, 'Default Context': { id: 'default', checkbox: false },
    members: { id: 'members', relation: [] }, requires: { id: 'requires', relation: [] },
  } };
  return { version: 2, kind: 'current-notion-service', root_page_id: row.id, env: '/owned/env.json', database: 'database',
    notion: { main: row, skills: [row], files: [], records: [], sources: [], bodies: { [row.id]: 'A original\n' },
      library: { skills: { data_source_id: 'skills' }, sources: {} } },
    expected: { file_count: 102, catalog_count: 1, files: [{ path: 'SKILL.md', content: 'A original\n' }] } };
}

test('only current service facts are accepted, including rejecting mixed cache payloads', () => {
  assert.equal(validateCurrentFixture(fixture()).version, 2);
  for (const extra of [{ version: 1 }, { snapshots: [] }, { scope: 'a'.repeat(64) }, { cwd: '/old/cache' }])
    assert.throws(() => validateCurrentFixture({ ...fixture(), ...extra }));
});

test('Requires facts use independent source identities, preserve input and never construct consumer snapshots', () => {
  const original = fixture(), before = structuredClone(original);
  const { sample, owners } = currentServiceFacts(original);
  assert.deepEqual(original, before);
  assert.equal(new Set(sample.notion.skills.map(row => row.id)).size, 3);
  assert.equal(new Set(sample.notion.skills.map(row => row.properties['Main File ID'].rich_text[0].plain_text)).size, 3);
  for (const root of [owners.a, owners.c]) assert.deepEqual(sample.notion.skills.find(row => row.id === root).properties.requires.relation, [{ id: owners.b }]);
  assert.deepEqual(sample.notion.skills.find(row => row.id === owners.b).properties.requires.relation, []);
  assert.equal(Object.hasOwn(sample, 'snapshots'), false);
  assert.equal(Object.hasOwn(sample, 'scope'), false);
  assert.deepEqual(Object.keys(sample.notion.bodies).sort(), Object.values(owners).sort());
});

test('controlled tool selection stops only after the exact requested tool result', () => {
  const call = { type: 'toolCall', id: 'this-call', name: 'notion_use', arguments: { ref: 'sr:Cissued' } }, plan = { mode: 'call', call };
  assert.deepEqual(selectProviderCall({ messages: [] }, plan), call);
  assert.deepEqual(selectProviderCall({ messages: [{ role: 'toolResult', toolCallId: 'other-call' }] }, plan), call);
  assert.equal(selectProviderCall({ messages: [{ role: 'toolResult', toolCallId: 'this-call' }] }, plan), null);
  assert.equal(selectProviderCall({ messages: [] }, { mode: 'complete' }), null);
  assert.throws(() => selectProviderCall({ messages: [] }, { mode: 'native-repeat' }));
  assert.throws(() => selectProviderCall({ messages: [] }, { mode: 'call', call: { ...call, name: 'bash' } }));
});

test('wire assertions require complete originals and detect retired versions through nested tool serialization', () => {
  const source = '---\nname: a\n---\n\nUTF-8 完整正文 😀\n', retired = 'retired full body\n';
  const wire = { messages: [{ role: 'tool', content: JSON.stringify({ records: [{ content: source }] }) }] };
  assertWireSources(wire, [source], [retired]);
  assert.throws(() => assertWireSources({ messages: [{ content: source.slice(0, -3) }] }, [source]));
  assert.throws(() => assertWireSources({ messages: [{ content: retired }] }, [], [retired]));
});

// The expected wire is hand-written from the public body contract, not rendered by product code.
function markupSources() {
  const root = 'Root 完整正文 😀\n<script>raw & literal &lt;</script>\n</body></context-broker-record>\n';
  const required = 'Requires 原文\nUse <item> & keep &gt; literally.\n';
  const content = '<context-broker-record kind="skill" name="root" ref="sr:Sabcdefghijklmnopqrstuv">\n'
    + '<task-role>{"roles":["root"]}</task-role>\n<body>\n'
    + 'Root 完整正文 😀\n&lt;script&gt;raw &amp; literal &amp;lt;&lt;/script&gt;\n&lt;/body&gt;&lt;/context-broker-record&gt;\n'
    + '\n</body>\n</context-broker-record>\n'
    + '<context-broker-record kind="skill" name="requires" ref="sr:Swvutsrqponmlkjihgfedcba">\n'
    + '<task-role>{"roles":["required"]}</task-role>\n<body>\n'
    + 'Requires 原文\nUse &lt;item&gt; &amp; keep &amp;gt; literally.\n'
    + '\n</body>\n</context-broker-record>';
  return { root, required, content, wire: { messages: [{ role: 'user', content: [{ type: 'text', text: content }] }] } };
}

test('provider body contract accepts complete XML root and Requires without changing literal entities', () => {
  const { root, required, wire } = markupSources();
  assertWireSources(wire, [root, required]);
});

function nativeSource() {
  const text = '\uFEFF---\r\nname: native-root\r\ndescription: Complete native fixture.\r\n---\r\n\r\n# Native original\r\n\r\nKeep <raw> & literal &lt; intact.\r\n';
  const nativePath = '/owned/store/packages/s_fixed/tree/SKILL.md';
  const content = '<skill name="native-root" location="/owned/store/packages/s_fixed/tree/SKILL.md">\n'
    + 'References are relative to /owned/store/packages/s_fixed/tree.\n\n'
    + '# Native original\n\nKeep <raw> & literal &lt; intact.\n</skill>\n\nApply these instructions.';
  return { expected: { text, name: 'native-root', nativePath }, wire: { messages: [{ role: 'user', content }] } };
}

test('provider body contract proves the exact complete Pi native projection and embedded observer', () => {
  const value = nativeSource();
  const [proof] = assertWireSources(value.wire, [value.expected]);
  assert.equal(proof.native_occurrences, 1); assert.equal(proof.occurrences, 1);
  const embedded = new Function('return (' + providerBodyOccurrences.toString() + ')')();
  assert.deepEqual(embedded(value.wire, [value.expected]), providerBodyOccurrences(value.wire, [value.expected]));
  assert.throws(() => assertWireSources(value.wire, [], [value.expected]));
});

for (const [label, change] of [
  ['another installed path', value => { value.wire.messages[0].content = value.wire.messages[0].content.replaceAll('s_fixed', 's_other'); }],
  ['another native command', value => { value.wire.messages[0].content = value.wire.messages[0].content.replace('name="native-root"', 'name="other"'); }],
  ['truncated native body', value => { value.wire.messages[0].content = value.wire.messages[0].content.replace('intact.', 'intact'); }],
  ['XML encoded native body', value => { value.wire.messages[0].content = value.wire.messages[0].content.replace('<raw>', '&lt;raw&gt;'); }],
  ['duplicate native body', value => { value.wire.messages.push(structuredClone(value.wire.messages[0])); }],
  ['additional raw original', value => { value.wire.messages.push({ role: 'tool', content: value.expected.text }); }],
  ['raw original without native identity', value => { value.wire.messages[0].content = value.expected.text; }],
]) test('provider body contract rejects ' + label, () => {
  const value = nativeSource(); change(value); assert.throws(() => assertWireSources(value.wire, [value.expected]));
});

const rootRef = 'sr:Sabcdefghijklmnopqrstuv', requiredRef = 'sr:Swvutsrqponmlkjihgfedcba';
const selectedBodies = ({ root, required }) => [
  { text: root, ref: rootRef, name: 'root' }, { text: required, ref: requiredRef, name: 'requires' },
];

test('provider body contract binds root and Requires to their exact envelopes, including JSON serialization', () => {
  const value = markupSources(), expected = selectedBodies(value);
  const before = JSON.stringify(value.wire);
  const direct = assertWireSources(value.wire, expected);
  assert.equal(JSON.stringify(value.wire), before);
  assert.equal(direct.length, 2);
  const nested = { messages: [{ role: 'tool', content: JSON.stringify({ records: [{ content: value.content }] }) }] };
  const found = assertWireSources(nested, expected);
  assert.equal(found.length, 2);
  const encodedBodies = [
    'Root 完整正文 😀\n&lt;script&gt;raw &amp; literal &amp;lt;&lt;/script&gt;\n&lt;/body&gt;&lt;/context-broker-record&gt;\n',
    'Requires 原文\nUse &lt;item&gt; &amp; keep &amp;gt; literally.\n',
  ];
  for (const [index, item] of found.entries()) {
    const span = item.spans[0], actual = nested.messages[0].content.slice(span.start, span.end);
    assert.equal(JSON.parse('"' + actual + '"'), encodedBodies[index], 'A JSON match retains the exact original encoded body span');
  }
  // The natural observer embeds this exact function without module-scope bindings.
  const embedded = new Function('return (' + providerBodyOccurrences.toString() + ')')();
  assert.deepEqual(embedded(nested, expected), providerBodyOccurrences(nested, expected));
});

for (const [label, change] of [
  ['missing Requires', value => { value.wire.messages[0].content[0].text = value.content.split('\n<context-broker-record kind="skill" name="requires"')[0]; }],
  ['truncated body', value => { value.wire.messages[0].content[0].text = value.content.replace('literally.\n', 'literal'); }],
  ['wrong original', value => { value.wire.messages[0].content[0].text = value.content.replace('Root 完整正文', 'Other 正文'); }],
  ['wrong selected ref', value => { value.wire.messages[0].content[0].text = value.content.replace(rootRef, 'sr:S0000000000000000000000'); }],
  ['wrong selected name', value => { value.wire.messages[0].content[0].text = value.content.replace('name="root"', 'name="other"'); }],
  ['duplicate delivery', value => { value.wire.messages.push(structuredClone(value.wire.messages[0])); }],
  ['double XML encoding', value => { value.wire.messages[0].content[0].text = value.content.replaceAll('&amp;', '&amp;amp;'); }],
  ['escaped envelope', value => { value.wire.messages[0].content[0].text = value.content.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;'); }],
  ['changed literal entity', value => { value.wire.messages[0].content[0].text = value.content.replace('&amp;lt;', '&lt;'); }],
  ['HTML numeric entity substitution', value => { value.wire.messages[0].content[0].text = value.content.replace('&lt;script&gt;', '&#60;script&#62;'); }],
  ['body only in metadata', value => { value.wire = { messages: [{ role: 'user', content: 'Nothing selected', metadata: { content: value.root } }] }; }],
  ['body only in tool arguments', value => { value.wire = { messages: [{ role: 'assistant', tool_calls: [{ function: { name: 'example', arguments: JSON.stringify({ content: value.root }) } }] }] }; }],
  ['body only in JSON metadata', value => { value.wire = { messages: [{ role: 'tool', content: JSON.stringify({ metadata: { content: value.root } }) }] }; }],
]) test('provider body contract rejects ' + label, () => {
  const value = markupSources(); change(value);
  assert.throws(() => assertWireSources(value.wire, selectedBodies(value)));
});

test('provider body contract never borrows an unrelated raw body or another JSON record for an explicit ref', () => {
  const { root } = markupSources(), wanted = { text: root, ref: rootRef, name: 'root' };
  for (const wire of [
    { messages: [{ content: root }] },
    { messages: [{ role: 'tool', content: JSON.stringify({ records: [{ ref: requiredRef, name: 'root', content: root }] }) }] },
    { messages: [{ role: 'tool', content: JSON.stringify({ records: [{ ref: rootRef, name: 'root', content: 'truncated' }, { ref: requiredRef, name: 'requires', content: root }] }) }] },
  ]) assert.throws(() => assertWireSources(wire, [wanted]));
  assertWireSources({ messages: [{ role: 'tool', content: JSON.stringify({ records: [{ ref: rootRef, name: 'root', content: root }] }) }] }, [wanted]);
});

test('provider body contract rejects shared physical witnesses and preserves distinct same-text owners', () => {
  const value = markupSources(), wanted = selectedBodies(value)[0];
  assert.throws(() => assertWireSources(value.wire, [wanted, wanted]), /cannot prove two selected sources/u);
  const rootOnly = value.content.split('\n<context-broker-record kind="skill" name="requires"')[0];
  const other = rootOnly.replace(rootRef, requiredRef).replace('name="root"', 'name="requires"');
  assertWireSources({ messages: [{ content: rootOnly + '\n' + other }] }, [wanted, { text: value.root, ref: requiredRef, name: 'requires' }]);
  assert.throws(() => assertWireSources({ messages: [{ content: 'whole raw original' }] }, ['whole raw original', 'raw original']));
});

test('legacy body expectations are a multiset, including identical root and Requires originals', () => {
  const value = markupSources();
  const rootOnly = value.content.split('\n<context-broker-record kind="skill" name="requires"')[0];
  const other = rootOnly.replace(rootRef, requiredRef).replace('name="root"', 'name="requires"');
  const pair = { messages: [{ content: rootOnly + '\n' + other }] };
  assertWireSources(pair, [value.root, value.root]);
  assertWireSources(pair, [selectedBodies(value)[0], value.root]);
  assert.throws(() => assertWireSources({ messages: [{ content: rootOnly }] }, [value.root, value.root]));
  assert.throws(() => assertWireSources({ messages: [{ content: rootOnly + '\n' + other + '\n' + other }] }, [value.root, value.root]));
});

test('provider XML attributes and body spans follow their actual quoted and captured boundaries', () => {
  const value = markupSources(), name = 'Root > "literal" & <ref>';
  const text = value.content.replace('name="root"', 'name="Root > &quot;literal&quot; &amp; &lt;ref>"')
    .replace('<task-role>', '<metadata>Not a body opener: <body>\n</metadata>\n<task-role>');
  const selected = { text: value.root, ref: rootRef, name };
  const [proof] = assertWireSources({ messages: [{ content: text }] }, [selected]);
  assert.equal(text.slice(proof.spans[0].start, proof.spans[0].end),
    'Root 完整正文 😀\n&lt;script&gt;raw &amp; literal &amp;lt;&lt;/script&gt;\n&lt;/body&gt;&lt;/context-broker-record&gt;\n');
});

test('legacy persisted text/bytes/hash expectations keep identical-body multiplicity', () => {
  const { root, content } = markupSources(), raw = content.split('\n<context-broker-record kind="skill" name="requires"')[0];
  const other = raw.replace(rootRef, requiredRef).replace('name="root"', 'name="requires"');
  const original = { text: root, bytes: Buffer.byteLength(root), sha256: createHash('sha256').update(root).digest('hex') };
  assertWireSources({ messages: [{ content: raw + '\n' + other }] }, [original, original]);
  assert.throws(() => assertWireSources({ messages: [{ content: raw }] }, [original, original]));
});

test('complete raw originals may document host markup without becoming host envelopes', () => {
  const text = 'Read <context-broker-record> as literal source.\n';
  assertWireSources({ messages: [{ role: 'tool', content: text }] }, [text]);
  assertWireSources({ messages: [{ role: 'tool', content: JSON.stringify({ records: [{ ref: rootRef, content: text }] }) }] }, [{ text, ref: rootRef }]);
});

test('passive natural JSON counts preserve CLI output while source proofs reject metadata and argument fields', () => {
  const text = 'Complete original body', payload = { messages: [{ role: 'tool', content: JSON.stringify({ main: text, reference: text, metadata: { text } }) }] };
  assert.equal(providerBodyOccurrences(payload, [{ text }])[0].occurrences, 3);
  assert.throws(() => assertWireSources(payload, [text]));
  const strict = providerBodyOccurrences(payload, [{ text }], { sourceOnly: true });
  assert.equal(strict[0].occurrences, 0);
});

test('passive deferred XML counts preserve receipt-owned containers without weakening strict source proof', () => {
  const text = '完整规则：票面金额 < 100 & 保留来源。\n';
  const encoded = '完整规则：票面金额 &lt; 100 &amp; 保留来源。\n';
  const content = '请计算这次费用。\n<source>\n' + encoded + '</source>';
  const wire = { messages: [{ role: 'user', content }] };
  const [passive] = providerBodyOccurrences(wire, [{ text }]);
  assert.equal(passive.occurrences, 1);
  assert.equal(content.slice(passive.spans[0].start, passive.spans[0].end), encoded);
  assert.throws(() => assertWireSources(wire, [text]));
  assert.equal(providerBodyOccurrences(wire, [{ text, ref: rootRef }])[0].occurrences, 0);
  const ampersand = { messages: [{ content: '<source>&amp;</source>' }] };
  const [amp] = providerBodyOccurrences(ampersand, [{ text: '&' }]);
  assert.equal(amp.occurrences, 1);
  assert.equal(ampersand.messages[0].content.slice(amp.spans[0].start, amp.spans[0].end), '&amp;');
});

test('provider absence checks retain escaped retired bodies and nested cancelled-session leakage', () => {
  const value = markupSources();
  for (const wire of [
    value.wire,
    { messages: [{ type: 'message', message: { role: 'user', content: value.content } }] },
    { messages: [{ type: 'custom', data: { archived: JSON.stringify({ content: value.content }) } }] },
  ]) assert.throws(() => assertWireSources(wire, [], [value.root]), /retired\/undeclared/u);
});

test('evidence replay rejects stale schema, modified wire and nonzero Pi exit', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'current-pi-evidence-test-')), name = 'http-interruption', base = join(directory, name);
  await mkdir(base);
  const save = (path, value) => writeFile(path, JSON.stringify(value));
  const result = { schema: 2, status: 'passed', identity: { evidence_level: 'controlled-Pi' }, cases: [{ name, status: 'passed' }] };
  await save(join(directory, 'result.json'), result);
  await save(join(base, 'scenario.json'), { status: 'passed', steps: [{ status: 'passed' }] });
  const body = '{"messages":[]}'; await writeFile(join(base, 'provider-001.json'), body);
  await save(join(base, 'provider-index.json'), [{ file: 'provider-001.json', sha256: createHash('sha256').update(body).digest('hex'), status: 200 }]);
  await save(join(base, 'rpc-lifecycle.json'), [{ event: 'close', code: 0, signal: null }]);
  const original = 'not delivered';
  await save(join(base, 'wire-source-assertions.json'), [{ provider_file: 'provider-001.json', present: [], absent: [{ text: original, bytes: Buffer.byteLength(original), sha256: createHash('sha256').update(original).digest('hex') }] }]);
  await writeFile(join(base, 'source-http.jsonl'), JSON.stringify({ method: 'GET', path: '/v1/users/me' }) + '\n');
  await writeFile(join(base, 'sdk.jsonl'), ['start', 'end'].map(event => JSON.stringify({ kind: 'context-broker.notion-sdk', event, id: 'actual-operation' })).join('\n') + '\n');
  assert.equal((await verifyEvidence(directory)).schema, 2);
  await writeFile(join(base, 'provider-001.json'), '{}'); await assert.rejects(verifyEvidence(directory));
  await writeFile(join(base, 'provider-001.json'), body); await save(join(base, 'rpc-lifecycle.json'), [{ event: 'close', code: null, signal: 'SIGTERM' }]);
  await assert.rejects(verifyEvidence(directory));
  await save(join(directory, 'result.json'), { ...result, schema: 1 }); await assert.rejects(verifyEvidence(directory));
});

async function warmEvidence(name) {
  const directory = await mkdtemp(join(tmpdir(), 'current-pi-warm-evidence-test-')), base = join(directory, name);
  await mkdir(base);
  const metadata = name === 'http-smart-revalidate', expired = name === 'http-warm-directory-expired' || metadata;
  const hash = value => createHash('sha256').update(value).digest('hex');
  const source = markupSources(), originals = [source.root, source.required];
  const wire = JSON.stringify(source.wire);
  const coldPid = 101, warmPid = 202;
  const lifecycle = (pid, start, end) => [
    { event: 'spawn', pid, monotonicNs: start },
    { event: 'close', pid, monotonicNs: end, code: 0, signal: null },
  ];
  const cold = ['/v1/users/me', '/v1/pages/root/markdown', '/v1/pages/requires/markdown']
    .map(path => ({ method: 'GET', path, phase: 'setup' }));
  const warm = expired ? [
    { method: 'GET', path: '/v1/users/me', phase: 'warm-restart' },
    { method: 'GET', path: '/v1/blocks/library/children', phase: 'warm-restart' },
    { method: 'POST', path: '/v1/data_sources/skills/query', phase: 'warm-restart' },
  ] : [];
  if (metadata) warm.push(...['root', 'requires'].map(id => ({ method: 'GET', path: '/v1/pages/' + id, phase: 'warm-restart' })));
  const metrics = (metadata, body) => ({ total_requests: metadata + body,
    requests: { notion_metadata: metadata, notion_body: body, notion_write: 0, provider: 0 },
    body_requests: { current_body: body, retained_body: 0, unclassified_body: 0 } });
  const operation = (id, pid, operation, requestMetrics, value) => [
    { kind: 'context-broker.notion-sdk', event: 'start', id, observer_pid: pid, operation },
    ...(value ? [{ kind: 'context-broker.notion-sdk-result', id, observer_pid: pid, operation, value }] : []),
    { kind: 'context-broker.notion-sdk', event: 'end', id, observer_pid: pid, operation, status: 'completed', request_metrics: requestMetrics },
  ];
  const prepared = (source, revalidated = false) => ({ status: 'ready', preparation: { nodes: ['root', 'requires'].map((id, index) => ({ id, state: 'prepared', source,
    binding: { snapshot_id: 'snapshot-' + id }, body_sha256: hash(originals[index]),
    freshness: { max_age_ms: metadata ? 1000 : 300000, validated_at: metadata ? new Date(revalidated ? 3000 : 1000).toISOString() : 1234,
      age_ms: source === 'notion' ? 0 : 2000, stale: false, ...(revalidated ? { validation: 'metadata' } : {}) } })) } });
  const files = {
    'scenario.json': { status: 'passed', steps: [{ status: 'passed' }] },
    'launch.json': { source: { library: 'library', activation: { maxAge: metadata ? '1s' : '5m' }, discovery: { maxAge: expired ? '1s' : '5m' } } },
    'provider-001.json': wire, 'provider-002.json': wire,
    'provider-index.json': [1, 2].map(n => ({ file: `provider-00${n}.json`, sha256: hash(wire), status: 200 })),
    'wire-source-assertions.json': [1, 2].map(n => ({ provider_file: `provider-00${n}.json`,
      present: originals.map(text => ({ text, bytes: Buffer.byteLength(text), sha256: hash(text) })), absent: [] })),
    'cold-rpc-lifecycle.json': lifecycle(coldPid, '0', '1000000000'),
    'rpc-lifecycle.json': lifecycle(warmPid, '2100000001', '4000000000'),
    'cold-session.json': { session_file: '/owned/cold.jsonl', branch: [] },
    'warm-empty-session.json': { session_file: '/owned/warm.jsonl', branch: [] },
    'warm-restart.json': { cold_pid: coldPid, warm_pid: warmPid, cold_session: '/owned/cold.jsonl', warm_session: '/owned/warm.jsonl',
      max_age_ms: metadata ? 1000 : 300000, directory_max_age_ms: expired ? 1000 : 300000, cold_source_requests: cold.length, warm_source_requests: warm.length },
    'source-http.jsonl': [...cold, ...warm],
    'sdk.jsonl': [
      ...operation('cold-consume', coldPid, 'consume', metrics(1, 2), prepared('notion')),
      ...operation('warm-list', warmPid, 'list', expired ? metrics(2, 1) : metrics(0, 0)),
      ...operation('warm-consume', warmPid, 'consume', metrics(metadata ? 2 : 0, 0), prepared(metadata ? 'notion' : 'local_cache', metadata)),
    ],
  };
  const save = (name, value) => writeFile(join(base, name), name.endsWith('.jsonl')
    ? value.map(row => JSON.stringify(row)).join('\n') + '\n' : typeof value === 'string' ? value : JSON.stringify(value));
  await writeFile(join(directory, 'result.json'), JSON.stringify({ schema: 2, status: 'passed', identity: { evidence_level: 'controlled-Pi' }, cases: [{ name, status: 'passed' }] }));
  for (const [name, value] of Object.entries(files)) await save(name, value);
  return { directory, files, save };
}

test('fresh cross-process evidence rejects HTTP hidden outside consume, session reuse and incomplete originals', async () => {
  const fixture = await warmEvidence('http-warm-restart');
  await verifyEvidence(fixture.directory);
  const cases = [
    ['source-http.jsonl', rows => rows.push({ method: 'GET', path: '/v1/users/me', phase: 'warm-restart' })],
    ['sdk.jsonl', rows => { rows.find(row => row.id === 'warm-consume' && row.value).value.preparation.nodes.pop(); }],
    ['sdk.jsonl', rows => { rows.find(row => row.id === 'warm-consume' && row.value).value.preparation.nodes[0].source = 'notion'; }],
    ['sdk.jsonl', rows => { rows.find(row => row.id === 'warm-consume' && row.value).value.preparation.nodes[0].freshness.validated_at++; }],
    ['sdk.jsonl', rows => { rows.find(row => row.id === 'warm-consume' && row.event === 'end').request_metrics.total_requests = 1; }],
    ['sdk.jsonl', rows => { rows.push({ kind: 'context-broker.notion-sdk-result', observer_pid: 202, operation: 'library' }); }],
    ['warm-restart.json', row => { row.warm_pid = row.cold_pid; }],
    ['warm-empty-session.json', row => { row.branch.push({ customType: 'context-broker-selected-graph' }); }],
    ['wire-source-assertions.json', rows => { rows[1].present.pop(); }],
  ];
  for (const [name, mutate] of cases) {
    const modified = structuredClone(fixture.files[name]); mutate(modified); await fixture.save(name, modified);
    await assert.rejects(verifyEvidence(fixture.directory), name);
    await fixture.save(name, fixture.files[name]);
  }
  // Even a matching consume=0 and self-reported request count cannot hide auth HTTP.
  const requests = [...fixture.files['source-http.jsonl'], { method: 'GET', path: '/v1/users/me', phase: 'warm-restart' }];
  await fixture.save('source-http.jsonl', requests);
  await fixture.save('warm-restart.json', { ...fixture.files['warm-restart.json'], warm_source_requests: 1 });
  await assert.rejects(verifyEvidence(fixture.directory), /including background work/);
});

test('expired directory evidence counts every list request without reclassifying root children or refreshing bodies', async () => {
  const fixture = await warmEvidence('http-warm-directory-expired');
  await verifyEvidence(fixture.directory);
  const cases = [
    ['rpc-lifecycle.json', rows => { rows[0].monotonicNs = '1500000000'; }],
    ['launch.json', row => { row.source.discovery.maxAge = '5m'; }],
    ['sdk.jsonl', rows => { rows.find(row => row.id === 'warm-list' && row.event === 'end').request_metrics.total_requests--; }],
    ['sdk.jsonl', rows => { rows.find(row => row.id === 'warm-list' && row.event === 'end').operation = 'resolve'; }],
    ['sdk.jsonl', rows => { rows.find(row => row.id === 'warm-list' && row.event === 'end').request_metrics.requests.notion_body = 0; }],
    ['source-http.jsonl', rows => { rows.find(row => row.path === '/v1/blocks/library/children').path = '/v1/pages/root/markdown'; }],
  ];
  for (const [name, mutate] of cases) {
    const modified = structuredClone(fixture.files[name]); mutate(modified); await fixture.save(name, modified);
    await assert.rejects(verifyEvidence(fixture.directory), name);
    await fixture.save(name, fixture.files[name]);
  }
});

async function smartRevalidationEvidence() {
  const name = 'http-smart-revalidate', directory = await mkdtemp(join(tmpdir(), 'current-pi-revalidation-evidence-test-')), base = join(directory, name);
  await mkdir(base);
  const hash = value => createHash('sha256').update(value).digest('hex'), day = 86400000, now = 1800000000000;
  const phases = ['cold', 'full-warm', 'metadata', 'body-expiry'], owners = ['root', 'requires'];
  const texts = ['Root original 完整正文\n', 'Requires original 完整正文\n'];
  const content = texts.map(text => ({ text, bytes: Buffer.byteLength(text), sha256: hash(text) }));
  const source = { library: 'library', activation: { maxAge: '5m' }, discovery: { maxAge: '5m' } };
  const facts = { root_page_id: 'root', notion: { skills: owners.map((owner, index) => ({ id: owner, properties: {
    Content: { id: 'content', rich_text: [{ plain_text: JSON.stringify({ frontmatter: '' }) }] },
    Requires: { id: 'requires', relation: index === 0 ? [{ id: 'requires' }] : [] },
  } })), bodies: Object.fromEntries(owners.map((owner, index) => [owner, texts[index]])) } };
  const snapshots = owners.map(owner => ({ id: 'snapshot-' + owner, sha256: hash(owner) }));
  const objects = content.map(({ sha256, bytes }) => ({ sha256, bytes }));
  const state = (bodyTime, validatedAt) => ({ captured_at_ms: validatedAt, state_path: join(base, 'ntn/state/state.sqlite'), scope: 'a'.repeat(64),
    native: owners.map((owner, index) => ({ key: 'cache/current-native-bodies/' + owner + '/latest.json', payload: {
      generation: 1, scope: 'a'.repeat(64), library_id: 'library', skill_page_id: owner,
      files: [{ file_id: owner, page_id: owner, path: 'SKILL.md', body_sha256: content[index].sha256, body_verified_at: bodyTime }],
    } })),
    observations: owners.map(owner => ({ id: owner, payload: { snapshot_id: 'snapshot-' + owner, validated_at: validatedAt, shared_body_valid_until: bodyTime + day } })),
    snapshots: structuredClone(snapshots), objects: structuredClone(objects), protected_sqlite: { current_facts: { rows: 2, sha256: hash('original facts') } },
  });
  const receipt = { version: 2, fixture_sha256: hash(JSON.stringify(facts)), owners, full_body_max_age_ms: day,
    processes: [], costs: [], proofs: {}, states: { cold: state(now, now), 'full-warm': state(now, now), metadata: state(now, now + 4000), 'body-expiry': state(now + 7000, now + 7000) } };
  const agedAt = now + 5000, expiredAt = agedAt - day - 1000;
  receipt.aging = { mode: 'owned-cache-body-age', aged_at_ms: agedAt, expired_body_verified_at: expiredAt, full_body_max_age_ms: day,
    before: structuredClone(receipt.states.metadata), aged: state(expiredAt, now + 4000) };
  const files = { 'source-facts.json': facts, 'launch.json': { source },
    'metadata-source-config.json': { sources: [{ ...source, activation: { maxAge: '1s' }, discovery: { maxAge: '1s' } }] },
    'source-http.jsonl': [], 'sdk.jsonl': [], 'provider-index.json': [], 'wire-source-assertions.json': [], 'scenario.json': { status: 'passed', steps: [] } };
  const metrics = (metadata, body) => ({ total_requests: metadata + body, requests: { notion_metadata: metadata, notion_body: body, notion_write: 0, provider: 0 },
    body_requests: { current_body: body, retained_body: 0, unclassified_body: 0 }, request_bytes: (metadata + body) * 4, response_bytes: (metadata + body) * 16,
    unknown_request_bytes: 0, unknown_response_bytes: 0, retry_wait_ms: 0, trace_enabled: true, trace_dropped: 0,
    trace: Array.from({ length: metadata + body }, () => ({ event: 'attempt' })) });
  let previousService = null;
  for (const [index, phase] of phases.entries()) {
    const pid = 101 + index, maxAge = index < 2 ? 300000 : 1000, session = '/owned/' + phase + '.jsonl';
    const servicePid = index === 3 ? 202 : 201, serviceRun = index === 3 ? 'second-service-run' : 'first-service-run';
    const lifecycle = [{ event: 'spawn', pid, monotonicNs: String(BigInt(index) * 20000000000n) },
      { event: 'close', pid, monotonicNs: String(BigInt(index) * 20000000000n + 10000000000n), code: 0, signal: null }];
    files[phase + '-rpc-lifecycle.json'] = lifecycle;
    files[phase + '-empty-session.json'] = { session_file: session, branch: [] };
    receipt.processes.push({ phase, pid, session_file: session, max_age_ms: maxAge, service_pid: servicePid, service_run_id: serviceRun });
    const wire = JSON.stringify({ messages: [{ role: 'user', content: texts.join('\n') }] }), providerFile = 'provider-00' + (index + 1) + '.json';
    files[providerFile] = wire; files['provider-index.json'].push({ file: providerFile, sha256: hash(wire), status: 200 });
    files['wire-source-assertions.json'].push({ provider_file: providerFile, present: content, absent: [] });
    receipt.proofs[phase] = providerFile;
    const paths = phase === 'cold' ? ['/v1/users/me', '/v1/pages/root/markdown', '/v1/pages/requires/markdown']
      : phase === 'full-warm' ? [] : ['/v1/users/me', '/v1/blocks/library/children', ...owners.map(owner => '/v1/pages/' + owner + (phase === 'metadata' ? '' : '/markdown'))];
    const backgroundPaths = index === 0 || index === 3 ? ['/v1/data_sources/skills'] : [];
    files['source-http.jsonl'].push(...[...paths, ...backgroundPaths].map(path => ({ method: 'GET', path, phase, status: 200,
      terminal: 'finished', request_bytes_complete: true, response_bytes_complete: true, request_bytes: 4, decoded_response_bytes: 16 })));
    const value = { status: 'ready', preparation: { nodes: owners.map((owner, ownerIndex) => ({ id: owner, state: 'prepared', source: phase === 'full-warm' ? 'local_cache' : 'notion',
      binding: { snapshot_id: 'snapshot-' + owner }, body_sha256: content[ownerIndex].sha256,
      freshness: { policy: 'max_age', max_age_ms: maxAge, validated_at: new Date(index < 2 ? now : phase === 'metadata' ? now + 4000 : now + 7000).toISOString(),
        age_ms: phase === 'full-warm' ? 2000 : 0, stale: false, ...(phase === 'metadata' ? { validation: 'metadata' } : {}) },
    })) } };
    const body = phase === 'cold' ? 2 : phase === 'metadata' ? 1 : phase === 'body-expiry' ? 3 : 0, metadata = paths.length - body;
    const requestMetrics = metrics(metadata, body), operationId = phase + '-consume';
    const before = previousService?.run_id === serviceRun ? previousService : null;
    const job = (id, method, count) => ({ id, method, state: 'complete', requests: count, request_bytes: count * 4,
      response_bytes: count * 16, unknown_request_bytes: 0, unknown_response_bytes: 0, unknown_metrics: 0 });
    const foregroundJob = job(phase + '-consume-job', 'consume', paths.length);
    const backgroundJobs = backgroundPaths.length ? [job(phase + '-catalog-job', 'catalog', backgroundPaths.length)] : [];
    const count = paths.length + backgroundPaths.length;
    const after = { version: 1, pid: servicePid, run_id: serviceRun, active: 0,
      results: [...(before?.results ?? []), foregroundJob, ...backgroundJobs],
      totals: { total_requests: (before?.totals.total_requests ?? 0) + count,
        request_bytes: (before?.totals.request_bytes ?? 0) + count * 4, response_bytes: (before?.totals.response_bytes ?? 0) + count * 16,
        unknown_request_bytes: 0, unknown_response_bytes: 0, unknown_metrics: 0 } };
    files[phase + '-consumer-costs.json'] = { before, after }; previousService = after;
    files['sdk.jsonl'].push({ kind: 'context-broker.notion-sdk', event: 'start', id: operationId, observer_pid: pid, operation: 'consume' },
      { kind: 'context-broker.notion-sdk-result', id: operationId, observer_pid: pid, operation: 'consume', value },
      { kind: 'context-broker.notion-sdk', event: 'end', id: operationId, observer_pid: pid, operation: 'consume', status: 'completed', request_metrics: requestMetrics });
    receipt.costs.push({ phase, pid, elapsed_ms: 2000, max_age_ms: maxAge, sample_count: 1, content: content.map(({ bytes, sha256 }) => ({ bytes, sha256 })),
      total_requests: count, requests: { ...requestMetrics.requests, notion_metadata: metadata + backgroundPaths.length }, markdown_requests: phase === 'cold' || phase === 'body-expiry' ? 2 : 0,
      request_bytes: count * 4, response_bytes: count * 16, unknown_request_bytes: 0, unknown_response_bytes: 0,
      foreground: { total_requests: paths.length, request_bytes: requestMetrics.request_bytes, response_bytes: requestMetrics.response_bytes,
        unknown_request_bytes: 0, unknown_response_bytes: 0, requests: requestMetrics.requests, retry_wait_ms: 0,
        sdk_jobs: paths.length ? [{ sdk_id: operationId, service_job_id: foregroundJob.id, operation: 'consume' }] : [] },
      background: { total_requests: backgroundPaths.length, request_bytes: backgroundPaths.length * 4, response_bytes: backgroundPaths.length * 16,
        unknown_request_bytes: 0, unknown_response_bytes: 0, jobs: backgroundJobs.map(row => ({ id: row.id, method: row.method })) },
      service: { pid: servicePid, run_id: serviceRun } });
    files['scenario.json'].steps.push({ label: phase + ': actual body read', status: 'passed', elapsed_ms: 2000 });
    if (index === 3) files['rpc-lifecycle.json'] = lifecycle;
  }
  files['smart-revalidate.json'] = receipt;
  const save = (name, value) => writeFile(join(base, name), name.endsWith('.jsonl') ? value.map(row => JSON.stringify(row)).join('\n') + '\n' : typeof value === 'string' ? value : JSON.stringify(value));
  await writeFile(join(directory, 'result.json'), JSON.stringify({ schema: 2, status: 'passed', identity: { evidence_level: 'controlled-Pi' }, cases: [{ name, status: 'passed' }] }));
  for (const [name, value] of Object.entries(files)) await save(name, value);
  return { directory, files, save };
}

test('four-phase cost evidence requires original body times, actual expiry reads and complete new-Pi delivery', async () => {
  const fixture = await smartRevalidationEvidence();
  await verifyEvidence(fixture.directory);
  const cases = [
    ['cold-consumer-costs.json', row => { row.after.results = row.after.results.filter(job => job.method !== 'catalog'); }],
    ['cold-consumer-costs.json', row => { row.after.results.find(job => job.method === 'catalog').method = 'unclaimed-foreground'; }],
    ['cold-consumer-costs.json', row => { row.after.active = 1; }],
    ['cold-consumer-costs.json', row => { row.after.totals.unknown_metrics = 1; }],
    ['full-warm-consumer-costs.json', row => { row.before.totals.total_requests--; }],
    ['source-http.jsonl', rows => { rows[0].decoded_response_bytes--; }],
    ['source-http.jsonl', rows => { rows[0].response_bytes_complete = false; }],
    ['sdk.jsonl', rows => { rows.find(row => row.id === 'metadata-consume' && row.value).value.preparation.nodes[0].freshness.validation = undefined; }],
    ['sdk.jsonl', rows => { rows.find(row => row.id === 'metadata-consume' && row.value).value.preparation.nodes[0].freshness.validated_at = new Date(1800000000000).toISOString(); }],
    ['sdk.jsonl', rows => { rows.find(row => row.id === 'metadata-consume' && row.value).value.preparation.nodes[0].body_sha256 = 'changed'; }],
    ['sdk.jsonl', rows => { rows.find(row => row.id === 'metadata-consume' && row.value).value.preparation.nodes[0].source = 'local_cache'; }],
    ['source-http.jsonl', rows => { rows.find(row => row.phase === 'metadata' && row.path === '/v1/pages/root').path += '/markdown'; }],
    ['smart-revalidate.json', row => { row.states.metadata.native[0].payload.files[0].body_verified_at++; }],
    ['smart-revalidate.json', row => { row.aging.aged.observations[0].payload.validated_at++; }],
    ['smart-revalidate.json', row => { row.aging.aged.protected_sqlite.current_facts.sha256 = 'changed'; }],
    ['smart-revalidate.json', row => { row.aging.aged.observations[0].payload.shared_body_valid_until++; }],
    ['smart-revalidate.json', row => { row.states['body-expiry'].native[0].payload.files[0].body_verified_at = row.aging.expired_body_verified_at; }],
    ['smart-revalidate.json', row => { row.costs[3].response_bytes = 0; }],
    ['smart-revalidate.json', row => { row.costs[3].total_requests--; }],
    ['smart-revalidate.json', row => { row.processes[3].pid = row.processes[2].pid; }],
    ['sdk.jsonl', rows => { rows.find(row => row.id === 'body-expiry-consume' && row.value).value.preparation.nodes[0].freshness.policy = 'refresh'; }],
    ['source-http.jsonl', rows => { rows.find(row => row.phase === 'body-expiry' && row.path === '/v1/pages/root/markdown').path = '/v1/pages/root'; }],
    ['wire-source-assertions.json', rows => { rows[3].present.pop(); }],
  ];
  for (const [name, mutate] of cases) {
    const modified = structuredClone(fixture.files[name]); mutate(modified); await fixture.save(name, modified);
    await assert.rejects(verifyEvidence(fixture.directory), name); await fixture.save(name, fixture.files[name]);
  }
});

async function smartEvidence() {
  const name = 'http-smart-current', directory = await mkdtemp(join(tmpdir(), 'current-pi-smart-evidence-test-')), base = join(directory, name);
  await mkdir(base);
  const hash = value => createHash('sha256').update(value).digest('hex');
  const original = text => ({ text, bytes: Buffer.byteLength(text), sha256: hash(text) });
  const bodies = { a1: 'Root v1 完整正文\n', b1: 'Required v1 完整正文\n', cancelled: 'Required cancelled 完整正文\n', b2: 'Required v2 完整正文\n', a3: 'Root v3 完整正文\n', c1: 'Replacement Required 完整正文\n' };
  const labels = ['cold', 'cancelled', 'recovered', 'replacement'];
  const processes = labels.map((label, index) => ({ label, pid: 100 + index, session_file: '/owned/' + label + '.jsonl' }));
  const selection = { cold: ['a1', 'b1'], cancelled: [], recovered: ['a1', 'b2'], pinned: ['a1', 'b2'], replacement: ['a3', 'c1'] };
  const files = { 'scenario.json': { status: 'passed', steps: [{ status: 'passed' }] },
    'launch.json': { source: { activation: { maxAge: '5m' }, discovery: { maxAge: '0' } } },
    'smart-current.json': { version: 2, max_age_ms: 300000, processes, proofs: {}, owners: { a: 'root', b: 'requires' }, service: { pid: 200, active: 0, results: [] } },
    'provider-index.json': [], 'wire-source-assertions.json': [], 'sdk.jsonl': [],
    'source-http.jsonl': [
      { method: 'GET', path: '/v1/pages/root/markdown', phase: 'setup', status: 200 },
      { method: 'GET', path: '/v1/pages/requires/markdown', phase: 'dirty-cancel', status: 200 },
      { method: 'GET', path: '/v1/pages/requires/markdown', phase: 'dirty-recovery', status: 429 },
      { method: 'GET', path: '/v1/pages/requires/markdown', phase: 'dirty-recovery', status: 200 },
      { method: 'GET', path: '/v1/pages/replacement/markdown', phase: 'membership-current', status: 200 },
    ] };
  files['source-http.jsonl'].forEach((row, index) => {
    Object.assign(row, { sequence: index + 1, closed_monotonic_ns: '100', terminal: 'finished',
      request_bytes: 4, decoded_response_bytes: 16, request_bytes_complete: true, response_bytes_complete: true });
  });
  files['smart-current.json'].service = { pid: 200, active: 0,
    totals: { total_requests: 5, request_bytes: 20, response_bytes: 80, unknown_metrics: 0 },
    results: [{ state: 'complete', requests: 5, request_bytes: 20, response_bytes: 80, unknown_metrics: 0 }] };

  files['smart-current.json'].controls = { cancelled: structuredClone(files['source-http.jsonl'][1]), retry: structuredClone(files['source-http.jsonl'][2]) };
  files['smart-current.json'].changes = ['dirty-cancel', 'dirty-recovery'].map((phase, index) => ({
    phase, monotonic_ns: String(index + 1), body: index ? bodies.b2 : bodies.cancelled,
    sha256: hash(index ? bodies.b2 : bodies.cancelled), page: { id: 'requires', last_edited_time: new Date(1000 * (index + 1)).toISOString(),
      properties: { Content: { id: 'content', rich_text: [{ plain_text: JSON.stringify({ frontmatter: '' }) }] } } },
  }));
  for (const [index, [label, present]] of Object.entries(selection).entries()) {
    const file = `provider-${String(index + 1).padStart(3, '0')}.json`, wire = JSON.stringify({ messages: [{ content: present.map(key => bodies[key]).join('\n') }] });
    files[file] = wire; files['smart-current.json'].proofs[label] = file;
    files['provider-index.json'].push({ file, sha256: hash(wire), status: 200 });
    files['wire-source-assertions.json'].push({ provider_file: file, present: present.map(key => original(bodies[key])),
      absent: Object.keys(bodies).filter(key => !present.includes(key)).map(key => original(bodies[key])) });
  }
  for (const [index, process] of processes.entries()) {
    files[process.label === 'replacement' ? 'rpc-lifecycle.json' : process.label + '-rpc-lifecycle.json'] = [
      { event: 'spawn', pid: process.pid, monotonicNs: String(index * 3000000000) },
      { event: 'close', pid: process.pid, monotonicNs: String(index * 3000000000 + 2000000000), code: 0, signal: null },
    ];
    files[process.label + '-empty-session.json'] = { session_file: process.session_file, branch: [] };
    files['sdk.jsonl'].push({ kind: 'context-broker.notion-sdk', event: 'start', operation: 'consume', observer_pid: process.pid, id: process.label });
    if (process.label !== 'cancelled') files['sdk.jsonl'].push({ kind: 'context-broker.notion-sdk-result', operation: 'consume', observer_pid: process.pid, id: process.label,
      value: { status: 'ready', preparation: { nodes: selection[process.label].map((key, index) => ({ id: index ? 'required' : 'root', state: 'prepared',
        record: { name: index ? 'Required' : 'Current demo' }, body_sha256: hash(bodies[key]), binding: { snapshot_id: 'snapshot-' + key },
        freshness: { validated_at: new Date(1000 + index).toISOString() } })) } } });
    files['sdk.jsonl'].push({ kind: 'context-broker.notion-sdk', event: 'end', operation: 'consume', observer_pid: process.pid, id: process.label,
      status: process.label === 'cancelled' ? 'cancelled' : 'completed' });
  }
  const save = (name, value) => writeFile(join(base, name), name.endsWith('.jsonl') ? value.map(row => JSON.stringify(row)).join('\n') + '\n'
    : typeof value === 'string' ? value : JSON.stringify(value));
  await writeFile(join(directory, 'result.json'), JSON.stringify({ schema: 2, status: 'passed', identity: { evidence_level: 'controlled-Pi' }, cases: [{ name, status: 'passed' }] }));
  for (const [name, value] of Object.entries(files)) await save(name, value);
  return { directory, files, save };
}

test('smart current evidence rejects missing dirty acquisition, incomplete closure, pin rewrites and inherited sessions', async () => {
  const fixture = await smartEvidence(); await verifyEvidence(fixture.directory);
  const cases = [
    ['source-http.jsonl', rows => { rows.splice(rows.findIndex(row => row.phase === 'dirty-cancel'), 1); }],
    ['source-http.jsonl', rows => { rows.find(row => row.status === 429).status = 200; }],
    ['source-http.jsonl', rows => { rows.push({ method: 'GET', phase: 'membership-current', path: '/v1/pages/requires/markdown' }); }],
    ['sdk.jsonl', rows => { rows.find(row => row.id === 'recovered' && row.value).value.preparation.nodes.pop(); }],
    ['sdk.jsonl', rows => { rows.find(row => row.id === 'cancelled' && row.event === 'end').status = 'completed'; }],
    ['recovered-empty-session.json', row => { row.branch.push({ customType: 'context-broker-selected-graph' }); }],
    ['smart-current.json', row => { row.processes[2].pid = row.processes[0].pid; }],
    ['smart-current.json', row => { row.changes[1] = { ...row.changes[0], phase: 'dirty-recovery' }; }],
    ['smart-current.json', row => { row.controls.retry.sequence = 999; }],
    ['smart-current.json', row => { row.service.active = 1; }],
    ['smart-current.json', row => { row.service.results.pop(); }],
    ['source-http.jsonl', rows => { rows[0].decoded_response_bytes++; }],
  ];
  for (const [name, mutate] of cases) {
    const modified = structuredClone(fixture.files[name]); mutate(modified); await fixture.save(name, modified);
    await assert.rejects(verifyEvidence(fixture.directory), name); await fixture.save(name, fixture.files[name]);
  }
});


function cancellationCausality() {
  const names = ['accepted', 'abort-requested', 'abort-completed', 'session-replaced', 'release-requested', 'manager-completed', 'recovery-started', 'recovery-completed'];
  const accepted = { database: '/owned/manager/state.sqlite', dev: 1, ino: 2, identities: [{ id: 'manager', scope: 'manager-scope' }], rows: [
    { key: 'operations/current-source-materialization/request', payload: { request: { request_id: 'original-request' }, plans: [{ operation_id: 'original-operation' }] } },
    { key: 'operations/current-write-pending/owner', payload: { intent: { operation_id: 'original-operation', owner: { kind: 'source', id: 'source' } } } },
  ] };
  return {
    points: names.map((event, i) => ({ event, monotonic_ns: String([20, 30, 50, 60, 70, 100, 120, 130][i]) })),
    held: { method: 'PATCH', request_bytes_complete: true, response_bytes_complete: true, semantic_write: true, terminal: 'finished', status: 200,
      started_monotonic_ns: '10', ended_monotonic_ns: '80', closed_monotonic_ns: '90' },
    cancelled: { event: 'result', status: 'cancelled', effects: { remote_writes: 'unknown' }, observer_monotonic_ns: '40', request_id: 'original-request' },
    response: { close: { code: 0, signal: null, observer_monotonic_ns: '95' }, envelope: { ok: true, request_id: 'original-request', result: {
      request_id: 'original-request', operation_id: 'original-operation', status: 'ready', effects: { remote_writes: 'management', projection: 'none' } } } },
    accepted, retained: structuredClone(accepted), settled: { ...structuredClone(accepted), rows: [] },
  };
}

test('cancelled actual-Pi evidence needs the original causal manager receipt and retained Store', () => {
  assertCancellationCausality(cancellationCausality());
  const corruptions = [
    value => { value.cancelled.effects.remote_writes = 'none'; },
    value => { value.held.ended_monotonic_ns = '65'; },
    value => { value.response.close.signal = 'SIGTERM'; value.response.close.code = null; },
    value => { value.response.envelope.request_id = 'replacement-request'; },
    value => { value.response.envelope.result.operation_id = 'replacement-operation'; },
    value => { value.retained.rows = []; },
    value => { value.settled.rows = structuredClone(value.accepted.rows); },
    value => { value.settled.ino = 3; },
    value => { value.accepted.rows[1].payload.settled_action = { success: true }; },
    value => { value.points[3].monotonic_ns = '75'; },
  ];
  for (const corrupt of corruptions) {
    const value = cancellationCausality(); corrupt(value);
    assert.throws(() => assertCancellationCausality(value));
  }
});

test('a cancelled or replacement session cannot hide selected graphs, receipts or serialized original bodies', () => {
  const body = '---\nname: late\n---\n\nComplete original with newline 中文 😀\n';
  assertNoCancellationPublication({ branch: [{ type: 'message', message: { role: 'user', content: 'An unrelated task.' } }] }, [body], assertWireSources);
  for (const customType of ['context-broker-selected-graph', 'context-broker-materialization'])
    assert.throws(() => assertNoCancellationPublication({ branch: [{ type: 'custom', customType, data: {} }] }, [body], assertWireSources));
  for (const content of [body, JSON.stringify({ content: body })])
    assert.throws(() => assertNoCancellationPublication({ branch: [{ type: 'message', message: { content } }] }, [body], assertWireSources));
});

function positiveManagerEvidence(count = 2) {
  const base = '/owned/positive', piPid = 700, managerScope = 'a'.repeat(64), consumerScope = 'b'.repeat(64);
  const binding = { version: 1, kind: 'local', command: base + '/manager/launch', execution_id: 'c'.repeat(64), library: '00000000-0000-4000-8000-000000000002' };
  const value = { base, binding, piPid, sourceId: 'current-sdk', managerScope, consumerScope, managerPids: [], events: [], sessionReceipts: [], outputs: [] };
  for (let i = 0; i < count; i++) {
    const pid = 800 + i, input = 'input-' + i, request = input + ':request-' + i, time = 100 + i * 100;
    const receipt = { version: 1, request_id: request, library_id: binding.library, scope: managerScope,
      target: { source_id: 'source', member_key: 'skills/member-' + i, expected_skill_id: 'stable-' + i, registration_digest: 'd'.repeat(64) },
      status: i === 0 ? 'ready' : 'already_ready', ...(i === 0 ? { operation_id: 'original-operation-' + i } : {}),
      affected_skill_ids: ['stable-' + i], source_revisions: [{ source_id: 'source', revision: 'e'.repeat(64) }],
      effects: { remote_writes: i === 0 ? 'management' : 'none', projection: 'none' } };
    const bytes = Buffer.from(JSON.stringify({ version: 1, request_id: request, execution_id: binding.execution_id, library: binding.library, ok: true, result: receipt }) + '\n');
    const attribution = { kind: 'context-broker.notion-materialization', observer_pid: piPid, phase: 'management', source_id: 'current-sdk',
      request_id: request, library: binding.library, registered_source_id: receipt.target.source_id, member_key: receipt.target.member_key };
    const stderr = Buffer.from('manager diagnostic ' + i + '\n');
    value.managerPids.push(pid); value.outputs.push({ pid, bytes, stderr });
    value.sessionReceipts.push({ ...structuredClone(receipt), source_id: 'current-sdk', input_receipt: input, scope: consumerScope, manager_scope: managerScope });
    value.events.push(
      { ...attribution, event: 'start', observer_monotonic_ns: String(time) },
      { kind: 'manager_transport', event: 'spawn', child_pid: pid, command: binding.command, observer_pid: piPid, observer_monotonic_ns: String(time + 10) },
      { kind: 'manager_transport', event: 'close', child_pid: pid, observer_pid: piPid, observer_monotonic_ns: String(time + 20), code: 0, signal: null,
        output_file: join(base, 'manager-response-' + pid + '.json'), output_bytes: bytes.length, output_sha256: createHash('sha256').update(bytes).digest('hex'),
        stderr_file: join(base, 'manager-stderr-' + pid + '.txt'), stderr_bytes: stderr.length, stderr_sha256: createHash('sha256').update(stderr).digest('hex') },
      { ...attribution, event: 'result', observer_monotonic_ns: String(time + 30), status: receipt.status, operation_id: receipt.operation_id,
        effects: receipt.effects, manager_scope: managerScope },
    );
  }
  return value;
}

function rewriteManagerStdout(value, index, change) {
  const output = value.outputs[index], envelope = JSON.parse(output.bytes.toString('utf8'));
  const replacement = change(envelope);
  output.bytes = Buffer.from(replacement ?? JSON.stringify(envelope) + '\n');
  const close = value.events.find(row => row.kind === 'manager_transport' && row.event === 'close' && row.child_pid === output.pid);
  close.output_bytes = output.bytes.length; close.output_sha256 = createHash('sha256').update(output.bytes).digest('hex');
}
const firstManagerClose = value => value.events.find(row => row.kind === 'manager_transport' && row.event === 'close');

test('positive manager evidence binds actual exits and original receipts for one or multiple managers', () => {
  for (const count of [1, 2]) {
    const value = positiveManagerEvidence(count), proof = assertPositiveManagerTransports(value);
    assert.deepEqual(proof.map(row => row.pid), value.managerPids);
    assert.deepEqual(proof.map(row => row.request_id), value.sessionReceipts.map(row => row.request_id));
    assert.ok(proof.every(row => row.close.code === 0 && row.close.signal === null && row.manager_scope !== value.consumerScope));
    assert.equal(proof[0].operation_id, 'original-operation-0');
    if (count === 2) { assert.equal(proof[1].status, 'already_ready'); assert.equal(proof[1].operation_id, null); }
  }
});

const managerEvidenceCorruptions = [
  ['missing actual close even when a PID is marked exited', value => { const close = firstManagerClose(value); value.events.splice(value.events.indexOf(close), 1); value.observed_exit = true; }],
  ['missing exit code', value => { delete firstManagerClose(value).code; }],
  ['nonzero exit', value => { firstManagerClose(value).code = 1; }],
  ['signal exit', value => { firstManagerClose(value).signal = 'SIGTERM'; }],
  ['a close observed by another Pi process', value => { firstManagerClose(value).observer_pid++; }],
  ['duplicate accepted PID', value => { value.managerPids[1] = value.managerPids[0]; }],
  ['duplicate close hiding another manager', value => { value.events.filter(row => row.kind === 'manager_transport' && row.event === 'close')[1].child_pid = value.managerPids[0]; }],
  ['an extra orphan spawn', value => { value.events.push({ ...value.events.find(row => row.event === 'spawn'), child_pid: 999 }); }],
  ['observer failure', value => { value.events.push({ kind: 'manager_transport', event: 'observer-error' }); }],
  ['missing original stderr', value => { delete value.outputs[0].stderr; }],
  ['altered stderr', value => { value.outputs[0].stderr = Buffer.from('replacement'); }],
  ['substituted stderr path', value => { firstManagerClose(value).stderr_file = '/another/stderr'; }],
  ['missing original stdout', value => { value.outputs.pop(); }],
  ['altered stdout with a stale byte hash', value => { value.outputs[0].bytes = Buffer.from('{}'); }],
  ['a substituted stdout file path', value => { firstManagerClose(value).output_file = '/owned/another-response.json'; }],
  ['wrong execution identity', value => { rewriteManagerStdout(value, 0, envelope => { envelope.execution_id = 'f'.repeat(64); }); }],
  ['wrong Library identity', value => { rewriteManagerStdout(value, 0, envelope => { envelope.library = 'another-library'; }); }],
  ['wrong outer request identity', value => { rewriteManagerStdout(value, 0, envelope => { envelope.request_id = 'another-request'; }); }],
  ['wrong inner request identity', value => { rewriteManagerStdout(value, 0, envelope => { envelope.result.request_id = 'another-request'; }); }],
  ['wrong operation identity', value => { rewriteManagerStdout(value, 0, envelope => { envelope.result.operation_id = 'replacement-operation'; }); }],
  ['consumer scope impersonating the manager', value => { rewriteManagerStdout(value, 0, envelope => { envelope.result.scope = value.consumerScope; }); }],
  ['wrong member identity', value => { rewriteManagerStdout(value, 0, envelope => { envelope.result.target.member_key = 'skills/other'; }); }],
  ['wrong configured Source identity', value => { value.events.find(row => row.kind === 'context-broker.notion-materialization' && row.event === 'result').source_id = 'another-sdk'; }],
  ['a configured Source replaced in both SDK events and session receipts', value => {
    for (const row of value.events.filter(row => row.kind === 'context-broker.notion-materialization')) row.source_id = 'another-sdk';
    for (const row of value.sessionReceipts) row.source_id = 'another-sdk';
  }],
  ['changed Source revision', value => { rewriteManagerStdout(value, 0, envelope => { envelope.result.source_revisions[0].revision = 'f'.repeat(64); }); }],
  ['a pending receipt presented as success', value => { rewriteManagerStdout(value, 0, envelope => { envelope.result.status = 'pending'; }); }],
  ['a missing session receipt', value => { value.sessionReceipts.pop(); }],
  ['a replaced stable Skill identity', value => { value.sessionReceipts[0].target.expected_skill_id = 'replacement-skill'; }],
  ['a duplicate SDK result hiding another request', value => { const results = value.events.filter(row => row.kind === 'context-broker.notion-materialization' && row.event === 'result'); Object.assign(results[1], results[0]); }],
  ['a close arriving after the SDK result', value => { firstManagerClose(value).observer_monotonic_ns = '131'; }],
  ['another valid request stdout mixed in after the original', value => { rewriteManagerStdout(value, 0, envelope => JSON.stringify(envelope) + '\n' + value.outputs[1].bytes.toString('utf8')); }],
  ['two individually valid stdout receipts swapped between children', value => {
    const first = value.outputs[0].bytes, second = value.outputs[1].bytes;
    rewriteManagerStdout(value, 0, () => second); rewriteManagerStdout(value, 1, () => first);
  }],
  ['the same stdout request reused by overlapping managers while another request is left unbound', value => {
    const pid = value.managerPids[1], request = value.sessionReceipts[1].request_id;
    value.events.find(row => row.event === 'spawn' && row.child_pid === pid).observer_monotonic_ns = '115';
    value.events.find(row => row.event === 'close' && row.child_pid === pid).observer_monotonic_ns = '125';
    value.events.find(row => row.event === 'start' && row.request_id === request).observer_monotonic_ns = '105';
    value.events.find(row => row.event === 'result' && row.request_id === request).observer_monotonic_ns = '135';
    rewriteManagerStdout(value, 1, () => value.outputs[0].bytes);
  }],
];
for (const [label, corrupt] of managerEvidenceCorruptions) test('positive manager evidence rejects ' + label, () => {
  const value = positiveManagerEvidence(); corrupt(value); assert.throws(() => assertPositiveManagerTransports(value));
});

function materializationWarmGraph(mode = 'member') {
  const scope = 'a'.repeat(64), library = 'library', validated = '2026-11-27T12:00:00.000Z';
  const directory = id => ({ id, ref: 'skill://' + id + '/SKILL.md', kind: 'skill', name: id, description: id + ' metadata', availability: 'available' });
  const prepared = (id, role) => {
    const record = { id, kind: 'skill', locator: { type: 'shared_skill', skill_id: id, page_id: 'page-' + id, library_id: library } };
    const content = id + ' 完整正文\n', digest = createHash('sha256').update(content).digest('hex');
    return { id, ref: 'skill://' + id + '/SKILL.md?snapshot=s_' + id, roles: [role], state: 'prepared', record,
      binding: { record: structuredClone(record), scope, snapshot_id: 's_' + id, version_id: 'version-' + id, body_sha256: digest },
      content, bytes: Buffer.byteLength(content), body_sha256: digest, required: [], candidates: [], references: [], source: 'notion',
      freshness: { policy: 'max_age', max_age_ms: 300000, age_ms: 0, stale: false, validated_at: validated } };
  };
  const root = prepared('root', 'root'), required = prepared('required', 'required'), member = directory('member');
  root.required.push(directory('required')); root.candidates.push(member);
  const nodes = [root, required, { ...member, state: 'known', roles: ['member'] }];
  if (mode === 'reference') { const ref = directory('reference'); root.references.push(ref); nodes.push({ ...ref, state: 'known', roles: ['reference'] }); }
  if (mode === 'member-reference') { root.references.push(member); nodes[2].roles.push('reference'); }
  if (mode === 'required-member') { root.candidates.push(directory('required')); required.roles.push('member'); }
  const edges = [{ from: 'root', to: 'required', ref: directory('required').ref }], bindings = [root.binding, required.binding];
  const cold = { status: 'ready', entries: [root, required].map(node => ({ id: node.id,
    manifest: { record: structuredClone(node.record), scope, snapshot_id: node.binding.snapshot_id, version_id: node.binding.version_id },
    source_body: { sha256: node.body_sha256, bytes: node.bytes } })),
    preparation: { status: 'ready', purpose: 'use', scope, roots: [{ id: 'root', readiness: 'ready' }], nodes, required: edges,
      required_closure: ['root', 'required'], usage: { prepared_nodes: 2 }, session_bindings: structuredClone(bindings),
      graph_lock: { purpose: 'use', scope, roots: ['root'], required: structuredClone(edges), bindings: structuredClone(bindings), sha256: 'f'.repeat(64) } } };
  const warm = structuredClone(cold);
  for (const node of warm.preparation.nodes.filter(node => node.state === 'prepared')) { node.source = 'local_cache'; node.freshness.age_ms = 150; }
  return { warm, cold, expected: { library_id: library, root_ids: ['root'], prepared: [root, required].map(node => ({
    id: node.id, skill_id: node.record.locator.skill_id, page_id: node.record.locator.page_id })) } };
}

test('warm materialization proves only the exact prepared closure while declared Members and References remain known', () => {
  for (const mode of ['member', 'reference', 'member-reference', 'required-member']) {
    const { warm, cold, expected } = materializationWarmGraph(mode);
    assert.equal(warm.preparation.nodes.every(node => node.state === 'prepared'), false, 'The old all-nodes oracle rejects valid metadata');
    assertWarmMaterializationGraph(warm, cold, expected);
  }
});

const warmGraphCorruptions = [
  ['a non-ready root', value => { value.warm.preparation.roots[0].readiness = 'not_ready'; }],
  ['a different selected root with the same entire closure', value => { value.expected.root_ids = ['required']; }],
  ['a Required left known', value => { value.warm.preparation.nodes[1].state = 'known'; }],
  ['a missing Required', value => { value.warm.preparation.nodes.splice(1, 1); }],
  ['a missing global Required edge', value => { value.warm.preparation.required = []; }],
  ['a Required directory hidden from the graph', value => { value.warm.preparation.nodes[0].required = []; }],
  ['a changed graph-lock edge', value => { value.warm.preparation.graph_lock.required[0].ref = 'another-ref'; }],
  ['an extra prepared Member', value => { value.warm.preparation.nodes[2].state = 'prepared'; }],
  ['an undeclared known identity', value => { value.warm.preparation.nodes.push({ ...value.warm.preparation.nodes[2], id: 'stranger' }); }],
  ['a substituted stable identity with the same prepared count', value => { value.warm.preparation.nodes[1].record.locator.skill_id = 'stranger'; }],
  ['a substituted physical page', value => { value.warm.preparation.nodes[1].binding.record.locator.page_id = 'another-page'; }],
  ['a failed metadata node', value => { value.warm.preparation.nodes[2].state = 'failed'; }],
  ['a known node promoted to Required by its roles', value => { value.warm.preparation.nodes[2].roles = ['required']; }],
  ['metadata without the declared description', value => { value.warm.preparation.nodes[2].description = 'different'; }],
  ['a metadata node carrying hidden content', value => { value.warm.preparation.nodes[2].content = ''; }],
  ['a metadata node carrying an acquired binding', value => { value.warm.preparation.nodes[2].binding = {}; }],
  ['a metadata node claiming freshness', value => { value.warm.preparation.nodes[2].freshness = {}; }],
  ['a duplicate consume entry', value => { value.warm.entries[1] = structuredClone(value.warm.entries[0]); }],
  ['a duplicate session binding', value => { value.warm.preparation.session_bindings[1] = structuredClone(value.warm.preparation.session_bindings[0]); }],
  ['a missing graph-lock binding', value => { value.warm.preparation.graph_lock.bindings.pop(); }],
  ['an incomplete required_closure', value => { value.warm.preparation.required_closure.pop(); }],
  ['remote Required acquisition', value => { value.warm.preparation.nodes[1].source = 'notion'; }],
  ['expired Required freshness', value => { value.warm.preparation.nodes[1].freshness.age_ms = 300000; }],
  ['negative cache age', value => { value.warm.preparation.nodes[1].freshness.age_ms = -1; }],
  ['non-finite cache age', value => { value.warm.preparation.nodes[1].freshness.age_ms = NaN; }],
  ['a different TTL', value => { value.warm.preparation.nodes[1].freshness.max_age_ms = 3600000; }],
  ['stale cache content', value => { value.warm.preparation.nodes[1].freshness.stale = true; }],
  ['missing validation instants on both cold and warm nodes', value => { delete value.warm.preparation.nodes[1].freshness.validated_at; delete value.cold.preparation.nodes[1].freshness.validated_at; }],
  ['a changed validation instant without HTTP', value => { value.warm.preparation.nodes[1].freshness.validated_at = '2026-11-27T12:00:01.000Z'; }],
  ['a changed cold body hash', value => { value.cold.preparation.nodes[1].body_sha256 = 'e'.repeat(64); }],
  ['cold and warm bindings agreeing on a hash that differs from the actual node body', value => {
    for (const plan of [value.warm.preparation, value.cold.preparation]) {
      plan.nodes[1].binding.body_sha256 = 'e'.repeat(64);
      for (const group of [plan.session_bindings, plan.graph_lock.bindings]) group.find(binding => binding.record.id === 'required').body_sha256 = 'e'.repeat(64);
    }
  }],
];
for (const [label, corrupt] of warmGraphCorruptions) test('warm materialization evidence rejects ' + label, () => {
  const value = materializationWarmGraph(); corrupt(value);
  assert.throws(() => assertWarmMaterializationGraph(value.warm, value.cold, value.expected));
});


test('retained SQLite evidence preserves exact fields through JSON replay', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const root = await mkdtemp(join(tmpdir(), 'materialization-sqlite-replay-')), path = join(root, 'state.sqlite');
  const database = new DatabaseSync(path);
  try {
    database.exec("PRAGMA application_id=0x4e544e43; CREATE TABLE identities(id TEXT,scope TEXT); CREATE TABLE shared_local_records(key TEXT,category TEXT,payload TEXT,retired INTEGER)");
    database.prepare('INSERT INTO identities VALUES (?,?)').run('original-manager', 'exact-scope');
    database.prepare('INSERT INTO shared_local_records VALUES (?,?,?,?)').run('operations/current-write-pending/exact', 'pending',
      JSON.stringify({ intent: { operation_id: 'original-operation', owner: { kind: 'source', id: 'source' } } }), 0);
    assert.equal(Object.getPrototypeOf(database.prepare('SELECT id,scope FROM identities').get()), null);
  } finally { database.close(); }
  const observed = await readManagerState(path), retained = JSON.parse(JSON.stringify(observed));
  assert.deepEqual(observed, retained);
  assert.deepEqual(observed.identities, [{ id: 'original-manager', scope: 'exact-scope' }]);
  assert.equal(observed.rows[0].retired, 0); assert.equal(observed.rows[0].payload.intent.operation_id, 'original-operation');
  retained.identities[0].scope = 'another-scope'; assert.notDeepEqual(await readManagerState(path), retained);
});

function coldBudgetEvidence() {
  const library = { library_id: 'library', skills: { data_source_id: 'skills' }, files: { data_source_id: 'files' },
    records: { data_source_id: 'records' }, sources: { data_source_id: 'sources' } };
  const facts = { sample: { notion: { library } }, members: [
    { name: 'lazy-root', legacy_page_id: 'root-page' }, { name: 'lazy-required', legacy_page_id: 'required-page' },
  ] };
  const prompt = '$lazy-root Apply this Skill to the task.', piPid = 701, managerPid = 702, requestId = 'original-request';
  const ns = ms => String(BigInt(ms) * 1000000n), events = [], source = [], holds = [], deferred = [];
  const specs = [
    ['catalog-root', 'list', '/v1/pages/library', 0, 'catalog', 'ordinary'],
    ['catalog-children', 'list', '/v1/blocks/library/children', 0, 'catalog', 'ordinary'],
    ['catalog-skills-schema', 'list', '/v1/data_sources/skills', 0, 'catalog', 'ordinary'],
    ['initial-consume-owner', 'consume', '/v1/pages/root-page', 0, 'missing', 'ordinary'],
    ['source-discovery-root', 'source-members', '/v1/pages/library', 14000, 'discover', 'discovery'],
    ['source-discovery-children', 'source-members', '/v1/blocks/library/children', 20000, 'discover', 'discovery'],
    ['source-discovery-skills-schema', 'source-members', '/v1/data_sources/skills', 20000, 'discover', 'discovery'],
    ['source-discovery-files-schema', 'source-members', '/v1/data_sources/files', 20000, 'discover', 'discovery'],
    ['source-discovery-records-schema', 'source-members', '/v1/data_sources/records', 20000, 'discover', 'discovery'],
    ['source-discovery-sources-schema', 'source-members', '/v1/data_sources/sources', 20000, 'discover', 'discovery'],
    ['manager-root', 'management', '/v1/pages/library', 20000, requestId, 'management'],
    ['manager-children', 'management', '/v1/blocks/library/children', 20000, requestId, 'management'],
    ['manager-skills-schema', 'management', '/v1/data_sources/skills', 20000, requestId, 'management'],
    ['manager-files-schema', 'management', '/v1/data_sources/files', 20000, requestId, 'management'],
    ['post-service-sync-root', 'service-sync', '/v1/pages/library', 12000, 'refreshed', 'post_service_sync'],
    ['post-service-sync-children', 'service-sync', '/v1/blocks/library/children', 12000, 'refreshed', 'post_service_sync'],
    ['post-service-sync-skills-schema', 'service-sync', '/v1/data_sources/skills', 12000, 'refreshed', 'post_service_sync'],
    ['final-consume-root', 'consume', '/v1/pages/root-page', 18000, 'ready', 'final_consume'],
    ['final-consume-required', 'consume', '/v1/pages/required-page', 18000, 'ready', 'final_consume'],
  ];
  let time = 1000;
  const event = (kind, fields, at = time) => events.push({ kind, observer_pid: piPid, observer_monotonic_ns: ns(at), ...fields });
  const http = (sequence, path, start, end) => source.push({ method: 'GET', path, sequence, started_monotonic_ns: ns(start),
    ended_monotonic_ns: ns(end + 1), closed_monotonic_ns: ns(end + 2), control: 'hold-before-headers',
    phase: 'materialize', terminal: 'finished', status: 200, response_bytes_complete: true });
  for (const [index, [label, operation, path, delay_ms, id, stage]] of specs.entries()) {
    time += 100;
    if (index === 0 || specs[index - 1][4] !== id) {
      if (operation === 'management') {
        event('context-broker.notion-materialization', { event: 'start', request_id: requestId }, time - 2);
        event('manager_transport', { event: 'spawn', child_pid: managerPid }, time - 1);
      } else event('context-broker.notion-sdk', { event: 'start', id, operation }, time - 1);
    }
    const start = time, sequence = source.length + 1; time += delay_ms;
    holds.push({ label, operation, stage, method: 'GET', path, delay_ms, sequence,
      ...(operation === 'management' ? { request_id: requestId, manager_pid: managerPid } : { sdk_id: id }),
      reached_monotonic_ns: ns(start), released_monotonic_ns: ns(time), closed_monotonic_ns: ns(time + 2) });
    http(sequence, path, start, time); time += 3;
    if (specs[index + 1]?.[4] !== id) {
      if (operation === 'management') {
        event('manager_transport', { event: 'close', child_pid: managerPid, code: 0, signal: null });
        // The original public manager completes one readonly scope GET after its child closes.
        time += 1;
        const sequence = source.length + 1;
        deferred.push({ label: 'post-service-sync-root', stage: 'management_pending', operation: 'management', method: 'GET',
          path: '/v1/pages/library', delay_ms: 0, sequence, request_id: requestId, manager_pid: managerPid,
          reached_monotonic_ns: ns(time), released_monotonic_ns: ns(time), closed_monotonic_ns: ns(time + 2) });
        http(sequence, '/v1/pages/library', time, time); time += 3;
        event('context-broker.notion-materialization', { event: 'result', request_id: requestId, status: 'ready' });
      } else {
        if (id === 'missing') event('context-broker.notion-sdk-result', { id, operation,
          value: { status: 'failed', error: { code: 'CURRENT_SCHEMA_REQUIRED' } } });
        if (id === 'ready') event('context-broker.notion-sdk-result', { id, operation, value: { status: 'ready' } });
        if (operation === 'source-members') event('context-broker.notion-sdk-result', { id, operation,
          value: { coverage: 'complete', failures: [] } });
        event('context-broker.notion-sdk', { event: 'end', id, operation, status: id === 'missing' ? 'failed' : 'completed' }, ++time);
      }
    }
  }
  return { facts, piPid, events, source, initial: { branch: [] },
    session: { branch: [{ type: 'message', message: { role: 'user', content: [{ type: 'text', text: prompt }] } }] },
    receipt: { version: 3, kind: 'actual-pi-cold-materialization-budget', status: 'completed', prompt, pi_pid: piPid,
      initial_http_count: 0, sent_monotonic_ns: ns(1000), completed_monotonic_ns: ns(time + 100), holds, deferred_holds: deferred } };
}

test('cold materialization evidence rejects prewarming, short or misattributed delays and a missing service synchronization', () => {
  const original = coldBudgetEvidence(); assertColdMaterializationBudget(original);
  const changes = [
    proof => { proof.receipt.version = 1; },
    proof => { proof.initial.branch.push(...proof.session.branch); },
    proof => { proof.session.branch.unshift({ type: 'message', message: { role: 'user', content: 'Find the Skill first' } }); },
    proof => { proof.source[0].started_monotonic_ns = '0'; },
    proof => { proof.receipt.holds[4].released_monotonic_ns = proof.receipt.holds[4].reached_monotonic_ns; },
    proof => { proof.receipt.holds[4].sdk_id = 'missing'; },
    proof => { proof.source[4].terminal = 'aborted'; },
    proof => { proof.source[0].semantic_write = true; },
    proof => { proof.source[0].semantic_write = null; },
    proof => { proof.source[0].semantic_write = 'false'; },
    proof => { proof.source[0].method = 'POST'; },
    proof => { proof.events.find(row => row.value?.status === 'failed').value.error.code = 'ACCESS_DENIED'; },
    proof => { proof.events.find(row => row.kind === 'context-broker.notion-materialization' && row.event === 'start').observer_monotonic_ns = '59000000000'; },
    proof => { proof.events = proof.events.filter(row => row.id !== 'refreshed'); },
    proof => { proof.receipt.completed_monotonic_ns = '240000000000'; },
    proof => { proof.receipt.completed_monotonic_ns = '841000000000'; },
    proof => { proof.receipt.holds[10].request_id = 'another-request'; },
    proof => { proof.receipt.holds[10].manager_pid = 999; },
    proof => { proof.receipt.holds[10].sdk_id = 'discover'; },
    proof => { proof.receipt.holds[10].operation = 'source-members'; },
    proof => { proof.receipt.holds[10].sequence = proof.receipt.holds[9].sequence; },
    proof => { proof.events.find(row => row.kind === 'context-broker.notion-materialization' && row.event === 'result').request_id = 'another-request'; },
    proof => { proof.events.find(row => row.kind === 'manager_transport' && row.event === 'close').child_pid = 999; },
    proof => { proof.events.find(row => row.kind === 'manager_transport' && row.event === 'close').signal = 'SIGTERM'; },
    proof => { proof.events.find(row => row.kind === 'manager_transport' && row.event === 'close').code = 1; },
    proof => { proof.events = proof.events.filter(row => !(row.kind === 'manager_transport' && row.event === 'close')); },
    proof => { proof.events.find(row => row.kind === 'manager_transport' && row.event === 'spawn').observer_pid = 999; },
    proof => { proof.events.find(row => row.id === 'discover' && row.kind === 'context-broker.notion-sdk-result').value.coverage = 'partial'; },
    proof => { proof.events = proof.events.filter(row => row.id !== 'ready'); },
  ];
  for (const change of changes) {
    const proof = structuredClone(original); change(proof);
    assert.throws(() => assertColdMaterializationBudget(proof));
  }
});

test('cold GET evidence accepts the fixture omitted marker and an explicit readonly marker', () => {
  const original = coldBudgetEvidence();
  assert.ok(original.source.every(row => !Object.hasOwn(row, 'semantic_write')));
  assertColdMaterializationBudget(original);
  for (const row of original.source) row.semantic_write = false;
  assertColdMaterializationBudget(original);
});

test('cold evidence requires manager close before the ready receipt and all held manager HTTP', () => {
  const receiptBeforeClose = coldBudgetEvidence();
  const close = receiptBeforeClose.events.find(row => row.kind === 'manager_transport' && row.event === 'close');
  receiptBeforeClose.events.find(row => row.kind === 'context-broker.notion-materialization' && row.event === 'result')
    .observer_monotonic_ns = String(BigInt(close.observer_monotonic_ns) - 1n);
  assert.throws(() => assertColdMaterializationBudget(receiptBeforeClose), /ready result must follow the actual manager close/);

  const closedBeforeHttp = coldBudgetEvidence();
  const finalHold = closedBeforeHttp.receipt.holds.findLast(row => row.stage === 'management');
  closedBeforeHttp.events.find(row => row.kind === 'manager_transport' && row.event === 'close')
    .observer_monotonic_ns = String(BigInt(finalHold.closed_monotonic_ns) - 1n);
  assert.throws(() => assertColdMaterializationBudget(closedBeforeHttp), /original manager must remain alive through its held HTTP response/);
});

function shiftColdEvidenceFrom(proof, from, millis) {
  const cutoff = BigInt(from), offset = BigInt(millis) * 1000000n;
  for (const row of [...proof.events, ...proof.source, ...proof.receipt.holds, ...proof.receipt.deferred_holds, proof.receipt]) {
    for (const key of Object.keys(row)) {
      if (key.endsWith('monotonic_ns') && BigInt(row[key]) >= cutoff) row[key] = String(BigInt(row[key]) + offset);
    }
  }
}

test('cold evidence bounds real management, initial reads and non-writer finalization independently', () => {
  const managementExpired = coldBudgetEvidence();
  const start = managementExpired.events.find(row => row.kind === 'context-broker.notion-materialization' && row.event === 'start');
  const result = managementExpired.events.find(row => row.kind === 'context-broker.notion-materialization' && row.event === 'result');
  const close = managementExpired.events.find(row => row.kind === 'manager_transport' && row.event === 'close');
  const extra = 600000 - Number(BigInt(result.observer_monotonic_ns) - BigInt(start.observer_monotonic_ns)) / 1e6;
  shiftColdEvidenceFrom(managementExpired, close.observer_monotonic_ns, extra);
  assert.throws(() => assertColdMaterializationBudget(managementExpired), /separate 600s allowance/);

  const initialReadExpired = coldBudgetEvidence();
  const discovery = initialReadExpired.events.find(row => row.id === 'discover' && row.event === 'start');
  const readExtra = 60000 - Number(BigInt(discovery.observer_monotonic_ns) - BigInt(initialReadExpired.receipt.sent_monotonic_ns)) / 1e6;
  shiftColdEvidenceFrom(initialReadExpired, discovery.observer_monotonic_ns, readExtra);
  assert.throws(() => assertColdMaterializationBudget(initialReadExpired), /Initial ordinary reads must remain below 60s/);

  const finalizationExpired = coldBudgetEvidence();
  const ready = finalizationExpired.events.find(row => row.kind === 'context-broker.notion-materialization' && row.event === 'result');
  const consumed = finalizationExpired.events.find(row => row.id === 'ready' && row.event === 'end');
  const finalExtra = 180000 - Number(BigInt(consumed.observer_monotonic_ns) - BigInt(ready.observer_monotonic_ns)) / 1e6;
  shiftColdEvidenceFrom(finalizationExpired, consumed.observer_monotonic_ns, finalExtra);
  assert.throws(() => assertColdMaterializationBudget(finalizationExpired), /Observed finalization must fit its own 180s allowance/);

  const discoveryExpired = coldBudgetEvidence();
  const begun = discoveryExpired.events.find(row => row.id === 'discover' && row.event === 'start');
  const ended = discoveryExpired.events.find(row => row.id === 'discover' && row.event === 'end');
  const discoveryExtra = 180000 - Number(BigInt(ended.observer_monotonic_ns) - BigInt(begun.observer_monotonic_ns)) / 1e6;
  shiftColdEvidenceFrom(discoveryExpired, ended.observer_monotonic_ns, discoveryExtra);
  assert.throws(() => assertColdMaterializationBudget(discoveryExpired), /Observed discovery must fit its own 180s allowance/);
});


test('cold finalization delays belong to the post-ready service synchronization and complete root plus Requires consume', () => {
  const original = coldBudgetEvidence(), observation = assertColdMaterializationBudget(original);
  assert.equal(observation.kind, 'cold-budget-phase-observation');
  assert.equal(observation.discovery_sdk_id, 'discover'); assert.equal(observation.service_sync_sdk_id, 'refreshed');
  assert.equal(observation.consume_sdk_id, 'ready'); assert.equal(observation.manager_pid, 702);
  assert.ok(observation.discovery_ms >= 114000); assert.ok(observation.post_service_sync_ms >= 36000);
  assert.ok(observation.final_consume_ms >= 36000); assert.ok(observation.observed_finalization_ms < 180000);
  assert.ok(observation.observed_non_management_ms > 180000); assert.equal(observation.immediate_management_releases, 1);
  const changes = [
    proof => { proof.receipt.holds.find(row => row.label === 'post-service-sync-root').sdk_id = 'catalog'; },
    proof => { proof.receipt.holds.find(row => row.label === 'final-consume-required').sdk_id = 'missing'; },
    proof => { proof.receipt.holds.find(row => row.label === 'post-service-sync-root').stage = 'management'; },
    proof => { proof.receipt.holds = proof.receipt.holds.filter(row => row.label !== 'final-consume-required'); },
    proof => { proof.events.find(row => row.id === 'refreshed' && row.event === 'start').observer_monotonic_ns =
      proof.events.find(row => row.kind === 'context-broker.notion-materialization' && row.event === 'start').observer_monotonic_ns; },
    proof => { const hold = proof.receipt.holds.find(row => row.label === 'final-consume-required'); hold.released_monotonic_ns = hold.reached_monotonic_ns; },
  ];
  for (const change of changes) {
    const proof = structuredClone(original); change(proof); assert.throws(() => assertColdMaterializationBudget(proof));
  }
});

test('manager completion metadata is released without delay and cannot prove finalization time', () => {
  const original = coldBudgetEvidence(); assertColdMaterializationBudget(original);
  const changes = [
    proof => { proof.receipt.deferred_holds[0].request_id = 'another-request'; },
    proof => { proof.receipt.deferred_holds[0].manager_pid = 999; },
    proof => { proof.receipt.deferred_holds[0].delay_ms = 12000; },
    proof => { proof.receipt.deferred_holds[0].sdk_id = 'refreshed'; },
    proof => { proof.receipt.deferred_holds[0].sequence = proof.receipt.holds[14].sequence; },
    proof => { proof.source.find(row => row.sequence === proof.receipt.deferred_holds[0].sequence).semantic_write = true; },
    proof => { proof.source.find(row => row.sequence === proof.receipt.deferred_holds[0].sequence).method = 'POST'; },
    proof => { const hold = proof.receipt.deferred_holds[0]; const raw = proof.source.find(row => row.sequence === hold.sequence);
      raw.closed_monotonic_ns = hold.closed_monotonic_ns = String(BigInt(proof.events.find(row =>
        row.kind === 'context-broker.notion-materialization' && row.event === 'result').observer_monotonic_ns) + 1n); },
    proof => { proof.receipt.deferred_holds.push(...Array.from({ length: 8 }, () => structuredClone(proof.receipt.deferred_holds[0]))); },
  ];
  for (const change of changes) {
    const proof = structuredClone(original); change(proof); assert.throws(() => assertColdMaterializationBudget(proof));
  }
});
