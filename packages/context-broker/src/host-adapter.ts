import type { EditorLike, ExtensionContext, HostPathOptions, ImageContent, InputResult, NativeReadExecutor, NativeToolRenderers, SkillRecord } from "./types";
import type { ReadDisplaySnapshot } from "./read-display";
import type { AuthorizationPresentation } from "./pi-authorization";

export type SkillPresentation = {
  query: string;
  directory: string;
  directoryRedacted: boolean;
};
/** Pi integration selected once by the extension entry; configuration paths are separate. */
export type HostCapabilities = {
  paths: HostPathOptions;
  /** Long native reads run in tool execution; the predicate confirms this wrapper still owns read. */
  registerReadExecutor?(execute: NativeReadExecutor, displayForCall?: (toolCallId: string) => ReadDisplaySnapshot | undefined): (() => boolean) | undefined;
  metadataDiscovery?: "deferred";
  independentInputAvailable?(ctx: ExtensionContext): boolean;
  notionToolRenderers?(): Promise<{ list: NativeToolRenderers; use: NativeToolRenderers } | undefined>;
  presentAuthorization?(request: AuthorizationPresentation, ctx: ExtensionContext): Promise<void>;
  registerCatalog(records: SkillRecord[], signal?: AbortSignal, ctx?: ExtensionContext, projectionRoots?: readonly string[]): Promise<boolean>;
  handledInput: InputResult;
  continuedInput: InputResult | undefined;
  transformInput(text: string, images?: ImageContent[]): InputResult;
  buildPrompt(snapshot: SkillRecord, args: string, prompt: string, metadata?: SkillRecord): Promise<string>;
  skillInstructions?(record: SkillRecord, presentation: SkillPresentation): string[];
  installEditor(ctx: ExtensionContext, bind: (editor: EditorLike) => EditorLike): Promise<void>;
  reload(ctx?: ExtensionContext): Promise<void>;
};
