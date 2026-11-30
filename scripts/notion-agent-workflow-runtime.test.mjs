import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { access, cp, mkdir, mkdtemp, readFile, realpath, rename, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { agentWorkflowArgs, agentWorkflowEnvironment, agentWorkflowProjectSettings, agentWorkflowSourceConfig, selectWorkflowLibrary, workflowSelectedLibrary, bindPairedWorkflowEvidence, prepareWorkflowTemporaryEnvironment, prepareWorkflowMcpAuthorization, workflowImplementationEvidence, workflowSourceSlice, workflowCatalogFault, awaitWorkflowCatalog, workflowToolHistory, workflowLocalViews, sealWorkflowConsumerWindow, verifyWorkflowInstallation } from './notion-agent-workflow-runtime.mjs';
import { validateCandidateTurn } from './verify-pi-daily-candidate.mjs';
import { fileInventory, selectedCliInputs } from './next-build-identity.mjs';
import { verifyArchiveInstallation } from './verify-package-closure.mjs';

const execute = promisify(execFile);
const rootA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', rootB = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

test('dual-library workflow configuration adds only the reviewed second source without touching the ordinary config', () => {
  const original = { sources: [{ id: 'notion', type: 'notion', library: rootA }], skillRoots: ['/normal/skills'] };
  const frozen = structuredClone(original), options = { sourceId: 'notion', library: rootA };
  const extra = { sourceId: 'notion-b', library: rootB };
  const config = agentWorkflowSourceConfig(original, options, extra);
  assert.deepEqual(original, frozen); assert.equal(config.sources.length, 2);
  assert.deepEqual(config.sources[1], { id: 'notion-b', type: 'notion', library: rootB });
  assert.throws(() => agentWorkflowSourceConfig(original, options, { ...extra, library: rootA }), /distinct/u);
  assert.throws(() => agentWorkflowSourceConfig(original, options, { ...extra, sourceId: 'notion' }), /replace/u);
  assert.throws(() => agentWorkflowSourceConfig({ ...original, sources: [...original.sources, { id: 'unreviewed', type: 'notion', library: rootB }] }, options, extra), /reviewed scope/u);
});

test('Library selection uses the real public command and requires a ready entry in the same session', async () => {
  const old = { id: 'old', parentId: null, type: 'message', message: { role: 'user', content: 'Existing A work' } };
  const requested = { id: 'requested', parentId: 'old', customType: 'ntn-skills-library-selection', data: { version: 1, library: rootB, status: 'requested' } };
  const ready = { id: 'ready', parentId: 'requested', customType: 'ntn-skills-library-selection', data: { version: 1, library: rootB, status: 'ready' } };
  const calls = []; let changed = false, complete = true, sideBranch = false;
  const rpc = { command: async name => { calls.push(name); return name === 'get_state' ? { sessionId: 'same-session' }
    : { leafId: changed && !sideBranch ? complete ? 'ready' : 'requested' : 'old', entries: changed ? [old, requested, ...(complete ? [ready] : [])] : [old] }; },
  prompt: async text => { calls.push(text); changed = true; return { agentInvoked: false }; } };
  const receipt = await selectWorkflowLibrary(rpc, rootB);
  assert.equal(receipt.actor, 'fixture-controller'); assert.equal(receipt.sessionId, 'same-session');
  assert.ok(calls.includes('/context-broker library ' + rootB)); assert.deepEqual(receipt.entries, [requested, ready]);
  complete = false; changed = false;
  await assert.rejects(selectWorkflowLibrary(rpc, rootB), /requested and verified/u);
  complete = true; changed = false; sideBranch = true;
  await assert.rejects(selectWorkflowLibrary(rpc, rootB), /active branch/u);
  const config = { sourceId: 'notion', library: rootA, additionalLibrary: { sourceId: 'notion-b', library: rootB } };
  assert.equal(workflowSelectedLibrary(config, { leafId: 'ready', entries: [old, requested, ready] }).library, rootB);
  assert.equal(workflowSelectedLibrary(config, { leafId: 'old', entries: [old, requested, ready] }).library, rootA, 'Fork ancestry wins over a later B entry');
  assert.throws(() => workflowSelectedLibrary(config, { leafId: 'requested', entries: [old, requested] }), /not ready/u);
});
async function temporaryFixture(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'workflow-temporary-')));
  if (await access('/usr/bin/trash').then(() => true, () => false)) t.after(() => execute('/usr/bin/trash', [root]));
  const ownership = { runId: 'temporary-test', root, token: 'owned-temporary-token', temporaryRoot: join(root, 'temporary') };
  await mkdir(ownership.temporaryRoot); await writeFile(join(root, 'ownership.json'), JSON.stringify(ownership));
  const projectRoot = join(root, 'project'); await mkdir(projectRoot);
  return { root, runId: ownership.runId, ownership, projectRoot };
}

