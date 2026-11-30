import assert from 'node:assert/strict';
import { bindGithubProviderHttp } from './github-provider-http.mjs';
import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';
import { identifySourcePackageEntry, captureSourceProcessAncestry, observeSourceOwner, explicitConsumerIdentity, parseSourceObservation } from './skill-consumption-source-observer.mjs';
import { osAncestry } from './notion-agent-cli-process.mjs';
import { spawn, execFile } from 'node:child_process';
import { open, realpath, writeFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';

// Shared passive observation and validation. This module has no CLI dispatch or
// top-level run, so public drivers can load each other without an await cycle.
const hash = value => createHash('sha256').update(value).digest('hex');
const inside = (root, path) => { const local = relative(root, path); return local === '' || (!local.startsWith('..' + sep) && local !== '..' && !isAbsolute(local)); };

/** The verifier explicitly owns this foreground service window. An ordinary
 * supervised service is restored through its same retained CLI in close(). */
export async function startObservedConsumer({ entry, environment, libraries, directory, httpPreload,
  supervised = false, node = process.execPath, settleTimeoutMs = 600000 }) {
  assert.ok(isAbsolute(entry) && isAbsolute(directory) && isAbsolute(httpPreload));
  assert.equal(await realpath(entry), entry); assert.equal(await realpath(directory), directory);
  assert.ok(Array.isArray(libraries) && (!supervised || libraries.length > 0));
  assert.ok(Number.isSafeInteger(settleTimeoutMs) && settleTimeoutMs > 0 && settleTimeoutMs <= 2147483647);
  const execute = promisify(execFile), commandEnvironment = { ...environment }, commands = [];
  const command = async (args, timeout = 30000) => {
    const started = performance.now(), observed = { operation: args[0],
      ...(args[0] === 'sync' ? { library: args[2] } : {}),
      started_at: new Date().toISOString(), timeout_ms: timeout };
    let child;
    try {
      const pending = execute(node, [entry, 'service', ...args], {
        env: commandEnvironment, timeout, maxBuffer: 1024 * 1024, encoding: 'utf8',
      });
      child = pending.child; observed.pid = child.pid; child.stdin.end();
      const { stdout } = await pending, report = JSON.parse(stdout);
      assert.equal(report.ok, true, 'The public service command must succeed');
      observed.status = 'completed'; observed.exit_code = child.exitCode;
      return report;
    }
    catch (error) {
      let report; try { report = JSON.parse(error.stdout); } catch {}
      const code = report?.error?.code ?? 'CONSUMER_COMMAND_FAILED';
      Object.assign(observed, { status: 'failed', code,
        exit_code: Number.isInteger(error.code) ? error.code : child?.exitCode ?? null,
        signal: error.signal ?? child?.signalCode ?? null, killed: error.killed === true });
      throw Object.assign(new Error(code), { code, command: observed });
    } finally {
      observed.finished_at = new Date().toISOString(); observed.duration_ms = performance.now() - started;
      // Successful status polling is not a growing command log. Retain every
      // actual operation and unexpected status failure, without stdout or env.
      if (args[0] !== 'status' || observed.status === 'failed' && observed.code !== 'SERVICE_UNAVAILABLE') commands.push(observed);
    }
  };
  const status = async () => {
    try { return await command(['status']); }
    catch (error) { if (error.code === 'SERVICE_UNAVAILABLE') return null; throw error; }
  };
  const before = await status();
  if (supervised) {
    assert.ok(before, 'The ordinary service must already run under its user supervisor');
    const deadline = performance.now() + 60000;
    let current = before;
    while (current.active > 0 && performance.now() < deadline) { await delay(100); current = await status(); assert.ok(current); }
    assert.equal(current.active, 0, 'Active service work must settle before the observed window');
  } else assert.equal(before, null, 'A private verifier cannot replace an existing service');
  const receipt = { version: 1, entry, entry_sha256: hash(await readFile(entry)), node: await realpath(node),
    before, supervised, libraries, settle_timeout_ms: settleTimeoutMs, commands, started_at: new Date().toISOString() };
  let child, closePromise, replaced = false, closing;
  const close = () => closing ??= (async () => {
    let failure;
    try {
      if (child) {
        receipt.final = await status();
        const deadline = performance.now() + settleTimeoutMs;
        while (receipt.final?.active > 0 && performance.now() < deadline) {
          await delay(100); receipt.final = await status();
        }
        if (receipt.final) {
          assert.equal(receipt.final.pid, child.pid);
          assert.equal(receipt.final.active, 0, 'Service work must settle before ending the observed window');
          await command(['stop']);
        }
        const terminal = await Promise.race([closePromise, delay(15000, undefined, { ref: false }).then(() => { throw new Error('OBSERVED_CONSUMER_DID_NOT_STOP'); })]);
        receipt.close = terminal; assert.equal(terminal.code, 0); assert.equal(terminal.signal, null);
      }
    } catch (error) {
      failure = error;
      receipt.error = { code: error.code ?? error.name, message: error.message };
      if (child?.pid && child.exitCode === null && child.signalCode === null) {
        child.kill('SIGTERM');
        receipt.cleanup = await Promise.race([closePromise,
          delay(15000, undefined, { ref: false }).then(() => ({ pending: true }))]).catch(cause => ({ error: cause.code ?? cause.name }));
      }
    } finally {
      try {
        if (replaced) {
          receipt.restored = await command(['start']);
          const restored = await status();
          assert.ok(restored && restored.pid !== child?.pid, 'The ordinary supervisor must regain a real service');
          assert.deepEqual(restored.configuration, before.configuration, 'Observation cannot change ordinary service policy');
          receipt.restored_status = restored;
        }
      } catch (error) {
        failure ??= error; receipt.restore_error = { code: error.code ?? error.name, message: error.message };
      }
      receipt.finished_at = new Date().toISOString();
      await writeFile(join(directory, 'consumer-window.json'), JSON.stringify(receipt, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
    }
    if (failure) throw failure;
    return receipt;
  })();
  try {
    if (supervised) { await command(['stop']); replaced = true; }
    else if (libraries.length) await command(['configure', ...libraries]);
    const stdout = await open(join(directory, 'consumer.stdout'), 'wx', 0o600);
    const stderr = await open(join(directory, 'consumer.stderr'), 'wx', 0o600);
    try {
      child = spawn(node, [entry, 'service', 'run'], { env: { ...commandEnvironment,
        NODE_OPTIONS: [commandEnvironment.NODE_OPTIONS, '--require=' + JSON.stringify(httpPreload)].filter(Boolean).join(' ') },
        stdio: ['ignore', stdout.fd, stderr.fd] });
      closePromise = new Promise((resolve, reject) => { child.once('error', reject); child.once('close', (code, signal) => resolve({ code, signal })); });
      closePromise.catch(() => {});
    } finally { await stdout.close(); await stderr.close(); }
    receipt.pid = child.pid;
    const deadline = performance.now() + 30000;
    while (performance.now() < deadline) {
      assert.equal(child.exitCode, null, 'The observed service exited before becoming ready');
      const current = await status();
      if (current) { assert.equal(current.pid, child.pid);
        if (!supervised && libraries.length === 0) assert.deepEqual(current.configuration.libraries, [], 'An author oracle service must not acquire Default libraries');
        receipt.initial = current;
        return { receipt, status, close, sync: library => command(['sync', '--library', library], settleTimeoutMs),
          async idle() {
            const until = performance.now() + settleTimeoutMs;
            while (performance.now() < until) {
              const current = await status();
              assert.equal(current?.pid, child.pid, 'The observed service owner changed');
              if (current.active === 0) return current;
              await delay(100);
            }
            throw new Error('OBSERVED_CONSUMER_DID_NOT_SETTLE');
          } }; }
      await delay(100);
    }
    throw new Error('OBSERVED_CONSUMER_NOT_READY');
  } catch (error) { await close().catch(() => {}); throw error; }
}

function validateHostFile(identity) {
  assert.ok(identity && isAbsolute(identity.path) && isAbsolute(identity.realpath)
    && Number.isSafeInteger(identity.bytes) && identity.bytes > 0, 'An actual host file identity is required');
  assert.match(identity.sha256 ?? '', /^[a-f0-9]{64}$/);
}

export function validateDailyHostProcess(proof, host, owned, args, { complete = true } = {}) {
  validateHostFile(host?.launcher);
  assert.ok(Number.isSafeInteger(host.parent_pid) && host.parent_pid > 0 && Array.isArray(host.prefix));
  assert.equal(host.launcher.path, host.path);
  assert.equal(host.launcher.realpath, host.identity);
  assert.ok(Array.isArray(owned) && owned.length === 1, 'One owned ordinary Pi process is required');
  const child = owned[0];
  assert.ok(proof && Number.isSafeInteger(proof.pid) && proof.pid > 0, 'The actual Pi process is required');
  if (proof.pid !== child.pid || proof.parent_pid !== host.parent_pid) {
    assert.match(proof.monotonic_ns ?? '', /^\d+$/u, 'An indirect Pi must retain its observation time');
    const ancestry = osAncestry({ pid: proof.pid, parentPid: proof.parent_pid,
      monotonicNs: proof.monotonic_ns, osAncestry: proof.os_ancestry });
    assert.ok(ancestry && ancestry.stopPid === host.parent_pid
      && ancestry.rows.at(-2)?.pid === child.pid && ancestry.rows.at(-2)?.parentPid === host.parent_pid,
    'The actual Pi must have a confirmed OS chain through the owned ordinary launcher');
  }
  assert.equal(child.file, host.file);
  assert.deepEqual(child.args, [...host.prefix, ...args]);
  assert.equal(proof.args_sha256, hash(JSON.stringify(args)), 'The actual Pi arguments differ from the ordinary launch');
  validateHostFile(proof.entry); validateHostFile(proof.node); validateHostFile(proof.package?.manifest);
  assert.match(proof.node.version ?? '', /^\d+\.\d+\.\d+(?:[-+].+)?$/);
  assert.equal(proof.package.name, '@earendil-works/pi-coding-agent', 'The observed entry is not the Pi package');
  assert.ok(typeof proof.package.version === 'string' && proof.package.version);
  assert.equal(proof.package.bin, 'pi');
  assert.equal(proof.package.entry_realpath, proof.entry.realpath, 'The observed entry differs from the package pi bin');
  assert.ok(inside(proof.package.root, proof.entry.realpath));
  assert.equal(proof.package.manifest.realpath, join(proof.package.root, 'package.json'));
  if (complete) {
    assert.equal(proof.observed_exit, true, 'The actual Pi process must have a witnessed exit');
    assert.equal(proof.exit_code, 0, 'The actual Pi process did not exit successfully');
    assert.equal(child.observed_close, true); assert.equal(child.exit_code, 0); assert.equal(child.signal, null);
  }
  return proof;
}

export function observedDailyHostProcess(host, owned, observed, args, options) {
  const starts = observed.filter(row => row.event === 'process_start' && row.host_identity);
  assert.equal(starts.length, 1, 'The owned ordinary Pi process must report its actual entry');
  const start = starts[0];
  assert.ok(start.host_identity, 'The owned process did not report a valid Pi package bin');
  const exits = observed.filter(row => row.event === 'process_exit' && row.pid === start.pid);
  assert.ok(exits.length <= 1, 'Ambiguous actual Pi exit evidence');
  return validateDailyHostProcess({ ...start.host_identity, pid: start.pid, parent_pid: start.ppid,
    args_sha256: start.args_sha256, monotonic_ns: start.monotonic_ns, os_ancestry: start.os_ancestry,
    observed_exit: exits.length === 1, exit_code: exits[0]?.code ?? null }, host, owned, args, options);
}


// This recorder observes the real child and HTTP calls without replacing any
// arguments, configuration, response bodies, or source command. It reads no
// credential files and never logs environment values, headers, or raw payloads.
function installPassiveObserver(config, identifyPackageEntry, captureAncestry, observeOwner, consumerIdentity) {
  if (!require('node:worker_threads').isMainThread) return;
  const fs = require('node:fs');
  const cp = require('node:child_process');
  const path = require('node:path');
  const crypto = require('node:crypto');
  const zlib = require('node:zlib');
  const digest = value => crypto.createHash('sha256').update(value).digest('hex');
  const file = path.join(config.directory, `observer-${process.pid}.jsonl`);
  const write = value => fs.appendFileSync(file, JSON.stringify({ at: new Date().toISOString(), pid: process.pid,
    monotonic_ns: process.hrtime.bigint().toString(), ...value }) + '\n', { mode: 0o600 });
  const canonical = value => { try { return fs.realpathSync(value); } catch { return undefined; } };
  const entry = typeof process.argv[1] === 'string' ? process.argv[1] : undefined;
  let hostIdentity = null;
  const owner = observeOwner({ fs, crypto, path, execFileSync: cp.execFileSync, isMainThread: true,
    ownerParentPid: config.ownerParentPid, ownerPackage: { packageName: '@earendil-works/pi-coding-agent', binName: 'pi' } }, identifyPackageEntry, captureAncestry);
  if (owner.owned && owner.identity) {
    try {
      const realpath = fs.realpathSync(process.execPath), bytes = fs.readFileSync(realpath);
      hostIdentity = { ...owner.identity, node: { path: process.execPath, realpath, bytes: bytes.length, sha256: digest(bytes), version: process.versions.node } };
    } catch { /* Missing actual runtime identity cannot pass the driver. */ }
  }
  write({ event: 'process_start', ppid: process.ppid, executable: process.execPath, entry, real_entry: entry ? canonical(entry) : undefined,
    window_id: config.windowId ?? null, consumer_identity: consumerIdentity(process.env, path, digest),
    entry_sha256: entry && [config.cliEntry, config.serviceEntry].filter(Boolean).includes(canonical(entry)) ? digest(fs.readFileSync(entry)) : undefined,
    host_identity: hostIdentity, os_ancestry: owner.ancestry, monotonic_ns: process.hrtime.bigint().toString(),
    args_sha256: digest(JSON.stringify(process.argv.slice(2))) });
  process.once('exit', code => write({ event: 'process_exit', code }));
  const nativeSpawn = cp.ChildProcess.prototype.spawn;
  cp.ChildProcess.prototype.spawn = function(options) {
    const result = Reflect.apply(nativeSpawn, this, [options]);
    const args = options.args ?? [];
    const script = typeof args[1] === 'string' && path.isAbsolute(args[1]) && /\.[cm]?[jt]s$/u.test(args[1]) ? args[1] : undefined;
    const actual = script ? canonical(script) : undefined;
    const bundled = actual === config.cliEntry;
    const safeArgs = bundled ? args.slice(2).map(value => /^(?:--[a-z-]+|list|views|ctl|doctor|cache|identity|[0-9a-f-]{32,36}|[0-9]+(?:ms|s|m|h)?)$/u.test(value) ? value : '[unrecorded-argument]') : undefined;
    const meta = { child_pid: this.pid, executable: options.file, script, real_script: actual, bundled_cli: bundled, ...(bundled ? { cli_args: safeArgs, script_sha256: digest(fs.readFileSync(script)) } : {}) };
    write({ event: 'spawn', ...meta });
    const output = [];
    let outputBytes = 0;
    if (bundled && this.stdout) this.stdout.on('data', chunk => { outputBytes += chunk.length; if (outputBytes <= 16 * 1024 * 1024) output.push(Buffer.from(chunk)); });
    this.once('error', error => write({ event: 'spawn_error', ...meta, code: error.code }));
    this.once('close', (code, signal) => {
      let receipt;
      if (bundled && outputBytes <= 16 * 1024 * 1024) {
        try {
          const value = JSON.parse(Buffer.concat(output).toString('utf8'));
          receipt = { ok: value.ok, error_code: value.error?.code, transport: value.transport, notion_api_version: value.notion_api_version, authentication: ['available', 'missing', 'unavailable'].includes(value.authentication) ? value.authentication : undefined, record_count: Array.isArray(value.records) ? value.records.length : undefined, view_count: Array.isArray(value.views) ? value.views.length : undefined, skill_read: value.skill_read ? { checked: value.skill_read.checked, available: value.skill_read.available, storage: value.skill_read.storage } : undefined };
        } catch { receipt = { json_parse_failed: true }; }
      }
      write({ event: 'child_close', ...meta, code, signal, ...(bundled ? { stdout_bytes: outputBytes, stdout_sha256: outputBytes <= 16 * 1024 * 1024 ? digest(Buffer.concat(output)) : undefined, receipt } : {}) });
    });
    return result;
  };
  // Observe the actual transport, including SDKs and extensions that retain a
  // fetch reference before this preload. Wrapping globalThis.fetch misses those
  // requests. Diagnostics neither replace fetch nor consume response streams.
  const diagnostics = require('node:diagnostics_channel');
  const requests = new Map(), active = new Set();
  let sequence = 0, observerErrors = 0;
  const subscribe = (name, callback) => diagnostics.subscribe('undici:request:' + name, event => {
    try { callback(event); }
    catch { observerErrors++; write({ event: 'http_observer_error', channel: name }); }
  });
  const requestOf = request => {
    const row = requests.get(request);
    if (!row || !active.has(request)) throw new Error('UNOBSERVED_REQUEST');
    return row;
  };
  const bodyLimit = 16 * 1024 * 1024;
  const bodyIdOrigins = new Set(config.responseRequestIdBodyOrigins ?? ['https://api.notion.com']);
  const githubBlob = url => {
    if (url.username || url.password || url.search || url.hash) return false;
    if (url.origin === 'https://api.github.com')
      return /^\/repos\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/git\/blobs\/[a-f0-9]{40}$/u.test(url.pathname);
    if (url.origin !== 'https://raw.githubusercontent.com'
      || !/^\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/[a-f0-9]{40}\/.+$/u.test(url.pathname)) return false;
    // Match the SDK's per-segment encodeURIComponent path and fixed commit.
    // Branch URLs, encoded separators and arbitrary query strings stay outside.
    try {
      return url.pathname.split('/').slice(4).every(part => {
        const decoded = decodeURIComponent(part);
        return decoded && !['.', '..'].includes(decoded) && !/[\\/]/u.test(decoded) && encodeURIComponent(decoded) === part;
      });
    } catch { return false; }
  };
  const validRequestId = value => typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/iu.test(value);
  const structuralPath = pathname => config.library && (pathname === '/v1/pages/' + config.library
    || pathname === '/v1/blocks/' + config.library + '/children'
    || /^\/v1\/(?:databases|data_sources|views)\/[0-9a-f-]{36}$/u.test(pathname));
  const structuralProjection = (pathname, value) => {
    const id = value => validRequestId(value) ? value.toLowerCase() : null;
    const active = row => ({ in_trash: row.in_trash === true, archived: row.archived === true });
    const parent = row => row?.parent && ({ type: ['page_id', 'database_id', 'block_id'].includes(row.parent.type) ? row.parent.type : null,
      ...(row.parent.type === 'page_id' ? { page_id: id(row.parent.page_id) } : {}),
      ...(row.parent.type === 'database_id' ? { database_id: id(row.parent.database_id) } : {}) });
    if (pathname === '/v1/blocks/' + config.library + '/children') return {
      kind: 'root-children', root: config.library, has_more: value.has_more,
      next_cursor_sha256: typeof value.next_cursor === 'string' ? digest(value.next_cursor) : null,
      children: Array.isArray(value.results) ? value.results.map(row => ({ id: id(row.id), type: typeof row.type === 'string' && /^[a-z_]{1,40}$/u.test(row.type) ? row.type : null,
        parent: parent(row), ...active(row) })) : null,
    };
    if (/^\/v1\/views\/[0-9a-f-]{36}$/u.test(pathname)) return {
      kind: 'view', id: id(value.id), parent: parent(value), data_source_id: id(value.data_source_id),
    };
    const result = { kind: ['page', 'database', 'data_source'].includes(value.object) ? value.object : null, id: id(value.id), parent: parent(value), ...active(value) };
    if (value.object === 'database') result.data_source_ids = Array.isArray(value.data_sources)
      ? value.data_sources.map(row => id(row.id)) : null;
    return result;
  };
  subscribe('create', ({ request }) => {
    // CONNECT uses an authority-form target (host:port), not a URL path.
    // Keep the proxy endpoint and tunnel target separate from the HTTP request
    // carried inside it; neither can substitute for SDK metadata evidence.
    const connect = request.method === 'CONNECT';
    const url = new URL(connect ? String(request.origin) : String(request.path), String(request.origin));
    let authority;
    if (connect) {
      authority = String(request.path);
      const target = new URL('https://' + authority);
      if (!/^(?:\[[0-9a-f:.]+\]|[a-z0-9.-]+):[0-9]+$/iu.test(authority)
        || !target.hostname || target.username || target.password || target.pathname !== '/' || target.search || target.hash)
        throw new Error('INVALID_CONNECT_AUTHORITY');
    }
    if (requests.has(request)) throw new Error('DUPLICATE_REQUEST');
    const row = { id: `${process.pid}:${++sequence}`, at: new Date().toISOString(), started_ms: performance.now(),
      method: request.method, origin: url.origin, path: connect ? null : url.pathname,
      ...(request.method === 'GET' && githubBlob(url) ? { providerUrl: url.href,
        providerStartedNs: process.hrtime.bigint().toString(), responseHash: crypto.createHash('sha256') } : {}),
      structural: request.method === 'GET' && bodyIdOrigins.has(url.origin) && Boolean(structuralPath(url.pathname)),
      cursor_sha256: url.searchParams.has('start_cursor') ? digest(url.searchParams.get('start_cursor')) : null,
      view_database_id: config.library && url.pathname === '/v1/views' && url.searchParams.getAll('database_id').length === 1
        && validRequestId(url.searchParams.get('database_id')) ? url.searchParams.get('database_id').toLowerCase() : null,
      ...(connect ? { transport: 'proxy-connect', authority } : {}), bytes: 0,
      hash: crypto.createHash('sha256'), sent: false, status: null, responseId: null,
      responseIdSource: null, encoding: 'identity', json: false, responseBytes: 0, responseChunks: [] };
    requests.set(request, row);
    active.add(request);
    // Creation precedes connection and TLS errors. Retain its identity even if
    // no request body is sent and consequently no response ID can exist.
    write({ event: 'http_created', id: row.id, at: row.at, started_ms: row.started_ms,
      method: row.method, origin: row.origin, path: row.path,
      ...(row.providerUrl ? { provider_url: row.providerUrl, monotonic_ns: row.providerStartedNs } : {}),
      ...(row.transport ? { transport: row.transport, authority: row.authority } : {}) });
  });
  subscribe('bodyChunkSent', ({ request, chunk }) => {
    const row = requestOf(request);
    if (row.sent) throw new Error('REQUEST_BODY_ALREADY_FINISHED');
    row.bytes += Buffer.byteLength(chunk); row.hash.update(chunk);
  });
  subscribe('bodySent', ({ request }) => {
    const row = requestOf(request);
    if (row.sent) throw new Error('DUPLICATE_REQUEST_BODY');
    row.sent = true;
    write({ event: 'http_start', id: row.id, at: row.at, method: row.method, origin: row.origin, path: row.path,
      ...(row.providerUrl ? { provider_url: row.providerUrl } : {}),
      ...(row.transport ? { transport: row.transport, authority: row.authority } : {}),
      ...(row.structural ? { cursor_sha256: row.cursor_sha256 } : {}),
      ...(row.path === '/v1/views' ? { view_database_id: row.view_database_id } : {}),
      started_ms: row.started_ms, request_bytes: row.bytes, request_sha256: row.hash.digest('hex'), observation: 'undici-request-body-sent' });
  });
  subscribe('headers', ({ request, response }) => {
    const row = requestOf(request), headers = response.headers;
    if (row.status !== null) throw new Error('DUPLICATE_RESPONSE_HEADERS');
    row.status = response.statusCode;
    // Undici reports HTTP/1 headers as raw pairs and HTTP/2 headers as an
    // object. Both carry the same bounded response evidence.
    const pairs = Array.isArray(headers)
      ? Array.from({ length: headers.length / 2 }, (_, index) => [headers[index * 2], headers[index * 2 + 1]])
      : Object.entries(headers);
    for (const [rawName, rawValue] of pairs) {
      const decode = value => ArrayBuffer.isView(value) ? Buffer.from(value.buffer, value.byteOffset, value.byteLength).toString('utf8') : String(value);
      const name = decode(rawName).toLowerCase();
      for (const item of Array.isArray(rawValue) ? rawValue : [rawValue]) {
        const value = decode(item);
        if (['x-request-id', 'request-id'].includes(name) && validRequestId(value)) { row.responseId = value; row.responseIdSource = 'response-header'; }
        if (name === 'content-type') row.json = bodyIdOrigins.has(row.origin) && /^application\/json(?:\s*;|$)/iu.test(value);
        if (name === 'content-encoding') row.encoding = value.toLowerCase();
      }
    }
  });
  subscribe('bodyChunkReceived', ({ request, chunk }) => {
    const row = requestOf(request);
    row.responseBytes += chunk.byteLength;
    row.responseHash?.update(chunk);
    // Retain only bounded Notion JSON or a canonical GitHub blob in memory.
    // Loopback tests may explicitly inject their own Notion origin. No body
    // is written to the ledger or substituted for the consumer's stream.
    if ((row.providerUrl || row.json && (row.responseId === null || row.structural)) && row.responseBytes <= bodyLimit) row.responseChunks.push(Buffer.from(chunk));
    else row.responseChunks.length = 0;
  });
  subscribe('trailers', ({ request }) => {
    const row = requestOf(request);
    if (!row.sent || row.status === null) throw new Error('INCOMPLETE_HTTP');
    active.delete(request);
    let providerBody;
    if (row.providerUrl) {
      // Undici publishes these chunks before fetch decodes content-encoding.
      // Retain bounded bytes only in memory; the ledger contains hashes, never
      // the body or arbitrary headers. The consumer's stream is untouched.
      providerBody = { version: 1, kind: 'github-blob-body', url: row.providerUrl,
        encoding: row.encoding, raw_bytes: row.responseBytes, raw_sha256: row.responseHash.digest('hex'),
        bytes: null, sha256: null, complete: false, ended_monotonic_ns: process.hrtime.bigint().toString() };
      try {
        if (row.responseBytes > bodyLimit) throw new Error('BODY_LIMIT');
        let body = Buffer.concat(row.responseChunks);
        if (body.length !== row.responseBytes) throw new Error('MISSING_BODY_CHUNKS');
        const decode = { gzip: zlib.gunzipSync, deflate: zlib.inflateSync, br: zlib.brotliDecompressSync }[row.encoding];
        if (decode) body = decode(body, { maxOutputLength: bodyLimit });
        else if (row.encoding !== 'identity') throw new Error('UNKNOWN_RESPONSE_ENCODING');
        providerBody.bytes = body.length; providerBody.sha256 = digest(body); providerBody.complete = true;
      } catch { /* Missing, unsupported or truncated body evidence fails attribution. */ }
    }
    let structure;
    if ((row.responseId === null || row.structural) && row.json && row.responseBytes <= bodyLimit) {
      try {
        let body = Buffer.concat(row.responseChunks);
        const decode = { gzip: zlib.gunzipSync, deflate: zlib.inflateSync, br: zlib.brotliDecompressSync }[row.encoding];
        if (decode) body = decode(body, { maxOutputLength: bodyLimit });
        else if (row.encoding !== 'identity') throw new Error('UNKNOWN_RESPONSE_ENCODING');
        const decoded = JSON.parse(body.toString('utf8'));
        if (row.responseId === null && validRequestId(decoded?.request_id)) { row.responseId = decoded.request_id; row.responseIdSource = 'response-json'; }
        if (row.structural) structure = structuralProjection(row.path, decoded);
      } catch { /* Missing IDs remain unknown; no heuristic attribution. */ }
    }
    row.responseChunks.length = 0;
    write({ event: 'http_end', id: row.id, status: row.status, response_request_id: row.responseId,
      response_bytes: row.responseBytes,
      response_request_id_source: row.responseIdSource, ended_ms: performance.now(), observation: 'undici-response-trailers',
      ...(providerBody ? { provider_body: providerBody } : {}),
      ...(row.structural ? { library_structure: structure ?? null } : {}) });
  });
  subscribe('error', ({ request, error }) => {
    const row = requestOf(request); active.delete(request);
    row.responseChunks.length = 0;
    write({ event: 'http_error', id: row.id, code: error?.code ?? error?.name ?? 'unknown',
      method: row.method, origin: row.origin, path: row.path,
      ...(row.transport ? { transport: row.transport, authority: row.authority } : {}),
      started_ms: row.started_ms, ended_ms: performance.now(),
      request_body_sent: row.sent, sent_request_bytes: row.bytes, status: row.status, response_request_id: row.responseId,
      response_bytes: row.responseBytes,
      error: { name: error?.name ?? null, code: error?.code ?? null, message: error?.message ?? null,
        errno: error?.errno ?? null, syscall: error?.syscall ?? null } });
  });
  process.once('exit', () => write({ event: 'http_observer_end', errors: observerErrors,
    complete: observerErrors === 0 && active.size === 0,
    pending: [...active].map(request => requests.get(request).id), method: 'undici-diagnostics-channel' }));
}

export function dailyObserverPreloadSource(config) {
  return `(${installPassiveObserver.toString()})(${JSON.stringify(config)}, (${identifySourcePackageEntry.toString()}), (${captureSourceProcessAncestry.toString()}), (${observeSourceOwner.toString()}), (${explicitConsumerIdentity.toString()}));\n`;
}


export async function observedRows(directory) {
  const names = (await readdir(directory)).filter(name => /^observer-[0-9]+\.jsonl$/u.test(name));
  return (await Promise.all(names.map(async name => (await readFile(join(directory, name), 'utf8')).split('\n').filter(Boolean).map(JSON.parse)))).flat();
}
export async function ownedPiProcesses(path) {
  return parseOwnedPiProcesses(await readFile(path, 'utf8'));
}

export function parseOwnedPiProcesses(text) {
  const rows = text === '' ? [] : completeObservationRows(text);
  return rows.filter(row => row.event === 'spawn').map(row => {
    const end = rows.find(end => end.event === 'close' && end.pid === row.pid && end.observedExit);
    return { pid: row.pid, file: row.file, args: row.args, cwd: row.cwd,
      observed_close: Boolean(end), exit_code: end?.code ?? null, signal: end?.signal ?? null };
  });
}

function completeObservationRows(text) {
  assert.ok(typeof text === 'string' && text.length > 0 && text.endsWith('\n'), 'Retain the complete original observation ledger');
  return text.trimEnd().split('\n').map(JSON.parse);
}

function recoveredMetadataRateLimits(sdk, sdkAttempts, observed, sourceObservation) {
  const recoveries = [];
  for (const request of sdk) {
    const { operation, attempt } = sdkAttempts.get(request.attribution.request_id);
    if (attempt.outcome === 'success') {
      assert.ok(attempt.http_status >= 200 && attempt.http_status < 300, 'Successful SDK attempt needs HTTP 2xx');
      continue;
    }
    assert.equal(attempt.outcome, 'failure');
    assert.equal(attempt.http_status, 429, 'Only recovered metadata rate limits are accepted');
    assert.equal(attempt.request_kind, 'notion_metadata');
    assert.equal(attempt.rate_limit_reason, 'public_api_request_rate_limit');
    assert.equal(request.origin, 'https://api.notion.com');
    assert.equal(request.method, 'GET');
    assert.match(request.path, /^\/v1\/(?:databases|data_sources)\/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u);
    assert.equal(request.request_bytes, 0);
    assert.equal(request.request_sha256, hash(''));
    const events = sourceObservation.events.filter(row => row.requestId === operation.requestId);
    const terminal = events.find(row => row.phase === 'completed');
    assert.equal(terminal.status, 'completed', 'Recovered metadata must complete the original SDK operation');
    assert.equal(terminal.errorCode, null, 'Recovered operation must have no SDK error');
    assert.ok(Number.isFinite(attempt.retry_after_seconds) && attempt.retry_after_seconds >= 0, 'Recovery needs actual Retry-After');
    const sameRequest = candidate => ['pid', 'origin', 'method', 'path', 'cursor_sha256', 'request_bytes', 'request_sha256']
      .every(key => candidate[key] === request[key]);
    const later = sdk.filter(candidate => {
      const next = sdkAttempts.get(candidate.attribution.request_id);
      return next.operation.requestId === operation.requestId && next.attempt.attempt > attempt.attempt
        && sameRequest(candidate);
    }).sort((a, b) => a.attribution.attempt - b.attribution.attempt);
    const retried = later[0], recovered = later.find(candidate => candidate.attribution.outcome === 'success');
    assert.ok(recovered, 'Rate limit has no later success for the same metadata request');
    const next = sdkAttempts.get(retried.attribution.request_id).attempt;
    const success = sdkAttempts.get(recovered.attribution.request_id).attempt;
    assert.equal(next.request_kind, 'notion_metadata'); assert.equal(success.request_kind, 'notion_metadata');
    assert.ok(success.http_status >= 200 && success.http_status < 300);
    const between = events.slice(events.indexOf(attempt) + 1, events.indexOf(next));
    const waits = between.filter(row => row.phase === 'wait' && row.wait_kind === 'retry');
    assert.ok(waits.length && waits.every(row => Number.isFinite(row.milliseconds) && row.milliseconds >= 0),
      'Recovery needs an observed retry wait');
    const response = observed.find(row => row.event === 'http_end' && row.pid === request.pid && row.id === request.id);
    const independentWaitMs = retried.started_ms - response.ended_ms;
    const sdkWaitMs = next.started_ms - (attempt.started_ms + attempt.duration_ms);
    for (const wait of [independentWaitMs, sdkWaitMs])
      assert.ok(Number.isFinite(wait) && wait >= attempt.retry_after_seconds * 1000, 'Recovery did not observe Retry-After');
    recoveries.push({ operation_request_id: operation.requestId, failed_request_id: attempt.request_id,
      retry_request_id: next.request_id, successful_request_id: success.request_id, http_status: attempt.http_status,
      rate_limit_reason: attempt.rate_limit_reason, retry_after_seconds: attempt.retry_after_seconds,
      independent_wait_ms: independentWaitMs, sdk_wait_ms: sdkWaitMs,
      retry_wait_ms: waits.reduce((sum, row) => sum + row.milliseconds, 0) });
  }
  return recoveries;
}

function unavailableServiceOperation(operation, terminal, metric, events, observed, consumer, consumerComplete) {
  const remote = new Set(['library', 'list', 'files', 'consume', 'read', 'read-resources', 'resolve', 'source-members']);
  const cancellation = remote.has(operation.operation) && terminal.status === 'cancelled';
  const synchronization = operation.operation === 'service-sync' && ['completed', 'cancelled'].includes(terminal.status);
  assert.ok(cancellation || synchronization, 'Only cancelled consumer RPCs and explicit service sync may have unavailable attribution');
  assert.ok(metric.reported === true && metric.unavailable === true && metric.observed === false
    && metric.complete === false && metric.total_requests === null && metric.trace_dropped === null,
  'Unavailable attribution requires an explicit SDK callback containing null, not missing or malformed metrics');
  assert.ok(consumer && consumerComplete, 'Unavailable SDK attribution requires the complete independent service window');
  assert.ok(consumer.libraries.includes(operation.library) && typeof operation.source_id === 'string' && operation.source_id.length > 0,
    'The consumer must own the exact SDK Source and Library');
  const one = (values, message) => { assert.equal(values.length, 1, message); return values[0]; };
  const source = one(events.filter(row => row.phase === 'source_observer_start' && row.pid === operation.pid), 'One actual SDK owner is required');
  const host = one(observed.filter(row => row.event === 'process_start' && row.pid === operation.pid), 'One actual Pi HTTP owner is required');
  const service = one(observed.filter(row => row.event === 'process_start' && row.pid === consumer.pid), 'One actual service owner is required');
  const end = one(observed.filter(row => row.event === 'http_observer_end' && row.pid === consumer.pid), 'The service window must be closed');
  assert.match(source.window_id ?? '', /^[a-f0-9-]{36}$/u);
  assert.match(source.consumer_identity ?? '', /^[a-f0-9]{24}$/u);
  for (const owner of [host, service]) {
    assert.equal(owner.window_id, source.window_id, 'A foreign run cannot cover this SDK operation');
    assert.equal(owner.consumer_identity, source.consumer_identity, 'A foreign Store cannot cover this SDK operation');
  }
  assert.equal(host.host_identity?.package?.name, '@earendil-works/pi-coding-agent');
  assert.equal(host.host_identity?.package?.bin, 'pi');
  assert.equal(host.os_ancestry?.complete, true);
  assert.equal(host.os_ancestry.stopPid, service.ppid, 'Pi and service must have the same observed runner owner');
  const times = [service.monotonic_ns, operation.sourceMonotonicNs, operation.monotonicNs,
    terminal.sourceMonotonicNs, terminal.monotonicNs, end.monotonic_ns];
  for (const value of times)
    assert.match(value ?? '', /^[0-9]+$/u);
  assert.ok(times.every((value, index) => index === 0 || BigInt(times[index - 1]) <= BigInt(value)),
    'The complete service window must cover the actual SDK operation and its recorded completion');
  return { requestId: operation.requestId, pid: operation.pid, operation: operation.operation,
    source_id: operation.source_id, library: operation.library, status: terminal.status,
    consumer_pid: consumer.pid, consumer_run_id: consumer.initial.run_id,
    window_id: source.window_id, consumer_identity: source.consumer_identity,
    reason: synchronization ? 'service-sync-aggregate' : 'cancelled-consumer-rpc', total_requests: null };
}

export function classifyDailyHttp(observed, sourcePids, hostPids, {
  sourceObservation, sdkAttemptPolicy = 'successful', githubProviderBindings, githubProviderConsumes, consumer, consumerComplete = true,
} = {}) {
  assert.ok(['successful', 'recovered-metadata-rate-limit'].includes(sdkAttemptPolicy));
  assert.ok(!observed.some(row => row.event === 'http_observer_error'), 'Independent HTTP observer contains invalid evidence');
  const servicePids = new Set();
  if (consumer) {
    const starts = observed.filter(row => row.event === 'process_start' && row.pid === consumer.pid);
    const exits = observed.filter(row => row.event === 'process_exit' && row.pid === consumer.pid);
    const ends = observed.filter(row => row.event === 'http_observer_end' && row.pid === consumer.pid);
    assert.equal(starts.length, 1);
    assert.equal(starts[0].real_entry, consumer.entry); assert.equal(starts[0].entry_sha256, consumer.entry_sha256);
    assert.equal(starts[0].executable, consumer.node);
    assert.equal(starts[0].args_sha256, hash(JSON.stringify(['service', 'run'])));
    const current = consumerComplete ? consumer.final : consumer.current;
    assert.equal(consumer.initial.pid, consumer.pid); assert.equal(current.pid, consumer.pid);
    assert.equal(consumer.initial.run_id, current.run_id);
    if (consumerComplete) {
      assert.equal(exits.length, 1); assert.equal(ends.length, 1);
      assert.equal(consumer.close.code, 0); assert.equal(consumer.close.signal, null); assert.equal(exits[0].code, 0);
      assert.equal(ends[0].complete, true); assert.equal(ends[0].errors, 0); assert.deepEqual(ends[0].pending, []);
    } else {
      assert.equal(exits.length, 0); assert.equal(ends.length, 0);
      assert.equal(current.active, 0, 'A phase cannot freeze service costs while work is active');
    }
    servicePids.add(consumer.pid);
  }
  const parents = new Map();
  for (const row of observed) {
    if (row.event === 'process_start' && Number.isInteger(row.ppid)) parents.set(row.pid, row.ppid);
    if (row.event === 'spawn' && Number.isInteger(row.child_pid)) parents.set(row.child_pid, row.pid);
  }
  const sdkAttempts = new Map(), providerAttempts = [], matchedSdk = new Set(), unattributedServiceOperations = [];
  let providerMatches = new Map();
  if (sourceObservation) {
    assert.equal(sourceObservation.complete, true, 'Incomplete SDK observation cannot attribute host HTTP');
    assert.deepEqual(sourceObservation.errors, [], 'SDK observation contains invalid or missing evidence');
    const events = sourceObservation.events;
    assert.ok(Array.isArray(events) && events[0]?.phase === 'source_observer_start'
      && events.at(-1)?.phase === 'source_observer_end' && events.at(-1)?.complete === true);
    const starts = events.filter(event => event.phase === 'started');
    const operations = new Map(starts.map(event => [event.requestId, event]));
    assert.equal(operations.size, starts.length, 'Duplicate source operation');
    for (const attempt of events.filter(event => event.phase === 'attempt')) {
      const operation = operations.get(attempt.requestId);
      assert.ok(operation, 'An HTTP attempt has no original source operation');
      if (operation.kind !== 'sdk') continue;
      assert.ok(hostPids.has(operation.pid), 'SDK operation belongs to another process');
      if (attempt.request_kind === 'provider' && attempt.request_id === null && githubProviderBindings) {
        providerAttempts.push({ operation, attempt });
        continue;
      }
      assert.ok(typeof attempt.request_id === 'string' && attempt.request_id.length > 0,
        'SDK HTTP without a request ID remains unattributed');
      const existing = sdkAttempts.get(attempt.request_id);
      if (existing) {
        assert.ok(servicePids.size > 0, 'An SDK request ID cannot identify multiple attempts');
        const fields = ['request_kind', 'method', 'outcome', 'http_status', 'request_bytes', 'response_bytes', 'request_id', 'body_kind', 'target'];
        assert.deepEqual(Object.fromEntries(fields.map(key => [key, attempt[key]])),
          Object.fromEntries(fields.map(key => [key, existing.attempt[key]])), 'Shared service metrics must describe one identical physical attempt');
        existing.owners.push(operation);
      } else sdkAttempts.set(attempt.request_id, { operation, attempt, owners: [operation] });
    }
    for (const operation of starts.filter(event => event.kind === 'sdk')) {
      assert.ok(hostPids.has(operation.pid), 'SDK operation belongs to another process');
      assert.ok(['local-reserve', 'local-commit', 'local-release', 'local-view', 'local-read', 'local-consume', 'service-sync', 'library-selection', 'candidates', 'library', 'list', 'files', 'consume', 'read', 'read-resources', 'resolve', 'source-members', 'content-search'].includes(operation.operation));
      const terminal = events.filter(event => event.phase === 'completed' && event.requestId === operation.requestId);
      assert.equal(terminal.length, 1, 'SDK operation needs one actual terminal');
      assert.equal(terminal[0].pid, operation.pid);
      assert.equal(terminal[0].operation, operation.operation);
      assert.equal(terminal[0].sdkStarted, true);
      assert.ok(['completed', 'cancelled', 'failed'].includes(terminal[0].status), 'SDK terminal status must remain explicit');
      const metrics = events.filter(event => event.phase === 'metrics' && event.requestId === operation.requestId);
      assert.equal(metrics.length, 1);
      if (metrics[0].unavailable === true) {
        assert.equal(events.filter(event => event.requestId === operation.requestId && ['attempt', 'wait'].includes(event.phase)).length,
          0, 'An unavailable snapshot cannot also claim an HTTP trace');
        unattributedServiceOperations.push(unavailableServiceOperation(operation, terminal[0], metrics[0], events, observed, consumer, consumerComplete));
        continue;
      }
      assert.equal(metrics[0].observed, true);
      assert.equal(metrics[0].complete, true, 'Truncated or absent metrics cannot prove SDK HTTP coverage');
      assert.equal(metrics[0].total_requests, events.filter(event => event.phase === 'attempt' && event.requestId === operation.requestId).length);
      if (operation.operation === 'library-selection' || operation.operation === 'candidates' || operation.operation.startsWith('local-')) {
        assert.equal(metrics[0].total_requests, 0, 'Local SDK operation cannot perform HTTP');
        assert.equal(events.filter(event => event.requestId === operation.requestId && ['attempt', 'wait'].includes(event.phase)).length,
          0, 'Local SDK operation cannot contain an HTTP trace');
      }
    }
    providerMatches = bindGithubProviderHttp(observed, events, providerAttempts, hostPids,
      githubProviderConsumes, githubProviderBindings, servicePids);
  }
  const source = [], sdk = [], service = [], background = [], otherPlugins = [], unattributedHostHttp = [], proxyTunnels = [];
  const requests = observed.filter(row => row.event === 'http_start' || row.event === 'http_created' && row.transport === 'proxy-connect'
    && !observed.some(sent => sent.event === 'http_start' && sent.pid === row.pid && sent.id === row.id));
  for (const request of requests) {
    let pid = request.pid, role;
    const visited = new Set();
    while (Number.isInteger(pid) && !visited.has(pid)) {
      visited.add(pid);
      if (servicePids.has(pid)) { role = pid === request.pid ? 'service' : 'service-child'; break; }
      if (sourcePids.has(pid)) { role = 'source'; break; }
      if (hostPids.has(pid)) { role = pid === request.pid ? 'host' : 'other-plugin'; break; }
      pid = parents.get(pid);
    }
    if (request.method === 'CONNECT' || request.transport === 'proxy-connect') {
      assert.ok(['host', 'source', 'service', 'service-child', 'other-plugin'].includes(role), 'Proxy tunnel has no verified process ancestry');
      assert.equal(request.method, 'CONNECT'); assert.equal(request.transport, 'proxy-connect');
      const proxy = new URL(request.origin), target = new URL('https://' + request.authority);
      assert.ok(['http:', 'https:'].includes(proxy.protocol) && proxy.origin === request.origin, 'Proxy tunnel has no exact proxy origin');
      assert.ok(typeof request.authority === 'string' && /^(?:\[[0-9a-f:.]+\]|[a-z0-9.-]+):[0-9]+$/iu.test(request.authority)
        && target.hostname && !target.username && !target.password && target.pathname === '/' && !target.search && !target.hash,
      'Proxy tunnel has no authority-form target');
      assert.equal(request.path, null);
      if (request.event === 'http_start') assert.equal(request.request_bytes, 0, 'CONNECT must not carry an application request body');
      const outcomes = observed.filter(row => ['http_end', 'http_error'].includes(row.event) && row.id === request.id && row.pid === request.pid);
      assert.ok(outcomes.length <= 1 && outcomes.every(row => !sdkAttempts.has(row.response_request_id)),
        'A proxy tunnel cannot replace an SDK response or have multiple terminal outcomes');
      proxyTunnels.push({ ...request, role, outcomes });
      continue;
    }
    if (role === 'host' || role === 'service') {
      const origin = new URL(request.origin);
      assert.ok(['http:', 'https:'].includes(origin.protocol) && origin.origin === request.origin, 'Host HTTP has no exact origin');
      const outcomes = observed.filter(row => ['http_end', 'http_error'].includes(row.event) && row.id === request.id && row.pid === request.pid);
      const hasSdkAttempt = outcomes.some(row => sdkAttempts.has(row.response_request_id));
      const providerMatch = providerMatches.get(`${request.pid}:${request.id}`);
      if (role === 'service' && !hasSdkAttempt && !providerMatch) {
        const actual = completedDailyHttp(request, observed, false);
        service.push(actual); background.push(actual); source.push(actual);
        continue;
      }
      // The target includes every Notion request and every declared SDK attempt.
      // Other host traffic stays unknown; it cannot satisfy or hide an SDK attempt.
      if (origin.hostname !== 'api.notion.com' && !hasSdkAttempt && !providerMatch) {
        unattributedHostHttp.push({ ...request, outcomes });
        continue;
      }
      const terminal = observed.filter(row => row.event === 'http_end' && row.id === request.id && row.pid === request.pid);
      assert.equal(terminal.length, 1, 'Host HTTP needs one independent response');
      const match = providerMatch ?? sdkAttempts.get(terminal[0].response_request_id);
      assert.ok(match && (role === 'service' || match.operation.pid === request.pid), 'Host HTTP has no exact SDK request ID match');
      const matchKey = providerMatch?.key ?? match.attempt.request_id;
      assert.ok(!matchedSdk.has(matchKey), 'One SDK attempt cannot account for two HTTP requests');
      assert.equal(match.attempt.method, request.method);
      assert.equal(providerMatch ? providerMatch.providerBinding.response_status : match.attempt.http_status, terminal[0].status);
      assert.equal(match.attempt.request_bytes, request.request_bytes);
      if (sdkAttemptPolicy === 'successful') assert.equal(match.attempt.outcome, 'success');
      const attributed = { ...request, response: terminal[0], attribution: { kind: 'sdk', operation: match.operation.operation,
        owner: role, ...(match.owners ? { callers: match.owners.map(owner => ({ pid: owner.pid, requestId: owner.requestId, operation: owner.operation })) } : {}),
        library: match.operation.library, source_id: match.operation.source_id,
        requestId: match.operation.requestId, attempt: match.attempt.attempt, request_id: match.attempt.request_id,
        request_kind: match.attempt.request_kind, response_bytes: match.attempt.response_bytes,
        outcome: match.attempt.outcome, http_status: match.attempt.http_status,
        rate_limit_reason: match.attempt.rate_limit_reason ?? null, retry_after_seconds: match.attempt.retry_after_seconds ?? null,
        body_kind: match.attempt.body_kind ?? null, target: match.attempt.target ?? null,
        ...(providerMatch ? { provider_binding: providerMatch.providerBinding } : {}) },
        ...(Object.hasOwn(terminal[0], 'library_structure') ? { structure: terminal[0].library_structure } : {}) };
      matchedSdk.add(matchKey); sdk.push(attributed); source.push(attributed);
      if (role === 'service') service.push(attributed);
    } else {
      assert.ok(role === 'source' || role === 'other-plugin' || role === 'service-child', 'HTTP without a verified source or other-plugin process ancestry');
      if (role === 'service-child') { const actual = completedDailyHttp(request, observed, false); service.push(actual); background.push(actual); source.push(actual); continue; }
      if (role === 'source') source.push(completedDailyHttp(request, observed));
      else otherPlugins.push(request);
    }
  }
  assert.equal(matchedSdk.size, sdkAttempts.size + providerMatches.size, 'An SDK attempt lacks independent HTTP evidence');
  // The explicit provider fallback already requires a unique complete HTTP 200.
  // Metadata retry accounting still uses only actual response request IDs.
  const recoveredRateLimits = sdkAttemptPolicy === 'recovered-metadata-rate-limit'
    ? recoveredMetadataRateLimits(sdk.filter(row => !row.attribution.provider_binding), sdkAttempts, observed, sourceObservation) : [];
  return { source, sdk, service, background, otherPlugins, unattributedHostHttp, proxyTunnels, recoveredRateLimits, unattributedServiceOperations,
    ...(consumer ? { serviceWindowComplete: consumerComplete } : {}) };
}

/** Replay original, sealed process/SDK/HTTP artifacts before using a shared
 * service window to cover explicitly unavailable per-call attribution. */
export async function verifyClosedConsumerWindow(manifest, { readVerified, candidateArtifact, source, readDirectory = readdir }) {
  assert.equal(manifest.version, 1);
  assert.deepEqual(manifest.candidate, candidateArtifact, 'The service window belongs to another candidate');
  const readJson = async artifact => JSON.parse((await readVerified(artifact)).toString('utf8'));
  const readRows = async artifact => completeObservationRows((await readVerified(artifact)).toString('utf8'));
  const candidate = await readJson(manifest.candidate), directory = dirname(manifest.candidate.path);
  assert.equal(manifest.windowId, candidate.runId);
  assert.match(candidate.configuration?.consumerIdentity ?? '', /^[a-f0-9]{24}$/u);
  assert.equal(manifest.consumer.path, join(directory, 'consumer', 'consumer-window.json'));
  assert.equal(manifest.ownedProcesses.path, join(directory, 'owned-processes.jsonl'));
  assert.equal(manifest.sourceConfiguration.path, join(directory, 'source-config.json'));
  const consumer = await readJson(manifest.consumer), configuration = await readJson(manifest.sourceConfiguration);
  const owned = parseOwnedPiProcesses((await readVerified(manifest.ownedProcesses)).toString('utf8'));
  const artifacts = new Set(), observed = [], events = [], responses = new Map();
  const http = async (files, expectedDirectory) => {
    assert.ok(Array.isArray(files) && files.length > 0, 'Keep every original HTTP process ledger');
    const names = (await readDirectory(expectedDirectory)).filter(name => /^observer-[0-9]+\.jsonl$/u.test(name)).sort();
    assert.deepEqual(files.map(artifact => basename(artifact.path)).sort(), names,
      'The service window must include every original HTTP process ledger in its actual directory');
    const result = [];
    for (const artifact of files) {
      assert.equal(dirname(artifact.path), expectedDirectory);
      assert.ok(!artifacts.has(artifact.path), 'A process ledger cannot be counted twice'); artifacts.add(artifact.path);
      const rows = await readRows(artifact), first = rows[0];
      assert.equal(first.event, 'process_start');
      assert.equal(artifact.path, join(expectedDirectory, 'observer-' + first.pid + '.jsonl'));
      assert.ok(rows.every(row => row.pid === first.pid), 'A process ledger cannot change owner');
      const ends = rows.filter(row => row.event === 'http_observer_end');
      assert.equal(ends.length, 1); assert.equal(ends[0].complete, true); assert.equal(ends[0].errors, 0); assert.deepEqual(ends[0].pending, []);
      result.push(...rows);
    }
    return result;
  };
  observed.push(...await http(manifest.consumerHttp, dirname(manifest.consumer.path)));
  assert.ok(Array.isArray(manifest.segments) && manifest.segments.length > 0, 'Keep every actual Pi segment');
  const launchers = new Set();
  for (const segment of manifest.segments) {
    assert.ok(!launchers.has(segment.launcherPid)); launchers.add(segment.launcherPid);
    const segmentDirectory = dirname(segment.source.path);
    assert.equal(segment.sdk.path, join(segmentDirectory, 'sdk.jsonl'));
    assert.equal(dirname(segmentDirectory), directory);
    const rows = await http(segment.http, join(segmentDirectory, 'host-process'));
    const host = observedDailyHostProcess(candidate.host, owned.filter(child => child.pid === segment.launcherPid), rows, segment.args);
    const observation = parseSourceObservation((await readVerified(segment.source)).toString('utf8'));
    assert.equal(observation.complete, true); assert.deepEqual(observation.errors, []);
    const start = observation.events[0];
    assert.equal(start.pid, host.pid); assert.equal(start.window_id, candidate.runId);
    assert.equal(start.consumer_identity, candidate.configuration.consumerIdentity);
    const sdk = await readRows(segment.sdk), first = sdk[0], last = sdk.at(-1);
    assert.equal(first.phase, 'sdk-observer-start'); assert.equal(last.phase, 'sdk-observer-end');
    assert.equal(first.pid, host.pid); assert.equal(last.pid, host.pid); assert.equal(last.pending, 0);
    assert.equal(sdk.filter(row => row.phase === 'sdk-observer-start').length, 1);
    assert.equal(sdk.filter(row => row.phase === 'sdk-observer-end').length, 1);
    assert.ok(!sdk.some(row => row.phase === 'sdk-observer-error'));
    const operations = observation.events.filter(row => row.phase === 'started' && row.kind === 'sdk');
    for (const phase of ['sdk-start', 'sdk-end'])
      assert.equal(sdk.filter(row => row.phase === phase).length, operations.length, 'The Source and SDK operation sets must be identical');
    assert.equal(segment.responses.length, operations.length, 'Keep one original response for every SDK operation');
    for (const operation of operations) {
      const prefix = 'sdk:' + host.pid + ':'; assert.ok(operation.requestId.startsWith(prefix));
      const requestId = operation.requestId.slice(prefix.length);
      assert.match(requestId, /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u, 'SDK response identity must be its original UUID');
      const starts = sdk.filter(row => row.phase === 'sdk-start' && row.requestId === requestId);
      const ends = sdk.filter(row => row.phase === 'sdk-end' && row.requestId === requestId);
      const terminals = observation.events.filter(row => row.phase === 'completed' && row.requestId === operation.requestId);
      assert.equal(starts.length, 1); assert.equal(ends.length, 1); assert.equal(terminals.length, 1);
      for (const [actual, counterpart] of [[operation, starts[0]], [terminals[0], ends[0]]]) {
        assert.equal(counterpart.pid, host.pid); assert.equal(counterpart.operation, operation.operation);
        assert.equal(actual.sourceMonotonicNs, counterpart.monotonic_ns);
      }
      assert.equal(ends[0].status, terminals[0].status);
      if (operation.operation === 'library-selection') {
        assert.ok(operation.source_id == null && operation.library == null, 'Local library selection cannot impersonate a routed service operation');
      } else {
        const binding = configuration.sources.filter(item => item.type === 'notion' && item.id === operation.source_id && item.library === operation.library);
        assert.equal(binding.length, 1, 'The operation must use its actual configured Source and Library');
      }
      const metrics = observation.events.filter(row => row.phase === 'metrics' && row.requestId === operation.requestId);
      assert.equal(metrics.length, 1);
      const captured = segment.responses.filter(row => row.requestId === requestId);
      assert.equal(captured.length, 1);
      assert.equal(ends[0].responseFile, requestId + '.json');
      assert.equal(captured[0].artifact.path, join(segmentDirectory, 'sdk-responses', requestId + '.json'));
      const response = await readJson(captured[0].artifact);
      assert.equal(response.version, 2); assert.equal(response.transport, 'sdk'); assert.equal(response.requestId, requestId);
      assert.equal(response.operation, operation.operation); assert.equal(response.status, terminals[0].status);
      assert.equal(response.sdk_started, terminals[0].sdkStarted); assert.equal(response.metrics_observed, metrics[0].reported);
      assert.equal(ends[0].metricsComplete, metrics[0].complete); assert.equal(response.resultObserved, ends[0].resultObserved);
      if (response.status === 'completed') assert.equal(response.resultObserved, true);
      if (metrics[0].unavailable === true) {
        assert.equal(response.metrics_observed, true); assert.equal(response.metrics, null);
      } else {
        assert.ok(response.metrics && metrics[0].observed === true, 'Keep the original complete metrics for every ordinary SDK response');
        for (const key of ['complete', 'total_requests', 'trace_dropped']) assert.equal(response.metrics[key], metrics[0][key]);
        const trace = observation.events.filter(row => row.requestId === operation.requestId && ['attempt', 'wait'].includes(row.phase));
        assert.equal(response.metrics.trace.length, trace.length);
        for (const [index, event] of response.metrics.trace.entries()) {
          const visible = { ...event };
          for (const key of ['request_id', 'rate_limit_reason'])
            if (typeof visible[key] === 'string' && /(?:https?|wss?):\/\//iu.test(visible[key])) visible[key] = null;
          const expected = { ...visible, ...(event.event === 'wait' ? { wait_kind: event.kind } : {}), kind: 'http', requestId: operation.requestId };
          for (const [key, value] of Object.entries(expected)) assert.deepEqual(trace[index][key], value);
        }
      }
      assert.ok(!responses.has(operation.requestId)); responses.set(operation.requestId, captured[0].artifact);
    }
    observed.push(...rows); events.push(...observation.events);
  }
  assert.deepEqual([...launchers].sort(), owned.map(child => child.pid).sort(), 'Omitted Pi segments cannot be covered by another process');
  for (const row of source) assert.ok(events.some(actual => JSON.stringify(actual) === JSON.stringify(row)), 'Current source evidence differs from its sealed original');
  const hostPids = new Set(events.filter(row => row.phase === 'source_observer_start').map(row => row.pid));
  const sourcePids = new Set(events.filter(row => row.phase === 'child-started' && row.kind === 'cli').map(row => row.childPid));
  const partition = classifyDailyHttp(observed, sourcePids, hostPids, {
    consumer, sourceObservation: { complete: true, errors: [], events }, sdkAttemptPolicy: 'recovered-metadata-rate-limit',
  });
  assert.ok(partition.unattributedServiceOperations.every(operation => responses.has(operation.requestId)));
  const notion = partition.source.filter(row => row.origin === 'https://api.notion.com');
  const notionAttempts = new Map(observed.filter(row => ['http_created', 'http_start'].includes(row.event)
    && row.origin === 'https://api.notion.com').map(row => [row.pid + ':' + row.id, row]));
  // A connection failure or partially sent body cannot make a mutation safe.
  // Keep these attempts separate from the counted, fully sent HTTP requests.
  for (const request of notionAttempts.values()) assertReadOnlyNotionRequest(request);
  return { operations: partition.unattributedServiceOperations, physicalSourceHttp: partition.source.length,
    notionRestRequests: notion.length, notionRestAttempts: notionAttempts.size,
    coverage: 'complete-private-service-window-and-reviewed-subject-tools',
    notClaimed: 'Per-call HTTP counts remain null. Other origins, native Git wire traffic, MCP/OAuth and unrelated plugins remain unknown; this proves only Notion REST semantics.' };
}

export function assertReadOnlyNotionRequest(request) {
  assert.equal(request.origin, 'https://api.notion.com');
  const id = '[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}';
  const get = new RegExp('^/v1/(?:users(?:/(?:me|' + id + '))?|(?:databases|data_sources|views)/' + id
    + '|blocks/' + id + '(?:/children)?|pages/' + id + '(?:/markdown|/properties/[A-Za-z0-9%_-]+)?)$', 'u');
  const post = new RegExp('^/v1/(?:search|data_sources/' + id + '/query|views/' + id + '/queries)$', 'u');
  assert.ok(request.method === 'GET' && get.test(request.path) || request.method === 'POST' && post.test(request.path),
    'The complete service window contains a Notion mutation or an unknown route');
}

export function completedDailyHttp(request, observed, requireSuccess = true) {
  const terminal = observed.filter(row => ['http_end', 'http_error'].includes(row.event)
    && row.pid === request.pid && row.id === request.id);
  assert.equal(terminal.length, 1, 'A bundled CLI HTTP request needs one independent terminal');
  const response = terminal[0];
  if (requireSuccess) assert.ok(response.event === 'http_end' && response.status >= 200 && response.status < 300,
    'A bundled CLI HTTP request did not complete with HTTP 2xx');
  else assert.ok(response.event === 'http_error' || Number.isInteger(response.status),
    'Every background attempt needs its actual response or transport error');
  return { ...request, response,
    ...(Object.hasOwn(response, 'library_structure') ? { structure: response.library_structure } : {}) };
}

/** A CLI receipt has its own process and HTTP evidence; it never supplies SDK metrics. */
