import { parse } from "yaml";

/** Pi 1.6 native expansion strips a BOM/frontmatter, normalizes newlines and
 * trims the body. The remainder is machine evidence, never a second model body. */
export type PiNativeRemainder = {
  prefix: string; suffix: string; carriageReturns: readonly { at: number; width: 1 | 2 }[];
};
export function piNativeBody(source: string): { body: string; remainder: PiNativeRemainder } {
  let normalized = "", starts: number[] = [];
  for (let index = source.charCodeAt(0) === 0xfeff ? 1 : 0; index < source.length; index++) {
    starts.push(index);
    if (source[index] === "\r") {
      normalized += "\n";
      if (source[index + 1] === "\n") index++;
    } else normalized += source[index];
  }
  starts.push(source.length);
  let body = normalized;
  if (normalized.startsWith("---")) {
    const end = normalized.indexOf("\n---", 3);
    if (end !== -1) {
      const yaml = normalized.slice(4, end);
      if (yaml) parse(yaml);
      body = normalized.slice(end + 4).trim();
    }
  }
  body = body.trim();
  const end = normalized.trimEnd().length, start = end - body.length;
  if (start < 0 || normalized.slice(start, end) !== body) throw new Error("Invalid Pi native body projection");
  const rawStart = starts[start] ?? source.length, rawEnd = starts[end] ?? source.length;
  const carriageReturns: Array<{ at: number; width: 1 | 2 }> = [];
  for (let index = start; index < end; index++) {
    const raw = starts[index]!;
    if (source[raw] === "\r") carriageReturns.push({ at: index - start, width: source[raw + 1] === "\n" ? 2 : 1 });
  }
  return { body, remainder: { prefix: source.slice(0, rawStart), suffix: source.slice(rawEnd), carriageReturns } };
}
export function restorePiNativeBody(body: string, value: unknown): string | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const raw = value as Record<string, unknown>;
  if (typeof raw.prefix !== "string" || typeof raw.suffix !== "string" || !Array.isArray(raw.carriageReturns)) return undefined;
  let source = body, previous = body.length;
  for (const item of [...raw.carriageReturns].reverse()) {
    if (!item || typeof item !== "object" || !Number.isSafeInteger(item.at) || item.at < 0 || item.at >= previous
      || body[item.at] !== "\n" || item.width !== 1 && item.width !== 2) return undefined;
    previous = item.at;
    source = source.slice(0, item.at) + (item.width === 2 ? "\r\n" : "\r") + source.slice(item.at + 1);
  }
  source = raw.prefix + source + raw.suffix;
  try { if (piNativeBody(source).body !== body) return undefined; } catch { return undefined; }
  return source;
}

