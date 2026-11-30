import { Schema } from "effect";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { isAbsolute, join } from "node:path";
import { normalizeKey } from "./skill-records";
import { parseNativeReference, parseNotionReference, notionPageId, nativeFileRef, nativeFileBinding, withNativeSnapshot, hasExactNativeOwner, nativeReferenceLibrary, bindNativeReference, type NativeFileBinding } from "./native-reference";
import { currentEvidence } from "./consumer-observation";
import { consumptionEffects, errorConsumptionEffects, noConsumptionWrites, type ConsumptionPolicy } from "./consumption-effects";
import { decodePreparedGraph, preparationFailureDetails, type PreparationPurpose, type PreparationBinding, type PreparedHostGraph } from "./prepare-protocol";
import { sharedSkillId, validSharedRecordId } from "./shared-skill-identity";
import { adoptInstalledEntry, localArtifact, verifyInstalledFile } from "./installed-entry";
import { consumeNotionSdk, consumeNotionInstalledSdk, reserveNotionArtifactsSdk, readNotionLocalViewSdk, reserveNotionLocalViewSdk, notionConsumer, localReservationLease, syncNotionServiceSdk, readNotionSdk, readNotionResourcesSdk, listNotionCatalogSdk, readNotionCandidateSnapshotSdk, discoverNotionSourceMembersSdk, resolveNotionCatalogReferenceSdk, resolveNotionReferenceSdk, listNotionFilesSdk, parseNotionSdkDuration, NotionSdkError, type LocalCatalogLease } from "./notion-sdk";
import { decodeSourceMemberCandidate, materializationAuthorization, type SourceMemberCandidate, type SourceMaterializationAuthorization } from "./source-materialization-contract";
import { notionCompletionCandidates, sourceMemberCompletionCandidates, type CompletionCandidate } from "./completion-candidates";
import type { ResourceReadBudget, FixedResourceRead, ResourceReadBatch, ResourceReadFileIdentity, ResourceReadWireFile } from "./resource-read-types";
import type { ContentRecord, DiscoveryResult, NotionDirectory, NotionListObservation, SkillRecord, SourceConfig, SourcePolicy, SourceFailure } from "./types";
import { searchNotionContentSdk } from "./notion-sdk";
import { decodeContentSearchResult, type ContentSearchRequest, type ContentSearchOptions, type ContentSearchResult } from "./content-search";

type NotionSource = Extract<SourceConfig, { type: "notion" }>;
type Options = ConsumptionPolicy & { signal?: AbortSignal; refresh?: boolean; stale?: boolean; snapshotId?: string };
type Json = Record<string, unknown>;
const SharedLocator = Schema.Struct({ type: Schema.Literal("shared_skill"), page_id: Schema.String, database_id: Schema.String, data_source_id: Schema.String, library_id: Schema.String, skill_id: Schema.String });
const ContentSchema = Schema.Struct({ id: Schema.String, kind: Schema.Literals(["skill", "router", "prompt"]), locator: SharedLocator, name: Schema.String, alias: Schema.String, description: Schema.String, default_context: Schema.Boolean, enabled: Schema.Boolean, entrypoint: Schema.String, ref: Schema.String });
const UUID = /^[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}$/i;
const HASH = /^[0-9a-f]{64}$/;
const SNAPSHOT = /^s_[0-9a-f]{64}$/;
const CLI_CODES: Record<string, true | undefined> = Object.fromEntries("LIBRARY_CONTEXT_REQUIRED LIBRARY_NOT_FOUND LIBRARY_AMBIGUOUS LIBRARY_SCHEMA_CONFLICT LIBRARY_INIT_INCOMPLETE LIBRARY_BINDING_CHANGED LIBRARY_SCOPE_MISMATCH SKILL_NOT_FOUND SKILL_AMBIGUOUS INVALID_SKILL_NAME CATALOG_INCOMPLETE AUTH_REQUIRED ACCESS_DENIED NOTION_UNAVAILABLE NOTION_REQUEST_FAILED NOTION_QUEUE_FULL NOTION_SCHEDULER_UNAVAILABLE RATE_LIMITED CONFIG_ERROR SNAPSHOT_MISSING SNAPSHOT_CONFLICT DATABASE_NOT_FOUND DATABASE_AMBIGUOUS OUTPUT_CONFLICT MARKDOWN_INCOMPLETE INVALID_REFERENCES REFERENCE_PATH_CONFLICT REFERENCE_NOT_FOUND UNSUPPORTED_FILE INPUT_FAILED INVALID_INPUT FILE_TOO_LARGE FILE_NOT_FOUND BINARY_FILE INVALID_REF INVALID_PATH INVALID_RANGE INVALID_ARGUMENT INVALID_ARCHIVE INVALID_SKILL ARCHIVE_TOO_LARGE STATE_CORRUPT STORAGE_ERROR OUTPUT_FAILED CACHE_MISSING CACHE_SCOPE_UNAVAILABLE CACHE_INCOMPLETE INVALID_SNAPSHOT INVALID_RESPONSE NOT_SKILLS_DATABASE DOWNLOAD_FAILED CRYPTO_ERROR INVALID_SOURCE SOURCE_AMBIGUOUS INTERNAL_ERROR NOT_FOUND CONTENT_DISABLED SERVICE_UNAVAILABLE SERVICE_PROTOCOL_MISMATCH SERVICE_SCOPE_MISMATCH LOCAL_ARTIFACT_UNAVAILABLE INSTANCE_ID_CONFLICT INSTANCE_NOT_RUNNING RESERVATION_EXPIRED RESERVATION_MISSING RESERVATION_LIMIT".split(" ").map((code) => [code, true as const]));

export class SourceError extends Error {
  readonly code: string;
  readonly sourceId: string;
  readonly exitCode?: number;
  readonly details?: ReturnType<typeof preparationFailureDetails>;
  constructor(code: string, sourceId: string, exitCode?: number, details?: ReturnType<typeof preparationFailureDetails>, options?: ErrorOptions) {
    super(`context-broker source operation failed (${code})`, options);
    this.name = "SourceError";
    this.code = code;
    this.sourceId = sourceId;
    this.exitCode = exitCode;
    this.details = details;
  }
}