async function installedWorkflowFixture(t) {
  const { root } = await temporaryFixture(t), config = { verification: { sources: {}, archives: {} } };
  const digest = bytes => createHash('sha256').update(bytes).digest('hex');
  const pair = { version: 1, kind: 'paired-build', sources: {}, candidate: { mode: 'packed', packages: {} } };
  const git = async (cwd, ...args) => (await execute('git', ['-C', cwd, ...args])).stdout.trim();
  const commit = async cwd => {
    await git(cwd, 'add', '.');
    await git(cwd, '-c', 'user.name=Workflow fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-m', 'owned fixture');
    await git(cwd, 'push', 'origin', 'next');
    return git(cwd, 'rev-parse', 'HEAD');
  };
  for (const repository of ['cli', 'broker']) {
    const source = join(root, repository + '-source'), installed = join(root, repository + '-installed');
    await mkdir(join(source, 'src'), { recursive: true });
    await writeFile(join(source, 'src/current.ts'), 'export const value = 1;\n');
    if (repository === 'cli') {
      await mkdir(join(source, 'verification'));
      await writeFile(join(source, 'verification/skill-domains.json'), '{"version":1}\n');
      await writeFile(join(source, 'verification/run-receipt.mjs'), 'export const assertRunReceipt = () => {};\n');
    }
    await git(source, 'init', '--initial-branch=next');
    const origin = join(root, repository + '-origin.git');
    await git(root, 'init', '--bare', '--initial-branch=next', origin);
    await git(source, 'remote', 'add', 'origin', origin);
    const revision = await commit(source);
    config.verification.sources[repository] = { root: source, commit: revision, remote: 'origin', url: origin };
    pair.sources[repository] = { commit: revision, ...await fileInventory(source, repository === 'cli' ? ['src', 'verification'] : ['src']) };
    config[repository + 'Root'] = installed;
    await mkdir(join(installed, 'dist'), { recursive: true });
    await writeFile(join(installed, 'package.json'), JSON.stringify({ name: repository === 'cli' ? 'ntn-skills' : 'pi-context-broker', version: '1.0.0' }) + '\n');
  }
  for (const name of ['ntn-skills.js', 'sdk.js', 'management.js', 'ref.cjs'])
    await writeFile(join(config.cliRoot, 'dist', name), 'actual installed ' + name + '\n');
  await mkdir(join(config.cliRoot, 'skills'));
  await writeFile(join(config.cliRoot, 'skills/SKILL.md'), '# Actual installed skill\n');
  await writeFile(join(config.cliRoot, 'THIRD_PARTY_NOTICES.md'), 'complete notices\n');
  await mkdir(join(config.brokerRoot, 'src'));
  await writeFile(join(config.brokerRoot, 'src/index.ts'), 'export default {};\n');
  await writeFile(join(config.brokerRoot, 'dist/ntn-skills-sdk.mjs'), 'actual paired SDK\n');
  const selected = await fileInventory(config.cliRoot, selectedCliInputs);
  const build = { version: 1, kind: 'broker-build', input_roots: ['src'],
    source: await fileInventory(config.verification.sources.broker.root, ['src']), selected_cli: selected,
    artifacts: await fileInventory(config.brokerRoot, ['src', 'dist/ntn-skills-sdk.mjs']) };
  await writeFile(join(config.brokerRoot, 'dist/next-build.json'), JSON.stringify(build) + '\n');
  pair.selected_cli_sha256 = selected.sha256;
  for (const repository of ['cli', 'broker']) {
    const installed = config[repository + 'Root'], stage = join(root, repository + '-archive'), archive = join(root, repository + '.tgz');
    await mkdir(stage); await cp(installed, join(stage, 'package'), { recursive: true });
    await execute('tar', ['-czf', archive, '-C', stage, 'package']);
    const closure = await verifyArchiveInstallation(installed, archive, digest(await readFile(archive)));
    config.verification.archives[repository] = archive;
    pair.candidate.packages[repository] = { name: repository === 'cli' ? 'ntn-skills' : 'pi-context-broker', closure };
  }
  const path = join(root, 'paired-build.json'); await writeFile(path, JSON.stringify(pair) + '\n');
  config.verification.build = { path, sha256: digest(await readFile(path)) };
  return { root, config, pair, git, commit };
}

test('installed natural workflows bind exact archives to separate real next sources without a package Git checkout', async t => {
  const fixture = await installedWorkflowFixture(t), { config } = fixture;
  for (const path of [config.cliRoot, config.brokerRoot]) await assert.rejects(fixture.git(path, 'rev-parse', '--show-toplevel'));
  const proof = await verifyWorkflowInstallation(config);
  assert.deepEqual(proof.sources.map(source => source.commit), ['cli', 'broker'].map(role => config.verification.sources[role].commit));
  assert.equal(proof.packages.broker.root, config.brokerRoot);
  assert.equal(proof.contractIndex.realpath, join(config.verification.sources.cli.root, 'verification/skill-domains.json'));
  const relocated = join(fixture.root, 'relocated-cli'); await cp(config.cliRoot, relocated, { recursive: true });
  assert.equal((await verifyWorkflowInstallation({ ...config, cliRoot: relocated })).packages.cli.sha256, proof.packages.cli.sha256,
    'A cross-machine installation is bound by original archive bytes, not the builder absolute path');
  await writeFile(join(relocated, 'dist/sdk.js'), 'same-version different SDK\n');
  await assert.rejects(verifyWorkflowInstallation({ ...config, cliRoot: relocated }), /Installed package differs/u);
});

