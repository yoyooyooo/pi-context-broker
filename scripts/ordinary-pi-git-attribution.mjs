import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, realpath, writeFile } from 'node:fs/promises';
import { basename, isAbsolute, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const exactKeys = (value, keys) => assert.deepEqual(Object.keys(value ?? {}).sort(), [...keys].sort());
const absolute = value => assert.ok(typeof value === 'string' && isAbsolute(value) && resolve(value) === value);
function references(config) {
  exactKeys(config, ['version', 'kind', 'cwd', 'piRoot', 'observer', 'git', 'plugin']);
  assert.equal(config.version, 1); assert.equal(config.kind, 'ordinary-pi-git-attribution');
  absolute(config.cwd); absolute(config.piRoot);
  exactKeys(config.plugin, ['kind', 'package', 'captureModule', 'sessionModule']);
  assert.equal(config.plugin.kind, 'pi-subagents-watchdog-baseline');
  const refs = [config.observer, config.git, config.plugin.package, config.plugin.captureModule, config.plugin.sessionModule];
  for (const ref of refs) {
    exactKeys(ref, ['path', 'bytes', 'sha256']); absolute(ref.path);
    assert.ok(Number.isSafeInteger(ref.bytes) && ref.bytes > 0); assert.match(ref.sha256, /^[a-f0-9]{64}$/u);
  }
  assert.equal(new Set(refs.map(ref => ref.path)).size, refs.length);
  const root = resolve(config.plugin.package.path, '..');
  assert.equal(config.plugin.package.path, join(root, 'package.json'));
  for (const ref of [config.plugin.captureModule, config.plugin.sessionModule])
    assert.equal(resolve(ref.path, '..'), join(root, 'bundle'), 'Use the reviewed installed plugin bundle');
  return refs;
}

/** Pin reviewed plugin and observer bytes before F and again after D; never infer old loaded bytes from a later read. */
export async function captureGitAttribution(config) {
  const refs = references(config), started = process.hrtime.bigint().toString(), files = [];
  for (const ref of refs) {
    assert.equal(await realpath(ref.path), ref.path, 'Attribution code must not redirect');
    const bytes = await readFile(ref.path), actual = { path: ref.path, bytes: bytes.length, sha256: hash(bytes) };
    assert.deepEqual(actual, ref, 'Reviewed attribution code changed'); files.push(actual);
    if (ref === config.plugin.package) {
      const meta = JSON.parse(bytes); assert.equal(meta.name, 'pi-subagents');
      assert.ok(typeof meta.version === 'string' && meta.version.length > 0);
    }
  }
  return { version: 1, kind: 'ordinary-pi-git-code-capture', status: 'captured', captured_at: new Date().toISOString(),
    config_sha256: hash(JSON.stringify(config)), started_monotonic_ns: started,
    completed_monotonic_ns: process.hrtime.bigint().toString(), files };
}

const escape = value => value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
function knownStack(stack, config) {
  if (!Array.isArray(stack) || stack.length !== 10 || !stack.every(value => typeof value === 'string')) return false;
  const location = path => escape(path) + ':\\d+:\\d+';
  const piChunk = escape(pathToFileURL(join(config.piRoot, 'dist/bundle/chunks')).href) + '/[^/():]+\\.js:\\d+:\\d+';
  const patterns = [
    'at childProcess\\.ChildProcess\\.spawn \\(' + location(pathToFileURL(config.observer.path).href) + '\\)',
    'at spawn \\(node:child_process:\\d+:\\d+\\)',
    'at execFile \\(node:child_process:\\d+:\\d+\\)',
    'at ' + location(config.plugin.captureModule.path),
    'at new Promise \\(<anonymous>\\)',
    'at startWatchdogDiffBaselineCapture \\(' + location(config.plugin.captureModule.path) + '\\)',
    'at ' + location(config.plugin.sessionModule.path),
    'at registeredHandler \\(' + piChunk + '\\)',
    'at ExtensionRunner\\.emit \\(' + piChunk + '\\)',
    'at async AgentSession\\.bindExtensions \\(' + piChunk + '\\)',
  ];
  return patterns.every((pattern, index) => new RegExp('^' + pattern + '$', 'u').test(stack[index].trim()));
}

export function classifyGitObservations(config, before, after, ledgers) {
  const refs = references(config), fingerprint = hash(JSON.stringify(config));
  for (const capture of [before, after]) {
    assert.equal(capture.version, 1); assert.equal(capture.kind, 'ordinary-pi-git-code-capture'); assert.equal(capture.status, 'captured');
    assert.equal(capture.config_sha256, fingerprint); assert.deepEqual(capture.files, refs, 'Missing or changed before/after code binding');
    assert.ok(BigInt(capture.started_monotonic_ns) <= BigInt(capture.completed_monotonic_ns));
  }
  assert.ok(BigInt(before.completed_monotonic_ns) <= BigInt(after.started_monotonic_ns));
  assert.equal(ledgers.length, 3, 'Require the three actual D/A/B observer lifetimes');
  const events = [], phases = new Set();
  for (const ledger of ledgers) {
    const rows = ledger.rows, first = rows[0], last = rows.at(-1);
    assert.equal(first?.event, 'observer-start'); assert.equal(last?.event, 'observer-end');
    assert.ok(['D', 'A', 'B'].includes(first.cache_phase) && !phases.has(first.cache_phase)); phases.add(first.cache_phase);
    assert.ok(rows.every(row => row.pid === first.pid && row.cache_phase === first.cache_phase));
    assert.equal(last.complete, true); assert.equal(last.code, 0); assert.equal(last.errors, 0); assert.equal(last.sdk_pending, 0); assert.equal(last.git_pending, 0);
    assert.ok(BigInt(before.completed_monotonic_ns) <= BigInt(first.monotonic_ns)
      && BigInt(after.started_monotonic_ns) >= BigInt(last.monotonic_ns), 'Code captures must surround the actual observed lifetimes');
    for (const [index, row] of rows.entries()) {
      assert.equal(row.sequence, index + 1, 'Observer ledger is incomplete or reordered');
      if (index) assert.ok(BigInt(row.monotonic_ns) >= BigInt(rows[index - 1].monotonic_ns));
      if (row.event !== 'process-spawn' || !(row.git === true || basename(row.executable ?? '') === 'git')) continue;
      const closes = rows.filter(event => event.event === 'process-close' && event.git === true && event.child_pid === row.child_pid);
      const complete = closes.length === 1 && Number.isInteger(closes[0].code) && closes[0].signal === null
        && BigInt(closes[0].monotonic_ns) >= BigInt(row.monotonic_ns);
      const expected = [row.executable, '-C', config.cwd, 'rev-parse', '--show-toplevel', 'HEAD'];
      const known = row.git === true && basename(row.executable ?? '') === 'git' && row.cwd === config.cwd
        && row.git_executable && Object.keys(row.git_executable).length === 3
        && ['path', 'bytes', 'sha256'].every(key => row.git_executable[key] === config.git[key])
        && JSON.stringify(row.argv) === JSON.stringify(expected) && row.argv_sha256 === hash(JSON.stringify(row.argv))
        && Array.isArray(row.active_sdk) && row.active_sdk.length === 0 && complete && knownStack(row.call_stack, config);
      const attribution = known ? 'known_local' : Array.isArray(row.active_sdk) && row.active_sdk.length > 0 ? 'source' : 'unknown';
      events.push({ phase: first.cache_phase, ledger: { path: ledger.path, sha256: ledger.sha256 }, attribution,
        reason: known ? 'Bound pi-subagents session_start watchdog baseline; exact local rev-parse argv and full stack'
          : attribution === 'source' ? 'Git overlapped an observed Source SDK operation' : 'Git does not match the complete bound local-plugin contract',
        raw: row, closes });
    }
  }
  const counts = { source: 0, known_local: 0, unknown: 0 };
  for (const event of events) counts[event.attribution]++;
  return { version: 1, kind: 'ordinary-pi-git-attribution', status: counts.source === 0 && counts.unknown === 0 ? 'passed' : 'failed',
    counts, observed_async_git_spawns: events.length, config_sha256: fingerprint, before, after, events,
    scope: 'All recorded asynchronous Git child spawns in the three owned Pi lifetimes; known local calls remain counted. No global Git-zero or sync/worker claim.' };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [action, ...args] = process.argv.slice(2), options = {}, ledgers = [];
  try {
    assert.ok(['capture', 'classify'].includes(action));
    for (let index = 0; index < args.length; index += 2) {
      const key = args[index], value = args[index + 1]; absolute(value);
      assert.ok(['--config', '--out', '--before', '--after', '--ledger'].includes(key));
      if (key === '--ledger') ledgers.push(value);
      else { assert.ok(!Object.hasOwn(options, key)); options[key] = value; }
    }
    absolute(options['--config']); absolute(options['--out']);
    const config = JSON.parse(await readFile(options['--config'], 'utf8'));
    let result;
    if (action === 'capture') {
      assert.equal(ledgers.length, 0); assert.equal(options['--before'], undefined); assert.equal(options['--after'], undefined);
      result = await captureGitAttribution(config);
    } else {
      absolute(options['--before']); absolute(options['--after']);
      const read = async path => JSON.parse(await readFile(path, 'utf8'));
      const observed = [];
      for (const path of ledgers) { const bytes = await readFile(path); observed.push({ path, sha256: hash(bytes), rows: bytes.toString('utf8').split('\n').filter(Boolean).map(JSON.parse) }); }
      result = classifyGitObservations(config, await read(options['--before']), await read(options['--after']), observed);
    }
    await writeFile(options['--out'], JSON.stringify(result, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    console.log(JSON.stringify({ status: result.status, output: options['--out'], counts: result.counts }));
    if (result.status === 'failed') process.exitCode = 1;
  } catch (error) { console.error(JSON.stringify({ status: 'failed', error: error.message })); process.exitCode = 1; }
}
