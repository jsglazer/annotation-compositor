/**
 * Zotero side of library-qualified item keys (see `core/itemScope.ts`).
 */
import { scopeKey } from "../core/itemScope.js";

/** The key every piece of per-item state for `item` is stored under. */
export function itemScopeKey(item: Pick<Zotero.Item, "libraryID" | "key">): string {
  return scopeKey(item.libraryID, item.key);
}

/**
 * Find which library holds a bare (pre-1.0.16) item key: My Library first,
 * then every other library. `null` when none does.
 */
export function resolveLegacyItemKey(bareKey: string): string | null {
  const userLibraryID = Zotero.Libraries.userLibraryID;
  const others = (Zotero.Libraries.getAll?.() ?? [])
    .map((library) => library.libraryID)
    .filter((id) => id !== userLibraryID);
  for (const libraryID of [userLibraryID, ...others]) {
    const found = Zotero.Items.getByLibraryAndKey(libraryID, bareKey);
    if (found !== false && found !== undefined && found !== null) {
      return scopeKey(libraryID, bareKey);
    }
  }
  return null;
}
