/**
 * The Groups panel's commands: everything a menu item, a toolbar button or a
 * drop does to the library. Split out of `panel.ts`; the panel only decides
 * WHICH command a gesture means and hands it here.
 *
 * Every command is launched through {@link PanelCommands.run}, never as a bare
 * `void promise`: a failed snapshot write, a rolled-back transaction or an
 * unwritable export path is logged, shown to the user, and the panel is
 * refreshed so it never keeps showing the pre-failure state.
 */
import { formatClipboardEntries } from "../core/clipboard.js";
import { keyToPath, pathKey, validateFolderName } from "../core/path.js";
import {
  assignAnnotations,
  deleteFolder,
  renameFolder,
  reparentFolder,
  unassignAnnotations,
} from "../core/rewrite.js";
import type { FolderPath } from "../core/types.js";
import { getCustomColorLabels } from "../adapters/colorLabels.js";
import { confirm, promptText, promptTextChecked } from "../adapters/dialogs.js";
import type { StickyGroupRegistry } from "../adapters/reader.js";
import type { GroupService } from "./groupService.js";
import type { DragPayload } from "./panelDrag.js";
import { forgetFolder, noteRecent, remapState } from "./panelState.js";
import type { PanelState } from "./panelState.js";
import { getStickyOnCreate } from "./prefs.js";
import { safeRun } from "./safeRun.js";

export interface CommandHost {
  readonly service: GroupService;
  readonly sticky: StickyGroupRegistry;
  /** The UI state of `item` (created on first use). */
  state(item: Zotero.Item): PanelState;
  /** Re-render every panel on screen. */
  refresh(): void;
}

type Outcome = { ok: boolean; error?: string };

export class PanelCommands {
  constructor(private readonly host: CommandHost) {}

  /**
   * Launch a command without awaiting it. Failures are caught, logged and
   * shown; the panel is refreshed either way, unless `refresh` is false (a
   * copy or a jump changes nothing worth repainting). Returns the settled
   * promise.
   */
  run(
    what: string,
    task: () => Promise<unknown> | unknown,
    options: { refresh?: boolean } = {},
  ): Promise<void> {
    return safeRun(task, {
      what,
      after: options.refresh === false ? undefined : () => this.host.refresh(),
    });
  }

  async assignToFolder(
    item: Zotero.Item,
    ids: readonly string[],
    target: FolderPath,
  ): Promise<void> {
    const outcome = await this.host.service.mutate(item, "pre-assign", (recs, prefix) =>
      assignAnnotations(recs, prefix, ids, target, { mode: "add" }),
    );
    const state = this.host.state(item);
    noteRecent(state, pathKey(target));
    // The destination now holds something, so it is no longer a pending folder.
    if (outcome.ok) {
      state.pendingFolderKeys.delete(pathKey(target));
    }
    this.report(outcome);
  }

  async handleDrop(
    item: Zotero.Item,
    payload: DragPayload,
    target: FolderPath,
    addOnly: boolean,
  ): Promise<void> {
    if (payload.folderKey !== null) {
      await this.moveFolder(item, keyToPath(payload.folderKey), target);
      return;
    }
    if (payload.ids.length === 0 || target.length === 0) {
      // Annotations dropped on the tree background have nowhere to go.
      return;
    }
    // A drag out of the derived Ungrouped bucket has no source tag to remove,
    // so it is always an add.
    const sourcePath =
      payload.sourceKey === null ? undefined : keyToPath(payload.sourceKey);
    const outcome = await this.host.service.mutate(
      item,
      "pre-assign",
      (records, prefix) =>
        assignAnnotations(records, prefix, payload.ids, target, {
          mode: addOnly || sourcePath === undefined ? "add" : "move",
          sourcePath,
        }),
    );
    const state = this.host.state(item);
    noteRecent(state, pathKey(target));
    if (outcome.ok) {
      state.pendingFolderKeys.delete(pathKey(target));
    }
    this.report(outcome);
  }

  /**
   * Reparent `source` under `newParent` (`[]` = top level), which is how a
   * folder becomes a subfolder of another.
   */
  async moveFolder(
    item: Zotero.Item,
    source: FolderPath,
    newParent: FolderPath,
  ): Promise<void> {
    const target = [...newParent, source[source.length - 1]];
    if (pathKey(target) === pathKey(source)) {
      return;
    }
    const outcome = await this.host.service.mutate(
      item,
      "pre-reparent",
      (records, prefix) => reparentFolder(records, prefix, source, newParent),
    );
    if (!outcome.ok) {
      this.report(outcome);
      return;
    }
    remapState(this.host.sticky, this.host.state(item), source, target);
  }

  setSticky(item: Zotero.Item, path: FolderPath | null): void {
    this.host.sticky.set(this.host.state(item).scopedKey, path);
  }

