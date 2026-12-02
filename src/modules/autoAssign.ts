/**
 * Colour rules and sticky group, applied at annotation-creation time only.
 *
 * The decision of WHICH groups a new annotation joins is pure
 * (`core/rules.ts`); this module only gathers the inputs and hands the
 * resulting add-only diff to the snapshot-backed writer, one transaction per
 * parent item — which is also what keeps rapid highlighting from turning into a
 * storm of competing SQLite writes.
 */
import { groupPaths } from "../core/path.js";
import { newAnnotationDiff } from "../core/rules.js";
import type { TagDiffEntry } from "../core/types.js";
import { itemScopeKey } from "../adapters/itemScope.js";
import type { StickyGroupRegistry } from "../adapters/reader.js";
import type { GroupService } from "./groupService.js";
import { getItemColorRules, getLibraryColorRules } from "./prefs.js";

/** The top-level item an annotation belongs to, or `null`. */
function topLevelItem(annotation: Zotero.Item): Zotero.Item | null {
  const attachment = annotation.parentItem;
  if (attachment === undefined) {
    return null;
  }
  return attachment.parentItem ?? attachment;
}

/**
 * Apply colour rules and the sticky group to newly created annotations.
 * Additive only: no existing membership is ever removed.
 */
export async function assignNewAnnotations(
  service: GroupService,
  sticky: StickyGroupRegistry,
  annotations: readonly Zotero.Item[],
): Promise<void> {
  if (annotations.length === 0) {
    return;
  }
  const libraryRules = getLibraryColorRules();

  // Group by parent item so each item gets exactly one transaction.
  const byParent = new Map<string, { item: Zotero.Item; keys: Set<string> }>();
  for (const annotation of annotations) {
    const parent = topLevelItem(annotation);
    if (parent === null) {
      continue;
    }
    const scoped = itemScopeKey(parent);
    const bucket = byParent.get(scoped);
    if (bucket === undefined) {
      byParent.set(scoped, { item: parent, keys: new Set([annotation.key]) });
    } else {
      bucket.keys.add(annotation.key);
    }
  }

  for (const [scoped, { item, keys }] of byParent) {
    const itemRules = getItemColorRules(scoped, item.key);
    // The pin belongs to this item, so it can only ever file this item's own
    // new annotations — never annotations that happen to be created while some
    // other pinned item is on screen. Read when the item's turn comes, so a
    // rename queued ahead of this has already moved the pin.
    await service.mutate(item, "pre-auto-assign", (records, prefix) => {
      const stickyPath = sticky.get(scoped);
      const diff: TagDiffEntry[] = [];
      // The records are loaded inside the item's turn: an operation that ran
      // first (a rename, a move) is already reflected in them.
      for (const record of records) {
        if (!keys.has(record.id)) {
          continue;
        }
        const entry = newAnnotationDiff(record.id, prefix, {
          color: record.color,
          existingPaths: groupPaths(record.tags, prefix),
          libraryRules,
          itemRules,
          stickyPath,
        });
        if (entry !== null) {
          diff.push(entry);
        }
      }
      return { ok: true, diff };
    });
  }
}