test('natural installed provenance rejects a new next commit and mutable contract source even when package versions stay equal', async t => {
  const fixture = await installedWorkflowFixture(t), { config } = fixture;
  const cli = config.verification.sources.cli.root, index = join(cli, 'verification/skill-domains.json');
  const original = await readFile(index);
  await writeFile(index, '{"version":999}\n');
  await assert.rejects(verifyWorkflowInstallation(config), /unfinished work/u);
  await writeFile(index, original);
  await writeFile(join(cli, 'src/current.ts'), 'export const value = 2;\n');
  const newer = await fixture.commit(cli);
  config.verification.sources.cli.commit = newer;
  await assert.rejects(verifyWorkflowInstallation(config), /not the paired package source/u);
  await writeFile(config.verification.build.path, JSON.stringify({ ...fixture.pair, kind: 'counterfeit' }) + '\n');
  await assert.rejects(verifyWorkflowInstallation(config), /paired build receipt changed/u);
});

test('connected and offline workflow assertions bind only the actual paired package bodies without prompt injection', async t => {
  const fixture = await temporaryFixture(t), brokerRoot = join(fixture.root, 'broker');
  const bindings = { public: {}, private: { objects: {}, bodies: {}, facts: {} } };
  const scenario = { turns: [{ prompt: '请解释如何维护这个库，以及怎么同步来源。', expect: [] }] };
  const prompt = scenario.turns[0].prompt;
  for (const name of ['maintain', 'sync']) {
    const path = join(brokerRoot, 'dist/builtin-skills/ntn-skills-' + name, 'SKILL.md');
    await mkdir(join(path, '..'), { recursive: true });
    await writeFile(path, '# Actual paired ' + name + '\n');
    scenario.turns[0].expect.push({ kind: 'body', body: 'paired-' + name + '@A/SKILL.md', occurrences: 1 });
  }
  await bindPairedWorkflowEvidence(bindings, brokerRoot, scenario);
  assert.deepEqual(bindings.public, {});
  assert.equal(scenario.turns[0].prompt, prompt);
  for (const name of ['maintain', 'sync']) {
    const object = 'paired-' + name, body = bindings.private.bodies[object + '@A/SKILL.md'];
    const content = await readFile(body.path);
    assert.equal(body.sha256, createHash('sha256').update(content).digest('hex'));
    assert.equal(body.bytes, content.length);
    assert.equal(body.origin, 'paired-package');
    assert.equal(body.observedPath, join(brokerRoot, 'dist/builtin-skills/ntn-skills-' + name, 'SKILL.md'));
    assert.equal(bindings.private.objects[object].owner, 'package:' + await realpath(body.path));
    assert.equal(body.content, undefined, 'Observation metadata does not preload the body');
  }
  await assert.rejects(bindPairedWorkflowEvidence(bindings, brokerRoot, scenario), /reserved/u);
  const empty = { public: {}, private: { objects: {}, bodies: {} } };
  await bindPairedWorkflowEvidence(empty, '/unavailable-package', { turns: [{ expect: [{ kind: 'completed' }] }] });
  assert.deepEqual(empty.private, { objects: {}, bodies: {} });
  await assert.rejects(bindPairedWorkflowEvidence(empty, '/unavailable-package', scenario), { code: 'ENOENT' });
});

test('explicit TMPDIR shell templates and Node temporary APIs retain inputs without changing the caller environment', async t => {
  const fixture = await temporaryFixture(t);
  const inherited = { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: '/inherited-temporary-root' }, before = { ...inherited };
  const { env, projectContext } = await prepareWorkflowTemporaryEnvironment(fixture, inherited);
  assert.deepEqual(inherited, before);
  assert.deepEqual(env, { ...before, TMPDIR: fixture.ownership.temporaryRoot });
  assert.equal(projectContext.path, join(fixture.projectRoot, 'AGENTS.md'));
  const context = await readFile(projectContext.path);
  assert.equal(createHash('sha256').update(context).digest('hex'), projectContext.sha256);
  assert.equal(context.length, projectContext.bytes);
  const shell = (await execute('/bin/sh', ['-c', 'mktemp -d "${TMPDIR%/}/work.XXXXXX"'], { env })).stdout.trim();
  const node = (await execute(process.execPath, ['-e', 'const fs=require("node:fs"),os=require("node:os"),path=require("node:path");console.log(fs.mkdtempSync(path.join(os.tmpdir(),"node-")))'], { env })).stdout.trim();
  for (const path of [shell, node]) {
    assert.ok(path.startsWith(fixture.ownership.temporaryRoot + '/'), 'Temporary API escaped owned evidence: ' + path);
    assert.equal(await realpath(path), path);
    await writeFile(join(path, 'operation-input.md'), '# Preserve exact retry input\n');
    assert.equal(await readFile(join(path, 'operation-input.md'), 'utf8'), '# Preserve exact retry input\n');
  }
});

test('the subject process receives all five owned roots instead of inherited config and scheduler state', async t => {
  const fixture = await temporaryFixture(t), stateRoot = join(fixture.root, 'owned-state'), sourceConfigPath = join(fixture.root, 'source-config.json');
  const directories = { NTN_SKILLS_HOME: 'state', NTN_SKILLS_CONFIG_HOME: 'config', NTN_SKILLS_CACHE_HOME: 'cache', NTN_SKILLS_DATA_HOME: 'data', NTN_SKILLS_SCHEDULER_ROOT: 'scheduler' };
  const inherited = { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: fixture.ownership.temporaryRoot,
    NTN_SKILLS_DEV_ROOT: join(fixture.root, 'inherited-dev'),
    ...Object.fromEntries(Object.entries(directories).map(([key, directory]) => [key, join(fixture.root, 'inherited-' + directory)])) };
  const before = { ...inherited }, env = agentWorkflowEnvironment(inherited, { stateRoot, sourceConfigPath, evidence: fixture.root });
  const keys = [...Object.keys(directories), 'CONTEXT_BROKER_CONFIG', 'NTN_SKILLS_DEV_ROOT', 'HOME', 'TMPDIR'];
  const child = await execute(process.execPath, ['-e', 'process.stdout.write(JSON.stringify(Object.fromEntries(' + JSON.stringify(keys) + '.map(key=>[key,process.env[key]]))))'], { env });
  const observed = JSON.parse(child.stdout);
  for (const [key, directory] of Object.entries(directories)) assert.equal(observed[key], join(stateRoot, directory));
  assert.equal(observed.CONTEXT_BROKER_CONFIG, sourceConfigPath);
  assert.equal(observed.NTN_SKILLS_DEV_ROOT, undefined);
  assert.equal(observed.HOME, inherited.HOME); assert.equal(observed.TMPDIR, inherited.TMPDIR);
  assert.deepEqual(inherited, before, 'The launch environment must not mutate the caller');
});

