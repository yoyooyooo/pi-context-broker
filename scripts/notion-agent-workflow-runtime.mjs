import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { access, lstat, mkdir, mkdtemp, open, readFile, readdir, realpath, writeFile } from 'node:fs/promises';
import { homedir, hostname } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { startRpc } from '../packages/context-broker/scripts/context-broker-rpc-harness.mjs';
import { resolveHost } from '../packages/context-broker/scripts/context-broker-e2e-fixture.mjs';
import { loadAgentCorpus, bindAgentScenario, bindAgentTurn, checkAgentContractCoverage } from './notion-agent-scenarios.mjs';
import { consumptionCostExtensionSource, readConsumptionCostEvents } from './skill-consumption-cost.mjs';
import { providerTransportExtensionSource, readProviderTransport } from './skill-consumption-provider.mjs';
import { sourceObserverPreloadSource, readSourceObservation, sourceOwnerExpression, explicitConsumerIdentity } from './skill-consumption-source-observer.mjs';
import { readNotionAgentCliProcesses } from './notion-agent-cli-process.mjs';
import { observeGraphSdk } from './notion-skill-graph-model-evidence.mjs';
import { safeRequestMetrics } from './notion-request-metrics.mjs';
import { verifyArchiveInstallation, verifyBundledRuntime } from './verify-package-closure.mjs';
import { fileInventory, selectedCliInputs, verifyInventory } from './next-build-identity.mjs';
import { verifyCurrentBuild, verifyNextSource } from './verify-next-worktrees.mjs';
import { candidateSourceConfig, inspectCandidatePackageRegistration, candidatePayloadBodies, candidateTaskExtensionSource, candidateTransportCoverage, observeCandidateConsumer, finishCandidateConsumer } from './verify-pi-daily-candidate.mjs';
import { dailyObserverPreloadSource, observedDailyHostProcess, observedRows, ownedPiProcesses } from './pi-host-observation.mjs';

