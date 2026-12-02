/**
 * Library-qualified item keys. Zotero guarantees an item key unique only
 * within its library, so per-item state (sticky pins, per-item colour rules,
 * snapshot directories, panel state) is keyed `${libraryID}/${key}`. Pure.
 */

const SEPARATOR = "/";

/** `${libraryID}/${key}` — the key every piece of per-item state is stored under. */
export function scopeKey(libraryID: number, key: string): string {
  return `${libraryID}${SEPARATOR}${key}`;
}

/** Whether a stored key is already library-qualified (written by 1.0.16+). */
export function isScopedKey(value: string): boolean {
  return /^\d+\/[^/]+$/.test(value);
}

/** The directory-safe form of a scoped key: `1/ABCD2345` → `1_ABCD2345`. */
export function scopeSegment(scoped: string): string {
  return scoped.replace(SEPARATOR, "_");
}

/**
 * Migrate a map keyed by bare item keys (1.0.15 and earlier) to scoped keys.
 * `resolve` maps a bare key to its scoped key, or `null` when no library holds
 * it right now; such entries are kept under their bare key so a library that
 * has not synced yet does not lose them, and are retried next time. An entry
 * already present under the scoped key wins over its legacy twin.
 */
export function migrateKeyedMap<T>(
  map: Readonly<Record<string, T>>,
  resolve: (bareKey: string) => string | null,
): { readonly map: Record<string, T>; readonly changed: boolean } {
  const out: Record<string, T> = {};
  let changed = false;
  for (const [key, value] of Object.entries(map)) {
    if (isScopedKey(key)) {
      out[key] = value;
    }
  }
  for (const [key, value] of Object.entries(map)) {
    if (isScopedKey(key)) {
      continue;
    }
    const scoped = resolve(key);
    if (scoped === null) {
      out[key] = value;
      continue;
    }
    changed = true;
    if (!(scoped in out)) {
      out[scoped] = value;
    }
  }
  return { map: out, changed };
}
