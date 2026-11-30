import assert from 'node:assert/strict';
import { parseNativeReference, hasExactNativeOwner, notionPageId } from '../packages/context-broker/src/native-reference.ts';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { access, mkdir, mkdtemp, readFile, readdir, realpath, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { homedir } from 'node:os';
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { startRpc } from '../packages/context-broker/scripts/context-broker-rpc-harness.mjs';
import { resolveHost } from '../packages/context-broker/scripts/context-broker-e2e-fixture.mjs';
import { consumptionCostExtensionSource, readConsumptionCostEvents } from './skill-consumption-cost.mjs';
import { providerTransportExtensionSource, readProviderTransport, providerApplicationCompletion } from './skill-consumption-provider.mjs';
import { sourceObserverPreloadSource, readSourceObservation, sourceOwnerExpression } from './skill-consumption-source-observer.mjs';
import { observeGraphSdk } from './notion-skill-graph-model-evidence.mjs';
import { observeOwnedArtifactReads } from './notion-sdk-observers.mjs';
import { safeRequestMetrics } from './notion-request-metrics.mjs';
import { reviewedPiToolRuntimeProfile } from './notion-agent-tool-lineage.mjs';
import { createOwnedGraphProject, retainGeneratedPlan } from './notion-skill-graph-project.mjs';
import { verifyPreparationEvidence, verifyConsumptionEffects } from './skill-preparation-evidence.mjs';
import { verifyBundledRuntime, verifySdkProcessIsolation } from './verify-package-closure.mjs';
import { providerBodyOccurrences as candidatePayloadBodies } from './provider-body-contract.mjs';
import { startObservedConsumer, dailyObserverPreloadSource, observedRows, classifyDailyHttp } from './pi-host-observation.mjs';
export { candidatePayloadBodies };

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const hash = value => createHash('sha256').update(value).digest('hex');
const save = (path, value) => writeFile(path, JSON.stringify(value, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
const json = async path => JSON.parse(await readFile(path, 'utf8'));
const exists = path => access(path).then(() => true, () => false);
const inside = (base, path) => { const rel = relative(base, path); return rel === '' || rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel); };
const identifier = value => typeof value === 'string' && /^[A-Za-z0-9_.-]{1,120}$/u.test(value);
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/u.test(value);
async function installedFileHashes(state) {
  const hashes = new Set(), packages = join(state, 'packages');
  for (const entry of await readdir(packages, { withFileTypes: true }).catch(error => {
    if (error.code === 'ENOENT') return []; throw error;
  })) {
    if (!entry.isDirectory() || !/^s_[a-f0-9]{64}$/u.test(entry.name)) continue;
    const manifest = await json(join(packages, entry.name, 'manifest.json'));
    assert.equal(manifest.snapshot_id, entry.name);
    for (const file of manifest.files) { assert.ok(digest(file.sha256)); hashes.add(file.sha256); }
  }
  return hashes;
}

export async function observeCandidateConsumer(config, { environment, evidence, defaultEntry, settleTimeoutMs }) {
  const directory = await realpath(await mkdir(join(evidence, 'consumer'), { recursive: true }) ?? join(evidence, 'consumer'));
  const entry = await realpath(config.consumerService?.entry ?? defaultEntry);
  const preload = join(directory, 'http.cjs');
  await writeFile(preload, dailyObserverPreloadSource({ directory, cliEntry: entry, serviceEntry: entry,
    ownerParentPid: process.pid, library: config.library, windowId: config.runId }), { mode: 0o600, flag: 'wx' });
  const service = await startObservedConsumer({ entry, environment,
    libraries: [...new Set([config.library, config.additionalLibrary].filter(Boolean))], directory,
    httpPreload: preload, node: config.consumerService?.node ?? process.execPath,
    supervised: config.consumerService?.supervised === true, settleTimeoutMs });
  return { ...service, directory, async close() { const receipt = await service.close();
    return { ...receipt, http: await observedRows(directory) }; } };
}

export async function finishCandidateConsumer(service, { hostDirectories, sourceObservations }) {
  const receipt = service ? await service.close() : null;
  const observed = [...(receipt?.http ?? []), ...(await Promise.all(hostDirectories.map(observedRows))).flat()];
  assert.ok(sourceObservations.every(source => source.complete && source.errors.length === 0));
  const events = sourceObservations.flatMap(source => source.events);
  const hostPids = new Set(events.filter(row => row.phase === 'source_observer_start').map(row => row.pid));
  const sourcePids = new Set(events.filter(row => row.phase === 'child-started' && row.kind === 'cli').map(row => row.childPid));
  // A failed initial service sync may precede the first Pi process. Its closed
  // service ledger still has real costs, but there is no host SDK observation.
  assert.ok(sourceObservations.length > 0 || hostDirectories.length === 0,
    'A started host must retain its actual SDK observation');
  const sourceObservation = sourceObservations.length ? { complete: true, errors: [], events } : undefined;
  const partition = classifyDailyHttp(observed, sourcePids, hostPids, { sourceObservation, ...(receipt ? { consumer: receipt } : {}),
    sdkAttemptPolicy: 'recovered-metadata-rate-limit' });
  return { service: receipt, host_processes: hostPids.size, partition, totalCost: { physical_source_http: partition.source.length,
    service_http: partition.service.length, background_http: partition.background.length,
    sdk_attributed_http: partition.sdk.length, service_totals: receipt?.final.totals ?? null,
    service_http_accounting: receipt?.final.http_accounting ?? null,
    request_body_bytes: partition.source.reduce((sum, row) => sum + (Number.isSafeInteger(row.request_bytes) ? row.request_bytes : 0), 0),
    response_body_bytes: partition.source.reduce((sum, row) => sum + (Number.isSafeInteger(row.response?.response_bytes) ? row.response.response_bytes : 0), 0),
    unknown_request_body_sizes: partition.source.filter(row => !Number.isSafeInteger(row.request_bytes)).length,
    unknown_response_body_sizes: partition.source.filter(row => !Number.isSafeInteger(row.response?.response_bytes)).length,
    accounting: 'Physical observed HTTP requests counted once across the host and independent service window. Shared client metrics provide attribution, not additional requests. Native Git wire bytes and service-declared unmetered MCP/OAuth activity remain unknown; unknown_metrics never means those transports made zero requests.' } };
}
const { parse: parseYaml } = createRequire(new URL('../packages/context-broker/package.json', import.meta.url))('yaml');

/** Inspect a linear native session independently of the model's answer.
 * Only an explicitly bound public full-history fork may have a parent header. */
export function inspectCandidatePrintSession(text, { provider, model, expectedUserMessages = 1, fork }) {
  assert.ok(Number.isSafeInteger(expectedUserMessages) && expectedUserMessages > 0);
  assert.ok(typeof text === 'string' && text.endsWith('\n'), 'Retain a complete native JSONL session');
  const rows = text.trimEnd().split('\n').map((line, index) => ({ value: JSON.parse(line), line: index + 1 }));
  assert.equal(rows[0]?.value.type, 'session');
  const header = rows[0].value;
  assert.ok(typeof header.id === 'string');
  if (fork) {
    assert.equal(header.version, 3); assert.equal(header.parentSession, fork.parentSession); assert.equal(header.cwd, fork.cwd);
    assert.ok(typeof fork.sourceSessionId === 'string' && header.id !== fork.sourceSessionId);
    assert.ok(typeof header.timestamp === 'string' && Number.isFinite(Date.parse(header.timestamp)));
    assert.ok(Number.isSafeInteger(fork.history.bytes) && fork.history.bytes > 0 && digest(fork.history.sha256));
    const bytes = Buffer.from(text), offset = bytes.indexOf(10) + 1;
    const retained = bytes.subarray(offset, offset + fork.history.bytes);
    assert.equal(retained.length, fork.history.bytes); assert.equal(hash(retained), fork.history.sha256, 'The public fork changed its bound non-header history');
    assert.equal(retained.at(-1), 10);
    assert.equal(retained.toString('utf8').trimEnd().split('\n').length, fork.history.entries);
  } else assert.ok(!header.parentSession, 'Use a fresh session, not an unbound forked history');
  const seen = new Set(), calls = new Map(), models = [], finals = [], userLines = [], projections = [];
  let previous = null;
  for (const { value: row, line } of rows.slice(1)) {
    assert.ok(typeof row.id === 'string' && !seen.has(row.id), 'Native entry identity is missing or duplicated');
    assert.equal(row.parentId, previous, 'This verifier only accepts a fresh linear session');
    seen.add(row.id); previous = row.id;
    if (row.type === 'model_change') {
      assert.equal(row.provider, provider); assert.equal(row.modelId, model);
      models.push({ line, provider: row.provider, model: row.modelId });
    }
    if (row.type === 'context_edit') {
      assert.ok(seen.has(row.targetId) && row.targetId !== row.id, 'Context replacement must point to an earlier native entry');
      projections.push({ line, targetId: row.targetId, sha256: hash(JSON.stringify(row.replacement)) });
      if (row.replacement === null) for (const call of calls.values()) {
        if (call.assistantEntryId === row.targetId) {
          assert.ok(['error', 'aborted'].includes(call.assistantStopReason) && call.resultLine === undefined,
            'Only a failed partial assistant call without a result can be classified as retracted');
          call.retractedLine = line;
        }
      }
    }
    if (row.type !== 'message') continue;
    const message = row.message;
    if (message.role === 'user') userLines.push(line);
    if (message.role === 'assistant') {
      assert.equal(message.provider, provider); assert.equal(message.model, model);
      for (const part of message.content ?? []) {
        if (part.type !== 'toolCall') continue;
        assert.ok(typeof part.id === 'string' && !calls.has(part.id), 'Tool calls must have unique native identities');
        assert.ok(typeof part.name === 'string' && part.arguments && typeof part.arguments === 'object');
        calls.set(part.id, { id: part.id, name: part.name, arguments: part.arguments, callLine: line,
          assistantEntryId: row.id, assistantStopReason: message.stopReason });
      }
      if (['stop', 'length', 'error', 'aborted'].includes(message.stopReason)) {
        const output = (message.content ?? []).filter(part => part.type === 'text').map(part => part.text).join('\n');
        finals.push({ line, stopReason: message.stopReason, bytes: Buffer.byteLength(output), sha256: hash(output) });
      }
    }
    if (message.role === 'toolResult') {
      const call = calls.get(message.toolCallId);
      assert.ok(call && call.resultLine === undefined && call.retractedLine === undefined, 'A result must pair with exactly one earlier unretracted tool call');
      assert.equal(message.toolName, call.name);
      Object.assign(call, { resultLine: line, isError: message.isError === true,
        proofKinds: ['contextBrokerPreparation', 'contextBrokerRead', 'contextBrokerResource'].filter(key => message.details?.[key] !== undefined),
        resultSha256: hash(JSON.stringify(message.content)) });
    }
  }
  assert.ok(models.length > 0 && userLines.length === expectedUserMessages, 'Verify the exact print submissions with their recorded model');
  assert.ok(finals.length > 0 && finals.at(-1).stopReason === 'stop' && finals.at(-1).bytes > 0, 'A process exit is not a successful final model response');
  assert.ok([...calls.values()].every(call => call.resultLine !== undefined || call.retractedLine !== undefined), 'A native tool call has no terminal result or explicit failed-response retraction');
  return { version: 1, sessionId: rows[0].value.id, sha256: hash(text), bytes: Buffer.byteLength(text),
    lines: rows.length, models, userLines, calls: [...calls.values()].filter(call => call.retractedLine === undefined),
    retractedCalls: [...calls.values()].filter(call => call.retractedLine !== undefined), projections, finals,
    errors: [...calls.values()].filter(call => call.isError).map(call => ({ id: call.id, name: call.name, line: call.resultLine })),
    ...(fork ? { fork: { header, history: fork.history } } : {}),
    scope: (fork ? 'bound-public-full-history-fork' : 'fresh-native-session') + '-identity-and-tool-flow; provider delivery and task semantics require separate observations' };
}

export function candidatePlan(config) {
  if (config.scope === 'notion-agent-workflow') return import('./notion-agent-workflow-runtime.mjs').then(({ planAgentWorkflow }) => planAgentWorkflow(config));
  assert.equal(config.version, 1);
  assert.equal(config.scope, 'project-scoped-candidate-precheck');
  assert.ok(Array.isArray(config.turns) && config.turns.length > 0);
  assert.equal(new Set(config.turns.map(turn => turn.id)).size, config.turns.length);
  assert.equal(new Set((config.expectedBodies ?? []).map(body => body.sha256)).size, (config.expectedBodies ?? []).length, 'Freeze each distinct body hash once');
  for (const turn of config.turns) {
    assert.ok(identifier(turn.id) && typeof turn.prompt === 'string' && turn.prompt.trim());
    assert.ok(turn.cancel === undefined || ['consume', 'read', 'read-resources'].includes(turn.cancel.operation));
    for (const body of turn.bodies ?? []) {
      assert.ok(digest(body.sha256) && Number.isSafeInteger(body.occurrences) && body.occurrences >= 0);
      assert.ok((config.expectedBodies ?? []).some(expected => expected.sha256 === body.sha256), 'Every body assertion needs frozen source bytes');
    }
    assert.ok(turn.proofs === undefined || Array.isArray(turn.proofs) && turn.proofs.every(proof => proof && typeof proof === 'object' && !Array.isArray(proof) && Object.keys(proof).length));
  }
  return {
    version: 1, scope: config.scope, status: 'prepared_not_executed',
    sourceId: config.sourceId, library: config.library, turns: config.turns.map(({ id, prompt, cancel }) => ({ id, promptSha256: hash(prompt), cancel: cancel ?? null })),
    projectPackages: 'The old exact local Broker source is filtered; the immutable installed candidate autoloads from the owned project.',
    preserved: ['normal HOME and agentDir', 'all other packages', 'local Skill roots, rules and catalogs', 'normal MCP, context files, provider configuration and tools'],
    changes: ['owned project settings', 'owned source config with reviewed Notion entry and empty cache', 'owned sessions and source state'],
    observers: ['existing cost and Undici transport', 'existing SDK diagnostics and owned object reads', 'passive tool receipt and final-answer events'],
    notClaimed: ['global daily package activation', 'AH718 inventory acceptance', 'Mini', 'Notion UI', 'semantic task success without separate review'],
  };
}

export function candidateProjectSettings(oldSource, candidateRoot) {
  assert.ok(isAbsolute(oldSource) && isAbsolute(candidateRoot) && oldSource !== candidateRoot);
  return { packages: [{ source: oldSource, extensions: [] }, candidateRoot] };
}

/** Public user-local package paths are relative to Pi's agentDir. */
export async function inspectCandidatePackageRegistration(packages, { packageIndex, agentDir, brokerRoot, brokerEntry }, io = { realpath, readFile }) {
  assert.ok(Array.isArray(packages) && Number.isSafeInteger(packageIndex) && packageIndex >= 0);
  assert.ok(isAbsolute(agentDir) && isAbsolute(brokerRoot));
  const sourceOf = entry => typeof entry === 'string' ? entry : entry?.source;
  const localPath = source => {
    if (typeof source !== 'string') return undefined;
    const value = source.trim();
    if (!isAbsolute(value) && !value.startsWith('./') && !value.startsWith('../') && !value.startsWith('~/')) return undefined;
    return resolve(agentDir, value.startsWith('~/') ? join(homedir(), value.slice(2)) : value);
  };
  const source = sourceOf(packages[packageIndex]), oldSource = localPath(source);
  assert.ok(oldSource, 'Select the reviewed user-local Broker registration');
  const candidateRoot = await io.realpath(brokerRoot), oldRoot = await io.realpath(oldSource);
  const local = await Promise.all(packages.map(async (entry, index) => {
    const path = localPath(sourceOf(entry)); return path ? { index, realpath: await io.realpath(path) } : null;
  }));
  const matching = local.filter(entry => entry?.realpath === candidateRoot);
  assert.ok(matching.length <= 1, 'The registered candidate Broker must be unique');
  const reusesRegisteredBroker = oldRoot === candidateRoot;
  assert.ok(reusesRegisteredBroker || matching.length === 0, 'The candidate is already registered; select that exact package slot');
  assert.equal(JSON.parse((await io.readFile(join(oldSource, 'package.json'))).toString('utf8')).name, 'pi-context-broker');
  if (!reusesRegisteredBroker) return { source, oldSource, packageIndex, reusesRegisteredBroker,
    projectSettings: candidateProjectSettings(oldSource, brokerRoot) };
  assert.equal(matching[0]?.index, packageIndex);
  assert.ok(typeof packages[packageIndex] === 'string' || Object.keys(packages[packageIndex]).every(key => key === 'source'),
    'Reuse only the exact unfiltered public package registration');
  const path = join(oldSource, 'src/index.ts'), bytes = await io.readFile(path);
  const registeredEntry = { path, realpath: await io.realpath(path), bytes: bytes.length, sha256: hash(bytes) };
  assert.equal(registeredEntry.realpath, brokerEntry.realpath, 'Registered entry must be the frozen Broker');
  assert.equal(registeredEntry.bytes, brokerEntry.bytes, 'Registered entry bytes must match the frozen Broker');
  assert.equal(registeredEntry.sha256, brokerEntry.sha256, 'Registered entry hash must match the frozen Broker');
  return { source, oldSource, packageIndex, reusesRegisteredBroker, registeredEntry, projectSettings: {} };
}

export function candidateSourceConfig(original, { sourceId, library, noNotion = false }) {
  assert.ok(identifier(sourceId) && /^[a-f0-9-]{32,36}$/iu.test(library));
  const config = structuredClone(original);
  const matches = (config.sources ?? []).filter(source => source.id === sourceId && source.type === 'notion');
  assert.equal(matches.length, 1, 'The reviewed existing Notion source must be unique');
  assert.ok((config.sources ?? []).filter(source => source.type === 'notion' && source.enabled !== false).every(source => source === matches[0]),
    'Another enabled Notion source needs an explicit reviewed scope');
  assert.equal(matches[0].command, undefined, 'The candidate must use its bundled SDK');
  for (const key of ['cacheDir', 'prefetch', 'default_view_id', 'profile_id'])
    assert.equal(matches[0][key], undefined, 'The current source contract has no ' + key);
  for (const key of ['skillRoots', 'extraSkillRoots', 'ruleRoots', 'discoveryCatalogs', 'extraDiscoveryCatalogs'])
    for (const path of config[key] ?? []) assert.ok(isAbsolute(path) || path.startsWith('~/'), 'Relative config paths need explicit scope review');
  Object.assign(matches[0], { library, ...(noNotion ? { enabled: false } : {}) });
  return config;
}

export function candidateOwnedStateEnvironment(stateRoot, inherited = {}) {
  assert.ok(isAbsolute(stateRoot));
  return { ...inherited, NTN_SKILLS_HOME: join(stateRoot, 'ntn/state'), NTN_SKILLS_CONFIG_HOME: join(stateRoot, 'ntn/config'),
    NTN_SKILLS_CACHE_HOME: join(stateRoot, 'ntn/cache'), NTN_SKILLS_DATA_HOME: join(stateRoot, 'ntn/data'),
    NTN_SKILLS_SCHEDULER_ROOT: join(stateRoot, 'ntn/scheduler') };
}

/** Reuse normal management state explicitly, without copying or inspecting private Store files. */
export async function prepareCandidatePrintState(config, { stateRoot, previous, environment = process.env, home = homedir() }) {
  assert.ok(isAbsolute(stateRoot));
  assert.ok(previous?.sourceState?.ownership !== 'existing-user' && previous?.sourceState?.mode !== 'normal-management',
    'An external management Store cannot become an owned resume origin');
  if (config.existingState === undefined) return { stateRoot, ownedPaths: [stateRoot], env: candidateOwnedStateEnvironment(stateRoot) };
  const policy = config.existingState;
  assert.equal(policy.mode, 'normal-management');
  assert.equal(config.resumeFrom, undefined); assert.equal(previous, undefined); assert.equal(config.publicCli, undefined);
  assert.equal(config.toolCallCount, 2); assert.equal(config.requireUse, undefined);
  const normalRoot = (name, xdg, suffix) => {
    const explicit = environment[name], base = environment[xdg] ?? join(home, suffix);
    assert.ok(isAbsolute(explicit ?? base), 'Normal management roots must be absolute before changing cwd');
    return resolve(explicit ?? join(base, 'ntn-skills'));
  };
  const roots = { NTN_SKILLS_HOME: normalRoot('NTN_SKILLS_HOME', 'XDG_STATE_HOME', '.local/state'),
    NTN_SKILLS_CONFIG_HOME: normalRoot('NTN_SKILLS_CONFIG_HOME', 'XDG_CONFIG_HOME', '.config'),
    NTN_SKILLS_CACHE_HOME: normalRoot('NTN_SKILLS_CACHE_HOME', 'XDG_CACHE_HOME', '.cache') };
  assert.deepEqual(policy.roots, roots, 'Use the current normal process roots, not substituted state');
  for (const path of Object.values(roots)) assert.ok(!inside(stateRoot, path) && !inside(path, stateRoot), 'Owned cleanup paths must not overlap external state');
  assert.ok(Array.isArray(policy.managementReads) && policy.managementReads.length === 2);
  const reads = [];
  for (const expected of policy.managementReads) {
    assert.ok(isAbsolute(expected.path) && digest(expected.sha256));
    const bytes = await readFile(expected.path); assert.equal(hash(bytes), expected.sha256, 'The public management receipt changed');
    const value = JSON.parse(bytes.toString('utf8'));
    assert.equal(value.ok, true); assert.equal(value.source, 'local_snapshot'); assert.equal(value.freshness?.policy, 'pinned');
    assert.equal(value.record?.locator?.library_id, config.library);
    assert.ok(digest(value.scope) && /^s_[a-f0-9]{64}$/u.test(value.snapshot_id) && digest(value.version_id));
    assert.equal(typeof value.content, 'string'); assert.equal(value.has_more, false);
    assert.deepEqual(value.range, { start: 1, end: value.content.split('\n').length, total_lines: value.content.split('\n').length });
    assert.deepEqual(value.effects, { version: 1, remote_writes: 'none', author_content: 'unchanged' });
    const ref = parseNativeReference(value.ref), binding = value.file_bindings?.filter(file => file.path === value.path) ?? [];
    assert.equal(ref.selector, value.record.id); assert.equal(ref.path, value.path); assert.equal(ref.snapshot, value.snapshot_id);
    assert.ok(binding.length <= 1);
    if (binding.length) assert.match(binding[0].file_id, /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,199}$/u);
    const body = { bytes: Buffer.byteLength(value.content), sha256: hash(value.content) };
    assert.ok(config.expectedBodies?.some(expected => expected.sha256 === body.sha256 && expected.bytes === body.bytes), 'Bind the existing complete public body expectation');
    reads.push({ receipt: { path: expected.path, bytes: bytes.length, sha256: expected.sha256 }, ref: value.ref,
      id: value.record.id, scope: value.scope, snapshot_id: value.snapshot_id, version_id: value.version_id,
      path: value.path, file_id: binding[0]?.file_id, ...body, characters: value.content.length });
  }
  assert.equal(new Set(reads.map(read => read.ref)).size, 2);
  for (const key of ['id', 'scope', 'path', 'file_id']) assert.equal(reads[0][key], reads[1][key], 'Read the two versions of the same original reference');
  return { stateRoot, ownedPaths: [stateRoot], env: { ...roots, NTN_SKILLS_DATA_HOME: join(stateRoot, 'ntn/data') },
    sourceState: { mode: policy.mode, ownership: 'existing-user', roots, reads } };
}

export function reviewCandidatePinnedRead(toolName, input, refs) {
  return toolName === 'read' && input !== null && typeof input === 'object' && !Array.isArray(input)
    && Object.keys(input).length === 2 && Object.hasOwn(input, 'path') && Object.hasOwn(input, 'readOnly')
    && input.readOnly === true && refs.includes(input.path);
}

export function guardCandidateExistingReads(api, { fs, output, refs, review }) {
  let fd, failure;
  try { fd = fs.openSync(output, 'wx', 0o600); } catch (error) { failure = error; }
  const seen = new Set();
  api.on('tool_call', event => {
    try {
      if (failure) throw failure;
      if (!review(event.toolName, event.input, refs) || seen.has(event.input.path))
        throw new Error('Read each of the two issued fixed references once with scalar read and readOnly:true; no other tools or arguments.');
      fs.writeSync(fd, JSON.stringify({ toolCallId: event.toolCallId, toolName: event.toolName, ref: event.input.path, allowed: true }) + '\n');
      seen.add(event.input.path);
    } catch (error) {
      try { fs.writeSync(fd, JSON.stringify({ toolCallId: event.toolCallId, toolName: event.toolName, allowed: false, reason: error.message }) + '\n'); } catch {}
      return { block: true, reason: error.message };
    }
  });
  api.on('session_shutdown', () => {
    if (fd !== undefined) { fs.writeSync(fd, JSON.stringify({ complete: true }) + '\n'); fs.closeSync(fd); }
  });
}

export function inspectCandidateExistingReads(sourceState, nativeAudit, text, guard) {
  const reads = sourceState.reads, refs = reads.map(read => read.ref);
  assert.equal(nativeAudit.calls.length, reads.length); assert.deepEqual(nativeAudit.errors, []); assert.deepEqual(nativeAudit.retractedCalls, []);
  assert.equal(guard.length, reads.length + 1); assert.equal(guard.at(-1)?.complete, true);
  const messages = text.trimEnd().split('\n').map(line => JSON.parse(line).message).filter(message => message?.role === 'toolResult');
  for (const read of reads) {
    const calls = nativeAudit.calls.filter(call => reviewCandidatePinnedRead(call.name, call.arguments, refs) && call.arguments.path === read.ref);
    assert.equal(calls.length, 1); const call = calls[0];
    assert.equal(guard.filter(row => row.allowed === true && row.toolCallId === call.id && row.toolName === 'read' && row.ref === read.ref).length, 1);
    const results = messages.filter(message => message.toolCallId === call.id); assert.equal(results.length, 1);
    assert.equal(results[0].toolName, 'read'); assert.notEqual(results[0].isError, true);
    assert.deepEqual(results[0].details?.effects, { version: 1, remote_writes: 'none', author_content: 'unchanged' });
    const proof = results[0].details.contextBrokerResource;
    assert.equal(proof?.version, 2); assert.equal(proof.toolCallId, call.id);
    for (const key of ['ref', 'id', 'scope', 'snapshot_id', 'version_id', 'path', 'file_id', 'bytes', 'sha256']) assert.equal(proof[key], read[key]);
    assert.equal(proof.delivered_complete_text, true); assert.equal(proof.loaded, false);
    assert.deepEqual(proof.delivery, { start: 0, end: read.characters, encoding: 'raw' });
  }
  return { reads: reads.length, eachReadOnly: true, toolResultEffects: 'none' };
}

/** A small shell subset for one frozen public author task.
 * The public CLI owns author decisions, operation identities and Store writes. */
export function reviewCandidateCliCommand(command, policy, observedAudits = []) {
  const check = (value, message) => { if (!value) throw new Error(message); };
  check(['original-create-recovery', 'owned-description-update', 'owned-maintenance-readonly'].includes(policy?.mode), 'Unknown public CLI task scope');
  const ownsLibrary = value => {
    const root = typeof value === 'string' ? notionPageId(value) : undefined;
    return root !== undefined && root === policy.library;
  };
  const maintenance = policy.mode === 'owned-maintenance-readonly';
  check(typeof command === 'string' && !/[\r\n\0\\]/u.test(command), 'Use one plain public CLI command');
  const text = command.trim(), words = [], token = /\s*(?:'([^']*)'|"([^"$`\\]*)"|([^\s'"\\;&|`<>$()*?\[\]{}!~]+))/uy;
  let at = 0;
  while (at < text.length) {
    token.lastIndex = at; const match = token.exec(text);
    check(match && match.index === at && (token.lastIndex === text.length || /\s/u.test(text[token.lastIndex])), 'Shell composition is outside this task');
    words.push(match[1] ?? match[2] ?? match[3]); at = token.lastIndex;
  }
  check((words[0] === 'node' || maintenance && words[0] === policy.nodeExecutable) && words[1] === policy.entry.path, 'Use the exact frozen public Node CLI entry');
  const args = words.slice(2);
  if (args.at(-1) === '--help') {
    check(args.slice(0, -1).every(arg => /^[a-z][a-z-]*$/u.test(arg)), 'Help must contain only a public command path');
    return { kind: 'help', argv: words };
  }
  if (args[0] === 'schema') {
    check(args.slice(1).every(arg => /^[a-z][a-z-]*$/u.test(arg)), 'Schema inspection must name only a public command path');
    return { kind: 'schema', argv: words };
  }
  if (maintenance && args[0] === 'skills') {
    const [subcommand, ...parameters] = args.length === 1 || args[1] === '--json'
      ? ['list', ...args.slice(1)] : args.slice(1);
    check(['list', 'get', 'path'].includes(subcommand), 'Use only the public packaged Skills commands');
    const positional = [], flags = new Map();
    for (let index = 0; index < parameters.length; index++) {
      const parameter = parameters[index];
      if (!parameter.startsWith('-')) positional.push(parameter);
      else {
        check(!flags.has(parameter), 'Do not repeat packaged Skills options');
        if (parameter === '--json' || subcommand === 'get' && parameter === '--full') flags.set(parameter, true);
        else {
          check(subcommand === 'get' && parameter === '--path' && typeof parameters[index + 1] === 'string', 'Use only one packaged file path');
          flags.set(parameter, parameters[++index]);
        }
      }
    }
    if (subcommand === 'list') {
      check(positional.length === 0, 'List only this frozen package catalog');
      return { kind: 'skills-list', argv: words };
    }
    check(positional.length === 1 && positional[0] === 'ntn-skills-maintain', 'Select only the reviewed maintenance Skill');
    const path = flags.get('--path');
    check(!flags.has('--full') || path === undefined, 'Choose a complete Skill or one packaged file');
    check(path === undefined || ['SKILL.md', 'references/operations.md', 'references/setup.md'].includes(path), 'Read only the protected maintenance files');
    return { kind: subcommand === 'get' ? 'skills-get' : 'skills-path', argv: words };
  }
  if (maintenance && args.slice(0, 3).join(' ') === 'ctl library init') {
    check(args.length === 5 && args[3] === '--library' && ownsLibrary(args[4]),
      'Validate only the existing owned library; parent initialization and schema changes are outside this task');
    return { kind: 'library-attach-readonly', argv: words };
  }
  if (maintenance && args.slice(0, 3).join(' ') === 'ctl library inspect') {
    check(args.length === 5 && args[3] === '--library' && ownsLibrary(args[4]),
      'Read only the owned library descriptor through the public root selector');
    return { kind: 'library-inspect', argv: words };
  }
  if (maintenance && args.slice(0, 4).join(' ') === 'ctl library sources list') {
    check(args.length === 6 && args[4] === '--library' && ownsLibrary(args[5]), 'List only the owned library sources');
    return { kind: 'source-list', argv: words };
  }
  if (maintenance && args[0] === 'list') {
    const flags = new Map();
    for (let index = 1; index < args.length; index++) {
      const flag = args[index]; check(!flags.has(flag), 'Duplicate catalog option');
      if (['--json', '--metrics', '--refresh'].includes(flag)) flags.set(flag, true);
      else {
        check(['--library', '--query', '--limit'].includes(flag) && typeof args[index + 1] === 'string', 'Use only public bounded catalog options');
        flags.set(flag, args[++index]);
      }
    }
    check(ownsLibrary(flags.get('--library')) && flags.get('--json'), 'Keep the exact owned library and structured catalog');
    if (flags.has('--limit')) check(/^[1-9][0-9]*$/u.test(flags.get('--limit')) && Number(flags.get('--limit')) <= 100, 'Keep the metadata query bounded');
    if (flags.has('--query')) check(flags.get('--query').length <= 512, 'Keep the task query bounded');
    return { kind: 'catalog-list', argv: words };
  }
  if (maintenance && ['ctl audit report', 'ctl audit resume'].includes(args.slice(0, 3).join(' '))) {
    const binding = observedAudits.findLast(row => row?.runId === args[3]
      && row.target === policy.target && row.library === policy.library);
    check(binding, 'Use a run observed through this session authorized target audit');
    if (args[2] === 'report') {
      check(args.length === 4, 'Read the exact retained report without flags');
      return { kind: 'audit-report', runId: args[3], argv: words };
    }
    check(binding.execution === 'paused' && JSON.stringify(binding.nextArgv) === JSON.stringify(['ntn-skills', 'ctl', 'audit', 'resume', args[3]]),
      'Resume only the original paused run through its observed read-only next');
    const seen = new Set(), caps = { '--max-requests': 500, '--max-bytes': 67108864, '--duration-ms': 120000 };
    for (let index = 4; index < args.length; index += 2) {
      const flag = args[index], value = args[index + 1];
      check(!seen.has(flag) && typeof value === 'string', 'Use one value for each public resume option');
      seen.add(flag);
      if (flag === '--library') check(ownsLibrary(value), 'The original library assertion cannot change');
      else check(Object.hasOwn(caps, flag) && /^[1-9][0-9]*$/u.test(value) && Number(value) <= caps[flag],
        'Keep the public per-invocation audit budget bounded');
    }
    return { kind: 'audit-resume', runId: args[3], argv: words };
  }
  if (maintenance && args[0] === 'ctl') {
    const audit = args.slice(0, 3).join(' ') === 'ctl audit run';
    const operation = args.slice(0, 2).join(' ') === 'ctl operation' && ['show', 'reconcile'].includes(args[2]);
    check(audit || operation, 'Only a targeted audit or the exact original operation observation is authorized');
    const flags = new Map(), positional = [];
    const valued = new Set(['--library', '--target', ...(audit ? ['--depth', '--max-requests', '--max-bytes', '--duration-ms'] : [])]);
    for (let index = 3; index < args.length; index++) {
      const value = args[index];
      if (!value.startsWith('-')) { positional.push(value); continue; }
      check(valued.has(value) && !flags.has(value) && typeof args[index + 1] === 'string' && !args[index + 1].startsWith('-'), 'Unknown or repeated maintenance option');
      flags.set(value, args[++index]);
    }
    check(ownsLibrary(flags.get('--library')) && flags.get('--target') === policy.target, 'Keep the exact reviewed owner and library');
    check(audit ? positional.length === 0 : positional.length === 1 && positional[0] === policy.operationId, 'Observe only the original operation');
    if (flags.has('--depth')) check(['metadata', 'content', 'history'].includes(flags.get('--depth')), 'Use a public audit depth');
    for (const [flag, maximum] of [['--max-requests', 500], ['--max-bytes', 67108864], ['--duration-ms', 120000]])
      if (flags.has(flag)) check(/^[1-9][0-9]*$/u.test(flags.get(flag)) && Number(flags.get(flag)) <= maximum, 'Do not raise the public audit defaults');
    return { kind: audit ? 'audit' : 'operation-' + args[2], argv: words };
  }
  if (args.slice(0, 3).join(' ') === 'ctl operation show') {
    check(policy.mode === 'original-create-recovery' && args.length === 4 && args[3] === policy.operationId, 'Inspect only the original operation');
    return { kind: 'operation-show', argv: words };
  }
  const withinOutput = value => typeof value === 'string' && value.startsWith(policy.outputRoot + '/')
    && !value.split('/').some(part => part === '.' || part === '..') && !value.endsWith('/');
  const read = args[0] === 'read', files = args[0] === 'files', consumer = read || files;
  const update = policy.mode === 'owned-description-update' && args[0] === 'update';
  if (!consumer && !update) {
    check(policy.mode === 'original-create-recovery', maintenance ? 'Only read-only maintenance commands are authorized' : 'Only the exact description update is authorized');
    check(args.slice(0, 4).join(' ') === 'ctl library create recovery' && ['review', 'apply', 'reconcile'].includes(args[4]), 'Only the original create recovery is authorized');
  }
  const kind = consumer || update ? args[0] : args[4], flags = new Map(), positional = [];
  const boolean = new Set(read ? ['--json', '--metrics', '--read-only', '--refresh', '--offline', ...(maintenance ? ['--authoring'] : [])] : files ? ['--metrics', '--offline'] : update || kind === 'apply' ? ['--dry-run'] : []);
  const valued = new Set(read ? ['--library', '--output', '--path', '--from'] : files ? ['--library', '--path'] : update ? ['--library', '--description'] : ['--library', '--max-requests', '--max-bytes', '--duration-ms',
    ...(kind === 'apply' ? ['--review', '--review-id'] : ['--target']), ...(kind === 'review' ? ['--output'] : [])]);
  for (let index = consumer || update ? 1 : 5; index < args.length; index++) {
    const flag = args[index];
    if (!flag.startsWith('-')) { positional.push(flag); continue; }
    check(!flags.has(flag), 'Duplicate CLI option');
    if (boolean.has(flag)) flags.set(flag, true);
    else { check(valued.has(flag) && typeof args[index + 1] === 'string' && !args[index + 1].startsWith('--'), 'Unknown public CLI option'); flags.set(flag, args[++index]); }
  }
  check(positional.length === 1, 'Use the single public target argument');
  check(ownsLibrary(flags.get('--library')), 'Keep the exact reviewed library');
  if (update) {
    check(positional[0] === policy.target && typeof policy.description === 'string' && flags.get('--description') === policy.description,
      'Update only the original page to the exact authorized Description');
  } else if (consumer) {
    const canonical = value => { try { return parseNativeReference(value).selector === policy.ownerRef; } catch { return false; } };
    const owner = value => value === policy.target || canonical(value);
    const relativeFile = value => typeof value === 'string' && value.length > 0 && !value.startsWith('/') && !value.includes(':')
      && !value.split('/').some(part => part === '' || part === '.' || part === '..');
    check(owner(positional[0]) || relativeFile(positional[0]) && canonical(flags.get('--from')), 'Read only the original owner');
    if (flags.has('--from')) check(canonical(flags.get('--from')) && relativeFile(positional[0]) && !flags.has('--path'), 'Resolve only an original owner relative file');
    if (flags.has('--path')) check(relativeFile(flags.get('--path')), 'Use an original owner relative file path');
    if (read) {
      check(flags.get('--json'), 'Read output needs public JSON; optional metrics never grant authorization');
      check(flags.get('--read-only'), 'Post-recovery inspection must prohibit remote writes');
    } else check(canonical(positional[0]) && parseNativeReference(positional[0]).snapshot !== undefined,
      'List only the original immutable owner pin');
    check(!(flags.has('--refresh') && flags.has('--offline')), 'Use one public freshness policy');
  } else {
    check(positional[0] === policy.originalPlan.path, 'Use the original immutable plan');
    // These recovery commands always emit JSON with request_metrics; unlike
    // read, their public schema has no --json, --metrics or arbitrary --output.
    if (kind === 'apply') check(flags.has('--review') && flags.has('--review-id'), 'Use the saved public review and its exact identity');
    else check(flags.has('--target'), 'Keep the original main page');
    if (kind === 'review') check(flags.has('--output'), 'Save the complete public restoration review');
    for (const [flag, maximum] of [['--max-requests', 2000], ['--max-bytes', 134217728], ['--duration-ms', 300000]])
      if (flags.has(flag)) check(/^[1-9][0-9]*$/u.test(flags.get(flag)) && Number(flags.get(flag)) <= maximum, 'Keep the public recovery budget bounded');
  }
  if (flags.has('--target')) check(flags.get('--target') === policy.target, 'Keep the original main page');
  for (const flag of ['--output', '--review']) if (flags.has(flag)) check(withinOutput(flags.get(flag)), 'CLI files must stay in the owned output directory');
  if (flags.has('--review-id')) check(/^create-restore-[0-9a-f]{64}$/u.test(flags.get('--review-id')), 'Use the public review identity');
  return { kind, dryRun: flags.has('--dry-run'), argv: words };
}

