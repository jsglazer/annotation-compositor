/**
 * Panel selection rules, pure: what a click, a modified click, a right-click
 * or a reader-side selection does to the set of selected rows.
 *
 * Selection entries are annotation keys, plus `folder:<key>` for folder rows.
 * `order` is always the annotation ids in on-screen order.
 */

export const FOLDER_PREFIX = "folder:";

/** The annotation ids in a selection (folder rows dropped), in on-screen order. */
export function selectedAnnotationIds(
  selection: ReadonlySet<string>,
  order: readonly string[],
): string[] {
  const ids = [...selection].filter((id) => !id.startsWith(FOLDER_PREFIX));
  const position = new Map(order.map((id, index) => [id, index]));
  // Anything selected but no longer visible (filtered out, collapsed) keeps its
  // relative order after the visible ones.
  return ids.sort(
    (a, b) =>
      (position.get(a) ?? Number.MAX_SAFE_INTEGER) -
      (position.get(b) ?? Number.MAX_SAFE_INTEGER),
  );
}

/**
 * Shift-click: the contiguous range from `anchor` to `id`, inclusive, in
 * on-screen order. Falls back to `id` alone when either end is not visible.
 */
export function rangeSelection(
  order: readonly string[],
  anchor: string | null,
  id: string,
): string[] {
  const from = anchor === null ? -1 : order.indexOf(anchor);
  const to = order.indexOf(id);
  if (from === -1 || to === -1) {
    return [id];
  }
  const [start, end] = from <= to ? [from, to] : [to, from];
  return order.slice(start, end + 1);
}

/** The kind of click on an annotation row, from its modifier keys. */
export type ClickKind = "plain" | "range" | "toggle";

/**
 * Shift extends the range; Command (macOS) or Ctrl (elsewhere) toggles one row
 * in or out. On macOS Ctrl-click is the platform's right-click, so it is left
 * to the context menu rather than counted as a toggle.
 */
export function clickKind(
  event: { shiftKey: boolean; metaKey: boolean; ctrlKey: boolean },
  isMac: boolean,
): ClickKind {
  if (event.shiftKey) {
    return "range";
  }
  if (isMac ? event.metaKey : event.ctrlKey || event.metaKey) {
    return "toggle";
  }
  return "plain";
}

/**
 * The new selection after clicking annotation `id`. Folder rows stay selected
 * across a toggle (they are exported, not acted on here) but a plain or range
 * click replaces the whole selection, as in any list.
 */
export function clickSelection(
  selection: ReadonlySet<string>,
  order: readonly string[],
  anchor: string | null,
  id: string,
  kind: ClickKind,
): Set<string> {
  switch (kind) {
    case "range":
      return new Set(rangeSelection(order, anchor, id));
    case "toggle": {
      const next = new Set(selection);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    }
    default:
      return new Set([id]);
  }
}

/**
 * Right-click on annotation `id`. Right-clicking inside the selection acts on
 * the whole selection; right-clicking outside it first selects that row alone,
 * the way every file list behaves, so the menu never acts on rows the user is
 * not looking at.
 */
export function contextMenuTargets(
  selection: ReadonlySet<string>,
  order: readonly string[],
  id: string,
): { readonly ids: string[]; readonly selection: Set<string> | null } {
  if (selection.has(id)) {
    return { ids: selectedAnnotationIds(selection, order), selection: null };
  }
  return { ids: [id], selection: new Set([id]) };
}

/**
 * A reader reported that `key` became its selection. Returns the selection to
 * install, or `null` to keep the current one — when `key` is already part of
 * it (e.g. a shift-click range the reader then focused one member of), so a
 * range is never thrown away. Either way the caller still scrolls to the row
 * and hands it the keyboard.
 */
export function externalSelection(
  selection: ReadonlySet<string>,
  key: string,
): Set<string> | null {
  return selection.has(key) ? null : new Set([key]);
}
