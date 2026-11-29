import { createHash } from "node:crypto";
import { lstat, readFile, realpath } from "node:fs/promises";
import { isAbsolute, resolve, sep } from "node:path";
import type { SkillRecord } from "./types";
import type { LocalArtifact } from "./notion-sdk";

export type EntryFile = { path: string; bytes: number; sha256: string; ref: string };
/** In-memory projection of the core's immutable file manifest. Broker owns no
 * receipt file and never creates or copies a Store artifact. */
export type EntryManifest = {
  version: 1; root: string; manifest_id: string; files: readonly EntryFile[];
  manifest_complete: true; local_files_ready: boolean; materialized_paths: readonly string[];
};
const failure = (code: string) => Object.assign(new Error(code), { code });
export function localArtifact(value: unknown, entrypoint: string): LocalArtifact {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw failure("SOURCE_PREPARATION_INVALID");
  const raw = value as Record<string, unknown>;
  if (typeof raw.artifact_id !== "string" || !/^s_[a-f0-9]{64}$/.test(raw.artifact_id) || typeof raw.directory !== "string"
    || !isAbsolute(raw.directory) || typeof raw.entry_path !== "string" || !isAbsolute(raw.entry_path)
    || resolve(raw.directory, entrypoint) !== raw.entry_path || !raw.entry_path.startsWith(raw.directory + sep))
    throw failure("SOURCE_PREPARATION_INVALID");
  return { artifact_id: raw.artifact_id, directory: raw.directory, entry_path: raw.entry_path };
}
export async function verifyInstalledFile(path: string, file: Pick<EntryFile, "bytes" | "sha256">, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted();
  const stat = await lstat(path);
  if (!stat.isFile() || stat.isSymbolicLink() || await realpath(path) !== path) throw failure("SOURCE_CACHE_UNSAFE");
  const bytes = await readFile(path);
  signal?.throwIfAborted();
  if (bytes.length !== file.bytes || createHash("sha256").update(bytes).digest("hex") !== file.sha256)
    throw failure("SOURCE_OUTPUT_CONFLICT");
}
export async function adoptInstalledEntry(record: SkillRecord, value: unknown, files: readonly EntryFile[], signal?: AbortSignal): Promise<SkillRecord> {
  if (!record.entrypoint || !record.body || !record.preparationBinding) throw failure("SOURCE_PREPARATION_INVALID");
  const local = localArtifact(value, record.entrypoint);
  if (await realpath(local.directory) !== local.directory) throw failure("SOURCE_CACHE_UNSAFE");
  const main = files.find(file => file.path === record.entrypoint);
  if (!main || main.sha256 !== record.preparationBinding.body_sha256) throw failure("SOURCE_PREPARATION_INVALID");
  await verifyInstalledFile(local.entry_path, main, signal);
  const complete = record.defaultDiscovery === true;
  return { ...record, path: local.entry_path, local,
    entryManifest: { version: 1, root: local.directory, manifest_id: local.artifact_id,
      files: files.map(file => ({ ...file })), manifest_complete: true,
      local_files_ready: complete, materialized_paths: complete ? files.map(file => file.path) : [record.entrypoint] } };
}
export function publicEntryMaterialization(record: SkillRecord) {
  const value = record.entryManifest;
  return value ? { manifest_complete: true, local_files_ready: value.local_files_ready,
    materialized_paths: [...value.materialized_paths], loaded: false } : undefined;
}

