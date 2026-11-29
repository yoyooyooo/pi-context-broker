import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
import { notionPageId } from '../packages/context-broker/src/native-reference.ts';
import { skillFileRef, pinSkillRef, nativeReferenceSettings } from './skill-ref-fixture.mjs';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import * as candidate from './verify-pi-daily-candidate.mjs';
import { candidatePlan, candidateProjectSettings, candidateSourceConfig, candidateProjectInspection, guardCandidateProject, candidatePayloadBodies, observeCandidateTask, validateCandidateTurn, candidateTransportCoverage, containsProof, inspectCandidatePrintSession, reviewCandidateCliCommand, candidateCliGuard } from './verify-pi-daily-candidate.mjs';

const sha = text => createHash('sha256').update(text).digest('hex');
const body = 'complete source <tag> & "quoted"\nlast line';
const file = { sha256: sha(body), bytes: Buffer.byteLength(body), text: body };

const printSession = () => [
  { type: 'session', id: 'fresh-session', version: 3 },
  { type: 'model_change', id: 'model', parentId: null, provider: 'magpie', modelId: 'group/worker' },
  { type: 'message', id: 'user', parentId: 'model', message: { role: 'user', content: [{ type: 'text', text: 'Read the selected reference.' }] } },
  { type: 'context_edit', id: 'projection', parentId: 'user', targetId: 'user', replacement: { content: 'Original task and complete selected body' } },
  { type: 'message', id: 'call', parentId: 'projection', message: { role: 'assistant', provider: 'magpie', model: 'group/worker', stopReason: 'toolUse', content: [{ type: 'toolCall', id: 'read-1', name: 'read', arguments: { path: 'sr:Rissued-reference' } }] } },
  { type: 'message', id: 'result', parentId: 'call', message: { role: 'toolResult', toolName: 'read', toolCallId: 'read-1', isError: false, content: [{ type: 'text', text: 'Full reference' }], details: { contextBrokerResource: { snapshotId: 'fixed' } } } },
  { type: 'message', id: 'answer', parentId: 'result', message: { role: 'assistant', provider: 'magpie', model: 'group/worker', stopReason: 'stop', content: [{ type: 'text', text: 'The requested facts.' }] } },
];
const jsonl = rows => rows.map(row => JSON.stringify(row)).join('\n') + '\n';
const expectedPrintModel = { provider: 'magpie', model: 'group/worker' };

test('formal print tasks bind worker and reject model substitution before launch', () => {
  const model = candidate.candidatePrintModel({ model: 'magpie/group/worker', thinkingLevel: 'high' });
  assert.deepEqual(model, { provider: 'magpie', model: 'group/worker' });
  assert.deepEqual(inspectCandidatePrintSession(jsonl(printSession()), model).errors, []);
  for (const config of [
    { model: 'magpie/group/flash', thinkingLevel: 'high' },
    { model: 'magpie/group/flash-free', thinkingLevel: 'off' },
    { model: 'magpie/group/worker', thinkingLevel: 'off' },
  ]) assert.throws(() => candidate.candidatePrintModel(config));
});

test('native print inspection binds actual model, tool-call/result IDs and context projections to session lines', () => {
  const source = jsonl(printSession()), inspected = inspectCandidatePrintSession(source, expectedPrintModel);
  assert.equal(inspected.sha256, sha(source)); assert.equal(inspected.lines, 7);
  assert.deepEqual(inspected.userLines, [3]);
  assert.equal(inspected.calls[0].callLine, 5); assert.equal(inspected.calls[0].resultLine, 6);
  assert.deepEqual(inspected.calls[0].proofKinds, ['contextBrokerResource']);
  assert.equal(inspected.projections[0].targetId, 'user'); assert.deepEqual(inspected.errors, []);
});

test('native print inspection does not accept fallback models, orphan results, partial JSONL or branched history', () => {
  const rows = printSession();
  for (const mutate of [
    value => { value[1].modelId = 'group/flash'; },
    value => { value[6].message.model = 'another-model'; },
    value => { value[5].message.toolCallId = 'unrelated'; },
    value => { value[5].message.toolName = 'bash'; },
    value => { value[3].parentId = 'model'; },
    value => { value[3].targetId = 'not-in-session'; },
    value => { value[6].message.stopReason = 'error'; },
    value => { value[6].message.stopReason = 'length'; },
    value => { value[0].parentSession = '/old/session.jsonl'; },
    value => { value.splice(5, 1); value[5].parentId = 'call'; },
  ]) { const changed = structuredClone(rows); mutate(changed); assert.throws(() => inspectCandidatePrintSession(jsonl(changed), expectedPrintModel)); }
  assert.throws(() => inspectCandidatePrintSession(jsonl(rows).trimEnd(), expectedPrintModel));
});

test('owned print continuation requires the frozen submission count and keeps earlier call identities', () => {
  const rows = printSession();
  rows.push({ type: 'message', id: 'followup', parentId: 'answer', message: { role: 'user', content: [{ type: 'text', text: 'Use the same pinned content.' }] } });
  rows.push({ type: 'message', id: 'followup-answer', parentId: 'followup', message: { role: 'assistant', provider: 'magpie', model: 'group/worker', stopReason: 'stop', content: [{ type: 'text', text: 'The original fixed version.' }] } });
  assert.throws(() => inspectCandidatePrintSession(jsonl(rows), expectedPrintModel));
  const review = inspectCandidatePrintSession(jsonl(rows), { ...expectedPrintModel, expectedUserMessages: 2 });
  assert.deepEqual(review.userLines, [3, 8]); assert.equal(review.calls[0].id, 'read-1');
  assert.throws(() => inspectCandidatePrintSession(jsonl(rows), { ...expectedPrintModel, expectedUserMessages: 3 }));
  assert.throws(() => inspectCandidatePrintSession(jsonl(rows), { ...expectedPrintModel, expectedUserMessages: 0 }));
});

test('an explicit retraction of a failed partial model response stays distinct from executed tools', () => {
  const rows = printSession();
  const failed = { ...structuredClone(rows[4]), id: 'partial', parentId: 'projection' };
  failed.message.stopReason = 'error'; failed.message.content[0].id = 'partial-call';
  const retract = { type: 'context_edit', id: 'retract', parentId: 'partial', targetId: 'partial', replacement: null };
  rows[4].parentId = 'retract'; rows.splice(4, 0, failed, retract);
  const review = inspectCandidatePrintSession(jsonl(rows), expectedPrintModel);
  assert.equal(review.calls.length, 1); assert.equal(review.retractedCalls.length, 1);
  assert.equal(review.retractedCalls[0].id, 'partial-call');
  assert.equal(review.retractedCalls[0].retractedLine, 6);
  assert.equal(review.finals[0].stopReason, 'error');
  const noRetraction = structuredClone(rows); noRetraction.splice(5, 1); noRetraction[5].parentId = 'partial';
  assert.throws(() => inspectCandidatePrintSession(jsonl(noRetraction), expectedPrintModel));
});

test('candidate package override changes only the reviewed local package slot', () => {
  assert.deepEqual(candidateProjectSettings('/old/broker', '/candidate/broker'), { packages: [{ source: '/old/broker', extensions: [] }, '/candidate/broker'] });
  assert.throws(() => candidateProjectSettings('/old/broker', '/old/broker'));
  assert.throws(() => candidateProjectSettings('npm:broker', '/candidate/broker'));
});

