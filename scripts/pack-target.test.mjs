import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmod, copyFile, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { verifyBundledNotices, verifyBundledRuntime, verifySdkProcessIsolation, packageInstallationEnvironment } from './verify-package-closure.mjs';

test('installation transport reaches an actual child without importing host credentials or loaders', () => {
  const options = { home: '/owned/empty-home', base: '/owned/tmp', cache: '/owned/public-npm-cache', proxy: 'http://127.0.0.1:17893',
    NOTION_API_TOKEN: 'fixture-secret', NODE_OPTIONS: '--import=/untrusted/loader.mjs', NODE_PATH: '/untrusted/modules' };
  const result = spawnSync(process.execPath, ['-e', 'process.stdout.write(JSON.stringify(process.env))'], {
    encoding: 'utf8', env: packageInstallationEnvironment(options),
  });
  assert.equal(result.status, 0, result.stderr);
  const observed = JSON.parse(result.stdout);
  assert.equal(observed.HOME, options.home);
  assert.equal(observed.NTN_SKILLS_SCHEDULER_ROOT, join(options.base, 'request-scheduler'));
  assert.equal(observed.npm_config_cache, options.cache);
  assert.equal(observed.npm_config_https_proxy, options.proxy);
  assert.equal(observed.npm_config_prefer_offline, 'true');
  for (const key of ['NOTION_API_TOKEN', 'NODE_OPTIONS', 'NODE_PATH']) assert.equal(observed[key], undefined);
  for (const proxy of ['http://user:secret@localhost:7890', 'socks5://localhost:7890', 'https://proxy.example/path', 'https://proxy.example/?token=secret'])
    assert.throws(() => packageInstallationEnvironment({ ...options, proxy }));
  assert.throws(() => packageInstallationEnvironment({ ...options, cache: 'relative/cache' }));
  assert.throws(() => packageInstallationEnvironment({ ...options, base: 'relative/tmp' }));
});

test('installed SDK process evidence retains every exact self identity check and an observed Linux empty list', () => {
  const receipt = count => ({ worker_pid: 123, child_starts: count, process_identity_reads: count, cli_child_starts: 0,
    process_observations: Array.from({ length: count }, () => ({ api: 'spawnSync', command: '/bin/ps', args: ['-p', '123', '-o', 'lstart='] })),
    cases: [{ child_starts: count, process_identity_reads: count, cli_child_starts: 0 }] });
  for (const count of [0, 2]) verifySdkProcessIsolation(receipt(count));
  for (const change of [
    value => { delete value.process_observations; },
    value => { value.process_observations[0].command = 'ntn-skills'; },
    value => { value.process_observations[0].args[1] = '456'; },
    value => { value.process_observations[0].args[3] = 'command='; },
    value => { value.process_observations[0].api = 'exec'; },
    value => { value.child_starts = 0; },
    value => { value.process_identity_reads = 0; },
    value => { value.cli_child_starts = 1; },
    value => { value.cases[0].child_starts = 0; },
  ]) {
    const value = receipt(1); change(value); assert.throws(() => verifySdkProcessIsolation(value));
  }
});

test('packaged notices retain the complete selected CLI original and its frozen hash', () => {
  const original = Buffer.from('# Third-party notices\nCopyright © Example\nAll conditions retained.\n');
  const expectedSha256 = createHash('sha256').update(original).digest('hex');
  const input = { selectedNoticesBytes: original, bundledNoticesBytes: Buffer.concat([Buffer.from('Other dependency license\n'), original]), expectedSha256 };
  assert.equal(verifyBundledNotices(input).source_bytes, original.length);
  assert.equal(verifyBundledNotices(input).source_sha256, expectedSha256);
  for (const patch of [{ bundledNoticesBytes: original.subarray(0, original.length - 1) },
    { bundledNoticesBytes: Buffer.from('Copyright © Example\n') }, { bundledNoticesBytes: Buffer.alloc(0) },
    { selectedNoticesBytes: Buffer.alloc(0) }, { selectedNoticesBytes: Buffer.from('changed original') },
    { expectedSha256: '0'.repeat(64) }]) assert.throws(() => verifyBundledNotices({ ...input, ...patch }));
});