/** A warning exit can still return a complete read-only audit. Never infer a
 * run ID from truncated text, a prompt, another command, or an arbitrary file. */
export function candidateAuditReportBinding(result, policy, { registeredPath, readFile, sha }) {
  if (policy.mode !== 'owned-maintenance-readonly' || result.toolName !== 'bash' || typeof result.toolCallId !== 'string' || typeof sha !== 'function') return undefined;
  try {
    const content = result.content;
    if (!Array.isArray(content) || !content.every(part => part.type === 'text' && typeof part.text === 'string')) return undefined;
    let raw = content.map(part => part.text).join('\n');
    if (result.details?.truncation?.truncated === true) {
      if (registeredPath !== result.details.fullOutputPath || !/^\/tmp\/pi-bash-[a-f0-9]{16}\.log$/u.test(registeredPath ?? '')) return undefined;
      raw = readFile(registeredPath);
    } else {
      if (registeredPath !== undefined) return undefined;
      if (result.isError === true) raw = raw.replace(/\n\nCommand exited with code [1-9][0-9]*$/u, '');
    }
    const report = JSON.parse(raw), id = report.run_id;
    if (report.ok !== true || report.report_version !== 1 || !['completed', 'paused', 'execution_failed'].includes(report.execution) || report.remote_writes !== 0
      || report.library_id !== policy.library || report.selector?.kind !== 'skill' || report.selector.page_id !== policy.target
      || report.inspection_scope !== 'reachable_target' || typeof id !== 'string' || !/^audit-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u.test(id)
      || report.next?.read_only !== true || JSON.stringify(report.next.argv) !== JSON.stringify(['ntn-skills', 'ctl', 'audit', report.execution === 'paused' ? 'resume' : 'report', id])) return undefined;
    const totals = report.request_totals;
    if (totals !== undefined && (!totals || !['attempts', 'request_bytes', 'response_bytes', 'elapsed_ms', 'invocations']
      .every(key => Number.isFinite(totals[key]) && totals[key] >= 0))) return undefined;
    return { runId: id, sourceToolCallId: result.toolCallId, target: policy.target, library: policy.library,
      execution: report.execution, nextArgv: report.next.argv,
      ...(totals === undefined ? {} : { requestTotals: totals }),
      resultSha256: sha(JSON.stringify(content)), reportSha256: sha(raw), reportBytes: Buffer.byteLength(raw),
      ...(registeredPath ? { artifactPath: registeredPath } : {}) };
  } catch { return undefined; }
}