/** Validated discovery choices only; none of these records proves body delivery. */
export class SourceReferenceAmbiguity extends SourceError {
  readonly #candidates: readonly { record: SkillRecord; ref: string }[];
  constructor(sourceId: string, candidates: readonly { record: SkillRecord; ref: string }[], message?: string) {
    super("SKILL_AMBIGUOUS", sourceId);
    this.name = "SourceReferenceAmbiguity";
    this.#candidates = candidates;
    if (message !== undefined) this.message = message;
  }
  get candidates() { return this.#candidates; }
}

/** A target lookup miss, distinct from missing resources or unavailable sources. */
export class ReferenceMiss extends Error {
  constructor(readonly sourceId: string, readonly recordId?: string) { super("Content reference is unavailable"); this.name = "ReferenceMiss"; }
}
function object(value: unknown): value is Json {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function decodeError(source: NotionSource): never { throw new SourceError("SOURCE_RESPONSE_INVALID", source.id); }
function text(value: unknown, source: NotionSource, empty = false): string {
  if (typeof value !== "string" || (!empty && !value) || value.includes("\0")) decodeError(source);
  return value;
}
function validAlias(alias: string): boolean {
  if (!alias || alias.startsWith("-") || !/^(?:[\p{L}\p{M}\p{N}_.~-]|%[0-9A-F]{2})+$/u.test(alias)) return false;
  try { return !/[\p{Cc}\p{Cf}\p{Cs}]/u.test(decodeURIComponent(alias)); }
  catch { return false; }
}
function contentRecord(value: unknown, source: NotionSource): typeof ContentSchema.Type {
  let item: typeof ContentSchema.Type;
  try { item = Schema.decodeUnknownSync(ContentSchema)(value, { onExcessProperty: "error" }); }
  catch { return decodeError(source); }
  const locator = item.locator;
  const page = locator.page_id;
  const canonical = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
  const entrypoint = { skill: "SKILL.md", router: "ROUTER.md", prompt: "PROMPT.md" }[item.kind];
  const identity = sharedSkillId(locator.library_id, locator.skill_id);
  if (identity === undefined) decodeError(source);
  if (!canonical.test(page) || !canonical.test(locator.library_id) || !canonical.test(locator.database_id) || !canonical.test(locator.data_source_id) || item.id !== identity || item.entrypoint !== entrypoint || item.ref !== nativeFileRef(identity, entrypoint) || !/\S/u.test(item.name) || /[\p{Cc}\p{Cf}\p{Cs}]/u.test(item.name) || !validAlias(item.alias) || Object.values(item).some(value => typeof value === "string" && value.includes("\0"))) decodeError(source);
  return item;
}
function freshness(value: unknown, source: NotionSource): Json {
  if (!object(value) || !["default", "max_age", "refresh", "offline", "pinned"].includes(String(value.policy))) decodeError(source);
  if (value.policy !== "pinned") {
    if (typeof value.validated_at !== "string" || !Number.isFinite(Date.parse(value.validated_at)) || typeof value.age_ms !== "number" || !Number.isFinite(value.age_ms) || value.age_ms < 0 || typeof value.max_age_ms !== "number" || !Number.isFinite(value.max_age_ms) || value.max_age_ms < 0 || typeof value.stale !== "boolean") decodeError(source);
  }
  return value.policy === "pinned" ? { policy: "pinned" } : { policy: value.policy, validated_at: value.validated_at, age_ms: value.age_ms, max_age_ms: value.max_age_ms, stale: value.stale };
}
function policyArgs(policy: SourcePolicy | undefined, refresh?: boolean): string[] {
  if (refresh) return ["--refresh"];
  if (policy?.offline) return ["--offline"];
  return policy?.maxAge !== undefined ? ["--max-age", policy.maxAge] : [];
}

async function sdkFreshness(source: NotionSource, refresh?: boolean) {
  if (refresh) return { policy: "refresh" };
  if (source.activation?.offline) return { policy: "offline" };
  const duration = source.activation?.maxAge;
  if (duration === undefined) return { policy: "default" };
  let max_age_ms: number;
  try { max_age_ms = await parseNotionSdkDuration(duration); }
  catch (error) { throw sdkFailure(error, source, "prepare"); }
  return { policy: "max_age", max_age_ms };
}
function sdkOptions(source: NotionSource, cwd: string, signal?: AbortSignal) {
  return { sourceId: source.id, library: source.library, cwd, signal, env: { ...process.env,
    ...(source.requestTimeoutMs === undefined ? {} : { NTN_SKILLS_REQUEST_TIMEOUT_MS: String(source.requestTimeoutMs) }) } };
}
export type NotionCandidateSnapshot = { kind: "miss"; reason: string }
  | { kind: "blocked"; scope: string; candidates: CompletionCandidate[] }
  | { kind: "snapshot"; scope: string; candidates: CompletionCandidate[]; verifiedAt: number; stale: boolean; coverage: "complete" | "partial" };

export async function readNotionCandidateSnapshot(source: NotionSource, cwd: string, signal?: AbortSignal): Promise<NotionCandidateSnapshot> {
  const value = await readNotionCandidateSnapshotSdk(sdkOptions(source, cwd, signal));
  signal?.throwIfAborted();
  if (!object(value)) return decodeError(source);
  if (value.kind === "miss" && typeof value.reason === "string") return { kind: "miss", reason: value.reason };
  if (typeof value.libraryId !== "string" || notionPageId(value.libraryId) !== value.libraryId
    || source.library !== undefined && notionPageId(source.library) !== value.libraryId
    || typeof value.scope !== "string" || !HASH.test(value.scope) || !Array.isArray(value.denials)) return decodeError(source);
  if (value.kind === "blocked") return { kind: "blocked", scope: value.scope, candidates: [] };
  if (value.kind !== "snapshot" || !Array.isArray(value.records) || !["complete", "partial"].includes(String(value.coverage))
    || typeof value.verifiedAt !== "number" || !Number.isSafeInteger(value.verifiedAt) || value.verifiedAt < 0
    || value.fetched_at !== value.verifiedAt || typeof value.stale !== "boolean") return decodeError(source);
  const libraryId = value.libraryId, candidateScope = value.scope;
  const records = value.records.map(record => contentRecord(record, source));
  if (value.source_members !== undefined && !Array.isArray(value.source_members)) return decodeError(source);
  const members = Array.isArray(value.source_members) ? value.source_members.map(member => decodeSourceMemberCandidate(member,
    { library: libraryId, scope: candidateScope }, record => contentRecord(record, source))) : [];
  const stable = new Set<string>(), physical = new Set<string>();
  for (const record of records) {
    if (record.locator.library_id !== value.libraryId || stable.has(record.id) || physical.has(record.locator.page_id)) return decodeError(source);
    stable.add(record.id); physical.add(record.locator.page_id);
  }
  const unready = new Set(members.flatMap(member => member.readiness !== "ready" && member.record ? [member.record.id] : []));
  return { kind: "snapshot", scope: value.scope, verifiedAt: value.verifiedAt, stale: value.stale,
    coverage: value.coverage === "complete" ? "complete" : "partial",
    candidates: [...notionCompletionCandidates(records.filter(record => !unready.has(record.id)), source, value.scope, value.coverage === "complete"),
      ...sourceMemberCompletionCandidates(members.filter(member => member.readiness !== "ready" || !member.record || !stable.has(member.record.id)), source)] };
}

/** Accepted discovery metadata grants no local-file or body proof. */
export async function materializeCompletionCandidate(candidate: CompletionCandidate, cwd: string, signal?: AbortSignal): Promise<SkillRecord> {
  signal?.throwIfAborted();
  if (candidate.origin === "local") return candidate.record;
  if (candidate.origin === "source_member") throw new SourceError("SOURCE_MATERIALIZATION_REQUIRED", candidate.source.id);
  const { record: item, source, scope, token } = candidate;
  return { ...item, source: "notion", path: item.ref, aliases: [], autoloadEnabled: item.kind !== "prompt",
    normalizedName: item.alias, normalizedAliases: [], normalizedDescription: normalizeKey(item.description),
    sourceId: source.id, sourceScope: scope, token: `${source.namespace ?? source.id}/${item.alias}`, selectionToken: token };
}
/** One configured source enters the SDK; raw MCP candidates never enter Broker. */
export async function searchNotionContent(input: ContentSearchRequest, source: NotionSource, cwd: string,
  options: ContentSearchOptions): Promise<ContentSearchResult> {
  if (source.enabled === false) throw new SourceError("SOURCE_UNAVAILABLE", source.id);
  if (source.discovery?.offline) throw new SourceError("CONTENT_SEARCH_OFFLINE", source.id);
  const value = await searchNotionContentSdk(input, { ...sdkOptions(source, cwd, options.signal),
    deadline: options.deadline, onAuthorize: options.onAuthorize });
  const result = decodeContentSearchResult(value);
  if (result.records.length > input.limit) throw new SourceError("CONTENT_SEARCH_RESPONSE_INVALID", source.id);
  if (source.library !== undefined) {
    const library = notionPageId(source.library);
    if (!library || result.records.some(record => record.locator.library_id !== library))
      throw new SourceError("SOURCE_IDENTITY_MISMATCH", source.id);
  }
  return result;
}
function sdkFailure(error: unknown, source: NotionSource, operation: "prepare" | "read" | "list", signal?: AbortSignal, selected?: SkillRecord): Error {
  if (signal?.aborted || object(error) && error.code === "CANCELLED") return new SourceError("SOURCE_CANCELLED", source.id, undefined, { effects: errorConsumptionEffects(error) });
  if (error instanceof NotionSdkError) return new SourceError(error.code, source.id, undefined, { effects: noConsumptionWrites() });
  if (!object(error)) return new SourceError("SOURCE_SDK_FAILED", source.id);
  const details = object(error.details) ? error.details : undefined;
  const preparation = object(details?.preparation) ? details.preparation : undefined;
  const rootOnlyFailure = operation === "prepare" && preparation?.status === "failed" && Array.isArray(preparation.required) && preparation.required.length === 0
    && Array.isArray(preparation.nodes) && preparation.nodes.length === 1 && preparation.nodes.every(node => object(node) && node.state === "failed"
      && Array.isArray(node.roles) && node.roles.length === 1 && node.roles[0] === "root");
  const missingPage = typeof details?.path === "string" ? /^v1\/pages\/([0-9a-f-]+)$/i.exec(details.path)?.[1] : undefined;
  const selectedPage = selected?.locator?.type === "shared_skill" ? selected.locator.page_id : undefined;
  if ((operation === "read" || rootOnlyFailure) && error.code === "NOT_FOUND" && details?.notion_code === "object_not_found"
    && selectedPage && missingPage?.replaceAll("-", "").toLowerCase() === selectedPage.replaceAll("-", "").toLowerCase()) return new ReferenceMiss(source.id, selected?.id);
  const receivedCode = error.code === "SKILL_DISABLED" ? "CONTENT_DISABLED" : error.code;
  const code = typeof receivedCode === "string" && (CLI_CODES[receivedCode] === true
    || /^(?:CURRENT|RESOURCE)_[A-Z_]+$/.test(receivedCode) || receivedCode === "SNAPSHOT_NOT_MATERIALIZED"
    || operation === "prepare" && /^(?:PREPARE_[A-Z_]+|CONSUME_[A-Z_]+|SHARED_[A-Z_]+)$/.test(receivedCode)) ? receivedCode : "SOURCE_SDK_FAILED";
  return new SourceError(code, source.id, undefined, { ...preparationFailureDetails(details), effects: errorConsumptionEffects(error) }, { cause: error });
}

function sourceCommand(source: NotionSource): string[] {
  const bundled = fileURLToPath(new URL("./ntn-skills.mjs", import.meta.url));
  try {
    const entry = existsSync(bundled) ? bundled : fileURLToPath(new URL("../dist/ntn-skills.mjs", import.meta.url));
    if (!existsSync(entry)) throw new SourceError("SOURCE_COMMAND_UNAVAILABLE", source.id);
    return [process.versions.bun ? "node" : process.execPath, entry];
  } catch { throw new SourceError("SOURCE_COMMAND_UNAVAILABLE", source.id); }
}

export function sourceFailureDiagnostic(code: string, details?: SourceError["details"]): {
  code: "SHARED_ROUTER_MEMBER_UNAVAILABLE"; field: "Requires" | "Members"; reason?: "disabled"; page_id?: string;
} | undefined {
  if (code !== "SHARED_ROUTER_MEMBER_UNAVAILABLE" || !details?.field) return undefined;
  return { code, field: details.field, ...(details.reason === "disabled" ? { reason: "disabled" } : {}),
    ...(details.page_id ? { page_id: details.page_id } : {}) };
}

export function sourceFailureMessage(code: string, details?: SourceError["details"]): string {
  switch (code) {
    case "SERVICE_UNAVAILABLE": return "The user consumption service is unavailable. Start the paired ntn-skills service before requesting remote content; complete installed Skills remain available locally.";
    case "SERVICE_PROTOCOL_MISMATCH": return "The consumption service and bundled SDK use different contracts. Install the paired next artifacts and restart the user service.";
    case "RESERVATION_EXPIRED":
    case "RESERVATION_MISSING": return "This candidate selection expired before acceptance. Submit the request again to select and protect the current local catalog.";
    case "LOCAL_ARTIFACT_UNAVAILABLE": return "The selected complete local artifact is unavailable. Ask the consumption service to sync this Library, then select it again.";
    case "CACHE_SCOPE_UNAVAILABLE": return "The local Skill catalog is not ready for this Library and credential. Let the consumption service synchronize it; the next independent request will adopt its installed Skills.";
    case "SOURCE_COMMAND_UNAVAILABLE": return "Cannot start the bundled management CLI. Reinstall the complete paired pi-context-broker package and check Node.js ^24.22.3 or ^26.13.1.";
    case "SOURCE_COMMAND_UNSUPPORTED": return "Notion source.command is no longer supported. Remove that override and upgrade the complete paired CLI/SDK and pi-context-broker package; keep the source Library root and access configuration.";
    case "SOURCE_LIBRARY_REQUIRED": return "Notion source.database is retired. Replace it with source.library set to the verified Library root page ID or URL, then reload the paired Broker and SDK.";
    case "SOURCE_CACHE_VERSION_UNSUPPORTED":
    case "SNAPSHOT_MISSING":
    case "SNAPSHOT_NOT_MATERIALIZED": return "This selection is no longer available. Refresh the source and select its current content again.";
    case "CACHE_REFRESH_REQUIRED": return "The local selection uses an older cache contract. Refresh the source online and select its current content again.";
    case "CACHE_INVALIDATED": return "Current facts or cache state changed during this acquisition. Select current content again; existing fixed selections remain unchanged.";
    case "STATE_BUSY": return "The local state store is busy. Let the current operation finish and retry; unrelated conversation can continue.";
    case "STATE_RUNTIME_UNSUPPORTED": return "The current process cannot open the SDK state store. Restart Pi with a runtime supported by the bundled ntn-skills SDK.";
    case "UPSTREAM_GIT_RUNTIME_UNSUPPORTED": return "The Git used by this process lacks --no-lazy-fetch. Select a Git with that capability before retrying upstream file acquisition; Git 2.50.1 is verified.";
    case "SOURCE_RECOVERY_TIME_BUDGET": return "Restoring the selected Skills reached this request's total read budget. Continue independent work; retry later or explicitly select current content.";
    case "STATE_CORRUPT":
    case "STORAGE_ERROR": return "The local state store could not be read safely. Preserve it for diagnosis and run /context-broker doctor; unrelated conversation can continue.";
    case "STATE_CUTOVER_REQUIRED": return "The local state or configuration uses a retired contract. Choose a fresh NTN_SKILLS_HOME and, if the configuration contains retired bindings, NTN_SKILLS_CONFIG_HOME. Keep the old roots and objects intact for read-only extraction.";
    case "LIBRARY_CONTEXT_REQUIRED": return "Set the CLI global default_library or select /context-broker library ROOT_ID. A complete Skill URI or actual selected containing file can supply an explicit Library for a read.";
    case "LIBRARY_SOURCE_UNAVAILABLE": return "The selected Library has no enabled Broker Source. Configure source.library for that root and reload, or select another configured Library.";
    case "LIBRARY_SOURCE_AMBIGUOUS": return "More than one enabled Broker Source resolves to the same Library root. Keep one Source per root and reload.";
    case "LIBRARY_SELECTION_INVALID": return "The active session branch contains an invalid Library selection. Select a valid Library root explicitly.";
    case "LIBRARY_NOT_FOUND": return "The selected root has no initialized Library. Check the root ID and connection access, or initialize that root through the authorized CLI workflow.";
    case "LIBRARY_AMBIGUOUS":
    case "LIBRARY_SCHEMA_CONFLICT": return "The Library root has conflicting table bindings or schema. Inspect it with the management CLI and repair the binding before consuming it.";
    case "LIBRARY_INIT_INCOMPLETE": return "Library initialization is incomplete. Resume the existing initialization operation; consumption does not repair or recreate tables.";
    case "LIBRARY_BINDING_CHANGED": return "The verified Library table binding changed. Inspect the root and select it again after confirming the intended binding.";
    case "LIBRARY_SCOPE_MISMATCH": return "The explicit Library does not match this source's verified Library root. Select the source that owns this Library.";
    case "SOURCE_MATERIALIZATION_REQUIRED": return "This registered member needs an explicit $ selection before it can be prepared for consumption.";
    case "SOURCE_MATERIALIZATION_UNAUTHORIZED": return "Source materialization requires a current explicit user selection.";
    case "SOURCE_MATERIALIZATION_PENDING": return "The Source management operation is still pending. Its original request must settle before this Skill can be consumed.";
    case "SOURCE_MATERIALIZATION_BLOCKED": return "The registered Source cannot prepare this exact member under its current policy or state.";
    case "SOURCE_MATERIALIZATION_FAILED": return "Source materialization did not finish. Its management result remains separate from the readonly consumption result.";
    case "SOURCE_MANAGER_REQUIRED": return "Configure a fixed Source manager for this Library before preparing its registered members.";
    case "SOURCE_MANAGER_CONFIG_INVALID": return "The configured Source manager binding is invalid. Repair that binding before retrying the selection.";
    case "SOURCE_MANAGER_SCOPE_MISMATCH": return "The Source manager does not own this exact Library and credential scope. Select its matching configured source.";
    case "SOURCE_MANAGER_RESPONSE_INVALID": return "The Source manager response did not prove this request and target. No returned metadata was admitted for consumption.";
    case "SOURCE_MANAGER_UNAVAILABLE": return "The configured Source manager could not finish this request. Its remote write status remains unknown.";
    case "SOURCE_MANAGEMENT_UNAVAILABLE": return "The paired Source manager is unavailable or incompatible. Select a complete matching CLI and Broker installation.";
    case "CURRENT_SCHEMA_REQUIRED": return "This entry lacks the current content schema. An authorized management migration must finish before it can be consumed; reading or refreshing does not perform that migration.";
    case "SHARED_ROUTER_MEMBER_UNAVAILABLE": {
      const relation = sourceFailureDiagnostic(code, details), field = relation?.field ?? "relation";
      return relation?.reason === "disabled"
        ? `The selected ${field} target is disabled (Enabled=false) in Notion. This acquisition did not complete; existing fixed selections are unchanged. Enable that target before explicitly requesting latest content again.`
        : `A selected ${field} target is missing, inaccessible or outside the configured library. Verify that target and its relation before retrying; existing fixed selections are unchanged.`;
    }
    case "SHARED_ACQUISITION_SCOPE": return "The selected content no longer matches this source and library. Refresh this source and select its current content again.";
    case "SHARED_SOURCE_MISSING":
    case "SHARED_SOURCE_CONFLICT": return "The selected source is unavailable or has changed. Refresh the source and select its current content again.";
    case "SOURCE_MATERIALIZATION_INCOMPLETE":
    case "SHARED_RESOURCE_CONTENT_INVALID": return "The selected resource failed its complete file check. Inspect the source content, then refresh and select it again.";
    case "SOURCE_SDK_UNAVAILABLE":
    case "SOURCE_SDK_INCOMPATIBLE": return "The bundled ntn-skills SDK is missing or incompatible. Reinstall the complete pi-context-broker package.";
    case "STATE_UNAVAILABLE": return "The local ntn-skills Store is unavailable. Restore access to the existing state directory before retrying this read.";
    case "NOTION_UNAVAILABLE": return "The direct Notion API request could not complete. Check the connection and run /context-broker doctor.";
    case "SOURCE_PROTOCOL_UNSUPPORTED": return "Update the source CLI to a build with the direct Notion API doctor contract.";
    case "AUTH_REQUIRED": return "Configure the ntn-skills token with ctl config set-token --stdin or NOTION_API_TOKEN; grant access to the selected Library root and its child tables.";
    case "NOTION_QUEUE_FULL": return "The shared Notion request queue is full. Let the current work finish, then retry this read.";
    case "NOTION_SCHEDULER_UNAVAILABLE": return "The shared Notion request scheduler is unavailable. Check the local scheduler state and run /context-broker doctor.";
    case "ACCESS_DENIED": return "Grant the existing Notion connection read access to the selected Library root and its child tables.";
    case "CONTENT_DISABLED": return "The Skill is disabled (Enabled=false) in Notion. This is not a source connection failure. Enable it before retrying the exact read; catalog metadata may remain cached until refreshed.";
    case "CURRENT_SOURCE_REQUIRED": return "This operation requires a current Source contribution. Migrate its current content if the Source table or binding is missing or historical. For a cross-Skill relative link, use an exact target Skill reference.";
    case "CURRENT_SOURCE_CHANGED": return "The Source revision no longer matches the containing fixed file. Existing selections are unchanged; use a previously issued exact target reference or explicitly inspect current material.";
    case "CURRENT_SOURCE_REFERENCE_AMBIGUOUS": return "This Source path maps to more than one Skill. Select one exact target reference.";
    case "CURRENT_SOURCE_EXTERNAL_REFERENCE": return "This Source path is outside the selected Skill members. It cannot be read as an imported Skill reference.";
    case "CURRENT_SOURCE_REFERENCE_UNAVAILABLE": return "This cross-Skill link needs its current Source contribution map online. The offline policy and existing selections are unchanged.";
    default: return "Check the source configuration and access, then run /context-broker refresh.";
  }
}

export async function diagnoseNotionSource(source: NotionSource, cwd: string): Promise<{ version: string; authenticated: boolean }> {
  const result = await run(source, cwd, ["ctl", "doctor", ...(source.library ? ["--library", source.library] : [])]);
  if (result.transport !== "direct_http" || result.notion_api_version !== "2026-03-11") throw new SourceError("SOURCE_PROTOCOL_UNSUPPORTED", source.id);
  if (result.authentication !== "available") decodeError(source);
  return { version: result.notion_api_version, authenticated: true };
}
async function run(source: NotionSource, cwd: string, args: string[], signal?: AbortSignal, selectedPage?: string, selectedRecord?: string): Promise<Json> {
  if (signal?.aborted) throw new SourceError("SOURCE_CANCELLED", source.id);
  const command = sourceCommand(source);
  const { promise, resolve: resolveResult, reject } = Promise.withResolvers<Json>();
    const grouped = process.platform !== "win32";
    const child = spawn(command[0]!, [...command.slice(1), ...args], { cwd, shell: false, detached: grouped, stdio: ["ignore", "pipe", "pipe"], ...(source.requestTimeoutMs === undefined ? {} : { env: { ...process.env, NTN_SKILLS_REQUEST_TIMEOUT_MS: String(source.requestTimeoutMs) } }) });
    const chunks: Buffer[] = [];
    let bytes = 0;
    let failure: SourceError | undefined;
    let killTimer: NodeJS.Timeout | undefined;
    function kill(sig: "SIGTERM" | "SIGKILL") {
      if (!child.pid) return;
      try { if (grouped) process.kill(-child.pid, sig); else child.kill(sig); }
      catch (error) { if (!object(error) || error.code !== "ESRCH") failure ??= new SourceError("SOURCE_PROCESS_TERMINATION_FAILED", source.id); }
    }
    function stop(code: string) {
      if (failure) return;
      failure = new SourceError(code, source.id);
      kill("SIGTERM");
      killTimer = setTimeout(() => kill("SIGKILL"), 250);
    }
    const abort = () => stop("SOURCE_CANCELLED");
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) abort();
    child.stdout.on("data", (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes > 16 * 1024 * 1024) stop("SOURCE_RESPONSE_TOO_LARGE");
      else chunks.push(chunk);
    });
    // Drain stderr without retaining or exposing credentials, signed URLs or CLI diagnostics.
    child.stderr.resume();
    child.on("error", () => { failure ??= new SourceError("SOURCE_COMMAND_UNAVAILABLE", source.id); });
    child.on("close", (code) => {
      signal?.removeEventListener("abort", abort);
      if (killTimer) { clearTimeout(killTimer); kill("SIGKILL"); }
      if (failure) { reject(failure); return; }
      let value: unknown;
      try { value = JSON.parse(Buffer.concat(chunks).toString("utf8")); }
      catch { reject(new SourceError(code === 0 ? "SOURCE_RESPONSE_INVALID" : "SOURCE_COMMAND_FAILED", source.id, code ?? undefined)); return; }
      if (!object(value)) { reject(new SourceError("SOURCE_RESPONSE_INVALID", source.id, code ?? undefined)); return; }
      if (value.ok === false && object(value.error)) {
        const details = object(value.error.details) ? value.error.details : undefined;
        const missingPage = typeof details?.path === "string" ? /^v1\/pages\/([0-9a-f-]+)$/i.exec(details.path)?.[1] : undefined;
        const preparation = object(details?.preparation) ? details.preparation : undefined;
        const rootOnlyFailure = args[0] === "prepare" && preparation?.status === "failed" && Array.isArray(preparation.required) && preparation.required.length === 0
          && Array.isArray(preparation.nodes) && preparation.nodes.length === 1 && preparation.nodes.every(node => object(node) && node.state === "failed"
            && Array.isArray(node.roles) && node.roles.length === 1 && node.roles[0] === "root");
        if ((args[0] === "read" || rootOnlyFailure) && value.error.code === "NOT_FOUND" && details?.notion_code === "object_not_found" && selectedPage && missingPage?.replaceAll("-", "").toLowerCase() === selectedPage.replaceAll("-", "").toLowerCase()) {
          reject(new ReferenceMiss(source.id, selectedRecord)); return;
        }
        const externalCode = typeof value.error.code === "string" && (CLI_CODES[value.error.code] === true
          || args[0] === "prepare" && /^(?:PREPARE_[A-Z_]+|SHARED_[A-Z_]+)$/.test(value.error.code)) ? value.error.code : "SOURCE_COMMAND_FAILED";
        reject(new SourceError(externalCode, source.id, code ?? undefined, preparationFailureDetails(details))); return;
      }
      if (code !== 0 || value.ok !== true) { reject(new SourceError("SOURCE_COMMAND_FAILED", source.id, code ?? undefined)); return; }
      resolveResult(value);
    });
  return promise;
}