test('the public candidate-plan command dynamically loads workflows and reports a missing corpus without an await cycle', async t => {
  const fixture = await temporaryFixture(t), configPath = join(fixture.root, 'config.json');
  const config = { version: 1, scope: 'notion-agent-workflow', profile: 'daily', model: 'magpie/group/worker', thinkingLevel: 'high',
    scenarioFile: join(fixture.root, 'missing-corpus.json'), bindingsFile: join(fixture.root, 'bindings.json'),
    brokerRoot: join(fixture.root, 'broker'), cliRoot: join(fixture.root, 'cli'), evidenceRoot: join(fixture.root, 'evidence') };
  await writeFile(configPath, JSON.stringify(config));
  await assert.rejects(execute(process.execPath, ['scripts/verify-pi-daily-installation.mjs', 'candidate-plan', '--config', configPath],
    { timeout: 15000 }), error => {
    assert.equal(error.code, 1, 'The public dispatch must reach configuration validation');
    assert.match(error.stderr, /ENOENT.*missing-corpus\.json/u);
    assert.doesNotMatch(error.stderr, /unsettled top-level await/u);
    return true;
  });
});

test('temporary evidence rejects missing ownership, a foreign token, an escaped path and a symlink', async t => {
  for (const mode of ['missing', 'foreign-token', 'outside-root', 'symlink']) await t.test(mode, async t => {
    const fixture = await temporaryFixture(t), marker = join(fixture.root, 'ownership.json');
    if (mode === 'missing') {
      delete fixture.ownership.temporaryRoot;
      await writeFile(marker, JSON.stringify(fixture.ownership));
    } else if (mode === 'foreign-token') {
      fixture.ownership.token = 'someone-else';
    } else if (mode === 'outside-root') {
      fixture.ownership.temporaryRoot = join(fixture.root, '..', 'outside');
      await writeFile(marker, JSON.stringify(fixture.ownership));
    } else {
      const preserved = join(fixture.root, 'preserved');
      await rename(fixture.ownership.temporaryRoot, preserved);
      await symlink(preserved, fixture.ownership.temporaryRoot);
    }
    await assert.rejects(prepareWorkflowTemporaryEnvironment(fixture, {}));
  });
});

test('temporary context refuses an existing native context file and a project outside its owner', async t => {
  for (const name of ['AGENTS.override.md', 'AGENTS.md', 'AGENTS.MD', 'CLAUDE.md', 'CLAUDE.MD']) await t.test(name, async t => {
    const fixture = await temporaryFixture(t), path = join(fixture.projectRoot, name), content = '# Existing project instructions\n';
    await writeFile(path, content);
    await assert.rejects(prepareWorkflowTemporaryEnvironment(fixture, {}), /existing project context/u);
    assert.equal(await readFile(path, 'utf8'), content);
  });
  const fixture = await temporaryFixture(t);
  fixture.projectRoot = fixture.root;
  await assert.rejects(prepareWorkflowTemporaryEnvironment(fixture, {}), /owned project/u);
  const linked = await temporaryFixture(t), original = join(linked.root, 'original-project');
  await rename(linked.projectRoot, original); await symlink(original, linked.projectRoot);
  await assert.rejects(prepareWorkflowTemporaryEnvironment(linked, {}), /project cannot be a symlink/u);
  await assert.rejects(readFile(join(original, 'AGENTS.md')), { code: 'ENOENT' });
});

test('daily and no-native-skills use the same real worker and retain normal extension discovery', () => {
  const config = { model: 'magpie/group/worker', thinkingLevel: 'high', profile: 'daily' };
  const daily = agentWorkflowArgs(config, '/owned/sessions', ['/owned/passive.mjs']);
  const comparison = agentWorkflowArgs({ ...config, profile: 'no-native-skills' }, '/owned/sessions', ['/owned/passive.mjs']);
  assert.deepEqual(comparison, ['-ns', ...daily]);
  assert.deepEqual(daily.slice(daily.indexOf('--provider'), daily.indexOf('--thinking') + 2), ['--provider', 'magpie', '--model', 'group/worker', '--thinking', 'high']);
  for (const args of [daily, comparison]) for (const forbidden of ['-ne', '--no-extensions', '--skill', '--no-session', '--system-prompt']) assert.ok(!args.includes(forbidden));
  for (const change of [{ profile: 'notion-only' }, { profile: 'normal' }, { model: 'magpie/group/flash' }, { thinkingLevel: 'off' }])
    assert.throws(() => agentWorkflowArgs({ ...config, ...change }, '/owned/sessions', []));
});