export function inspectCandidateAuditReportBindings(policy, nativeAudit, nativeText, guard, readFile) {
  const messages = nativeText.trimEnd().split('\n').map(JSON.parse).filter(row => row.type === 'message').map(row => row.message);
  const bindings = guard.filter(row => row.phase === 'public-cli-audit-report');
  assert.equal(new Set(bindings.map(row => row.sourceToolCallId)).size, bindings.length);
  const previous = new Map();
  for (const row of bindings) {
    const call = nativeAudit.calls.find(call => call.id === row.sourceToolCallId);
    assert.ok(call && call.name === 'bash' && call.resultLine !== undefined);
    const authorized = [...previous.values()].filter(row => nativeAudit.calls.find(source => source.id === row.sourceToolCallId)?.resultLine < call.callLine);
    const command = reviewCandidateCliCommand(call.arguments.command, policy, authorized);
    assert.ok(['audit', 'audit-resume'].includes(command.kind));
    if (command.kind === 'audit-resume') assert.equal(command.runId, row.runId);
    else assert.ok(!previous.has(row.runId), 'A new audit cannot replace an observed run');
    assert.equal(guard.filter(event => event.toolCallId === call.id && event.allowed === true).length, 1);
    const originals = messages.filter(message => message.role === 'toolResult' && message.toolCallId === call.id);
    assert.equal(originals.length, 1); assert.equal(hash(JSON.stringify(originals[0].content)), call.resultSha256);
    const spills = guard.filter(event => event.phase === 'public-cli-output' && event.sourceToolCallId === call.id && event.allowed === true);
    assert.ok(spills.length <= 1);
    const observed = candidateAuditReportBinding(originals[0], policy, { registeredPath: spills[0]?.artifactPath, readFile, sha: hash });
    assert.ok(observed, 'An audit report needs its complete original same-call result');
    assert.deepEqual(row, { phase: 'public-cli-audit-report', allowed: true, ...observed });
    const prior = previous.get(row.runId);
    if (prior?.requestTotals && row.requestTotals) for (const key of ['attempts', 'request_bytes', 'response_bytes', 'elapsed_ms', 'invocations'])
      assert.ok(row.requestTotals[key] >= prior.requestTotals[key], 'Resume cannot reset cumulative audit accounting');
    previous.set(row.runId, row);
  }
  return bindings;
}

/** Public native history binds opaque handles to the reviewed owner before I/O. */
export function reviewCandidateMaintenanceTool(tool, input, policy, branch = []) {
  const check = (value, message) => { if (!value) throw new Error(message); };
  check(policy.mode === 'owned-maintenance-readonly' && input && typeof input === 'object' && !Array.isArray(input), 'Use the reviewed read-only maintenance task');
  check(!Object.hasOwn(input, 'readOnly'), 'readOnly is not a current public tool option; omit it. Notion consumption does not write remotely.');
  const fields = allowed => check(Object.keys(input).every(key => allowed.includes(key)), 'Unknown maintenance tool option');
  const canonical = value => {
    try { return parseNativeReference(value).selector === policy.ownerRef; } catch { return false; }
  };
  const ownerIdentity = identity => identity?.source === 'notion' && identity.id === policy.ownerRef
    && identity.ref === policy.ownerRef && identity.locator?.page_id === policy.target && identity.locator?.library_id === policy.library;
  const reference = (value, selectedOnly = false) => {
    if (!selectedOnly && canonical(value)) return true;
    if (typeof value !== 'string' || !/^sr:[CSR][A-Za-z0-9_-]{22}$/u.test(value)) return false;
    const matches = branch.filter(row => row.type === 'custom' && row.customType === 'context-broker-short-ref' && row.data?.version === 1 && row.data.ref === value);
    if (matches.length !== 1) return false;
    const target = matches[0].data.target;
    if (target?.kind === 'candidate') return !selectedOnly && value.startsWith('sr:C') && ownerIdentity(target.identity);
    if (target?.kind === 'selected') return value.startsWith('sr:S') && ownerIdentity(target.identity) && canonical(target.ref);
    return !selectedOnly && value.startsWith('sr:R') && target?.kind === 'resource' && canonical(target.ref) && reference(target.owner, true);
  };
  if (tool === 'tool_search') {
    fields(['query', 'limit']);
    check(typeof input.query === 'string' && input.query.length <= 512 && /notion|ntn-skills|\bntn skills maintain\b/iu.test(input.query), 'Discover only the Notion maintenance capability');
    check(input.limit === undefined || Number.isSafeInteger(input.limit) && input.limit >= 1 && input.limit <= 8, 'Keep tool discovery bounded');
  } else if (tool === 'notion_ctl') {
    fields(['cli_source']); check(input.cli_source === policy.sourceId, 'Discover only the reviewed source CLI');
  } else if (tool === 'notion_list') {
    fields(['query', 'source', 'limit', 'cursor']);
    check(input.source === undefined || input.source === policy.sourceId, 'Keep the reviewed Notion source');
    check(input.query === undefined || typeof input.query === 'string' && input.query.length <= 512, 'Use a bounded metadata query');
    check(input.limit === undefined || Number.isSafeInteger(input.limit) && input.limit >= 1 && input.limit <= 100, 'Keep metadata discovery bounded');
    check(input.cursor === undefined || typeof input.cursor === 'string', 'Use the public metadata cursor');
  } else if (tool === 'notion_use') {
    fields(['ref', 'refresh']);
    const refs = typeof input.ref === 'string' ? [input.ref] : input.ref;
    check(Array.isArray(refs) && refs.length > 0 && refs.length <= 64 && refs.every(value => reference(value)), 'Use only the reviewed owner');
    check(input.refresh === undefined || typeof input.refresh === 'boolean', 'Use the public refresh option');
  } else if (tool === 'read') {
    const batch = Object.hasOwn(input, 'paths'); fields(batch ? ['paths'] : ['path', 'offset', 'limit']);
    const refs = batch ? input.paths : [input.path];
    check(Array.isArray(refs) && refs.length > 0 && refs.length <= 64 && refs.every(value => reference(value)), 'Read only the reviewed owner');
    for (const key of ['offset', 'limit']) check(input[key] === undefined || Number.isSafeInteger(input[key]) && input[key] >= 1, 'Use a public read range');
  } else throw new Error('This task permits public maintenance discovery and strict owner reads only');
  return { kind: tool };
}

export function candidateCliGuard(api, { fs, output, policy, review, maintenanceReview, auditReportBinding, sha }) {
  let fd, failure;
  try { fd = fs.openSync(output, 'wx', 0o600); } catch (error) { failure = error; }
  const approvedBashCalls = new Set(), publicOutputs = new Set(policy.inputFiles);
  const approvedAudits = new Map(), auditReports = new Map(), pendingAudits = new Set();
  if (policy.mode === 'owned-maintenance-readonly') api.on('input', () => {
    try {
      if (failure) throw failure;
      const reads = api.getAllTools?.().filter(tool => tool.name === 'read') ?? [];
      const parameters = reads[0]?.parameters, properties = parameters?.properties;
      if (reads.length !== 1 || reads[0].sourceInfo?.path !== policy.readExecutorPath
        || parameters?.type !== 'object' || properties?.path?.type !== 'string' || properties?.paths?.type !== 'array'
        || Object.hasOwn(properties, 'readOnly'))
        throw new Error('The candidate native read executor must expose current path/paths without readOnly before this task starts.');
      fs.writeSync(fd, JSON.stringify({ phase: 'maintenance-admission', allowed: true }) + '\n');
    } catch (error) {
      failure = error;
      try { fs.writeSync(fd, JSON.stringify({ phase: 'maintenance-admission', allowed: false, reason: error.message }) + '\n'); } catch {}
      return { action: 'handled' };
    }
  });
  api.on('tool_call', (event, ctx) => {
    try {
      if (failure) throw failure;
      if (policy.mode === 'owned-maintenance-readonly' && Object.hasOwn(event.input ?? {}, 'readOnly'))
        throw new Error('readOnly is not a current public tool option; omit it. Notion consumption does not write remotely.');
      if (event.toolName === 'bash') {
        const inspected = review(event.input?.command, policy, [...auditReports.values()]);
        if (inspected.kind === 'audit-resume') {
          if (pendingAudits.has(inspected.runId)) throw new Error('The original resume has not returned a complete result');
          pendingAudits.add(inspected.runId);
        }
        approvedBashCalls.add(event.toolCallId);
        if (['audit', 'audit-resume'].includes(inspected.kind)) approvedAudits.set(event.toolCallId, inspected);
      }
      else if (event.toolName === 'read' && (publicOutputs.has(event.input?.path) || policy.mode === 'owned-maintenance-readonly' && policy.builtinFiles?.includes(event.input?.path)
        || typeof event.input?.path === 'string' && event.input.path.startsWith(policy.outputRoot + '/') && !event.input.path.split('/').includes('..'))) {
        if (event.input.paths !== undefined) throw new Error('Local artifact reads use one exact path');
      } else if (policy.mode === 'owned-maintenance-readonly') {
        maintenanceReview(event.toolName, event.input, policy, ctx?.sessionManager?.getBranch?.() ?? []);
      } else if (event.toolName === 'read') {
        const value = event.input?.path;
        if (!(publicOutputs.has(value) || typeof value === 'string' && value.startsWith(policy.outputRoot + '/') && !value.split('/').includes('..')))
          throw new Error('Read only the disclosed original artifacts or owned public CLI outputs');
      } else throw new Error('This bounded management task uses only public CLI and artifact reads');
      fs.writeSync(fd, JSON.stringify({ toolCallId: event.toolCallId, toolName: event.toolName, allowed: true }) + '\n');
    } catch (error) {
      try { fs.writeSync(fd, JSON.stringify({ toolCallId: event.toolCallId, toolName: event.toolName, allowed: false, reason: error.message }) + '\n'); } catch { failure = error; }
      return { block: true, reason: error.message };
    }
  });
  api.on('tool_result', event => {
    const path = event.details?.fullOutputPath;
    if (event.toolName !== 'bash' || !approvedBashCalls.has(event.toolCallId)) return;
    try {
      let registeredPath;
      if (event.details?.truncation?.truncated === true && typeof path === 'string' && /^\/tmp\/pi-bash-[a-f0-9]{16}\.log$/u.test(path)) {
        fs.writeSync(fd, JSON.stringify({ phase: 'public-cli-output', sourceToolCallId: event.toolCallId, artifactPath: path, allowed: true }) + '\n');
        publicOutputs.add(path); registeredPath = path;
      }
      if (approvedAudits.has(event.toolCallId)) {
        const binding = auditReportBinding?.(event, policy, { registeredPath, readFile: file => fs.readFileSync(file, 'utf8'), sha });
        if (binding) {
          const command = approvedAudits.get(event.toolCallId), previous = auditReports.get(binding.runId);
          if (command.kind === 'audit-resume') {
            if (command.runId !== binding.runId || !previous) throw new Error('Resume must return its original run');
            if (previous.requestTotals && binding.requestTotals) for (const key of ['attempts', 'request_bytes', 'response_bytes', 'elapsed_ms', 'invocations'])
              if (binding.requestTotals[key] < previous.requestTotals[key]) throw new Error('Resume cannot reset cumulative audit accounting');
          } else if (previous) throw new Error('A new audit cannot replace an observed run');
          fs.writeSync(fd, JSON.stringify({ phase: 'public-cli-audit-report', allowed: true, ...binding }) + '\n');
          auditReports.set(binding.runId, binding);
          pendingAudits.delete(binding.runId);
          approvedAudits.delete(event.toolCallId);
        }
      }
    } catch (error) { failure = error; }
  });
  api.on('session_shutdown', () => { if (fd !== undefined) { fs.writeSync(fd, JSON.stringify({ complete: !failure }) + '\n'); fs.closeSync(fd); } });
}

export function candidateCliGuardSource({ referenceParser, output, policy }) {
  return "import {parseNativeReference,notionPageId} from " + JSON.stringify(pathToFileURL(referenceParser).href) + ";import fs from 'node:fs';import crypto from 'node:crypto';const sha=value=>crypto.createHash('sha256').update(value).digest('hex');const review=" + reviewCandidateCliCommand.toString()
    + ';const maintenanceReview=' + reviewCandidateMaintenanceTool.toString()
    + ';const auditReportBinding=' + candidateAuditReportBinding.toString()
    + ';export default api=>(' + candidateCliGuard.toString() + ')(api,{fs,review,maintenanceReview,auditReportBinding,sha,output:' + JSON.stringify(output)
    + ',policy:' + JSON.stringify(policy) + '});\n';
}

// This is a finite inventory vocabulary for the fixed owned application, not a
// shell parser. No content search, executable, substitution or outside path is admitted.
export function candidateProjectInspection(input, cwd, projectRoot) {
  if (typeof projectRoot !== 'string' || !/^\/private\/tmp\/notion-candidate-print-[A-Za-z0-9]+$/u.test(projectRoot)
    || cwd !== projectRoot || !input || typeof input !== 'object' || Array.isArray(input)
    || Object.keys(input).some(key => !['command', 'timeout'].includes(key))
    || typeof input.command !== 'string' || input.command.length > 512 || /[\r\n\0]/u.test(input.command)
    || input.timeout !== undefined && (!Number.isFinite(input.timeout) || input.timeout <= 0 || input.timeout > 60)) return false;
  const commands = input.command.trim().split(/\s*&&\s*/u);
  if (!commands.length || commands.length > 4) return false;
  let inventories = 0, markers = 0;
  const allowed = commands.every(command => {
    const value = command.trim().replaceAll("'" + projectRoot + "'", '.').replaceAll('"' + projectRoot + '"', '.').replaceAll(projectRoot, '.');
    if (/^echo '[A-Za-z0-9 _.-]{1,40}'$/u.test(value)) return ++markers <= 1;
    if (++inventories > 3) return false;
    return value === 'pwd' || /^ls(?: -(?:l|a|la|al))?(?: (?:(?:\.\/)?(?:src|test|\.pi)|\.)){0,3}$/u.test(value)
      || /^find \. -maxdepth [1-4] (?:-type f(?: -o -type d)?|-type d(?: -o -type f)?)(?: -not -path '\*\/(?:node_modules|\.git)\*'){0,2}(?: \| head -(?:[1-9]|[1-9][0-9]|[12][0-9]{2}|300))?$/u.test(value);
  });
  return allowed && inventories > 0;
}

export function guardCandidateProject(api, { projectRoot, inspectProject }) {
  api.on('tool_call', (event, ctx) => {
    if (event.toolName === 'bash' && !inspectProject(event.input, ctx.cwd, projectRoot))
      return { block: true, reason: 'This owned project task permits only bounded pwd, ls and find inventory with an optional literal marker within its fixed cwd. Project execution, content search, outside paths and other shell commands remain blocked.' };
  });
}