CLI_CODES.LIST_CURSOR_STALE = true;
CLI_CODES.NOTION_READ_ONLY = true;
CLI_CODES.SHARED_OBSERVATION_REQUIRED = true;
for (const code of ["SERVICE_UNAVAILABLE", "SERVICE_PROTOCOL_MISMATCH", "SERVICE_SCOPE_MISMATCH", "LOCAL_ARTIFACT_MISSING", "LOCAL_ARTIFACT_INVALID", "INSTANCE_ID_CONFLICT", "RESERVATION_EXPIRED", "RESERVATION_MISSING", "LIBRARY_CONTEXT_REQUIRED", "LIBRARY_SCOPE_MISMATCH", "LIBRARY_INVALID", "LIBRARY_ROOT_INVALID", "LIBRARY_NOT_FOUND", "LIBRARY_DESCRIPTOR_INVALID", "LIBRARY_BINDING_INVALID", "LIBRARY_SOURCE_UNAVAILABLE", "LIBRARY_SOURCE_AMBIGUOUS", "CURRENT_SOURCE_REQUIRED", "CACHE_REFRESH_REQUIRED", "CACHE_INVALIDATED", "STATE_BUSY", "STATE_UNAVAILABLE", "STATE_RUNTIME_UNSUPPORTED", "STATE_CUTOVER_REQUIRED", "UPSTREAM_GIT_RUNTIME_UNSUPPORTED", "SHARED_ACQUISITION_SCOPE", "SHARED_SOURCE_MISSING", "SHARED_SOURCE_CONFLICT", "SOURCE_MATERIALIZATION_INCOMPLETE", "SHARED_RESOURCE_CONTENT_INVALID"])
  CLI_CODES[code] = true;

