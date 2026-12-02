/**
 * Per-item UI state of the Groups panel, and the operations on it that do not
 * touch the DOM. Split out of `panel.ts` so rendering, interaction and
 * commands each have their own file.
 */
import { pathKey, remapKeys } from "../core/path.js";
import { FOLDER_PREFIX } from "../core/selection.js";
import type { FolderPath, UiState } from "../core/types.js";
import type { StickyGroupRegistry } from "../adapters/reader.js";

/**
 * Collapse key for the derived Ungrouped bucket. A real folder key is path
 * segments joined by "/", and segments are non-empty after trimming, so no
 * folder can ever produce a key starting with the separator.
 */
export const UNGROUPED_KEY = "/ungrouped";

/** How many recently used folders the reader menu offers. */
const RECENTS_LIMIT = 8;

export interface PanelState {
  /** Library-qualified key of the item this state belongs to. */
  readonly scopedKey: string;
  collapsedKeys: Set<string>;
  pendingFolderKeys: Set<string>;
  /** The filter actually applied to the tree. */
  filter: string;
  /**
   * What the filter box shows. Runs ahead of `filter` while the typing delay
   * is pending, so a notifier-driven refresh mid-word keeps the typed text.
   */
  filterDraft: string;
  /** Annotation types to show; empty means every type. */
  types: Set<string>;
  selection: Set<string>;
  /** Folder keys used recently, most recent first (feeds the reader menu). */
  recents: string[];
  /** Annotation ids in rendered order, for shift-click range selection. */
  visibleOrder: string[];
  /** Shift-click range anchor: the last annotation clicked without Shift. */
  lastClickedId: string | null;
  /** The row the arrow keys move from: the last annotation clicked or stepped to. */
  cursorId: string | null;
  /** False until the first render has collapsed this item's folders. */
  seeded: boolean;
}

export function createPanelState(scopedKey: string): PanelState {
  return {
    scopedKey,
    collapsedKeys: new Set<string>(),
    pendingFolderKeys: new Set<string>(),
    filter: "",
    filterDraft: "",
    types: new Set<string>(),
    selection: new Set<string>(),
    recents: [],
    visibleOrder: [],
    lastClickedId: null,
    cursorId: null,
    seeded: false,
  };
}

/** The view-model input for one state (the colour filter is panel-wide). */
export function toUiState(state: PanelState, colors: Iterable<string>): UiState {
  return {
    collapsedKeys: [...state.collapsedKeys],
    pendingFolderKeys: [...state.pendingFolderKeys],
    filter: state.filter,
    types: [...state.types],
    colors: [...colors],
  };
}

export function noteRecent(state: PanelState, key: string): void {
  state.recents = [key, ...state.recents.filter((existing) => existing !== key)].slice(
    0,
    RECENTS_LIMIT,
  );
}

export function toggleCollapse(state: PanelState, key: string): void {
  if (state.collapsedKeys.has(key)) {
    state.collapsedKeys.delete(key);
  } else {
    state.collapsedKeys.add(key);
  }
}

/**
 * Move every UI-state key that names `source` (or something below it) onto
 * `target`. Called after a rename or reparent so collapse state, pending
 * empty folders, the recents list and the sticky pin follow the folder
 * instead of being orphaned — an orphaned collapse key is why a renamed
 * folder sprang open and why its twisty then stopped responding.
 */
export function remapState(
  sticky: StickyGroupRegistry,
  state: PanelState,
  source: FolderPath,
  target: FolderPath,
): void {
  sticky.remap(state.scopedKey, source, target);
  state.collapsedKeys = new Set(remapKeys(state.collapsedKeys, source, target));
  state.pendingFolderKeys = new Set(remapKeys(state.pendingFolderKeys, source, target));
  state.recents = remapKeys(state.recents, source, target);
  const sourceKey = `${FOLDER_PREFIX}${pathKey(source)}`;
  if (state.selection.delete(sourceKey)) {
    state.selection.add(`${FOLDER_PREFIX}${pathKey(target)}`);
  }
}

/** Forget pending/collapse state for a deleted folder and everything below it. */
export function forgetFolder(state: PanelState, path: FolderPath): void {
  const prefix = pathKey(path);
  const below = (key: string): boolean => key === prefix || key.startsWith(`${prefix}/`);
  for (const key of [...state.pendingFolderKeys]) {
    if (below(key)) {
      state.pendingFolderKeys.delete(key);
    }
  }
  for (const key of [...state.collapsedKeys]) {
    if (below(key)) {
      state.collapsedKeys.delete(key);
    }
  }
}