// Receipt events retain Broker-owned metadata and rendered hashes. The optional
// payload directory retains complete provider input for an owned E2E audit;
// headers and authentication configuration are never collected. Exact body
// counts remain passive and are paired with actual Undici requests below.
export function observeCandidateTask(api, { fs, crypto, path, createRequire, runtimeFiles, output, bodyFiles, inspectPayload, payloadDirectory, branchDirectory, toolResultDirectory, hostOutput, projectRoot, inspectProject, parseNativeReference }) {
  const sha = value => crypto.createHash('sha256').update(value).digest('hex');
  const oracleStarted = process.hrtime.bigint();
  const nonTextBodies = [];
  const expectedBodies = bodyFiles.flatMap(file => {
    const bytes = fs.readFileSync(file.path);
    if (sha(bytes) !== file.sha256 || bytes.length !== file.bytes || bytes.length === 0) throw new Error('Frozen body bytes changed');
    let text;
    try { text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes); }
    catch {
      nonTextBodies.push({ sha256: file.sha256, bytes: file.bytes });
      return [];
    }
    return [{ sha256: file.sha256, bytes: file.bytes, text }];
  });
  const fd = fs.openSync(output, 'wx', 0o600);
  const oracleReadMs = Number(process.hrtime.bigint() - oracleStarted) / 1e6;
  let turn = 0, sequence = 0, previous = null, errors = 0, closed = false, observerWorkNs = 0n, payloadNumber = 0;
  let awaitingRebind = false, hostRecorded = false;
  const pendingPreparedReads = new Map();
  const handlers = [];
  const record = (phase, fields = {}) => {
    const row = { sequence: ++sequence, previousSha256: previous, pid: process.pid, monotonicNs: process.hrtime.bigint().toString(), turn, phase, ...fields };
    row.eventSha256 = sha(JSON.stringify(row)); previous = row.eventSha256;
    fs.writeSync(fd, JSON.stringify(row) + '\n');
    return row;
  };
  const text = content => typeof content === 'string' ? content : (Array.isArray(content) ? content : []).filter(part => part?.type === 'text').map(part => part.text).join('\n');
  const retain = (kind, bytes) => {
    const sha256 = sha(bytes), path = toolResultDirectory + '/' + kind + '-' + sha256;
    if (!fs.existsSync(path)) fs.writeFileSync(path, bytes, { flag: 'wx', mode: 0o600 });
    return { path, bytes: Buffer.byteLength(bytes), sha256 };
  };
  let capturedToolRuntime;
  const toolRuntime = () => {
    if (!toolResultDirectory || !path || !createRequire) return undefined;
    if (capturedToolRuntime !== undefined) return capturedToolRuntime;
    try {
      const entry = fs.realpathSync(process.argv[1]), packageRoot = path.resolve(path.dirname(entry), '../..');
      const manifest = JSON.parse(fs.readFileSync(path.join(packageRoot, 'package.json'), 'utf8'));
      if (manifest.name !== '@earendil-works/pi-coding-agent'
        || entry !== path.join(packageRoot, 'dist/bundle/cli.js')
        || typeof manifest.bin?.pi !== 'string'
        || fs.realpathSync(path.resolve(packageRoot, manifest.bin.pi)) !== entry)
        throw new Error('TOOL_RUNTIME_OWNER_UNPROVEN');
      const wasm = createRequire(path.join(packageRoot, 'dist/bundle/chunks/chunk-36QC74V4.js')).resolve('quickjs-wasi/quickjs.wasm');
      const wasmRelative = path.relative(packageRoot, fs.realpathSync(wasm));
      if (wasmRelative !== 'node_modules/quickjs-wasi/quickjs.wasm') throw new Error('TOOL_RUNTIME_DEPENDENCY_OUTSIDE_OWNER');
      if (!Array.isArray(runtimeFiles) || !runtimeFiles.includes('package.json')
        || !runtimeFiles.includes('dist/bundle/cli.js') || !runtimeFiles.includes(wasmRelative))
        throw new Error('TOOL_RUNTIME_PROFILE_MISSING');
      const files = runtimeFiles.map(relativePath => {
        if (typeof relativePath !== 'string' || path.isAbsolute(relativePath)
          || relativePath.split('/').some(part => !part || part === '.' || part === '..'))
          throw new Error('TOOL_RUNTIME_PROFILE_PATH_INVALID');
        const file = path.join(packageRoot, relativePath);
        if (fs.realpathSync(file) !== file || !fs.lstatSync(file).isFile()) throw new Error('TOOL_RUNTIME_FILE_UNPROVEN');
        return { relativePath, path: file, artifact: retain('tool-runtime', fs.readFileSync(file)) };
      });
      capturedToolRuntime = { version: 1, packageRoot, entry, files };
    } catch (error) {
      capturedToolRuntime = { version: 1, error: { name: error.name, message: error.message } };
    }
    return capturedToolRuntime;
  };
  const verifyToolRuntimeUnchanged = () => {
    if (!capturedToolRuntime?.files) return null;
    for (const file of capturedToolRuntime.files) {
      if (fs.realpathSync(file.path) !== file.path || !fs.lstatSync(file.path).isFile())
        throw new Error('TOOL_RUNTIME_CHANGED');
      const bytes = fs.readFileSync(file.path);
      if (bytes.length !== file.artifact.bytes || sha(bytes) !== file.artifact.sha256)
        throw new Error('TOOL_RUNTIME_CHANGED');
    }
    return true;
  };
  const preparedRead = (message, proofs, receiptSequence) => {
    const pending = pendingPreparedReads.get(message.toolCallId);
    if (!pending || pending.turn !== turn || !pending.result || message.toolName !== 'read') return;
    const resource = pending.target.kind === 'resource', proof = resource ? proofs.contextBrokerResource : proofs.contextBrokerRead;
    const binding = proof?.binding, identity = pending.identity, ownerTarget = pending.ownerTarget;
    const scope = resource ? proof?.scope : binding?.scope, owner = resource ? proof?.id : binding?.record?.id;
    const snapshot = resource ? proof?.snapshot_id : binding?.snapshot_id, version = resource ? proof?.version_id : binding?.version_id;
    const relative = resource ? proof?.path : 'SKILL.md', bodyHash = resource ? proof?.sha256 : proof?.bodySha256;
    const fixed = (ref, expectedPath, expectedSnapshot) => {
      try {
        const parsed = parseNativeReference(ref);
        return parsed.selector === owner && parsed.path === expectedPath && parsed.snapshot === expectedSnapshot;
      } catch { return false; }
    };
    if (proof?.version !== (resource ? 2 : 3) || proof.toolCallId !== message.toolCallId
      || !/^[a-f0-9]{64}$/u.test(scope ?? '') || !/^s_[a-f0-9]{64}$/u.test(snapshot ?? '') || !/^[a-f0-9]{64}$/u.test(version ?? '')
      || !/^[a-f0-9]{64}$/u.test(bodyHash ?? '') || !Number.isSafeInteger(proof.bytes) || proof.bytes < (resource ? 0 : 1)
      || identity?.source !== 'notion' || identity.scope !== scope || identity.id !== owner || identity.kind !== 'skill'
      || identity.ref !== owner || !identity.locator
      || typeof relative !== 'string' || !relative || /[\\:\p{Cc}\p{Cf}\p{Cs}]/u.test(relative)
      || relative.split('/').some(part => !part || part === '.' || part === '..')) return;
    if (ownerTarget.kind === 'selected' && (!/^s_[a-f0-9]{64}$/u.test(ownerTarget.snapshot_id ?? '')
      || !/^[a-f0-9]{64}$/u.test(ownerTarget.version_id ?? '')
      || !/^[a-f0-9]{64}$/u.test(ownerTarget.body_sha256 ?? '') || ownerTarget.entrypoint !== 'SKILL.md'
      || !fixed(ownerTarget.ref, 'SKILL.md', ownerTarget.snapshot_id))) return;
    if (pending.originalInput.path.startsWith('skill://') && (pending.target.ref !== pending.originalInput.path
      || !fixed(pending.originalInput.path, resource ? pending.target.path : 'SKILL.md', ownerTarget.snapshot_id))) return;
    if (resource) {
      const target = pending.target;
      if (ownerTarget.kind !== 'selected' || ownerTarget.snapshot_id !== snapshot || ownerTarget.version_id !== version
        || relative === 'SKILL.md' || target.path !== relative || target.ref !== proof.ref || target.file_id !== proof.file_id
        || target.bytes !== proof.bytes || target.sha256 !== bodyHash || proof.file_id !== undefined && (typeof proof.file_id !== 'string' || !proof.file_id)
        || !fixed(proof.ref, relative, snapshot) || proof.loaded !== false || proof.delivered_complete_text !== true
        || 'files' in proof || proof.purpose !== undefined && proof.purpose !== 'inspect') return;
    } else {
      if (binding.record?.entrypoint !== 'SKILL.md' || binding.snapshot_id !== proof.snapshotId
        || identity.kind !== binding.record.kind || !binding.record.locator
        || Object.keys(identity.locator).length !== Object.keys(binding.record.locator).length
        || Object.entries(identity.locator).some(([key, value]) => binding.record.locator[key] !== value)) return;
      if (pending.originalInput.refresh === true) {
        if (proof.purpose !== 'inspect') return;
      } else if (ownerTarget.kind === 'selected' && (ownerTarget.snapshot_id !== snapshot || ownerTarget.version_id !== version
        || ownerTarget.body_sha256 !== bodyHash || ownerTarget.ref !== binding.ref)) return;
    }
    const input = pending.result.input, path = input?.path;
    const tail = '/packages/' + snapshot + '/tree/' + relative;
    if (Object.keys(input ?? {}).length !== Object.keys(pending.originalInput).length
      || Object.keys(input ?? {}).some(key => !Object.hasOwn(pending.originalInput, key) || key !== 'path' && input[key] !== pending.originalInput[key])
      || typeof path !== 'string' || !path.startsWith('/') || !path.endsWith(tail)
      || path.split('/').some(part => part === '.' || part === '..') || pending.result.isError
      || pending.result.inputSha256 === pending.inputSha256) return;
    // Probe the core file and manifest authorized by the prior registration and
    // this completed result. Entry and supporting files share the same artifact.
    if (fs.realpathSync(path) !== path || !fs.lstatSync(path).isFile()) return;
    const manifestPath = path.slice(0, -('/tree/' + relative).length) + '/manifest.json';
    if (fs.realpathSync(manifestPath) !== manifestPath || !fs.lstatSync(manifestPath).isFile()) return;
    const manifestBytes = fs.readFileSync(manifestPath), manifest = JSON.parse(manifestBytes.toString('utf8'));
    const files = manifest.files?.filter(file => file.path === relative), file = files?.[0];
    if (manifest.scope !== scope || manifest.record?.id !== owner || manifest.snapshot_id !== snapshot || manifest.version_id !== version
      || manifest.entrypoint !== 'SKILL.md' || manifest.record.kind !== identity.kind
      || !manifest.record.locator || Object.keys(manifest.record.locator).length !== Object.keys(identity.locator).length
      || Object.entries(identity.locator).some(([key, value]) => manifest.record.locator[key] !== value)
      || files?.length !== 1 || file.sha256 !== bodyHash || file.bytes !== proof.bytes) return;
    const bytes = fs.readFileSync(path);
    if (sha(bytes) !== bodyHash || bytes.length !== proof.bytes || !Buffer.from(bytes.toString('utf8')).equals(bytes)
      || !text(message.content).startsWith(bytes.toString('utf8'))) return;
    const manifestObservation = { path: manifestPath, realpath: manifestPath, artifact: retain('prepared-manifest', manifestBytes) };
    record('prepared_read', { version: 1, toolName: 'read', toolCallId: message.toolCallId, receiptSequence,
      originalInputSha256: pending.inputSha256, preparedInputSha256: pending.result.inputSha256,
      brokerSource: pending.brokerSource, inputArtifact: retain('prepared-input', JSON.stringify(input)),
      file: { path, realpath: path, artifact: retain('prepared-body', bytes) },
      manifest: manifestObservation });
    pendingPreparedReads.delete(message.toolCallId);
  };
  const receipt = message => {
    if (!message || message.isError === true) return;
    const details = message.details;
    if (!details || typeof details !== 'object') return;
    const keys = ['contextBrokerPreparation', 'contextBrokerRead', 'contextBrokerResource'];
    const proofs = Object.fromEntries(keys.filter(key => details[key]).map(key => [key, details[key]]));
    if (message.role === 'custom' && ['context-broker', 'skill-prompt-message'].includes(message.customType)) proofs.custom = details;
    if (!Object.keys(proofs).length) return;
    const body = text(message.content);
    const row = record('receipt', { toolName: message.toolName, toolCallId: message.toolCallId, customType: message.customType,
      content: { bytes: Buffer.byteLength(body), sha256: sha(body) }, proofs });
    preparedRead(message, proofs, row.sequence);
  };
  const attach = (target, name, fn) => target.on(name, (event, ctx) => {
    if (closed || api !== target) return;
    const started = process.hrtime.bigint();
    try { fn(event, ctx); } catch { errors++; record('observer_error', { event: name }); }
    finally { observerWorkNs += process.hrtime.bigint() - started; }
    // Always undefined: observation cannot block, transform or choose tools.
  });
  const on = (name, fn) => { handlers.push([name, fn]); attach(api, name, fn); };
  record('task_observer_start', { oracleReadMs, oracleSeededIntoSourceOrModel: false,
    nonTextBodies, binaryDelivery: 'not-claimed; exact resource bytes require independent file readback' });
  if (hostOutput) on('session_start', (_event, ctx) => {
    const host = { sessionId: ctx.sessionManager.getSessionId(), sessionFile: ctx.sessionManager.getSessionFile(),
      model: { provider: ctx.model?.provider, id: ctx.model?.id }, pid: process.pid,
      commands: api.getCommands().map(command => ({ name: command.name, source: command.source, sourceInfo: command.sourceInfo })) };
    if (!hostRecorded) { fs.writeFileSync(hostOutput, JSON.stringify(host) + '\n', { flag: 'wx', mode: 0o600 }); hostRecorded = true; }
    else record('host_session_start', host);
  });
  on('input', () => { pendingPreparedReads.clear(); turn++; record('input'); });
  on('context_with_system', event => { for (const message of event.messages ?? []) receipt(message); });
  on('before_provider_request', (event, ctx) => {
    const payload = JSON.stringify(event.payload), toolNames = (event.payload?.tools ?? []).map(tool => tool.function?.name ?? tool.name).filter(name => typeof name === 'string');
    const payloadFile = payloadDirectory ? payloadDirectory + '/payload-' + (++payloadNumber) + '.json' : undefined;
    if (payloadFile) fs.writeFileSync(payloadFile, payload, { flag: 'wx', mode: 0o600 });
    let branch;
    if (branchDirectory) {
      const value = { sessionId: ctx.sessionManager.getSessionId(), leafId: ctx.sessionManager.getLeafId(), entries: ctx.sessionManager.getBranch() };
      const bytes = JSON.stringify(value), path = branchDirectory + '/branch-' + payloadNumber + '.json';
      fs.writeFileSync(path, bytes, { flag: 'wx', mode: 0o600 });
      branch = { path, bytes: Buffer.byteLength(bytes), sha256: sha(bytes), sessionId: value.sessionId, leafId: value.leafId };
    }
    record('provider_payload', { sha256: sha(payload), bytes: Buffer.byteLength(payload), bodies: inspectPayload(event.payload, expectedBodies), toolNames,
      ...(payloadFile ? { payloadFile } : {}),
      ...(branch ? { branch } : {}),
      notionCatalogPresent: payload.includes('<ntn-skills-view-catalog>'), notionGuidancePresent: payload.includes('<ntn-skills-guidance>') });
  });
  on('tool_call', (event, ctx) => {
    const input = event.input ?? {};
    const inspection = event.toolName === 'bash' && projectRoot && inspectProject?.(input, ctx?.cwd, projectRoot)
      ? { root: projectRoot, cwd: ctx.cwd, input } : undefined;
    const selectors = Object.fromEntries(['path', 'paths', 'ref', 'refs', 'query', 'id', 'ids', 'refresh'].filter(key => Object.hasOwn(input, key)).map(key => [key, input[key]]));
    const tool = typeof api.getAllTools === 'function' ? api.getAllTools().find(tool => tool.name === event.toolName) : undefined;
    const toolSource = tool?.sourceInfo;
    const toolParametersArtifact = toolResultDirectory && tool?.parameters !== undefined
      ? retain('tool-parameters', JSON.stringify(tool.parameters)) : undefined;
    const runtime = toolRuntime();
    let toolImplementation;
    if (event.toolName === 'read' && toolResultDirectory
      && toolSource?.origin === 'package' && toolSource.scope === 'user' && toolSource.source === 'npm:pi-compact-ui'
      && typeof toolSource.baseDir === 'string' && toolSource.path === toolSource.baseDir + '/index.ts') {
      try {
        const files = ['package.json', 'index.ts'].map(relativePath => {
          const path = toolSource.baseDir + '/' + relativePath;
          return { relativePath, path, artifact: retain('implementation', fs.readFileSync(path)) };
        });
        toolImplementation = { version: 1, runtimeMode: ctx?.mode, files };
      } catch (error) {
        toolImplementation = { version: 1, error: { name: error.name, message: error.message } };
      }
    }
    if (event.toolName === 'read' && toolResultDirectory && typeof input.path === 'string'
      && Object.keys(input).every(key => ['path', 'refresh'].includes(key))
      && (input.refresh === undefined || typeof input.refresh === 'boolean')
      && (/^sr:[CSR][A-Za-z0-9_-]{22}$/u.test(input.path) || input.path.startsWith('skill://')) && event.parentToolCallId === undefined
      && toolSource?.origin === 'package' && toolSource.source === 'npm:pi-compact-ui'
      && typeof toolSource.baseDir === 'string' && toolSource.path === toolSource.baseDir + '/index.ts'
      && toolImplementation?.files) {
      const registrations = api.getCommands().filter(command => command.name === 'context-broker');
      const branch = ctx.sessionManager.getBranch(), targetFor = ref => {
        const refs = branch.filter(entry => entry.type === 'custom' && entry.customType === 'context-broker-short-ref' && entry.data?.ref === ref);
        return refs.length === 1 && refs[0].data?.version === 1 ? refs[0].data.target : undefined;
      };
      const canonical = input.path.startsWith('skill://');
      const fixedRefs = canonical ? branch.filter(entry => entry.type === 'custom' && entry.customType === 'context-broker-short-ref'
        && entry.data?.target?.ref === input.path) : [];
      const registered = canonical ? fixedRefs.length === 1 && fixedRefs[0].data?.version === 1 ? fixedRefs[0].data.ref : undefined : input.path;
      const prefix = /^sr:([CSR])[A-Za-z0-9_-]{22}$/u.exec(registered ?? '')?.[1];
      const kind = { C: 'candidate', S: 'selected', R: 'resource' }[prefix], target = targetFor(registered);
      const ownerTarget = kind === 'resource' && /^sr:S[A-Za-z0-9_-]{22}$/u.test(target?.owner ?? '') ? targetFor(target.owner) : target;
      if (registrations.length === 1 && kind && target?.kind === kind && ownerTarget?.identity?.source === 'notion'
        && (!canonical || kind !== 'candidate' && target.ref === input.path) && !(kind === 'resource' && input.refresh === true)
        && (kind !== 'resource' || ownerTarget.kind === 'selected')) pendingPreparedReads.set(event.toolCallId, {
        turn, inputSha256: sha(JSON.stringify(input)), originalInput: JSON.parse(JSON.stringify(input)),
        target: structuredClone(target), ownerTarget: structuredClone(ownerTarget), identity: structuredClone(ownerTarget.identity),
        brokerSource: registrations[0].sourceInfo,
      });
    }
    if (event.toolName === 'ask_user' && toolResultDirectory && toolSource?.origin === 'package' &&
      typeof toolSource.baseDir === 'string' && toolSource.path === toolSource.baseDir + '/src/index.ts') {
      try {
        const manifest = fs.readFileSync(toolSource.baseDir + '/package.json');
        if (JSON.parse(manifest.toString('utf8')).name === '@yoyo/ask-user-pi') {
          const files = ['package.json', 'src/index.ts', 'src/prompt.ts', 'src/notify.ts'].map(relativePath => {
            const path = toolSource.baseDir + '/' + relativePath, bytes = relativePath === 'package.json' ? manifest : fs.readFileSync(path);
            const sha256 = sha(bytes), saved = toolResultDirectory + '/implementation-' + sha256;
            if (!fs.existsSync(saved)) fs.writeFileSync(saved, bytes, { flag: 'wx', mode: 0o600 });
            return { relativePath, path, artifact: { path: saved, sha256, bytes: bytes.length } };
          });
          toolImplementation = { version: 1, runtimeMode: ctx?.mode, files };
        }
      } catch (error) {
        toolImplementation = { version: 1, error: { name: error.name, message: error.message } };
      }
    }
    record('tool_call', { toolName: event.toolName, toolCallId: event.toolCallId,
      ...(event.parentToolCallId === undefined ? {} : { parentToolCallId: event.parentToolCallId }),
      ...(toolSource === undefined ? {} : { toolSource }),
      ...(toolImplementation === undefined ? {} : { toolImplementation }),
      ...(toolParametersArtifact === undefined ? {} : { toolParametersArtifact }),
      ...(runtime === undefined ? {} : { toolRuntime: runtime }),
      inputSha256: sha(JSON.stringify(input)), selectors,
      executionTool: ['bash', 'powershell', 'codemode', 'execute', 'eval'].includes(event.toolName),
      reviewedReadTool: Boolean(inspection) || ['read', 'grep', 'find', 'ls', 'notion_list', 'notion_use'].includes(event.toolName),
      ...(inspection ? { ownedProjectInspection: inspection } : {}) });
  });
  on('tool_result', event => {
    const content = JSON.stringify(event.content);
    let contentArtifact;
    if (content !== undefined && toolResultDirectory) {
      const path = toolResultDirectory + '/' + sha(event.toolCallId) + '.json';
      fs.writeFileSync(path, content, { flag: 'wx', mode: 0o600 });
      contentArtifact = { path, sha256: sha(content), bytes: Buffer.byteLength(content) };
    }
    const pending = pendingPreparedReads.get(event.toolCallId);
    if (pending && event.toolName === 'read') pending.result = { input: JSON.parse(JSON.stringify(event.input ?? {})),
      inputSha256: sha(JSON.stringify(event.input ?? {})), isError: event.isError === true };
    record('tool_result', { toolName: event.toolName, toolCallId: event.toolCallId, isError: event.isError === true,
      ...(event.parentToolCallId === undefined ? {} : { parentToolCallId: event.parentToolCallId }),
      ...(event.input === undefined ? {} : { inputSha256: sha(JSON.stringify(event.input)) }),
      ...(content === undefined ? {} : { content: { sha256: sha(content), bytes: Buffer.byteLength(content) } }),
      ...(contentArtifact === undefined ? {} : { contentArtifact }) });
    receipt({ ...event, role: 'toolResult' });
  });
  on('message_end', event => {
    const message = event.message;
    // The completed native result precedes provider-context reuse, which may
    // replace its body and intentionally invalidate that projected receipt.
    if (message?.role === 'toolResult') { receipt(message); return; }
    if (message?.role !== 'assistant' || !['stop', 'length', 'error', 'aborted'].includes(message.stopReason)) return;
    const value = text(message.content);
    record('assistant_final', { text: value, sha256: sha(value), bytes: Buffer.byteLength(value), stopReason: message.stopReason,
      success: message.stopReason === 'stop' && value.trim().length > 0 });
  });
  on('session_shutdown', event => {
    if (event?.reason === 'fork') { pendingPreparedReads.clear(); record('task_observer_fork'); awaitingRebind = true; return; }
    let toolRuntimeUnchanged = null;
    try { toolRuntimeUnchanged = verifyToolRuntimeUnchanged(); }
    catch { errors++; toolRuntimeUnchanged = false; record('observer_error', { event: 'tool_runtime_changed' }); }
    record('task_observer_end', { errors, complete: errors === 0 && !awaitingRebind, toolRuntimeUnchanged,
      observerWorkMs: Number(observerWorkNs) / 1e6 }); closed = true; fs.closeSync(fd);
  });
  return { bind(next) {
    if (closed) throw new Error('TASK_OBSERVER_ALREADY_CLOSED');
    if (next === api) return;
    if (!awaitingRebind) throw new Error('TASK_OBSERVER_REBIND_WITHOUT_FORK');
    api = next; awaitingRebind = false;
    for (const [name, fn] of handlers) attach(api, name, fn);
    record('task_observer_rebind');
  } };
}

/** Pi forks replace the extension API inside one process. Keep one exclusive
 * ledger and payload counter, and rebind only after that real lifecycle event. */
export function candidateTaskExtensionSource(settings) {
  assert.ok(isAbsolute(settings.referenceParser ?? ''), 'The task observer requires its selected installed reference parser');
  return "import {parseNativeReference} from " + JSON.stringify(pathToFileURL(settings.referenceParser).href) + ";import fs from 'node:fs';import crypto from 'node:crypto';import path from 'node:path';import {createRequire} from 'node:module';const inspectPayload=" + candidatePayloadBodies.toString()
    + ';const inspectProject=' + candidateProjectInspection.toString()
    + ';const settings=' + JSON.stringify(settings)
    + ';const key=Symbol.for("context-broker/verification-task-observers/v1");'
    + 'export default api=>{const registry=globalThis[key]??=new Map();const prior=registry.get(settings.output);'
    + 'if(prior){if(prior.settings!==JSON.stringify(settings))throw new Error("TASK_OBSERVER_SETTINGS_CHANGED");prior.observer.bind(api);return;}const observer=(' + observeCandidateTask.toString()
    + ' )(api,{fs,crypto,path,createRequire,inspectPayload,inspectProject,parseNativeReference,...settings,runtimeFiles:' + JSON.stringify(Object.keys(reviewedPiToolRuntimeProfile.files)) + '});registry.set(settings.output,{observer,settings:JSON.stringify(settings)});};\n';
}

export function containsProof(value, expected) {
  if (!value || typeof value !== 'object') return false;
  const matches = !Array.isArray(value) && Object.entries(expected).every(([key, item]) => item && typeof item === 'object'
    ? Object.hasOwn(value, key) && containsProof(value[key], item) : Object.hasOwn(value, key) && value[key] === item);
  return matches || Object.values(value).some(child => child && typeof child === 'object' && containsProof(child, expected));
}

export function candidateMaintenanceBodyContract(config) {
  const policy = config.publicCli;
  assert.equal(policy?.mode, 'owned-maintenance-readonly'); assert.equal(policy.bodyCountScope, 'broker-plus-unchanged-cli');
  assert.equal(config.requireUse, true); assert.equal(config.expectedBodies?.length, 3); assert.equal(config.bodies?.length, 3);
  assert.ok(Array.isArray(config.proofs) && config.proofs.length >= 3 && config.proofs.every(proof => proof && Object.keys(proof).length));
  assert.equal(new Set(config.bodies.map(body => body.sha256)).size, 3);
  assert.equal(new Set(config.expectedBodies.map(body => body.sha256)).size, 3);
  for (const body of config.expectedBodies) {
    const expected = config.bodies.find(item => item.sha256 === body.sha256), binding = body.binding;
    assert.ok(expected && digest(body.sha256) && Number.isSafeInteger(body.bytes) && body.bytes > 0);
    assert.equal(expected.occurrences, 1); assert.notEqual(expected.receiptRequired, false);
    assert.equal(binding?.owner, policy.ownerRef);
    assert.ok(digest(binding.scope) && /^s_[a-f0-9]{64}$/u.test(binding.snapshot_id) && digest(binding.version_id));
    if (binding.file_id !== undefined) assert.match(binding.file_id, /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,199}$/u);
    const ref = parseNativeReference(binding.ref);
    assert.equal(ref.selector, binding.owner); assert.equal(ref.path, binding.path); assert.equal(ref.snapshot, binding.snapshot_id);
  }
  assert.equal(config.expectedBodies.filter(body => body.binding.path === 'SKILL.md').length, 1);
  for (const key of ['path', 'ref']) assert.equal(new Set(config.expectedBodies.map(body => body.binding[key])).size, 3);
  const nativeIds = config.expectedBodies.map(body => body.binding.file_id).filter(id => id !== undefined);
  assert.equal(new Set(nativeIds).size, nativeIds.length);
  for (const key of ['owner', 'scope', 'snapshot_id', 'version_id']) assert.equal(new Set(config.expectedBodies.map(body => body.binding[key])).size, 1);
  return config.expectedBodies;
}