async function catalogPolicy(source: NotionSource, refresh?: boolean) {
  return refresh ? { refresh: true } : source.discovery?.offline ? { offline: true }
    : source.discovery?.maxAge === undefined ? {} : { maxAge: await parseNotionSdkDuration(source.discovery.maxAge) };
}

async function discoverNotionDirectory(source: NotionSource, cwd: string, options: Options, observed?: Json): Promise<{ catalog: Json; directory: NotionDirectory }> {
  const result = observed ?? await (async () => {
    let value: unknown;
    try {
      const policy = await catalogPolicy(source, options.refresh);
      value = await listNotionCatalogSdk({ ...sdkOptions(source, cwd, options.signal), ...policy });
    } catch (error) { throw sdkFailure(error, source, "list", options.signal); }
    if (options.signal?.aborted) throw new SourceError("SOURCE_CANCELLED", source.id);
    if (!object(value)) return decodeError(source);
    return value;
  })();
  const scope = text(result.scope, source);
  if (!HASH.test(scope) || "skills" in result || !Array.isArray(result.records) || !Array.isArray(result.databases) || result.count !== result.records.length || typeof result.fetched_at !== "number" || !Number.isSafeInteger(result.fetched_at) || result.fetched_at < 0) decodeError(source);
  const observedFreshness = freshness(result.freshness, source);
  const databases = result.databases.map((value) => {
    if (!object(value) || typeof value.database_id !== "string" || !UUID.test(value.database_id) || typeof value.title !== "string" || typeof value.alias !== "string" || (value.role !== undefined && value.role !== "content") || !Array.isArray(value.data_source_ids) || !value.data_source_ids.every((id) => typeof id === "string" && UUID.test(id))) decodeError(source);
    return { id: value.database_id, alias: value.alias, role: value.role ?? "content", sources: value.data_source_ids as string[] };
  });
  const coverage = result.coverage;
  if (!object(coverage) || !["search_and_registered", "explicit_library", "explicit_view"].includes(String(coverage.method)) || typeof coverage.exhaustive !== "boolean" || typeof coverage.search_index_limited !== "boolean" || !Array.isArray(coverage.queried_data_sources) || !coverage.queried_data_sources.every((id) => typeof id === "string" && UUID.test(id)) || !Array.isArray(coverage.failed_sources)) decodeError(source);
  for (const failed of coverage.failed_sources) if (!object(failed) || typeof failed.id !== "string" || typeof failed.code !== "string") decodeError(source);
  if (coverage.failed_sources.length && coverage.exhaustive) decodeError(source);
  const failures: SourceFailure[] = coverage.failed_sources.length ? [{ sourceId: source.id, namespace: source.namespace ?? source.id, type: "notion", code: "CATALOG_INCOMPLETE", blocking: false, message: `${coverage.failed_sources.length} records or sources could not be discovered; exact returned records remain available.` }] : [];
  const libraryId = typeof result.library_id === "string" ? notionPageId(result.library_id) : undefined;
  if (!libraryId || result.library_id !== libraryId || source.library !== undefined && notionPageId(source.library) !== libraryId) decodeError(source);
  if (result.profile !== undefined || result.capability_directory === true || result.view !== undefined || coverage.method === "explicit_view") decodeError(source);
  const skills = result.records.map((value) => contentRecord(value, source));
  const seen = new Set<string>();
  const sharedPages = new Set<string>();
  const counts = new Map<string, number>();
  for (const item of skills) {
    const page = createHash("sha256").update(item.id).digest("hex");
    const locator = item.locator;
    if (sharedPages.has(locator.page_id)) decodeError(source);
    sharedPages.add(locator.page_id);
    if (locator.library_id !== libraryId) decodeError(source);
    if (seen.has(page) || !coverage.queried_data_sources.includes(locator.data_source_id) || !databases.some(database => database.id === locator.database_id && database.sources.includes(locator.data_source_id))) decodeError(source);
    seen.add(page);
    counts.set(item.alias, (counts.get(item.alias) ?? 0) + 1);
  }
  const records: SkillRecord[] = [];
  for (const item of skills) {
    if (item.enabled === false) continue;
    const namespace = source.namespace ?? source.id;
    const selector = item.locator.page_id;
    const name = `${item.alias}${counts.get(item.alias)! > 1 || !coverage.exhaustive ? `@${selector.replaceAll("-", "")}` : ""}`;
    const token = `${namespace}/${name}`;
    records.push({ ...item, source: "notion", aliases: [], autoloadEnabled: item.kind !== "prompt", normalizedName: item.alias, normalizedAliases: [], normalizedDescription: normalizeKey(item.description), path: item.ref, sourceId: source.id, token, selectionToken: `${name}@${namespace}`, sourceScope: scope, freshness: observedFreshness,
      currentObservation: currentEvidence(observedFreshness, result.source), coverage });
  }
  if (options.signal?.aborted) throw new SourceError("SOURCE_CANCELLED", source.id);
  const directory = attachList(records, source, observedFreshness, coverage.exhaustive);
  directory.list.scope = scope;
  return { catalog: result, directory: Object.assign(directory, { failures }) };
}

export async function discoverNotionSource(source: NotionSource, cwd: string, options: Options = {}): Promise<NotionDirectory> {
  return (await discoverNotionDirectory(source, cwd, options)).directory;
}

