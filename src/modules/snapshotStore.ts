/**
 * Snapshot persistence: the only file I/O in the plugin besides user-chosen
 * export targets. Every path comes from the injected {@link PathProvider}, so
 * writes are confined to `<Zotero data dir>/annotation-compositor/snapshots/`.
 */
import {
  AUTO_SNAPSHOT_RETENTION,
  AUTO_SNAPSHOT_SUFFIX,
  createSnapshot,
  isAutoReason,
  parseSnapshot,
  retentionDeletions,
  serializeSnapshot,
  SNAPSHOT_RETENTION,
} from "../core/snapshot.js";
import type { Snapshot } from "../core/snapshot.js";
import type { AnnotationRecord, TagType } from "../core/types.js";
import { dataDirectoryPathProvider, snapshotStamp } from "../adapters/paths.js";
import type { PathProvider } from "../adapters/paths.js";

export interface StoredSnapshot {
  readonly fileName: string;
  readonly path: string;
  readonly snapshot: Snapshot;
}

/**
 * Where an item's snapshots lived before 1.0.16 (keyed by the bare item key),
 * and which annotations are its own — so a legacy file is only adopted by the
 * item whose annotations it actually describes.
 */
export interface LegacySnapshotSource {
  readonly bareKey: string;
  readonly annotationIds: ReadonlySet<string>;
}

export class SnapshotStore {
  /** Scoped keys whose legacy directory has been migrated this session. */
  private readonly migrated = new Set<string>();

  constructor(
    private readonly paths: PathProvider = dataDirectoryPathProvider,
    private readonly clock: () => Date = () => new Date(),
    private readonly retention: number = SNAPSHOT_RETENTION,
    private readonly autoRetention: number = AUTO_SNAPSHOT_RETENTION,
  ) {}

  /**
   * Capture the current group-tag state of an item. Called immediately before
   * every group-tag write, and by the manual backup command. `scopedKey` is
   * the library-qualified item key (see `core/itemScope.ts`).
   */
  async capture(
    scopedKey: string,
    annotations: readonly AnnotationRecord[],
    prefix: string,
    tagType: TagType,
    reason: string,
    legacy?: LegacySnapshotSource,
  ): Promise<StoredSnapshot> {
    await this.migrateLegacy(scopedKey, legacy);
    const now = this.clock();
    const snapshot = createSnapshot(annotations, prefix, {
      itemKey: scopedKey,
      createdAt: now.toISOString(),
      reason,
      tagType,
    });
    const dir = this.paths.snapshotDir(scopedKey);
    await IOUtils.makeDirectory(dir, { createAncestors: true, ignoreExisting: true });
    // Automatic-filing snapshots carry a suffix so retention can budget them
    // apart from the ones taken before the user's own changes.
    const stamp = `${snapshotStamp(now)}${isAutoReason(reason) ? AUTO_SNAPSHOT_SUFFIX : ""}`;
    const path = this.paths.snapshotFile(scopedKey, stamp);
    await IOUtils.writeUTF8(path, serializeSnapshot(snapshot));
    await this.prune(scopedKey);
    return { fileName: PathUtils.filename(path), path, snapshot };
  }

  /**
   * Move the pre-1.0.16 snapshots of this item into its library-qualified
   * directory. Only files whose entries name one of the item's own
   * annotations move: a bare key can belong to items in two libraries, and the
   * other item's history must not be adopted. Best-effort, once per session.
   */
  async migrateLegacy(scopedKey: string, legacy?: LegacySnapshotSource): Promise<number> {
    if (legacy === undefined || this.migrated.has(scopedKey)) {
      return 0;
    }
    this.migrated.add(scopedKey);
    let moved = 0;
    try {
      const legacyDir = this.paths.legacySnapshotDir(legacy.bareKey);
      const children = await IOUtils.getChildren(legacyDir, { ignoreAbsent: true });
      const files = children.filter((child) => child.endsWith(".json"));
      if (files.length === 0) {
        return 0;
      }
      const dir = this.paths.snapshotDir(scopedKey);
      await IOUtils.makeDirectory(dir, { createAncestors: true, ignoreExisting: true });
      for (const path of files) {
        try {
          const raw = await IOUtils.readUTF8(path);
          const snapshot = parseSnapshot(raw);
          if (!snapshot.entries.some((entry) => legacy.annotationIds.has(entry.id))) {
            continue;
          }
          const name = PathUtils.filename(path).replace(/\.json$/, "");
          await IOUtils.writeUTF8(this.paths.snapshotFile(scopedKey, name), raw);
          await IOUtils.remove(path, { ignoreAbsent: true });
          moved += 1;
        } catch {
          // Unreadable legacy file: left where it is.
        }
      }
      if (moved > 0) {
        await this.prune(scopedKey);
      }
    } catch (error) {
      Zotero.logError(error as Error);
    }
    return moved;
  }

  /** Snapshots for one item, newest first. Unreadable files are skipped. */
  async list(
    scopedKey: string,
    legacy?: LegacySnapshotSource,
  ): Promise<StoredSnapshot[]> {
    await this.migrateLegacy(scopedKey, legacy);
    const dir = this.paths.snapshotDir(scopedKey);
    const children = await IOUtils.getChildren(dir, { ignoreAbsent: true });
    const stored: StoredSnapshot[] = [];
    for (const path of children
      .filter((child) => child.endsWith(".json"))
      .sort()
      .reverse()) {
      try {
        stored.push({
          fileName: PathUtils.filename(path),
          path,
          snapshot: parseSnapshot(await IOUtils.readUTF8(path)),
        });
      } catch {
        // A corrupt or partially written snapshot is skipped, never thrown:
        // the restore list must stay usable when one file is damaged.
      }
    }
    return stored;
  }

  /** Read one snapshot from an arbitrary user-chosen file (manual import). */
  async readFile(path: string): Promise<Snapshot> {
    return parseSnapshot(await IOUtils.readUTF8(path));
  }

  /** Write one snapshot to a user-chosen file (manual export). */
  async writeFile(path: string, snapshot: Snapshot): Promise<void> {
    await IOUtils.writeUTF8(path, serializeSnapshot(snapshot));
  }

  /** Enforce the rolling retention limits for one item. */
  async prune(scopedKey: string): Promise<string[]> {
    const dir = this.paths.snapshotDir(scopedKey);
    const children = await IOUtils.getChildren(dir, { ignoreAbsent: true });
    const names = children
      .filter((child) => child.endsWith(".json"))
      .map((child) => PathUtils.filename(child));
    const doomed = retentionDeletions(names, this.retention, this.autoRetention);
    for (const name of doomed) {
      await IOUtils.remove(
        this.paths.snapshotFile(scopedKey, name.replace(/\.json$/, "")),
        {
          ignoreAbsent: true,
        },
      );
    }
    return doomed;
  }
}