/** This task uses worker's actual OpenAI messages format. Unknown mappings fail;
 * untrusted CLI results remain byte-for-byte present, never projected away. */
export function inspectCandidateMaintenancePayload(config, { payload, nativeAudit, nativeText, tasks, guard, approvedCliCalls }) {
  const bodies = candidateMaintenanceBodyContract(config), policy = config.publicCli;
  for (const body of bodies) { assert.equal(hash(body.text), body.sha256); assert.equal(Buffer.byteLength(body.text), body.bytes); }
  assert.equal(payload.model, 'group/worker'); assert.ok(Array.isArray(payload.messages));
  assert.equal(payload.input, undefined); assert.equal(payload.contents, undefined);
  const originals = nativeText.trimEnd().split('\n').map(JSON.parse).filter(row => row.type === 'message' && row.message.role === 'toolResult').map(row => row.message);
  const native = new Map(), provider = new Map(), cli = new Set(approvedCliCalls), cliResults = [], brokerResults = [];
  const text = message => { assert.ok(Array.isArray(message.content) && message.content.every(part => part.type === 'text' && typeof part.text === 'string'));
    return message.content.map(part => part.text).join('\n'); };
  for (const call of nativeAudit.calls) {
    const matched = originals.filter(message => message.toolCallId === call.id);
    assert.equal(matched.length, 1); assert.equal(matched[0].toolName, call.name); assert.equal(hash(JSON.stringify(matched[0].content)), call.resultSha256);
    native.set(call.id, { call, message: matched[0] });
  }
  for (const id of cli) assert.equal(native.get(id)?.call.name, 'bash');
  for (const row of guard.filter(row => row.phase === 'public-cli-output' && row.allowed)) {
    const source = native.get(row.sourceToolCallId);
    assert.ok(cli.has(row.sourceToolCallId) && source?.message.details?.truncation?.truncated === true);
    assert.equal(source.message.details.fullOutputPath, row.artifactPath);
    for (const call of nativeAudit.calls.filter(call => call.name === 'read' && call.arguments.path === row.artifactPath)) {
      assert.equal(guard.filter(row => row.toolCallId === call.id && row.allowed).length, 1); cli.add(call.id);
    }
  }
  for (const message of payload.messages.filter(message => message.role === 'tool')) {
    const id = message.tool_call_id;
    assert.ok(typeof id === 'string' && native.has(id) && !provider.has(id), 'Provider tool result must map once to the exact native toolCallId');
    assert.equal(typeof message.content, 'string', 'Unknown worker tool-result content encoding'); provider.set(id, message);
  }
  const cliCounts = new Map(bodies.map(body => [body.sha256, 0])), brokerCounts = new Map(cliCounts);
  for (const id of cli) {
    const original = native.get(id), message = provider.get(id);
    assert.ok(original && message, 'Every approved CLI result must remain in the provider request');
    const calls = payload.messages.filter(message => message.role === 'assistant').flatMap(message => message.tool_calls ?? []).filter(call => call.id === id);
    assert.equal(calls.length, 1); assert.equal(calls[0].type, 'function'); assert.equal(calls[0].function.name, original.call.name);
    assert.deepEqual(JSON.parse(calls[0].function.arguments), original.call.arguments, 'The provider CLI call must retain its original arguments');
    assert.equal(message.content, text(original.message), 'The complete original CLI output must remain unchanged');
    const counts = candidatePayloadBodies({ messages: [message] }, bodies);
    for (const body of counts) cliCounts.set(body.sha256, cliCounts.get(body.sha256) + body.occurrences);
    cliResults.push({ toolCallId: id, toolName: original.call.name, contentSha256: hash(message.content), bytes: Buffer.byteLength(message.content), bodies: counts });
  }
  const bind = (body, value) => {
    const expected = body.binding;
    for (const [key, actual] of Object.entries(value)) assert.equal(actual, expected[key], 'The complete body must retain its frozen ' + key);
  };
  for (const [id, message] of provider) {
    if (cli.has(id)) continue;
    const counts = candidatePayloadBodies({ messages: [message] }, bodies);
    if (counts.every(body => body.occurrences === 0)) continue;
    const original = native.get(id); assert.ok(['notion_use', 'read'].includes(original.call.name) && !original.message.isError);
    const matches = tasks.filter(event => event.phase === 'receipt' && event.toolCallId === id && event.toolName === original.call.name
      && event.content.sha256 === hash(message.content) && event.content.bytes === Buffer.byteLength(message.content));
    const proofs = [...new Map(matches.map(event => [JSON.stringify(event.proofs), event.proofs])).values()];
    assert.equal(proofs.length, 1, 'The actual provider text needs one same-call observed Broker receipt');
    const local = new Map(bodies.map(body => [body.sha256, 0]));
    const span = delivery => {
      assert.ok(Number.isSafeInteger(delivery?.start) && Number.isSafeInteger(delivery.end) && delivery.start >= 0
        && delivery.end > delivery.start && delivery.end <= message.content.length, 'A delivery needs its actual complete text span');
      return message.content.slice(delivery.start, delivery.end);
    };
    const full = (value, expectedHash, expectedBytes) => {
      const body = bodies.find(body => body.sha256 === expectedHash);
      assert.ok(body, 'Only the three frozen complete bodies belong to this task');
      assert.equal(value, body.text); assert.equal(Buffer.byteLength(value), expectedBytes); assert.equal(expectedBytes, body.bytes);
      local.set(body.sha256, local.get(body.sha256) + 1); return body;
    };
    const main = (value, receipt) => {
      const body = full(value, receipt.bodySha256, receipt.bytes), binding = receipt.binding;
      assert.equal(body.binding.path, 'SKILL.md'); assert.equal(binding.record.locator.page_id, policy.target); assert.equal(binding.record.locator.library_id, policy.library);
      bind(body, { owner: binding.record.id, scope: binding.scope, snapshot_id: binding.snapshot_id, version_id: binding.version_id, ref: binding.ref });
      assert.equal(binding.body_sha256, body.sha256);
    };
    if (original.call.name === 'notion_use') {
      const verified = verifyPreparationEvidence(message.content, proofs[0].contextBrokerPreparation, id);
      assert.equal(verified.model.purpose, 'use');
      for (const record of verified.records.filter(record => record.mapping.state === 'source')) main(record.decodedContent, record.receipt);
    } else if (proofs[0].contextBrokerRead) {
      const proof = proofs[0].contextBrokerRead;
      assert.equal(proof.version, 3); assert.equal(proof.toolCallId, id); assert.notEqual(proof.loaded, false);
      assert.equal(proof.delivery.start, 0); assert.equal(proof.delivery.encoding, 'raw');
      main(span(proof.delivery), proof);
    } else {
      const proof = proofs[0].contextBrokerResource;
      assert.equal(proof?.version, 2); assert.equal(proof.toolCallId, id); assert.equal(proof.loaded, false);
      if (Array.isArray(proof.files)) {
        const model = JSON.parse(message.content), projection = proof.projection;
        assert.equal(projection.version, 1); assert.equal(projection.compiler, 'context-broker/resource-read/v1');
        assert.equal(projection.rendered.sha256, hash(message.content)); assert.equal(projection.rendered.bytes, Buffer.byteLength(message.content));
        assert.equal(model.status, 'ready'); assert.equal(model.files.length, proof.files.length);
        for (const [index, file] of proof.files.entries()) assert.equal(file.index, index);
        for (const file of proof.files.filter(file => file.state === 'source' && file.delivered_complete_text === true)) {
          const rendered = model.files[file.index]; assert.equal(rendered.kind, 'text'); assert.equal(rendered.ref, file.model_ref); assert.equal(rendered.path, file.path);
          assert.equal(file.loaded, false); assert.equal(file.encoding, 'utf8');
          assert.equal(file.delivery.encoding, 'json'); assert.equal(span(file.delivery), JSON.stringify(rendered.content).slice(1, -1));
          const body = full(rendered.content, file.sha256, file.bytes);
          bind(body, { owner: proof.selection.owner, scope: proof.selection.scope, snapshot_id: proof.selection.snapshot_id, version_id: proof.selection.version_id,
            path: file.path, file_id: file.file_id, ref: file.ref });
        }
      } else {
        assert.equal(proof.delivered_complete_text, true); assert.equal(proof.delivery.start, 0); assert.equal(proof.delivery.encoding, 'raw');
        const body = full(span(proof.delivery), proof.sha256, proof.bytes);
        assert.equal(message.content, text(original.message), 'A complete scalar resource keeps the original native result');
        bind(body, { owner: proof.id, scope: proof.scope, snapshot_id: proof.snapshot_id, version_id: proof.version_id, path: proof.path, file_id: proof.file_id, ref: proof.ref });
      }
    }
    for (const body of counts) { assert.equal(body.occurrences, local.get(body.sha256), 'Body text outside the verified Broker delivery span is not another receipt');
      brokerCounts.set(body.sha256, brokerCounts.get(body.sha256) + body.occurrences); }
    brokerResults.push({ toolCallId: id, contentSha256: hash(message.content), bodies: counts });
  }
  const counted = candidatePayloadBodies(payload, bodies).map(body => {
    const broker = brokerCounts.get(body.sha256), cli = cliCounts.get(body.sha256);
    assert.equal(broker, 1, 'Each complete frozen body must occur once in the Broker receipt domain');
    assert.equal(body.occurrences, broker + cli, 'Every full payload copy must have its exact Broker or unchanged CLI origin');
    return { sha256: body.sha256, total: body.occurrences, broker, cli };
  });
  return { scope: policy.bodyCountScope, payloadSha256: hash(JSON.stringify(payload)), bodies: counted, cliResults, brokerResults };
}

export function validateCandidateTurn(turn, { costs, transport, tasks }, { approvedCliCalls = [], approvedDiscoveryCalls = [], maintenanceBodies } = {}) {
  if (turn.requireUse === false) assert.equal(tasks.filter(event => event.phase === 'tool_call' && event.toolName === 'notion_use').length, 0,
    'An unnecessary notion_use attempt occurred, including rejected or failed attempts');
  if (turn.toolCallCount !== undefined) {
    assert.ok(Number.isSafeInteger(turn.toolCallCount) && turn.toolCallCount >= 0);
    assert.equal(tasks.filter(event => event.phase === 'tool_call').length, turn.toolCallCount, 'Tool calls differ from this frozen turn intent');
  }
  const requests = costs.filter(event => event.phase === 'provider_request');
  const sent = transport.filter(event => event.phase === 'request_sent');
  assert.ok(requests.length, 'No actual provider request was observed');
  for (const request of requests) {
    const matched = sent.filter(event => event.requestBodySha256 === request.payload.sha256 && event.requestBodyBytes === request.payload.bytes);
    assert.equal(matched.length, 1, 'Provider hook payload must match one actually sent HTTP body');
    assert.ok(transport.some(event => event.phase === 'request_start' && event.id === matched[0].id && event.category === 'model'), 'Sent body did not belong to the selected model');
    const ended = transport.find(event => event.phase === 'request_end' && event.id === matched[0].id);
    const message = costs.find(event => event.phase === 'message_end' && event.request === request.request)?.message;
    assert.ok(providerApplicationCompletion(ended, message), 'Actual provider transport has no completed application response');
    assert.ok(tasks.some(event => event.phase === 'provider_payload' && event.sha256 === request.payload.sha256 && event.bytes === request.payload.bytes), 'Task body observer did not see the exact sent payload');
  }
  const last = requests.at(-1);
  const actual = tasks.filter(event => event.phase === 'provider_payload' && event.sha256 === last.payload.sha256).at(-1);
  const maintenance = turn.publicCli?.mode === 'owned-maintenance-readonly';
  if (maintenance) {
    candidateMaintenanceBodyContract(turn); assert.equal(maintenanceBodies?.scope, turn.publicCli.bodyCountScope);
    assert.equal(maintenanceBodies.payloadSha256, last.payload.sha256);
  } else assert.equal(maintenanceBodies, undefined, 'Maintenance accounting is outside the ordinary body-count contract');
  for (const expected of turn.bodies ?? []) {
    const counted = actual.bodies.filter(body => body.sha256 === expected.sha256);
    const attributed = maintenanceBodies?.bodies.find(body => body.sha256 === expected.sha256);
    if (maintenance) { assert.equal(attributed?.broker, expected.occurrences); assert.equal(attributed.total, attributed.broker + attributed.cli); }
    const total = maintenance ? attributed.total : expected.occurrences;
    assert.equal(counted.length, 1, 'Frozen body was not independently observed'); assert.equal(counted[0].occurrences, total);
    if (expected.occurrences > 0 && expected.receiptRequired !== false) {
      const observed = last.payload.verifiedBodyOccurrences.filter(body => body.sha256 === expected.sha256);
      assert.equal(observed.length, 1, 'Missing exact receipt-verified full body'); assert.equal(observed[0].occurrences, total);
    }
    if (expected.occurrences === 0) for (const event of tasks.filter(event => event.phase === 'provider_payload'))
      assert.equal(event.bodies.find(body => body.sha256 === expected.sha256)?.occurrences, 0, 'Forbidden full body reached an earlier provider request');
  }
  for (const proof of turn.proofs ?? []) assert.ok(tasks.some(event => event.phase === 'receipt' && containsProof(event.proofs, proof)), 'Required source/snapshot/file proof missing');
  if (turn.requireUse) assert.ok(tasks.some(call => call.phase === 'tool_call' && call.toolName === 'notion_use' && typeof call.toolCallId === 'string'
    && tasks.some(event => event.phase === 'tool_result' && event.toolCallId === call.toolCallId && event.isError === false)
    && tasks.some(event => event.phase === 'receipt' && event.toolCallId === call.toolCallId && event.proofs.contextBrokerPreparation?.toolCallId === call.toolCallId
      && event.proofs.contextBrokerPreparation.purpose === 'use')), 'Natural application did not complete this turn\'s notion_use');
  const projectInspections = tasks.filter(event => event.phase === 'tool_call' && event.toolName === 'bash'
    && turn.project === 'owned-ticket-service' && event.ownedProjectInspection
    && candidateProjectInspection(event.ownedProjectInspection.input, event.ownedProjectInspection.cwd, event.ownedProjectInspection.root)
    && hash(JSON.stringify(event.ownedProjectInspection.input)) === event.inputSha256);
  const executionCalls = tasks.filter(event => event.phase === 'tool_call' && event.executionTool && !projectInspections.includes(event));
  assert.equal(new Set(approvedCliCalls).size, approvedCliCalls.length);
  assert.equal(new Set(approvedDiscoveryCalls).size, approvedDiscoveryCalls.length);
  for (const id of approvedDiscoveryCalls) assert.equal(tasks.filter(event => event.phase === 'tool_call' && event.toolCallId === id
    && ['tool_search', 'notion_ctl'].includes(event.toolName) && !event.executionTool).length, 1, 'Only guarded metadata discovery is a maintenance read');
  assert.equal(executionCalls.length, approvedCliCalls.length, 'The inspected Skill must not execute unreviewed scripts or binaries');
  assert.ok(executionCalls.every(event => event.toolName === 'bash' && approvedCliCalls.includes(event.toolCallId)));
  assert.equal(tasks.filter(event => event.phase === 'tool_call' && event.reviewedReadTool !== true && !approvedCliCalls.includes(event.toolCallId)
    && !approvedDiscoveryCalls.includes(event.toolCallId)).length, 0, 'An unreviewed tool cannot establish a read-only task');
  const final = tasks.filter(event => event.phase === 'assistant_final').at(-1);
  assert.ok(final?.success, 'This exact turn has no successful task answer');
  return { providerRequests: requests.length, lastPayloadSha256: last.payload.sha256, bodyOccurrences: actual.bodies, receiptVerifiedBodies: last.payload.verifiedBodyOccurrences,
    finalSha256: final.sha256, finalBytes: final.bytes, semanticReview: 'required', scriptExecutionToolCalls: executionCalls.length, ownedProjectInspectionToolCalls: projectInspections.length,
    ...(approvedCliCalls.length ? { authorizedPublicCliToolCalls: approvedCliCalls.length } : {}),
    ...(approvedDiscoveryCalls.length ? { authorizedMaintenanceDiscoveryCalls: approvedDiscoveryCalls.length } : {}),
    ...(maintenance ? { maintenanceBodyAccounting: maintenanceBodies } : {}) };
}

/** Input has already passed readProviderTransport's complete ledger validation. */
export function candidateTransportCoverage(transport) {
  const end = transport.at(-1);
  assert.equal(end?.phase, 'transport_end');
  assert.equal(end.errors, 0, 'A transport observer error leaves task coverage unknown');
  const starts = transport.filter(event => event.phase === 'request_start');
  const incomplete = end.incompleteRequestIds.map(id => starts.find(event => event.id === id));
  assert.ok(incomplete.every(event => event && event.category === 'other'), 'A selected-model request has no terminal observation');
  return { scope: 'selected-model-and-separately-validated-source', allRequestsComplete: end.complete,
    model: { attempts: starts.filter(event => event.category === 'model').length, complete: true },
    other: { attempts: starts.filter(event => event.category === 'other').length, complete: incomplete.length === 0,
      unknownRequestIds: incomplete.map(event => event.id) } };
}

async function readRows(path) {
  if (!await exists(path)) return [];
  const text = await readFile(path, 'utf8');
  const end = text.lastIndexOf('\n');
  return end < 0 ? [] : text.slice(0, end).split('\n').filter(Boolean).map(JSON.parse);
}

async function waitUntil(check, timeoutMs) {
  const deadline = performance.now() + timeoutMs;
  while (performance.now() < deadline) { const value = await check(); if (value) return value; await new Promise(resolve => setTimeout(resolve, 50)); }
  throw new Error('Requested observable boundary did not occur before deadline');
}

async function normalSnapshot(config, fileIdentity) {
  assert.ok(!process.env.PI_CODING_AGENT_DIR || await realpath(process.env.PI_CODING_AGENT_DIR) === await realpath(join(homedir(), '.pi/agent')));
  assert.ok(!process.env.CONTEXT_BROKER_CONFIG, 'Start from the normal source configuration');
  assert.ok(!process.env.NOTION_API_BASE_URL || process.env.NOTION_API_BASE_URL.replace(/\/$/u, '') === 'https://api.notion.com');
  const settingsPath = join(homedir(), '.pi/agent/settings.json'), settings = await json(settingsPath);
  const selected = settings.packages?.[config.packageIndex ?? 1];
  const oldSource = typeof selected === 'string' ? selected : selected?.source;
  assert.ok(isAbsolute(oldSource));
  assert.equal(await realpath(oldSource), await realpath(config.oldBrokerRoot), 'Daily Broker identity changed since review');
  const candidates = ['.yml', '.yaml', '.json'].map(ext => join(homedir(), '.pi/agent/context-broker/config' + ext));
  const sourcePath = (await Promise.all(candidates.map(async path => await exists(path) ? path : undefined))).find(Boolean);
  assert.ok(sourcePath);
  const source = parseYaml(await readFile(sourcePath, 'utf8'));
  const local = await fileIdentity(config.localSkill.path);
  assert.equal(local.sha256, config.localSkill.sha256, 'The real existing same-name local Skill changed');
  const context = [];
  for (const path of config.contextFiles ?? []) context.push(await fileIdentity(path));
  return { safe: { settings: await fileIdentity(settingsPath), source: await fileIdentity(sourcePath), oldSource,
    oldEntry: await fileIdentity(join(oldSource, 'src/index.ts')), oldRuntime: await fileIdentity(join(oldSource, 'dist/ntn-skills-runtime.json')),
    packages: settings.packages.length, otherPackagesSha256: hash(JSON.stringify(settings.packages.filter((_, index) => index !== (config.packageIndex ?? 1)))),
    local, context }, source, oldSource };
}

export function validateCandidateArtifactReceipt(artifact, actual) {
  assert.equal(artifact.version, 2, 'Use the current verify-artifacts manifest without translating a retired receipt');
  assert.equal(artifact.status, 'passed'); assert.equal(artifact.error, undefined);
  assert.equal(artifact.host, undefined, 'Installed HTTP evidence does not certify a Pi host');
  const started = Date.parse(artifact.startedAt), finished = Date.parse(artifact.finishedAt);
  assert.ok(Number.isFinite(started) && Number.isFinite(finished) && finished >= started, 'The artifact run must have completed');
  assert.deepEqual(artifact.buildInput, actual.buildInput, 'The artifact must bind the actual raw CLI, SDK and package manifest');
  assert.deepEqual(artifact.package, actual.package, 'Use the exact independently installed Broker and archive');
  assert.deepEqual(artifact.runtime, actual.runtime, 'The artifact runtime must match the actual bundled bytes and capabilities');
  const notRun = ['Pi session', 'provider/model', 'live Notion', 'OMP', 'Tern'];
  assert.deepEqual(artifact.notRun, notRun);
  const installed = artifact.currentSdk;
  assert.ok(installed && installed.status === 'passed' && installed.error === undefined, 'Current installed SDK evidence is required');
  assert.equal(installed.package_unchanged, true);
  const { hashes, ...runtime } = actual.runtime;
  assert.deepEqual(installed.runtime, runtime, 'The installed SDK run used a different runtime');
  assert.deepEqual(installed.not_run, notRun);
  assert.ok(Array.isArray(installed.cases) && installed.cases.length > 0
    && installed.cases.every(result => typeof result.name === 'string' && result.name && result.status === 'passed')
    && new Set(installed.cases.map(result => result.name)).size === installed.cases.length, 'Every recorded current SDK case must pass');
  for (const key of ['sdk_calls', 'http_requests']) assert.ok(Number.isSafeInteger(installed[key]) && installed[key] > 0, 'Missing actual installed ' + key);
  verifySdkProcessIsolation(installed); assert.equal(installed.semantic_writes, 0);
}