/** Qualify exact logical or physical inputs before preparation. Names are discovery only. */
export async function resolveNotionReferenceInSource(input: string, source: NotionSource, cwd: string, options: Pick<Options, "signal" | "refresh">): Promise<{ record: SkillRecord; ref: string }> {
  if (options.signal?.aborted) throw new SourceError("SOURCE_CANCELLED", source.id);
  const requested = parseNotionReference(input);
  if (!notionPageId(requested.selector) && !hasExactNativeOwner(requested) && !source.library)
    throw new SourceError("LIBRARY_CONTEXT_REQUIRED", source.id);
  if (!requested.snapshot) {
    const { catalog, directory } = await discoverNotionDirectory(source, cwd, options);
    const selectedReference = (resolved: unknown) => {
      if (!object(resolved) || resolved.scope !== catalog.scope || typeof resolved.ref !== "string") decodeError(source);
      const record = contentRecord(resolved.record, source), selected = directory.find(item => item.id === record.id);
      const raw = Array.isArray(catalog.records) ? catalog.records.find(item => object(item) && item.id === record.id) : undefined;
      const canonical = parseNativeReference(resolved.ref);
      if (!selected || !isDeepStrictEqual(record, raw) || canonical.selector !== parseNativeReference(record.ref).selector
        || canonical.snapshot !== undefined || canonical.path !== (requested.path || record.entrypoint)
        || !notionPageId(requested.selector) && bindNativeReference(requested, record.locator.library_id).selector !== record.id) throw new SourceError("SOURCE_IDENTITY_MISMATCH", source.id);
      return { record: selected, ref: resolved.ref };
    };
    const physicalPage = notionPageId(requested.selector);
    if (physicalPage !== undefined) {
      // An exact physical address does not assert name uniqueness. Use only the
      // owner observed in this authorized catalog, including its enabled state.
      const records = Array.isArray(catalog.records) ? catalog.records.map(value => contentRecord(value, source)) : decodeError(source);
      const matches = records.filter(record => notionPageId(record.locator.page_id) === physicalPage);
      if (matches.length > 1) decodeError(source);
      const record = matches[0];
      if (!record) {
        if (!object(catalog.coverage) || catalog.coverage.exhaustive !== true) throw new SourceError("CATALOG_INCOMPLETE", source.id);
        throw new SourceError("SKILL_NOT_FOUND", source.id);
      }
      if (record.enabled === false) throw new SourceError("CONTENT_DISABLED", source.id);
      const ref = nativeFileRef(record.id, requested.path || record.entrypoint);
      return selectedReference({ record, scope: catalog.scope, ref });
    }
    let resolved: unknown;
    try { resolved = await resolveNotionCatalogReferenceSdk(input, catalog); }
    catch (error) {
      const failure = sdkFailure(error, source, "list", options.signal);
      if (!(failure instanceof SourceError) || failure.code !== "SKILL_AMBIGUOUS") throw failure;
      const details = object(error) && object(error.details) ? error.details : undefined;
      if (!details || details.selector !== requested.selector || !Array.isArray(details.candidates) || details.candidates.length < 2
        || !Array.isArray(details.exact_selectors) || details.exact_selectors.length !== details.candidates.length) decodeError(source);
      const selectors = details.exact_selectors, seen = new Set<string>();
      const candidates = details.candidates.map(value => {
        const record = contentRecord(value, source);
        if (seen.has(record.id) || selectors.filter(item => object(item) && item.id === record.id && item.ref === record.ref).length !== 1) decodeError(source);
        seen.add(record.id);
        const ref = nativeFileRef(record.id, requested.path || record.entrypoint);
        return selectedReference({ record, scope: catalog.scope, ref });
      });
      throw new SourceReferenceAmbiguity(source.id, candidates);
    }
    if (options.signal?.aborted) throw new SourceError("SOURCE_CANCELLED", source.id);
    return selectedReference(resolved);
  }
  let value: unknown;
  try {
    value = await listNotionFilesSdk(input, { ...sdkOptions(source, cwd, options.signal), ...(source.activation?.offline ? { offline: true } : {}) });
  } catch (error) { if (error instanceof SourceError) throw error; throw sdkFailure(error, source, "read", options.signal); }
  if (options.signal?.aborted) throw new SourceError("SOURCE_CANCELLED", source.id);
  if (!object(value) || !Array.isArray(value.files) || value.snapshot_id !== requested.snapshot || !HASH.test(String(value.scope))
    || typeof value.version_id !== "string" || !value.version_id) decodeError(source);
  const record = contentRecord(value.record, source), owner = parseNativeReference(record.ref), main = parseNativeReference(text(value.ref, source));
  const physical = notionPageId(requested.selector);
  if (physical === undefined ? bindNativeReference(requested, record.locator.library_id).selector !== record.id
    : physical !== notionPageId(record.locator.page_id)) throw new SourceError("SNAPSHOT_CONFLICT", source.id);
  if (record.enabled === false) throw new SourceError("CONTENT_DISABLED", source.id);
  if (value.entrypoint !== record.entrypoint || main.selector !== owner.selector || main.path !== record.entrypoint || main.snapshot !== requested.snapshot
    || freshness(value.freshness, source).policy !== "pinned") decodeError(source);
  if (source.library !== undefined && notionPageId(source.library) !== record.locator.library_id)
    throw new SourceError("SOURCE_IDENTITY_MISMATCH", source.id);
  const selectedPath = requested.path || record.entrypoint, matches = value.files.filter(file => object(file) && file.path === selectedPath);
  const file = matches[0];
  if (matches.length !== 1 || !object(file) || typeof file.ref !== "string" || !Number.isSafeInteger(file.bytes) || Number(file.bytes) < 0)
    throw new SourceError("FILE_NOT_FOUND", source.id);
  const canonical = parseNativeReference(file.ref);
  if (canonical.selector !== owner.selector || canonical.snapshot !== requested.snapshot || canonical.path !== selectedPath) throw new SourceError("SOURCE_IDENTITY_MISMATCH", source.id);
  return { ref: file.ref, record: { ...record, source: "notion", sourceId: source.id, sourceScope: String(value.scope),
    path: record.ref, snapshotId: requested.snapshot, versionId: value.version_id, defaultDiscovery: false,
    aliases: [], normalizedAliases: [], normalizedName: record.alias, normalizedDescription: normalizeKey(record.description),
    autoloadEnabled: record.kind !== "prompt", token: `${source.namespace ?? source.id}/${record.alias}`, selectionToken: `${record.alias}@${source.namespace ?? source.id}` } };
}

/** Each configured source is an independent authority, even for the same logical ID. */
export async function resolveNotionReference(input: string, sources: readonly NotionSource[], cwd: string, options: Pick<Options, "signal" | "refresh"> = {}): Promise<{ record: SkillRecord; ref: string }> {
  const matches: Array<{ record: SkillRecord; ref: string }> = [];
  const parsed = parseNotionReference(input), fixed = parsed.snapshot !== undefined;
  const library = hasExactNativeOwner(parsed) ? nativeReferenceLibrary(parsed) : undefined;
  const routed = library === undefined ? sources : sources.filter(source => source.library === undefined || notionPageId(source.library) === library);
  if (library !== undefined && !routed.length) throw new SourceError("LIBRARY_SOURCE_UNAVAILABLE", "notion");
  if (!notionPageId(parsed.selector) && !hasExactNativeOwner(parsed) && sources.length !== 1)
    throw new SourceError("LIBRARY_CONTEXT_REQUIRED", "notion");
  let missingSnapshot: SourceError | undefined;
  for (const source of routed) {
    if (options.signal?.aborted) throw new SourceError("SOURCE_CANCELLED", source.id);
    try { matches.push(await resolveNotionReferenceInSource(input, source, cwd, options)); }
    catch (error) {
      // Only complete, authorized absence can be ignored. A partial or failed
      // source cannot be hidden by a match in another configured scope. A
      // descriptor-proven explicit Library mismatch is a separate routing result.
      if (!(error instanceof SourceError)) throw error;
      if (error instanceof SourceReferenceAmbiguity) matches.push(...error.candidates);
      else if (hasExactNativeOwner(parsed) && error.code === "LIBRARY_SCOPE_MISMATCH") continue;
      else if (fixed && error.code === "SNAPSHOT_MISSING") missingSnapshot ??= error;
      else if (!fixed && error.code === "SKILL_NOT_FOUND") continue;
      else throw error;
    }
  }
  if (options.signal?.aborted) throw new SourceError("SOURCE_CANCELLED", "notion");
  if (!matches.length && missingSnapshot) throw missingSnapshot;
  if (matches.length > 1) throw new SourceReferenceAmbiguity("notion", matches);
  if (!matches.length) throw new SourceError("SKILL_NOT_FOUND", "notion");
  return matches[0]!;
}

function attachList(records: SkillRecord[], source: NotionSource, value: Json, exhaustive: boolean): SkillRecord[] & { list: NotionListObservation } {
  const policy = String(value.policy) as NotionListObservation["policy"];
  const list: NotionListObservation = policy === "pinned"
    ? { sourceId: source.id, policy, exhaustive }
    : { sourceId: source.id, policy, exhaustive, validatedAt: String(value.validated_at), ageMs: Number(value.age_ms), maxAgeMs: Number(value.max_age_ms), stale: value.stale === true };
  Object.defineProperty(records, "list", { value: list });
  return records as SkillRecord[] & { list: NotionListObservation };
}

function portablePath(value: unknown, source: NotionSource): string {
  const path = text(value, source);
  if (isAbsolute(path) || path.includes("\\") || path.split("/").some((part) => !part || part === "." || part === "..") || /^[A-Za-z]:/.test(path)) decodeError(source);
  return path;
}
function nativeBindings(value: unknown, source: NotionSource): readonly NativeFileBinding[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) decodeError(source);
  const ids = new Set<string>(), pages = new Set<string>(), paths = new Set<string>();
  return value.map(item => {
    if (!object(item) || typeof item.file_id !== "string" || !item.file_id
      || item.file_id.trim() !== item.file_id || item.file_id.length > 256 || /[\p{Cc}\p{Cf}\p{Cs}]/u.test(item.file_id)
      || typeof item.page_id !== "string" || !UUID.test(item.page_id)) decodeError(source);
    const path = portablePath(item.path, source);
    if (ids.has(item.file_id) || pages.has(item.page_id) || paths.has(path)) decodeError(source);
    ids.add(item.file_id); pages.add(item.page_id); paths.add(path);
    return { file_id: item.file_id, page_id: item.page_id, path };
  });
}
/** Source-relative identity is owned by Core. Do not read a target before the
 * host has applied that target's independent fixed session selection. */
export async function resolveNotionRelativeReference(record: SkillRecord, from: string, path: string, source: NotionSource, cwd: string, signal?: AbortSignal, policy?: ConsumptionPolicy): Promise<string> {
  if (record.sourceId !== source.id || !record.sourceScope || record.locator?.type !== "shared_skill")
    throw new SourceError("SOURCE_IDENTITY_MISMATCH", source.id);
  const base = parseNativeReference(from);
  if (base.selector !== record.id || !base.snapshot || !base.path) throw new SourceError("SOURCE_REFERENCE_INVALID", source.id);
  let value: unknown;
  try { value = await resolveNotionReferenceSdk(path, { ...sdkOptions(source, cwd, signal), from, ...(source.activation?.offline || record.entryManifest?.local_files_ready ? { offline: true } : {}) }); }
  catch (error) { throw sdkFailure(error, source, "read", signal, record); }
  if (signal?.aborted) throw new SourceError("SOURCE_CANCELLED", source.id);
  if (!object(value) || value.version !== 1 || value.from !== from || typeof value.ref !== "string") decodeError(source);
  policy?.observeEffects?.(consumptionEffects(value.effects));
  const target = parseNativeReference(value.ref);
  const authored = path.startsWith("skill://") ? bindNativeReference(parseNativeReference(path), record.locator.library_id) : undefined;
  if (!hasExactNativeOwner(target)
    || !path.startsWith("skill://") && nativeReferenceLibrary(target) !== record.locator.library_id
    || authored !== undefined && (authored.selector !== target.selector || authored.path && authored.path !== target.path
      || authored.snapshot !== undefined && authored.snapshot !== target.snapshot)
    || target.selector === base.selector && target.snapshot !== base.snapshot)
    throw new SourceError("SOURCE_IDENTITY_MISMATCH", source.id);
  return value.ref;
}

