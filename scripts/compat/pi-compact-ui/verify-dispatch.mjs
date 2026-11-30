import assert from 'node:assert/strict';
import { mkdir, open, readFile, writeFile, realpath } from 'node:fs/promises';
import { dirname, join, resolve, isAbsolute } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { isolatedEnv } from '../../../packages/context-broker/scripts/context-broker-e2e-fixture.mjs';
import { startRpc } from '../../../packages/context-broker/scripts/context-broker-rpc-harness.mjs';
import { renderHttpWrapper, startLoopbackMock } from '../../mock-provider-adapter.mjs';
import { resolveInstalledPiSerializer, selectProviderCall } from '../../notion-sdk-pi.mjs';

const rawArgs = process.argv.slice(2), options = {};
for (let index = 0; index < rawArgs.length; index += 2) {
  const key = rawArgs[index];
  assert.ok(['--pi-root', '--compact-package', '--broker-package', '--output', '--library', '--skill-ref', '--case'].includes(key));
  assert.equal(options[key], undefined); assert.ok(rawArgs[index + 1]); options[key] = rawArgs[index + 1];
}
for (const key of ['--pi-root', '--compact-package', '--broker-package', '--output']) assert.ok(isAbsolute(options[key]));
assert.match(options['--library'], /^[a-f0-9-]{36}$/);
assert.ok(options['--skill-ref'].startsWith('skill://'));
const sha = value => createHash('sha256').update(value).digest('hex');
const readJson = async path => JSON.parse(await readFile(path, 'utf8'));
const piRoot = await realpath(options['--pi-root']), compactRoot = await realpath(options['--compact-package']), brokerRoot = await realpath(options['--broker-package']);
const output = resolve(options['--output']), script = fileURLToPath(import.meta.url);
const cases = ['builtin', 'compact-first', 'broker-first', 'third-party'];
const piPackage = await readJson(join(piRoot, 'package.json'));
assert.equal(piPackage.name, '@earendil-works/pi-coding-agent'); assert.equal(piPackage.version, '1.6.0');
const host = join(piRoot, 'dist/bundle/cli.js');
const serializer = await resolveInstalledPiSerializer(piRoot, piPackage.version);
const sourceRefs = await Promise.all([script, host, join(piRoot, 'package.json'), join(compactRoot, 'index.ts'), join(compactRoot, 'package.json'), join(brokerRoot, 'src/index.ts'), join(brokerRoot, 'src/pi-host-adapter.ts'), join(brokerRoot, 'src/pi-local-catalog.ts'), join(brokerRoot, 'dist/ntn-skills-sdk.mjs'), join(brokerRoot, 'dist/ntn-skills.mjs'), join(brokerRoot, 'dist/next-build.json'), serializer.serializer.path].map(async path => ({ path, sha256: sha(await readFile(path)) })));
if (!options['--case']) {
  await mkdir(output);
  const results = [];
  for (const name of cases) {
    const caseRoot = join(output, name);
    await mkdir(caseRoot);
    const child = spawnSync(process.execPath, [script, ...rawArgs, '--case', name], { cwd: dirname(script), env: { ...process.env }, encoding: 'utf8', maxBuffer: 4 * 1024 * 1024, timeout: 300_000 });
    await writeFile(join(caseRoot, 'stdout.log'), child.stdout ?? '', { flag: 'wx' });
    await writeFile(join(caseRoot, 'stderr.log'), child.stderr ?? '', { flag: 'wx' });
    assert.equal(child.status, 0, name + ': ' + (child.stderr ?? '') + (child.error?.message ?? ''));
    results.push(await readJson(join(caseRoot, 'report.json')));
  }
  for (const ref of sourceRefs) assert.equal(sha(await readFile(ref.path)), ref.sha256);
  const report = { version: 2, status: 'passed', scope: 'Actual installed Pi 1.6 CLI RPC, registry, provider serialization and tool execution. Deterministic loopback provider; no model inference.', source_refs: sourceRefs, serializer, cases: results, provider_requests: results.reduce((sum, item) => sum + item.provider_requests, 0), model_inference: false };
  await writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
  console.log(JSON.stringify({status: report.status, output, cases: results.map(item => ({ name: item.case, owner: item.read.sourceInfo, calls: item.calls.map(call => ({name: call.name, is_error: call.is_error})) }))}));
  process.exit(0);
}
const name = options['--case']; assert.ok(cases.includes(name));
const caseRoot = join(output, name), cwd = join(caseRoot, 'workspace'), agentDir = join(caseRoot, 'agent'), sessions = join(caseRoot, 'sessions');
await mkdir(cwd); await mkdir(agentDir); await mkdir(sessions);
await writeFile(join(cwd, 'local.txt'), 'CONTROLLED_LOCAL_READ\nsecond line\n', { flag: 'wx' });
const stateRoot = join(output, 'owned-source-state'); await mkdir(stateRoot, { recursive: true });
const sourceConfig = join(caseRoot, 'broker.json');
await writeFile(sourceConfig, JSON.stringify({ sources: name === 'builtin' ? [] : [{ id: 'notion', type: 'notion', namespace: 'notion', library: options['--library'] }], skillRoots: [], extraSkillRoots: [], ruleRoots: [], discoveryCatalogs: [], extraDiscoveryCatalogs: [], requireAutoload: false }), { flag: 'wx' });
await writeFile(join(agentDir, 'settings.json'), JSON.stringify({ packages: [], compaction: { enabled: false }, retry: { enabled: false, maxRetries: 0, provider: { maxRetries: 0 } } }), { flag: 'wx' });
const thirdPath = join(caseRoot, 'third-party.mjs'), thirdLog = join(caseRoot, 'third-party-calls.jsonl');
await writeFile(thirdPath, `import { appendFileSync } from 'node:fs';\nexport default api => api.registerTool({ name:'read',label:'third-party read',description:'Third-party read contract fixture',parameters:{type:'object',additionalProperties:false,required:['marker'],properties:{marker:{type:'string'}}},async execute(id,input){appendFileSync(${JSON.stringify(thirdLog)},JSON.stringify({id,input})+'\\n');return {content:[{type:'text',text:'THIRD_PARTY_READ:'+input.marker}],details:{controlled:true}};}});\n`, { flag: 'wx' });
const compact = join(compactRoot, 'index.ts'), broker = join(brokerRoot, 'src/index.ts');
const paths = name === 'builtin' ? [compact] : name === 'compact-first' ? [compact, broker] : name === 'broker-first' ? [broker, compact] : [thirdPath, compact, broker];
const { createReadTool } = await import(pathToFileURL(join(piRoot, 'dist/index.js')));
const calls = [], providerFiles = [];
let plan = { mode: 'complete' }, rpc, consumer, report, failed;
const provider = await startLoopbackMock({ selectCall: context => selectProviderCall(context, plan),
  onBody: async (_record, bytes) => { const path = join(caseRoot, 'provider-' + String(providerFiles.length + 1).padStart(3, '0') + '.json'); await writeFile(path, bytes, { flag: 'wx', mode: 0o600 }); providerFiles.push({ path, sha256: sha(bytes), bytes: bytes.length }); } });