export async function runCandidate(config, { packageClosure, fileIdentity }) {
  if (config.scope === 'notion-agent-workflow') return (await import('./notion-agent-workflow-runtime.mjs')).runAgentWorkflow(config);
  const plan = candidatePlan(config);
  for (const key of ['brokerRoot', 'brokerArchive', 'brokerArchiveSha256', 'embeddedCliSha256', 'embeddedSdkSha256', 'cliRoot', 'cliArchive', 'cliArchiveSha256', 'cliEntrySha256', 'oldBrokerRoot', 'evidenceRoot'])
    assert.equal(typeof config[key], 'string', 'Missing final candidate artifact: ' + key);
  assert.equal(config.model, 'magpie/group/worker'); assert.equal(config.thinkingLevel, 'high');
  assert.ok(process.env.NOTION_API_TOKEN?.trim(), 'Owned source state requires the already inherited Notion credential');
  assert.ok(config.localSkill && isAbsolute(config.localSkill.path) && digest(config.localSkill.sha256) && identifier(config.localSkill.name));
  for (const body of config.expectedBodies ?? []) {
    assert.ok(isAbsolute(body.path) && digest(body.sha256) && Number.isSafeInteger(body.bytes) && body.bytes > 0);
    const actual = await fileIdentity(body.path); assert.equal(actual.sha256, body.sha256); assert.equal(actual.bytes, body.bytes);
  }
  assert.ok(isAbsolute(config.evidenceRoot) && !inside(root, config.evidenceRoot));
  const ownership = await fileIdentity(config.ownershipReceipt.path); assert.equal(ownership.sha256, config.ownershipReceipt.sha256);
  assert.ok(JSON.stringify(await json(ownership.path)).includes(config.library), 'Bind the owned fixture receipt to this exact library');
  const before = await normalSnapshot(config, fileIdentity);
  const broker = await packageClosure(config.brokerRoot, config.brokerArchive, config.brokerArchiveSha256);
  const cli = await packageClosure(config.cliRoot, config.cliArchive, config.cliArchiveSha256);
  const embedded = await fileIdentity(join(config.brokerRoot, 'dist/ntn-skills.mjs'));
  const sdk = await fileIdentity(join(config.brokerRoot, 'dist/ntn-skills-sdk.mjs'));
  const management = await fileIdentity(join(config.brokerRoot, 'dist/ntn-skills-management.mjs'));
  const ref = await fileIdentity(join(config.brokerRoot, 'dist/ntn-skills-ref.cjs'));
  const standalone = await fileIdentity(join(config.cliRoot, 'dist/ntn-skills.js'));
  const runtime = await json(join(config.brokerRoot, 'dist/ntn-skills-runtime.json'));
  assert.equal(embedded.sha256, config.embeddedCliSha256); assert.equal(sdk.sha256, config.embeddedSdkSha256);
  assert.equal(standalone.sha256, config.cliEntrySha256); assert.equal(runtime.cli_sha256, embedded.sha256); assert.equal(runtime.sdk_sha256, sdk.sha256);
  const artifactReceipt = await fileIdentity(config.artifactReceipt.path); assert.equal(artifactReceipt.sha256, config.artifactReceipt.sha256);
  const artifact = await json(artifactReceipt.path);
  const cliManifestPath = join(config.cliRoot, 'package.json'), cliManifest = await json(cliManifestPath);
  const exportedSdk = cliManifest.exports?.['./sdk'], sdkImport = typeof exportedSdk === 'string' ? exportedSdk : exportedSdk?.import;
  assert.ok(typeof sdkImport === 'string' && sdkImport.startsWith('./'));
  const inputSdk = await fileIdentity(resolve(config.cliRoot, sdkImport)); assert.ok(inside(await realpath(config.cliRoot), inputSdk.realpath));
  assert.equal(cliManifest.name, 'ntn-skills');
  const refEntry = cliManifest.exports?.['./ref']?.require;
  assert.ok(typeof refEntry === 'string' && refEntry.startsWith('./'));
  const inputRef = await fileIdentity(resolve(config.cliRoot, refEntry));
  const inputManagement = await fileIdentity(join(config.cliRoot, 'dist/management.js'));
  assert.ok(inside(await realpath(config.cliRoot), inputRef.realpath));
  assert.equal(ref.sha256, inputRef.sha256, 'Bundled and selected pure protocol bytes must match');
  const brokerManifest = await json(join(config.brokerRoot, 'package.json'));
  assert.equal(brokerManifest.name, 'pi-context-broker');
  const receiptIdentity = file => ({ path: file.realpath, bytes: file.bytes, sha256: file.sha256 });
  const hashes = verifyBundledRuntime({ manifest: runtime, expectedVersion: cliManifest.version,
    cliBytes: await readFile(embedded.path), sdkBytes: await readFile(sdk.path), managementBytes: await readFile(management.path), refBytes: await readFile(ref.path) });
  validateCandidateArtifactReceipt(artifact, {
    buildInput: { package: cliManifest.name, version: cliManifest.version, manifest: receiptIdentity(await fileIdentity(cliManifestPath)),
      cli: receiptIdentity(standalone), sdk: receiptIdentity(inputSdk), ref: receiptIdentity(inputRef), management: receiptIdentity(inputManagement),
      notices: receiptIdentity(await fileIdentity(join(config.cliRoot, "THIRD_PARTY_NOTICES.md"))) },
    package: { name: brokerManifest.name, version: brokerManifest.version, installed: await realpath(config.brokerRoot), archive: receiptIdentity(broker.archive) },
    runtime: { ...runtime, hashes },
  });
  const harness = await Promise.all([
    'scripts/verify-pi-daily-installation.mjs', 'scripts/verify-pi-daily-candidate.mjs', 'scripts/skill-consumption-cost.mjs',
    'scripts/skill-consumption-provider.mjs', 'scripts/skill-consumption-source-observer.mjs', 'scripts/notion-skill-graph-model-evidence.mjs',
    'scripts/notion-sdk-observers.mjs', 'scripts/notion-request-metrics.mjs', 'scripts/pi-host-observation.mjs', 'scripts/notion-agent-cli-process.mjs',
    'packages/context-broker/scripts/context-broker-rpc-harness.mjs', 'packages/context-broker/scripts/context-broker-e2e-fixture.mjs',
  ].map(path => fileIdentity(join(root, path))));
  await mkdir(config.evidenceRoot, { recursive: true, mode: 0o700 });
  const evidence = await mkdtemp(join(config.evidenceRoot, 'daily-candidate-'));
  let previous;
  if (config.resumeFrom) {
    const receipt = await fileIdentity(config.resumeFrom.path); assert.equal(receipt.sha256, config.resumeFrom.sha256);
    assert.ok(inside(await realpath(config.evidenceRoot), receipt.realpath), 'Only an owned prior candidate run may be resumed');
    previous = await json(receipt.path);
    assert.equal(previous.scope, config.scope); assert.equal(previous.status, 'passed'); assert.equal(previous.plan.library, config.library);
    assert.equal(previous.artifacts.embedded.sha256, embedded.sha256); assert.equal(previous.artifacts.sdk.sha256, sdk.sha256);
    assert.equal(previous.artifacts.ref.sha256, ref.sha256);
    assert.ok(inside(previous.evidence, previous.session.artifact.path));
    const session = await fileIdentity(previous.session.artifact.path); assert.equal(session.sha256, previous.session.artifact.sha256);
  }
  const cwd = previous?.launch.cwd ?? join(evidence, 'workspace'), control = join(evidence, 'observation'), sessions = join(evidence, 'sessions'), responses = join(evidence, 'sdk-responses');
  for (const path of [cwd, join(cwd, '.pi'), control, sessions, responses]) await mkdir(path, { recursive: true, mode: 0o700 });
  const sourcePath = join(control, 'source.json');
  const source = candidateSourceConfig(before.source, { sourceId: config.sourceId, library: config.library, noNotion: config.noNotion === true });
  const projectSettings = candidateProjectSettings(before.oldSource, config.brokerRoot);
  if (previous) assert.deepEqual(await json(join(cwd, '.pi/settings.json')), projectSettings, 'The original owned project package mapping changed');
  else await save(join(cwd, '.pi/settings.json'), projectSettings);
  await save(sourcePath, source); await save(join(evidence, 'config.json'), config); await save(join(evidence, 'broker-files.json'), broker); await save(join(evidence, 'cli-files.json'), cli);
  const clockId = randomUUID(), host = await resolveHost('pi', { ordinary: true });
  assert.ok(host.identity.includes('/@earendil-works/pi-coding-agent/'));
  const costs = join(control, 'cost.jsonl'), transport = join(control, 'transport.jsonl'), tasks = join(control, 'tasks.jsonl'), sourceLedger = join(control, 'source.jsonl'), sdkLedger = join(control, 'sdk.jsonl'), objects = join(control, 'objects.jsonl');
  const costExtension = join(control, 'cost.mjs'), transportExtension = join(control, 'transport.mjs'), taskExtension = join(control, 'tasks.mjs'), sourcePreload = join(control, 'source.mjs'), sdkPreload = join(control, 'sdk.mjs');
  await writeFile(costExtension, consumptionCostExtensionSource({ output: costs, checkoutRoot: root, runId: clockId, sampleId: 'daily-candidate', clockId }), { mode: 0o600, flag: 'wx' });
  await writeFile(transportExtension, providerTransportExtensionSource({ output: transport, checkoutRoot: root, clockId }), { mode: 0o600, flag: 'wx' });
  await writeFile(taskExtension, candidateTaskExtensionSource({ referenceParser: join(config.brokerRoot, "src/native-reference.ts"), output: tasks, bodyFiles: config.expectedBodies ?? [] }), { mode: 0o600, flag: 'wx' });
  await writeFile(sourcePreload, sourceObserverPreloadSource({ output: sourceLedger, checkoutRoot: root, clockId, windowId: clockId, cliPath: embedded.realpath, ownerParentPid: process.pid, ownerPackage: { packageName: '@earendil-works/pi-coding-agent', binName: 'pi' } }), { mode: 0o600, flag: 'wx' });
  const state = join(cwd, 'ntn/state');
  await writeFile(sdkPreload, "import fs from 'node:fs'; import fsPromises from 'node:fs/promises'; import {channel} from 'node:diagnostics_channel'; import crypto,{createHash} from 'node:crypto'; import path from 'node:path'; import {execFileSync} from 'node:child_process'; import {syncBuiltinESMExports} from 'node:module'; import {isMainThread} from 'node:worker_threads';\n"
    + 'const hash=value=>createHash("sha256").update(value).digest("hex");\n' + safeRequestMetrics.toString() + '\n'
    + 'if(' + sourceOwnerExpression({ ownerParentPid: process.pid, ownerPackage: { packageName: '@earendil-works/pi-coding-agent', binName: 'pi' } }) + '.owned){const sdk=(' + observeGraphSdk.toString() + ')({channel,fs,safeMetrics:safeRequestMetrics,paths:' + JSON.stringify({ ledger: sdkLedger, responses, storeRoot: state }) + '});\n'
    + 'const objects=(' + observeOwnedArtifactReads.toString() + ')({fs,fsPromises,hash,packages:' + JSON.stringify(join(state, 'packages'))
    + ',record:row=>fs.appendFileSync(' + JSON.stringify(objects) + ',JSON.stringify({monotonicNs:process.hrtime.bigint().toString(),...row})+"\\n",{mode:0o600})});syncBuiltinESMExports();let done=false;const finish=()=>{if(!done){done=true;objects.finish();sdk.close();}};process.once("beforeExit",finish);process.once("exit",finish);}\n', { mode: 0o600, flag: 'wx' });
  const hostHttpDirectory = join(control, 'http'); await mkdir(hostHttpDirectory, { mode: 0o700 });
  const hostHttpPreload = join(control, 'http.cjs');
  await writeFile(hostHttpPreload, dailyObserverPreloadSource({ directory: hostHttpDirectory, cliEntry: embedded.realpath, ownerParentPid: process.pid, library: config.library, windowId: clockId }), { mode: 0o600, flag: 'wx' });
  const env = { ...candidateOwnedStateEnvironment(cwd, process.env), CONTEXT_BROKER_CONFIG: sourcePath, NTN_SKILLS_REQUEST_TRACE_LIMIT: '10000',
    BROKER_E2E_PROCESS_LEDGER: join(evidence, 'owned-processes.jsonl'), NODE_OPTIONS: [process.env.NODE_OPTIONS, '--require=' + JSON.stringify(hostHttpPreload), '--import=' + JSON.stringify(sourcePreload), '--import=' + JSON.stringify(sdkPreload)].filter(Boolean).join(' ') };
  await mkdir(env.NTN_SKILLS_CONFIG_HOME, { recursive: true, mode: 0o700 });
  await save(join(env.NTN_SKILLS_CONFIG_HOME, 'config.json'), { default_library: config.library });
  const args = ['--approve', '--session-dir', sessions, '--model', config.model, '--thinking', config.thinkingLevel, '-e', costExtension, '-e', transportExtension, '-e', taskExtension];
  let resumedSession;
  if (previous) {
    resumedSession = join(sessions, basename(previous.session.artifact.path));
    await writeFile(resumedSession, await readFile(previous.session.artifact.path), { flag: 'wx', mode: 0o600 });
    args.push('--session', resumedSession);
  }
  const result = { version: 1, scope: config.scope, status: 'running', evidence, plan, ownership, host, hostArtifact: await fileIdentity(host.identity), harness, before: before.safe,
    artifacts: { brokerArchive: broker.archive, brokerFilesSha256: broker.sha256, cliArchive: cli.archive, embedded, sdk, ref, standalone, inputSdk, inputRef, runtime, artifactReceipt, buildInput: artifact.buildInput },
    launch: { cwd, args, normalHome: true, normalAgentDir: true, targetExtensionArgument: false, sourceCommandConfigured: false, normalTools: true, normalMcpAndContext: true, sourceStateStartsEmpty: !previous,
      resume: previous ? { source: previous.session.artifact, copiedOwnedSessionOnly: true, originalSessionPreserved: true, sourceStore: 'original-owned-warm-state' } : null },
    turns: config.turns.map(turn => ({ id: turn.id, status: 'not_run' })), semanticReview: 'required', globalDailyActivation: 'not_tested', modifications: { globalSettings: 0, dailySourceConfig: 0, credentialCopies: 0 } };
  await save(join(evidence, 'started.json'), result);
  let rpc, consumer;
  try {
    if (!config.noNotion) {
      consumer = await observeCandidateConsumer({ ...config, runId: clockId }, { environment: { ...env, NODE_OPTIONS: process.env.NODE_OPTIONS }, evidence, defaultEntry: standalone.realpath });
      result.initialServiceSync = await consumer.sync(config.library);
    }
    rpc = await startRpc({ ordinary: true, host: 'pi', cwd, env, args, timeoutMs: config.rpcTimeoutMs ?? 300000 });
    const initial = await rpc.command('get_state');
    result.launch.readyNs = process.hrtime.bigint().toString(); result.launch.spawnReturnNs = rpc.lifecycle[0].monotonicNs;
    result.launch.readyAfterSpawnMs = Number(BigInt(result.launch.readyNs) - BigInt(result.launch.spawnReturnNs)) / 1e6;
    assert.equal(initial.model?.provider, 'magpie'); assert.equal(initial.model?.id, 'group/worker'); assert.equal(initial.thinkingLevel, 'high');
    result.session = { sessionId: initial.sessionId, sessionFile: initial.sessionFile };
    assert.ok(inside(sessions, resolve(initial.sessionFile)));
    const commands = (await rpc.command('get_commands')).commands;
    await save(join(evidence, 'commands.json'), commands.map(command => ({ name: command.name, source: command.source, sourceInfo: command.sourceInfo })));
    const registrations = commands.filter(command => command.name === 'context-broker');
    assert.equal(registrations.length, 1); const actualEntry = await fileIdentity(registrations[0].sourceInfo.path);
    assert.ok(inside(await realpath(config.brokerRoot), actualEntry.realpath));
    result.autoload = { source: registrations[0].source, sourceInfo: registrations[0].sourceInfo, actualEntry };
    result.localCommand = [];
    for (const command of commands.filter(command => command.source === 'skill' && command.name === 'skill:' + config.localSkill.name)) {
      if (!command.sourceInfo?.path) continue;
      if (await realpath(command.sourceInfo.path) === before.safe.local.realpath)
        result.localCommand.push({ name: command.name, source: command.source, sourceInfo: command.sourceInfo });
    }
    assert.ok(result.localCommand.length > 0, 'The real existing local Skill was not discovered by normal Pi');
    for (const [file, phase] of [[costs, 'observer_start'], [transport, 'transport_start'], [tasks, 'task_observer_start'], [sourceLedger, 'source_observer_start'], [sdkLedger, 'sdk-observer-start']])
      assert.equal((await readRows(file))[0]?.phase, phase, 'A required observer did not start; do not spend a model request without it');
    assert.equal((await readRows(objects))[0]?.kind, 'artifact_observer_start');
    for (let index = 0; index < config.turns.length; index++) {
      const turn = config.turns[index], startedNs = process.hrtime.bigint().toString();
      const receipt = result.turns[index]; receipt.status = 'running'; receipt.startedNs = startedNs;
      receipt.forbiddenFilesBefore = await Promise.all((turn.forbiddenFileSha256s ?? []).map(async sha256 => {
        assert.ok(digest(sha256)); return { sha256, present: (await installedFileHashes(state)).has(sha256) };
      }));
      let failure;
      try {
        if (turn.cancel) {
          const pending = rpc.prompt(turn.prompt).then(() => ({ status: 'completed' }), error => ({ status: 'rejected', message: error.message }));
          const boundary = await waitUntil(async () => {
            const rows = await readRows(sourceLedger);
            return rows.find(event => event.phase === 'started' && event.kind === 'sdk' && event.operation === turn.cancel.operation && BigInt(event.monotonicNs) >= BigInt(startedNs)
              && !rows.some(end => end.phase === 'completed' && end.requestId === event.requestId));
          }, turn.cancel.timeoutMs ?? 30000);
          receipt.cancelBoundary = boundary; receipt.abortNs = process.hrtime.bigint().toString(); receipt.abort = await rpc.command('abort'); receipt.promptOutcome = await pending;
          await waitUntil(async () => !(await rpc.command('get_state')).isStreaming, 30000);
          receipt.cancelCompletion = await waitUntil(async () => (await readRows(sourceLedger)).find(event => event.phase === 'completed' && event.requestId === boundary.requestId), 30000);
          receipt.cancellation = 'requested-at-observed-sdk-start';
        } else await rpc.prompt(turn.prompt);
      } catch (error) { failure = error; }
      const endedNs = process.hrtime.bigint().toString(); receipt.endedNs = endedNs;
      receipt.forbiddenFilesAfter = await Promise.all(receipt.forbiddenFilesBefore.map(async item => ({ sha256: item.sha256, present: (await installedFileHashes(state)).has(item.sha256) })));
      const slice = rows => rows.filter(row => BigInt(row.monotonicNs ?? row.monotonic_ns ?? '0') >= BigInt(startedNs) && BigInt(row.monotonicNs ?? row.monotonic_ns ?? '0') <= BigInt(endedNs));
      const observed = { costs: slice(await readRows(costs)), transport: slice(await readRows(transport)), tasks: slice(await readRows(tasks)), source: slice(await readRows(sourceLedger)), objects: slice(await readRows(objects)) };
      await save(join(evidence, 'turn-' + turn.id + '.json'), { turn, ...receipt, observed, failure: failure ? { message: failure.message } : null });
      if (failure) throw failure;
      if (!turn.cancel) receipt.assertions = validateCandidateTurn(turn, observed);
      else {
        const requests = observed.costs.filter(event => event.phase === 'provider_request');
        assert.equal(requests.filter(event => BigInt(event.monotonicNs) <= BigInt(receipt.abortNs)).length, turn.cancel.providerRequestsBeforeAbort ?? 0, 'Cancellation occurred after an unexpected provider dispatch');
        assert.equal(requests.filter(event => BigInt(event.monotonicNs) > BigInt(receipt.abortNs)).length, 0, 'Cancelled input dispatched a new provider request');
        assert.equal(receipt.cancelCompletion.status, 'cancelled', 'The exact observed SDK operation did not finish cancelled');
      }
      assert.equal(observed.tasks.filter(event => event.phase === 'tool_call' && event.executionTool).length, 0);
      assert.equal(observed.tasks.filter(event => event.phase === 'tool_call' && event.reviewedReadTool !== true).length, 0);
      if (turn.forbiddenFileSha256s?.length) {
        assert.ok(observed.objects.some(event => event.kind === 'artifact_read' && event.event === 'end' && event.code === null && event.bytes > 0), 'Missing positive control for selected core artifact file reads');
        for (const sha256 of turn.forbiddenFileSha256s) assert.equal(observed.objects.filter(event => event.kind === 'artifact_read' && event.event === 'end' && event.content_sha256 === sha256).length, 0, 'Unselected core file was read');
        for (const item of receipt.forbiddenFilesBefore) if (!item.present)
          assert.equal(receipt.forbiddenFilesAfter.find(after => after.sha256 === item.sha256).present, false, 'An unselected core file was installed');
      }
      receipt.status = 'passed';
      await save(join(evidence, 'turn-' + turn.id + '-verdict.json'), receipt);
    }
    await rpc.closeInput();
    result.cost = await readConsumptionCostEvents(costs); result.transport = await readProviderTransport(transport); result.source = await readSourceObservation(sourceLedger);
    result.transportCoverage = candidateTransportCoverage(result.transport);
    assert.equal(result.source.complete, true); assert.deepEqual(result.source.errors, []);
    assert.ok(result.cost.events.at(-1)?.phase === 'observer_end' && result.cost.events.at(-1).complete);
    assert.ok((await readRows(tasks)).at(-1)?.complete);
    const objectRows = await readRows(objects), objectEnd = objectRows.at(-1);
    assert.equal(objectEnd?.kind, 'artifact_observer_end'); assert.equal(objectEnd.pending_reads, 0); assert.equal(objectEnd.errors, 0);
    if (config.noNotion) {
      assert.equal(result.source.events.filter(event => event.phase === 'started').length, 0, 'Disabled Notion source invoked the source transport');
      assert.equal(objectEnd.reads, 0);
      for (const payload of (await readRows(tasks)).filter(event => event.phase === 'provider_payload')) {
        assert.ok(!payload.notionCatalogPresent && !payload.notionGuidancePresent, 'Disabled source still exposed Notion context');
        assert.ok(payload.toolNames.every(name => !name.startsWith('notion_')), 'Disabled source still exposed Notion tools');
      }
    }
    result.status = 'passed';
  } catch (error) {
    result.status = 'failed'; result.error = { code: error.code ?? 'CANDIDATE_PRECHECK_FAILED', message: error.message };
    const active = result.turns.find(turn => turn.status === 'running');
    if (active) { active.status = 'failed'; active.error = result.error; await save(join(evidence, 'turn-' + active.id + '-verdict.json'), active); }
  } finally {
    if (rpc && !rpc.lifecycle.some(event => event.event === 'close')) await rpc.stop().catch(error => { result.shutdownError = error.message; });
    if (rpc) { result.lifecycle = rpc.lifecycle; await save(join(evidence, 'rpc-lifecycle.json'), rpc.lifecycle); }
    try { await consumer?.close(); result.sourceCost = await finishCandidateConsumer(consumer, { hostDirectories: [hostHttpDirectory], sourceObservations: [await readSourceObservation(sourceLedger)] }); }
    catch (error) { result.consumer = consumer?.receipt; result.sourceCostError = { code: error.code ?? error.name, message: error.message }; result.status = 'failed'; }
    if (result.session?.sessionFile && await exists(result.session.sessionFile)) result.session.artifact = await fileIdentity(result.session.sessionFile);
    if (previous) result.resumedOriginalUnchanged = (await fileIdentity(previous.session.artifact.path)).sha256 === previous.session.artifact.sha256;
    const after = await normalSnapshot(config, fileIdentity).catch(error => ({ safe: { failure: error.message } }));
    result.after = after.safe; result.normalConfigurationUnchanged = JSON.stringify(before.safe) === JSON.stringify(after.safe);
    result.candidateFilesUnchanged = (await Promise.all(broker.files.map(async file => hash(await readFile(join(config.brokerRoot, file.path))) === file.sha256))).every(Boolean);
    result.cliFilesUnchanged = (await Promise.all(cli.files.map(async file => hash(await readFile(join(config.cliRoot, file.path))) === file.sha256))).every(Boolean);
    result.harnessUnchanged = (await Promise.all(harness.map(async file => hash(await readFile(file.path)) === file.sha256))).every(Boolean);
    if (!result.normalConfigurationUnchanged || !result.candidateFilesUnchanged || !result.cliFilesUnchanged || !result.harnessUnchanged || result.resumedOriginalUnchanged === false) result.status = 'failed';
    await save(join(evidence, 'result.json'), result);
  }
  return { status: result.status, scope: result.scope, evidence, error: result.error, turns: result.turns, semanticReview: result.semanticReview };
}