// This is an implementation of the existing candidate entry, not another host
// driver. Pi is always started and controlled by the shared native RPC helper.
const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const sha = value => createHash('sha256').update(value).digest('hex');
const json = async path => JSON.parse(await readFile(path, 'utf8'));
const exists = path => access(path).then(() => true, () => false);
const inside = (base, path) => { const part = relative(base, path); return part === '' || part !== '..' && !part.startsWith('..' + sep) && !isAbsolute(part); };
const save = (path, value) => writeFile(path, JSON.stringify(value, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
const identity = async path => { const bytes = await readFile(path); return { path, realpath: await realpath(path), bytes: bytes.length, sha256: sha(bytes) }; };
const rows = async path => {
  if (!await exists(path)) return [];
  const text = await readFile(path, 'utf8'), end = text.lastIndexOf('\n');
  return end < 0 ? [] : text.slice(0, end).split('\n').filter(Boolean).map(JSON.parse);
};
const time = row => BigInt(row.monotonicNs ?? row.monotonic_ns ?? '0');
const slice = (events, start, end) => events.filter(row => time(row) >= BigInt(start) && time(row) <= BigInt(end));

export async function workflowImplementationEvidence(evidence, { registration, settingsIdentity }) {
  const implementation = { version: 1, candidateArtifact: await identity(join(evidence, 'started.json')),
    configArtifact: await identity(join(evidence, 'config.json')) };
  if (registration.reusesRegisteredBroker) {
    // Preserve the source spelling reported by Pi. User package paths resolve
    // from settings.json, while a private candidate uses its project binding.
    assert.deepEqual(await identity(settingsIdentity.path), settingsIdentity, 'Ordinary settings changed before owner capture');
    const settings = await json(settingsIdentity.path), packages = settings.packages;
    const selected = packages?.[registration.packageIndex];
    assert.ok(Array.isArray(packages) && Number.isSafeInteger(registration.packageIndex) && registration.packageIndex >= 0
      && registration.packageIndex < packages.length, 'Ordinary owner needs the selected settings slot');
    assert.equal(typeof selected === 'string' ? selected : selected?.source, registration.source,
      'Ordinary package source changed before owner capture');
    const path = join(evidence, 'ordinary-installation.json');
    await save(path, { version: 1, kind: 'ordinary-pi-package-binding', settingsDirectory: dirname(settingsIdentity.path),
      settings: settingsIdentity, package: { index: registration.packageIndex, count: packages.length, source: registration.source } });
    implementation.ordinaryInstallationArtifact = await identity(path);
  }
  return implementation;
}

export function workflowSourceSlice(events, startedNs, endedNs) {
  const ids = new Set(events.filter(row => row.phase === 'started' && time(row) <= BigInt(endedNs) &&
    events.some(end => end.phase === 'completed' && end.requestId === row.requestId && time(end) >= BigInt(startedNs))).map(row => row.requestId));
  return events.filter(row => ids.has(row.requestId) || !row.requestId && time(row) >= BigInt(startedNs) && time(row) <= BigInt(endedNs));
}

export async function workflowCatalogFault(bindings, ownedStateRoot) {
  const fixture = bindings.private.fixture;
  const faults = (fixture.faults ?? []).filter(fault => fault.mode === 'store-unavailable' && fault.source === ownedStateRoot && fault.status === 'active');
  assert.ok(faults.length <= 1, 'Only one verified outage may own the runtime Store');
  if (!faults.length) return undefined;
  const fault = faults[0], proof = fault.proof;
  assert.equal(fault.probe?.roots?.NTN_SKILLS_HOME, ownedStateRoot);
  assert.equal(proof?.before?.status, 'passed');
  assert.deepEqual(proof.before.observed, { ...fault.probe.selected, totalRequests: 0, remoteWrites: 'none' });
  assert.equal(proof?.after?.status, 'failed'); assert.equal(proof.after.expected, true);
  assert.equal(proof.after.code, 'STATE_UNAVAILABLE');
  assert.equal(proof.after.details?.phase, 'sqlite_state'); assert.equal(proof.after.details?.native_code, 'ENOTDIR');
  assert.equal(proof?.blocker?.kind, 'regular-file'); assert.equal(proof.blocker.observedPath, ownedStateRoot);
  assert.equal(proof.blocker.readPath, join(ownedStateRoot, 'state.sqlite')); assert.equal(proof.blocker.readError, 'ENOTDIR');
  for (const artifact of [proof.before.command, proof.after.command, proof.blocker.artifact]) {
    assert.ok(artifact && inside(fixture.root, artifact.path), 'Fault proof must belong to the owned fixture');
    const actual = await identity(artifact.path); assert.equal(actual.sha256, artifact.sha256); assert.equal(actual.bytes, artifact.bytes);
  }
  const blocker = await lstat(ownedStateRoot);
  assert.ok(blocker.isFile() && !blocker.isSymbolicLink(), 'The runtime Store outage is no longer active');
  assert.equal((await identity(ownedStateRoot)).sha256, proof.blocker.artifact.sha256);
  assert.deepEqual(await json(ownedStateRoot), { fixtureFault: fixture.ownership.token, restoreFrom: fault.target });
  await assert.rejects(readFile(join(ownedStateRoot, 'state.sqlite')), { code: 'ENOTDIR' });
  return { mode: 'store-unavailable', expectedErrorCode: 'STATE_UNAVAILABLE', proof };
}

export async function awaitWorkflowCatalog(file, timeoutMs, { sourceId, library, expectedFailure } = {}) {
  const startedAt = performance.now();
  while (performance.now() - startedAt < timeoutMs) {
    const events = await rows(file);
    const starts = events.filter(row => row.phase === 'started' && row.kind === 'sdk' && ['local-reserve', 'local-view'].includes(row.operation) &&
      row.source_id === sourceId && typeof row.library === 'string' && row.library.replaceAll('-', '') === library.replaceAll('-', ''));
    const completed = events.find(row => row.phase === 'completed' && starts.some(start => start.requestId === row.requestId));
    if (completed) {
      if (expectedFailure) {
        assert.equal(expectedFailure.mode, 'store-unavailable'); assert.equal(expectedFailure.expectedErrorCode, 'STATE_UNAVAILABLE');
        assert.equal(completed.status, 'failed', 'The verified outage must fail the actual SDK catalog request');
        assert.equal(completed.sdkStarted, true, 'The actual SDK must reach the faulted Store');
        assert.equal(completed.errorCode, expectedFailure.expectedErrorCode, 'The actual catalog failed for another reason');
      } else assert.equal(completed.status, 'completed', 'Normal catalog preparation failed');
      return { requestId: completed.requestId, completedNs: completed.monotonicNs, waitedMs: performance.now() - startedAt,
        ...(expectedFailure ? { ...expectedFailure, observedStatus: completed.status, observedErrorCode: completed.errorCode } : {}) };
    }
    await new Promise(resolveDelay => setTimeout(resolveDelay, 100));
  }
  throw new Error('Source catalog did not reach its required terminal state within the bounded startup window');
}

async function command(argv, cwd) {
  return new Promise((resolveCommand, reject) => {
    const child = spawn(argv[0], argv.slice(1), { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '';
    child.stdout.on('data', value => { out += value; }); child.stderr.on('data', value => { err += value; });
    child.once('error', reject);
    child.once('close', code => code === 0 ? resolveCommand(out.trimEnd()) : reject(new Error(argv[0] + ' failed: ' + err.slice(-2000))));
  });
}

export function agentWorkflowArgs(config, sessions, extensions) {
  assert.equal(config.model, 'magpie/group/worker', 'Real Agent workflows require magpie/group/worker');
  assert.equal(config.thinkingLevel, 'high');
  assert.ok(['daily', 'no-native-skills'].includes(config.profile), 'Use daily or no-native-skills');
  return [...(config.profile === 'no-native-skills' ? ['-ns'] : []), '--approve', '--session-dir', sessions,
    '--provider', 'magpie', '--model', 'group/worker', '--thinking', 'high', ...extensions.flatMap(path => ['-e', path])];
}

/** Bind retained temporary files and disclose the convention through native project context. */
export async function prepareWorkflowTemporaryEnvironment(fixture, env) {
  assert.equal(await realpath(fixture.root), fixture.root, 'Fixture root cannot be a symlink');
  const ownership = await json(join(fixture.root, 'ownership.json'));
  assert.equal(ownership.root, fixture.root); assert.equal(ownership.runId, fixture.runId);
  assert.ok(typeof fixture.ownership.token === 'string' && fixture.ownership.token.length > 0);
  assert.equal(ownership.token, fixture.ownership.token);
  assert.equal(ownership.temporaryRoot, join(fixture.root, 'temporary'), 'Prepare a fixture with owned temporary evidence before running');
  assert.equal(fixture.ownership.temporaryRoot, ownership.temporaryRoot);
  assert.equal(await realpath(ownership.temporaryRoot), ownership.temporaryRoot, 'Temporary evidence cannot be a symlink');
  assert.ok((await lstat(ownership.temporaryRoot)).isDirectory());
  assert.equal(fixture.projectRoot, join(fixture.root, 'project'), 'Use the owned project for temporary-file context');
  assert.equal(await realpath(fixture.projectRoot), fixture.projectRoot, 'The owned project cannot be a symlink');
  for (const name of ['AGENTS.override.md', 'AGENTS.md', 'AGENTS.MD', 'CLAUDE.md', 'CLAUDE.MD']) {
    const present = await lstat(join(fixture.projectRoot, name)).then(() => true, error => {
      if (error.code === 'ENOENT') return false;
      throw error;
    });
    assert.equal(present, false, 'Do not replace or shadow existing project context');
  }
  const path = join(fixture.projectRoot, 'AGENTS.md');
  await writeFile(path, '# Temporary work files\n\n'
    + 'Keep temporary work files under the supplied TMPDIR and preserve exact inputs needed to repeat or continue an operation.\n'
    + 'For shell work, use an explicit template such as `mktemp -d "${TMPDIR%/}/work.XXXXXX"`; on macOS, bare `mktemp -d` may ignore TMPDIR.\n'
    + 'Leave these files in place after the task for later review or continuation.\n', { flag: 'wx', mode: 0o600 });
  return { env: { ...env, TMPDIR: ownership.temporaryRoot }, projectContext: await identity(path) };
}

export function agentWorkflowEnvironment(inherited, { stateRoot, sourceConfigPath, evidence }, nodeExecArgv = process.execArgv) {
  // Child Node processes do not inherit their parent's execArgv. Preserve an
  // explicit standard proxy opt-in for both controller CLI setup and Pi.
  const proxy = inherited.NODE_USE_ENV_PROXY === undefined && nodeExecArgv.includes('--use-env-proxy') ? { NODE_USE_ENV_PROXY: '1' } : {};
  const env = { ...inherited, ...proxy, CONTEXT_BROKER_CONFIG: sourceConfigPath, NTN_SKILLS_HOME: join(stateRoot, 'state'),
    NTN_SKILLS_CONFIG_HOME: join(stateRoot, 'config'), NTN_SKILLS_CACHE_HOME: join(stateRoot, 'cache'), NTN_SKILLS_DATA_HOME: join(stateRoot, 'data'),
    NTN_SKILLS_SCHEDULER_ROOT: join(stateRoot, 'scheduler'),
    NTN_SKILLS_REQUEST_TRACE_LIMIT: '10000', BROKER_E2E_PROCESS_LEDGER: join(evidence, 'owned-processes.jsonl') };
  delete env.NTN_SKILLS_DEV_ROOT;
  return env;
}

/** Controller setup owns only this run's roots. RPC never receives an OAuth presenter. */
export async function prepareWorkflowMcpAuthorization(scenario, { cli, node = process.execPath, cwd, env, evidence, expectedCli },
  { loginTimeoutMs = 300000 } = {}) {
  if (scenario.fixture.environment?.mcpAuthorization === undefined) return { status: 'not_required' };
  assert.equal(scenario.fixture.environment.mcpAuthorization, 'cli-login');
  assert.ok(scenario.turns.some(turn => turn.expect.some(expected => expected.kind === 'content-search')),
    'Only an explicit content-search scenario may authorize MCP');
  assert.ok(Number.isSafeInteger(loginTimeoutMs) && loginTimeoutMs > 0 && loginTimeoutMs <= 300000);
  assert.ok(isAbsolute(cli) && isAbsolute(node) && isAbsolute(cwd) && isAbsolute(evidence));
  for (const key of ['NTN_SKILLS_HOME', 'NTN_SKILLS_CONFIG_HOME', 'NTN_SKILLS_CACHE_HOME', 'NTN_SKILLS_DATA_HOME'])
    assert.ok(isAbsolute(env[key] ?? '') && inside(evidence, env[key]), 'MCP setup requires the new private run roots');
  assert.ok(!env.NOTION_MCP_TOKEN?.trim(), 'Explicit login must not reuse an inherited MCP token');
  assert.deepEqual(await identity(cli), expectedCli, 'The frozen public CLI changed before authorization');
  const directory = join(evidence, 'mcp-authorization'); await mkdir(directory, { mode: 0o700 });
  const result = { version: 1, actor: 'fixture-controller', scope: 'pre-agent-mcp-authorization', status: 'running',
    startedAt: new Date().toISOString(), cli: expectedCli, node: await identity(node),
    statePolicy: 'new-owned-run-roots; no credential files read or copied', loginTimeoutMs, commands: [],
    mcpHttpAttempts: null, notClaimed: 'agent discovery, foreground Pi OAuth, or remote HTTP accounting' };
  await save(join(directory, 'started.json'), result);
  const run = async (name, args, timeoutMs) => {
    const stdout = join(directory, name + '.stdout'), stderr = join(directory, name + '.stderr');
    const out = await open(stdout, 'wx', 0o600), err = await open(stderr, 'wx', 0o600);
    const command = { argv: [node, cli, ...args], startedAt: new Date().toISOString(), timeoutMs };
    try {
      Object.assign(command, await new Promise(resolveCommand => {
        let timedOut = false, force, timer;
        const child = spawn(node, [cli, ...args], { cwd, env, stdio: ['ignore', out.fd, err.fd] });
        child.once('spawn', () => { command.pid = child.pid; });
        const finish = outcome => { clearTimeout(timer); clearTimeout(force); resolveCommand({ ...outcome, timedOut }); };
        child.once('error', () => finish({ exitCode: null, signal: null, spawnError: true }));
        child.once('close', (exitCode, signal) => finish({ exitCode, signal }));
        timer = setTimeout(() => { timedOut = true; child.kill('SIGTERM'); force = setTimeout(() => child.kill('SIGKILL'), 2000); }, timeoutMs);
      }));
    } finally { await out.close(); await err.close(); }
    Object.assign(command, { finishedAt: new Date().toISOString(), stdout: await identity(stdout), stderr: await identity(stderr) });
    result.commands.push(command); await save(join(directory, name + '.json'), command);
    assert.ok(command.exitCode === 0 && !command.timedOut && !command.spawnError, 'Public MCP ' + name + ' did not complete; retain its private setup evidence');
    return json(stdout);
  };
  try {
    // Manual opening keeps setup usable with the reviewer's signed-in browser.
    // The authorization URL stays in this private stderr file, never a subject prompt.
    const login = await run('login', ['auth', 'mcp', 'login', '--no-browser'], loginTimeoutMs);
    const readback = await run('status', ['auth', 'mcp', 'status'], 10000);
    assert.equal(login.ok, true); assert.equal(readback.ok, true);
    assert.equal(readback.mcp?.oauth, 'ready'); assert.equal(readback.mcp.tokenSource, 'none');
    assert.equal(readback.mcp.registered, true);
    assert.ok(typeof readback.mcp.connectionId === 'string' && readback.mcp.connectionId.length > 0 &&
      typeof readback.mcp.grantEpoch === 'string' && readback.mcp.grantEpoch.length > 0);
    assert.equal(login.mcp?.connectionId, readback.mcp.connectionId); assert.equal(login.mcp?.grantEpoch, readback.mcp.grantEpoch);
    result.connection = { id: readback.mcp.connectionId, grantEpoch: readback.mcp.grantEpoch };
    result.status = 'passed';
  } catch (error) {
    result.status = 'failed'; result.error = { code: error.code ?? 'MCP_SETUP_FAILED', message: 'Public CLI authorization setup did not complete' };
    throw error;
  } finally {
    assert.deepEqual(await identity(cli), expectedCli, 'The frozen public CLI changed during authorization');
    result.finishedAt = new Date().toISOString(); await save(join(directory, 'result.json'), result);
  }
  return { ...result, artifact: await identity(join(directory, 'result.json')) };
}

export async function workflowHostLoader(host, owned, observed, args) {
  const hostProcess = observedDailyHostProcess(host, owned, observed, args, { complete: false });
  for (const file of [hostProcess.entry, hostProcess.package.manifest])
    assert.deepEqual(await identity(file.path), file, 'The observed Pi entry or package changed before loading its dependencies');
  const require = createRequire(hostProcess.entry.realpath), loaderArtifact = await identity(require.resolve('jiti'));
  const { createJiti } = require('jiti');
  assert.equal(typeof createJiti, 'function', 'The actual Pi package must provide its Jiti loader');
  return { hostProcess, loaderArtifact, createJiti };
}

export function agentWorkflowProjectSettings(settings, scenario) {
  const budgets = new Set(scenario.turns.flatMap(turn => (turn.before ?? [])
    .filter(event => event.kind === 'compact' && event.keepRecentTokens !== undefined).map(event => event.keepRecentTokens)));
  assert.ok(budgets.size <= 1, 'A session must use one declared compaction retention budget');
  if (!budgets.size) return structuredClone(settings);
  const keepRecentTokens = [...budgets][0];
  assert.ok(Number.isSafeInteger(keepRecentTokens) && keepRecentTokens > 0);
  return { ...structuredClone(settings), compaction: { ...settings.compaction, keepRecentTokens } };
}

export async function bindPairedWorkflowEvidence(bindings, brokerRoot, scenario) {
  const expectedBodies = new Set((scenario?.turns ?? []).flatMap(turn => turn.expect)
    .filter(expect => expect.kind === 'body').map(expect => expect.body));
  for (const name of ['maintain', 'sync']) {
    const object = 'paired-' + name, body = object + '@A/SKILL.md';
    if (!expectedBodies.has(body)) continue;
    const path = join(brokerRoot, 'dist/builtin-skills/ntn-skills-' + name, 'SKILL.md');
    const file = await identity(path);
    assert.equal(bindings.private.objects[object], undefined, 'The paired package owner is reserved for the actual loaded candidate');
    assert.equal(bindings.private.bodies[body], undefined, 'The paired package body is reserved for the actual loaded candidate');
    bindings.private.objects[object] = { kind: 'local', name: 'ntn-skills-' + name, path,
      owner: 'package:' + file.realpath, currentVersion: 'A', versions: { A: { bodyKeys: [body] } } };
    bindings.private.bodies[body] = { ...file, observedPath: path, object, version: 'A',
      resourcePath: 'SKILL.md', origin: 'paired-package' };
  }
}

/** Installed packages and the verifier's exact next sources have separate owners. */
export async function verifyWorkflowInstallation(config) {
  const spec = config.verification;
  assert.ok(spec && typeof spec === 'object', 'Bind the workflow to exact next verification sources and its paired build');
  assert.deepEqual(Object.keys(spec).sort(), ['archives', 'build', 'sources']);
  assert.deepEqual(Object.keys(spec.sources ?? {}).sort(), ['broker', 'cli']);
  assert.deepEqual(Object.keys(spec.archives ?? {}).sort(), ['broker', 'cli']);
  assert.deepEqual(Object.keys(spec.build ?? {}).sort(), ['path', 'sha256']);
  assert.ok(isAbsolute(spec.build.path) && /^[a-f0-9]{64}$/u.test(spec.build.sha256));
  const buildArtifact = await identity(spec.build.path);
  assert.equal(buildArtifact.sha256, spec.build.sha256, 'The original paired build receipt changed');
  const pair = await json(buildArtifact.path);
  assert.equal(pair.version, 1); assert.equal(pair.kind, 'paired-build');
  assert.equal(pair.candidate?.mode, 'packed', 'Natural installed workflows require the actual packed pair');
  const sources = [], packages = {};
  for (const repository of ['cli', 'broker']) {
    assert.deepEqual(Object.keys(spec.sources[repository] ?? {}).sort(), ['commit', 'remote', 'root', 'url']);
    assert.ok(typeof spec.sources[repository].url === 'string' && spec.sources[repository].url.length > 0,
      'Bind the actual authoritative remote URL, not a local seed or branch spelling');
    const source = await verifyNextSource(spec.sources[repository]), frozen = pair.sources?.[repository];
    assert.equal(source.commit, frozen?.commit, 'The selected next source is not the paired package source: ' + repository);
    await verifyInventory(source.root, frozen);
    sources.push({ repository, ...source, dirty: false, tree_sha256: frozen.sha256 });
    const candidate = pair.candidate.packages?.[repository];
    assert.equal(candidate?.name, repository === 'cli' ? 'ntn-skills' : 'pi-context-broker');
    assert.ok(isAbsolute(spec.archives[repository]), 'Use the local copy of the exact paired archive');
    const closure = await verifyArchiveInstallation(config[repository + 'Root'], spec.archives[repository], candidate.closure?.archive?.sha256);
    assert.equal(closure.sha256, candidate.closure.sha256, 'The installed archive closure differs from the paired build: ' + repository);
    packages[repository] = { root: await realpath(config[repository + 'Root']), archive: closure.archive,
      sha256: closure.sha256, file_count: closure.file_count };
  }
  const cliSource = sources.find(source => source.repository === 'cli');
  const brokerSource = sources.find(source => source.repository === 'broker');
  const brokerBuild = await verifyCurrentBuild(brokerSource.root, config.brokerRoot, 'broker-build');
  await verifyInventory(config.cliRoot, brokerBuild.selected_cli);
  assert.deepEqual(await fileInventory(config.cliRoot, selectedCliInputs), brokerBuild.selected_cli,
    'The actual installed CLI/SDK is not the Broker selected input');
  assert.equal(brokerBuild.selected_cli.sha256, pair.selected_cli_sha256, 'The paired build selected a different CLI/SDK');
  return { sources, build: buildArtifact, packages,
    contractIndex: await identity(join(cliSource.root, 'verification/skill-domains.json')),
    receiptValidator: await identity(join(cliSource.root, 'verification/run-receipt.mjs')) };
}

async function input(config) {
  assert.equal(config.version, 1); assert.equal(config.scope, 'notion-agent-workflow');
  const fields = ['version', 'scope', 'scenarioFile', 'scenarioId', 'profile', 'bindingsFile', 'brokerRoot', 'cliRoot', 'verification', 'sourceId', 'library', 'additionalLibrary', 'packageIndex', 'evidenceRoot', 'model', 'thinkingLevel', 'timeoutMs', 'catalogTimeoutMs', 'retestOf'];
  assert.ok(Object.keys(config).every(key => fields.includes(key)), 'Unsupported natural workflow configuration field');
  for (const key of ['timeoutMs', 'catalogTimeoutMs']) if (config[key] !== undefined)
    assert.ok(Number.isSafeInteger(config[key]) && config[key] > 0 && config[key] <= 2_147_483_647,
      key + ' must be a positive supported timer duration');
  for (const key of ['scenarioFile', 'bindingsFile', 'brokerRoot', 'cliRoot', 'evidenceRoot']) assert.ok(isAbsolute(config[key]), key + ' must be absolute');
  assert.ok(!inside(root, config.evidenceRoot), 'Keep run evidence outside the checkout');
  agentWorkflowArgs(config, '/sessions', []);
  const corpus = await loadAgentCorpus(config.scenarioFile), bindings = await json(config.bindingsFile);
  const verification = await verifyWorkflowInstallation(config);
  const cliCheckout = verification.sources.find(source => source.repository === 'cli').root;
  const brokerCheckout = verification.sources.find(source => source.repository === 'broker').root;
  assert.equal(brokerCheckout, await realpath(root), 'Run the verifier from the declared exact next Broker checkout');
  assert.equal(await realpath(config.scenarioFile), join(brokerCheckout, 'scripts/notion-agent-scenarios.json'), 'Use the bound next scenario corpus');
  checkAgentContractCoverage(corpus, await json(verification.contractIndex.path));
  // Package paths are controller facts. A connected Notion projection may have
  // identical bytes or a similar Git path, so a basename is not package proof.
  const packagePaths = [join(cliCheckout, 'skills/notion/ntn-skills-maintain'),
    join(config.brokerRoot, 'dist/builtin-skills/ntn-skills-maintain'),
    join(homedir(), '.local/lib/node_modules/ntn-skills/skills/notion/ntn-skills-maintain')];
  const actualPackagePaths = [];
  for (const path of packagePaths) if (await exists(join(path, 'SKILL.md'))) {
    actualPackagePaths.push(path, await realpath(path));
    if (inside(homedir(), path)) actualPackagePaths.push('~/' + relative(homedir(), path));
  }
  if (actualPackagePaths.length) bindings.private.facts['package-maintenance-path'] = { anyOf: [...new Set(actualPackagePaths)] };
  const declared = corpus.scenarios.find(item => item.id === config.scenarioId);
  await bindPairedWorkflowEvidence(bindings, config.brokerRoot, declared);
  const scenario = bindAgentScenario(corpus, config.scenarioId, bindings, { profile: config.profile });
  assert.ok(bindings.private.fixture?.root && bindings.private.fixture?.runId, 'Use a real owned fixture binding');
  assert.equal(bindings.private.fixture.libraryId.replaceAll('-', ''), config.library.replaceAll('-', ''), 'The fixture and candidate must use the same library');
  if (scenario.fixture.kind === 'library-journey') {
    assert.ok(config.additionalLibrary && bindings.private.fixture.libraries, 'Library journeys require two independently prepared roots');
    assert.equal(bindings.private.fixture.libraries.A.library_id, config.library);
    assert.equal(bindings.private.fixture.libraries.B.library_id, config.additionalLibrary.library);
  } else assert.equal(config.additionalLibrary, undefined, 'Additional Sources are reserved for the finite Library journeys');
  return { corpus, bindings, scenario, verification };
}

/** One additional explicitly reviewed root, never discovery of arbitrary Sources. */
export function agentWorkflowSourceConfig(original, options, additionalLibrary) {
  const config = candidateSourceConfig(original, options);
  if (additionalLibrary === undefined) return config;
  assert.deepEqual(Object.keys(additionalLibrary).sort(), ['library', 'sourceId']);
  assert.match(additionalLibrary.sourceId, /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,119}$/u);
  assert.match(additionalLibrary.library, /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/u);
  assert.notEqual(additionalLibrary.library, options.library, 'The additional root must be distinct');
  assert.ok(!config.sources.some(source => source.id === additionalLibrary.sourceId), 'Do not replace an existing Source');
  config.sources.push({ id: additionalLibrary.sourceId, type: 'notion', library: additionalLibrary.library });
  return config;
}

/** Execute the user's public branch command and verify the actual persisted entries. */
export async function selectWorkflowLibrary(rpc, library) {
  assert.match(library, /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/u);
  const before = await rpc.command('get_state'), prior = await rpc.command('get_entries');
  const completion = await rpc.prompt('/context-broker library ' + library);
  assert.equal(completion.agentInvoked, false, 'Library control must not synthesize an Agent turn');
  const after = await rpc.command('get_state'), entries = await rpc.command('get_entries');
  assert.equal(after.sessionId, before.sessionId, 'Public Library selection must stay in the same session');
  const previous = new Set(prior.entries.map(entry => entry.id));
  const appended = entries.entries.filter(entry => !previous.has(entry.id) && entry.customType === 'ntn-skills-library-selection');
  assert.deepEqual(appended.map(entry => entry.data), [
    { version: 1, library, status: 'requested' }, { version: 1, library, status: 'ready' },
  ], 'Public selection did not persist the requested and verified root');
  const byId = new Map(entries.entries.map(entry => [entry.id, entry]));
  let active;
  for (let entry = byId.get(entries.leafId); entry; entry = byId.get(entry.parentId))
    if (entry.customType === 'ntn-skills-library-selection') { active = entry; break; }
  assert.equal(active?.id, appended[1].id, 'The ready Library entry must belong to the active branch');
  return { actor: 'fixture-controller', command: '/context-broker library ' + library, sessionId: after.sessionId,
    priorLeafId: prior.leafId, leafId: entries.leafId, entries: appended, completion };
}

export function workflowSelectedLibrary(config, snapshot) {
  const entries = new Map(snapshot.entries.map(entry => [entry.id, entry]));
  let selected;
  for (let entry = entries.get(snapshot.leafId); entry; entry = entries.get(entry.parentId)) {
    if (entry.customType === 'ntn-skills-library-selection') { selected = entry.data; break; }
  }
  assert.ok(selected === undefined || selected.status === 'ready', 'The active branch Library is not ready');
  const library = selected?.library ?? config.library;
  const sources = [{ sourceId: config.sourceId, library: config.library }, ...(config.additionalLibrary ? [config.additionalLibrary] : [])];
  const matches = sources.filter(source => source.library === library);
  assert.equal(matches.length, 1, 'The branch must select one explicitly reviewed Source');
  return matches[0];
}

export async function planAgentWorkflow(config) {
  if (config.profile === 'native-onboarding') return (await import('./notion-agent-onboarding.mjs')).planOnboardingWorkflow(config);
  const { scenario, verification } = await input(config);
  return workflowPlan(config, scenario, verification);
}

function workflowPlan(config, scenario, verification) {
  const projectOverrides = agentWorkflowProjectSettings({}, scenario);
  return { version: 1, scope: config.scope, status: 'prepared_not_executed', scenario: scenario.id,
    verification,
    contracts: scenario.contract_ids, profile: config.profile, provider: 'magpie', model: 'group/worker', thinkingLevel: 'high',
    turns: scenario.turns.map(turn => ({ id: turn.id, promptSha256: sha(turn.prompt), events: (turn.before ?? []).map(event => event.kind), assertions: turn.expect.map(expect => expect.kind) })),
    preserved: ['normal HOME and global native roots', 'normal extensions and MCP', 'normal Broker local roots', 'original natural prompts'],
    differences: [...(config.profile === 'no-native-skills' ? ['-ns disables default Pi native discovery; Broker local and explicit reads remain'] : []),
      ...(projectOverrides.compaction ? ['Owned project compaction.keepRecentTokens=' + projectOverrides.compaction.keepRecentTokens + '; real RPC compaction and model summarization remain unchanged'] : [])],
    projectOverrides,
    limits: { promptTimeoutMs: config.timeoutMs ?? 1_800_000, consumerSettleTimeoutMs: config.timeoutMs ?? 1_800_000,
      catalogTimeoutMs: config.catalogTimeoutMs ?? 90000 },
    mcpAuthorization: scenario.fixture.environment?.mcpAuthorization === 'cli-login'
      ? { actor: 'fixture-controller', command: ['auth', 'mcp', 'login', '--no-browser'], timeoutMs: 300000, state: 'new-owned-run-roots' }
      : { status: 'not_required' },
    oracle: 'controller-only files; no tools, expected answers or verification Skill inserted into subject prompts',
    scopeBoundary: 'Natural model behavior through ordinary Pi and the verified package, using owned Store/config/session state. Ordinary production Store, service and fleet adoption require their separate actual installation evidence.' };
}

// Seal existing observer outputs from each original process segment. This adds
// no source read: SDK result bytes were already captured at the SDK boundary.
export async function workflowToolHistory(segments) {
  const sdkSegments = [];
  for (const segment of segments) {
    const files = segment.observer.files, tasks = await identity(files.tasks);
    const responses = [];
    for (const end of (await rows(files.sdk)).filter(row => row.phase === 'sdk-end' && ['read', 'local-read', 'list'].includes(row.operation))) {
      const directory = join(dirname(files.sdk), 'sdk-responses'), path = resolve(directory, end.responseFile);
      assert.equal(dirname(path), directory, 'SDK response must stay in its observed segment');
      assert.equal(end.responseFile, end.requestId + '.json', 'Retain the original SDK response filename');
      responses.push({ requestId: end.requestId, artifact: await identity(path) });
    }
    sdkSegments.push({ tasks, sdk: await identity(files.sdk), source: await identity(files.source), responses });
  }
  return { version: 1, artifacts: sdkSegments.map(segment => segment.tasks), sdkSegments };
}

/** Bind the observed local V response to the same host operation and clock. */
export async function workflowLocalViews(segment) {
  const output = [], events = await rows(segment.observer.files.sdk);
  for (const end of events.filter(row => row.phase === 'sdk-end' && row.status === 'completed'
    && ['local-view', 'local-reserve'].includes(row.operation))) {
    assert.equal(end.resultObserved, true);
    const starts = segment.source.events.filter(row => row.phase === 'started' && row.kind === 'sdk'
      && row.requestId === 'sdk:' + end.pid + ':' + end.requestId && row.operation === end.operation);
    assert.equal(starts.length, 1, 'A local View needs its original SDK caller');
    const start = starts[0];
    assert.equal(start.pid, end.pid); assert.ok(typeof start.source_id === 'string' && typeof start.library === 'string');
    const directory = join(dirname(segment.observer.files.sdk), 'sdk-responses');
    const path = resolve(directory, end.responseFile);
    assert.equal(dirname(path), directory); assert.equal(end.responseFile, end.requestId + '.json');
    output.push({ requestId: end.requestId, operation: end.operation, pid: end.pid, completedNs: end.monotonic_ns,
      sourceId: start.source_id, library: start.library, artifact: await identity(path) });
  }
  return output;
}

export async function sealWorkflowConsumerWindow(result) {
  const directory = result.evidence;
  const http = async path => Promise.all((await readdir(path)).filter(name => /^observer-[0-9]+\.jsonl$/u.test(name))
    .sort().map(name => identity(join(path, name))));
  const segments = [];
  for (const segment of result.segments) {
    const responses = [], files = segment.observer.files;
    for (const end of (await rows(files.sdk)).filter(row => row.phase === 'sdk-end')) {
      const responseDirectory = join(dirname(files.sdk), 'sdk-responses'), path = resolve(responseDirectory, end.responseFile);
      assert.equal(dirname(path), responseDirectory); assert.equal(end.responseFile, end.requestId + '.json');
      responses.push({ requestId: end.requestId, artifact: await identity(path) });
    }
    segments.push({ launcherPid: segment.pid, args: ['--mode', 'rpc', ...segment.args],
      source: await identity(files.source), sdk: await identity(files.sdk), responses, http: await http(segment.observer.hostDirectory) });
  }
  const path = join(directory, 'closed-consumer-window.json');
  await save(path, { version: 1, windowId: result.runId, candidate: await identity(join(directory, 'started.json')),
    consumer: await identity(join(directory, 'consumer', 'consumer-window.json')),
    consumerHttp: await http(join(directory, 'consumer')), ownedProcesses: await identity(join(directory, 'owned-processes.jsonl')),
    sourceConfiguration: await identity(join(directory, 'source-config.json')), segments });
  return identity(path);
}

async function writeObservers(control, config, storeRoot, bodies, index) {
  await mkdir(control, { recursive: true, mode: 0o700 });
  const payloads = join(control, 'payloads'), branches = join(control, 'branches'), responses = join(control, 'sdk-responses'), toolResults = join(control, 'tool-results');
  for (const path of [payloads, branches, responses, toolResults]) await mkdir(path, { mode: 0o700 });
  const processDirectory = join(control, 'node-processes'); await mkdir(processDirectory, { mode: 0o700 });
  const files = Object.fromEntries(['cost', 'transport', 'tasks', 'source', 'sdk'].map(name => [name, join(control, name + '.jsonl')]));
  const extensions = ['cost', 'transport', 'tasks'].map(name => join(control, name + '.mjs'));
  const clockId = randomUUID();
  await writeFile(extensions[0], consumptionCostExtensionSource({ output: files.cost, checkoutRoot: root, runId: config.runId, sampleId: config.scenarioId + '-' + index, clockId }), { flag: 'wx', mode: 0o600 });
  await writeFile(extensions[1], providerTransportExtensionSource({ output: files.transport, checkoutRoot: root, clockId }), { flag: 'wx', mode: 0o600 });
  await writeFile(extensions[2], candidateTaskExtensionSource({ referenceParser: join(config.brokerRoot, "src/native-reference.ts"), output: files.tasks, bodyFiles: bodies.filter(body => body.bytes > 0),
    payloadDirectory: payloads, branchDirectory: branches, toolResultDirectory: toolResults }), { flag: 'wx', mode: 0o600 });
  const sourcePreload = join(control, 'source.mjs'), sdkPreload = join(control, 'sdk.mjs'), hostPreload = join(control, 'host.cjs');
  const hostDirectory = join(control, 'host-process'); await mkdir(hostDirectory, { mode: 0o700 });
  await writeFile(hostPreload, dailyObserverPreloadSource({ directory: hostDirectory,
    cliEntry: await realpath(join(config.brokerRoot, 'dist/ntn-skills.mjs')), ownerParentPid: process.pid, windowId: config.runId }), { flag: 'wx', mode: 0o600 });
  await writeFile(sourcePreload, sourceObserverPreloadSource({ output: files.source, checkoutRoot: root, clockId, processDirectory, windowId: config.runId,
    cliPath: join(config.brokerRoot, 'dist/ntn-skills.mjs'), ownerParentPid: process.pid,
    ownerPackage: { packageName: '@earendil-works/pi-coding-agent', binName: 'pi' } }), { flag: 'wx', mode: 0o600 });
  await writeFile(sdkPreload, "import fs from 'node:fs';import {channel} from 'node:diagnostics_channel';import crypto,{createHash} from 'node:crypto';import path from 'node:path';import {execFileSync} from 'node:child_process';import {isMainThread} from 'node:worker_threads';const hash=value=>createHash('sha256').update(value).digest('hex');\n"
    + safeRequestMetrics.toString() + '\nif(' + sourceOwnerExpression({ ownerParentPid: process.pid, ownerPackage: { packageName: '@earendil-works/pi-coding-agent', binName: 'pi' } }) + '.owned){const sdk=(' + observeGraphSdk.toString()
    + ')({channel,fs,safeMetrics:safeRequestMetrics,paths:' + JSON.stringify({ ledger: files.sdk, responses, storeRoot: storeRoot })
    + '});let done=false;const finish=()=>{if(!done){done=true;sdk.close();}};process.once("beforeExit",finish);process.once("exit",finish);}\n', { flag: 'wx', mode: 0o600 });
  return { files, extensions, processDirectory, hostDirectory, preloads: [hostPreload, sourcePreload, sdkPreload] };
}

/** Invoke through candidate-run --live. All private event handling stays here. */
export async function runAgentWorkflow(config) {
  if (config.profile === 'native-onboarding') return (await import('./notion-agent-onboarding.mjs')).runOnboardingWorkflow(config);
  const { corpus, bindings, scenario, verification } = await input(config);
  const { analyzeNotionAgentTurn, inspectNotionAgentSession, captureNotionAgentSelection } = await import('./notion-agent-analysis.mjs');
  const { runAgentFixtureEvent } = await import('./notion-agent-fixtures.mjs');
  assert.ok(process.env.NOTION_API_TOKEN?.trim(), 'Use the already authorized Notion identity');
  assert.ok(!process.env.PI_CODING_AGENT_DIR && !process.env.CONTEXT_BROKER_CONFIG, 'Keep the normal HOME and Pi agent configuration');
  const plan = workflowPlan(config, scenario, verification), runId = randomUUID();
  await mkdir(config.evidenceRoot, { recursive: true, mode: 0o700 });
  const evidence = await mkdtemp(join(config.evidenceRoot, config.profile + '-' + config.scenarioId + '-'));
  for (const body of Object.values(bindings.private.bodies).filter(body => body.origin === 'paired-package')) {
    const bytes = await readFile(body.path); assert.equal(sha(bytes), body.sha256);
    const directory = join(evidence, 'oracles'); await mkdir(directory, { recursive: true, mode: 0o700 });
    const path = join(directory, body.sha256); await writeFile(path, bytes, { flag: 'wx', mode: 0o600 }); body.path = path; body.realpath = path;
  }
  const fixture = bindings.private.fixture;
  const { env: inheritedEnv, projectContext } = await prepareWorkflowTemporaryEnvironment(fixture, process.env);
  const settingsPath = join(homedir(), '.pi/agent/settings.json'), sourcePath = join(homedir(), '.pi/agent/context-broker/config.yml');
  const settings = await json(settingsPath), before = { settings: await identity(settingsPath), source: await identity(sourcePath) };
  const { parse } = createRequire(new URL('../packages/context-broker/package.json', import.meta.url))('yaml');
  const source = parse(await readFile(sourcePath, 'utf8'));
  const secretKeys = value => value && typeof value === 'object' && Object.entries(value).some(([key, child]) => /token|secret|password|authorization|api.?key/iu.test(key) || secretKeys(child));
  assert.ok(!secretKeys(source), 'Do not save a source configuration containing credentials');
  const baseline = await Promise.all(['package.json', 'src/index.ts', 'dist/ntn-skills.mjs', 'dist/ntn-skills-sdk.mjs', 'dist/ntn-skills-runtime.json', 'dist/ntn-skills-ref.cjs', 'dist/ntn-skills-management.mjs'].map(path => identity(join(config.brokerRoot, path))));
  const cliManifest = await json(join(config.cliRoot, 'package.json'));
  const sdkExport = cliManifest.exports?.['./sdk'];
  const sdkEntry = typeof sdkExport === 'string' ? sdkExport : sdkExport?.import;
  assert.ok(typeof sdkEntry === 'string' && sdkEntry.startsWith('./'), 'The paired package must export its current SDK');
  const cliFiles = await Promise.all(['package.json', 'dist/ntn-skills.js', sdkEntry].map(path => identity(join(config.cliRoot, path))));
  const runtime = await json(baseline[4].path);
  verifyBundledRuntime({ manifest: runtime, cliBytes: await readFile(baseline[2].path), sdkBytes: await readFile(baseline[3].path), managementBytes: await readFile(baseline[6].path), refBytes: await readFile(baseline[5].path), expectedVersion: cliManifest.version });
  const build = await json(join(config.brokerRoot, 'dist/next-build.json'));
  for (const file of build.selected_cli.files) assert.equal((await identity(join(config.cliRoot, file.path))).sha256, file.sha256, 'Selected CLI/SDK build input changed: ' + file.path);
  const loadedPackageFiles = [];
  for (const file of build.artifacts.files) {
    const actual = await identity(join(config.brokerRoot, file.path));
    assert.equal(actual.sha256, file.sha256, 'Embedded build artifact changed: ' + file.path); loadedPackageFiles.push(actual);
  }
  const registration = await inspectCandidatePackageRegistration(settings.packages, { packageIndex: config.packageIndex ?? 1,
    agentDir: join(homedir(), '.pi/agent'), brokerRoot: config.brokerRoot, brokerEntry: baseline[1] });
  const cwd = fixture.projectRoot ?? join(evidence, 'workspace'), sessions = join(evidence, 'sessions'), stateRoot = join(evidence, 'owned-state');
  for (const path of [cwd, join(cwd, '.pi'), sessions, stateRoot]) await mkdir(path, { recursive: true, mode: 0o700 });
  const projectSettings = join(cwd, '.pi/settings.json');
  assert.equal(await exists(projectSettings), false, 'The owned project must not contain an earlier candidate configuration');
  await save(projectSettings, agentWorkflowProjectSettings(registration.projectSettings, scenario));
  const ownedStateRoot = join(stateRoot, 'state'); await mkdir(ownedStateRoot, { mode: 0o700 });
  await save(join(ownedStateRoot, 'agent-workflow-owner.json'), { runId: fixture.runId, fixtureRoot: fixture.root, token: fixture.ownership.token });
  const sourceConfigPath = join(evidence, 'source-config.json');
  const candidateSource = agentWorkflowSourceConfig(source, { sourceId: config.sourceId, library: config.library }, config.additionalLibrary);
  if (scenario.fixture.environment?.offline === true) {
    const selected = candidateSource.sources.find(item => item.id === config.sourceId);
    selected.discovery = { ...selected.discovery, offline: true };
    selected.activation = { ...selected.activation, offline: true };
  }
  await save(sourceConfigPath, candidateSource);
  const sourceObservation = { sourceId: config.sourceId, library: config.library, ...(config.additionalLibrary ? { additionalLibrary: config.additionalLibrary } : {}), configArtifact: await identity(sourceConfigPath) };
  const env = agentWorkflowEnvironment(inheritedEnv, { stateRoot, sourceConfigPath, evidence });
  await mkdir(env.NTN_SKILLS_CONFIG_HOME, { recursive: true, mode: 0o700 });
  await save(join(env.NTN_SKILLS_CONFIG_HOME, 'config.json'), { default_library: config.library });
  if (scenario.fixture.environment?.catalog === 'unauthorized') env.NOTION_API_TOKEN = 'secret_owned_agent_workflow_invalid_identity';
  const selectedHost = await resolveHost('pi', { ordinary: true }), host = { ...selectedHost, parent_pid: process.pid, launcher: await identity(selectedHost.path) };
  let selection;
  const result = { version: 1, scope: config.scope, status: 'running', runId, evidence, startedAt: new Date().toISOString(), plan,
    verification, sourceTuple: verification.sources.map(({ repository, commit, dirty, tree_sha256 }) => ({ repository, commit, dirty, tree_sha256 })),
    baseline, cliFiles, loadedPackageFiles, runtime, build, host, hostArtifact: await identity(host.identity), before, registration,
    configuration: { normalHome: true, normalAgentDir: true, normalMcpAndExtensions: true, profile: config.profile, ownStateOnly: true,
      consumerIdentity: explicitConsumerIdentity(env, { isAbsolute, resolve }, sha),
      temporaryRoot: env.TMPDIR, projectContext, temporaryFiles: 'environment-convention-not-sandbox', model: 'magpie/group/worker', thinkingLevel: 'high' },
    segments: [], events: [], turns: scenario.turns.map(turn => ({ id: turn.id, status: 'not_run' })), retestOf: config.retestOf ?? null };
  await save(join(evidence, 'config.json'), config); await save(join(evidence, 'initial-bindings.json'), bindings); await save(join(evidence, 'initial-state.json'), {
    cache: 'cold', stateRoot, ownedStateRoot, storeRoot: env.NTN_SKILLS_HOME, schedulerRoot: env.NTN_SKILLS_SCHEDULER_ROOT, temporaryRoot: env.TMPDIR, projectContext,
    temporaryFiles: 'environment-convention-not-sandbox', oracle: 'independent', createdAt: result.startedAt });
  await save(join(evidence, 'started.json'), result);
  const implementation = await workflowImplementationEvidence(evidence, { registration, settingsIdentity: before.settings });
  let rpc, segment, currentSession, consumer, segmentIndex = 0;
  const forkBindings = new Map();
  const start = async resume => {
    const control = join(evidence, 'observation-' + (++segmentIndex));
    const observer = await writeObservers(control, { ...config, runId }, env.NTN_SKILLS_HOME, Object.values(bindings.private.bodies), segmentIndex);
    const args = agentWorkflowArgs(config, sessions, observer.extensions);
    if (resume) args.push('--session', resume);
    const actualEnv = { ...env, NODE_OPTIONS: [process.env.NODE_OPTIONS, ...observer.preloads.map(path => '--import=' + JSON.stringify(path))].filter(Boolean).join(' ') };
    assert.deepEqual(await identity(host.path), host.launcher, 'The ordinary Pi launcher changed before this segment');
    // A public management command already has a ten-minute finite budget. A
    // natural turn may inspect, execute and read it back before responding.
    rpc = await startRpc({ host: 'pi', ordinary: true, cwd, env: actualEnv, args, timeoutMs: plan.limits.promptTimeoutMs });
    const state = await rpc.command('get_state');
    const pid = rpc.lifecycle[0].pid;
    segment = { index: segmentIndex, control, observer, sessionId: state.sessionId, sessionFile: state.sessionFile, args, cwd, pid, lifecycle: rpc.lifecycle };
    result.segments.push(segment); currentSession = state;
    const loader = await workflowHostLoader(host, (await ownedPiProcesses(env.BROKER_E2E_PROCESS_LEDGER)).filter(child => child.pid === pid),
      await observedRows(observer.hostDirectory), ['--mode', 'rpc', ...args]);
    Object.assign(segment, { hostProcess: loader.hostProcess, loaderArtifact: loader.loaderArtifact });
    const jiti = loader.createJiti(import.meta.url, { fsCache: false, moduleCache: false });
    const { reduceSessionSelection } = await jiti.import(join(config.brokerRoot, 'src/session-graph.ts'));
    const { reduceActiveSources } = await jiti.import(join(config.brokerRoot, 'src/session-active.ts'));
    const { reduceSessionShortRefs } = await jiti.import(join(config.brokerRoot, 'src/session-short-ref.ts'));
    selection = value => captureNotionAgentSelection({ sessionId: value.sessionId, leafId: value.leafId, branchSha256: sha(JSON.stringify(value.entries)),
      selection: reduceSessionSelection(value.entries), active: reduceActiveSources(value.entries), shortRefs: reduceSessionShortRefs(value.entries) });
    assert.equal(state.model?.provider, 'magpie'); assert.equal(state.model?.id, 'group/worker'); assert.equal(state.thinkingLevel, 'high');
    assert.ok(inside(sessions, resolve(state.sessionFile)), 'Pi must persist the owned session');
    const commands = (await rpc.command('get_commands')).commands;
    const brokers = commands.filter(item => item.name === 'context-broker'); assert.equal(brokers.length, 1);
    assert.ok(inside(await realpath(config.brokerRoot), await realpath(brokers[0].sourceInfo.path)), 'Pi loaded a different Broker');
    segment.commands = commands.map(item => ({ name: item.name, source: item.source, sourceInfo: item.sourceInfo }));
    for (const [file, phase] of [[observer.files.cost, 'observer_start'], [observer.files.transport, 'transport_start'], [observer.files.tasks, 'task_observer_start'], [observer.files.source, 'source_observer_start'], [observer.files.sdk, 'sdk-observer-start']])
      assert.equal((await rows(file))[0]?.phase, phase, 'A required observer did not start');
    await save(join(control, 'commands.json'), segment.commands);
    segment.commandsArtifact = await identity(join(control, 'commands.json'));
    const catalogMode = scenario.fixture.environment?.catalog ?? 'normal';
    const catalogSelection = workflowSelectedLibrary(config, await rpc.command('get_entries'));
    if (catalogMode === 'normal' && !scenario.fixture.environment?.offline)
      segment.catalogBarrier = await awaitWorkflowCatalog(observer.files.source, config.catalogTimeoutMs ?? 90000,
        { ...catalogSelection, expectedFailure: await workflowCatalogFault(bindings, ownedStateRoot) });
    else segment.catalogBarrier = { mode: catalogMode, waited: false };
  };
  const close = async () => {
    if (!rpc) return;
    await rpc.closeInput();
    assert.deepEqual(await identity(host.path), host.launcher, 'The ordinary Pi launcher changed during this segment');
    segment.hostProcess = observedDailyHostProcess(host,
      (await ownedPiProcesses(env.BROKER_E2E_PROCESS_LEDGER)).filter(child => child.pid === segment.pid),
      await observedRows(segment.observer.hostDirectory), ['--mode', 'rpc', ...segment.args]);
    segment.cost = await readConsumptionCostEvents(segment.observer.files.cost);
    segment.transport = await readProviderTransport(segment.observer.files.transport);
    segment.source = await readSourceObservation(segment.observer.files.source);
    segment.transportCoverage = candidateTransportCoverage(segment.transport);
    assert.equal(segment.source.complete, true); assert.deepEqual(segment.source.errors, []);
    assert.ok(segment.cost.events.at(-1)?.complete);
    assert.ok((await rows(segment.observer.files.tasks)).at(-1)?.complete);
    rpc = undefined;
  };
  const analyzeObserved = async () => {
    for (const receipt of result.turns.filter(turn => turn.status === 'observed')) {
      const observed = await json(join(evidence, 'turn-' + receipt.id + '-observed.json'));
      const owner = result.segments.find(item => item.index === receipt.segment);
      const first = result.turns.find(turn => turn.segment === receipt.segment) === receipt;
      const started = first ? owner.source?.events[0]?.monotonicNs ?? receipt.startedNs : receipt.startedNs;
      observed.source = workflowSourceSlice(owner.source?.events ?? [], started, receipt.endedNs);
      observed.sourceObservationWindow = { startedNs: started, endedNs: receipt.endedNs, includesStartup: first };
      observed.backgroundSource = (owner.source?.events ?? []).filter(event => !observed.source.includes(event));
      observed.sourceCoverage = owner.source?.complete === true && owner.source.errors.length === 0;
      if (result.closedConsumerWindow) observed.closedConsumerWindow = result.closedConsumerWindow;
      observed.visibility = { ...observed.visibility, localViews: await workflowLocalViews(owner) };
      const cliProcesses = await readNotionAgentCliProcesses({ directory: owner.observer.processDirectory,
        sourceObservation: owner.source, expectedEntries: [result.baseline[2], result.cliFiles[1]] });
      observed.cliProcesses = { version: 1, artifacts: cliProcesses.artifacts,
        sourceArtifact: await identity(owner.observer.files.source),
        window: { startNs: receipt.startedNs, endNs: receipt.endedNs } };
      observed.toolHistory = await workflowToolHistory(result.segments.filter(item => item.index <= receipt.segment));

      const frozenBindings = await json(join(evidence, 'turn-' + receipt.id + '-bindings.json'));
      const turn = await json(join(evidence, 'turn-' + receipt.id + '-input.json'));
      const continuation = turn.expect.find(expected => expected.kind === 'metadata-lookup' && expected.afterTurn);
      if (continuation) {
        const prior = result.turns.find(item => item.id === continuation.afterTurn);
        assert.ok(prior, 'Metadata lookup continuation requires its actual earlier turn');
        observed.metadataContinuation = {
          previous: await identity(join(evidence, 'turn-' + prior.id + '-analysis.json')),
          events: await Promise.all(result.events.map((event, index) => ({ event, index }))
            .filter(({ event }) => event.afterTurn === prior.id)
            .map(({ index }) => identity(join(evidence, 'event-' + (index + 1) + '.json')))),
        };
      }
      receipt.analysis = await analyzeNotionAgentTurn(turn, observed, frozenBindings, { inspectPayload: candidatePayloadBodies });
      receipt.status = receipt.analysis.status;
      await save(join(evidence, 'turn-' + receipt.id + '-analysis.json'), { observed, analysis: receipt.analysis });
      await save(join(evidence, 'turn-' + receipt.id + '-verdict.json'), receipt);
    }
  };
  try {
    result.mcpAuthorization = await prepareWorkflowMcpAuthorization(scenario, { cli: cliFiles[1].path,
      cwd, env, evidence, expectedCli: cliFiles[1] });
    if (!scenario.fixture.environment?.offline && !await workflowCatalogFault(bindings, ownedStateRoot)) {
      consumer = await observeCandidateConsumer({ library: config.library, additionalLibrary: config.additionalLibrary?.library, runId },
        { environment: env, evidence, defaultEntry: cliFiles[1].realpath, settleTimeoutMs: plan.limits.consumerSettleTimeoutMs });
      try {
        result.initialServiceSync = await consumer.sync(config.library);
        if (config.additionalLibrary) result.additionalServiceSync = await consumer.sync(config.additionalLibrary.library);
      } catch (error) {
        if (scenario.fixture.environment?.catalog !== 'unauthorized') throw error;
        result.expectedServiceRejection = { code: error.code ?? error.name, message: error.message };
      }
    }
    await start();
    for (let index = 0; index < scenario.turns.length; index++) {
      const declared = corpus.scenarios.find(item => item.id === scenario.id).turns[index], receipt = result.turns[index];
      receipt.status = 'running';
      for (const event of declared.before ?? []) {
        const action = { event, startedNs: process.hrtime.bigint().toString(), afterTurn: index ? result.turns[index - 1].id : null };
        if (event.kind === 'library-select') {
          action.result = await selectWorkflowLibrary(rpc, fixture.libraries[event.library].library_id);
        } else if (event.kind === 'restart') {
          const old = currentSession; await close(); await start(event.mode === 'resume' ? old.sessionFile : undefined);
          assert.equal(currentSession.sessionId === old.sessionId, event.mode === 'resume');
          action.result = { mode: event.mode, priorSessionId: old.sessionId, sessionId: currentSession.sessionId, pid: segment.pid };
        } else if (event.kind === 'fork') {
          const prior = result.turns.find(turn => turn.id === event.turn); assert.ok(prior?.userEntryId, 'Fork requires the actual prior user entry');
          const parentEntries = await rpc.command('get_entries'), byId = new Map(parentEntries.entries.map(entry => [entry.id, entry]));
          const target = byId.get(prior.userEntryId); assert.ok(target, 'Fork target is not in the current native tree');
          const retained = [];
          for (let item = byId.get(target.parentId); item; item = byId.get(item.parentId)) retained.push(item);
          retained.reverse(); assert.ok(retained.length, 'Use a fork with an actual prior history');
          const fork = await rpc.command('fork', { entryId: prior.userEntryId }); assert.equal(fork.cancelled, false);
          const old = currentSession; currentSession = await rpc.command('get_state'); assert.notEqual(currentSession.sessionId, old.sessionId);
          (segment.forkedSessions ??= []).push({ sessionId: currentSession.sessionId, sessionFile: currentSession.sessionFile });
          const forkLines = (await readFile(currentSession.sessionFile, 'utf8')).trimEnd().split('\n');
          const header = JSON.parse(forkLines[0]), historyLines = forkLines.slice(1, 1 + retained.length);
          assert.deepEqual(historyLines.map(JSON.parse), retained, 'Public fork retained a different ancestor branch');
          assert.equal(header.parentSession, old.sessionFile);
          const historyBytes = Buffer.from(historyLines.join('\n') + '\n');
          const binding = { parentSession: old.sessionFile, sourceSessionId: old.sessionId, cwd: header.cwd,
            history: { bytes: historyBytes.length, sha256: sha(historyBytes), entries: retained.length } };
          forkBindings.set(currentSession.sessionId, binding);
          action.result = { priorSessionId: old.sessionId, sessionId: currentSession.sessionId, entryId: prior.userEntryId, binding };
        } else if (event.kind === 'compact') {
          action.result = await rpc.command('compact');
          const entries = await rpc.command('get_entries'); assert.ok(entries.entries.some(entry => entry.type === 'compaction'), 'RPC compact did not persist a compaction');
        } else action.result = await runAgentFixtureEvent(event, { bindings, bindingsPath: config.bindingsFile, ownedStateRoot, runtimeEnv: env, runtimeCli: baseline[2].path });
        action.finishedNs = process.hrtime.bigint().toString(); result.events.push(action);
        await save(join(evidence, 'event-' + result.events.length + '.json'), action);
      }
      const turn = bindAgentTurn(declared, bindings), startedNs = process.hrtime.bigint().toString();
      Object.assign(receipt, { startedNs, segment: segment.index, sessionId: currentSession.sessionId, promptSha256: sha(turn.prompt) });
      const completionStart = rpc.frames.length;
      try { await rpc.prompt(turn.prompt); }
      finally {
        const completionPath = join(evidence, 'turn-' + turn.id + '-rpc-completion.json');
        await save(completionPath, { version: 1, sessionId: currentSession.sessionId, frames: rpc.frames.slice(completionStart)
          .filter(frame => ['agent_start', 'agent_end', 'agent_settled', 'prompt_result', 'queue_update'].includes(frame.type)
            || frame.type === 'response' && ['prompt', 'get_state'].includes(frame.command)) });
        receipt.rpcCompletion = await identity(completionPath);
      }
      const endedNs = process.hrtime.bigint().toString(), state = await rpc.command('get_state');
      assert.equal(state.isStreaming, false); assert.equal(state.sessionId, currentSession.sessionId);
      const entries = await rpc.command('get_entries');
      const byId = new Map(entries.entries.map(entry => [entry.id, entry])), branch = [];
      for (let node = byId.get(entries.leafId); node; node = node.parentId ? byId.get(node.parentId) : undefined) branch.push(node);
      branch.reverse();
      const users = branch.filter(entry => entry.type === 'message' && entry.message?.role === 'user');
      receipt.userEntryId = users.at(-1)?.id;
      const nativeText = await readFile(state.sessionFile, 'utf8');
      const native = inspectNotionAgentSession(nativeText, { provider: 'magpie', model: 'group/worker', leafId: entries.leafId, fork: forkBindings.get(state.sessionId) });
      const snapshot = selection({ sessionId: state.sessionId, leafId: entries.leafId, entries: branch });
      const observed = { costs: slice(await rows(segment.observer.files.cost), startedNs, endedNs), transport: slice(await rows(segment.observer.files.transport), startedNs, endedNs),
        tasks: slice(await rows(segment.observer.files.tasks), startedNs, endedNs), source: await rows(segment.observer.files.source),
        session: native, selection: snapshot, selectionSnapshots: [], readbacks: {}, sourceCoverage: false,
        visibility: { nativeCommands: segment.commandsArtifact, source: sourceObservation }, implementation };
      for (const payload of observed.tasks.filter(event => event.phase === 'provider_payload')) {
        assert.ok(payload.branch); const actual = await identity(payload.branch.path); assert.equal(actual.sha256, payload.branch.sha256);
        observed.selectionSnapshots.push({ payloadSha256: payload.sha256, selection: selection(await json(actual.path)) });
      }
      let readbackError;
      for (const assertion of turn.expect.filter(expect => expect.kind === 'original-source-resume')) {
        try {
          const verified = await runAgentFixtureEvent({ kind: 'verify-agent-source-resume', object: assertion.object },
            { bindings, bindingsPath: config.bindingsFile, ownedStateRoot, runtimeEnv: env, runtimeCli: baseline[2].path });
          (observed.sourceResumes ??= {})[assertion.object] = verified.result;
        } catch (error) {
          readbackError = error;
          observed.readbackFailure = { object: assertion.object, code: error.code ?? error.name, message: error.message,
            ...(error.fixtureEventArtifact ? { artifact: error.fixtureEventArtifact } : {}) };
          break;
        }
      }
      for (const assertion of turn.expect.filter(expect => expect.kind === 'business-readback')) {
        try {
          const declaration = bindings.private.readbacks[assertion.receipt];
          const readback = await runAgentFixtureEvent({ kind: 'readback', object: declaration.object, receipt: assertion.receipt }, { bindings, bindingsPath: config.bindingsFile, ownedStateRoot });
          observed.readbacks[assertion.receipt] = readback.result;
        } catch (error) {
          readbackError = error;
          observed.readbackFailure = { receipt: assertion.receipt, code: error.code ?? error.name, message: error.message,
            ...(error.fixtureEventArtifact ? { artifact: error.fixtureEventArtifact } : {}) };
          break;
        }
      }
      await writeFile(join(evidence, 'turn-' + turn.id + '-session.jsonl'), nativeText, { flag: 'wx', mode: 0o600 });
      await save(join(evidence, 'turn-' + turn.id + '-bindings.json'), bindings);
      await save(join(evidence, 'turn-' + turn.id + '-observed.json'), observed);
      receipt.endedNs = endedNs;
      receipt.status = 'observed';
      await save(join(evidence, 'turn-' + turn.id + '-input.json'), turn);
      if (readbackError) throw readbackError;
    }
    await close();
  } catch (error) {
    result.status = 'failed'; result.error = { code: error.code ?? error.name, message: error.message,
      ...(error.command ? { command: error.command } : {}) };
    const active = result.turns.find(turn => turn.status === 'running'); if (active) { active.status = 'failed'; active.error = result.error; }
  } finally {
    if (rpc) {
      try { await close(); }
      catch (error) {
        result.shutdownError = error.message;
        await rpc?.stop().catch(() => {}); rpc = undefined;
        if (segment) segment.source = await readSourceObservation(segment.observer.files.source);
      }
    }
    try {
      await consumer?.close();
      result.sourceCost = await finishCandidateConsumer(consumer, {
        hostDirectories: result.segments.map(item => item.observer.hostDirectory),
        sourceObservations: result.segments.map(item => item.source),
      });
      if (consumer && result.segments.length) result.closedConsumerWindow = await sealWorkflowConsumerWindow(result);
    } catch (error) { result.sourceCostError = { code: error.code ?? error.name, message: error.message }; result.status = 'failed'; }
    // A later external event failure must not erase already completed turns.
    try { await analyzeObserved(); }
    catch (error) { result.analysisError = { code: error.code ?? error.name, message: error.message }; result.status = 'failed'; }
    if (!result.error && !result.shutdownError && !result.sourceCostError && !result.analysisError)
      result.status = result.turns.every(turn => turn.status === 'passed') ? 'passed'
        : result.turns.some(turn => turn.status === 'failed') ? 'failed' : 'blocked';
    else result.status = 'failed';
    result.normalConfigurationUnchanged = (await identity(settingsPath)).sha256 === before.settings.sha256 && (await identity(sourcePath)).sha256 === before.source.sha256;
    result.loadedFilesUnchanged = (await Promise.all([...baseline, ...cliFiles, ...loadedPackageFiles].map(async file => (await identity(file.path)).sha256 === file.sha256))).every(Boolean);
    try {
      result.verificationAfter = await verifyWorkflowInstallation(config);
      result.sourceTupleAfter = result.verificationAfter.sources.map(({ repository, commit, dirty, tree_sha256 }) => ({ repository, commit, dirty, tree_sha256 }));
      result.sourceUnchanged = JSON.stringify(result.verificationAfter) === JSON.stringify(result.verification);
    } catch (error) {
      result.sourceUnchanged = false;
      result.sourceVerificationError = { code: error.code ?? error.name, message: error.message };
    }
    if (!result.normalConfigurationUnchanged || !result.loadedFilesUnchanged || !result.sourceUnchanged) result.status = 'failed';
    for (const item of result.segments) {
      if (await exists(item.sessionFile)) item.sessionArtifact = await identity(item.sessionFile);
      for (const fork of item.forkedSessions ?? []) if (await exists(fork.sessionFile)) fork.artifact = await identity(fork.sessionFile);
      await save(join(item.control, 'lifecycle.json'), item.lifecycle);
    }
    result.finishedAt = new Date().toISOString(); await save(join(evidence, 'result.json'), result);
    await writeWorkflowReceipts(result, config);
  }
  return { status: result.status, evidence, runId, error: result.error, turns: result.turns };
}

async function writeWorkflowReceipts(result, config) {
  const { contractIndex, receiptValidator } = result.verification;
  for (const artifact of [contractIndex, receiptValidator])
    assert.deepEqual(await identity(artifact.path), artifact, 'The bound next verification contract changed');
  const index = await json(contractIndex.path);
  const { assertRunReceipt } = await import(pathToFileURL(receiptValidator.path).href);
  const sourceIds = result.plan.contracts.filter(id => id.startsWith('C'));
  const scenarioIds = result.plan.contracts.filter(id => id.startsWith('T'));
  assert.ok(scenarioIds.length, 'Natural journeys must bind at least one existing T scenario');
  const evidence = await identity(join(result.evidence, 'result.json'));
  const initial = await identity(join(result.evidence, 'initial-state.json'));
  for (const scenarioId of scenarioIds) {
    const scenario = index.scenarios.find(item => item.id === scenarioId); assert.ok(scenario, 'Unknown current contract scenario');
    const contracts = sourceIds.filter(id => scenario.contracts.includes(id)); assert.ok(contracts.length, 'A selected T scenario must cover an explicit C contract');
    const receipt = { version: 1, run_id: result.runId + '-' + scenarioId, contract_ids: contracts, scenario_id: scenarioId,
      status: result.status, command: { argv: [process.execPath, ...process.argv.slice(1)], cwd: process.cwd() },
      started_at: result.startedAt, finished_at: result.finishedAt, source_tuple: result.sourceTuple,
      loaded_artifacts: [...result.baseline.map((file, i) => ({ role: ['broker-package', 'broker-entry', 'embedded-cli', 'embedded-sdk', 'runtime-manifest', 'embedded-ref', 'embedded-management'][i], path: file.realpath, sha256: file.sha256 })),
        { role: 'pi', path: result.hostArtifact.realpath, sha256: result.hostArtifact.sha256 }],
      environment: { machine: hostname(), runtime: process.version, scope_fingerprint: sha(JSON.stringify({ profile: config.profile, source: result.before.source, settings: result.before.settings, library: config.library })) },
      initial_state: { cache: 'cold', session: 'fresh-session; declared lifecycle events retained in raw evidence', oracle: 'independent', proof: { uri: initial.path, sha256: initial.sha256 } },
      evidence: { layer: 'natural', notion: 'live', host: 'pi', provider: 'live', prompt_kind: 'natural' },
      raw_evidence: [{ uri: evidence.path, sha256: evidence.sha256 }, { uri: initial.path, sha256: initial.sha256 }],
      retest_of: result.retestOf ? result.retestOf + '-' + scenarioId : null,
      reason: result.status === 'passed' ? null : result.error?.message ?? 'At least one exact journey assertion did not pass; inspect turn verdicts.' };
    assertRunReceipt(receipt); await save(join(result.evidence, 'receipt-' + scenarioId + '.json'), receipt);
  }
}