test('source attribution retains complete overlapping operations and excludes an earlier management write', () => {
  const row = (phase, requestId, at, rest = {}) => ({ phase, requestId, monotonicNs: String(at), ...rest });
  const events = [row('started', 'old-write', 1), row('attempt', 'old-write', 2, { method: 'PATCH' }), row('completed', 'old-write', 3),
    row('started', 'background-list', 4), row('attempt', 'background-list', 6), row('metrics', 'background-list', 15), row('completed', 'background-list', 16),
    row('started', 'read', 7), row('attempt', 'read', 8), row('metrics', 'read', 9), row('completed', 'read', 10),
    row('started', 'later', 20), row('completed', 'later', 21)];
  const actual = workflowSourceSlice(events, '5', '12');
  assert.deepEqual([...new Set(actual.map(row => row.requestId))], ['background-list', 'read']);
  assert.equal(actual.filter(row => row.requestId === 'background-list').length, 4);
  assert.ok(!actual.some(row => row.method === 'PATCH'));
});

test('declared compact budget changes only the owned project and is consistent for the whole session', () => {
  const settings = { packages: ['normal-package'], compaction: { enabled: true } }, before = structuredClone(settings);
  const ordinary = { turns: [{ id: 'continue' }] };
  assert.deepEqual(agentWorkflowProjectSettings(settings, ordinary), settings);
  const compact = { turns: [{ before: [{ kind: 'compact', keepRecentTokens: 128 }] }] };
  assert.deepEqual(agentWorkflowProjectSettings(settings, compact), { ...settings, compaction: { enabled: true, keepRecentTokens: 128 } });
  assert.deepEqual(settings, before);
  assert.throws(() => agentWorkflowProjectSettings(settings, { turns: [{ before: [
    { kind: 'compact', keepRecentTokens: 128 }, { kind: 'compact', keepRecentTokens: 256 },
  ] }] }), /one declared compaction/u);
});

test('negative notion_use means zero actual attempts, including a failed or guard-rejected call', () => {
  const observed = { costs: [], transport: [], tasks: [{ phase: 'tool_call', toolName: 'notion_use', toolCallId: 'bad' },
    { phase: 'tool_result', toolName: 'notion_use', toolCallId: 'bad', isError: true }] };
  assert.throws(() => validateCandidateTurn({ requireUse: false }, observed), /unnecessary notion_use attempt/u);
});

test('catalog barriers require the actual owned SDK failure and never turn cancellation or an unrelated failure into readiness', async () => {
  const root = await mkdtemp(join(tmpdir(), 'workflow-catalog-')), file = join(root, 'source.jsonl');
  const options = { sourceId: 'selected', library: '01234567-89ab-cdef-0123-456789abcdef' };
  const start = { phase: 'started', kind: 'sdk', operation: 'local-reserve', requestId: 'request', monotonicNs: '1',
    source_id: options.sourceId, library: options.library };
  const end = { phase: 'completed', requestId: start.requestId, monotonicNs: '2', status: 'failed', sdkStarted: true, errorCode: 'STATE_UNAVAILABLE' };
  const put = async (first = start, last = end) => writeFile(file, [first, last].map(JSON.stringify).join('\n') + '\n');
  await put();
  await assert.rejects(awaitWorkflowCatalog(file, 20, options), /Normal catalog preparation failed/u);
  const faulted = { ...options, expectedFailure: { mode: 'store-unavailable', expectedErrorCode: 'STATE_UNAVAILABLE' } };
  assert.equal((await awaitWorkflowCatalog(file, 20, faulted)).observedErrorCode, 'STATE_UNAVAILABLE');
  for (const change of [{ status: 'completed' }, { status: 'cancelled' }, { errorCode: 'SOURCE_SDK_UNAVAILABLE' }, { sdkStarted: false }]) {
    await put(start, { ...end, ...change }); await assert.rejects(awaitWorkflowCatalog(file, 20, faulted));
  }
  for (const change of [{ source_id: 'other' }, { library: 'different' }, { operation: 'read' }]) {
    await put({ ...start, ...change }); await assert.rejects(awaitWorkflowCatalog(file, 20, faulted), /required terminal state/u);
  }
});

test('a declared Store outage needs sealed probe artifacts and the still-active owned physical blocker', async () => {
  const root = await mkdtemp(join(tmpdir(), 'workflow-store-barrier-')), state = join(root, 'state');
  const record = async (name, value) => {
    const path = join(root, name), bytes = Buffer.from(JSON.stringify(value)); await writeFile(path, bytes);
    return { path, sha256: createHash('sha256').update(bytes).digest('hex'), bytes: bytes.length };
  };
  const fixture = { root, ownership: { token: 'owned-token' }, faults: [] }, bindings = { private: { fixture } };
  assert.equal(await workflowCatalogFault(bindings, state), undefined);
  const marker = { fixtureFault: fixture.ownership.token, restoreFrom: join(root, 'quarantine') };
  const blocker = await record('marker.json', marker); await writeFile(state, JSON.stringify(marker));
  const selected = { owner: 'owner', snapshot_id: 'snapshot' };
  const fault = { mode: 'store-unavailable', source: state, target: marker.restoreFrom, status: 'active',
    probe: { roots: { NTN_SKILLS_HOME: state }, selected }, proof: {
      before: { status: 'passed', command: await record('before.json', { ok: true }), observed: { ...selected, totalRequests: 0, remoteWrites: 'none' } },
      after: { status: 'failed', expected: true, code: 'STATE_UNAVAILABLE', details: { phase: 'sqlite_state', native_code: 'ENOTDIR' }, command: await record('after.json', { ok: false }) },
      blocker: { kind: 'regular-file', observedPath: state, readPath: join(state, 'state.sqlite'), readError: 'ENOTDIR', artifact: blocker },
    } };
  fixture.faults.push(fault);
  assert.equal((await workflowCatalogFault(bindings, state)).expectedErrorCode, 'STATE_UNAVAILABLE');
  await writeFile(state, 'another owner'); await assert.rejects(workflowCatalogFault(bindings, state));
  await writeFile(state, JSON.stringify(marker));
  await writeFile(fault.proof.after.command.path, '{}'); await assert.rejects(workflowCatalogFault(bindings, state));
  fault.status = 'restored'; assert.equal(await workflowCatalogFault(bindings, state), undefined);
});

