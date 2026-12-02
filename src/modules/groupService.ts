/**
 * The operation layer: every group-tag mutation in the plugin goes through
 * {@link GroupService.mutate}, which
 *   1. loads the item's annotations as plain records,
 *   2. asks a PURE core function for the tag diff,
 *   3. takes a pre-mutation snapshot, and
 *   4. hands the diff to the transactional tag writer.
 *
 * No caller writes tags itself, so the snapshot-before-write rule and the
 * single-transaction rule hold everywhere by construction.
 *
 * Operations on one item are SERIALISED: each waits for the previous one on
 * the same item, and loads its records only once it runs. Loading before the
 * awaited snapshot I/O let an auto-assign interleave with a rename and file a
 * new highlight under the pre-rename folder, resurrecting it.
 */
import { NotifierLoopGuard } from "../core/guard.js";
import { buildRecoveryPlan } from "../core/snapshot.js";
import type { Snapshot } from "../core/snapshot.js";
import { collectGroupTagsByItem, countMutations } from "../core/rewrite.js";
import type { RewriteResult } from "../core/rewrite.js";
import type { AnnotationRecord, TagDiffEntry, TagType } from "../core/types.js";
import { loadAnnotations } from "../adapters/annotations.js";
import { itemScopeKey } from "../adapters/itemScope.js";
import type { AnnotationSet } from "../adapters/annotations.js";
import { applyTagDiff, rewriteTagTypes } from "../adapters/tagWriter.js";
import { SnapshotStore } from "./snapshotStore.js";
import type { LegacySnapshotSource } from "./snapshotStore.js";
import { getTagPrefix, getTagType } from "./prefs.js";

export interface MutationOutcome {
  readonly ok: boolean;
  /** Populated when `ok` is false. */
  readonly error?: string;
  readonly changedCount: number;
  readonly mutationCount: number;
  readonly snapshotPath?: string;
}

export interface EraseOutcome {
  /** Annotations actually deleted. */
  readonly erased: number;
  /** Annotations left alone: read-only, or imported from the file itself. */
  readonly skipped: number;
}

export class GroupService {
  /** Tail of the operation chain per scoped item key. */
  private readonly chains = new Map<string, Promise<unknown>>();

  constructor(
    readonly guard: NotifierLoopGuard = new NotifierLoopGuard({ now: () => Date.now() }),
    private readonly snapshots: SnapshotStore = new SnapshotStore(),
  ) {}

  /** Load the annotations of an item as plain records plus their live items. */
  load(item: Zotero.Item): AnnotationSet {
    return loadAnnotations(item);
  }

  /**
   * Run `task` after every operation already queued for the same item. A
   * failure is returned to this caller only; the chain carries on.
   */
  serialize<T>(item: Zotero.Item, task: () => Promise<T>): Promise<T> {
    const key = itemScopeKey(item);
    const previous = this.chains.get(key) ?? Promise.resolve();
    const run = previous.then(task, task);
    const tail = run.then(
      () => undefined,
      () => undefined,
    );
    this.chains.set(key, tail);
    void tail.then(() => {
      // Drop the entry once nothing newer has queued behind it.
      if (this.chains.get(key) === tail) {
        this.chains.delete(key);
      }
    });
    return run;
  }

  /**
   * Run one folder operation end to end. `compute` is a pure core function; it
   * never sees a Zotero object, and it runs on records loaded inside the
   * item's turn, so it always sees the previous operation's result.
   */
  mutate(
    item: Zotero.Item,
    reason: string,
    compute: (records: readonly AnnotationRecord[], prefix: string) => RewriteResult,
  ): Promise<MutationOutcome> {
    return this.serialize(item, async () => {
      const prefix = getTagPrefix();
      const set = this.load(item);
      const result = compute(set.records, prefix);
      if (!result.ok) {
        return { ok: false, error: result.error, changedCount: 0, mutationCount: 0 };
      }
      if (result.diff.length === 0) {
        return { ok: true, changedCount: 0, mutationCount: 0 };
      }
      return this.write(item, set, result.diff, prefix, reason);
    });
  }