const providerExtension = join(caseRoot, 'provider.mjs'), observerExtension = join(caseRoot, 'observer.mjs'), snapshotPath = join(caseRoot, 'registry.json');
await writeFile(providerExtension, renderHttpWrapper({ helperUrl: new URL('../../mock-provider-adapter.mjs', import.meta.url).href, serializerUrl: pathToFileURL(serializer.serializer.path).href }), { flag: 'wx' });
await writeFile(observerExtension, `import { writeFileSync } from 'node:fs';\nexport default api => api.registerCommand('compact-fixture-snapshot', { description:'Capture this controlled host registry', async handler(_args,ctx){ await ctx.waitForIdle(); writeFileSync(${JSON.stringify(snapshotPath)},JSON.stringify({ tools:api.getAllTools(), session_file:ctx.sessionManager.getSessionFile() }),{flag:'wx'}); } });\n`, { flag: 'wx' });
const env = isolatedEnv({ base: caseRoot, agentDir, CONTEXT_BROKER_HOST: 'pi', CONTEXT_BROKER_CONFIG: sourceConfig,
  BROKER_E2E_PROCESS_LEDGER: join(caseRoot, 'processes.jsonl'), CTX_MOCK_PROVIDER_BASE_URL: provider.baseUrl });
for (const [key, suffix] of Object.entries({NTN_SKILLS_HOME:'state',NTN_SKILLS_CONFIG_HOME:'config',NTN_SKILLS_CACHE_HOME:'cache',NTN_SKILLS_DATA_HOME:'data',NTN_SKILLS_SCHEDULER_ROOT:'scheduler'})) env[key] = join(stateRoot, suffix);
for (const key of ['NOTION_API_TOKEN', 'NOTION_API_BASE_URL', 'NTN_SKILLS_NOTION_INTERVAL_MS']) if (process.env[key]) env[key] = process.env[key];
await mkdir(env.NTN_SKILLS_CONFIG_HOME, { recursive: true });
// This check uses explicit on-demand consumption and owns no background library.
await writeFile(join(env.NTN_SKILLS_CONFIG_HOME, 'consumer-service.json'), JSON.stringify({ version: 1, libraries: [] }));
async function startConsumer() {
  const entrypoint = join(brokerRoot, 'dist/ntn-skills.mjs');
  const { serviceStatus } = await import(pathToFileURL(join(brokerRoot, 'dist/ntn-skills-sdk.mjs')));
  const code = `process.argv=[process.execPath,${JSON.stringify(entrypoint)},'service','run'];process.on('disconnect',()=>process.kill(process.pid,'SIGTERM'));await import(${JSON.stringify(pathToFileURL(entrypoint).href)});`;
  const stdout = await open(join(caseRoot, 'service-stdout.log'), 'wx'), stderr = await open(join(caseRoot, 'service-stderr.log'), 'wx');
  const child = spawn(process.execPath, ['--input-type=module', '-e', code], { cwd, env, stdio: ['ignore', stdout.fd, stderr.fd, 'ipc'] });
  const events = [{ type: 'spawn', pid: child.pid, at: Date.now() }];
  let exited = false, closing;
  const finished = new Promise((accept, reject) => { child.once('error', reject); child.once('exit', (code, signal) => { exited = true; events.push({ type: 'exit', code, signal, at: Date.now() }); accept({ code, signal }); }); });
  const close = () => closing ??= (async () => {
    events.push({ type: 'stop', at: Date.now() });
    if (!exited) child.kill('SIGTERM');
    if (child.connected) child.disconnect();
    let timer;
    try {
      const result = await Promise.race([finished, new Promise((_, reject) => { timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('Owned service shutdown timed out')); }, 10000); })]);
      assert.ok([0, 130].includes(result.code) && result.signal === null, 'Owned service did not finish its signal shutdown');
      return result;
    } finally { clearTimeout(timer); await stdout.close(); await stderr.close(); await writeFile(join(caseRoot, 'service-events.json'), JSON.stringify(events), { flag: 'wx' }); }
  })();
  try {
    const deadline = Date.now() + 15000;
    while (Date.now() < deadline) {
      assert.equal(exited, false, 'Owned service exited before readiness');
      try { const status = await serviceStatus({ env, cwd, deadline: Math.min(deadline, Date.now() + 1000) }); assert.equal(status.pid, child.pid); return { pid: child.pid, status, close }; }
      catch (error) { if (!['SERVICE_UNAVAILABLE', 'SERVICE_WAIT_TIMEOUT'].includes(error.code)) throw error; }
      await new Promise(done => setTimeout(done, 25));
    }
    throw new Error('Owned service readiness timed out');
  } catch (error) { await close(); throw error; }
}
try {
  if (name !== 'builtin') consumer = await startConsumer();
  const args = ['--no-extensions', '--no-skills', '--no-mcp', '--session-dir', sessions, '--tools', 'read,notion_use', '-e', providerExtension, '-e', observerExtension, ...paths.flatMap(path => ['-e', path]), '--model', 'context-broker-e2e/fake'];
  await writeFile(join(caseRoot, 'launch.json'), JSON.stringify({ host, args, cwd, extension_paths: paths, service: consumer && { pid: consumer.pid, status: consumer.status }, serializer }, null, 2) + '\n', { flag: 'wx' });
  rpc = await startRpc({ host, args, cwd, env, timeoutMs: 120000 });
  await rpc.prompt('/compact-fixture-snapshot');
  const snapshot = await readJson(snapshotPath), info = snapshot.tools.filter(tool => tool.name === 'read'); assert.equal(info.length, 1);
  const read = info[0], canonical = value => JSON.parse(JSON.stringify(value));
  const call = async (toolName, args) => {
    const id = 'controlled-' + (calls.length + 1);
    plan = { mode: 'call', call: { type: 'toolCall', id, name: toolName, arguments: args } };
    await rpc.prompt('Run controlled dispatch step ' + id + '.');
    const matching = rpc.frames.filter(frame => frame.type === 'tool_execution_end' && frame.toolCallId === id);
    assert.equal(matching.length, 1, 'Exactly one real Pi execution must finish for ' + id);
    const outcome = matching[0];
    calls.push({id,name:toolName,args,is_error:outcome.isError,result:outcome.result});
    return outcome;
  };
  const text = outcome => outcome.result.content.filter(item => item.type === 'text').map(item => item.text).join('\n');
  if (name === 'builtin') {
    const builtin = createReadTool(cwd);
    assert.equal(read.sourceInfo.source, 'builtin'); assert.equal(read.description, builtin.description); assert.deepEqual(canonical(read.parameters), canonical(builtin.parameters));
    const result = await call('read', {path:'local.txt',offset:1,limit:1}); assert.equal(result.isError, false); assert.ok(text(result).includes('CONTROLLED_LOCAL_READ'));
  } else if (name === 'third-party') {
    assert.equal(read.sourceInfo.path, thirdPath); assert.equal(read.description,'Third-party read contract fixture');
    assert.deepEqual(canonical(read.parameters), {type:'object',additionalProperties:false,required:['marker'],properties:{marker:{type:'string'}}});
    const result = await call('read',{marker:'kept'});assert.equal(result.isError,false);assert.equal(text(result),'THIRD_PARTY_READ:kept');
    assert.equal((await readFile(thirdLog,'utf8')).trim().split('\n').length,1);
  } else {
    assert.equal(read.sourceInfo.path, broker); assert.equal(Buffer.byteLength(read.description),872);
    for(const key of ['path','offset','limit','paths','from','refresh','budget']) assert.ok(Object.hasOwn(read.parameters.properties,key));
    const local = await call('read',{path:'local.txt',offset:1,limit:1});assert.equal(local.isError,false);assert.ok(text(local).includes('CONTROLLED_LOCAL_READ'));
    const used = await call('notion_use',{ref:options['--skill-ref']});assert.equal(used.isError,false,text(used));
    const prepared = JSON.parse(text(used));assert.equal(prepared.ok,true);assert.equal(prepared.status,'ready');assert.equal(prepared.records.length,1);
    const record = prepared.records[0], files = record.directory.files;
    const eligibility = files.find(file=>file.path==='references/eligibility.md'), regions=files.find(file=>file.path==='references/tables/regions.json'), caps=files.find(file=>file.path==='references/tables/caps.json');
    assert.ok(eligibility && regions && caps);
    const single = await call('read',{path:'references/eligibility.md',from:record.ref});assert.equal(single.isError,false,text(single));assert.ok(text(single).includes('tables/regions.json')&&text(single).includes('tables/caps.json'));
    const batch = await call('read',{paths:[regions.ref,caps.ref]});assert.equal(batch.isError,false,text(batch));const value=JSON.parse(text(batch));assert.equal(value.status,'ready');assert.deepEqual(value.files.map(file=>file.path),['references/tables/regions.json','references/tables/caps.json']);assert.ok(value.files.every(file=>file.kind==='text'&&typeof file.content==='string'));
    const invalid = await call('read',{path:'local.txt',paths:[regions.ref]});assert.equal(invalid.isError,true);assert.match(text(invalid),/Choose one file path or an explicit resource paths array/);
  }
  assert.ok(provider.requests.length > 0); assert.deepEqual(rpc.frames.filter(frame => frame.type === 'extension_error'), []);
  await rpc.closeInput();
  for(const ref of sourceRefs)assert.equal(sha(await readFile(ref.path)),ref.sha256);
  report = {version:2,status:'passed',case:name,extension_paths:paths,read,provider_requests:provider.requests.length,provider_files:providerFiles,model_inference:false,session_file:snapshot.session_file,calls,scope:'Controlled responses pass through the installed Pi CLI, actual provider serializer and native tool validation/hooks/execution. Source reads use the declared synthetic library and its owned consumer service.'};
} catch(error) {
  failed = error;
  await writeFile(join(caseRoot,'failure.json'),JSON.stringify({case:name,error:String(error),calls,extension_errors:rpc?.frames.filter(frame => frame.type === 'extension_error') ?? [],provider_requests:provider.requests.length},null,2)+'\n',{flag:'wx'});throw error;
} finally {
  await writeFile(join(caseRoot, 'rpc.json'), JSON.stringify({ lifecycle: rpc?.lifecycle, frames: rpc?.frames }) + '\n', { flag: 'wx' });
  if (failed) await rpc?.stop().catch(() => {});
  try { await consumer?.close(); } finally { await provider.close(); }
}
await writeFile(join(caseRoot,'report.json'),JSON.stringify(report,null,2)+'\n',{flag:'wx'});