test('an explicit parent Node proxy choice reaches both the controller CLI and private Pi environment', () => {
  const settings = { stateRoot: '/owned/state', sourceConfigPath: '/owned/config.json', evidence: '/owned/evidence' };
  assert.equal(agentWorkflowEnvironment({}, settings, ['--use-env-proxy']).NODE_USE_ENV_PROXY, '1');
  assert.equal(agentWorkflowEnvironment({ NODE_USE_ENV_PROXY: '0' }, settings, ['--use-env-proxy']).NODE_USE_ENV_PROXY, '0');
  assert.equal(agentWorkflowEnvironment({ NODE_USE_ENV_PROXY: '1' }, settings, []).NODE_USE_ENV_PROXY, '1');
  assert.equal(agentWorkflowEnvironment({ HTTPS_PROXY: 'http://127.0.0.1:7777' }, settings, []).NODE_USE_ENV_PROXY, undefined);
});

const contentScenario = { fixture: { environment: { catalog: 'normal', mcpAuthorization: 'cli-login' } },
  turns: [{ expect: [{ kind: 'content-search' }] }] };
async function authorizationFixture(t, body) {
  const fixture = await temporaryFixture(t), cli = join(fixture.root, 'fixture-cli.mjs');
  // A real subprocess fixture proves isolation and lifecycle only. It performs no OAuth or network I/O.
  const state = { connectionId: 'fixture-connection', grantEpoch: 'fixture-epoch', oauth: 'ready', tokenSource: 'none', registered: true };
  const text = body ?? 'console.log(JSON.stringify({ok:true,mcp:' + JSON.stringify(state) + ',args:process.argv.slice(2),configRoot:process.env.NTN_SKILLS_CONFIG_HOME}));';
  await writeFile(cli, text);
  const expectedCli = { path: cli, realpath: await realpath(cli), bytes: Buffer.byteLength(text), sha256: createHash('sha256').update(text).digest('hex') };
  const env = agentWorkflowEnvironment({ PATH: process.env.PATH, HOME: process.env.HOME }, {
    stateRoot: join(fixture.root, 'private-state'), sourceConfigPath: join(fixture.root, 'source.json'), evidence: fixture.root }, []);
  return { fixture, options: { cli, cwd: fixture.projectRoot, env, evidence: fixture.root, expectedCli } };
}

test('metadata and unspecified workflows perform no authorization setup', async () => {
  assert.deepEqual(await prepareWorkflowMcpAuthorization({ fixture: {}, turns: [] }, {}), { status: 'not_required' });
});

test('declared content setup uses the frozen CLI and independent public status readback in private roots', async t => {
  const { fixture, options } = await authorizationFixture(t);
  const result = await prepareWorkflowMcpAuthorization(contentScenario, options);
  assert.equal(result.status, 'passed'); assert.equal(result.actor, 'fixture-controller');
  assert.equal(result.mcpHttpAttempts, null); assert.equal(result.commands.length, 2);
  assert.deepEqual(result.commands[0].argv.slice(2), ['auth', 'mcp', 'login', '--no-browser']);
  assert.deepEqual(result.commands[1].argv.slice(2), ['auth', 'mcp', 'status']);
  assert.ok(result.commands.every(command => command.exitCode === 0 && Number.isSafeInteger(command.pid)));
  const login = JSON.parse(await readFile(result.commands[0].stdout.path, 'utf8'));
  assert.equal(login.configRoot, join(fixture.root, 'private-state/config'));
  assert.equal((await access(join(fixture.root, 'mcp-authorization/result.json')).then(() => true)), true);
});

test('MCP setup rejects unrelated scenarios, ordinary state roots and inherited tokens before spawning', async t => {
  const { options } = await authorizationFixture(t);
  await assert.rejects(prepareWorkflowMcpAuthorization({ ...contentScenario, turns: [] }, options), /explicit content-search/u);
  await assert.rejects(prepareWorkflowMcpAuthorization(contentScenario, { ...options, env: { ...options.env, NTN_SKILLS_CONFIG_HOME: '/normal/config' } }), /private run roots/u);
  await assert.rejects(prepareWorkflowMcpAuthorization(contentScenario, { ...options, env: { ...options.env, NOTION_MCP_TOKEN: 'fixture-secret' } }), /inherited MCP token/u);
  await assert.rejects(access(join(options.evidence, 'mcp-authorization')), { code: 'ENOENT' });
});

