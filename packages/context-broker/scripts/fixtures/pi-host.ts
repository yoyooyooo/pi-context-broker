import { createPiHostAdapter as productionAdapter } from "../../src/pi-host-adapter";
import type { ExtensionAPI, ExtensionContext, SkillRecord } from "../../src/types";

const catalogs = new WeakMap<ExtensionContext, { records: readonly SkillRecord[]; roots: readonly string[] }>();

/** Tests supply the host's real registry boundary explicitly. No production
 * fallback is installed; real Pi tests exercise bindPiLocalCatalog itself. */
export function createPiHostAdapter(api: ExtensionAPI, loadReadFactory?: Parameters<typeof productionAdapter>[1]) {
  return productionAdapter(api, loadReadFactory, {
    inputAvailable: () => true,
    replace(ctx, records, roots) { catalogs.set(ctx, { records: [...records], roots: [...roots] }); },
  });
}

export function fixtureCatalog(ctx: ExtensionContext) {
  return catalogs.get(ctx) ?? { records: [], roots: [] };
}