/** Read-only admission for an explicitly reviewed public introduction fork.
 * The caller still binds the original passed result and reviews its semantics. */
export async function inspectIntroductionForkSource(previous, { oldSource, project }) {
  assert.equal(previous?.scope, 'project-scoped-candidate-print');
  assert.equal(previous.status, 'passed');
  assert.equal(previous.project, undefined); assert.equal(project, undefined);
  assert.equal(previous.expectedUserMessages, 1);
  assert.equal(previous.assertions?.scriptExecutionToolCalls, 0);
  assert.equal(previous.assertions?.ownedProjectInspectionToolCalls, 0);
  const cwd = await realpath(previous.launch.cwd);
  assert.match(cwd, /^\/(?:private\/)?tmp\/notion-candidate-print-[^/]+$/u);
  assert.deepEqual(await readdir(cwd), ['.pi']);
  assert.deepEqual(await readdir(join(cwd, '.pi')), ['settings.json']);
  const settingsPath = join(cwd, '.pi/settings.json');
  assert.equal(await realpath(settingsPath), settingsPath);
  assert.equal(basename(previous.baselineFiles[0].realpath), 'package.json');
  const originalBrokerRoot = resolve(previous.baselineFiles[0].realpath, '..');
  const settings = await readFile(settingsPath);
  assert.deepEqual(JSON.parse(settings), candidateProjectSettings(oldSource, originalBrokerRoot));
  const native = await readFile(previous.session.path);
  assert.equal(hash(native), previous.session.sha256);
  const nativeText = native.toString('utf8');
  const audit = inspectCandidatePrintSession(nativeText, { provider: 'magpie', model: 'group/worker' });
  const rows = nativeText.trimEnd().split('\n').map(JSON.parse);
  assert.equal(rows[0].cwd, cwd, 'The source header must name its reviewed original cwd');
  const history = native.subarray(native.indexOf(10) + 1);
  assert.ok(Buffer.from(rows.slice(1).map(row => JSON.stringify(row)).join('\n') + '\n').equals(history),
    'Public fork serialization must preserve every original non-header byte');
  const noWrites = effects => {
    try { return verifyConsumptionEffects(effects).remote_writes === 'none'; }
    catch { return false; }
  };
  assert.ok(audit.calls.every(call => {
    const result = rows[call.resultLine - 1]?.message;
    if (result?.toolCallId !== call.id || result.isError !== false) return false;
    const effects = result.details?.effects;
    if (call.name === 'notion_list') return effects === undefined || noWrites(effects);
    if (call.name !== 'notion_use' && !(call.name === 'read' && /^(?:sr:|skill:\/\/)/u.test(call.arguments.path))) return false;
    return noWrites(effects);
  }));
  return { originalCwd: cwd, originalBrokerRoot,
    settings: { path: settingsPath, bytes: settings.length, sha256: hash(settings) },
    native: { path: previous.session.path, realpath: await realpath(previous.session.path), bytes: native.length, sha256: hash(native) },
    header: rows[0], history: { bytes: history.length, sha256: hash(history), entries: rows.length - 1 } };
}

/** Explicit pre-prompt identity gate. The observation extension stays passive. */
export function guardCandidateInputIdentity(api, { fs, crypto, output, expected }) {
  let inputs = 0;
  api.on('input', (event, ctx) => {
    const row = { version: 1, phase: 'input_identity_guard', input: ++inputs, allowed: false, expected, observed: {} };
    try {
      if (inputs !== 1) throw new Error('Only the frozen single introduction continuation is allowed');
      const commands = api.getCommands(), brokers = commands.filter(command => command.name === 'context-broker');
      row.observed.brokers = brokers.map(command => command.sourceInfo?.path);
      if (brokers.length !== 1) throw new Error('Expected exactly one actual Broker command');
      const entry = fs.realpathSync(brokers[0].sourceInfo.path);
      row.observed.entry = { realpath: entry, sha256: entry === expected.entry.realpath
        ? crypto.createHash('sha256').update(fs.readFileSync(entry)).digest('hex') : null };
      Object.assign(row.observed, { cwd: fs.realpathSync(ctx.cwd), provider: ctx.model?.provider, model: ctx.model?.id,
        thinkingLevel: api.getThinkingLevel(), nativeSkillCount: commands.filter(command => command.source === 'skill').length,
        promptSha256: crypto.createHash('sha256').update(event.text).digest('hex') });
      row.allowed = entry === expected.entry.realpath && row.observed.entry.sha256 === expected.entry.sha256
        && row.observed.cwd === expected.cwd && row.observed.provider === expected.provider && row.observed.model === expected.model
        && row.observed.thinkingLevel === expected.thinkingLevel && row.observed.nativeSkillCount === expected.nativeSkillCount
        && !event.text.startsWith('/') && row.observed.promptSha256 === expected.promptSha256;
      if (!row.allowed) throw new Error('The actual host or prompt differs from the frozen introduction candidate');
    } catch (error) { row.allowed = false; row.error = { message: error?.message ?? String(error) }; }
    try { fs.writeFileSync(output, JSON.stringify(row) + '\n', { flag: inputs === 1 ? 'wx' : 'a', mode: 0o600 }); }
    catch (error) {
      row.allowed = false; row.persistenceError = { message: error?.message ?? String(error) };
      try { process.stderr.write(JSON.stringify(row) + '\n'); } catch { /* Still fail closed if both evidence outputs fail. */ }
    }
    return { action: row.allowed ? 'continue' : 'handled' };
  });
}

/** Run one real native print submission with the normal HOME and extensions.
 * The optional -ns arm changes only Pi's native Skill discovery. A continuation
 * preserves its original native evidence and reuses its owned Store. An explicitly
 * reviewed introduction may use the public --fork into a new empty cwd/header.
 * This is a source candidate boundary, not an installed-package release gate. */
/** Explicit experimental policy, kept separate from passive payload capture. */
export function candidateCompletionBudgetSource(maxCompletionTokens) {
  if (maxCompletionTokens === undefined) return undefined;
  assert.equal(maxCompletionTokens, 32768, 'The only reviewed completion-budget candidate is 32768');
  return `export default api => api.on('before_provider_request', event => {
  const payload = event.payload, prior = payload?.max_completion_tokens;
  return { ...payload, max_completion_tokens: Number.isSafeInteger(prior) && prior > 0 ? Math.min(prior, 32768) : 32768 };
});\n`;
}

export function inspectCandidateCompletionBudget(payload) {
  assert.ok(payload && typeof payload === 'object' && !Array.isArray(payload));
  assert.equal(payload.model, 'group/worker'); assert.equal(payload.reasoning_effort, 'high');
  assert.equal(payload.max_completion_tokens, 32768, 'The actual candidate request must carry max_completion_tokens=32768');
  assert.equal(Object.hasOwn(payload, 'max_tokens'), false, 'Do not combine completion budget fields');
  return { model: payload.model, thinkingLevel: payload.reasoning_effort, maxCompletionTokens: payload.max_completion_tokens };
}

export function validateCandidateCompletionHistory(nativeAudit) {
  assert.ok(Array.isArray(nativeAudit?.finals) && nativeAudit.finals.length > 0);
  assert.ok(nativeAudit.finals.every(final => final.stopReason !== 'length'),
    'The completion-budget candidate rejects every native length response, including a later recovered stop');
  return { nativeFinalResponses: nativeAudit.finals.length, lengthResponses: 0 };
}

export function candidatePrintModel(config) {
  assert.equal(config.model, 'magpie/group/worker', 'Natural verification requires the real worker model');
  const model = config.model.slice('magpie/'.length);
  assert.equal(config.thinkingLevel, 'high');
  if (config.publicCli || config.project || config.resumeFrom || config.maxCompletionTokens !== undefined)
    assert.equal(model, 'group/worker', 'Existing authoring, continuation, and budget experiments retain their reviewed worker model');
  return { provider: 'magpie', model };
}