/** A direct load shares the same SDK preparation and complete resource directory. */
export async function loadNotionSkill(record: SkillRecord, source: NotionSource, cwd: string, options: Options = {}): Promise<SkillRecord> {
  if (record.sourceId !== source.id || !record.id || !record.ref || !record.locator || record.locator.type === "local" || !record.sourceScope || !HASH.test(record.sourceScope)) throw new SourceError("SOURCE_IDENTITY_MISMATCH", source.id);
  const selected = contentRecord({ id: record.id, kind: record.kind, locator: record.locator, name: record.name, alias: record.alias, description: record.description, default_context: record.default_context, ...(record.enabled === undefined ? {} : { enabled: record.enabled }), entrypoint: record.entrypoint, ref: record.ref }, source);
  if (selected.enabled === false) throw new SourceError("CONTENT_DISABLED", source.id);
  if (options.snapshotId !== undefined && !SNAPSHOT.test(options.snapshotId)) throw new SourceError("SOURCE_REFERENCE_INVALID", source.id);
  const graph = await prepareNotionSkills([record], source, cwd, {
    purpose: "inspect", signal: options.signal, refresh: options.refresh,
    ...(options.snapshotId === undefined ? {} : { rootPins: new Map([[record.id, options.snapshotId]]) }),
    readOnly: true, observeEffects: options.observeEffects,
  });
  const loaded = graph.records.find(item => item.id === record.id);
  if (!loaded) throw new SourceError("SOURCE_PREPARATION_INVALID", source.id);
  return loaded;
}

type GraphRequest = ConsumptionPolicy & {
  purpose: PreparationPurpose; sessionBindings?: readonly PreparationBinding[]; signal?: AbortSignal; rootPins?: ReadonlyMap<string, string>; refresh?: boolean;
};
type PreparedNode = ReturnType<typeof decodePreparedGraph>["nodes"][number];
/** consume already proves complete source bytes and File bindings; no second CLI read is needed. */
async function loadConsumedEntry(metadata: SkillRecord, node: PreparedNode, entry: Json, source: NotionSource, cwd: string, signal?: AbortSignal): Promise<SkillRecord> {
  if (!object(entry.manifest) || !object(entry.source_body)) throw new SourceError("SOURCE_PREPARATION_INVALID", source.id);
  const manifest = entry.manifest, body = entry.source_body;
  const current = contentRecord(manifest.record, source);
  const fileBindings = nativeBindings(manifest.file_bindings, source);
  const mainBinding = fileBindings?.find(binding => binding.path === current.entrypoint);
  if (entry.id !== node.id || manifest.complete !== true || !isDeepStrictEqual(current, node.record) || current.enabled === false
    || manifest.scope !== node.binding.scope || manifest.snapshot_id !== node.binding.snapshot_id || manifest.version_id !== node.binding.version_id
    || manifest.entrypoint !== current.entrypoint || body.ref !== node.binding.ref || body.path !== current.entrypoint || body.sha256 !== node.body_sha256
    || body.bytes !== node.bytes || body.has_more !== false || !object(body.range) || body.range.start !== 1
    || body.range.end !== body.range.total_lines || !Number.isSafeInteger(body.range.total_lines) || Number(body.range.total_lines) < 1
    || mainBinding && (current.locator.type !== "shared_skill" || mainBinding.page_id !== current.locator.page_id)
) throw new SourceError("SOURCE_PREPARATION_INVALID", source.id);
  const record: SkillRecord = { ...metadata, ...current, path: node.path, body: node.content,
    snapshotId: node.binding.snapshot_id, versionId: node.binding.version_id, freshness: node.freshness ?? { policy: "pinned" },
    currentObservation: currentEvidence(node.freshness, node.source),
    preparationBinding: node.binding, preparationDirectory: { files: node.files, required: node.required, candidates: node.candidates, references: node.references },
    ...(fileBindings === undefined ? {} : { fileBindings }),
  };
  return adoptInstalledEntry(record, entry.local, node.files, signal);
}

function fixedOwnerBinding(record: ContentRecord, scope: string, snapshot: string, version: string, mainHash: string, bindings: readonly NativeFileBinding[] | undefined): PreparationBinding {
  nativeFileBinding({ fileBindings: bindings }, record.entrypoint);
  return { record, scope, snapshot_id: snapshot, version_id: version, body_sha256: mainHash,
    ref: nativeFileRef(record.id, record.entrypoint, snapshot) };
}

function fixedFilesAreLocal(record: SkillRecord, refs: readonly string[], source: NotionSource): boolean {
  if (source.activation?.offline) return true;
  if (!record.local) return false;
  return refs.every(value => {
    const ref = parseNativeReference(value);
    return ref.snapshot === record.local!.artifact_id && existsSync(join(record.local!.directory, portablePath(ref.path, source)));
  });
}

/** A single scalar SDK operation materializes the exact resource for native read.
 * The selected manifest entry uses SDK preparation after owner resolution. */
export async function readFixedNotionResource(record: SkillRecord, fixedRef: string, source: NotionSource, cwd: string, signal?: AbortSignal, policy?: ConsumptionPolicy): Promise<FixedResourceRead | undefined> {
  if (signal?.aborted) throw new SourceError("SOURCE_CANCELLED", source.id);
  if (record.source !== "notion" || record.sourceId !== source.id || !record.id || !record.ref || !record.sourceScope || !HASH.test(record.sourceScope))
    throw new SourceError("SOURCE_IDENTITY_MISMATCH", source.id);
  const requested = parseNativeReference(fixedRef);
  if (!requested.path || !requested.snapshot || requested.selector !== parseNativeReference(record.ref).selector)
    throw new SourceError("SOURCE_REFERENCE_INVALID", source.id);
  if (signal?.aborted) throw new SourceError("SOURCE_CANCELLED", source.id);
  let value: unknown;
  try { value = await readNotionSdk(fixedRef, { ...sdkOptions(source, cwd, signal), local: true, consumer: notionConsumer(sdkOptions(source, cwd, signal), record.sourceScope), ...(fixedFilesAreLocal(record, [fixedRef], source) ? { offline: true } : {}) }); }
  catch (error) { throw sdkFailure(error, source, "read", signal, record); }
  const lease = object(value) && value.local_reservation !== undefined ? localReservationLease(value.local_reservation, sdkOptions(source, cwd)) : undefined;
  try {
  policy?.observeEffects?.(consumptionEffects(object(value) ? value.effects : undefined));
  if (signal?.aborted) throw new SourceError("SOURCE_CANCELLED", source.id);
  if (!object(value) || typeof value.sha256 !== "string" || !HASH.test(value.sha256)
    || typeof value.entrypoint_sha256 !== "string" || !HASH.test(value.entrypoint_sha256)
    || typeof value.version_id !== "string" || !value.version_id || typeof value.path !== "string" || typeof value.ref !== "string"
    || !Number.isSafeInteger(value.bytes) || Number(value.bytes) < 0) decodeError(source);
  const current = contentRecord(value.record, source), canonicalOwner = parseNativeReference(current.ref);
  const bindings = nativeBindings(value.file_bindings, source), ref = parseNativeReference(value.ref);
  const bound = bindings?.find(file => file.path === value.path), snapshotId = requested.snapshot;
  if (value.scope !== record.sourceScope || current.id !== record.id || current.kind !== record.kind || !isDeepStrictEqual(current.locator, record.locator)
    || value.snapshot_id !== snapshotId || value.entrypoint !== current.entrypoint || canonicalOwner.selector !== requested.selector
    || ref.selector !== canonicalOwner.selector || ref.snapshot !== snapshotId || ref.path !== value.path || requested.path !== ref.path)
    throw new SourceError("SOURCE_IDENTITY_MISMATCH", source.id);
  if (freshness(value.freshness, source).policy !== "pinned"
    || value.materialization !== undefined && (!object(value.materialization) || value.materialization.manifest_complete !== true))
    throw new SourceError("SOURCE_PREPARATION_INVALID", source.id);
  if (value.path === current.entrypoint) {
    if (value.sha256 !== value.entrypoint_sha256) decodeError(source);
    return undefined;
  }
  const file: ResourceReadFileIdentity = { requested_ref: fixedRef, ref: value.ref, path: value.path, bytes: Number(value.bytes), sha256: value.sha256,
    ...(bound === undefined ? {} : { file_id: bound.file_id }) };
  const local = localArtifact(value.local, current.entrypoint);
  if (local.artifact_id !== snapshotId) throw new SourceError("SOURCE_IDENTITY_MISMATCH", source.id);
  const output = join(local.directory, portablePath(file.path, source));
  await verifyInstalledFile(output, file, signal);
  signal?.throwIfAborted();
  await lease?.commit();
  const materialized = { ...file, output };
  return { selection: { scope: record.sourceScope, owner: current.id, snapshot_id: snapshotId, version_id: value.version_id },
    ownerBinding: fixedOwnerBinding(current, record.sourceScope, snapshotId, value.version_id, value.entrypoint_sha256, bindings),
    entrypoint: current.entrypoint, file: materialized };
  } finally { await lease?.release(); }
}

export async function loadNotionResource(record: SkillRecord, path: string, source: NotionSource, cwd: string, signal?: AbortSignal, policy?: ConsumptionPolicy): Promise<string> {
  if (record.sourceId !== source.id || !record.entryManifest || !record.snapshotId || !record.sourceScope || !record.preparationBinding)
    throw new SourceError("SOURCE_IDENTITY_MISMATCH", source.id);
  const file = record.entryManifest.files.find(file => file.path === path);
  if (!file) throw new SourceError("FILE_NOT_FOUND", source.id);
  const output = join(record.entryManifest.root, portablePath(path, source));
  // Installed Default resources are already complete. Ordinary reads remain
  // offline, including when no consumption service is running.
  if (record.entryManifest.local_files_ready || record.entryManifest.materialized_paths.includes(path)) {
    await verifyInstalledFile(output, file, signal);
    return output;
  }
  const resource = await readFixedNotionResource(record, file.ref, source, cwd, signal, policy);
  if (!resource || resource.file.output !== output || resource.file.bytes !== file.bytes || resource.file.sha256 !== file.sha256)
    throw new SourceError("SOURCE_PREPARATION_INVALID", source.id);
  const paths = [...new Set([...record.entryManifest.materialized_paths, path])];
  record.entryManifest = { ...record.entryManifest, materialized_paths: paths,
    local_files_ready: record.entryManifest.files.every(file => paths.includes(file.path)) };
  return output;
}