test('cancelled or failed CLI preparation retains evidence and cannot start a successful journey', async t => {
  for (const [name, body, timeout] of [['failure', 'process.exit(7);', 10000], ['timeout', 'setInterval(()=>{},1000);', 100]]) await t.test(name, async t => {
    const { options } = await authorizationFixture(t, body);
    await assert.rejects(prepareWorkflowMcpAuthorization(contentScenario, options, { loginTimeoutMs: timeout }), /did not complete/u);
    const result = JSON.parse(await readFile(join(options.evidence, 'mcp-authorization/result.json'), 'utf8'));
    assert.equal(result.status, 'failed'); assert.equal(result.commands.length, 1);
    assert.equal(result.commands[0].timedOut, name === 'timeout');
  });
});


test('workflow owner evidence binds an unchanged ordinary relative or absolute package slot and preserves its spelling', async t => {
  for (const kind of ['relative', 'absolute']) await t.test(kind, async t => {
    const fixture = await temporaryFixture(t), evidence = join(fixture.root, 'evidence'), agentDir = join(fixture.root, '.pi/agent');
    const brokerRoot = join(fixture.root, 'repo/packages/context-broker');
    await Promise.all([evidence, agentDir].map(path => mkdir(path, { recursive: true })));
    const source = kind === 'relative' ? relative(agentDir, brokerRoot) : brokerRoot;
    const settingsPath = join(agentDir, 'settings.json'), raw = JSON.stringify({ packages: ['npm:another-package', { source }] });
    await writeFile(settingsPath, raw);
    const settingsIdentity = { path: settingsPath, realpath: await realpath(settingsPath), bytes: Buffer.byteLength(raw),
      sha256: createHash('sha256').update(raw).digest('hex') };
    await writeFile(join(evidence, 'started.json'), JSON.stringify({ before: { settings: settingsIdentity } }));
    await writeFile(join(evidence, 'config.json'), JSON.stringify({ brokerRoot, packageIndex: 1 }));
    const registration = { reusesRegisteredBroker: true, packageIndex: 1, source };
    const before = structuredClone(registration);
    const implementation = await workflowImplementationEvidence(evidence, { registration, settingsIdentity });
    const bindingBytes = await readFile(implementation.ordinaryInstallationArtifact.path), binding = JSON.parse(bindingBytes);
    assert.equal(implementation.ordinaryInstallationArtifact.sha256, createHash('sha256').update(bindingBytes).digest('hex'));
    assert.equal(binding.kind, 'ordinary-pi-package-binding'); assert.equal(binding.settingsDirectory, dirname(settingsPath));
    assert.deepEqual(binding.settings, settingsIdentity);
    assert.deepEqual(binding.package, { index: 1, count: 2, source });
    assert.equal(await readFile(settingsPath, 'utf8'), raw); assert.deepEqual(registration, before);
    assert.equal(implementation.candidateArtifact.path, join(evidence, 'started.json'));
    assert.equal(implementation.configArtifact.path, join(evidence, 'config.json'));
  });
});

test('workflow owner capture rejects changed ordinary settings and skips the binding for a project candidate', async t => {
  const fixture = await temporaryFixture(t), evidence = join(fixture.root, 'evidence'); await mkdir(evidence);
  for (const name of ['started.json', 'config.json']) await writeFile(join(evidence, name), '{}');
  const settingsPath = join(fixture.root, 'settings.json'), raw = '{"packages":["../broker"]}';
  await writeFile(settingsPath, raw);
  const settingsIdentity = { path: settingsPath, realpath: await realpath(settingsPath), bytes: Buffer.byteLength(raw),
    sha256: createHash('sha256').update(raw).digest('hex') };
  await writeFile(settingsPath, '{"packages":["../different-broker"]}');
  await assert.rejects(workflowImplementationEvidence(evidence, { settingsIdentity,
    registration: { reusesRegisteredBroker: true, packageIndex: 0, source: '../broker' } }), /Ordinary settings changed/);
  const implementation = await workflowImplementationEvidence(evidence, { registration: { reusesRegisteredBroker: false } });
  assert.equal(implementation.ordinaryInstallationArtifact, undefined);
  await assert.rejects(readFile(join(evidence, 'ordinary-installation.json')), { code: 'ENOENT' });
});

test('tool history seals original task, source and SDK response artifacts per segment without reading materialized resources', async () => {
  const root = await mkdtemp(join(tmpdir(), 'workflow-tool-history-'));
  const segments = [];
  for (const index of [1, 2]) {
    const directory = join(root, 'segment-' + index);
    await mkdir(join(directory, 'sdk-responses'), { recursive: true });
    const files = Object.fromEntries(['tasks', 'source', 'sdk'].map(name => [name, join(directory, name + '.jsonl')]));
    await writeFile(files.tasks, '{"segment":' + index + '}\n');
    await writeFile(files.source, '{"clockId":"segment-' + index + '"}\n');
    await writeFile(files.sdk, ['read', 'list'].map(operation => JSON.stringify({ phase: 'sdk-end', operation, requestId: operation + '-' + index,
      responseFile: operation + '-' + index + '.json' })).join('\n') + '\n');
    await writeFile(join(directory, 'sdk-responses', 'read-' + index + '.json'),
      JSON.stringify({ outputEvidence: { path: '/never-open-materialized-output', content: 'already observed' } }));
    await writeFile(join(directory, 'sdk-responses', 'list-' + index + '.json'),
      JSON.stringify({ operation: 'list', requestId: 'list-' + index, value: { records: [], count: 0 } }));
    segments.push({ index, observer: { files } });
  }
  const history = await workflowToolHistory(segments);
  assert.equal(history.version, 1); assert.equal(history.sdkSegments.length, 2);
  for (const [index, segment] of history.sdkSegments.entries()) {
    assert.deepEqual(segment.tasks, history.artifacts[index]);
    for (const artifact of [segment.tasks, segment.source, segment.sdk, ...segment.responses.map(row => row.artifact)]) {
      const bytes = await readFile(artifact.path);
      assert.equal(artifact.sha256, createHash('sha256').update(bytes).digest('hex'));
      assert.equal(artifact.bytes, bytes.length);
    }
    assert.deepEqual(segment.responses.map(row => row.requestId), ['read-' + (index + 1), 'list-' + (index + 1)]);
  }
});