test('a selected source build accepts its frozen version and rejects wrong packages or altered bundle bytes', () => {
  const hash = value => createHash('sha256').update(value).digest('hex');
  const fixture = { expectedVersion: '0.1.0', cliBytes: Buffer.from('frozen-cli'), sdkBytes: Buffer.from('frozen-sdk'), managementBytes: Buffer.from('frozen-management'), refBytes: Buffer.from('frozen-ref'),
    manifest: { version: 1, package: 'ntn-skills', package_version: '0.1.0', sdk_version: 4, skill_ref_version: 2,
      consumer_contract_version: 2, consumption_effects_version: 1,
      content_search_contract_version: 1,
      candidate_snapshot_contract_version: 1, source_materialization_version: 1,
      read_output_proof_version: 1, resource_read_contract_version: 2, resource_read_effects_version: 1,
      management_sha256: hash('frozen-management'), cli_sha256: hash('frozen-cli'), sdk_sha256: hash('frozen-sdk'), ref_sha256: hash('frozen-ref') } };
  assert.deepEqual(verifyBundledRuntime(fixture), { management: fixture.manifest.management_sha256, cli: fixture.manifest.cli_sha256, sdk: fixture.manifest.sdk_sha256, ref: fixture.manifest.ref_sha256 });
  for (const change of [
    value => { value.expectedVersion = '0.3.0'; },
    value => { value.manifest.package = 'other-package'; },
    value => { value.manifest.version = 2; },
    value => { value.manifest.sdk_version = 1; },
    value => { value.manifest.sdk_version = 3; },
    value => { value.manifest.consumer_contract_version = 1; },
    value => { value.manifest.resource_read_contract_version = 1; },
    value => { value.manifest.catalog_directory_contract_version = 1; },
    value => { delete value.manifest.consumption_effects_version; },
    value => { delete value.manifest.content_search_contract_version; },
    value => { delete value.manifest.candidate_snapshot_contract_version; },
    value => { value.cliBytes = Buffer.from('other-cli'); },
    value => { value.sdkBytes = Buffer.from('other-sdk'); },
    value => { value.managementBytes = Buffer.from('other-management'); },
    value => { delete value.managementBytes; },
    value => { delete value.manifest.source_materialization_version; },
    value => { value.refBytes = Buffer.from('other-ref'); },
    value => { delete value.refBytes; },
    value => { value.manifest.skill_ref_version = 1; },
    value => { delete value.manifest.ref_sha256; },
  ]) {
    const value = structuredClone(fixture); change(value);
    assert.throws(() => verifyBundledRuntime(value));
  }
});

// Only the packaging dispatcher is under test. Actual build/install/host proof
// is separate; these stub commands never contact npm or start a host.
async function dispatch(args) {
  const root = await mkdtemp(join(tmpdir(), 'broker-pack-target-'));
  await mkdir(join(root, 'scripts'));
  await mkdir(join(root, 'packages/context-broker'), { recursive: true });
  await mkdir(join(root, 'bin'));
  await copyFile(new URL('./pack.mjs', import.meta.url), join(root, 'scripts/pack.mjs'));
  for (const name of ['bun', 'npm', 'tar']) {
    const executable = join(root, 'bin', name);
    await writeFile(executable, '#!/bin/sh\nprintf "%s" "' + name + '" >> "$CALLS"\nfor arg do printf "|%s" "$arg" >> "$CALLS"; done\nprintf "\\n" >> "$CALLS"\n');
    await chmod(executable, 0o755);
  }
  const result = spawnSync(process.execPath, [join(root, 'scripts/pack.mjs'), ...args, '--out-dir', join(root, 'output')], {
    encoding: 'utf8', env: { ...process.env, PATH: join(root, 'bin') + ':' + process.env.PATH, CALLS: join(root, 'calls') },
  });
  const calls = await readFile(join(root, 'calls'), 'utf8').catch(error => {
    if (error.code === 'ENOENT') return '';
    throw error;
  });
  // Preserve test inputs/results; no deletion of user files or generated trees.
  await writeFile(join(root, 'result.json'), JSON.stringify({ args, exit: result.status, calls }, null, 2) + '\n');
  return { result, calls: calls.trim().split('\n').filter(Boolean) };
}

test('broker package target never dispatches the Tern archive', async () => {
  const { result, calls } = await dispatch(['--target', 'broker']);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(calls[0], 'bun|scripts/build-tern.mjs|--target|broker');
  assert.ok(calls[1].startsWith('npm|pack|--ignore-scripts|--json|--pack-destination|'));
  assert.equal(calls.length, 2);
});

test('default package target retains both product formats', async () => {
  const { result, calls } = await dispatch([]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(calls[0], 'bun|scripts/build-tern.mjs|--target|all');
  assert.ok(calls[2].startsWith('tar|-czf|'));
  assert.equal(calls.length, 3);
});

test('broker dry-run stays broker-only and uses npm dry-run', async () => {
  const { result, calls } = await dispatch(['--target', 'broker', '--dry-run']);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(calls.length, 2);
  assert.equal(calls[1], 'npm|pack|--ignore-scripts|--json|--dry-run');
});

for (const args of [['--target', 'tern'], ['--target'], ['--target', 'broker', '--target', 'all']]) {
  test(`invalid package arguments stop before build: ${args.join(' ')}`, async () => {
    const { result, calls } = await dispatch(args);
    assert.notEqual(result.status, 0);
    assert.deepEqual(calls, []);
  });
}