  /**
   * Create a folder. `assignIds`, when given, are filed into it immediately —
   * which is also what makes the folder real, since an empty folder has no tag.
   */
  async createFolder(
    item: Zotero.Item,
    parent: FolderPath,
    assignIds: readonly string[] = [],
  ): Promise<void> {
    const answer = promptTextChecked(
      "New folder",
      "Folder name:",
      "",
      "Pin as this item's sticky folder",
      getStickyOnCreate(),
    );
    if (answer === null) {
      return;
    }
    const check = validateFolderName(answer.value);
    if (!check.ok || check.value === undefined) {
      this.error(check.error ?? "Invalid folder name.");
      return;
    }
    const path = [...parent, check.value];
    if (answer.checked) {
      this.setSticky(item, path);
    }
    if (assignIds.length > 0) {
      await this.assignToFolder(item, assignIds, path);
      return;
    }
    // An empty folder cannot exist as a tag, so it lives in UI state until the
    // first annotation is assigned to it.
    const state = this.host.state(item);
    state.pendingFolderKeys.add(pathKey(path));
    noteRecent(state, pathKey(path));
  }

  async renameFolder(item: Zotero.Item, path: FolderPath): Promise<void> {
    const raw = promptText("Rename folder", "Folder name:", path[path.length - 1]);
    if (raw === null) {
      return;
    }
    const check = validateFolderName(raw);
    if (!check.ok || check.value === undefined) {
      this.error(check.error ?? "Invalid folder name.");
      return;
    }
    const name = check.value;
    const target = [...path.slice(0, -1), name];
    const outcome = await this.host.service.mutate(
      item,
      "pre-rename",
      (records, prefix) => renameFolder(records, prefix, path, name),
    );
    if (!outcome.ok) {
      this.report(outcome);
      return;
    }
    // Carry collapse state onto the new key, so a collapsed folder stays
    // collapsed instead of springing open under its new name.
    remapState(this.host.sticky, this.host.state(item), path, target);
  }

  async deleteFolder(item: Zotero.Item, path: FolderPath): Promise<void> {
    if (
      !confirm(
        "Delete folder",
        `Remove "${pathKey(path)}" and its subfolders from every annotation on this item? The annotations themselves are not deleted.`,
      )
    ) {
      return;
    }
    forgetFolder(this.host.state(item), path);
    const outcome = await this.host.service.mutate(item, "pre-delete", (records, p) =>
      deleteFolder(records, p, path),
    );
    this.report(outcome);
  }

  /** Remove annotations from one folder. */
  async removeFromFolder(
    item: Zotero.Item,
    ids: readonly string[],
    path: FolderPath,
  ): Promise<void> {
    const outcome = await this.host.service.mutate(
      item,
      "pre-unassign",
      (records, prefix) => unassignAnnotations(records, prefix, ids, path),
    );
    this.report(outcome);
  }

  /**
   * Copy annotations to the clipboard as plain text, in the order given
   * (on-screen order), separated by a blank line.
   */
  async copyAnnotations(item: Zotero.Item, ids: readonly string[]): Promise<void> {
    const byId = new Map(
      this.host.service.load(item).records.map((record) => [record.id, record]),
    );
    const records = ids.flatMap((id) => {
      const record = byId.get(id);
      return record === undefined ? [] : [record];
    });
    if (records.length === 0) {
      return;
    }
    ztoolkit.copyText(formatClipboardEntries(records, await getCustomColorLabels()));
    ztoolkit.notify(
      "Annotation Compositor",
      records.length === 1
        ? "Copied to clipboard."
        : `Copied ${records.length} annotations to clipboard.`,
    );
  }

  /**
   * Permanently delete annotations, after confirmation. Like Zotero's own
   * reader, there is no trash for annotations, so the prompt says so.
   */
  async deleteAnnotations(item: Zotero.Item, ids: readonly string[]): Promise<void> {
    if (ids.length === 0) {
      return;
    }
    const noun = ids.length === 1 ? "this annotation" : `these ${ids.length} annotations`;
    if (
      !confirm(
        "Delete annotations",
        `Permanently delete ${noun} from the PDF? This cannot be undone.`,
      )
    ) {
      return;
    }
    const outcome = await this.host.service.eraseAnnotations(item, ids);
    const state = this.host.state(item);
    for (const id of ids) {
      state.selection.delete(id);
    }
    if (outcome.skipped > 0) {
      this.error(
        `${outcome.skipped} annotation(s) could not be deleted: they are read-only or stored in the file itself.`,
      );
    } else {
      ztoolkit.notify(
        "Annotation Compositor",
        outcome.erased === 1
          ? "Deleted 1 annotation."
          : `Deleted ${outcome.erased} annotations.`,
      );
    }
  }

  private report(outcome: Outcome): void {
    if (!outcome.ok) {
      this.error(outcome.error ?? "The operation could not be completed.");
    }
  }

  error(message: string): void {
    ztoolkit.notify("Annotation Compositor", message, false);
  }
}