test('workflow seals every original service, host and SDK artifact only after the consumer window closes', async () => {
  const evidence = await mkdtemp(join(tmpdir(), 'workflow-closed-consumer-'));
  const control = join(evidence, 'observation-1'), hostDirectory = join(control, 'host-process'), consumer = join(evidence, 'consumer');
  for (const path of [hostDirectory, consumer, join(control, 'sdk-responses')]) await mkdir(path, { recursive: true });
  const files = { source: join(control, 'source.jsonl'), sdk: join(control, 'sdk.jsonl') };
  for (const name of ['started.json', 'source-config.json']) await writeFile(join(evidence, name), '{"original":true}\n');
  await writeFile(join(evidence, 'owned-processes.jsonl'), '{"event":"spawn","pid":10}\n');
  await writeFile(files.source, '{"original":"source"}\n');
  await writeFile(files.sdk, '{"phase":"sdk-end","operation":"consume","requestId":"call","responseFile":"call.json"}\n');
  await writeFile(join(control, 'sdk-responses/call.json'), '{"metrics":null}\n');
  await writeFile(join(hostDirectory, 'observer-10.jsonl'), '{"pid":10}\n');
  await writeFile(join(hostDirectory, 'observer-11.jsonl'), '{"pid":11}\n');
  await writeFile(join(consumer, 'observer-40.jsonl'), '{"pid":40}\n');
  const result = { evidence, runId: 'owned-run', segments: [{ pid: 10, args: ['-ns'], observer: { files, hostDirectory } }] };
  await assert.rejects(sealWorkflowConsumerWindow(result), { code: 'ENOENT' });
  await assert.rejects(readFile(join(evidence, 'closed-consumer-window.json')), { code: 'ENOENT' });
  await writeFile(join(consumer, 'consumer-window.json'), '{"close":{"code":0,"signal":null}}\n');
  const artifact = await sealWorkflowConsumerWindow(result), manifest = JSON.parse(await readFile(artifact.path, 'utf8'));
  assert.equal(manifest.windowId, 'owned-run'); assert.equal(manifest.segments[0].http.length, 2);
  assert.deepEqual(manifest.segments[0].args, ['--mode', 'rpc', '-ns']);
  for (const binding of [artifact, manifest.candidate, manifest.consumer, manifest.sourceConfiguration, manifest.ownedProcesses,
    ...manifest.consumerHttp, ...manifest.segments.flatMap(segment => [segment.source, segment.sdk, ...segment.http, ...segment.responses.map(row => row.artifact)])]) {
    const bytes = await readFile(binding.path);
    assert.equal(binding.bytes, bytes.length); assert.equal(binding.sha256, createHash('sha256').update(bytes).digest('hex'));
  }
  await assert.rejects(sealWorkflowConsumerWindow(result), { code: 'EEXIST' });
});

test('native catalog evidence retains the exact local V response and original SDK caller', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'workflow-local-view-'))), directory = join(root, 'sdk-responses');
  await mkdir(directory);
  const sdk = join(root, 'sdk.jsonl'), response = join(directory, 'call.json');
  const value = { version: 2, transport: 'sdk', requestId: 'call', operation: 'local-reserve', status: 'completed',
    resultObserved: true, value: { view: { version: 1, scope: 'a'.repeat(64), library_id: rootA, entries: [] } } };
  await writeFile(response, JSON.stringify(value));
  const end = { phase: 'sdk-end', requestId: 'call', operation: 'local-reserve', status: 'completed', resultObserved: true,
    pid: 42, responseFile: 'call.json', monotonic_ns: '200' };
  await writeFile(sdk, JSON.stringify(end) + '\n');
  const start = { phase: 'started', kind: 'sdk', requestId: 'sdk:42:call', operation: 'local-reserve', pid: 42,
    source_id: 'notion', library: rootA };
  const segment = { observer: { files: { sdk } }, source: { events: [start] } };
  const [observed] = await workflowLocalViews(segment);
  assert.equal(observed.completedNs, '200'); assert.equal(observed.sourceId, 'notion'); assert.equal(observed.library, rootA);
  assert.equal(observed.pid, 42); assert.equal(observed.artifact.path, response);
  assert.equal(observed.artifact.sha256, createHash('sha256').update(await readFile(response)).digest('hex'));
  start.pid = 43;
  await assert.rejects(workflowLocalViews(segment));
  start.pid = 42;
  await writeFile(sdk, JSON.stringify({ ...end, responseFile: '../foreign.json' }) + '\n');
  await assert.rejects(workflowLocalViews(segment));
});