/** One SDK operation verifies the owner manifest and reads only the selected
 * resources. This path never prepares, opens or publishes the main Skill body. */
export async function readNotionResources(record: SkillRecord, refs: readonly string[], budget: ResourceReadBudget, source: NotionSource, cwd: string, signal?: AbortSignal, policy?: ConsumptionPolicy): Promise<ResourceReadBatch> {
  if (record.source !== "notion" || record.sourceId !== source.id || !record.id || !record.ref || !record.sourceScope) throw new SourceError("SOURCE_IDENTITY_MISMATCH", source.id);
  if (signal?.aborted) throw new SourceError("SOURCE_CANCELLED", source.id);
  const request = { version: 2, refs: [...refs], budget };
  let value: unknown;
  try { value = await readNotionResourcesSdk(request, { ...sdkOptions(source, cwd, signal), consumer: notionConsumer(sdkOptions(source, cwd, signal), record.sourceScope), ...(fixedFilesAreLocal(record, refs, source) ? { offline: true } : {}) }); }
  catch (error) { throw sdkFailure(error, source, "read", signal, record); }
  const lease = object(value) && value.local_reservation !== undefined ? localReservationLease(value.local_reservation, sdkOptions(source, cwd)) : undefined;
  try {
  const effects = consumptionEffects(object(value) ? value.effects : undefined);
  policy?.observeEffects?.(effects);
  if (signal?.aborted || object(value) && value.status === "cancelled") throw new SourceError("SOURCE_CANCELLED", source.id, undefined, { effects });
  if (object(value) && value.status === "failed") throw sdkFailure(object(value.error) ? { ...value.error,
    details: { ...(object(value.error.details) ? value.error.details : {}), effects } } : value.error, source, "read", signal, record);
  if (!object(value) || value.version !== 2 || value.status !== "ready" || !object(value.manifest) || !object(value.selection)
    || !Array.isArray(value.files) || value.files.length !== refs.length || !object(value.budget)
    || !isDeepStrictEqual(value.budget, budget) || typeof value.manifest_sha256 !== "string" || !HASH.test(value.manifest_sha256)) decodeError(source);
  const manifest = value.manifest, selection = value.selection, current = contentRecord(manifest.record, source);
  if (manifest.complete !== true || manifest.scope !== record.sourceScope || current.id !== record.id || current.kind !== record.kind
    || !isDeepStrictEqual(current.locator, record.locator) || manifest.entrypoint !== current.entrypoint
    || typeof manifest.snapshot_id !== "string" || !SNAPSHOT.test(manifest.snapshot_id) || typeof manifest.version_id !== "string" || !manifest.version_id
    || selection.scope !== manifest.scope || selection.owner !== current.id || selection.snapshot_id !== manifest.snapshot_id || selection.version_id !== manifest.version_id
    || !Array.isArray(manifest.files)) throw new SourceError("SOURCE_IDENTITY_MISMATCH", source.id);
  const manifestFiles = manifest.files;
  const bindings = nativeBindings(manifest.file_bindings, source), main = manifestFiles.find(file => object(file) && file.path === current.entrypoint);
  if (!object(main) || typeof main.sha256 !== "string" || !HASH.test(main.sha256)) decodeError(source);
  const canonicalOwner = parseNativeReference(current.ref), snapshotId = manifest.snapshot_id;
  const ownerBinding = fixedOwnerBinding(current, record.sourceScope, snapshotId, manifest.version_id, main.sha256, bindings);
  const seen = new Set<string>();
  const selected: ResourceReadWireFile[] = value.files.map((raw, index) => {
    if (!object(raw) || raw.requested_ref !== refs[index] || typeof raw.ref !== "string" || typeof raw.path !== "string"
      || typeof raw.content !== "string" || !["utf8", "base64"].includes(String(raw.encoding))
      || !Number.isSafeInteger(raw.bytes) || Number(raw.bytes) < 0 || typeof raw.sha256 !== "string" || !HASH.test(raw.sha256)) return decodeError(source);
    const ref = parseNativeReference(raw.ref), requested = parseNativeReference(refs[index]!);
    const bound = bindings?.find(file => file.path === raw.path);
    const declared = manifestFiles.find(file => object(file) && file.path === raw.path);
    if (ref.selector !== canonicalOwner.selector || requested.selector !== canonicalOwner.selector || ref.snapshot !== snapshotId || requested.snapshot !== snapshotId
      || ref.path !== raw.path || raw.file_id !== bound?.file_id || raw.path === current.entrypoint
      || requested.path !== ref.path
      || !object(declared) || declared.bytes !== raw.bytes || declared.sha256 !== raw.sha256) throw new SourceError("SOURCE_IDENTITY_MISMATCH", source.id);
    const key = bound === undefined ? "path:" + ref.path : "file:" + bound.file_id;
    if (seen.has(key)) throw new SourceError("RESOURCE_SELECTION_CONFLICT", source.id);
    seen.add(key);
    return { requested_ref: refs[index]!, ref: raw.ref, path: raw.path, bytes: Number(raw.bytes), sha256: raw.sha256,
      ...(bound === undefined ? {} : { file_id: bound.file_id }), encoding: raw.encoding as "utf8" | "base64", content: raw.content };
  });
  const local = localArtifact(value.local, current.entrypoint);
  if (local.artifact_id !== snapshotId) throw new SourceError("SOURCE_IDENTITY_MISMATCH", source.id);
  const files = await Promise.all(selected.map(async file => {
    const output = join(local.directory, portablePath(file.path, source));
    await verifyInstalledFile(output, file, signal);
    return file.encoding === "base64" ? { ...file, encoding: "base64" as const, output } : { ...file, encoding: "utf8" as const };
  }));
  signal?.throwIfAborted();
  await lease?.commit();
  if (signal?.aborted) throw new SourceError("SOURCE_CANCELLED", source.id);
  return { selection: { scope: record.sourceScope, owner: current.id, snapshot_id: snapshotId, version_id: manifest.version_id },
    ownerBinding, manifest, manifest_sha256: value.manifest_sha256, files, budget: { ...budget }, machine: value, effects };
  } finally { await lease?.release(); }
}
async function requestPreparedGraph(records: readonly SkillRecord[], source: NotionSource, cwd: string, input: GraphRequest) {
  if (!records.length || records.some(record => record.sourceId !== source.id || !record.id || !record.ref || !record.sourceScope)) throw new SourceError("SOURCE_IDENTITY_MISMATCH", source.id);
  const targets = records.map(record => input.rootPins?.has(record.id!) ? withNativeSnapshot(record.ref!, input.rootPins.get(record.id!)!) : input.refresh ? record.id! : record.ref!);
  if (input.signal?.aborted) throw new SourceError("SOURCE_CANCELLED", source.id);
  const request = { version: 2, targets, purpose: input.purpose, freshness: !input.refresh && records.every(record => input.rootPins?.has(record.id!)) ? { policy: "offline" } : await sdkFreshness(source, input.refresh),
    ...(input.sessionBindings?.length ? { sessionBindings: input.sessionBindings } : {}),
    ...(source.preparation ? { budget: source.preparation } : {}) };
  let response: unknown;
  const runtime = { ...sdkOptions(source, cwd, input.signal), consumer: notionConsumer(sdkOptions(source, cwd, input.signal), records[0]!.sourceScope!) };
  const local = !input.refresh && records.every(record => record.local
    && (!input.rootPins?.has(record.id!) || input.rootPins.get(record.id!) === record.local.artifact_id));
  // Existing session bindings are already accepted references. Reacquire their
  // protection before an offline restore; these pins are not a new activation.
  const historical = [...new Set([...(input.rootPins?.values() ?? []), ...(input.sessionBindings ?? []).filter(binding => binding.scope === records[0]!.sourceScope).map(binding => binding.snapshot_id)])];
  if (historical.length) {
    const retained = await reserveNotionArtifactsSdk(runtime, records[0]!.sourceScope!, historical);
    try { input.signal?.throwIfAborted(); await retained.commit(); } finally { await retained.release(); }
  }
  try { response = local
    ? await consumeNotionInstalledSdk({ library: source.library, artifact_ids: records.map(record => record.local!.artifact_id),
      requires: [...new Set(records.flatMap(record => record.localRequires?.map(item => item.artifact_id) ?? []))], purpose: input.purpose,
      sessionBindings: input.sessionBindings }, runtime)
    : await consumeNotionSdk(request, runtime); }
  catch (error) { throw sdkFailure(error, source, "prepare", input.signal, records.length === 1 ? records[0] : undefined); }
  const lease = object(response) && response.local_reservation !== undefined ? localReservationLease(response.local_reservation, runtime) : undefined;
  try {
  const effects = consumptionEffects(object(response) ? response.effects : undefined);
  input.observeEffects?.(effects);
  if (input.signal?.aborted || object(response) && response.status === "cancelled") throw new SourceError("SOURCE_CANCELLED", source.id, undefined, { effects });
  if (object(response) && response.status === "failed") throw sdkFailure(object(response.error) ? { ...response.error,
    details: { ...(object(response.error.details) ? response.error.details : {}), effects } } : response.error, source, "prepare", input.signal, records.length === 1 ? records[0] : undefined);
  if (!object(response) || response.version !== 2 || response.status !== "ready" || !object(response.preparation) || !Array.isArray(response.entries)) throw new SourceError("SOURCE_PREPARATION_INVALID", source.id);
  let ready: ReturnType<typeof decodePreparedGraph>;
  try { ready = decodePreparedGraph({ ...response.preparation, ok: true, effects }, { purpose: input.purpose, roots: records }, value => contentRecord(value, source)); }
  catch (error) { if (error instanceof SourceError) throw error; throw new SourceError("SOURCE_PREPARATION_INVALID", source.id); }
  const entries = new Map<string, Json>();
  for (const entry of response.entries) {
    if (!object(entry) || typeof entry.id !== "string" || entries.has(entry.id)) throw new SourceError("SOURCE_PREPARATION_INVALID", source.id);
    entries.set(entry.id, entry);
  }
  if (entries.size !== ready.nodes.length || ready.nodes.some(node => !entries.has(node.id))) throw new SourceError("SOURCE_PREPARATION_INVALID", source.id);
  return { ready, entries, lease };
  } catch (error) { await lease?.release(); throw error; }
}

