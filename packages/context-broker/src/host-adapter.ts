import type { EditorLike, ExtensionContext, HostPathOptions, ImageContent, InputResult, NativeReadExecutor, NativeToolRenderers, SkillRecord, ToolCallResult } from "./types";
import type { ReadDisplaySnapshot } from "./read-display";
import type { AuthorizationPresentation } from "./pi-authorization";

export type SkillPresentation = {
  query: string;
  directory: string;
  directoryRedacted: boolean;
};
type SubmissionProtocol =
  | { mode: "command"; receipt: "handoff" }
  | { mode: "transform"; receipt: "input-digest" };

/** Host protocols selected once by the extension entry; path overrides are separate. */
export type HostCapabilities = {
  paths: HostPathOptions;
  submission: SubmissionProtocol;
  headlessActivationTimeoutMs?: number;
  /** Long native reads run in tool execution; the predicate confirms this wrapper still owns read. */
  registerReadExecutor?(execute: NativeReadExecutor, displayForCall?: (toolCallId: string) => ReadDisplaySnapshot | undefined): (() => boolean) | undefined;
  metadataDiscovery?: "deferred";
  independentInputAvailable?(ctx: ExtensionContext): boolean;
  notionToolRenderers?(): Promise<{ list: NativeToolRenderers; use: NativeToolRenderers } | undefined>;
  presentAuthorization?(request: AuthorizationPresentation, ctx: ExtensionContext): Promise<void>;
  registerCatalog(records: SkillRecord[], signal?: AbortSignal, ctx?: ExtensionContext, projectionRoots?: readonly string[]): Promise<boolean>;
  catalogPaths?(record: SkillRecord): string[];
  handledInput: InputResult;
  continuedInput: InputResult | undefined;
  transformInput(text: string, images?: ImageContent[]): InputResult;
  buildPrompt(snapshot: SkillRecord, args: string, prompt: string, metadata?: SkillRecord): Promise<string>;
  skillInstructions?(record: SkillRecord, presentation: SkillPresentation): string[];
  systemPrompt?(prompt: string | string[]): string | string[];
  installEditor(ctx: ExtensionContext, bind: (editor: EditorLike) => EditorLike): Promise<void>;
  updatedRead(input: Record<string, unknown>): ToolCallResult | undefined;
  reload(ctx?: ExtensionContext): Promise<void>;
};