  /** Snapshot, then write — the only path that reaches the tag writer. Unserialised: callers hold the item's turn. */
  private async write(
    item: Zotero.Item,
    set: AnnotationSet,
    diff: readonly TagDiffEntry[],
    prefix: string,
    reason: string,
  ): Promise<MutationOutcome> {
    const tagType = getTagType();
    const stored = await this.snapshots.capture(
      itemScopeKey(item),
      set.records,
      prefix,
      tagType,
      reason,
      this.legacySource(item, set),
    );
    const written = await applyTagDiff(diff, {
      itemsByKey: set.itemsByKey,
      tagType,
      guard: this.guard,
    });
    return {
      ok: true,
      changedCount: written.changedItemIds.length,
      mutationCount: countMutations(diff),
      snapshotPath: stored.path,
    };
  }

  private legacySource(item: Zotero.Item, set: AnnotationSet): LegacySnapshotSource {
    return {
      bareKey: item.key,
      annotationIds: new Set(set.records.map((record) => record.id)),
    };
  }

  /** Preview a snapshot restore without writing anything. */
  previewRestore(
    item: Zotero.Item,
    snapshot: Snapshot,
  ): ReturnType<typeof buildRecoveryPlan> {
    return buildRecoveryPlan(snapshot, this.load(item).records, getTagPrefix());
  }

  /** Apply a snapshot restore — itself snapshotted first, so it can be undone. */
  restore(item: Zotero.Item, snapshot: Snapshot): Promise<MutationOutcome> {
    return this.serialize(item, async () => {
      const prefix = getTagPrefix();
      const set = this.load(item);
      const plan = buildRecoveryPlan(snapshot, set.records, prefix);
      if (plan.diff.length === 0) {
        return { ok: true, changedCount: 0, mutationCount: 0 };
      }
      return this.write(item, set, plan.diff, prefix, "pre-restore");
    });
  }

  /**
   * Switch every existing group tag on an item between manual and automatic.
   * Snapshot-backed, like every other write; the tag type is a parameter, never
   * hard-coded at the call site.
   */
  rewriteTagType(item: Zotero.Item, tagType: TagType): Promise<MutationOutcome> {
    return this.serialize(item, async () => {
      const prefix = getTagPrefix();
      const set = this.load(item);
      const tagsByItem = collectGroupTagsByItem(set.records, prefix);
      if (tagsByItem.length === 0) {
        return { ok: true, changedCount: 0, mutationCount: 0 };
      }
      const stored = await this.snapshots.capture(
        itemScopeKey(item),
        set.records,
        prefix,
        tagType,
        "pre-tag-type-switch",
        this.legacySource(item, set),
      );
      const written = await rewriteTagTypes(tagsByItem, {
        itemsByKey: set.itemsByKey,
        tagType,
        guard: this.guard,
      });
      return {
        ok: true,
        changedCount: written.changedItemIds.length,
        mutationCount: written.addCount + written.removeCount,
        snapshotPath: stored.path,
      };
    });
  }

  /**
   * Permanently delete annotations of `item` — what Zotero's own reader does
   * on Delete; annotations have no trash. Read-only annotations (a library
   * you cannot edit) and ones imported from the file itself are skipped,
   * since Zotero would refuse or re-import them.
   */
  eraseAnnotations(item: Zotero.Item, keys: readonly string[]): Promise<EraseOutcome> {
    return this.serialize(item, async () => {
      const set = this.load(item);
      const ids: number[] = [];
      let skipped = 0;
      for (const key of keys) {
        const annotation = set.itemsByKey.get(key);
        if (annotation === undefined) {
          continue;
        }
        if (annotation.annotationIsExternal || annotation.isEditable("erase") === false) {
          skipped += 1;
          continue;
        }
        ids.push(annotation.id);
      }
      if (ids.length > 0) {
        await Zotero.Items.erase(ids);
      }
      return { erased: ids.length, skipped };
    });
  }

  /** Snapshots on disk for an item, newest first. */
  listSnapshots(item: Zotero.Item): Promise<Awaited<ReturnType<SnapshotStore["list"]>>> {
    return this.snapshots.list(
      itemScopeKey(item),
      this.legacySource(item, this.load(item)),
    );
  }

  /** Take a snapshot without mutating anything (manual backup command). */
  backup(item: Zotero.Item): Promise<Awaited<ReturnType<SnapshotStore["capture"]>>> {
    return this.serialize(item, () => {
      const set = this.load(item);
      return this.snapshots.capture(
        itemScopeKey(item),
        set.records,
        getTagPrefix(),
        getTagType(),
        "manual-backup",
        this.legacySource(item, set),
      );
    });
  }

  get store(): SnapshotStore {
    return this.snapshots;
  }
}