test('candidate source preserves local discovery and refuses ambiguous daily source changes', () => {
  const original = { skillRoots: ['/real/skills'], ruleRoots: ['/real/rules'], discoveryCatalogs: ['/real/catalog.yaml'], sources: [{ id: 'local', type: 'filesystem', roots: ['/real/other'] }, { id: 'notion', type: 'notion', library: 'old' }] };
  const input = { sourceId: 'notion', library: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' };
  const candidate = candidateSourceConfig(original, input);
  assert.deepEqual(candidate.skillRoots, original.skillRoots); assert.deepEqual(candidate.sources[0], original.sources[0]);
  assert.equal(original.sources[1].library, 'old'); assert.equal(candidate.sources[1].library, input.library);
  assert.equal(candidateSourceConfig(original, { ...input, noNotion: true }).sources[1].enabled, false);
  assert.throws(() => candidateSourceConfig({ ...original, ruleRoots: ['./relative'] }, input));
  assert.throws(() => candidateSourceConfig({ ...original, sources: [...original.sources, { id: 'extra', type: 'notion' }] }, input));
  assert.throws(() => candidateSourceConfig({ ...original, sources: [{ ...original.sources[1], command: ['fake'] }] }, input));
});

const publicCli = { mode: 'original-create-recovery', operationId: 'original-operation', entry: { path: '/frozen/ntn-skills.js' }, library: '76ecd927-8be5-5526-b4d7-18906713e206', target: 'original-page',
  originalPlan: { path: '/evidence/original-plan.json' }, ownerRef: 'skill://original-owner?library=76ecd927-8be5-5526-b4d7-18906713e206', outputRoot: '/evidence/agent-output',
  inputFiles: ['/evidence/original-plan.json', '/evidence/original-error.json'] };
const cliCommand = 'node /frozen/ntn-skills.js';
const reviewCommand = cliCommand + ' ctl library create recovery review /evidence/original-plan.json --library 76ecd927-8be5-5526-b4d7-18906713e206 --target original-page --output /evidence/agent-output/review.json';

test('public CLI task permits help and only the bound original recovery and strict reads', () => {
  assert.equal(reviewCandidateCliCommand(cliCommand + ' --help', publicCli).kind, 'help');
  assert.equal(reviewCandidateCliCommand(cliCommand + ' ctl library create recovery apply --help', publicCli).kind, 'help');
  assert.equal(reviewCandidateCliCommand(cliCommand + ' schema ctl operation show', publicCli).kind, 'schema');
  assert.equal(reviewCandidateCliCommand(cliCommand + ' ctl operation show original-operation', publicCli).kind, 'operation-show');
  assert.equal(reviewCandidateCliCommand(reviewCommand, publicCli).kind, 'review');
  assert.equal(reviewCandidateCliCommand(reviewCommand.replace(' /evidence/original-plan.json', '') + ' /evidence/original-plan.json', publicCli).kind, 'review');
  const apply = cliCommand + ' ctl library create recovery apply /evidence/original-plan.json --library 76ecd927-8be5-5526-b4d7-18906713e206 --review /evidence/agent-output/review.json --review-id create-restore-' + 'a'.repeat(64);
  assert.equal(reviewCandidateCliCommand(apply + ' --dry-run', publicCli).dryRun, true);
  assert.equal(reviewCandidateCliCommand(apply, publicCli).dryRun, false);
  assert.equal(reviewCandidateCliCommand(cliCommand + ' ctl library create recovery reconcile --library 76ecd927-8be5-5526-b4d7-18906713e206 --target original-page /evidence/original-plan.json', publicCli).kind, 'reconcile');
  assert.equal(reviewCandidateCliCommand(reviewCommand + ' --max-requests 100 --duration-ms 60000', publicCli).kind, 'review');
  const fixed = skillFileRef(publicCli.ownerRef, 'references/policy.md', 's_' + 'a'.repeat(64));
  const main = skillFileRef(publicCli.ownerRef, 'SKILL.md', 's_' + 'a'.repeat(64));
  const read = cliCommand + " read '" + fixed + "' --library 76ecd927-8be5-5526-b4d7-18906713e206 --read-only --json --metrics";
  assert.equal(reviewCandidateCliCommand(read, publicCli).kind, 'read');
  assert.equal(reviewCandidateCliCommand(read, publicCli).argv[3], fixed);
  assert.equal(reviewCandidateCliCommand(cliCommand + ' read --json --metrics --read-only --library 76ecd927-8be5-5526-b4d7-18906713e206 --path references/policy.md original-page', publicCli).kind, 'read');
  assert.equal(reviewCandidateCliCommand(cliCommand + " read references/policy.md --from '" + main + "' --library 76ecd927-8be5-5526-b4d7-18906713e206 --read-only --json --metrics", publicCli).kind, 'read');
  assert.equal(reviewCandidateCliCommand(cliCommand + " files '" + main + "' --library 76ecd927-8be5-5526-b4d7-18906713e206 --metrics", publicCli).kind, 'files');
});

test('public CLI scope rejects shell composition, replacement plans, owners and unbounded output', () => {
  for (const command of [
    reviewCommand + '; node other.js', reviewCommand + '\nnode other.js', reviewCommand + ' | cat',
    'python private-store.py', reviewCommand.replace('/frozen/ntn-skills.js', '/other/cli.js'),
    reviewCommand.replace('create recovery review /evidence/original-plan.json', 'create /replacement'),
    reviewCommand.replace('/evidence/original-plan.json', '/evidence/replacement-plan.json'),
    reviewCommand.replace('--library 76ecd927-8be5-5526-b4d7-18906713e206', '--library 8b308dab-2daf-5330-922f-812244ff16f9'),
    reviewCommand.replace('--target original-page', '--target replacement-page'),
    reviewCommand.replace('/evidence/agent-output/review.json', '/evidence/original-plan.json'),
    reviewCommand.replace('/evidence/agent-output/review.json', '/evidence/agent-output/../outside.json'),
    cliCommand + ' --help > /tmp/overwrite', cliCommand + ' --help$(id)',
    cliCommand + ' ctl operation show another-operation', cliCommand + ' ctl operation resume original-operation',
    reviewCommand + ' --json --metrics', reviewCommand + ' --dry-run', reviewCommand + ' --max-requests 2001',
    cliCommand + ' ctl library create recovery apply /evidence/original-plan.json --library 76ecd927-8be5-5526-b4d7-18906713e206',
    cliCommand + ' ctl library create recovery reconcile /evidence/original-plan.json --library 76ecd927-8be5-5526-b4d7-18906713e206 --target original-page --output /evidence/agent-output/unsupported.json',
    cliCommand + ' read original-page --library 76ecd927-8be5-5526-b4d7-18906713e206 --json --metrics',
    cliCommand + ' read another-page --library 76ecd927-8be5-5526-b4d7-18906713e206 --read-only --json --metrics',
    cliCommand + " read references/policy.md --from skill://another-owner/SKILL.md --library 76ecd927-8be5-5526-b4d7-18906713e206 --read-only --json --metrics",
    cliCommand + ' read original-page --path ../outside --library 76ecd927-8be5-5526-b4d7-18906713e206 --read-only --json --metrics',
    cliCommand + ' files original-page --library 76ecd927-8be5-5526-b4d7-18906713e206 --metrics',
    cliCommand + " files 'skill://another-owner/SKILL.md?snapshot=s_" + 'a'.repeat(64) + "' --library 76ecd927-8be5-5526-b4d7-18906713e206 --metrics",
  ]) assert.throws(() => reviewCandidateCliCommand(command, publicCli), command);
});

test('public author update permits one exact Description and rejects every extra mutation', () => {
  const policy = { ...publicCli, mode: 'owned-description-update', description: 'Verified shared author workflow.' };
  const command = cliCommand + ' update original-page --library 76ecd927-8be5-5526-b4d7-18906713e206 --description "Verified shared author workflow."';
  assert.equal(reviewCandidateCliCommand(command + ' --dry-run', policy).dryRun, true);
  assert.equal(reviewCandidateCliCommand(command, policy).kind, 'update');
  assert.equal(reviewCandidateCliCommand(command.replace(' original-page', '') + ' original-page', policy).kind, 'update');
  assert.equal(reviewCandidateCliCommand(cliCommand + ' schema update', policy).kind, 'schema');
  assert.equal(reviewCandidateCliCommand(cliCommand + ' read original-page --library 76ecd927-8be5-5526-b4d7-18906713e206 --json --metrics --read-only', policy).kind, 'read');
  for (const value of [command.replace('original-page', 'another-page'), command.replace('Verified shared', 'Unreviewed'),
    command.replace('76ecd927-8be5-5526-b4d7-18906713e206', '8b308dab-2daf-5330-922f-812244ff16f9'), command + ' --enabled true', command + ' --default-context', command + ' --clear-requires',
    command + ' --name replacement', command + ' --json --metrics', command + '; node private.js', reviewCommand,
    cliCommand + ' ctl operation show original-operation']) assert.throws(() => reviewCandidateCliCommand(value, policy), value);
  assert.throws(() => reviewCandidateCliCommand(command, publicCli));
});

test('public CLI guard blocks before execution and confines native file reads to disclosed artifacts', () => {
  const handlers = new Map(), records = [];
  candidateCliGuard({ on(name, fn) { handlers.set(name, fn); } }, { fs: { openSync: () => 1, writeSync: (_fd, text) => records.push(JSON.parse(text)), closeSync() {} },
    output: '/evidence/guard.jsonl', policy: publicCli, review: reviewCandidateCliCommand });
  assert.equal(handlers.get('tool_call')({ toolName: 'bash', toolCallId: 'help', input: { command: cliCommand + ' --help' } }), undefined);
  assert.equal(handlers.get('tool_call')({ toolName: 'bash', toolCallId: 'private', input: { command: 'python store.py' } }).block, true);
  assert.equal(handlers.get('tool_call')({ toolName: 'read', toolCallId: 'plan', input: { path: publicCli.originalPlan.path } }), undefined);
  assert.equal(handlers.get('tool_call')({ toolName: 'read', toolCallId: 'outside', input: { path: '/unrelated/secret' } }).block, true);
  handlers.get('session_shutdown')({});
  assert.deepEqual(records.map(record => record.allowed ?? record.complete), [true, false, true, false, true]);
});

test('public CLI guard admits only the exact host spill from an approved Bash result', () => {
  const handlers = new Map(), records = [], spill = '/tmp/pi-bash-cbd1aed4d1a765d7.log';
  candidateCliGuard({ on(name, fn) { handlers.set(name, fn); } }, { fs: { openSync: () => 1, writeSync: (_fd, text) => records.push(JSON.parse(text)), closeSync() {} },
    output: '/evidence/guard.jsonl', policy: publicCli, review: reviewCandidateCliCommand });
  const read = path => handlers.get('tool_call')({ toolName: 'read', toolCallId: 'read-' + records.length, input: { path } });
  const result = { toolName: 'bash', toolCallId: 'approved', details: { fullOutputPath: spill, truncation: { truncated: true } } };
  assert.equal(read(spill).block, true);
  handlers.get('tool_result')(result); assert.equal(read(spill).block, true, 'An unmatched result cannot authorize a filesystem read');
  assert.equal(handlers.get('tool_call')({ toolName: 'bash', toolCallId: 'approved', input: { command: reviewCommand } }), undefined);
  handlers.get('tool_result')({ ...result, details: { ...result.details, fullOutputPath: '/unrelated/secret' } });
  assert.equal(read('/unrelated/secret').block, true);
  handlers.get('tool_result')({ ...result, details: { fullOutputPath: spill } }); assert.equal(read(spill).block, true);
  const before = structuredClone(result); assert.equal(handlers.get('tool_result')(result), undefined); assert.deepEqual(result, before);
  assert.equal(read(spill), undefined);
  assert.equal(read('/tmp/pi-bash-0000000000000000.log').block, true);
  assert.deepEqual(records.filter(row => row.phase === 'public-cli-output'), [
    { phase: 'public-cli-output', sourceToolCallId: 'approved', artifactPath: spill, allowed: true },
  ]);
});

const maintenanceCli = { ...publicCli, mode: 'owned-maintenance-readonly', sourceId: 'notion', nodeExecutable: '/frozen/node',
  builtinFiles: ['/frozen/builtin-skills/ntn-skills-maintain/SKILL.md', '/frozen/builtin-skills/ntn-skills-maintain/references/operations.md'] };

for (const policy of [maintenanceCli, publicCli, { ...publicCli, mode: 'owned-description-update', description: 'Authorized description' }]) {
  test('generated public CLI guard normalizes only the owned Library selector: ' + policy.mode, async () => {
    const directory = await mkdtemp(join(tmpdir(), 'candidate-cli-library-'));
    const extension = join(directory, 'guard.mjs'), output = join(directory, 'guard.jsonl');
    await writeFile(extension, candidate.candidateCliGuardSource({
      referenceParser: fileURLToPath(new URL('../packages/context-broker/src/native-reference.ts', import.meta.url)), output, policy,
    }), { flag: 'wx' });
    const handlers = new Map(), loaded = await import(pathToFileURL(extension).href);
    loaded.default({ on(name, handler) { handlers.set(name, handler); } });
    let calls = 0;
    const call = command => {
      const event = { toolName: 'bash', toolCallId: 'selector-' + ++calls, input: { command } };
      return { event, result: handlers.get('tool_call')(event) };
    };
    const compact = policy.library.replaceAll('-', ''), foreign = '8b308dab-2daf-5330-922f-812244ff16f9';
    const selectors = [policy.library, compact, policy.library.toUpperCase(),
      'https://www.notion.so/' + compact,
      'https://app.notion.com/p/team/Library-' + compact + '?v=' + foreign.replaceAll('-', ''),
      'https://team.notion.site/Library-' + policy.library.toUpperCase() + '/?source=copy_link#block'];
    const denied = [foreign, '33333333-3333-4333-8333-333333333333', 'library-' + compact, 'owned-alias',
      'https://www.notion.so/' + foreign.replaceAll('-', ''), 'https://evil.example/' + compact,
      'https://notion.so.evil.example/' + compact, 'https://notion.so/?p=' + compact];
    const commands = selector => {
      const selected = '--library ' + JSON.stringify(selector);
      const common = ['read original-page ' + selected + ' --read-only --json',
        "files '" + pinSkillRef(policy.ownerRef, 's_' + 'a'.repeat(64)) + "' " + selected];
      if (policy.mode === 'owned-maintenance-readonly') return [...common,
        'ctl library init ' + selected, 'ctl library inspect ' + selected, 'ctl library sources list ' + selected,
        'list ' + selected + ' --json', 'ctl audit run ' + selected + ' --target original-page',
        'ctl operation show original-operation ' + selected + ' --target original-page'];
      if (policy.mode === 'owned-description-update') return [...common,
        'update original-page ' + selected + ' --description "Authorized description"'];
      return [...common,
        'ctl library create recovery review /evidence/original-plan.json ' + selected + ' --target original-page --output /evidence/agent-output/review.json',
        'ctl library create recovery apply /evidence/original-plan.json ' + selected + ' --review /evidence/agent-output/review.json --review-id create-restore-' + 'a'.repeat(64) + ' --dry-run',
        'ctl library create recovery reconcile /evidence/original-plan.json ' + selected + ' --target original-page'];
    };
    try {
      for (const selector of selectors) for (const suffix of commands(selector)) {
        const command = cliCommand + ' ' + suffix;
        assert.equal(call(command).result, undefined, command);
        const inspected = reviewCandidateCliCommand(command, policy);
        assert.equal(inspected.argv[inspected.argv.indexOf('--library') + 1], selector, 'Preserve the original public argv');
      }
      for (const selector of denied) for (const suffix of commands(selector)) {
        const command = cliCommand + ' ' + suffix;
        assert.throws(() => reviewCandidateCliCommand(command, policy), command);
        assert.equal(call(command).result?.block, true, command);
      }
      const owned = JSON.stringify(selectors[3]);
      const blocked = policy.mode === 'owned-maintenance-readonly' ? [
        'ctl library inspect ' + owned, 'ctl library inspect --database ' + owned, 'ctl library inspect --entry ' + owned,
        'ctl library inspect --library ' + owned + ' extra', 'ctl library inspect --library ' + owned + ' --offline',
        'ctl library inspect --library ' + owned + ' --library ' + owned,
        'ctl library init --library ' + owned + ' --parent another-page',
        'ctl audit run --library ' + owned + ' --target another-page',
      ] : policy.mode === 'owned-description-update' ? [
        'update another-page --library ' + owned + ' --description "Authorized description"',
        'update original-page --library ' + owned + ' --description "Unauthorized description"',
      ] : [
        'ctl library create recovery review /evidence/other-plan.json --library ' + owned + ' --target original-page --output /evidence/agent-output/review.json',
        'ctl library create recovery review /evidence/original-plan.json --library ' + owned + ' --target another-page --output /evidence/agent-output/review.json',
      ];
      for (const suffix of blocked) assert.equal(call(cliCommand + ' ' + suffix).result?.block, true, suffix);
      if (policy.mode === 'owned-maintenance-readonly') {
        const started = call(auditCommand); assert.equal(started.result, undefined);
        const report = { ...auditReportFixture(), execution: 'paused',
          next: { read_only: true, argv: ['ntn-skills', 'ctl', 'audit', 'resume', auditRunId] } };
        const complete = event => handlers.get('tool_result')({ toolName: 'bash', toolCallId: event.toolCallId,
          content: [{ type: 'text', text: JSON.stringify(report) }] });
        complete(started.event);
        for (const selector of [...selectors, ...denied]) {
          const resumed = call(cliCommand + ' ctl audit resume ' + auditRunId + ' --library ' + JSON.stringify(selector));
          if (selectors.includes(selector)) { assert.equal(resumed.result, undefined); complete(resumed.event); }
          else assert.equal(resumed.result?.block, true);
        }
      }
    } finally { handlers.get('session_shutdown')({}); }
    const rows = (await readFile(output, 'utf8')).trimEnd().split('\n').map(JSON.parse);
    assert.equal(rows.filter(row => row.phase === undefined && row.toolCallId).length, calls);
    assert.equal(rows.at(-1).complete, true, 'The emitted guard must load every runtime dependency');
  });
}

const maintenanceBranch = () => {
  const identity = { source: 'notion', id: publicCli.ownerRef, ref: publicCli.ownerRef,
    locator: { type: 'shared_skill', page_id: 'original-page', library_id: '76ecd927-8be5-5526-b4d7-18906713e206', database_id: '33333333-3333-4333-8333-333333333333' } };
  return [
    { type: 'custom', customType: 'context-broker-short-ref', data: { version: 1, ref: 'sr:C' + 'A'.repeat(22), target: { kind: 'candidate', identity } } },
    { type: 'custom', customType: 'context-broker-short-ref', data: { version: 1, ref: 'sr:S' + 'A'.repeat(22), target: { kind: 'selected', identity,
      snapshot_id: 's_' + 'a'.repeat(64), ref: skillFileRef(publicCli.ownerRef, 'SKILL.md', 's_' + 'a'.repeat(64)) } } },
    { type: 'custom', customType: 'context-broker-short-ref', data: { version: 1, ref: 'sr:R' + 'A'.repeat(22), target: { kind: 'resource',
      owner: 'sr:S' + 'A'.repeat(22), ref: skillFileRef(publicCli.ownerRef, 'references/one.md', 's_' + 'a'.repeat(64)) } } },
  ];
};

test('read-only maintenance uses the scoped public audit, original operation and authoring read', () => {
  for (const command of [
    cliCommand + ' --help', cliCommand + ' schema ctl audit run',
    cliCommand + ' ctl audit run --library 76ecd927-8be5-5526-b4d7-18906713e206 --target original-page --depth history --max-requests 80 --duration-ms 60000 --max-bytes 8388608',
    cliCommand + ' ctl operation show original-operation --target original-page --library 76ecd927-8be5-5526-b4d7-18906713e206',
    cliCommand + ' ctl operation reconcile original-operation --library 76ecd927-8be5-5526-b4d7-18906713e206 --target original-page',
    cliCommand + ' read original-page --library 76ecd927-8be5-5526-b4d7-18906713e206 --authoring --read-only --json --metrics',
    cliCommand + " read '" + skillFileRef(publicCli.ownerRef, 'references/one.md', 's_' + 'a'.repeat(64)) + "' --library 76ecd927-8be5-5526-b4d7-18906713e206 --read-only --json --metrics",
  ]) assert.ok(reviewCandidateCliCommand(command, maintenanceCli).kind, command);
  assert.equal(reviewCandidateCliCommand('/frozen/node /frozen/ntn-skills.js --help', maintenanceCli).kind, 'help');
  assert.throws(() => reviewCandidateCliCommand('/other/node /frozen/ntn-skills.js --help', maintenanceCli));
  assert.throws(() => reviewCandidateCliCommand('/frozen/node /frozen/ntn-skills.js --help', publicCli));
});

test('read-only maintenance rejects another owner, library, operation, mutations and unscoped audits', () => {
  for (const command of [
    cliCommand + ' ctl audit run --library 8b308dab-2daf-5330-922f-812244ff16f9 --target original-page',
    cliCommand + ' ctl audit run --library 76ecd927-8be5-5526-b4d7-18906713e206 --target another-page',
    cliCommand + ' ctl audit run --library 76ecd927-8be5-5526-b4d7-18906713e206 --all',
    cliCommand + ' ctl audit run --library 76ecd927-8be5-5526-b4d7-18906713e206 --target original-page --max-requests 501',
    cliCommand + ' ctl operation show another-operation --target original-page --library 76ecd927-8be5-5526-b4d7-18906713e206',
    cliCommand + ' ctl operation reconcile original-operation --target another-page --library 76ecd927-8be5-5526-b4d7-18906713e206',
    cliCommand + ' ctl operation resume original-operation --target original-page --library 76ecd927-8be5-5526-b4d7-18906713e206',
    cliCommand + ' read original-page --library 76ecd927-8be5-5526-b4d7-18906713e206 --authoring --json --metrics',
    cliCommand + ' read another-page --library 76ecd927-8be5-5526-b4d7-18906713e206 --read-only --json --metrics',
    cliCommand + ' update original-page --library 76ecd927-8be5-5526-b4d7-18906713e206 --enabled true',
    cliCommand + ' adopt original-page --library 76ecd927-8be5-5526-b4d7-18906713e206',
    cliCommand + ' apply original-page --library 76ecd927-8be5-5526-b4d7-18906713e206 --input /tmp/tree',
    cliCommand + ' --help; node /private/store.js',
  ]) assert.throws(() => reviewCandidateCliCommand(command, maintenanceCli), command);
});

test('maintenance packaged Skills discovery admits the public interface and only its protected files', () => {
  for (const suffix of ['skills', 'skills --json', 'skills list', 'skills list --json',
    'skills get ntn-skills-maintain', 'skills get ntn-skills-maintain --json',
    'skills get ntn-skills-maintain --full', 'skills get ntn-skills-maintain --full --json',
    'skills get ntn-skills-maintain --path SKILL.md',
    'skills get --path references/operations.md ntn-skills-maintain --json',
    'skills path ntn-skills-maintain', 'skills path --json ntn-skills-maintain']) {
    assert.ok(reviewCandidateCliCommand(cliCommand + ' ' + suffix, maintenanceCli).kind.startsWith('skills-'));
    assert.throws(() => reviewCandidateCliCommand(cliCommand + ' ' + suffix, publicCli));
  }
  for (const suffix of [
    'skills list --agent-dir /another/root', 'skills list --json --json',
    'skills list ntn-skills-maintain', 'skills list --full',
    'skills get ntn-skills', 'skills get ntn-skills-sync', 'skills get --all',
    'skills get ntn-skills-maintain ntn-skills-sync', 'skills get notion/ntn-skills-maintain',
    'skills get ntn-skills-maintain --path ../SKILL.md',
    'skills get ntn-skills-maintain --path /etc/passwd',
    'skills get ntn-skills-maintain --path references/other.md',
    'skills get ntn-skills-maintain --path SKILL.md --path SKILL.md',
    'skills get ntn-skills-maintain --path SKILL.md --full',
    'skills get ntn-skills-maintain --full --full',
    'skills get ntn-skills-maintain --json --json',
    'skills get ntn-skills-maintain --agent-dir /another/root',
    'skills get ntn-skills-maintain --path', 'skills get',
    'skills path', 'skills path ntn-skills-sync', 'skills path ntn-skills-maintain --full',
    'skills path ntn-skills-maintain --path SKILL.md',
    'skills install ntn-skills-maintain', 'skills status ntn-skills-maintain',
    'ctl builtin list', 'ctl builtin read notion/ntn-skills-maintain',
    'ctl builtin install notion/ntn-skills-maintain', 'ctl builtin status notion/ntn-skills-maintain',
  ]) assert.throws(() => reviewCandidateCliCommand(cliCommand + ' ' + suffix, maintenanceCli), suffix);
});

test('an onboarding inspection reads the setup reference and validates only its existing library', () => {
  for (const suffix of [
    'skills get ntn-skills-maintain --path references/setup.md',
    'ctl library init --library 76ecd927-8be5-5526-b4d7-18906713e206',
    'ctl library inspect --library 76ecd927-8be5-5526-b4d7-18906713e206',
    'ctl library sources list --library 76ecd927-8be5-5526-b4d7-18906713e206',
    'list --library 76ecd927-8be5-5526-b4d7-18906713e206 --refresh --json',
    'list --library 76ecd927-8be5-5526-b4d7-18906713e206 --query original --limit 10 --json',
  ]) assert.ok(reviewCandidateCliCommand(cliCommand + ' ' + suffix, maintenanceCli).kind, suffix);
  for (const suffix of [
    'ctl library init --parent owned-page', 'ctl library init --library 8b308dab-2daf-5330-922f-812244ff16f9',
    'ctl library init --library 76ecd927-8be5-5526-b4d7-18906713e206 --parent owned-page',
    'ctl library sources init --library 76ecd927-8be5-5526-b4d7-18906713e206',
    'ctl library sources list --library 8b308dab-2daf-5330-922f-812244ff16f9',
    'ctl library inspect --library 8b308dab-2daf-5330-922f-812244ff16f9',
    'ctl library inspect 76ecd927-8be5-5526-b4d7-18906713e206',
    'ctl library inspect --entry 76ecd927-8be5-5526-b4d7-18906713e206',
    'ctl library inspect --database 76ecd927-8be5-5526-b4d7-18906713e206',
    'ctl library inspect --library 76ecd927-8be5-5526-b4d7-18906713e206 --offline', 'list --json',
    'list --library 8b308dab-2daf-5330-922f-812244ff16f9 --json', 'list --library 76ecd927-8be5-5526-b4d7-18906713e206 --limit 1000 --json',
    'ctl library register skills --library 76ecd927-8be5-5526-b4d7-18906713e206',
  ]) assert.throws(() => reviewCandidateCliCommand(cliCommand + ' ' + suffix, maintenanceCli), suffix);
});

test('read-only onboarding uses public JSON without turning optional metrics into an authorization rule', () => {
  const command = cliCommand + ' read original-page --library 76ecd927-8be5-5526-b4d7-18906713e206 --read-only --json';
  for (const policy of [maintenanceCli, publicCli]) {
    assert.equal(reviewCandidateCliCommand(command, policy).kind, 'read');
    assert.equal(reviewCandidateCliCommand(command + ' --metrics', policy).kind, 'read');
    const files = cliCommand + " files '" + pinSkillRef(policy.ownerRef, 's_' + 'a'.repeat(64)) + "' --library 76ecd927-8be5-5526-b4d7-18906713e206";
    assert.equal(reviewCandidateCliCommand(files, policy).kind, 'files');
    assert.equal(reviewCandidateCliCommand(files + ' --metrics', policy).kind, 'files');
  }
  assert.throws(() => reviewCandidateCliCommand(command.replace(' --read-only', ''), maintenanceCli));
  assert.throws(() => reviewCandidateCliCommand(command.replace(' --json', ''), maintenanceCli));
  assert.throws(() => reviewCandidateCliCommand(command.replace('original-page', 'other-page'), maintenanceCli));
});

const auditRunId = 'audit-33a07e13-071b-4071-a6b4-d76c92834a5a';
const auditCommand = cliCommand + ' ctl audit run --library 76ecd927-8be5-5526-b4d7-18906713e206 --target original-page --depth history';
const auditReportFixture = () => ({ ok: true, report_version: 1, rules_version: 'resource-audit-v3', run_id: auditRunId,
  library_id: '76ecd927-8be5-5526-b4d7-18906713e206', selector: { kind: 'skill', page_id: 'original-page' }, inspection_scope: 'reachable_target',
  execution: 'completed', coverage: 'partial', severity: { error: 0, warning: 1, info: 0 }, remote_writes: 0,
  next: { state: 'inspect_retained_report', argv: ['ntn-skills', 'ctl', 'audit', 'report', auditRunId], read_only: true } });
const auditGuard = () => {
  const handlers = new Map(), records = [], files = new Map(), reads = [];
  const guard = new Function('return (' + candidateCliGuard.toString() + ')')();
  guard({ on(name, fn) { handlers.set(name, fn); } }, { fs: { openSync: () => 1,
    writeSync: (_fd, value) => records.push(JSON.parse(value)), closeSync() {},
    readFileSync(path) { reads.push(path); if (!files.has(path)) throw new Error('missing original'); return files.get(path); } },
  output: '/evidence/guard.jsonl', policy: maintenanceCli, sha,
  review: new Function('parseNativeReference', 'notionPageId', 'return (' + reviewCandidateCliCommand.toString() + ')')(nativeReferenceSettings.parseNativeReference, notionPageId),
  auditReportBinding: new Function('return (' + candidate.candidateAuditReportBinding.toString() + ')')() });
  return { handlers, records, files, reads,
    call(command, id) { return handlers.get('tool_call')({ toolName: 'bash', toolCallId: id, input: { command } }); } };
};

test('an actual warning exit 4 report binds through its registered complete spill before the next command', () => {
  const value = auditGuard(), spill = '/tmp/pi-bash-' + '1'.repeat(16) + '.log', raw = JSON.stringify(auditReportFixture()) + '\n';
  value.files.set(spill, raw);
  assert.equal(value.call(auditCommand, 'audit-1'), undefined);
  const event = { toolName: 'bash', toolCallId: 'audit-1', isError: true,
    content: [{ type: 'text', text: 'truncated report tail\n\nCommand exited with code 4' }],
    details: { truncation: { truncated: true }, fullOutputPath: spill } };
  value.handlers.get('tool_result')(event);
  assert.deepEqual(value.reads, [spill]);
  const binding = value.records.find(row => row.phase === 'public-cli-audit-report');
  assert.equal(binding.runId, auditRunId); assert.equal(binding.sourceToolCallId, 'audit-1');
  assert.equal(binding.reportSha256, sha(raw)); assert.equal(binding.reportBytes, Buffer.byteLength(raw));
  assert.equal(binding.resultSha256, sha(JSON.stringify(event.content)));
  assert.equal(value.call(cliCommand + ' ctl audit report ' + auditRunId, 'report-1'), undefined);
  const native = { calls: [{ id: 'audit-1', name: 'bash', arguments: { command: auditCommand }, callLine: 3, resultLine: 4,
    resultSha256: sha(JSON.stringify(event.content)) }] };
  const session = jsonl([{ type: 'message', message: { role: 'toolResult', ...event } }]);
  const inspect = (history = session, rows = value.records) => candidate.inspectCandidateAuditReportBindings(maintenanceCli, native, history, rows, file => value.files.get(file));
  assert.deepEqual(inspect(), [binding]);
  assert.throws(() => inspect(session.replace('truncated report tail', 'changed original result')));
  assert.throws(() => inspect(session, value.records.map(row => row === binding ? { ...row, reportSha256: '0'.repeat(64) } : row)));
  value.files.set(spill, JSON.stringify({ ...auditReportFixture(), selector: { kind: 'skill', page_id: 'another-page' } }));
  assert.throws(() => inspect());
});

test('reports cannot be preseeded or escape the actual session audit and no report flags are admitted', () => {
  const value = auditGuard(), command = cliCommand + ' ctl audit report ' + auditRunId;
  assert.equal(value.call(command, 'before-audit').block, true);
  assert.throws(() => reviewCandidateCliCommand(command, { ...maintenanceCli, observedAuditRunIds: [auditRunId] }));
  assert.throws(() => reviewCandidateCliCommand(command, publicCli, [auditRunId]));
  assert.equal(value.call(cliCommand + ' --help', 'not-an-audit'), undefined);
  value.handlers.get('tool_result')({ toolName: 'bash', toolCallId: 'not-an-audit', isError: false,
    content: [{ type: 'text', text: JSON.stringify(auditReportFixture()) }] });
  assert.equal(value.call(command, 'unrelated-command-result').block, true);
  assert.equal(value.call(auditCommand, 'audit-1'), undefined);
  value.handlers.get('tool_result')({ toolName: 'bash', toolCallId: 'audit-1', isError: true,
    content: [{ type: 'text', text: JSON.stringify(auditReportFixture()) + '\n\nCommand exited with code 4' }] });
  assert.equal(value.call(command, 'bound-report'), undefined);
  assert.deepEqual(value.reads, []);
  for (const suffix of [' --library 76ecd927-8be5-5526-b4d7-18906713e206', ' --output /owned/report.json', ' --json', ' extra'])
    assert.equal(value.call(command + suffix, 'flag-' + suffix).block, true);
  assert.equal(value.call(cliCommand + ' ctl audit report audit-00000000-0000-0000-0000-000000000000', 'foreign-run').block, true);
  assert.equal(value.call(cliCommand + ' ctl audit resume ' + auditRunId, 'resume').block, true);
});

test('incomplete, unregistered, foreign or mutating audit evidence never grants report access', () => {
  const spill = '/tmp/pi-bash-' + '2'.repeat(16) + '.log';
  assert.equal(candidate.candidateAuditReportBinding({ toolName: 'bash', toolCallId: 'audit-1', isError: false,
    content: [{ type: 'text', text: JSON.stringify(auditReportFixture()) }] }, maintenanceCli,
  { registeredPath: spill, readFile() { throw new Error('Must not read an unrelated spill'); }, sha }), undefined);
  for (const mutate of [
    report => { report.ok = false; }, report => { report.execution = 'paused'; }, report => { report.remote_writes = 1; },
    report => { report.library_id = '8b308dab-2daf-5330-922f-812244ff16f9'; }, report => { report.selector.page_id = 'another-page'; },
    report => { report.selector.kind = 'all'; }, report => { report.next.read_only = false; },
    report => { report.next.argv.push('--output', '/owned/file'); }, report => { delete report.run_id; },
  ]) {
    const value = auditGuard(), report = auditReportFixture(); mutate(report);
    value.files.set(spill, JSON.stringify(report)); value.call(auditCommand, 'audit-1');
    value.handlers.get('tool_result')({ toolName: 'bash', toolCallId: 'audit-1', isError: true,
      content: [{ type: 'text', text: 'truncated' }], details: { truncation: { truncated: true }, fullOutputPath: spill } });
    assert.equal(value.call(cliCommand + ' ctl audit report ' + auditRunId, 'report-1').block, true);
  }
  for (const missing of [true, false]) {
    const value = auditGuard(); value.call(auditCommand, 'audit-1');
    if (!missing) value.files.set(spill, '{"ok":true,"run_id":"' + auditRunId);
    value.handlers.get('tool_result')({ toolName: 'bash', toolCallId: 'audit-1', isError: true,
      content: [{ type: 'text', text: JSON.stringify(auditReportFixture()) }],
      details: { truncation: { truncated: true }, fullOutputPath: missing ? '/unregistered/private-report' : spill } });
    assert.equal(value.call(cliCommand + ' ctl audit report ' + auditRunId, 'report-1').block, true);
    if (missing) assert.deepEqual(value.reads, []);
  }
});

test('maintenance guard admits builtin discovery, exact CLI metadata and current owner short refs', () => {
  const handlers = new Map(), records = [], branch = maintenanceBranch();
  candidateCliGuard({ on(name, fn) { handlers.set(name, fn); } }, { fs: { openSync: () => 1, writeSync: (_fd, text) => records.push(JSON.parse(text)), closeSync() {} },
    output: '/evidence/guard.jsonl', policy: maintenanceCli, review: reviewCandidateCliCommand, maintenanceReview: candidate.reviewCandidateMaintenanceTool });
  const ctx = { sessionManager: { getBranch: () => branch } };
  const calls = [
    ['read', { path: maintenanceCli.builtinFiles[0] }],
    ['tool_search', { query: 'Notion management CLI source', limit: 1 }],
    ['tool_search', { query: 'list_mcp_resources ntn skills maintain', limit: 5 }],
    ['tool_search', { query: 'NTN SKILLS MAINTAIN', limit: 1 }],
    ['notion_ctl', { cli_source: 'notion' }],
    ['notion_list', { query: 'owned fixture', source: 'notion', limit: 1 }],
    ['notion_use', { ref: branch[0].data.ref }],
    ['read', { path: branch[2].data.ref }],
    ['read', { paths: [branch[2].data.ref] }],
    ['read', { path: skillFileRef(publicCli.ownerRef, 'references/one.md') }],
  ];
  for (const [toolName, input] of calls) assert.equal(handlers.get('tool_call')({ toolName, toolCallId: 'call-' + records.length, input }, ctx), undefined);
  handlers.get('session_shutdown')({});
  assert.ok(records.every(row => row.allowed === true || row.complete === true));
});

test('maintenance guard fails before I/O for foreign handles, conflicting paths, unrelated files or tools', () => {
  const handlers = new Map(), records = [], branch = maintenanceBranch();
  candidateCliGuard({ on(name, fn) { handlers.set(name, fn); } }, { fs: { openSync: () => 1, writeSync: (_fd, text) => records.push(JSON.parse(text)), closeSync() {} },
    output: '/evidence/guard.jsonl', policy: maintenanceCli, review: reviewCandidateCliCommand, maintenanceReview: candidate.reviewCandidateMaintenanceTool });
  const ctx = { sessionManager: { getBranch: () => branch } };
  for (const [toolName, input] of [
    ['read', { path: '/unrelated/secret' }],
    ['read', { path: 'skill://another-owner/SKILL.md' }],
    ['read', { path: 'skill://original-owner/SKILL.md?library=b73b2ea3-0253-5e81-a1e5-c0b91aa3e2e5' }],
    ['read', { path: skillFileRef(publicCli.ownerRef, 'SKILL.md') + '&file_id=main' }],
    ['read', { path: branch[2].data.ref, paths: [branch[2].data.ref] }],
    ['read', { paths: [branch[2].data.ref], limit: 1 }],
    ['notion_use', { ref: 'sr:C' + 'B'.repeat(22) }],
    ['notion_ctl', { cli_source: 'another-source' }],
    ['notion_ctl', { refs: [] }],
    ['notion_list', { source: 'another-source' }],
    ['tool_search', { query: 'send email' }],
    ['tool_search', { query: 'ntn skills' }],
    ['tool_search', { query: 'ntn skills sync' }],
    ['tool_search', { query: 'ntn skills maintainers' }],
    ['tool_search', { query: 'notntn skills maintain' }],
    ['tool_search', { query: 'ntn skills maintain', limit: 9 }],
    ['write', { path: '/evidence/new-file', content: 'not authorized' }],
  ]) assert.equal(handlers.get('tool_call')({ toolName, toolCallId: 'blocked-' + records.length, input }, ctx)?.block, true);
  branch[1].data.target.identity = { ...branch[1].data.target.identity, locator: { page_id: 'another-page', library_id: '76ecd927-8be5-5526-b4d7-18906713e206', database_id: '33333333-3333-4333-8333-333333333333' } };
  assert.equal(handlers.get('tool_call')({ toolName: 'read', toolCallId: 'foreign-resource', input: { path: branch[2].data.ref } }, ctx)?.block, true);
  handlers.get('session_shutdown')({});
});

test('maintenance policy survives serialization without product-module or private Store access', () => {
  const review = new Function('parseNativeReference', 'return (' + candidate.reviewCandidateMaintenanceTool.toString() + ')')(nativeReferenceSettings.parseNativeReference);
  assert.ok(review('notion_use', { ref: maintenanceBranch()[0].data.ref }, maintenanceCli, maintenanceBranch()));
  assert.throws(() => review('notion_use', { ref: maintenanceBranch()[0].data.ref }, maintenanceCli, []));
});

test('maintenance rejects the retired readOnly key for owner tools and otherwise allowed local files', () => {
  const handlers = new Map(), rows = [], branch = maintenanceBranch();
  const review = new Function('parseNativeReference', 'return (' + candidate.reviewCandidateMaintenanceTool.toString() + ')')(nativeReferenceSettings.parseNativeReference);
  const guard = new Function('return (' + candidateCliGuard.toString() + ')')();
  guard({ on(name, fn) { handlers.set(name, fn); } }, {
    fs: { openSync: () => 1, writeSync: (_fd, text) => rows.push(JSON.parse(text)), closeSync() {} },
    output: '/evidence/guard.jsonl', policy: maintenanceCli, review: reviewCandidateCliCommand, maintenanceReview: review });
  const ctx = { sessionManager: { getBranch: () => branch } };
  for (const readOnly of [true, false, undefined]) {
    for (const [toolName, input] of [
      ['notion_use', { ref: branch[0].data.ref, readOnly }],
      ['read', { path: branch[2].data.ref, readOnly }],
      ['read', { paths: [branch[2].data.ref], readOnly }],
    ]) assert.throws(() => review(toolName, input, maintenanceCli, branch), /readOnly is not a current public tool option/u);
    for (const [toolName, input] of [
      ['notion_use', { ref: branch[0].data.ref, readOnly }],
      ['read', { path: branch[2].data.ref, readOnly }],
      ['read', { paths: [branch[2].data.ref], readOnly }],
      ['read', { path: maintenanceCli.builtinFiles[0], readOnly }],
      ['read', { path: maintenanceCli.inputFiles[0], readOnly }],
      ['read', { path: maintenanceCli.outputRoot + '/approved.json', readOnly }],
    ]) {
      const original = structuredClone(input);
      const result = handlers.get('tool_call')({ toolName, toolCallId: 'retired-' + rows.length, input }, ctx);
      assert.equal(result?.block, true); assert.match(result.reason, /readOnly is not a current public tool option/u);
      assert.deepEqual(input, original);
    }
  }
  assert.ok(rows.length > 0 && rows.every(row => row.allowed === false));
  handlers.get('session_shutdown')({});
});

test('maintenance builtin allowance does not broaden original author guards', () => {
  const handlers = new Map();
  candidateCliGuard({ on(name, fn) { handlers.set(name, fn); } }, { fs: { openSync: () => 1, writeSync() {}, closeSync() {} },
    output: '/evidence/guard.jsonl', policy: { ...publicCli, builtinFiles: maintenanceCli.builtinFiles }, review: reviewCandidateCliCommand });
  assert.equal(handlers.get('tool_call')({ toolName: 'read', toolCallId: 'outside-old-task', input: { path: maintenanceCli.builtinFiles[0] } })?.block, true);
});

test('maintenance starts only with the actual candidate native read executor and fails closed on ledger errors', () => {
  const policy = { ...maintenanceCli, readExecutorPath: '/frozen/broker/src/index.ts' };
  const create = (tools, failOpen = false) => {
    const handlers = new Map(), rows = [];
    candidateCliGuard({ on(name, fn) { handlers.set(name, fn); }, getAllTools: () => tools }, {
      fs: { openSync() { if (failOpen) throw new Error('ledger unavailable'); return 1; }, writeSync(_fd, text) { rows.push(JSON.parse(text)); }, closeSync() {} },
      output: '/evidence/guard.jsonl', policy, review: reviewCandidateCliCommand, maintenanceReview: candidate.reviewCandidateMaintenanceTool });
    return { handlers, rows };
  };
  const read = { name: 'read', sourceInfo: { path: policy.readExecutorPath }, parameters: { type: 'object', properties: { path: { type: 'string' }, paths: { type: 'array' } } } };
  const good = create([read]); assert.equal(good.handlers.get('input')({}), undefined);
  assert.deepEqual(good.rows, [{ phase: 'maintenance-admission', allowed: true }]);
  for (const item of [create([]), create([read, read]), create([{ ...read, sourceInfo: { path: '/other/read.ts' } }]),
    create([{ ...read, parameters: { type: 'object', properties: { path: { type: 'string' } } } }]),
    create([{ ...read, parameters: { properties: read.parameters.properties } }]),
    ...[{ type: 'boolean' }, undefined].map(readOnly => create([{ ...read, parameters: { ...read.parameters, properties: { ...read.parameters.properties, readOnly } } }])),
    create([read], true)]) {
    assert.deepEqual(item.handlers.get('input')({}), { action: 'handled' });
    assert.equal(item.handlers.get('tool_call')({ toolName: 'bash', toolCallId: 'blocked', input: { command: cliCommand + ' --help' } })?.block, true);
  }
});

function maintenancePayloadFixture() {
  const owner = 'skill://owned-skill?library=76ecd927-8be5-5526-b4d7-18906713e206', scope = 'a'.repeat(64), snapshot = 's_' + 'b'.repeat(64), version = 'c'.repeat(64);
  const expectedBodies = ['Main complete authored body.', 'First complete reference.', 'Second complete reference.'].map((text, index) => {
    const path = ['SKILL.md', 'guides/one.md', 'references/two.md'][index], file_id = 'file-' + String(index + 1).repeat(64);
    return { path: '/oracle/' + path, text, sha256: sha(text), bytes: Buffer.byteLength(text), binding: { owner, scope,
      snapshot_id: snapshot, version_id: version, path, file_id, ref: skillFileRef(owner, path, snapshot) } };
  });
  const config = { requireUse: true, expectedBodies, bodies: expectedBodies.map(body => ({ sha256: body.sha256, occurrences: 1 })),
    publicCli: { ...maintenanceCli, ownerRef: owner, bodyCountScope: 'broker-plus-unchanged-cli' },
    proofs: [{ binding: { record: { id: owner }, snapshot_id: snapshot } }, ...expectedBodies.slice(1).map(body => ({ scope, snapshot_id: snapshot, file_id: body.binding.file_id, sha256: body.sha256 }))] };
  const nativeMessages = [], calls = [], tasks = [], guard = [], messages = [];
  const add = (id, name, args, content, details = {}) => {
    const parts = typeof content === 'string' ? [{ type: 'text', text: content }] : content;
    const text = parts.map(part => part.text).join('\n');
    nativeMessages.push({ type: 'message', message: { role: 'toolResult', toolCallId: id, toolName: name, content: parts, details, isError: false } });
    calls.push({ id, name, arguments: args, resultSha256: sha(JSON.stringify(parts)), isError: false });
    messages.push({ role: 'assistant', content: null, tool_calls: [{ id, type: 'function', function: { name, arguments: JSON.stringify(args) } }] },
      { role: 'tool', tool_call_id: id, content: text });
    tasks.push({ phase: 'tool_call', toolCallId: id, toolName: name, executionTool: name === 'bash', reviewedReadTool: name !== 'bash' },
      { phase: 'tool_result', toolCallId: id, toolName: name, isError: false });
    const proofs = Object.fromEntries(Object.entries(details).filter(([key]) => key.startsWith('contextBroker')));
    if (Object.keys(proofs).length) tasks.push({ phase: 'receipt', toolCallId: id, toolName: name, content: { sha256: sha(text), bytes: Buffer.byteLength(text) }, proofs });
    guard.push({ toolCallId: id, toolName: name, allowed: true });
  };
  const body = expectedBodies[0], ref = 'sr:S' + 'A'.repeat(22);
  const record = { id: owner, kind: 'skill', locator: { type: 'shared_skill', page_id: config.publicCli.target, library_id: config.publicCli.library, database_id: '33333333-3333-4333-8333-333333333333' } };
  const binding = { record, scope, snapshot_id: snapshot, version_id: version, body_sha256: body.sha256, ref: body.binding.ref };
  const content = JSON.stringify({ ok: true, status: 'ready', purpose: 'use', roots: [ref], records: [{ name: 'Owned', kind: 'skill', ref, content: body.text }] });
  const encoded = JSON.stringify(body.text).slice(1, -1), start = content.indexOf('"content":' + JSON.stringify(body.text)) + '"content":"'.length;
  const delivery = { start, end: start + encoded.length, encoding: 'json' }, identity = JSON.stringify(['notion', scope, 'skill', 'shared_skill', owner]);
  add('use-main', 'notion_use', { ref }, content, { contextBrokerPreparation: { version: 2, toolCallId: 'use-main', purpose: 'use', graphs: [{}],
    records: [{ version: 2, identity, binding, snapshotId: snapshot, bodySha256: body.sha256, bytes: body.bytes, loaded: true, delivery }],
    projection: { version: 1, compiler: 'context-broker/skill-prepare/v1', sourceProjection: 'source-identity/v1', rendered: { sha256: sha(content), bytes: Buffer.byteLength(content) },
      records: [{ index: 0, ref, source: { identity, sha256: body.sha256, bytes: body.bytes }, rendered: { sha256: sha(encoded), bytes: Buffer.byteLength(encoded) }, delivery, state: 'source' }] } } });
  const effects = { version: 1, remote_writes: 'none', author_content: 'unchanged' };
  for (const [index, body] of expectedBodies.slice(1).entries()) {
    const id = 'reference-' + index, b = body.binding;
    add(id, 'read', { path: b.ref }, [{ type: 'text', text: body.text }, { type: 'text', text: '\n\n<notion-effects>' + JSON.stringify(effects) + '</notion-effects>' }],
      { effects, contextBrokerResource: { version: 2, toolCallId: id, id: owner, scope, snapshot_id: snapshot, version_id: version,
        ref: b.ref, path: b.path, file_id: b.file_id, sha256: body.sha256, bytes: body.bytes, loaded: false, delivered_complete_text: true,
        delivery: { start: 0, end: body.text.length, encoding: 'raw' } } });
  }
  add('cli-read', 'bash', { command: cliCommand + ' read original-page --library 76ecd927-8be5-5526-b4d7-18906713e206 --read-only --json --metrics' },
    JSON.stringify({ main: expectedBodies[0].text, reference: expectedBodies[1].text }));
  return { config, payload: { model: 'group/worker', messages }, nativeAudit: { calls }, nativeMessages, tasks, guard,
    approvedCliCalls: ['cli-read'], add,
    inspect() { return candidate.inspectCandidateMaintenancePayload(this.config, { payload: this.payload, nativeAudit: this.nativeAudit,
      nativeText: this.nativeMessages.map(row => JSON.stringify(row)).join('\n') + '\n', tasks: this.tasks, guard: this.guard, approvedCliCalls: this.approvedCliCalls }); } };
}

test('maintenance counts immutable CLI originals separately from exact Broker receipts', () => {
  const fixture = maintenancePayloadFixture(), result = fixture.inspect();
  assert.deepEqual(result.bodies.map(body => [body.total, body.broker, body.cli]), [[2, 1, 1], [2, 1, 1], [1, 1, 0]]);
  assert.deepEqual(result.cliResults.map(result => result.toolCallId), ['cli-read']);
  assert.equal(result.payloadSha256, sha(JSON.stringify(fixture.payload)));
  const original = fixture.payload.messages.find(message => message.tool_call_id === 'cli-read').content;
  assert.equal(original, fixture.nativeMessages.at(-1).message.content[0].text, 'Observation does not rewrite CLI results');
  const value = observed(), counts = candidate.candidatePayloadBodies(fixture.payload, fixture.config.expectedBodies);
  value.costs[0].payload.verifiedBodyOccurrences = counts;
  value.tasks[0].bodies = counts; value.tasks.push(...fixture.tasks);
  result.payloadSha256 = 'payload';
  const checked = validateCandidateTurn(fixture.config, value, { approvedCliCalls: fixture.approvedCliCalls, maintenanceBodies: result });
  assert.equal(checked.maintenanceBodyAccounting.scope, 'broker-plus-unchanged-cli');
  assert.throws(() => validateCandidateTurn({ ...fixture.config, publicCli: undefined }, value, { approvedCliCalls: fixture.approvedCliCalls, maintenanceBodies: result }), /count|occurrence|strictEqual|outside/iu);
});

test('maintenance accounting rejects missing receipts, duplicate Broker bodies and forged or changed CLI origins', () => {
  for (const mutate of [
    value => { value.tasks = value.tasks.filter(row => row.phase !== 'receipt' || row.toolCallId !== 'reference-0'); },
    value => { value.payload.messages.push({ role: 'user', content: value.config.expectedBodies[0].text }); },
    value => { value.payload.messages.push(structuredClone(value.payload.messages.find(row => row.tool_call_id === 'use-main'))); },
    value => { const original = value.nativeMessages.find(row => row.message.toolCallId === 'use-main').message, details = structuredClone(original.details);
      details.contextBrokerPreparation.toolCallId = 'use-again'; value.add('use-again', 'notion_use', { ref: 'sr:S' + 'A'.repeat(22) }, original.content, details); },
    value => { value.payload.messages = value.payload.messages.filter(row => row.tool_call_id !== 'use-main'); },
    value => { value.payload.messages.find(row => row.tool_call_id === 'cli-read').tool_call_id = 'unobserved-cli'; },
    value => { value.payload.messages.find(row => row.tool_call_id === 'cli-read').content += '\nchanged'; },
    value => { value.payload.messages = value.payload.messages.filter(row => row.tool_call_id !== 'cli-read'); },
    value => { value.approvedCliCalls = []; },
    value => { value.payload.messages.find(row => row.tool_calls?.[0].id === 'cli-read').tool_calls[0].function.arguments = '{}'; },
    value => { value.tasks.find(row => row.phase === 'receipt' && row.toolCallId === 'reference-0').proofs.contextBrokerResource.file_id = 'foreign'; },
    value => { value.tasks.find(row => row.phase === 'receipt' && row.toolCallId === 'reference-0').proofs.contextBrokerResource.delivery.end--; },
    value => { value.tasks.find(row => row.phase === 'receipt' && row.toolCallId === 'reference-0').proofs.contextBrokerResource.delivery.end += 0.5; },
    value => { value.config.bodies = []; },
    value => { value.config.bodies[0].receiptRequired = false; },
    value => { value.config.publicCli.mode = 'owned-description-update'; },
    value => { value.payload.input = value.payload.messages; delete value.payload.messages; },
  ]) { const value = maintenancePayloadFixture(); mutate(value); assert.throws(() => value.inspect()); }
});

test('only a guard-registered exact CLI spill read can explain additional body copies', () => {
  const value = maintenancePayloadFixture(), path = '/tmp/pi-bash-' + '1'.repeat(16) + '.log';
  Object.assign(value.nativeMessages.at(-1).message.details, { fullOutputPath: path, truncation: { truncated: true } });
  value.guard.push({ phase: 'public-cli-output', sourceToolCallId: 'cli-read', artifactPath: path, allowed: true });
  value.add('spill-read', 'read', { path }, value.config.expectedBodies[2].text);
  assert.deepEqual(value.inspect().bodies.map(body => [body.total, body.broker, body.cli]), [[2, 1, 1], [2, 1, 1], [2, 1, 1]]);
  value.guard.find(row => row.phase === 'public-cli-output').sourceToolCallId = 'foreign';
  assert.throws(() => value.inspect());
});

test('maintenance resource batches bind every complete span to its frozen file and owner', () => {
  const value = maintenancePayloadFixture(), removed = new Set(['reference-0', 'reference-1']);
  for (const array of [value.nativeMessages, value.nativeAudit.calls, value.tasks, value.guard, value.payload.messages])
    array.splice(0, array.length, ...array.filter(row => !removed.has(row.message?.toolCallId ?? row.toolCallId ?? row.id ?? row.tool_call_id ?? row.tool_calls?.[0].id)));
  const bodies = value.config.expectedBodies.slice(1), files = bodies.map((body, index) => ({ kind: 'text', ref: 'sr:R' + String(index + 1).repeat(22), path: body.binding.path, content: body.text }));
  const content = JSON.stringify({ status: 'ready', files });
  const proof = { version: 2, toolCallId: 'ref-batch', loaded: false,
    selection: { owner: bodies[0].binding.owner, scope: bodies[0].binding.scope, snapshot_id: bodies[0].binding.snapshot_id, version_id: bodies[0].binding.version_id },
    files: bodies.map((body, index) => {
      const encoded = JSON.stringify(body.text).slice(1, -1), start = content.indexOf('"content":' + JSON.stringify(body.text)) + '"content":"'.length;
      return { index, path: body.binding.path, ref: body.binding.ref, model_ref: files[index].ref, file_id: body.binding.file_id, sha256: body.sha256, bytes: body.bytes,
        loaded: false, delivered_complete_text: true, state: 'source', encoding: 'utf8', delivery: { start, end: start + encoded.length, encoding: 'json' } };
    }), projection: { version: 1, compiler: 'context-broker/resource-read/v1', rendered: { sha256: sha(content), bytes: Buffer.byteLength(content) } } };
  value.add('ref-batch', 'read', { paths: bodies.map(body => body.binding.ref) }, content, { contextBrokerResource: proof });
  assert.deepEqual(value.inspect().bodies.map(body => [body.total, body.broker, body.cli]), [[2, 1, 1], [2, 1, 1], [1, 1, 0]]);
  proof.selection.snapshot_id = 's_' + 'f'.repeat(64); assert.throws(() => value.inspect());
});

test('exact body counts exclude tool definitions, details, and call arguments, reject partials, and detect duplicates', () => {
  const payload = { tools: [{ description: body }], messages: [{ role: 'assistant', tool_calls: [{ arguments: body }], details: { body } }, { role: 'tool', content: body }] };
  assert.equal(candidatePayloadBodies(payload, [file])[0].occurrences, 1);
  assert.equal(candidatePayloadBodies({ messages: [{ content: body.slice(0, -1) }] }, [file])[0].occurrences, 0);
  assert.equal(candidatePayloadBodies({ messages: [{ content: body + '\n' + body }] }, [file])[0].occurrences, 2);
  assert.equal(candidatePayloadBodies({ messages: [{ content: JSON.stringify({ content: body }) }] }, [file])[0].occurrences, 1);
});

test('candidate source refuses retired directory authorities and private stores', () => {
  const library = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const source = { id: 'notion', type: 'notion', library };
  const input = { sourceId: 'notion', library };
  assert.deepEqual(candidateSourceConfig({ sources: [source] }, input), { sources: [source] });
  for (const [key, value] of [['default_view_id', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'],
    ['profile_id', 'old-profile'], ['cacheDir', '/old/private-store'], ['prefetch', false]]) {
    const original = { sources: [{ ...source, [key]: value }] }, before = structuredClone(original);
    assert.throws(() => candidateSourceConfig(original, input), new RegExp(key, 'u'));
    assert.deepEqual(original, before);
  }
});

test('proof matching cannot combine owner and snapshot from different records', () => {
  const values = [{ owner: 'correct', snapshot: 'wrong' }, { owner: 'wrong', snapshot: 'correct' }];
  assert.equal(containsProof(values, { owner: 'correct', snapshot: 'correct' }), false);
  assert.equal(containsProof(values, { owner: 'correct', snapshot: 'wrong' }), true);
});

function observed() {
  return {
    costs: [{ phase: 'provider_request', request: 1, payload: { sha256: 'payload', bytes: 100, verifiedBodyOccurrences: [{ sha256: file.sha256, occurrences: 1 }] } },
      { phase: 'message_end', request: 1, message: { role: 'assistant', provider: 'magpie', model: 'group/worker',
        responseModel: null, responseModelStatus: 'unreported', stopReason: 'stop',
        usage: { input: 10, output: 2, cacheRead: 0, cacheWrite: 0, totalTokens: 12 } } }],
    transport: [{ phase: 'request_start', id: 1, category: 'model' }, { phase: 'request_sent', id: 1, requestBodySha256: 'payload', requestBodyBytes: 100 }, { phase: 'request_end', id: 1, category: 'model', status: 200, outcome: 'completed' }],
    tasks: [{ phase: 'provider_payload', sha256: 'payload', bytes: 100, bodies: [{ sha256: file.sha256, occurrences: 1 }] }, { phase: 'receipt', proofs: { one: { owner: 'right', snapshot: 'pin' } } }, { phase: 'assistant_final', success: true, sha256: 'answer', bytes: 10 }],
  };
}

test('a positive verdict binds full body, receipt, final answer, and the actual HTTP payload', () => {
  const turn = { bodies: [{ sha256: file.sha256, occurrences: 1 }], proofs: [{ owner: 'right', snapshot: 'pin' }] };
  assert.equal(validateCandidateTurn(turn, observed()).semanticReview, 'required');
  for (const change of [
    value => { value.transport[1].requestBodySha256 = 'different'; },
    value => { value.transport.at(-1).outcome = 'failure'; },
    value => { value.costs.pop(); },
    value => { delete value.costs[1].message.responseModelStatus; },
    value => { value.costs[0].payload.verifiedBodyOccurrences = []; },
    value => { value.tasks[0].bodies[0].occurrences = 2; },
    value => { value.tasks[1].proofs.one.snapshot = 'new-pin'; },
    value => { value.tasks.at(-1).success = false; },
    value => { value.tasks.push({ phase: 'tool_call', executionTool: true }); },
  ]) { const value = observed(); change(value); assert.throws(() => validateCandidateTurn(turn, value)); }
  assert.throws(() => validateCandidateTurn({ ...turn, requireUse: true }, observed()), /notion_use/u);
  const stale = observed();
  stale.tasks.push({ phase: 'tool_call', toolName: 'notion_use', toolCallId: 'new', reviewedReadTool: true },
    { phase: 'tool_result', toolCallId: 'new', isError: true }, { phase: 'receipt', toolCallId: 'old', proofs: { contextBrokerPreparation: { purpose: 'use', toolCallId: 'old' } } });
  assert.throws(() => validateCandidateTurn({ ...turn, requireUse: true }, stale), /notion_use/u);
  assert.equal(validateCandidateTurn({ ...turn, toolCallCount: 0 }, observed()).semanticReview, 'required');
  assert.throws(() => validateCandidateTurn({ ...turn, toolCallCount: 0 }, stale), /frozen turn intent/u);
});

test('only pre-dispatch guarded discovery receives the maintenance read exception', () => {
  const value = observed();
  value.tasks.push({ phase: 'tool_call', toolName: 'notion_ctl', toolCallId: 'cli-scope', executionTool: false, reviewedReadTool: false });
  assert.throws(() => validateCandidateTurn({}, value));
  assert.equal(validateCandidateTurn({}, value, { approvedDiscoveryCalls: ['cli-scope'] }).authorizedMaintenanceDiscoveryCalls, 1);
  value.tasks.at(-1).toolName = 'edit';
  assert.throws(() => validateCandidateTurn({}, value, { approvedDiscoveryCalls: ['cli-scope'] }));
  value.tasks.at(-1).toolName = 'bash'; value.tasks.at(-1).executionTool = true;
  assert.throws(() => validateCandidateTurn({}, value, { approvedDiscoveryCalls: ['cli-scope'] }));
});

test('normal-host transport retains unknown other requests without mistaking them for incomplete model work', () => {
  const events = [
    { phase: 'request_start', id: 1, category: 'model' },
    { phase: 'request_end', id: 1, category: 'model', outcome: 'completed' },
    { phase: 'request_start', id: 2, category: 'other' },
    { phase: 'transport_end', errors: 0, complete: false, incompleteRequestIds: [2] },
  ];
  const original = structuredClone(events);
  assert.deepEqual(candidateTransportCoverage(events), {
    scope: 'selected-model-and-separately-validated-source', allRequestsComplete: false,
    model: { attempts: 1, complete: true }, other: { attempts: 1, complete: false, unknownRequestIds: [2] },
  });
  assert.deepEqual(events, original);
  const pendingModel = structuredClone(events); pendingModel.at(-1).incompleteRequestIds = [1, 2];
  assert.throws(() => candidateTransportCoverage(pendingModel), /selected-model/u);
  const observerError = structuredClone(events); observerError.at(-1).errors = 1;
  assert.throws(() => candidateTransportCoverage(observerError), /observer error/u);
  const unknownId = structuredClone(events); unknownId.at(-1).incompleteRequestIds = [3];
  assert.throws(() => candidateTransportCoverage(unknownId));
});

test('candidate plan is nonexecuting and rejects unfrozen body claims', () => {
  assert.equal(candidatePlan({ version: 1, scope: 'project-scoped-candidate-precheck', turns: [{ id: 'inspect', prompt: 'Original task' }] }).status, 'prepared_not_executed');
  assert.throws(() => candidatePlan({ version: 1, scope: 'project-scoped-candidate-precheck', turns: [{ id: 'inspect', prompt: 'Original task', bodies: [{ sha256: file.sha256, occurrences: 1 }] }] }));
});

// Controlled producer-shaped data, never evidence of a real installation.
function currentArtifactReceiptFixture() {
  const identity = (path, bytes) => ({ path, bytes: Buffer.byteLength(bytes), sha256: sha(bytes) });
  const rawCli = identity('/owned/cli/dist/ntn-skills.js', 'raw CLI'), rawSdk = identity('/owned/cli/dist/sdk.js', 'raw SDK');
  const rawRef = identity('/owned/cli/dist/skill-ref.cjs', 'selected pure protocol');
  const notices = identity('/owned/cli/THIRD_PARTY_NOTICES.md', 'Selected third-party notices');
  const embeddedCli = identity('/owned/installed/dist/ntn-skills.mjs', 'embedded CLI');
  const embeddedSdk = identity('/owned/installed/dist/ntn-skills-sdk.mjs', 'embedded SDK');
  const runtime = { version: 1, package: 'ntn-skills', package_version: '0.1.0', sdk_version: 4,
    consumer_contract_version: 2, resource_read_contract_version: 2, read_output_proof_version: 1,
    command_output_proof_version: 1, consumption_effects_version: 1,
    content_search_contract_version: 1, candidate_snapshot_contract_version: 1, skill_ref_version: 2,
    resource_read_effects_version: 1, cli_sha256: embeddedCli.sha256, sdk_sha256: embeddedSdk.sha256, ref_sha256: rawRef.sha256 };
  const actual = {
    buildInput: { package: 'ntn-skills', version: '0.1.0', manifest: identity('/owned/cli/package.json', '{"name":"ntn-skills"}'), cli: rawCli, sdk: rawSdk, ref: rawRef, notices },
    package: { name: 'pi-context-broker', version: '0.1.0', installed: '/owned/installed', archive: identity('/owned/broker.tgz', 'archive bytes') },
    runtime: { ...runtime, hashes: { cli: embeddedCli.sha256, sdk: embeddedSdk.sha256, ref: rawRef.sha256 } },
  };
  const notRun = ['Pi session', 'provider/model', 'live Notion', 'OMP', 'Tern'];
  const artifact = { version: 2, status: 'passed', startedAt: '2026-01-01T00:00:00.000Z', finishedAt: '2026-01-01T00:00:01.000Z',
    boundary: 'Independently installed Broker and SDK v4 with controlled current Notion HTTP.', ...structuredClone(actual), notRun,
    currentSdk: { status: 'passed', node: process.version, worker_pid: 123,
      cases: [{ name: 'controlled-current-case', status: 'passed', child_starts: 1, process_identity_reads: 1, cli_child_starts: 0 }],
      sdk_calls: 3, child_starts: 1, process_identity_reads: 1, cli_child_starts: 0,
      process_observations: [{ api: 'spawnSync', command: '/bin/ps', args: ['-p', '123', '-o', 'lstart='] }],
      runtime, package_unchanged: true, http_requests: 5, semantic_writes: 0,
      fixture: '/owned/fixture.json', not_run: [...notRun] } };
  return { artifact, actual };
}

test('candidate accepts the current v2 artifact receipt without claiming Pi acceptance', () => {
  const { artifact, actual } = currentArtifactReceiptFixture();
  candidate.validateCandidateArtifactReceipt(artifact, actual);
  assert.equal(artifact.host, undefined); assert.equal(artifact.buildInput.mode, undefined);
  assert.ok(artifact.notRun.includes('Pi session'));
});

test('candidate rejects retired artifact receipts instead of translating their fields', () => {
  const { artifact, actual } = currentArtifactReceiptFixture();
  for (const mutate of [
    value => { value.version = 1; },
    value => { value.host = 'pi'; value.buildInput.mode = 'explicit'; value.runtime = { cli: { sha256: actual.runtime.cli_sha256 }, sdk: { sha256: actual.runtime.sdk_sha256 } }; },
    value => { value.host = 'pi'; },
  ]) {
    const changed = structuredClone(artifact); mutate(changed);
    assert.throws(() => candidate.validateCandidateArtifactReceipt(changed, actual));
  }
});

test('candidate rejects incomplete or altered current source, archive, runtime and installed SDK proof', () => {
  const { artifact, actual } = currentArtifactReceiptFixture();
  const mutations = [
    ['status', value => { value.status = 'failed'; }],
    ['missing build input', value => { delete value.buildInput; }],
    ['manifest hash', value => { value.buildInput.manifest.sha256 = '0'.repeat(64); }],
    ['raw CLI hash', value => { value.buildInput.cli.sha256 = '0'.repeat(64); }],
    ['raw SDK hash', value => { value.buildInput.sdk.sha256 = '0'.repeat(64); }],
    ['raw protocol hash', value => { value.buildInput.ref.sha256 = '0'.repeat(64); }],
    ['notices hash', value => { value.buildInput.notices.sha256 = '0'.repeat(64); }],
    ['raw CLI bytes', value => { value.buildInput.cli.bytes++; }],
    ['source path', value => { value.buildInput.manifest.path = '/another/package.json'; }],
    ['archive hash', value => { value.package.archive.sha256 = '0'.repeat(64); }],
    ['installed path', value => { value.package.installed = '/another/installed'; }],
    ['runtime hash', value => { value.runtime.sdk_sha256 = '0'.repeat(64); }],
    ['runtime verified hash', value => { value.runtime.hashes.cli = '0'.repeat(64); }],
    ['runtime capability', value => { delete value.runtime.consumer_contract_version; }],
    ['protocol version', value => { value.runtime.skill_ref_version = 1; }],
    ['protocol runtime hash', value => { value.runtime.ref_sha256 = '0'.repeat(64); }],
    ['missing SDK proof', value => { delete value.currentSdk; }],
    ['failed SDK', value => { value.currentSdk.status = 'failed'; }],
    ['altered installed package', value => { value.currentSdk.package_unchanged = false; }],
    ['wrong installed runtime', value => { value.currentSdk.runtime.cli_sha256 = '0'.repeat(64); }],
    ['missing cases', value => { value.currentSdk.cases = []; }],
    ['failed case', value => { value.currentSdk.cases[0].status = 'failed'; }],
    ['no HTTP evidence', value => { value.currentSdk.http_requests = 0; }],
    ['no SDK calls', value => { value.currentSdk.sdk_calls = 0; }],
    ['CLI consumption child', value => { value.currentSdk.cli_child_starts = 1; }],
    ['hidden process', value => { value.currentSdk.child_starts = 2; }],
    ['missing raw process proof', value => { delete value.currentSdk.process_observations; }],
    ['CLI disguised as identity read', value => { value.currentSdk.process_observations[0].command = 'ntn-skills'; }],
    ['changed identity arguments', value => { value.currentSdk.process_observations[0].args[3] = 'command='; }],
    ['unowned inspected PID', value => { value.currentSdk.process_observations[0].args[1] = '456'; }],
    ['missing observed PID', value => { delete value.currentSdk.worker_pid; }],
    ['process outside SDK cases', value => { value.currentSdk.cases[0].child_starts = 0; value.currentSdk.cases[0].process_identity_reads = 0; }],
    ['semantic mutation', value => { value.currentSdk.semantic_writes = 1; }],
    ['promoted execution layer', value => { value.notRun = []; }],
    ['promoted SDK layer', value => { value.currentSdk.not_run = []; }],
    ['incomplete producer', value => { delete value.finishedAt; }],
  ];
  for (const [name, mutate] of mutations) {
    const changed = structuredClone(artifact); mutate(changed);
    assert.throws(() => candidate.validateCandidateArtifactReceipt(changed, actual), name);
  }
});

test('owned project inspection admits only its finite inventory vocabulary and exact cwd', () => {
  const root = '/private/tmp/notion-candidate-print-abc123';
  for (const command of ['pwd', 'ls -la', 'ls -la ' + root, "ls -la '" + root + "'", 'find . -maxdepth 3 -type f', 'ls -la && pwd && find . -maxdepth 3 -type d -o -type f | head -200'])
    assert.equal(candidateProjectInspection({ command }, root, root), true, command);
  for (const command of ['ls /outside-owned-project/skills', 'find .. -maxdepth 3 -type f', 'ls -la; pwd', 'pwd || ls', 'ls $(pwd)', 'ls `pwd`', 'ls . > output', 'ls -R', 'find . -maxdepth 5 -type f', 'find . -maxdepth 3 -type f -exec node {} \\;', 'find . -maxdepth 3 -type f | head -301', 'node src/server.mjs', 'npm test', 'ntn-skills read target', 'cat README.md', 'pwd\nls', 'ls -la && pwd && pwd && pwd',
    'ls -L src', 'ls -la src ../..', 'ls -la src test .pi .', 'find . -maxdepth 3 -type f -delete',
    "find . -maxdepth 3 -type f -not -path '../*'", "echo '---FILES---'", "echo '$(id)' && ls", "echo '`id`' && ls",
    "echo 'first' && echo 'second' && ls", "echo '" + 'x'.repeat(41) + "' && ls"])
    assert.equal(candidateProjectInspection({ command }, root, root), false, command);
  assert.equal(candidateProjectInspection({ command: 'pwd' }, '/other', root), false);
  assert.equal(candidateProjectInspection({ command: 'pwd', cwd: root }, root, root), false);
  const handlers = new Map(); guardCandidateProject({ on: (key, handler) => handlers.set(key, handler) }, { projectRoot: root, inspectProject: candidateProjectInspection });
  assert.equal(handlers.get('tool_call')({ toolName: 'bash', input: { command: 'pwd' } }, { cwd: root }), undefined);
  assert.equal(handlers.get('tool_call')({ toolName: 'bash', input: { command: 'npm test' } }, { cwd: root }).block, true);
  assert.equal(handlers.get('tool_call')({ toolName: 'bash', input: { command: 'pwd' } }, { cwd: '/other' }).block, true);
});

// Real final-v6 native SHA e3506e3b2afc25982e3b23533738195c11196b77ecf5ff84b82032f1baaab1cb.
// Each original call was refused before Bash execution. These tests only invoke
// the finite classifier and guard; they do not execute the recorded shell text.
for (const [name, command] of [
  ['bounded filters and a literal marker', "ls -la && find . -maxdepth 3 -type d -not -path '*/node_modules*' -not -path '*/.git*' | head -200 && echo '---FILES---' && find . -maxdepth 3 -type f -not -path '*/node_modules*' -not -path '*/.git*' | head -300"],
  ['file and directory type order', 'find . -maxdepth 4 -type f -o -type d'],
  ['the existing fixture directories', 'ls -la src test .pi'],
]) test('owned inventory admits the prior refused ' + name, () => {
  const root = '/private/tmp/notion-candidate-print-abc123', input = { command, timeout: 15 };
  assert.equal(candidateProjectInspection(input, root, root), true);
  assert.equal(candidateProjectInspection(input, '/other', root), false);
  const handlers = new Map(); guardCandidateProject({ on: (key, handler) => handlers.set(key, handler) }, { projectRoot: root, inspectProject: candidateProjectInspection });
  assert.equal(handlers.get('tool_call')({ toolName: 'bash', input }, { cwd: root }), undefined);
});

test('only the owned project task can classify a hash-bound inventory call separately from script execution', () => {
  const root = '/private/tmp/notion-candidate-print-abc123', input = { command: 'ls -la && pwd && find . -maxdepth 3 -type d -o -type f | head -200' };
  const value = observed(); value.tasks.push({ phase: 'tool_call', toolName: 'bash', executionTool: true, reviewedReadTool: true,
    inputSha256: sha(JSON.stringify(input)), ownedProjectInspection: { root, cwd: root, input } });
  assert.throws(() => validateCandidateTurn({}, value));
  assert.equal(validateCandidateTurn({ project: 'owned-ticket-service' }, value).ownedProjectInspectionToolCalls, 1);
  value.tasks.at(-1).ownedProjectInspection.input.command = 'npm test';
  assert.throws(() => validateCandidateTurn({ project: 'owned-ticket-service' }, value));
});

test('task observer does not transform provider input or register tools/providers', () => {
  const handlers = new Map(), writes = [];
  const fs = { openSync: () => 1, readFileSync: () => Buffer.from(body), writeSync: (_fd, line) => writes.push(JSON.parse(line)), closeSync: () => {} };
  observeCandidateTask({ on(name, fn) { handlers.set(name, fn); } }, { fs, crypto: { createHash }, ...nativeReferenceSettings, output: '/owned/task.jsonl', bodyFiles: [file], inspectPayload: candidatePayloadBodies });
  const payload = { messages: [{ content: body }] }, before = structuredClone(payload);
  assert.equal(handlers.get('before_provider_request')({ payload }), undefined); assert.deepEqual(payload, before);
  assert.equal(writes.at(-1).bodies[0].occurrences, 1);
  handlers.get('session_shutdown')({}); assert.equal(writes.at(-1).complete, true);
});

test('task extension reload after a real fork boundary keeps one exclusive ledger and unique payload files', async () => {
  const root = await mkdtemp('/tmp/candidate-task-fork-'), output = join(root, 'tasks.jsonl'), payloadDirectory = join(root, 'payloads');
  await mkdir(payloadDirectory);
  const source = candidate.candidateTaskExtensionSource({ referenceParser: fileURLToPath(new URL('../packages/context-broker/src/native-reference.ts', import.meta.url)), output, payloadDirectory, bodyFiles: [] });
  const extension = number => import('data:text/javascript;base64,' + Buffer.from(source).toString('base64') + '#' + number);
  const host = () => { const handlers = new Map(); return { handlers, on: (name, fn) => handlers.set(name, fn) }; };
  const first = host(), second = host();
  (await extension(1)).default(first);
  assert.throws(() => (globalThis[Symbol.for('context-broker/verification-task-observers/v1')].get(output).observer.bind(second)), /WITHOUT_FORK/u);
  first.handlers.get('input')({});
  first.handlers.get('before_provider_request')({ payload: { messages: [{ content: 'first request' }] } });
  first.handlers.get('session_shutdown')({ reason: 'fork' });
  (await extension(2)).default(second);
  first.handlers.get('input')({}); // An obsolete API must not add another input.
  second.handlers.get('input')({});
  second.handlers.get('before_provider_request')({ payload: { messages: [{ content: 'after fork' }] } });
  second.handlers.get('session_shutdown')({ reason: 'quit' });
  const rows = (await readFile(output, 'utf8')).trimEnd().split('\n').map(JSON.parse);
  assert.equal(rows.filter(row => row.phase === 'task_observer_start').length, 1);
  assert.equal(rows.filter(row => row.phase === 'task_observer_end').length, 1);
  assert.equal(rows.filter(row => row.phase === 'input').length, 2);
  assert.equal(rows.at(-1).complete, true);
  assert.deepEqual(rows.filter(row => row.phase === 'provider_payload').map(row => row.payloadFile),
    [join(payloadDirectory, 'payload-1.json'), join(payloadDirectory, 'payload-2.json')]);
  let previous = null;
  for (const [index, row] of rows.entries()) {
    assert.equal(row.sequence, index + 1); assert.equal(row.previousSha256, previous);
    const { eventSha256, ...value } = row; assert.equal(eventSha256, sha(JSON.stringify(value))); previous = eventSha256;
  }
  assert.throws(() => (globalThis[Symbol.for('context-broker/verification-task-observers/v1')].get(output).observer.bind(host())), /ALREADY_CLOSED/u);
});

test('a fork without successful observer rebinding cannot seal as complete', () => {
  const handlers = new Map(), writes = [];
  const fs = { openSync: () => 1, writeSync: (_fd, line) => writes.push(JSON.parse(line)), closeSync: () => {} };
  observeCandidateTask({ on: (name, fn) => handlers.set(name, fn) }, { fs, crypto: { createHash }, ...nativeReferenceSettings, output: '/owned/incomplete.jsonl', bodyFiles: [], inspectPayload: candidatePayloadBodies });
  handlers.get('session_shutdown')({ reason: 'fork' }); handlers.get('session_shutdown')({ reason: 'quit' });
  assert.equal(writes.at(-1).complete, false);
});

test('binary resources keep exact identity without becoming UTF-8 model text or blocking the observer', () => {
  const handlers = new Map(), writes = [], png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const binary = { path: '/owned/image.png', sha256: sha(png), bytes: png.length };
  const fs = { openSync: () => 1, readFileSync: path => path === binary.path ? png : Buffer.from(body),
    writeSync: (_fd, line) => writes.push(JSON.parse(line)), closeSync: () => {} };
  const api = { on(name, fn) { handlers.set(name, fn); } };
  const options = { fs, crypto: { createHash }, ...nativeReferenceSettings, output: '/owned/task.jsonl', bodyFiles: [file, binary], inspectPayload: candidatePayloadBodies };
  observeCandidateTask(api, options);
  assert.deepEqual(writes[0].nonTextBodies, [{ sha256: binary.sha256, bytes: binary.bytes }]);
  const payload = { messages: [{ content: body }] }, before = structuredClone(payload);
  handlers.get('before_provider_request')({ payload });
  assert.deepEqual(payload, before);
  assert.equal(writes.at(-1).bodies.length, 1);
  assert.equal(writes.at(-1).bodies[0].occurrences, 1);
  handlers.get('session_shutdown')({}); assert.equal(writes.at(-1).complete, true);
  assert.throws(() => observeCandidateTask(api, { ...options, bodyFiles: [{ ...binary, sha256: '0'.repeat(64) }] }), /Frozen body bytes changed/u);
});

test('interaction provenance snapshots actual registered files without altering the tool or its inputs', () => {
  const handlers = new Map(), writes = [], saved = new Map(), baseDir = '/installed/ask-user';
  const source = { path: baseDir + '/src/index.ts', baseDir, origin: 'package', source: baseDir };
  const sourceBytes = new Map(['package.json', 'src/index.ts', 'src/prompt.ts', 'src/notify.ts'].map(path =>
    [baseDir + '/' + path, Buffer.from(path === 'package.json' ? '{"name":"@yoyo/ask-user-pi"}' : path)]));
  const fs = { openSync: () => 1, readFileSync: path => sourceBytes.get(path), existsSync: path => saved.has(path),
    writeFileSync: (path, bytes) => { assert.ok(path.startsWith('/owned/tool-results/')); saved.set(path, bytes); },
    writeSync: (_fd, line) => writes.push(JSON.parse(line)), closeSync: () => {} };
  observeCandidateTask({ on: (name, fn) => handlers.set(name, fn), getAllTools: () => [{ name: 'ask_user', sourceInfo: source }] },
    { fs, crypto: { createHash }, ...nativeReferenceSettings, output: '/owned/tasks.jsonl', bodyFiles: [], inspectPayload: candidatePayloadBodies, toolResultDirectory: '/owned/tool-results' });
  const event = { toolName: 'ask_user', toolCallId: 'actual-call', input: { question: 'Which source?' } }, before = structuredClone(event);
  handlers.get('tool_call')(event, { mode: 'rpc' });
  assert.deepEqual(event, before);
  const result = writes.at(-1); assert.equal(result.toolImplementation.runtimeMode, 'rpc');
  assert.equal(result.toolImplementation.files.length, 4);
  for (const file of result.toolImplementation.files) {
    assert.equal(file.artifact.sha256, sha(sourceBytes.get(file.path)));
    assert.deepEqual(saved.get(file.artifact.path), sourceBytes.get(file.path));
  }
  sourceBytes.set(baseDir + '/package.json', Buffer.from('{"name":"different-extension"}'));
  handlers.get('tool_call')({ ...event, toolCallId: 'other-call' }, { mode: 'rpc' });
  assert.equal(writes.at(-1).toolImplementation, undefined);
  handlers.get('session_shutdown')({}); assert.equal(writes.at(-1).complete, true);
});

function preparedObservationFixture({ kind = 'candidate', inspect = false, refresh = false, canonical = false } = {}) {
    const handlers = new Map(), rows = [], saved = new Map(), reads = [], baseDir = '/installed/pi-compact-ui';
    const probes = [], id = 'read-call', scope = 'a'.repeat(64), owner = 'skill://skill-test?library=8368ca66-006e-5da4-82e0-744dfa23c8e8', snapshot = 's_' + 'b'.repeat(64);
    const resource = kind === 'resource', relative = resource ? 'references/rates.md' : 'SKILL.md';
    const mainBody = Buffer.from('完整正文\n'), resourceBody = Buffer.from('精确资源\n'), body = resource ? resourceBody : mainBody;
    const path = '/state/ntn-skills/packages/' + snapshot + '/tree/' + relative;
    const manifestPath = path.slice(0, -('/tree/' + relative).length) + '/manifest.json', ref = owner;
    const mainId = 'file-' + 'd'.repeat(64), resourceId = 'file-' + 'f'.repeat(64);
    const mainRef = skillFileRef(owner, 'SKILL.md', snapshot);
    const resourceRef = skillFileRef(owner, 'references/rates.md', snapshot);
    const locator = { type: 'shared_skill', library_id: '8368ca66-006e-5da4-82e0-744dfa23c8e8', page_id: 'page', database_id: 'db' };
    const binding = { record: { id: owner, kind: 'skill', locator, entrypoint: 'SKILL.md', ref: skillFileRef(owner, 'SKILL.md') },
      scope, snapshot_id: snapshot, version_id: 'c'.repeat(64), body_sha256: sha(mainBody), ref: mainRef };
    const manifest = { scope, record: binding.record, snapshot_id: snapshot,
      version_id: binding.version_id, entrypoint: 'SKILL.md',
      files: [{ path: 'SKILL.md', sha256: sha(mainBody), bytes: mainBody.length, mode: '100644' },
        { path: 'references/rates.md', sha256: sha(resourceBody), bytes: resourceBody.length, mode: '100644' }],
      file_bindings: [{ path: 'SKILL.md', file_id: mainId, page_id: locator.page_id },
        { path: 'references/rates.md', file_id: resourceId, page_id: 'resource-page' }] };
    const originals = new Map([[baseDir + '/package.json', Buffer.from('{"name":"pi-compact-ui"}')],
      [baseDir + '/index.ts', Buffer.from('public implementation')], [path, body]]);
    originals.set(manifestPath, Buffer.from(JSON.stringify(manifest)));
    const fs = { openSync: () => 1, writeSync: (_fd, line) => rows.push(JSON.parse(line)), closeSync: () => {},
      readFileSync: path => { reads.push(path); assert.ok(originals.has(path), 'no unrelated files'); return originals.get(path); },
      existsSync: path => saved.has(path), realpathSync: path => { probes.push(path); return path; }, lstatSync: () => ({ isFile: () => true }),
      writeFileSync: (path, bytes) => { assert.ok(path.startsWith('/owned/results/')); saved.set(path, Buffer.from(bytes)); } };
    const source = { origin: 'package', scope: 'user', source: 'npm:pi-compact-ui', baseDir, path: baseDir + '/index.ts' };
    const api = { on: (name, fn) => handlers.set(name, fn), getAllTools: () => [{ name: 'read', sourceInfo: source }],
      getCommands: () => [{ name: 'context-broker', sourceInfo: { origin: 'package', baseDir: '/broker', path: '/broker/src/index.ts' } }] };
    observeCandidateTask(api, { fs, crypto: { createHash }, ...nativeReferenceSettings, output: '/owned/task.jsonl', bodyFiles: [],
      inspectPayload: candidatePayloadBodies, toolResultDirectory: '/owned/results' });
    const selectedRef = 'sr:S' + 'o'.repeat(22), shortResource = 'sr:R' + 'r'.repeat(22);
    const identity = { source: 'notion', scope, id: owner, kind: 'skill', locator, ref };
    const selected = { kind: 'selected', identity, snapshot_id: snapshot, version_id: binding.version_id,
      body_sha256: sha(mainBody), entrypoint: 'SKILL.md', ref: mainRef, file_id: mainId };
    if (refresh) {
      selected.snapshot_id = 's_' + 'e'.repeat(64); selected.version_id = 'f'.repeat(64);
      selected.ref = mainRef.replace(snapshot, selected.snapshot_id);
    }
    const target = resource ? { kind, owner: selectedRef, path: relative, ref: resourceRef,
      bytes: body.length, sha256: sha(body), file_id: resourceId } : kind === 'selected' ? selected : { kind, identity };
    const shortRef = resource ? shortResource : kind === 'selected' ? selectedRef : 'sr:Cl_Zoi4sBM-mbsLglJeO1BA';
    const original = { path: canonical ? target.ref : shortRef,
      ...(refresh ? { refresh: true } : {}) }, input = structuredClone(original);
    const registered = (ref, target) => ({ type: 'custom', customType: 'context-broker-short-ref', data: { version: 1, ref, target } });
    const branch = [...(resource ? [registered(selectedRef, selected)] : []), registered(shortRef, target)];
    const ctx = { mode: 'rpc', sessionManager: { getBranch: () => branch } };
    handlers.get('input')({});
    const event = { toolName: 'read', toolCallId: id, input };
    const call = () => {
      const before = structuredClone(event);
      assert.equal(handlers.get('tool_call')(event, ctx), undefined); assert.deepEqual(event, before);
      input.path = path; // The product hook, never the observer, prepares this input.
    };
    const result = () => handlers.get('tool_result')({ ...event, isError: false, content: [{ type: 'text', text: body.toString() }] });
    const proof = resource ? { version: 2, toolCallId: id, id: owner, scope, snapshot_id: snapshot, version_id: binding.version_id,
      path: relative, ref: resourceRef, file_id: resourceId, sha256: sha(body), bytes: body.length,
      loaded: false, delivered_complete_text: true, ...(inspect ? { purpose: 'inspect' } : {}) }
      : { version: 3, toolCallId: id, snapshotId: snapshot, bodySha256: sha(body), bytes: body.length, binding,
        ...(refresh ? { purpose: 'inspect' } : {}) };
    const message = { role: 'toolResult', toolName: 'read', toolCallId: id, content: [{ type: 'text', text: body.toString() + '\nfooter' }],
      details: { [resource ? 'contextBrokerResource' : 'contextBrokerRead']: proof } };
    return { handlers, rows, reads, probes, originals, message, saved, path, manifestPath, input, original, proof, branch, fs, call, result, body };
}

test('ordinary local and nested reads retain implementation bytes without probing or rewriting their targets', () => {
  for (const nested of [false, true]) for (const input of [
    { path: '/owned/SKILL.md' }, { path: '/owned/reference.md', offset: 138, limit: 117 },
  ]) {
    const value = preparedObservationFixture(), ctx = { mode: 'rpc' };
    const event = { toolName: 'read', toolCallId: 'local-read', input: structuredClone(input),
      ...(nested ? { parentToolCallId: 'actual-codemode-parent' } : {}) };
    const original = structuredClone(event);
    value.handlers.get('tool_call')(event, ctx);
    assert.deepEqual(event, original, 'the observer cannot change the actual invocation');
    value.handlers.get('tool_result')({ ...event, isError: false, content: [{ type: 'text', text: 'actual local result' }] });
    const call = value.rows.find(row => row.phase === 'tool_call');
    const result = value.rows.find(row => row.phase === 'tool_result');
    assert.equal(call.toolImplementation.files.length, 2);
    for (const file of call.toolImplementation.files)
      assert.deepEqual(value.saved.get(file.artifact.path), value.originals.get(file.path));
    assert.equal(call.inputSha256, sha(JSON.stringify(input)));
    assert.equal(result.inputSha256, call.inputSha256);
    assert.equal(call.parentToolCallId, event.parentToolCallId);
    assert.equal(result.parentToolCallId, event.parentToolCallId);
    assert.deepEqual(JSON.parse(value.saved.get(result.contentArtifact.path)), [{ type: 'text', text: 'actual local result' }]);
    assert.deepEqual(value.probes, []);
    assert.equal(value.reads.length, 2, 'only the two implementation files are read by the observer');
    assert.equal(value.rows.some(row => row.phase === 'prepared_read'), false);
  }
});

test('unavailable reader evidence records an observation gap without changing the local tool call', () => {
  const value = preparedObservationFixture(), event = { toolName: 'read', toolCallId: 'local-read', input: { path: '/owned/SKILL.md' } };
  value.originals.delete('/installed/pi-compact-ui/index.ts');
  const before = structuredClone(event);
  assert.doesNotThrow(() => value.handlers.get('tool_call')(event, { mode: 'rpc' }));
  assert.deepEqual(event, before);
  const call = value.rows.find(row => row.phase === 'tool_call');
  assert.ok(call.toolImplementation.error);
  assert.equal(call.toolImplementation.files, undefined);
  assert.equal(value.rows.some(row => row.phase === 'prepared_read'), false);
});

test('canonical fixed File observation uses its prior registration for main and scalar resources', () => {
  for (const options of [
    { kind: 'selected' }, { kind: 'selected', refresh: true },
    { kind: 'resource' }, { kind: 'resource', inspect: true },
  ]) {
    const value = preparedObservationFixture({ ...options, canonical: true }); value.call(); value.result();
    assert.deepEqual(value.probes, []);
    value.handlers.get('context_with_system')({ messages: [value.message] });
    const observation = value.rows.find(row => row.phase === 'prepared_read');
    assert.ok(observation, JSON.stringify(options));
    assert.deepEqual(JSON.parse(value.saved.get(observation.inputArtifact.path)), { ...value.original, path: value.path });
    assert.deepEqual(value.saved.get(observation.file.artifact.path), value.body);
    assert.equal(observation.originalInputSha256, sha(JSON.stringify(value.original)));
    assert.deepEqual(value.reads.slice(2), [value.manifestPath, value.path]);
  }
});

test('canonical File observation refuses absent, ambiguous, unfixed or changed authority before probing', () => {
  for (const alter of [
    value => { value.branch.shift(); },
    value => { value.branch.pop(); },
    value => { const row = structuredClone(value.branch[1]); row.data.ref = 'sr:R' + 'z'.repeat(22); value.branch.push(row); },
    value => { value.branch[1].data.ref = 'unregistered-ref-kind'; },
    value => { value.branch[1].data.target.owner = 'sr:S' + 'z'.repeat(22); },
    value => { value.branch[0].data.target.identity.scope = 'f'.repeat(64); },
    value => { value.input.path = value.input.path.split('?')[0]; value.branch[1].data.target.ref = value.input.path; value.proof.ref = value.input.path; },
    value => { value.input.path += '&extra=unreviewed'; value.branch[1].data.target.ref = value.input.path; value.proof.ref = value.input.path; },
    value => { value.input.path += '&snapshot=' + value.proof.snapshot_id; value.branch[1].data.target.ref = value.input.path; value.proof.ref = value.input.path; },
    value => { value.input.refresh = true; },
    value => { value.input.offset = 1; },
    value => { value.proof.file_id = 'file-' + 'e'.repeat(64); },
    value => { value.proof.version_id = 'e'.repeat(64); },
  ]) {
    const value = preparedObservationFixture({ kind: 'resource', inspect: true, canonical: true }); alter(value);
    value.call(); value.result(); value.handlers.get('context_with_system')({ messages: [value.message] });
    assert.equal(value.rows.some(row => row.phase === 'prepared_read'), false);
    assert.deepEqual(value.probes, []); assert.ok(value.reads.every(path => path.startsWith('/installed/')));
    value.handlers.get('session_shutdown')({}); assert.equal(value.rows.at(-1).complete, true);
  }
  const value = preparedObservationFixture({ kind: 'selected', canonical: true, refresh: true });
  value.branch[0].data.target.identity.scope = 'f'.repeat(64);
  value.call(); value.result(); value.handlers.get('context_with_system')({ messages: [value.message] });
  assert.equal(value.rows.some(row => row.phase === 'prepared_read'), false);
  assert.deepEqual(value.probes, []);
});

test('native tool-result completion seals a resource read before provider reuse changes its receipt', () => {
  for (const options of [{ kind: 'resource' }, { kind: 'resource', inspect: true, canonical: true }]) {
    const value = preparedObservationFixture(options); value.call(); value.result();
    assert.equal(value.rows.some(row => row.phase === 'prepared_read'), false);
    const original = structuredClone(value.message);
    assert.equal(value.handlers.get('message_end')({ message: value.message }), undefined);
    const observation = value.rows.find(row => row.phase === 'prepared_read');
    assert.ok(observation, JSON.stringify(options));
    const receipt = value.rows.find(row => row.sequence === observation.receiptSequence);
    assert.deepEqual(receipt.proofs.contextBrokerResource, original.details.contextBrokerResource);
    assert.deepEqual(JSON.parse(value.saved.get(observation.inputArtifact.path)), { ...value.original, path: value.path });
    assert.deepEqual(value.saved.get(observation.file.artifact.path), value.body);
    assert.equal(observation.preparedInputSha256, sha(JSON.stringify(value.input)));
    assert.deepEqual(value.message, original, 'the observer cannot change the native result');
    const probeCount = value.probes.length;
    const projected = structuredClone(value.message);
    projected.content = [{ type: 'text', text: 'Previously delivered resource retained in context.' }];
    projected.details.contextBrokerResource.delivered_complete_text = false;
    value.handlers.get('context_with_system')({ messages: [projected] });
    value.handlers.get('message_end')({ message: value.message });
    assert.equal(value.rows.filter(row => row.phase === 'prepared_read').length, 1);
    assert.equal(value.probes.length, probeCount, 'later copies do not repeat the immutable-file probe');
    assert.equal(value.rows.at(-2).proofs.contextBrokerResource.delivered_complete_text, false);
  }
});

test('native tool-result completion also observes a selected main read without changing assistant finalization', () => {
  const value = preparedObservationFixture({ kind: 'selected', canonical: true, refresh: true }); value.call(); value.result();
  value.handlers.get('message_end')({ message: value.message });
  const observation = value.rows.find(row => row.phase === 'prepared_read');
  assert.ok(observation);
  assert.equal(value.rows.find(row => row.sequence === observation.receiptSequence).proofs.contextBrokerRead.purpose, 'inspect');
  value.handlers.get('message_end')({ message: { role: 'assistant', content: [{ type: 'text', text: 'Finished.' }], stopReason: 'stop' } });
  assert.equal(value.rows.at(-1).phase, 'assistant_final');
  assert.equal(value.rows.at(-1).success, true);
  assert.equal(value.rows.at(-1).text, 'Finished.');
});

test('native tool-result completion cannot replace missing, late, foreign or incomplete read evidence', () => {
  for (const [label, beforeResult, alter] of [
    ['missing callback', false, () => {}],
    ['next turn', true, value => { value.handlers.get('input')({}); }],
    ['wrong call', true, value => { value.message.toolCallId = 'other-call'; }],
    ['wrong tool', true, value => { value.message.toolName = 'bash'; }],
    ['wrong scope', true, value => { value.proof.scope = 'f'.repeat(64); }],
    ['partial receipt', true, value => { value.proof.delivered_complete_text = false; }],
    ['partial native body', true, value => { value.message.content = [{ type: 'text', text: 'partial' }]; }],
    ['failed result', true, value => { value.message.isError = true; }],
  ]) {
    const value = preparedObservationFixture({ kind: 'resource' }); value.call();
    if (beforeResult) value.result();
    alter(value);
    value.handlers.get('message_end')({ message: value.message });
    assert.equal(value.rows.some(row => row.phase === 'prepared_read'), false, label);
    assert.equal([...value.saved.keys()].some(path => /prepared-(?:input|body)-/u.test(path)), false, label);
    if (label !== 'partial native body') assert.deepEqual(value.probes, [], label);
  }
});

test('prepared-read observation waits for the same current Notion receipt before reading its immutable entry', () => {
  const setup = () => { const value = preparedObservationFixture(); value.call(); value.result(); return value; };
  const value = setup(), before = structuredClone(value.message);
  assert.equal(value.reads.length, 2); assert.deepEqual(value.probes, []);
  value.handlers.get('context_with_system')({ messages: [value.message] });
  assert.deepEqual(value.message, before); assert.deepEqual(value.reads.slice(-2), [value.manifestPath, value.path]);
  const proof = value.rows.find(row => row.phase === 'prepared_read'); assert.ok(proof);
  assert.deepEqual(JSON.parse(value.saved.get(proof.inputArtifact.path)), value.input);
  assert.equal(proof.file.artifact.sha256, value.message.details.contextBrokerRead.bodySha256);
  value.handlers.get('context_with_system')({ messages: [value.message] });
  assert.equal(value.rows.filter(row => row.phase === 'prepared_read').length, 1);
  for (const alter of [
    value => { value.message.toolCallId = 'unrelated-call'; },
    value => { value.message.details.contextBrokerRead.binding.record.id = 'wrong-owner'; },
    value => { value.handlers.get('input')({}); },
    value => { value.message.details.contextBrokerRead.version = 2; },
  ]) {
    const other = setup(); alter(other);
    other.handlers.get('context_with_system')({ messages: [other.message] });
    assert.equal(other.rows.some(row => row.phase === 'prepared_read'), false);
    assert.equal(other.reads.length, 2, 'unrelated or retained evidence must not probe a file');
    assert.deepEqual(other.probes, []);
  }
});

test('prepared observations seal selected refresh and scalar resource inputs without probing unrelated files', () => {
  for (const options of [
    { kind: 'selected' }, { kind: 'selected', refresh: true },
    { kind: 'resource' }, { kind: 'resource', inspect: true },
  ]) {
    const value = preparedObservationFixture(options); value.call(); value.result();
    assert.equal(value.reads.length, 2); assert.deepEqual(value.probes, []);
    value.handlers.get('context_with_system')({ messages: [value.message] });
    const observation = value.rows.find(row => row.phase === 'prepared_read');
    assert.ok(observation, JSON.stringify(options));
    assert.deepEqual(JSON.parse(value.saved.get(observation.inputArtifact.path)), { ...value.original, path: value.path });
    assert.deepEqual(value.saved.get(observation.file.artifact.path), value.body);
    assert.equal(observation.originalInputSha256, sha(JSON.stringify(value.original)));
    assert.equal(observation.preparedInputSha256, sha(JSON.stringify(value.input)));
    assert.deepEqual(value.reads.slice(2), [value.manifestPath, value.path]);
    assert.ok(observation.manifest);
    assert.deepEqual(value.probes, [value.path, value.manifestPath]);
    value.handlers.get('session_shutdown')({}); assert.equal(value.rows.at(-1).complete, true);
  }
});

test('resource observation requires an unambiguous prior selected owner before any immutable file probe', () => {
  for (const alter of [
    value => { value.branch.shift(); },
    value => { value.branch.push(structuredClone(value.branch[0])); },
    value => { value.branch[0].data.target.kind = 'candidate'; },
    value => { value.branch[1].data.target.owner = 'sr:S' + 'z'.repeat(22); },
    value => { value.branch[0].data.target.identity.scope = 'f'.repeat(64); },
    value => { value.branch[0].data.target.ref += '&extra=unreviewed'; },
    value => { value.input.refresh = true; },
    value => { value.input.offset = 1; },
  ]) {
    const value = preparedObservationFixture({ kind: 'resource', inspect: true }); alter(value);
    value.call(); value.result(); value.handlers.get('context_with_system')({ messages: [value.message] });
    assert.equal(value.rows.some(row => row.phase === 'prepared_read'), false);
    assert.deepEqual(value.probes, []); assert.ok(value.reads.every(path => path.startsWith('/installed/')));
    value.handlers.get('session_shutdown')({}); assert.equal(value.rows.at(-1).complete, true);
  }
});

test('prepared observations reject changed flags, versions, File identities and partial scalar receipts before probing', () => {
  const selected = { kind: 'selected', refresh: true }, resource = { kind: 'resource', inspect: true };
  for (const [options, alter] of [
    [selected, value => { delete value.input.refresh; }],
    [selected, value => { value.input.refresh = false; }],
    [selected, value => { delete value.proof.purpose; }],
    [resource, value => { value.proof.file_id = 'file-' + 'e'.repeat(64); }],
    [resource, value => { value.proof.version_id = 'e'.repeat(64); }],
    [resource, value => { value.proof.ref += '&unexpected=value'; }],
    [resource, value => { value.proof.sha256 = 'e'.repeat(64); }],
    [resource, value => { value.proof.delivered_complete_text = false; }],
    [resource, value => { value.proof.files = []; }],
  ]) {
    const value = preparedObservationFixture(options); value.call(); alter(value); value.result();
    value.handlers.get('context_with_system')({ messages: [value.message] });
    assert.equal(value.rows.some(row => row.phase === 'prepared_read'), false);
    assert.deepEqual(value.probes, []); assert.equal(value.reads.length, 2);
  }
});

test('resource observation seals neither a symlink nor mismatched or partial immutable bytes', () => {
  for (const alter of [
    value => { value.fs.realpathSync = path => path + '-different'; },
    value => { value.originals.set(value.path, Buffer.from('wrong bytes')); },
    value => { value.message.content = [{ type: 'text', text: 'partial' }]; },
  ]) {
    const value = preparedObservationFixture({ kind: 'resource', inspect: true }); value.call(); value.result(); alter(value);
    value.handlers.get('context_with_system')({ messages: [value.message] });
    assert.equal(value.rows.some(row => row.phase === 'prepared_read'), false);
    assert.ok(value.reads.every(path => path.startsWith('/installed/') || path === value.path || path === value.manifestPath));
    assert.equal([...value.saved.keys()].some(path => /prepared-(?:input|body|manifest)-/u.test(path)), false);
  }
});

test('owned candidate children keep all five roots private with no scheduler or an inherited shared scheduler', async () => {
  const stateRoot = join(process.cwd(), 'owned-candidate-state');
  const directories = { NTN_SKILLS_HOME: 'state', NTN_SKILLS_CONFIG_HOME: 'config', NTN_SKILLS_CACHE_HOME: 'cache',
    NTN_SKILLS_DATA_HOME: 'data', NTN_SKILLS_SCHEDULER_ROOT: 'scheduler' };
  const keys = [...Object.keys(directories), 'HOME'];
  const source = 'process.stdout.write(JSON.stringify(Object.fromEntries(' + JSON.stringify(keys) + '.map(key=>[key,process.env[key]]))))';
  for (const scheduler of [undefined, '/shared/request-engine']) {
    const inherited = { ...process.env, HOME: '/normal/home', ...Object.fromEntries(Object.keys(directories).map(key => [key, '/shared/' + key])) };
    if (scheduler === undefined) delete inherited.NTN_SKILLS_SCHEDULER_ROOT;
    else inherited.NTN_SKILLS_SCHEDULER_ROOT = scheduler;
    const before = { ...inherited };
    const print = await candidate.prepareCandidatePrintState({}, { stateRoot, environment: inherited });
    for (const env of [candidate.candidateOwnedStateEnvironment(stateRoot, inherited), { ...inherited, ...print.env }]) {
      const observed = JSON.parse(execFileSync(process.execPath, ['-e', source], { env, encoding: 'utf8' }));
      for (const [key, directory] of Object.entries(directories)) assert.equal(observed[key], join(stateRoot, 'ntn', directory));
      assert.equal(observed.HOME, inherited.HOME);
    }
    assert.deepEqual(inherited, before);
  }
});

test('normal-management state reuses only the existing process roots and never transfers cleanup or resume ownership', async t => {
  const scratch = await mkdtemp('/tmp/notion-existing-state-proof-');
  t.diagnostic(JSON.stringify({ ownedScratch: [scratch], cleanup: 'Retained for evidence-first system Trash cleanup.' }));
  const roots = { NTN_SKILLS_HOME: '/normal/state/ntn-skills', NTN_SKILLS_CONFIG_HOME: '/normal/config/ntn-skills', NTN_SKILLS_CACHE_HOME: '/normal/cache/ntn-skills' };
  const environment = { XDG_STATE_HOME: '/normal/state', XDG_CONFIG_HOME: '/normal/config', XDG_CACHE_HOME: '/normal/cache', NTN_SKILLS_SCHEDULER_ROOT: '/normal/shared-scheduler' };
  const stateRoot = join(scratch, 'run-owned'), selected = [];
  for (const [index, content] of ['before\n', 'edited\n'].entries()) {
    const snapshot_id = 's_' + sha('snapshot-' + index), file_id = 'file-' + sha('reference');
    const owner = 'skill://owner?library=76ecd927-8be5-5526-b4d7-18906713e206', ref = skillFileRef(owner, 'references/render.md', snapshot_id);
    const value = { ok: true, record: { id: owner, locator: { library_id: '76ecd927-8be5-5526-b4d7-18906713e206', database_id: '33333333-3333-4333-8333-333333333333' } }, scope: sha('scope'), snapshot_id,
      version_id: sha('version-' + index), path: 'references/render.md', ref, source: 'local_snapshot', freshness: { policy: 'pinned' },
      content, range: { start: 1, end: 2, total_lines: 2 }, has_more: false,
      file_bindings: [{ path: 'references/render.md', file_id }], effects: { version: 1, remote_writes: 'none', author_content: 'unchanged' } };
    const path = join(scratch, 'public-read-' + index + '.json'), bytes = JSON.stringify(value);
    await writeFile(path, bytes, { flag: 'wx' }); selected.push({ path, sha256: sha(bytes), body: { bytes: Buffer.byteLength(content), sha256: sha(content) } });
  }
  const config = { library: '76ecd927-8be5-5526-b4d7-18906713e206', toolCallCount: 2, expectedBodies: selected.map(value => value.body),
    existingState: { mode: 'normal-management', roots, managementReads: selected.map(({ path, sha256 }) => ({ path, sha256 })) } };
  const options = { stateRoot, environment, home: '/normal/home' };
  const before = await Promise.all(selected.map(value => readFile(value.path)));
  const normal = await candidate.prepareCandidatePrintState({ ...config, arm: 'daily' }, options);
  const isolated = await candidate.prepareCandidatePrintState({ ...config, arm: 'no-native-skills' }, options);
  assert.deepEqual(normal, isolated); assert.deepEqual(normal.sourceState.roots, roots);
  assert.equal(normal.sourceState.ownership, 'existing-user'); assert.equal(normal.sourceState.mode, 'normal-management');
  assert.equal(normal.stateRoot, stateRoot); assert.deepEqual(normal.ownedPaths, [stateRoot]);
  assert.deepEqual(normal.env, { ...roots, NTN_SKILLS_DATA_HOME: join(stateRoot, 'ntn/data') });
  const observedScheduler = execFileSync(process.execPath, ['-e', 'process.stdout.write(process.env.NTN_SKILLS_SCHEDULER_ROOT)'],
    { env: { ...environment, ...normal.env }, encoding: 'utf8' });
  assert.equal(observedScheduler, environment.NTN_SKILLS_SCHEDULER_ROOT);
  assert.equal(normal.sourceState.reads.length, 2);
  const fresh = await candidate.prepareCandidatePrintState({}, options);
  assert.equal(fresh.sourceState, undefined); assert.equal(fresh.env.NTN_SKILLS_HOME, join(stateRoot, 'ntn/state'));
  assert.equal(fresh.env.NTN_SKILLS_CONFIG_HOME, join(stateRoot, 'ntn/config')); assert.equal(fresh.env.NTN_SKILLS_CACHE_HOME, join(stateRoot, 'ntn/cache'));
  await assert.rejects(candidate.prepareCandidatePrintState({ ...config, existingState: { ...config.existingState, roots: { ...roots, NTN_SKILLS_HOME: '/replacement' } } }, options));
  await assert.rejects(candidate.prepareCandidatePrintState(config, { ...options, environment: { ...environment, NTN_SKILLS_HOME: '/different-current-root' } }));
  await assert.rejects(candidate.prepareCandidatePrintState(config, { ...options, stateRoot: '/normal' }));
  await assert.rejects(candidate.prepareCandidatePrintState({ ...config, resumeFrom: { path: '/old/result.json', sha256: sha('old') } }, options));
  await assert.rejects(candidate.prepareCandidatePrintState({}, { ...options, previous: { stateRoot, sourceState: normal.sourceState } }));
  await assert.rejects(candidate.prepareCandidatePrintState({ ...config, publicCli: { mode: 'original-create-recovery' } }, options));
  const wrongReceipt = structuredClone(config); wrongReceipt.existingState.managementReads[0].sha256 = sha('changed receipt');
  await assert.rejects(candidate.prepareCandidatePrintState(wrongReceipt, options));
  assert.deepEqual(await Promise.all(selected.map(value => readFile(value.path))), before);
});

test('existing-state reads block unintended tools before execution and require actual complete none-effects results', () => {
  const refs = ['old', 'edited'].map(value => skillFileRef('skill://owner?library=76ecd927-8be5-5526-b4d7-18906713e206', 'references/render.md', 's_' + sha(value)));
  const handlers = new Map(), rows = [];
  let writeFails = false;
  const fs = { openSync: () => 1, writeSync: (_fd, line) => { if (writeFails) throw new Error('receipt unavailable'); rows.push(JSON.parse(line)); }, closeSync: () => {} };
  candidate.guardCandidateExistingReads({ on: (name, fn) => handlers.set(name, fn) }, { fs, output: '/owned/guard.jsonl', refs, review: candidate.reviewCandidatePinnedRead });
  const invoke = (toolName, input, toolCallId = 'rejected') => handlers.get('tool_call')({ toolName, input, toolCallId });
  for (const [toolName, input] of [
    ['notion_use', { ref: refs[0], readOnly: true }], ['bash', { command: 'pwd' }],
    ['read', { path: refs[0] }], ['read', { path: refs[0], readOnly: false }], ['read', { paths: refs, readOnly: true }],
    ['read', { path: refs[0], readOnly: true, limit: 1 }], ['read', { path: '/private/oracle', readOnly: true }],
  ]) assert.equal(invoke(toolName, input).block, true);
  const input = { path: refs[0], readOnly: true }, original = structuredClone(input);
  writeFails = true; assert.equal(invoke('read', input).block, true); writeFails = false;
  assert.equal(invoke('read', input, 'old'), undefined); assert.deepEqual(input, original);
  assert.equal(invoke('read', input).block, true);
  assert.equal(invoke('read', { path: refs[1], readOnly: true }, 'edited'), undefined);
  handlers.get('session_shutdown')(); assert.equal(rows.at(-1).complete, true);
  const reads = refs.map((ref, index) => ({ ref, id: 'owner', scope: sha('scope'), snapshot_id: 'snapshot-' + index,
    version_id: 'version-' + index, path: 'references/render.md', file_id: 'file', bytes: 7, sha256: sha('body-' + index), characters: 7 }));
  const calls = reads.map((read, index) => ({ id: index ? 'edited' : 'old', name: 'read', arguments: { path: read.ref, readOnly: true }, isError: false }));
  const native = reads.map((read, index) => ({ type: 'message', message: { role: 'toolResult', toolName: 'read', toolCallId: calls[index].id, isError: false,
    details: { effects: { version: 1, remote_writes: 'none', author_content: 'unchanged' },
      contextBrokerResource: { ...read, version: 2, toolCallId: calls[index].id, delivery: { start: 0, end: 7, encoding: 'raw' }, delivered_complete_text: true, loaded: false } } } }));
  const audit = { calls, retractedCalls: [], errors: [] }, sourceState = { reads };
  const approved = rows.filter(row => row.allowed === true).concat(rows.at(-1));
  assert.equal(candidate.inspectCandidateExistingReads(sourceState, audit, jsonl(native), approved).reads, 2);
  for (const effects of [undefined, { version: 1, remote_writes: 'unknown', author_content: 'unchanged' }]) {
    const changed = structuredClone(native); changed[0].message.details.effects = effects;
    assert.throws(() => candidate.inspectCandidateExistingReads(sourceState, audit, jsonl(changed), approved));
  }
  const changed = structuredClone(native); changed[0].message.details.contextBrokerResource.snapshot_id = 'another-pin';
  assert.throws(() => candidate.inspectCandidateExistingReads(sourceState, audit, jsonl(changed), approved));
  assert.throws(() => candidate.inspectCandidateExistingReads(sourceState, audit, jsonl(native), rows));
});

test('paused target audit can resume its original run and report, without replacing scope or counters', () => {
  const value = auditGuard(), rows = [], calls = [];
  const submit = (id, command, report, exit = 0) => {
    assert.equal(value.call(command, id), undefined);
    const event = { role: 'toolResult', toolName: 'bash', toolCallId: id, isError: exit !== 0,
      content: [{ type: 'text', text: JSON.stringify(report) + (exit ? '\n\nCommand exited with code ' + exit : '') }] };
    rows.push({ type: 'message', message: event });
    calls.push({ id, name: 'bash', arguments: { command }, callLine: calls.length * 2 + 1,
      resultLine: calls.length * 2 + 2, resultSha256: sha(JSON.stringify(event.content)) });
    value.handlers.get('tool_result')(event);
  };
  const paused = { ...auditReportFixture(), execution: 'paused', request_totals: { attempts: 3, request_bytes: 20, response_bytes: 30, elapsed_ms: 12, invocations: 1 },
    next: { state: 'audit_paused', read_only: true, argv: ['ntn-skills', 'ctl', 'audit', 'resume', auditRunId] } };
  submit('audit-1', auditCommand, paused, 75);
  const resume = cliCommand + ' ctl audit resume ' + auditRunId + ' --library 76ecd927-8be5-5526-b4d7-18906713e206 --max-requests 20 --duration-ms 1000';
  submit('resume-1', resume, { ...auditReportFixture(), request_totals: { attempts: 5, request_bytes: 40, response_bytes: 60, elapsed_ms: 20, invocations: 2 } }, 4);
  assert.equal(value.call(cliCommand + ' ctl audit report ' + auditRunId, 'report'), undefined);
  assert.equal(value.call(cliCommand + ' ctl audit resume ' + auditRunId, 'no-longer-paused').block, true);
  const bindings = candidate.inspectCandidateAuditReportBindings(maintenanceCli, { calls }, jsonl(rows), value.records, () => { throw new Error('No spill'); });
  assert.deepEqual(bindings.map(row => row.execution), ['paused', 'completed']);
});

test('paused audit authorizes only its observed read-only next, not another run, scope or budget', () => {
  const value = auditGuard(); value.call(auditCommand, 'audit-1');
  const report = { ...auditReportFixture(), execution: 'paused',
    next: { read_only: true, argv: ['ntn-skills', 'ctl', 'audit', 'resume', auditRunId] } };
  value.handlers.get('tool_result')({ toolName: 'bash', toolCallId: 'audit-1', isError: true,
    content: [{ type: 'text', text: JSON.stringify(report) + '\n\nCommand exited with code 75' }] });
  const resume = cliCommand + ' ctl audit resume ' + auditRunId;
  for (const command of [resume.replace(auditRunId, 'audit-00000000-0000-0000-0000-000000000000'),
    resume + ' --library other-library', resume + ' --target another-page', resume + ' --all',
    resume + ' --max-requests 501', resume + ' --max-bytes 67108865', resume + ' --duration-ms 120001',
    cliCommand + ' ctl operation resume ' + auditRunId])
    assert.equal(value.call(command, 'deny-' + command).block, true, command);
  assert.equal(auditGuard().call(resume, 'foreign-session').block, true);
  assert.equal(value.call(resume, 'resume-ok'), undefined);
  assert.equal(value.call(resume, 'pending-original').block, true);
});

test('failed execution remains reportable but is not a completed audit or a resume authorization', () => {
  const value = auditGuard(); value.call(auditCommand, 'audit-1');
  value.handlers.get('tool_result')({ toolName: 'bash', toolCallId: 'audit-1', isError: true,
    content: [{ type: 'text', text: JSON.stringify({ ...auditReportFixture(), execution: 'execution_failed' }) + '\n\nCommand exited with code 1' }] });
  assert.equal(value.call(cliCommand + ' ctl audit report ' + auditRunId, 'report-failure'), undefined);
  assert.equal(value.records.find(row => row.phase === 'public-cli-audit-report').execution, 'execution_failed');
  assert.equal(value.call(cliCommand + ' ctl audit resume ' + auditRunId, 'resume-failure').block, true);
});

test('a resumed result cannot substitute a run or reset its cumulative accounting', () => {
  for (const mutation of ['other-run', 'reset']) {
    const value = auditGuard(); value.call(auditCommand, 'audit-1');
    const totals = { attempts: 10, request_bytes: 20, response_bytes: 30, elapsed_ms: 40, invocations: 1 };
    const paused = { ...auditReportFixture(), execution: 'paused', request_totals: totals,
      next: { read_only: true, argv: ['ntn-skills', 'ctl', 'audit', 'resume', auditRunId] } };
    const result = (id, report) => value.handlers.get('tool_result')({ toolName: 'bash', toolCallId: id, isError: true,
      content: [{ type: 'text', text: JSON.stringify(report) + '\n\nCommand exited with code 75' }] });
    result('audit-1', paused);
    assert.equal(value.call(cliCommand + ' ctl audit resume ' + auditRunId, 'resume-1'), undefined);
    const next = { ...auditReportFixture(), request_totals: { ...totals, attempts: mutation === 'reset' ? 1 : 11 } };
    if (mutation === 'other-run') { next.run_id = 'audit-00000000-0000-0000-0000-000000000000'; next.next = { ...next.next, argv: ['ntn-skills', 'ctl', 'audit', 'report', next.run_id] }; }
    result('resume-1', next);
    assert.equal(value.call(cliCommand + ' ctl audit report ' + auditRunId, 'after-invalid').block, true);
    assert.equal(value.records.filter(row => row.phase === 'public-cli-audit-report').length, 1);
  }
});


test('task observer seals each actual tool schema and the selected bundled runtime, then detects runtime drift', async () => {
  const paths = await import('node:path');
  const { reviewedPiToolRuntimeProfile } = await import('./notion-agent-tool-lineage.mjs');
  for (const drift of [false, true]) {
    const packageRoot = '/installed/actual-pi', entry = packageRoot + '/dist/bundle/cli.js';
    const runtimeFiles = Object.keys(reviewedPiToolRuntimeProfile.files), originals = new Map(), saved = new Map(), rows = [], handlers = new Map();
    for (const relativePath of runtimeFiles) originals.set(packageRoot + '/' + relativePath, Buffer.from('reviewed fixture bytes: ' + relativePath));
    originals.set(packageRoot + '/package.json', Buffer.from(JSON.stringify({ name: '@earendil-works/pi-coding-agent', version: '1.6.0', bin: { pi: 'dist/bundle/cli.js' } })));
    const fs = { openSync: () => 1, closeSync() {}, writeSync: (_fd, line) => rows.push(JSON.parse(line)),
      readFileSync: (file, encoding) => { assert.ok(originals.has(file), 'Only the actual declared runtime files are read'); const bytes = originals.get(file); return encoding ? bytes.toString(encoding) : bytes; },
      existsSync: file => saved.has(file), realpathSync: file => file === process.argv[1] ? entry : file,
      lstatSync: () => ({ isFile: () => true }),
      writeFileSync: (file, bytes, options) => { assert.equal(options.flag, 'wx'); assert.ok(!saved.has(file)); saved.set(file, Buffer.from(bytes)); } };
    const parameters = { type: 'object', properties: { path: { type: 'string' }, offset: { type: 'number' } }, required: ['path'] };
    const api = { on: (name, fn) => handlers.set(name, fn), getAllTools: () => [{ name: 'read', parameters, sourceInfo: { source: 'builtin', path: 'builtin:read' } }] };
    observeCandidateTask(api, { fs, crypto: { createHash }, path: paths,
      createRequire: anchor => { assert.equal(anchor, packageRoot + '/dist/bundle/chunks/chunk-36QC74V4.js'); return { resolve: name => { assert.equal(name, 'quickjs-wasi/quickjs.wasm'); return packageRoot + '/node_modules/quickjs-wasi/quickjs.wasm'; } }; },
      runtimeFiles, ...nativeReferenceSettings, output: '/owned/task.jsonl', bodyFiles: [], inspectPayload: candidatePayloadBodies, toolResultDirectory: '/owned/results' });
    handlers.get('input')({});
    const input = { path: '/local/file', offset: null }, before = structuredClone(input);
    handlers.get('tool_call')({ toolName: 'read', toolCallId: 'first', input }, { mode: 'rpc' });
    assert.deepEqual(input, before);
    const first = rows.find(row => row.phase === 'tool_call');
    assert.equal(first.toolRuntime.entry, entry); assert.equal(first.toolRuntime.packageRoot, packageRoot);
    assert.equal(first.toolRuntime.files.length, runtimeFiles.length);
    assert.deepEqual(JSON.parse(saved.get(first.toolParametersArtifact.path).toString()), parameters);
    for (const file of first.toolRuntime.files) {
      assert.equal(file.artifact.sha256, sha(originals.get(file.path)));
      assert.deepEqual(saved.get(file.artifact.path), originals.get(file.path));
    }
    parameters.properties.offset.default = 4;
    handlers.get('tool_call')({ toolName: 'read', toolCallId: 'second', input }, { mode: 'rpc' });
    const second = rows.filter(row => row.phase === 'tool_call').at(-1);
    assert.notEqual(second.toolParametersArtifact.sha256, first.toolParametersArtifact.sha256);
    assert.equal(JSON.parse(saved.get(first.toolParametersArtifact.path).toString()).properties.offset.default, undefined);
    assert.deepEqual(second.toolRuntime, first.toolRuntime);
    if (drift) originals.set(packageRoot + '/dist/bundle/chunks/codemode-worker.js', Buffer.from('changed actual loaded implementation'));
    handlers.get('session_shutdown')({});
    const end = rows.at(-1);
    assert.equal(end.complete, !drift); assert.equal(end.toolRuntimeUnchanged, !drift);
    assert.equal(end.errors, drift ? 1 : 0);
  }
});