/** One SDK result owns preparation, source bodies and the complete file directory. */
export async function prepareNotionSkills(records: readonly SkillRecord[], source: NotionSource, cwd: string, input: GraphRequest): Promise<PreparedHostGraph> {
  const { ready, entries, lease } = await requestPreparedGraph(records, source, cwd, input);
  try {
  const prepared: SkillRecord[] = [];
  for (const node of ready.nodes) {
    if (input.signal?.aborted) throw new SourceError("SOURCE_CANCELLED", source.id);
    const selected = records.find(record => record.id === node.id);
    const metadata: SkillRecord = {
      ...node.record, source: "notion", sourceId: source.id, sourceScope: ready.scope, path: selected?.path ?? node.path,
      aliases: [], normalizedAliases: [], normalizedName: node.record.alias, normalizedDescription: normalizeKey(node.record.description),
      autoloadEnabled: node.record.kind !== "prompt", token: selected?.token ?? (source.namespace ?? source.id) + "/" + node.record.alias,
      defaultDiscovery: selected?.defaultDiscovery ?? false,
    };
    let loaded: SkillRecord;
    try {
      const entry = entries.get(node.id);
      if (!entry) throw new SourceError("SOURCE_PREPARATION_INVALID", source.id);
      loaded = await loadConsumedEntry(metadata, node, entry, source, cwd, input.signal);
    }
    catch (error) {
      if (!(error instanceof ReferenceMiss)) throw error;
      if (records.some(record => record.id === node.id) && !ready.required.some(edge => edge.to === node.id)) throw new ReferenceMiss(source.id, node.id);
      throw new SourceError("PREPARE_REQUIRED_UNAVAILABLE", source.id);
    }
    if (loaded.body !== node.content || loaded.versionId !== node.binding.version_id
      || createHash("sha256").update(loaded.body).digest("hex") !== node.body_sha256 || Buffer.byteLength(loaded.body) !== node.bytes) {
      throw new SourceError("SOURCE_PREPARATION_INVALID", source.id);
    }
    prepared.push({ ...loaded, preparationBinding: node.binding,
      preparationDirectory: { files: node.files, required: node.required, candidates: node.candidates, references: node.references } });
  }
  input.signal?.throwIfAborted();
  await lease?.commit();
  return {
    purpose: ready.purpose, scope: ready.scope, sourceId: source.id, roots: ready.roots.map(root => root.id),
    records: prepared, bindings: ready.session_bindings, lock: ready.graph_lock, budget: ready.budget, usage: ready.usage, effects: ready.effects,
  };
  } finally { await lease?.release(); }
}

type SourceMemberDiscovery = { scope: string; candidates: SourceMemberCandidate[]; coverage: "complete" | "partial" };
function sourceMemberDiscovery(value: unknown, source: NotionSource): SourceMemberDiscovery {
  const library = source.library;
  if (!library || !object(value) || value.version !== 1 || value.library_id !== library || typeof value.scope !== "string" || !HASH.test(value.scope)
    || !Array.isArray(value.candidates) || !Array.isArray(value.failures) || value.coverage !== "complete" && value.coverage !== "partial"
    || value.coverage === "complete" && value.failures.length > 0
    || value.failures.some(failure => !object(failure) || typeof failure.source_id !== "string" || typeof failure.code !== "string")
    || !object(value.effects) || value.effects.remote_writes !== "none") return decodeError(source);
  const scope = value.scope;
  const candidates = value.candidates.map(candidate => decodeSourceMemberCandidate(candidate, { library, scope }, record => contentRecord(record, source)));
  const keys = new Set<string>();
  for (const candidate of candidates) {
    const key = JSON.stringify([candidate.source_id, candidate.member_key]);
    if (keys.has(key)) return decodeError(source);
    keys.add(key);
  }
  return { scope, candidates, coverage: value.coverage };
}
/** Resolve registered membership without producing bodies, pages or operation records. */
export async function discoverNotionSourceMembers(source: NotionSource, cwd: string, query: string | undefined, signal?: AbortSignal, sourceId?: string): Promise<SourceMemberDiscovery> {
  if (!source.library || source.enabled === false || source.discovery?.offline) throw new SourceError("SOURCE_UNAVAILABLE", source.id);
  let value: unknown;
  try { value = await discoverNotionSourceMembersSdk({ library: source.library, ...(query ? { query } : {}),
    ...(sourceId ? { source_id: sourceId } : {}) }, sdkOptions(source, cwd, signal)); }
  catch (error) { throw sdkFailure(error, source, "list", signal); }
  signal?.throwIfAborted();
  const discovery = sourceMemberDiscovery(value, source);
  if (sourceId !== undefined && discovery.candidates.some(candidate => candidate.source_id !== sourceId)) return decodeError(source);
  return discovery;
}

/** A fresh bounded Requires traversal, not an error-string hint, authorizes
 * registered dependencies of an already-current native root. */
export async function discoverNotionRequiredSourceMembers(source: NotionSource, cwd: string, root: SkillRecord, signal?: AbortSignal): Promise<
  SourceMemberDiscovery & { root: ContentRecord; authorization: SourceMaterializationAuthorization }
> {
  if (!source.library || source.enabled === false || source.discovery?.offline || root.locator?.type !== "shared_skill")
    throw new SourceError("SOURCE_UNAVAILABLE", source.id);
  const owner = root.locator;
  let value: unknown;
  try { value = await discoverNotionSourceMembersSdk({ library: source.library, requires_of: owner.skill_id }, sdkOptions(source, cwd, signal)); }
  catch (error) { throw sdkFailure(error, source, "list", signal); }
  signal?.throwIfAborted();
  const discovery = sourceMemberDiscovery(value, source);
  if (!object(value) || discovery.coverage !== "complete") throw new SourceError("CATALOG_INCOMPLETE", source.id);
  const current = contentRecord(value.root, source), authorization = materializationAuthorization(value.authorization_root);
  if (current.id !== root.id || current.kind !== (root.kind ?? "skill") || !isDeepStrictEqual(current.locator, owner)
    || discovery.scope !== root.sourceScope || authorization.skill_id !== owner.skill_id || authorization.page_id !== owner.page_id)
    throw new SourceError("SOURCE_IDENTITY_MISMATCH", source.id);
  if (current.enabled === false) throw new SourceError("CONTENT_DISABLED", source.id);
  return { ...discovery, root: current, authorization };
}

/** Management receipts reuse the same strict physical ContentRecord boundary. */
export function decodeNotionContentRecord(value: unknown, source: NotionSource): ContentRecord {
  return contentRecord(value, source);
}

/** A restored delivery proof does not protect files in a new process. Retain
 * only the saved exact bindings; no current lookup or remote operation occurs. */
export async function retainNotionSkills(records: readonly SkillRecord[], source: NotionSource, cwd: string, signal: AbortSignal): Promise<void> {
  if (!records.length) return;
  const scope = records[0]!.sourceScope;
  if (!scope || records.some(record => record.sourceId !== source.id || record.sourceScope !== scope || !record.preparationBinding
    || record.preparationBinding.scope !== scope || record.preparationBinding.snapshot_id !== record.snapshotId
    || record.locator?.type !== "shared_skill" || record.locator.library_id !== source.library))
    throw new SourceError("SOURCE_IDENTITY_MISMATCH", source.id);
  try {
    const lease = await reserveNotionArtifactsSdk(sdkOptions(source, cwd, signal), scope,
      [...new Set(records.map(record => record.preparationBinding!.snapshot_id))]);
    try { signal.throwIfAborted(); await lease.commit(); signal.throwIfAborted(); }
    finally { await lease.release(); }
  } catch (error) { throw sdkFailure(error, source, "read", signal); }
}

/** The service has already selected, acquired and completely installed V. This
 * local reservation returns one atomic observation and protects its real paths. */
export async function readLocalNotionSource(source: NotionSource, cwd: string, signal?: AbortSignal, reserve = false): Promise<DiscoveryResult<SkillRecord>> {
  const options = sdkOptions(source, cwd, signal);
  let acquired: { view: unknown; lease?: LocalCatalogLease };
  try { acquired = reserve ? await reserveNotionLocalViewSdk(options) : { view: await readNotionLocalViewSdk(options) }; }
  catch (error) { throw sdkFailure(error, source, "list", signal); }
  const { view: value, lease } = acquired;
  try {
    if (!object(value) || value.version !== 1 || typeof value.scope !== "string" || !HASH.test(value.scope) || typeof value.library_id !== "string"
      || source.library !== undefined && source.library !== value.library_id || typeof value.revision !== "string"
      || !Array.isArray(value.entries) || typeof value.projection_root !== "string" || !isAbsolute(value.projection_root)) return decodeError(source);
    const seen = new Set<string>();
    const records = value.entries.map((raw): SkillRecord => {
      if (!object(raw) || !Array.isArray(raw.requires)) return decodeError(source);
      const item = contentRecord(raw.record, source);
      if (item.id !== raw.id || item.locator.library_id !== value.library_id || item.enabled === false
        || item.default_context !== true || item.kind === "prompt" || seen.has(item.id)) return decodeError(source);
      seen.add(item.id);
      const local = localArtifact(raw.local, item.entrypoint);
      const requires = raw.requires.map(child => {
        if (!object(child) || typeof child.id !== "string" || !object(child.local)
          || typeof child.local.entry_path !== "string" || typeof child.local.directory !== "string") return decodeError(source);
        return localArtifact(child.local, child.local.entry_path.slice(child.local.directory.length + 1));
      });
      return { ...item, source: "notion", sourceId: source.id, sourceScope: String(value.scope),
        local, localRequires: requires, path: local.entry_path, snapshotId: local.artifact_id,
        aliases: [], normalizedAliases: [], normalizedName: item.alias, normalizedDescription: normalizeKey(item.description),
        autoloadEnabled: true, token: `${source.namespace ?? source.id}/${item.alias}`,
        selectionToken: `${item.alias}@${source.namespace ?? source.id}`, defaultDiscovery: true,
        freshness: { policy: "pinned" } };
    });
    signal?.throwIfAborted();
    return { records, failures: [], lists: [{ sourceId: source.id, scope: value.scope as string, policy: "pinned", exhaustive: false }],
      projectionRoots: [value.projection_root], revision: value.revision, localLeases: lease ? [lease] : [] };
  } catch (error) { await lease?.release(); throw error; }
}
export async function syncNotionSource(source: NotionSource, cwd: string, signal?: AbortSignal): Promise<void> {
  if (!source.library) throw new SourceError("LIBRARY_CONTEXT_REQUIRED", source.id);
  await syncNotionServiceSdk(source.library, sdkOptions(source, cwd, signal));
}