export async function runCandidatePrint(config) {
  assert.equal(config.version, 1); assert.equal(config.scope, 'project-scoped-candidate-print');
  const selectedModel = candidatePrintModel(config);
  assert.ok(['daily', 'no-native-skills'].includes(config.arm) && identifier(config.id));
  assert.ok(typeof config.prompt === 'string' && config.prompt.trim());
  assert.ok(config.project === undefined || config.project === 'owned-ticket-service');
  const completionBudgetSource = candidateCompletionBudgetSource(config.maxCompletionTokens);
  assert.equal(config.isolateResumeCwd, undefined, 'isolateResumeCwd cannot override native resume cwd; use explicit --fork via forkIntroductionResume');
  assert.ok(config.forkIntroductionResume === undefined || config.forkIntroductionResume === true);
  if (config.forkIntroductionResume) {
    assert.ok(config.resumeFrom); assert.equal(config.arm, 'daily', 'The reviewed introduction fork retains normal native discovery');
    assert.equal(config.project, undefined, 'Only the reviewed pure introduction may fork');
    assert.ok(!config.prompt.trimStart().startsWith('/'), 'The introduction fork requires its fixed non-slash prompt');
  }
  assert.ok(isAbsolute(config.evidenceRoot) && !inside(root, config.evidenceRoot));
  assert.ok(isAbsolute(config.brokerRoot) && config.sourceId && config.library);
  assert.ok(process.env.NOTION_API_TOKEN?.trim(), 'Use the already authorized Notion identity');
  assert.ok(!process.env.NOTION_API_BASE_URL || process.env.NOTION_API_BASE_URL.replace(/\/$/u, '') === 'https://api.notion.com');
  assert.ok(!process.env.PI_CODING_AGENT_DIR && !process.env.CONTEXT_BROKER_CONFIG, 'Keep normal HOME and agent configuration');
  const identity = async path => { const bytes = await readFile(path); return { path, realpath: await realpath(path), bytes: bytes.length, sha256: hash(bytes) }; };
  const settingsPath = join(homedir(), '.pi/agent/settings.json');
  const sourcePath = join(homedir(), '.pi/agent/context-broker/config.yml');
  const settings = await json(settingsPath), sourceBytes = await readFile(sourcePath);
  const originalSource = parseYaml(sourceBytes.toString('utf8'));
  const secretKeys = value => value && typeof value === 'object' && Object.entries(value).some(([key, child]) =>
    /token|secret|password|authorization|api.?key/iu.test(key) || secretKeys(child));
  assert.ok(!secretKeys(originalSource), 'Do not persist source configuration containing credentials');
  const ownership = await identity(config.ownershipReceipt.path);
  assert.equal(ownership.sha256, config.ownershipReceipt.sha256);
  assert.ok((await readFile(ownership.path, 'utf8')).includes(config.library), 'Bind the owned library receipt');
  const cliPolicy = config.publicCli ? structuredClone(config.publicCli) : undefined;
  const cliProtected = [];
  if (cliPolicy) {
    assert.ok(['original-create-recovery', 'owned-description-update', 'owned-maintenance-readonly'].includes(cliPolicy.mode)); assert.ok(!config.resumeFrom);
    if (cliPolicy.mode === 'original-create-recovery') assert.ok(/^skill-create-[0-9a-f]{64}$/u.test(cliPolicy.operationId));
    else {
      if (cliPolicy.mode === 'owned-description-update') assert.ok(typeof cliPolicy.description === 'string' && cliPolicy.description.trim() && [...cliPolicy.description].length <= 2000);
      else {
        candidateMaintenanceBodyContract(config);
        assert.equal(config.existingState, undefined); assert.equal(cliPolicy.sourceId, config.sourceId);
        assert.equal(cliPolicy.nodeExecutable, undefined, 'Use the actual verification Node runtime');
        cliPolicy.nodeExecutable = process.execPath;
        assert.equal(cliPolicy.readExecutorPath, undefined);
        cliPolicy.readExecutorPath = join(config.brokerRoot, 'src/index.ts');
        assert.ok(typeof cliPolicy.operationId === 'string' && /^[a-z][a-z0-9.-]{1,255}$/u.test(cliPolicy.operationId));
        assert.ok((await readFile(ownership.path, 'utf8')).includes(cliPolicy.target), 'Bind the exact owned target receipt');
        assert.equal(cliPolicy.builtinFiles, undefined, 'The maintenance Skill comes from the frozen candidate package');
        cliPolicy.builtinFiles = ['SKILL.md', 'references/operations.md', 'references/setup.md'].map(path => join(config.brokerRoot, 'dist/builtin-skills/ntn-skills-maintain', path));
        for (const path of Object.values(cliPolicy.stateRoots)) assert.ok(inside(config.evidenceRoot, path), 'Keep maintenance state inside its owned evidence root');
      }
      assert.ok(Object.values(cliPolicy.stateRoots).every(isAbsolute));
      for (const path of Object.values(cliPolicy.stateRoots)) assert.equal(await exists(path), false, 'The cold author task needs its own initially empty state roots');
    }
    assert.equal(cliPolicy.library, config.library); assert.ok(isAbsolute(cliPolicy.outputRoot) && inside(config.evidenceRoot, cliPolicy.outputRoot));
    assert.ok(hasExactNativeOwner(parseNativeReference(cliPolicy.ownerRef)));
    assert.equal(parseNativeReference(cliPolicy.ownerRef).path, '');
    assert.equal(parseNativeReference(cliPolicy.ownerRef).snapshot, undefined);
    assert.deepEqual(Object.keys(cliPolicy.stateRoots).sort(), ['NTN_SKILLS_HOME', 'NTN_SKILLS_CONFIG_HOME', 'NTN_SKILLS_CACHE_HOME', 'NTN_SKILLS_DATA_HOME'].sort());
    assert.ok(Object.values(cliPolicy.stateRoots).every(isAbsolute));
    const intent = cliPolicy.mode === 'original-create-recovery' ? cliPolicy.originalPlan : cliPolicy.managementIntent;
    for (const expected of [cliPolicy.entry, intent, ...(cliPolicy.protectedFiles ?? [])]) {
      const actual = await identity(expected.path); assert.equal(actual.sha256, expected.sha256); cliProtected.push(actual);
    }
    assert.ok(cliPolicy.inputFiles.includes(intent.path));
    assert.ok(cliPolicy.inputFiles.every(file => cliProtected.some(protectedFile => protectedFile.path === file)));
    if (cliPolicy.mode === 'owned-maintenance-readonly') {
      const text = await readFile(intent.path, 'utf8');
      for (const value of [cliPolicy.target, cliPolicy.library, cliPolicy.operationId]) assert.ok(text.includes(value), 'Freeze the exact read-only maintenance scope');
      for (const path of cliPolicy.builtinFiles) cliProtected.push(await identity(path));
      cliProtected.push(await identity(cliPolicy.nodeExecutable));
    }
    await mkdir(cliPolicy.outputRoot, { recursive: true, mode: 0o700 });
  }
  for (const body of config.expectedBodies ?? []) {
    const actual = await identity(body.path);
    assert.equal(actual.sha256, body.sha256); assert.equal(actual.bytes, body.bytes); assert.ok(body.bytes > 0);
  }
  const baselineFiles = await Promise.all(['package.json', 'src/index.ts', 'dist/ntn-skills.mjs', 'dist/ntn-skills-sdk.mjs', 'dist/ntn-skills-runtime.json', 'dist/ntn-skills-ref.cjs', 'dist/ntn-skills-management.mjs'].map(path => identity(join(config.brokerRoot, path))));
  const runtime = await json(join(config.brokerRoot, 'dist/ntn-skills-runtime.json'));
  assert.equal(runtime.cli_sha256, baselineFiles[2].sha256); assert.equal(runtime.sdk_sha256, baselineFiles[3].sha256);
  if (cliPolicy?.mode === 'owned-maintenance-readonly') assert.deepEqual(cliProtected[0], baselineFiles[2], 'The discovered maintenance CLI must be this candidate bundled runtime');
  const packageRegistration = await inspectCandidatePackageRegistration(settings.packages, { packageIndex: config.packageIndex ?? 1,
    agentDir: join(homedir(), '.pi/agent'), brokerRoot: config.brokerRoot, brokerEntry: baselineFiles[1] });
  const oldSource = packageRegistration.oldSource;
  await mkdir(config.evidenceRoot, { recursive: true, mode: 0o700 });
  const evidence = await mkdtemp(join(config.evidenceRoot, config.arm + '-' + config.id + '-'));
  let previous;
  if (config.resumeFrom) {
    const artifact = await identity(config.resumeFrom.path); assert.equal(artifact.sha256, config.resumeFrom.sha256);
    assert.ok(inside(await realpath(config.evidenceRoot), artifact.realpath));
    previous = await json(artifact.path);
    assert.equal(previous.scope, config.scope); assert.equal(previous.status, 'passed'); assert.equal(previous.arm, config.arm);
    assert.equal(previous.library, config.library); assert.equal(previous.runtime.sdk_sha256, runtime.sdk_sha256);
  }
  const stateRoot = previous?.stateRoot ?? join(evidence, 'owned-state');
  const stateBinding = await prepareCandidatePrintState(config, { stateRoot, previous });
  if (previous) assert.equal((await identity(previous.session.path)).sha256, previous.session.sha256);
  const introductionFork = config.forkIntroductionResume
    ? await inspectIntroductionForkSource(previous, { oldSource, project: config.project }) : null;
  const cwd = introductionFork ? await mkdtemp('/private/tmp/notion-candidate-print-')
    : previous?.launch.cwd ?? await mkdtemp('/private/tmp/notion-candidate-print-');
  if (previous) assert.equal(previous.project?.kind, config.project, 'A continuation must retain its original application');
  const project = previous?.project ?? (config.project ? { ...await createOwnedGraphProject(cwd), kind: config.project } : undefined);
  const control = join(evidence, 'observation'), sessions = join(evidence, 'sessions'), responses = join(control, 'sdk-responses'), payloads = join(control, 'provider-payloads');
  for (const path of [join(cwd, '.pi'), stateRoot, control, sessions, responses, payloads]) await mkdir(path, { recursive: true, mode: 0o700 });
  const projectSettings = packageRegistration.projectSettings;
  if (previous && !introductionFork) assert.deepEqual(await json(join(cwd, '.pi/settings.json')), projectSettings);
  else await save(join(cwd, '.pi/settings.json'), projectSettings);
  const storeRoot = stateBinding.env.NTN_SKILLS_HOME;
  const source = candidateSourceConfig(originalSource, { sourceId: config.sourceId, library: config.library });
  const observedSource = source.sources.find(source => source.id === config.sourceId);
  assert.equal(observedSource.discovery?.maxAge, '5m'); assert.equal(observedSource.activation?.maxAge, '5m');
  await save(join(control, 'source-config.json'), source); await save(join(evidence, 'config.json'), cliPolicy ? { ...config, publicCli: cliPolicy } : config);
  const clockId = randomUUID(), host = await resolveHost('pi', { ordinary: true });
  const costs = join(control, 'cost.jsonl'), transport = join(control, 'transport.jsonl'), tasks = join(control, 'tasks.jsonl');
  const sourceLedger = join(control, 'source.jsonl'), sdkLedger = join(control, 'sdk.jsonl'), hostOutput = join(control, 'host.json');
  const costExtension = join(control, 'cost.mjs'), transportExtension = join(control, 'transport.mjs'), taskExtension = join(control, 'tasks.mjs');
  const completionBudgetExtension = join(control, 'completion-budget.mjs');
  const sourcePreload = join(control, 'source.mjs'), sdkPreload = join(control, 'sdk.mjs');
  const cliGuard = join(control, 'public-cli-guard.mjs'), cliGuardLedger = join(control, 'public-cli-guard.jsonl');
  const inputGuard = join(control, 'input-identity-guard.mjs'), inputGuardLedger = join(control, 'input-identity-guard.jsonl');
  const existingReadGuard = join(control, 'existing-state-read-guard.mjs'), existingReadLedger = join(control, 'existing-state-read-guard.jsonl');
  if (stateBinding.sourceState) await writeFile(existingReadGuard, "import fs from 'node:fs';const review=" + reviewCandidatePinnedRead.toString()
    + ';export default api=>(' + guardCandidateExistingReads.toString() + ')(api,{fs,review,output:' + JSON.stringify(existingReadLedger)
    + ',refs:' + JSON.stringify(stateBinding.sourceState.reads.map(read => read.ref)) + '});\n', { flag: 'wx', mode: 0o600 });
  const forkBinding = introductionFork ? { parentSession: introductionFork.native.realpath, sourceSessionId: introductionFork.header.id,
    cwd: await realpath(cwd), history: introductionFork.history } : null;
  if (introductionFork) await writeFile(inputGuard, "import fs from 'node:fs';import crypto from 'node:crypto';export default api=>("
    + guardCandidateInputIdentity.toString() + ')(api,{fs,crypto,output:' + JSON.stringify(inputGuardLedger) + ',expected:'
    + JSON.stringify({ entry: baselineFiles[1], cwd: forkBinding.cwd, provider: 'magpie', model: 'group/worker', thinkingLevel: 'high',
      nativeSkillCount: 69, promptSha256: hash(config.prompt) }) + '});\n', { flag: 'wx', mode: 0o600 });
  if (cliPolicy) await writeFile(cliGuard, candidateCliGuardSource({
    referenceParser: join(config.brokerRoot, 'src/native-reference.ts'), output: cliGuardLedger, policy: cliPolicy,
  }), { flag: 'wx', mode: 0o600 });
  if (completionBudgetSource) await writeFile(completionBudgetExtension, completionBudgetSource, { flag: 'wx', mode: 0o600 });
  await writeFile(costExtension, consumptionCostExtensionSource({ output: costs, checkoutRoot: root, runId: clockId, sampleId: config.id, clockId }), { flag: 'wx', mode: 0o600 });
  await writeFile(transportExtension, providerTransportExtensionSource({ output: transport, checkoutRoot: root, clockId }), { flag: 'wx', mode: 0o600 });
  await writeFile(taskExtension, candidateTaskExtensionSource({ referenceParser: join(config.brokerRoot, "src/native-reference.ts"), output: tasks, bodyFiles: config.expectedBodies ?? [],
    payloadDirectory: payloads, hostOutput, projectRoot: project?.root ?? null }), { flag: 'wx', mode: 0o600 });
  await writeFile(sourcePreload, sourceObserverPreloadSource({ output: sourceLedger, checkoutRoot: root, clockId, windowId: clockId, cliPath: baselineFiles[2].realpath, ownerParentPid: process.pid, ownerPackage: { packageName: '@earendil-works/pi-coding-agent', binName: 'pi' } }), { flag: 'wx', mode: 0o600 });
  await writeFile(sdkPreload, "import fs from 'node:fs';import {channel} from 'node:diagnostics_channel';import crypto,{createHash} from 'node:crypto';import path from 'node:path';import {execFileSync} from 'node:child_process';import {isMainThread} from 'node:worker_threads';const hash=value=>createHash('sha256').update(value).digest('hex');\n"
    + safeRequestMetrics.toString() + '\nif(' + sourceOwnerExpression({ ownerParentPid: process.pid, ownerPackage: { packageName: '@earendil-works/pi-coding-agent', binName: 'pi' } }) + '.owned){const sdk=(' + observeGraphSdk.toString()
    + ')({channel,fs,safeMetrics:safeRequestMetrics,paths:' + JSON.stringify({ ledger: sdkLedger, responses, storeRoot })
    + '});let done=false;const finish=()=>{if(!done){done=true;sdk.close();}};process.once("beforeExit",finish);process.once("exit",finish);}\n', { flag: 'wx', mode: 0o600 });
  const hostHttpDirectory = join(control, 'http'); await mkdir(hostHttpDirectory, { mode: 0o700 });
  const hostHttpPreload = join(control, 'http.cjs');
  await writeFile(hostHttpPreload, dailyObserverPreloadSource({ directory: hostHttpDirectory, cliEntry: baselineFiles[2].realpath, ownerParentPid: process.pid, library: config.library, windowId: clockId }), { flag: 'wx', mode: 0o600 });
  const env = { ...process.env, CONTEXT_BROKER_CONFIG: join(control, 'source-config.json'), ...stateBinding.env,
    NTN_SKILLS_REQUEST_TRACE_LIMIT: '10000', NODE_OPTIONS: [process.env.NODE_OPTIONS, '--require=' + JSON.stringify(hostHttpPreload), '--import=' + JSON.stringify(sourcePreload), '--import=' + JSON.stringify(sdkPreload)].filter(Boolean).join(' ') };
  if (cliPolicy) Object.assign(env, cliPolicy.stateRoots);
  if (!cliPolicy && !stateBinding.sourceState) {
    await mkdir(env.NTN_SKILLS_CONFIG_HOME, { recursive: true, mode: 0o700 });
    await save(join(env.NTN_SKILLS_CONFIG_HOME, 'config.json'), { default_library: config.library });
  }
  delete env.NTN_SKILLS_DEV_ROOT;
  const args = ['-p', ...(config.arm === 'no-native-skills' ? ['-ns'] : []), '--approve', '--session-dir', sessions, '--model', config.model, '--thinking', config.thinkingLevel,
    ...(introductionFork ? ['-e', inputGuard] : []), ...(completionBudgetSource ? ['-e', completionBudgetExtension] : []),
    '-e', costExtension, '-e', transportExtension, '-e', taskExtension];
  if (cliPolicy) args.push('-e', cliGuard);
  if (stateBinding.sourceState) args.push('-e', existingReadGuard);
  if (project) {
    const guard = join(control, 'project-guard.mjs');
    await writeFile(guard, 'const inspectProject=' + candidateProjectInspection.toString() + ';export default api=>('
      + guardCandidateProject.toString() + ')(api,{inspectProject,projectRoot:' + JSON.stringify(project.root) + '});\n', { flag: 'wx', mode: 0o600 });
    args.push('-e', guard);
  }
  let prefix;
  if (introductionFork) args.push('--fork', forkBinding.parentSession);
  else if (previous) {
    prefix = await readFile(previous.session.path);
    const session = join(sessions, basename(previous.session.path));
    await writeFile(session, prefix, { flag: 'wx', mode: 0o600 }); args.push('--session', session);
  }
  args.push('--', config.prompt);
  const before = { settings: await identity(settingsPath), source: await identity(sourcePath), packages: settings.packages,
    otherPackagesSha256: hash(JSON.stringify(settings.packages.filter((_, index) => index !== (config.packageIndex ?? 1)))) };
  const result = { version: 1, scope: config.scope, status: 'running', arm: config.arm, id: config.id, library: config.library,
    evidence, stateRoot, project, baselineFiles, runtime, ownership, before, host, hostArtifact: await identity(host.identity), expectedUserMessages: (previous?.expectedUserMessages ?? 0) + 1,
    ...(stateBinding.sourceState ? { sourceState: stateBinding.sourceState, ownedPaths: stateBinding.ownedPaths } : {}),
    launch: { cwd, executable: host.file, args: [...host.prefix, ...args], normalHome: true, normalAgentDir: true, normalMcpAndExtensions: true,
      projectPackageOverrideOnly: !packageRegistration.reusesRegisteredBroker,
      ...(packageRegistration.reusesRegisteredBroker ? { registeredBroker: packageRegistration } : {}),
      nativeSkillDiscovery: config.arm !== 'no-native-skills', sourceStateStartsEmpty: !stateBinding.sourceState && !previous && (!cliPolicy || cliPolicy.mode !== 'original-create-recovery'),
      cliDevRootOverride: null, inheritedCliDevRootOverrideRemoved: Boolean(process.env.NTN_SKILLS_DEV_ROOT),
      ...(completionBudgetSource ? { completionBudget: { maxCompletionTokens: config.maxCompletionTokens, policy: await identity(completionBudgetExtension) } } : {}),
      previous: config.resumeFrom ?? null,
      introductionFork: introductionFork ? { ...introductionFork, newCwd: cwd, newBrokerRoot: config.brokerRoot, binding: forkBinding } : null,
      sessionContinuation: introductionFork ? 'public-Pi-full-history-fork-and-owned-warm-store; new-header-cwd-and-candidate-package; new-process'
        : previous ? 'copied-owned-linear-history-and-owned-warm-store; new-process' : 'new-session-and-process' },
    semanticReview: 'required', artifactBoundary: 'actual source package and bundled CLI/SDK; not an installed release gate' };
  if (cliPolicy) result.publicCli = { entry: cliProtected[0], stateRoots: cliPolicy.stateRoots, protectedFiles: cliProtected,
    policy: cliPolicy.mode === 'original-create-recovery'
      ? 'Only the original create recovery and strict reads through the frozen public CLI; no shell composition or private Store API'
      : cliPolicy.mode === 'owned-maintenance-readonly'
        ? 'Only exact-owner audits, original show/reconcile and strict reads; public builtin and CLI discovery; native owner handles checked against the current branch before I/O'
        : 'Only one exact Description update on the original page and strict reads through the frozen public CLI; no other field, shell composition or private Store API',
    sourceCoverage: 'The parent source observer does not observe shell grandchildren. Public CLI JSON/metrics and native tool results need a separate audit; missing child source traces remain unknown.' };
  await save(join(evidence, 'started.json'), result);
  const startedNs = process.hrtime.bigint().toString();
  let stdout = '', stderr = '', consumer;
  try {
    if (!stateBinding.sourceState && !cliPolicy) {
      consumer = await observeCandidateConsumer({ ...config, runId: clockId }, { environment: { ...env, NODE_OPTIONS: process.env.NODE_OPTIONS }, evidence, defaultEntry: baselineFiles[2].realpath });
      result.initialServiceSync = await consumer.sync(config.library);
    }
    result.process = await new Promise((resolveProcess, reject) => {
      const child = spawn(host.file, [...host.prefix, ...args], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
      let timedOut = false;
      const timer = setTimeout(() => { timedOut = true; child.kill('SIGTERM'); }, config.timeoutMs ?? 600000);
      child.stdout.on('data', chunk => { stdout += chunk.toString(); });
      child.stderr.on('data', chunk => { stderr += chunk.toString(); });
      child.once('error', error => { clearTimeout(timer); reject(error); });
      child.once('close', (code, signal) => { clearTimeout(timer); resolveProcess({ pid: child.pid, code, signal, timedOut, startedNs, endedNs: process.hrtime.bigint().toString() }); });
    });
    assert.equal(result.process.code, 0, 'Native print process failed');
    if (introductionFork) {
      result.inputIdentityGuard = await readRows(inputGuardLedger);
      assert.equal(result.inputIdentityGuard.length, 1);
      assert.equal(result.inputIdentityGuard[0].allowed, true, 'The pre-prompt candidate identity guard rejected the input');
    }
    const actualHost = await json(hostOutput);
    assert.equal(actualHost.model.provider, selectedModel.provider); assert.equal(actualHost.model.id, selectedModel.model);
    const brokers = actualHost.commands.filter(command => command.name === 'context-broker');
    assert.equal(brokers.length, 1);
    assert.ok(inside(await realpath(config.brokerRoot), await realpath(brokers[0].sourceInfo.path)));
    result.autoload = brokers[0]; result.nativeSkillCommands = actualHost.commands.filter(command => command.source === 'skill');
    if (config.arm === 'no-native-skills') assert.equal(result.nativeSkillCommands.length, 0, '-ns still discovered a native Skill');
    else assert.ok(result.nativeSkillCommands.length > 0, 'Normal positive control lost its native Skills');
    assert.ok(inside(sessions, resolve(actualHost.sessionFile)));
    const sessionBytes = await readFile(actualHost.sessionFile);
    if (prefix) assert.equal(hash(sessionBytes.subarray(0, prefix.length)), hash(prefix), 'The retained native history changed');
    result.session = await identity(actualHost.sessionFile);
    result.nativeAudit = inspectCandidatePrintSession(sessionBytes.toString('utf8'), { ...selectedModel, expectedUserMessages: result.expectedUserMessages,
      ...(forkBinding ? { fork: forkBinding } : {}) });
    if (stateBinding.sourceState) result.existingStateAudit = inspectCandidateExistingReads(stateBinding.sourceState, result.nativeAudit,
      sessionBytes.toString('utf8'), await readRows(existingReadLedger));
    if (completionBudgetSource) result.completionBudgetAudit = { history: validateCandidateCompletionHistory(result.nativeAudit), payloads: [] };
    const cost = await readConsumptionCostEvents(costs), wire = await readProviderTransport(transport), task = await readRows(tasks);
    result.source = await readSourceObservation(sourceLedger); result.transportCoverage = candidateTransportCoverage(wire);
    assert.equal(result.source.complete, true); assert.deepEqual(result.source.errors, []);
    assert.ok(cost.events.at(-1)?.phase === 'observer_end' && cost.events.at(-1).complete);
    assert.ok(task.at(-1)?.phase === 'task_observer_end' && task.at(-1).complete && task.at(-1).errors === 0);
    const approvedCliCalls = [], approvedDiscoveryCalls = [];
    if (cliPolicy) {
      const guard = await readRows(cliGuardLedger); assert.equal(guard.at(-1)?.complete, true);
      assert.ok(guard.slice(0, -1).every(entry => entry.allowed === true), 'A command escaped the frozen public CLI task');
      const auditReports = inspectCandidateAuditReportBindings(cliPolicy, result.nativeAudit, sessionBytes.toString('utf8'), guard, file => readFileSync(file, 'utf8'));
      if (auditReports.length) result.publicCli.auditReports = auditReports;
      result.publicCli.commands = result.nativeAudit.calls.filter(call => call.name === 'bash').map(call => {
        const priorReports = auditReports.filter(report => result.nativeAudit.calls.find(source => source.id === report.sourceToolCallId)?.resultLine < call.callLine);
        const command = reviewCandidateCliCommand(call.arguments.command, cliPolicy, priorReports);
        if (['audit-report', 'audit-resume'].includes(command.kind)) {
          const binding = priorReports.findLast(report => report.runId === command.runId);
          assert.ok(result.nativeAudit.calls.find(source => source.id === binding.sourceToolCallId).resultLine < call.callLine);
          assert.ok(guard.indexOf(binding) < guard.findIndex(row => row.toolCallId === call.id));
        }
        approvedCliCalls.push(call.id); return { toolCallId: call.id, ...command, isError: call.isError };
      });
      for (const call of result.nativeAudit.calls) assert.equal(guard.filter(entry => entry.toolCallId === call.id && entry.allowed).length, 1);
      if (cliPolicy.mode === 'owned-maintenance-readonly') for (const call of result.nativeAudit.calls)
        if (['tool_search', 'notion_ctl'].includes(call.name)) approvedDiscoveryCalls.push(call.id);
    }
    let maintenanceBodies;
    if (cliPolicy?.mode === 'owned-maintenance-readonly') {
      const last = cost.events.filter(event => event.phase === 'provider_request').at(-1);
      const event = task.filter(event => event.phase === 'provider_payload' && event.sha256 === last?.payload.sha256).at(-1);
      const payload = await readFile(event.payloadFile); assert.equal(hash(payload), event.sha256); assert.equal(payload.length, event.bytes);
      const expectedBodies = await Promise.all(config.expectedBodies.map(async body => ({ ...body, text: await readFile(body.path, 'utf8') })));
      maintenanceBodies = inspectCandidateMaintenancePayload({ ...config, expectedBodies }, { payload: JSON.parse(payload.toString('utf8')),
        nativeAudit: result.nativeAudit, nativeText: sessionBytes.toString('utf8'), tasks: task, guard: await readRows(cliGuardLedger), approvedCliCalls });
    }
    result.assertions = validateCandidateTurn(config, { costs: cost.events, transport: wire, tasks: task }, { approvedCliCalls, approvedDiscoveryCalls, maintenanceBodies });
    for (const event of task.filter(event => event.phase === 'provider_payload')) {
      const actual = await identity(event.payloadFile); assert.equal(actual.sha256, event.sha256); assert.equal(actual.bytes, event.bytes);
      if (completionBudgetSource) result.completionBudgetAudit.payloads.push({ ...inspectCandidateCompletionBudget(await json(actual.path)), file: actual });
    }
    if (project) result.generatedPlan = await retainGeneratedPlan({ evidence, project,
      final: task.filter(event => event.phase === 'assistant_final').at(-1), prompt: { sha256: hash(config.prompt) } });
    result.status = 'passed';
  } catch (error) {
    result.status = 'failed'; result.error = { code: error.code ?? error.name, message: error.message };
  } finally {
    try { await consumer?.close(); result.sourceCost = await finishCandidateConsumer(consumer, { hostDirectories: [hostHttpDirectory], sourceObservations: [await readSourceObservation(sourceLedger)] }); }
    catch (error) { result.consumer = consumer?.receipt; result.sourceCostError = { code: error.code ?? error.name, message: error.message }; result.status = 'failed'; }
    await writeFile(join(evidence, 'stdout.txt'), stdout, { flag: 'wx', mode: 0o600 });
    await writeFile(join(evidence, 'stderr.txt'), stderr, { flag: 'wx', mode: 0o600 });
    const hostState = await json(hostOutput).catch(() => null);
    if (!result.session && hostState?.sessionFile && await exists(hostState.sessionFile)) result.session = await identity(hostState.sessionFile);
    result.normalConfigurationUnchanged = (await identity(settingsPath)).sha256 === before.settings.sha256 && (await identity(sourcePath)).sha256 === before.source.sha256;
    result.baselineFilesUnchanged = (await Promise.all(baselineFiles.map(async file => (await identity(file.path)).sha256 === file.sha256))).every(Boolean);
    if (project) result.projectFilesUnchanged = (await Promise.all(project.files.map(async file => (await identity(join(project.root, file.path))).sha256 === file.sha256))).every(Boolean);
    if (cliPolicy) result.publicCliProtectedFilesUnchanged = (await Promise.all(cliProtected.map(async file => (await identity(file.path)).sha256 === file.sha256))).every(Boolean);
    if (previous) result.originalSessionUnchanged = (await identity(previous.session.path)).sha256 === previous.session.sha256;
    if (introductionFork) {
      result.originalResumeResultUnchanged = (await identity(config.resumeFrom.path)).sha256 === config.resumeFrom.sha256;
      try {
        result.originalIntroductionCwdAfter = await inspectIntroductionForkSource(previous, { oldSource, project: config.project });
        assert.deepEqual(result.originalIntroductionCwdAfter, introductionFork);
        result.originalIntroductionCwdUnchanged = true;
      } catch (error) {
        result.originalIntroductionCwdUnchanged = false;
        result.originalIntroductionCwdError = { code: error.code ?? error.name, message: error.message };
      }
    }
    if (!result.normalConfigurationUnchanged || !result.baselineFilesUnchanged || result.originalSessionUnchanged === false || result.projectFilesUnchanged === false || result.publicCliProtectedFilesUnchanged === false
      || result.originalResumeResultUnchanged === false || result.originalIntroductionCwdUnchanged === false) result.status = 'failed';
    await save(join(evidence, 'result.json'), result);
  }
  return { status: result.status, evidence, error: result.error, session: result.session, assertions: result.assertions };
}
