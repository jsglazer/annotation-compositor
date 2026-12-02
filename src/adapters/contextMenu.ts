/**
 * Reader annotation context menu ("Add to group ▸").
 *
 * Menu SHAPE is decided by `core/menuModel.ts` (pure, unit-tested); this
 * adapter only appends it. The nested-submenu capability is probed once per
 * session and cached: the first nested append is attempted inside a try/catch,
 * and if the reader's `append` implementation rejects a submenu descriptor we
 * fall back to flat `A > B > C` labels for the rest of the session.
 */
import { buildMenuModel, flattenEntries, FLAT_SEPARATOR } from "../core/menuModel.js";
import type { MenuEntry } from "../core/menuModel.js";
import type { FolderPath } from "../core/types.js";
import { safeRun } from "../modules/safeRun.js";
import { promptText, select } from "./dialogs.js";

type AppendMenu = _ZoteroTypes.Reader.ReaderAppendType["appendMenu"];

/** A submenu descriptor. Not part of the typed API — hence the capability probe. */
interface NestedMenuItem {
  label: string;
  disabled?: boolean;
  onCommand?: () => void;
  menu?: NestedMenuItem[];
}

/**
 * The annotations a reader menu acts on, and the library they live in. Keys
 * are unique only within a library, so they mean nothing without it: resolving
 * them in My Library left the menu empty and inert for group-library PDFs.
 */
export interface ReaderMenuTarget {
  /** The library of the reader's attachment; null when it could not be read. */
  readonly libraryID: number | null;
  readonly keys: readonly string[];
}

export interface ReaderMenuHost {
  /** Folder paths that currently exist for the annotations being assigned. */
  pathsFor(target: ReaderMenuTarget): FolderPath[];
  /** Recently used folder keys, most recent first. */
  recentsFor(target: ReaderMenuTarget): string[];
  /** Assign the annotations to a folder path. */
  assign(target: ReaderMenuTarget, path: FolderPath): Promise<void>;
}

/** The library of the attachment open in `reader`, or null. */
export function readerLibraryID(reader: unknown): number | null {
  const itemID = (reader as { itemID?: unknown } | null | undefined)?.itemID;
  if (typeof itemID !== "number") {
    return null;
  }
  const attachment = Zotero.Items.get(itemID) as Zotero.Item | false | undefined;
  return attachment ? attachment.libraryID : null;
}

export class ReaderMenuAdapter {
  /** Session cache for the capability probe: null = not probed yet. */
  private nestedSupported: boolean | null = null;
  private handler: _ZoteroTypes.Reader.EventHandler<"createAnnotationContextMenu"> | null =
    null;

  constructor(private readonly host: ReaderMenuHost) {}

  register(): void {
    if (this.handler !== null) {
      return;
    }
    this.handler = (event) => {
      const ids = event.params.ids;
      if (ids.length === 0) {
        return;
      }
      this.appendMenu(event.append, {
        libraryID: readerLibraryID((event as { reader?: unknown }).reader),
        keys: ids,
      });
    };
    Zotero.Reader.registerEventListener(
      "createAnnotationContextMenu",
      this.handler,
      "annotation-compositor@jsglazer.com",
    );
  }

  unregister(): void {
    if (this.handler !== null) {
      Zotero.Reader.unregisterEventListener("createAnnotationContextMenu", this.handler);
      this.handler = null;
    }
  }

  /** Reset the cached probe result (used on shutdown). */
  resetProbe(): void {
    this.nestedSupported = null;
  }

  /** Assign, with any failure logged and shown instead of left unhandled. */
  private assign(ids: ReaderMenuTarget, path: FolderPath): void {
    void safeRun(() => this.host.assign(ids, path), { what: "Add to group" });
  }

  private appendMenu(append: AppendMenu, ids: ReaderMenuTarget): void {
    const model = buildMenuModel(this.host.pathsFor(ids), {
      nestedSupported: this.nestedSupported !== false,
      recentKeys: this.host.recentsFor(ids),
      labels: { more: "More…", newFolder: "New folder…", thisFolder: "This folder" },
    });

    if (model.shape !== "flat" && this.nestedSupported !== false) {
      try {
        this.appendNested(append, ids, model.entries);
        this.nestedSupported = true;
        return;
      } catch {
        // The reader rejected the submenu descriptor: remember that for the
        // session and fall through to the flat representation.
        this.nestedSupported = false;
      }
    }
    this.appendFlat(append, ids, flattenEntries(model.entries));
  }

  private appendNested(
    append: AppendMenu,
    ids: ReaderMenuTarget,
    entries: readonly MenuEntry[],
  ): void {
    const nested = append as unknown as (item: NestedMenuItem) => void;
    nested({
      label: "Add to group",
      menu: entries.map((entry) => this.toNested(ids, entry)),
    });
  }

  private toNested(ids: ReaderMenuTarget, entry: MenuEntry): NestedMenuItem {
    switch (entry.kind) {
      case "folder":
        return {
          label: entry.label,
          onCommand: () => this.assign(ids, entry.path),
        };
      case "submenu":
        return {
          label: entry.label,
          menu: [
            this.toNested(ids, entry.selfEntry),
            ...entry.children.map((child) => this.toNested(ids, child)),
          ],
        };
      case "more":
        return { label: entry.label, onCommand: () => this.openPicker(ids) };
      default:
        return { label: entry.label, onCommand: () => this.createAndAssign(ids) };
    }
  }

  private appendFlat(
    append: AppendMenu,
    ids: ReaderMenuTarget,
    entries: readonly MenuEntry[],
  ): void {
    for (const entry of entries) {
      if (entry.kind === "folder") {
        append({
          label: `Add to group: ${entry.label}`,
          onCommand: () => this.assign(ids, entry.path),
        });
      } else if (entry.kind === "more") {
        append({ label: "Add to group: More…", onCommand: () => this.openPicker(ids) });
      } else if (entry.kind === "new") {
        append({
          label: "Add to group: New folder…",
          onCommand: () => this.createAndAssign(ids),
        });
      }
    }
  }

  /** Modal folder picker, used above the folder threshold and by the fallback. */
  private openPicker(ids: ReaderMenuTarget): void {
    const paths = this.host.pathsFor(ids);
    const labels = paths.map((path) => path.join(FLAT_SEPARATOR));
    const index = select("Add to group", "Choose a folder:", labels);
    if (index !== null && paths[index] !== undefined) {
      this.assign(ids, paths[index]);
    }
  }

  private createAndAssign(ids: ReaderMenuTarget): void {
    const name = promptText("New folder", "Folder name:", "");
    if (name === null || name.trim().length === 0) {
      return;
    }
    this.assign(ids, [name.trim()]);
  }
}
