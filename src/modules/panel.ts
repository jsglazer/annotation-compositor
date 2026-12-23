/**
 * The "Groups" item-pane section.
 *
 * Rendering is a pure `buildViewModel(...)` call followed by a single
 * DocumentFragment swap — no incremental DOM patching, no virtualisation.
 * Collapsed subtrees are absent from the view model, so they cost nothing.
 * All decision logic lives in `src/core/`; this file only turns plain objects
 * into elements and turns events back into core calls.
 *
 * Two invariants worth knowing before editing:
 *
 *  - Zotero renders this section into MORE THAN ONE body (the library item pane
 *    and the reader's context pane each get their own). Every live body is
 *    tracked with the item Zotero last handed it, so a refresh can never paint
 *    one item's folders into a pane showing another item.
 *  - A plain selection change must NOT re-render. Replacing the row mid-gesture
 *    is what stopped `dblclick` from ever firing.
 *
 * The file is the RENDER + INTERACTION layer only. Per-item UI state lives in
 * `panelState.ts`, drag payloads in `panelDrag.ts`, every library-changing
 * command in `panelCommands.ts`, and the selection rules in
 * `core/selection.ts`.
 */
import { buildViewModel, collectExistingPaths, collectFolderKeys } from "../core/tree.js";
import { keyToPath, pathKey } from "../core/path.js";
import { FLAT_SEPARATOR } from "../core/menuModel.js";
import {
  FOLDER_PREFIX,
  clickKind,
  clickSelection,
  contextMenuTargets,
  externalSelection,
  rangeSelection,
  selectedAnnotationIds,
} from "../core/selection.js";
import { ANNOTATION_TYPES } from "../core/types.js";
import type { AnnotationRecord, FolderNode, FolderPath } from "../core/types.js";
import { formatRowPage, truncateRowText } from "../core/rowLabel.js";
import type { AnnotationSet } from "../adapters/annotations.js";
import { DefaultPane } from "../adapters/defaultPane.js";
import type { PinnableDetails } from "../adapters/defaultPane.js";
import { itemScopeKey } from "../adapters/itemScope.js";
import { openPopupMenu } from "../adapters/popupMenu.js";
import type { PopupMenuItem } from "../adapters/popupMenu.js";
import { openAndNavigate } from "../adapters/reader.js";
import type { StickyGroupRegistry } from "../adapters/reader.js";
import type { GroupService } from "./groupService.js";
import { PanelCommands } from "./panelCommands.js";
import { readDrag, writeDrag } from "./panelDrag.js";
import type { DragPayload } from "./panelDrag.js";
import {
  UNGROUPED_KEY,
  createPanelState,
  toUiState,
  toggleCollapse,
} from "./panelState.js";
import type { PanelState } from "./panelState.js";
import {
  getArrowKeysScroll,
  getNavigateOnClick,
  getPinGroupsPanel,
  getSelectionColor,
  getTagPrefix,
  getUseCustomSelectionColor,
} from "./prefs.js";

export const SECTION_ID = "annotation-compositor-groups";
const STYLESHEET_URL = "chrome://annotationcompositor/content/annotation-compositor.css";

/** How long a single click waits to see whether it is really a double click. */
const DOUBLE_CLICK_MS = 260;

/**
 * Colour filter buttons, in toolbar order. Hexes are Zotero's built-in
 * annotation colours (see `core/colorNames.ts`).
 */
const COLOR_FILTERS: readonly { readonly label: string; readonly hex: string }[] = [
  { label: "Yellow", hex: "ffd400" },
  { label: "Red", hex: "ff6666" },
  { label: "Blue", hex: "2ea8e5" },
];

/** How long after a jump to wait before taking focus back from the reader. */
const REFOCUS_MS = 120;

/** How long the filter box waits after the last keystroke before filtering. */
const FILTER_DELAY_MS = 1000;

/**
 * Zotero's own item-pane sections whose "+" button is hidden by CSS whenever
 * the section carries `[readonly]` (`tags-box[readonly] .add{display:none}`).
 */
const ADD_BUTTON_SECTIONS = [
  "tags-box",
  "related-box",
  "notes-box",
  "libraries-collections-box",
] as const;

/** A built-in item-pane section, as far as the "+" self-heal needs to know it. */
interface ZoteroSectionElement extends HTMLElement {
  editable?: boolean;
  _forceRenderAll?: () => unknown;
}

/** One-character type marks, so highlight and underline are told apart at a glance. */
const TYPE_MARKS: Readonly<Record<string, string>> = {
  highlight: "▮",
  underline: "▁",
  note: "✎",
  image: "▣",
  ink: "✐",
  text: "T",
};

/** One place Zotero has rendered the section, plus the item it belongs to. */
interface LiveBody {
  readonly body: HTMLElement;
  item: Zotero.Item;
}

export interface PanelHost {
  readonly service: GroupService;
  readonly sticky: StickyGroupRegistry;
  /** Opens the export dialog for the given item; `all` exports everything unasked. */
  exportItem(
    item: Zotero.Item,
    selectedPaths: FolderPath[],
    options?: { all?: boolean },
  ): Promise<void>;
}

export class GroupsPanel {
  /**
   * The pane ID Zotero actually registered. Zotero namespaces it as
   * `CSS.escape(pluginID + "-" + paneID)`, so the bare SECTION_ID is NOT the
   * key — unregistering or pinning by SECTION_ID silently matched nothing.
   */
  private sectionKey: string | false = false;
  /** Pending filter-box application, restarted on every keystroke. */
  private filterTimer: ReturnType<typeof setTimeout> | null = null;
  /** Whether the "+" self-heal has already reported itself this session. */
  private healReported = false;
  private readonly stateByItem = new Map<string, PanelState>();
  /** Every body Zotero has rendered into, newest last. Pruned on each refresh. */
  private bodies: LiveBody[] = [];
  /** Pending single-click navigation, cancelled when a double click arrives. */
  private clickTimer: ReturnType<typeof setTimeout> | null = null;
  /** Pending hand-back of focus to the panel after a jump into the reader. */
  private focusTimer: ReturnType<typeof setTimeout> | null = null;
  /**
   * Colour filter (bare lowercase hexes). Deliberately NOT per item: it holds
   * across every folder and every item until the user clears it with ×.
   */
  private colorFilter = new Set<string>();
  /** Bodies that already carry the keyboard listener. */
  private readonly keyedBodies = new WeakSet<HTMLElement>();
  /** Opens newly opened PDF tabs on this panel instead of Info. */
  private readonly defaultPane = new DefaultPane();
  /**
   * Annotation sets loaded during the current refresh pass, by scoped key.
   * Non-null only inside {@link withLoadCache}, so a refresh that paints the
   * same item into two panes (library + reader) loads it once.
   */
  private loadCache: Map<string, AnnotationSet> | null = null;
  readonly commands: PanelCommands;

  constructor(private readonly host: PanelHost) {
    this.commands = new PanelCommands({
      service: host.service,
      sticky: host.sticky,
      state: (item) => this.state(item),
      refresh: () => this.refresh(),
    });
  }

  /** Folder keys the user touched most recently, for the reader context menu. */
  recentsFor(item: Zotero.Item): string[] {
    return [...this.state(item).recents];
  }

  /** The item's annotations, from the current pass's cache when inside one. */
  private load(item: Zotero.Item): AnnotationSet {
    if (this.loadCache === null) {
      return this.host.service.load(item);
    }
    const key = itemScopeKey(item);
    let set = this.loadCache.get(key);
    if (set === undefined) {
      set = this.host.service.load(item);
      this.loadCache.set(key, set);
    }
    return set;
  }

  /** Run `task` with one annotation load per item, however many panes show it. */
  private withLoadCache<T>(task: () => T): T {
    if (this.loadCache !== null) {
      return task();
    }
    this.loadCache = new Map();
    try {
      return task();
    } finally {
      this.loadCache = null;
    }
  }

  /**
   * Every folder path that can be assigned to for `item`: the ones backed by a
   * tag PLUS the empty folders the user just created, which have no tag yet and
   * were therefore missing from every menu until something was moved into them.
   */
  pathsFor(item: Zotero.Item): FolderPath[] {
    const records = this.load(item).records;
    const keys = new Set(collectExistingPaths(records, getTagPrefix()).map(pathKey));
    for (const key of this.state(item).pendingFolderKeys) {
      keys.add(key);
    }
    return [...keys].sort().map(keyToPath);
  }

  /** The registered pane ID (what Zotero's `pinnedPane` pref must hold), if any. */
  get paneID(): string | null {
    return this.sectionKey === false ? null : this.sectionKey;
  }

  register(): void {
    if (this.sectionKey !== false) {
      return;
    }
    this.sectionKey = Zotero.ItemPaneManager.registerSection({
      paneID: SECTION_ID,
      pluginID: "annotation-compositor@jsglazer.com",
      header: {
        l10nID: "annotationcompositor-section-header",
        icon: "chrome://annotationcompositor/content/icons/icon-16.svg",
      },
      sidenav: {
        l10nID: "annotationcompositor-section-header",
        icon: "chrome://annotationcompositor/content/icons/icon-20.svg",
      },
      // Zotero already wraps plugin hooks in its own try/catch; this one only
      // keeps our errors attributed to us in the error console.
      onRender: ({ body, item, editable }) => {
        try {
          this.trackBody(body, item);
          this.injectStylesheet(body.ownerDocument);
          this.render(body, item);
          this.healAddButtons(body, editable);
        } catch (error) {
          Zotero.logError(error as Error);
        }
      },
      onItemChange: ({ item, setEnabled, body, paneID }) => {
        try {
          const enabled = item.isRegularItem() || item.isAttachment();
          setEnabled(enabled);
          // After setEnabled: Zotero refuses to pin a section that is hidden.
          if (enabled && getPinGroupsPanel()) {
            this.defaultPane.pinOnFirstOpen(
              body.closest("item-details") as unknown as PinnableDetails | null,
              paneID,
            );
          }
        } catch (error) {
          Zotero.logError(error as Error);
        }
      },
    });
    if (this.sectionKey === false) {
      Zotero.logError(
        new Error(
          "[annotation-compositor] Zotero refused to register the Groups section.",
        ),
      );
    }
  }

  unregister(): void {
    if (this.sectionKey !== false) {
      Zotero.ItemPaneManager.unregisterSection(this.sectionKey);
      this.sectionKey = false;
    }
    if (this.clickTimer !== null) {
      clearTimeout(this.clickTimer);
      this.clickTimer = null;
    }
    if (this.filterTimer !== null) {
      clearTimeout(this.filterTimer);
      this.filterTimer = null;
    }
    if (this.focusTimer !== null) {
      clearTimeout(this.focusTimer);
      this.focusTimer = null;
    }
    this.colorFilter.clear();
    this.stateByItem.clear();
    this.bodies = [];
  }

  /**
   * Remember (or re-point) a rendered body. Zotero reuses the same element when
   * the selected item changes, so the item is updated in place rather than
   * appended — otherwise a later refresh would render the previous item's
   * folders into a pane now showing a different one.
   */
  private trackBody(body: HTMLElement, item: Zotero.Item): void {
    this.bodies = this.bodies.filter((entry) => entry.body.isConnected);
    const existing = this.bodies.find((entry) => entry.body === body);
    if (existing === undefined) {
      this.bodies.push({ body, item });
    } else {
      existing.item = item;
    }
    // The body element survives every re-render (only its children are
    // swapped), so it is the one place a keyboard listener can live. Being
    // focusable is also what lets a click on a row leave focus in the panel.
    if (!this.keyedBodies.has(body)) {
      this.keyedBodies.add(body);
      body.tabIndex = 0;
      body.classList.add("ac-body");
      body.addEventListener("keydown", (event) => this.handleKeyDown(body, event));
    }
  }

  /**
   * Zotero hides the "+" on Tags/Related/Notes/Libraries whenever that section
   * carries `[readonly]`, and the only thing that should put it there is the
   * pane's own editable flag — the same flag handed to us as `editable`. If a
   * section is read-only while the pane that contains it is editable, it holds
   * stale state: give it the pane's state back and log it, so the cause can be
   * traced from Zotero's error console. Runs after Zotero's render loop, which
   * sets every section's state synchronously around our own render.
   */
  private healAddButtons(body: HTMLElement, editable: boolean): void {
    if (editable !== true) {
      return;
    }
    setTimeout(() => {
      try {
        const details = body.closest("item-details");
        if (details === null) {
          return;
        }
        const healed: string[] = [];
        for (const tag of ADD_BUTTON_SECTIONS) {
          for (const section of Array.from(
            details.querySelectorAll(tag),
          ) as ZoteroSectionElement[]) {
            if (!section.hasAttribute("readonly")) {
              continue;
            }
            section.editable = true;
            void section._forceRenderAll?.();
            healed.push(tag);
          }
        }
        if (healed.length === 0) {
          return;
        }
        const message = `[annotation-compositor] editable pane had read-only sections (no "+"): ${healed.join(", ")} — restored`;
        Zotero.debug(message);
        if (!this.healReported) {
          this.healReported = true;
          Zotero.logError(new Error(message));
        }
      } catch (error) {
        Zotero.logError(error as Error);
      }
    }, 0);
  }

  /** Whether `body` is actually on screen (not in a background tab or collapsed). */
  private isVisible(body: HTMLElement): boolean {
    if (!body.isConnected) {
      return false;
    }
    const check = (body as unknown as { checkVisibility?: () => boolean })
      .checkVisibility;
    return typeof check === "function"
      ? check.call(body)
      : body.getClientRects().length > 0;
  }

  /** Move keyboard focus into the on-screen panel showing `item`, if any. */
  private focusPanel(item: Zotero.Item): void {
    const body = this.bodiesFor(item).find((candidate) => this.isVisible(candidate));
    body?.focus({ preventScroll: true });
  }

  /**
   * Take focus back after a jump into the reader: selecting the reader tab and
   * navigating hand focus to the reader asynchronously, which left the arrow
   * keys scrolling the PDF instead of stepping through the panel.
   */
  private refocusSoon(item: Zotero.Item): void {
    if (this.focusTimer !== null) {
      clearTimeout(this.focusTimer);
    }
    this.focusTimer = setTimeout(() => {
      this.focusTimer = null;
      this.focusPanel(item);
    }, REFOCUS_MS);
  }

  /**
   * Up/Down step to the previous/next visible annotation (Shift extends the
   * range), jumping the reader there exactly as a click does. With the
   * "arrow keys scroll" preference on, the keys are left alone.
   */
  private handleKeyDown(body: HTMLElement, event: KeyboardEvent): void {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") {
      return;
    }
    if (getArrowKeysScroll() || event.altKey || event.ctrlKey || event.metaKey) {
      return;
    }
    const target = event.target as Element | null;
    if (target?.closest?.("input, select, textarea") != null) {
      return; // the filter box and type menu keep their own arrow behaviour
    }
    const entry = this.bodies.find((candidate) => candidate.body === body);
    if (entry === undefined) {
      return;
    }
    const { item } = entry;
    const state = this.state(item);
    const order = state.visibleOrder;
    if (order.length === 0) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();

    const current = state.cursorId ?? state.lastClickedId;
    const index = current === null ? -1 : order.indexOf(current);
    const step = event.key === "ArrowDown" ? 1 : -1;
    const nextIndex =
      index === -1
        ? step === 1
          ? 0
          : order.length - 1
        : Math.min(order.length - 1, Math.max(0, index + step));
    const id = order[nextIndex];

    if (event.shiftKey) {
      if (state.lastClickedId === null) {
        state.lastClickedId = current ?? id;
      }
      state.selection = new Set(rangeSelection(order, state.lastClickedId, id));
    } else {
      state.selection.clear();
      state.selection.add(id);
      state.lastClickedId = id;
    }
    state.cursorId = id;
    this.refreshSelection(item, state);
    body
      .querySelector<HTMLElement>(`.ac-annotation[data-id="${CSS.escape(id)}"]`)
      ?.scrollIntoView({ block: "nearest" });
    if (event.shiftKey) {
      this.cancelNavigate();
    } else if (getNavigateOnClick()) {
      // Debounced like a click, so holding the key down jumps once at the end.
      this.scheduleNavigate(item, id);
    }
  }

  /** Re-render every panel currently on screen (notifier-driven). */
  refresh(): void {
    this.bodies = this.bodies.filter((entry) => entry.body.isConnected);
    this.withLoadCache(() => {
      for (const entry of this.bodies) {
        try {
          this.render(entry.body, entry.item);
        } catch (error) {
          // One pane failing to paint must not leave the others stale.
          Zotero.logError(error as Error);
        }
      }
    });
  }

  /** The live bodies showing `item`, for in-place updates. */
  private bodiesFor(item: Zotero.Item): HTMLElement[] {
    const key = itemScopeKey(item);
    return this.bodies
      .filter((entry) => entry.body.isConnected && itemScopeKey(entry.item) === key)
      .map((entry) => entry.body);
  }

  /**
   * A reader reported that `annotationKey` (on `attachmentID`) became its
   * selection — from a click on the highlight in the text or in Zotero's own
   * native sidebar. If that annotation belongs to a displayed item, select and
   * scroll to its row here too.
   */
  handleExternalSelection(attachmentID: number, annotationKey: string): void {
    this.bodies = this.bodies.filter((entry) => entry.body.isConnected);
    this.withLoadCache(() => {
      for (const { body, item } of [...this.bodies]) {
        const set = this.load(item);
        const belongs = set.attachments.some(
          (attachment) => attachment.id === attachmentID,
        );
        if (!belongs || !set.itemsByKey.has(annotationKey)) {
          continue;
        }
        const state = this.state(item);
        // Already part of what is selected here — including a multi-annotation
        // range the user just built with shift-click — the selection is kept
        // as is. Focus and scroll still follow: skipping them too (an early
        // `continue`) left the keyboard in the reader whenever an
        // already-selected highlight was clicked in the PDF.
        const next = externalSelection(state.selection, annotationKey);
        if (next !== null) {
          state.selection = next;
          state.lastClickedId = annotationKey;
          this.applySelection(body, state);
        }
        state.cursorId = annotationKey;
        body
          .querySelector<HTMLElement>(
            `.ac-annotation[data-id="${CSS.escape(annotationKey)}"]`,
          )
          ?.scrollIntoView({ block: "nearest" });
        // A highlight clicked in the PDF hands the keyboard to the panel, so the
        // arrow keys carry on from that annotation.
        if (this.isVisible(body)) {
          body.focus({ preventScroll: true });
        }
      }
    });
  }

  /** Add the panel stylesheet once per document, tracked for shutdown removal. */
  private injectStylesheet(doc: Document): void {
    if (doc.querySelector("link[data-annotation-compositor]") !== null) {
      return;
    }
    const link = ztoolkit.createElement(doc, "link", {
      properties: { rel: "stylesheet", href: STYLESHEET_URL },
      attributes: { "data-annotation-compositor": "true" },
    });
    doc.documentElement.appendChild(link);
  }

  /** UI state per library-qualified item key. */
  private state(item: Zotero.Item): PanelState {
    const key = itemScopeKey(item);
    let state = this.stateByItem.get(key);
    if (state === undefined) {
      state = createPanelState(key);
      this.stateByItem.set(key, state);
    }
    return state;
  }

  /** Whether `folder` is the item's sticky folder. */
  private isSticky(state: PanelState, folderKey: string): boolean {
    return pathKey(this.host.sticky.get(state.scopedKey) ?? []) === folderKey;
  }

  /**
   * Annotation ids in the order their rows will be built — mirrors
   * `buildFolder`/`buildUngrouped` exactly (child folders before a folder's
   * own annotations, collapsed subtrees skipped) so shift-click ranges match
   * what is on screen.
   */
  private renderOrder(
    folders: readonly FolderNode[],
    ungrouped: readonly AnnotationRecord[],
    ungroupedCollapsed: boolean,
  ): string[] {
    const order: string[] = [];
    const walk = (nodes: readonly FolderNode[]): void => {
      for (const node of nodes) {
        walk(node.children);
        if (!node.collapsed) {
          order.push(...node.annotationIds);
        }
      }
    };
    walk(folders);
    if (!ungroupedCollapsed) {
      order.push(...ungrouped.map((annotation) => annotation.id));
    }
    return order;
  }

  // ---------------------------------------------------------------- rendering

  private render(body: HTMLElement, item: Zotero.Item): void {
    const doc = body.ownerDocument;
    const state = this.state(item);
    const prefix = getTagPrefix();
    if (getUseCustomSelectionColor()) {
      body.style.setProperty("--ac-selection-color", getSelectionColor());
    } else {
      body.style.removeProperty("--ac-selection-color");
    }
    const records = this.load(item).records;
    let model = buildViewModel(records, prefix, toUiState(state, this.colorFilter));
    // First render of this item: every folder starts collapsed, so an item with
    // a few hundred highlights opens as a short list of folder names instead of
    // the whole tree. Nothing is collapsed yet at this point, so the model still
    // holds every folder — after this the user's own collapse state stands, for
    // as long as the panel keeps this item's state.
    if (!state.seeded) {
      state.seeded = true;
      for (const key of collectFolderKeys(model.folders)) {
        state.collapsedKeys.add(key);
      }
      model = buildViewModel(records, prefix, toUiState(state, this.colorFilter));
    }
    const ungroupedCollapsed = state.collapsedKeys.has(UNGROUPED_KEY);
    state.visibleOrder = this.renderOrder(
      model.folders,
      model.ungrouped,
      ungroupedCollapsed,
    );

    // Single DocumentFragment swap: the whole panel is built off-document and
    // installed in one operation, so the reader never sees a partial tree.
    const fragment = doc.createDocumentFragment();
    fragment.append(this.buildToolbar(doc, item, state, records));

    const list = doc.createElement("div");
    list.className = "ac-tree";
    for (const folder of model.folders) {
      list.append(this.buildFolder(doc, item, state, folder, model.annotationsById));
    }
    list.append(
      this.buildUngrouped(doc, item, state, model.ungrouped, ungroupedCollapsed),
    );
    // Dropping on the empty space below the tree moves a folder to the top level.
    this.makeDropTarget(list, item, state, []);
    fragment.append(list);

    // The swap destroys the filter box too, which is what dropped focus after
    // every keystroke. Carry focus and caret over to the new box.
    const active = doc.activeElement as HTMLInputElement | null;
    const typing =
      active?.classList?.contains("ac-filter") === true && body.contains(active)
        ? { start: active.selectionStart, end: active.selectionEnd }
        : null;

    body.replaceChildren(fragment);

    if (typing !== null) {
      const box = body.querySelector<HTMLInputElement>(".ac-filter");
      if (box !== null) {
        box.focus({ preventScroll: true });
        const end = box.value.length;
        box.setSelectionRange(typing.start ?? end, typing.end ?? end);
      }
    }
  }

  /**
   * Paint the current selection without rebuilding the tree. A full re-render
   * on every click destroys the row the gesture started on, which suppressed
   * `dblclick` entirely and cut drags short.
   */
  private applySelection(body: HTMLElement, state: PanelState): void {
    const rows = (selector: string): HTMLElement[] =>
      Array.from(body.querySelectorAll(selector)) as HTMLElement[];
    for (const row of rows(".ac-annotation")) {
      row.classList.toggle("ac-selected", state.selection.has(row.dataset.id ?? ""));
    }
    for (const row of rows(".ac-folder-row[data-key]")) {
      row.classList.toggle(
        "ac-selected",
        state.selection.has(`${FOLDER_PREFIX}${row.dataset.key ?? ""}`),
      );
    }
  }

  /** Repaint selection in every pane showing this item. */
  private refreshSelection(item: Zotero.Item, state: PanelState): void {
    for (const body of this.bodiesFor(item)) {
      this.applySelection(body, state);
    }
  }

  private buildToolbar(
    doc: Document,
    item: Zotero.Item,
    state: PanelState,
    records: readonly AnnotationRecord[],
  ): HTMLElement {
    const bar = doc.createElement("div");
    bar.className = "ac-toolbar";

    const button = (label: string, title: string, onClick: () => void): HTMLElement => {
      const element = doc.createElement("button");
      element.className = "ac-button";
      element.textContent = label;
      element.title = title;
      element.addEventListener("click", onClick);
      return element;
    };

    bar.append(
      button("＋", "New folder", () => {
        void this.commands.run("New folder", () => this.commands.createFolder(item, []));
      }),
      button("⌄", "Expand all", () => {
        state.collapsedKeys.clear();
        this.refresh();
      }),
      button("›", "Collapse all", () => {
        const model = buildViewModel(records, getTagPrefix(), {
          pendingFolderKeys: [...state.pendingFolderKeys],
        });
        state.collapsedKeys = new Set([
          ...collectFolderKeys(model.folders),
          UNGROUPED_KEY,
        ]);
        this.refresh();
      }),
      button("⤓", "Export selected folders", () => {
        void this.commands.run("Export", () =>
          this.host.exportItem(item, this.selectedFolderPaths(state, records)),
        );
      }),
      button("⇊", "Export all folders and ungrouped annotations", () => {
        void this.commands.run("Export", () =>
          this.host.exportItem(item, collectExistingPaths(records, getTagPrefix()), {
            all: true,
          }),
        );
      }),
    );

    // The filters get their own row: on one line with the buttons, the colour
    // toggles (last in line, fixed width) were pushed past the pane's right
    // edge and clipped out of sight.
    const filters = doc.createElement("div");
    filters.className = "ac-filterbar";

    const filter = doc.createElement("input");
    filter.className = "ac-filter";
    filter.setAttribute("type", "search");
    filter.setAttribute("placeholder", "Filter");
    filter.value = state.filterDraft;
    filter.addEventListener("input", () => {
      state.filterDraft = filter.value;
      // Clearing the box (including its own ✕) applies at once; typing waits
      // until the user pauses.
      this.scheduleFilter(state, filter.value.length === 0 ? 0 : FILTER_DELAY_MS);
    });
    filter.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        this.scheduleFilter(state, 0);
      }
    });
    filters.append(filter, this.buildTypeFilter(doc, state), this.buildColorFilter(doc));

    const toolbar = doc.createElement("div");
    toolbar.className = "ac-toolbars";
    toolbar.append(bar, filters);
    return toolbar;
  }

  /** Apply the filter box's text after `delay` ms, restarting on each call. */
  private scheduleFilter(state: PanelState, delay: number): void {
    if (this.filterTimer !== null) {
      clearTimeout(this.filterTimer);
    }
    this.filterTimer = setTimeout(() => {
      this.filterTimer = null;
      if (state.filter !== state.filterDraft) {
        state.filter = state.filterDraft;
        this.refresh();
      }
    }, delay);
  }

  /**
   * Colour toggles. Each one is independent (any combination can be on), and
   * × clears them all. The filter is panel-wide, so it holds while moving
   * between items until it is cleared.
   */
  private buildColorFilter(doc: Document): HTMLElement {
    const group = doc.createElement("span");
    group.className = "ac-colorfilter";
    for (const { label, hex } of COLOR_FILTERS) {
      const active = this.colorFilter.has(hex);
      const element = doc.createElement("button");
      element.className = active ? "ac-colorbutton ac-active" : "ac-colorbutton";
      element.style.setProperty("--ac-color", `#${hex}`);
      element.title = active ? `Stop showing only ${label}` : `Show ${label}`;
      element.setAttribute("aria-pressed", String(active));
      element.addEventListener("click", () => {
        if (this.colorFilter.has(hex)) {
          this.colorFilter.delete(hex);
        } else {
          this.colorFilter.add(hex);
        }
        this.refresh();
      });
      group.append(element);
    }
    const clear = doc.createElement("button");
    clear.className = "ac-button ac-colorclear";
    clear.textContent = "×";
    clear.title = "Show all colors";
    clear.disabled = this.colorFilter.size === 0;
    clear.addEventListener("click", () => {
      this.colorFilter.clear();
      this.refresh();
    });
    group.append(clear);
    return group;
  }

  /**
   * Annotation-type filter. Highlights and underlines look alike once they are
   * reduced to a row of text, so this is the way to look at one kind at a time;
   * each row also carries a type mark for the same reason.
   */
  private buildTypeFilter(doc: Document, state: PanelState): HTMLElement {
    const select = doc.createElement("select");
    select.className = "ac-typefilter";
    select.title = "Show only one annotation type";

    const option = (value: string, label: string): HTMLOptionElement => {
      const element = doc.createElement("option");
      element.value = value;
      element.textContent = label;
      return element;
    };
    select.append(option("", "All types"));
    for (const type of ANNOTATION_TYPES) {
      const label = `${TYPE_MARKS[type] ?? ""} ${type[0].toUpperCase()}${type.slice(1)}`;
      select.append(option(type, label.trim()));
    }
    select.value = state.types.size === 1 ? [...state.types][0] : "";
    select.addEventListener("change", () => {
      state.types = select.value.length === 0 ? new Set() : new Set([select.value]);
      this.refresh();
    });
    return select;
  }

  private selectedFolderPaths(
    state: PanelState,
    records: readonly AnnotationRecord[],
  ): FolderPath[] {
    const selected = [...state.selection]
      .filter((key) => key.startsWith(FOLDER_PREFIX))
      .map((key) => keyToPath(key.slice(FOLDER_PREFIX.length)));
    return selected.length > 0 ? selected : collectExistingPaths(records, getTagPrefix());
  }

  private buildFolder(
    doc: Document,
    item: Zotero.Item,
    state: PanelState,
    folder: FolderNode,
    byId: Readonly<Record<string, AnnotationRecord>>,
  ): HTMLElement {
    const container = doc.createElement("div");
    container.className = "ac-folder";
    container.dataset.key = folder.key;

    const row = doc.createElement("div");
    row.className = "ac-folder-row";
    row.dataset.key = folder.key;
    row.setAttribute("draggable", "true");

    // A folder can be collapsed whenever it hides something — its own
    // annotations count no less than a subfolder's — so leaf folders (direct
    // annotations, no child folders) get a working twisty too.
    const canToggle = folder.hasChildren || folder.directCount > 0;
    row.append(this.buildTwisty(doc, state, folder.key, canToggle, folder.collapsed));

    const name = doc.createElement("span");
    name.className = "ac-folder-name";
    name.textContent = folder.name;
    row.append(name);

    // The sticky folder is where this item's new annotations land, so it is
    // worth marking rather than leaving to memory.
    if (this.isSticky(state, folder.key)) {
      const pin = doc.createElement("span");
      pin.className = "ac-sticky";
      pin.textContent = "📌";
      pin.title = "New annotations on this item are filed here";
      row.append(pin);
    }

    const swatches = doc.createElement("span");
    swatches.className = "ac-swatches";
    for (const color of folder.colors.slice(0, 5)) {
      const dot = doc.createElement("span");
      dot.className = "ac-swatch";
      dot.style.backgroundColor = color;
      swatches.append(dot);
    }

    const count = doc.createElement("span");
    count.className = "ac-count";
    count.textContent = String(folder.totalCount);

    row.append(swatches, count);
    row.addEventListener("click", () => {
      const key = `${FOLDER_PREFIX}${folder.key}`;
      if (state.selection.has(key)) {
        state.selection.delete(key);
      } else {
        state.selection.add(key);
      }
      this.refreshSelection(item, state);
    });
    if (state.selection.has(`${FOLDER_PREFIX}${folder.key}`)) {
      row.classList.add("ac-selected");
    }
    row.addEventListener("contextmenu", (event) => {
      event.preventDefault();
      this.folderMenu(doc, event, item, state, folder);
    });
    row.addEventListener("dragstart", (event) => {
      writeDrag(event.dataTransfer, { ids: [], sourceKey: null, folderKey: folder.key });
    });
    this.makeDropTarget(row, item, state, folder.path);

    container.append(row);

    const children = doc.createElement("div");
    children.className = "ac-children";
    for (const child of folder.children) {
      children.append(this.buildFolder(doc, item, state, child, byId));
    }
    if (!folder.collapsed) {
      for (const id of folder.annotationIds) {
        const annotation = byId[id];
        if (annotation !== undefined) {
          children.append(
            this.buildAnnotation(doc, item, state, annotation, folder.path),
          );
        }
      }
    }
    container.append(children);
    return container;
  }

  private buildTwisty(
    doc: Document,
    state: PanelState,
    key: string,
    canToggle: boolean,
    collapsed: boolean,
  ): HTMLElement {
    const twisty = doc.createElement("span");
    twisty.className = "ac-twisty";
    twisty.textContent = canToggle ? (collapsed ? "›" : "⌄") : "";
    if (canToggle) {
      twisty.addEventListener("click", (event) => {
        event.stopPropagation();
        toggleCollapse(state, key);
        this.refresh();
      });
    }
    return twisty;
  }

  private buildUngrouped(
    doc: Document,
    item: Zotero.Item,
    state: PanelState,
    annotations: readonly AnnotationRecord[],
    collapsed: boolean,
  ): HTMLElement {
    const container = doc.createElement("div");
    container.className = "ac-folder ac-ungrouped";

    const row = doc.createElement("div");
    row.className = "ac-folder-row";
    row.append(
      this.buildTwisty(doc, state, UNGROUPED_KEY, annotations.length > 0, collapsed),
    );
    const name = doc.createElement("span");
    name.className = "ac-folder-name";
    // Derived at render time from the absence of a prefixed tag — never a tag.
    name.textContent = "Ungrouped";
    const count = doc.createElement("span");
    count.className = "ac-count";
    count.textContent = String(annotations.length);
    row.append(name, count);
    container.append(row);

    const children = doc.createElement("div");
    children.className = "ac-children";
    if (!collapsed) {
      for (const annotation of annotations) {
        children.append(this.buildAnnotation(doc, item, state, annotation, null));
      }
    }
    container.append(children);
    return container;
  }

  private buildAnnotation(
    doc: Document,
    item: Zotero.Item,
    state: PanelState,
    annotation: AnnotationRecord,
    folderPath: FolderPath | null,
  ): HTMLElement {
    const row = doc.createElement("div");
    row.className = "ac-annotation";
    row.dataset.id = annotation.id;
    row.setAttribute("draggable", "true");
    if (state.selection.has(annotation.id)) {
      row.classList.add("ac-selected");
    }

    const swatch = doc.createElement("span");
    swatch.className = "ac-swatch";
    swatch.style.backgroundColor = annotation.color;

    const mark = doc.createElement("span");
    mark.className = "ac-type";
    mark.textContent = TYPE_MARKS[annotation.type.toLowerCase()] ?? "•";
    mark.title = annotation.type;

    const text = doc.createElement("span");
    text.className = "ac-annotation-text";
    const fullText =
      annotation.text.length > 0
        ? annotation.text
        : annotation.comment.length > 0
          ? annotation.comment
          : `(${annotation.type})`;
    // The row shows only the first 50 characters; the tooltip keeps the full text.
    text.textContent = truncateRowText(fullText);
    if (text.textContent !== fullText) text.title = fullText;

    const page = doc.createElement("span");
    page.className = "ac-page";
    page.textContent = formatRowPage(annotation.pageLabel);

    row.append(swatch, mark, text, page);

    row.addEventListener("click", (event) => {
      // Shift extends a contiguous range from the anchor; Command (macOS) or
      // Ctrl (elsewhere) adds or removes one row.
      const kind = clickKind(event, Zotero.isMac);
      state.selection = clickSelection(
        state.selection,
        state.visibleOrder,
        state.lastClickedId,
        annotation.id,
        kind,
      );
      if (kind !== "range") {
        state.lastClickedId = annotation.id;
      }
      state.cursorId = annotation.id;
      // Selection only — repainting classes keeps this row alive so the second
      // half of a double click still lands on it.
      this.refreshSelection(item, state);
      if (kind === "plain" && getNavigateOnClick()) {
        this.scheduleNavigate(item, annotation.id);
      } else {
        // A navigate scheduled by the FIRST (unmodified) click is still
        // pending here. Letting it fire moved the reader to that one
        // annotation, and the reader-selection watcher then collapsed the range
        // straight back to it — the range flashed and vanished.
        this.cancelNavigate();
      }
    });
    row.addEventListener("dblclick", () => {
      this.cancelNavigate();
      void this.commands.run(
        "Copy",
        () => this.commands.copyAnnotations(item, [annotation.id]),
        { refresh: false },
      );
    });
    row.addEventListener("contextmenu", (event) => {
      event.preventDefault();
      this.annotationMenu(doc, event, item, state, annotation);
    });
    row.addEventListener("dragstart", (event) => {
      const ids = state.selection.has(annotation.id)
        ? selectedAnnotationIds(state.selection, state.visibleOrder)
        : [annotation.id];
      writeDrag(event.dataTransfer, {
        ids,
        sourceKey: folderPath === null ? null : pathKey(folderPath),
        folderKey: null,
      });
    });
    return row;
  }

  // -------------------------------------------------------------- interaction

  /**
   * Hold the jump-to-annotation briefly: a double click is two clicks, and
   * navigating on the first one would fight the copy the second one triggers.
   */
  private scheduleNavigate(item: Zotero.Item, annotationKey: string): void {
    this.cancelNavigate();
    this.clickTimer = setTimeout(() => {
      this.clickTimer = null;
      void this.commands.run(
        "Opening the annotation",
        () => this.navigateAlways(item, annotationKey),
        { refresh: false },
      );
    }, DOUBLE_CLICK_MS);
  }

  private cancelNavigate(): void {
    if (this.clickTimer !== null) {
      clearTimeout(this.clickTimer);
      this.clickTimer = null;
    }
  }

  /**
   * Right-click on an annotation. Inside the selection the menu acts on every
   * selected annotation; outside it, that row is selected alone first. Offers
   * Copy and Delete, then every folder to add the annotations to.
   */
  private annotationMenu(
    doc: Document,
    event: MouseEvent,
    item: Zotero.Item,
    state: PanelState,
    annotation: AnnotationRecord,
  ): void {
    const target = contextMenuTargets(state.selection, state.visibleOrder, annotation.id);
    if (target.selection !== null) {
      state.selection = target.selection;
      state.lastClickedId = annotation.id;
      state.cursorId = annotation.id;
      this.refreshSelection(item, state);
    }
    const ids = target.ids;
    const count = ids.length === 1 ? "" : ` ${ids.length} Annotations`;
    // Includes folders created in this session that hold nothing yet — they
    // have no tag, so a tag-only listing left them out of this menu entirely.
    const paths = this.pathsFor(item);
    const run = (what: string, task: () => Promise<unknown>) => (): void => {
      void this.commands.run(what, task);
    };
    const entries: PopupMenuItem[] = [
      {
        label: `Copy${count}`,
        onCommand: () =>
          void this.commands.run("Copy", () => this.commands.copyAnnotations(item, ids), {
            refresh: false,
          }),
      },
      {
        label: `Delete${count}…`,
        onCommand: run("Delete", () => this.commands.deleteAnnotations(item, ids)),
      },
      { label: "", separator: true },
      ...paths.map((path) => ({
        label: `Add to: ${path.join(FLAT_SEPARATOR)}`,
        onCommand: run("Add to group", () =>
          this.commands.assignToFolder(item, ids, path),
        ),
      })),
      {
        label:
          paths.length > 0 ? "Add to new folder…" : "Add to new folder… (no folders yet)",
        onCommand: run("New folder", () => this.commands.createFolder(item, [], ids)),
      },
    ];
    openPopupMenu(doc, event, entries);
  }

  private async navigateAlways(item: Zotero.Item, annotationKey: string): Promise<void> {
    const annotation = this.load(item).itemsByKey.get(annotationKey);
    if (annotation === undefined) {
      return;
    }
    if (!(await openAndNavigate(annotation))) {
      this.commands.error("Could not open the annotation in a reader.");
      return;
    }
    this.refocusSoon(item);
  }

  private makeDropTarget(
    row: HTMLElement,
    item: Zotero.Item,
    state: PanelState,
    target: FolderPath,
  ): void {
    // dragenter/dragleave also fire when the pointer crosses a child element,
    // so the highlight is reference-counted instead of toggled.
    let depth = 0;
    const clear = (): void => {
      depth = 0;
      row.classList.remove("ac-droptarget");
    };
    row.addEventListener("dragenter", (event) => {
      event.preventDefault();
      depth += 1;
      row.classList.add("ac-droptarget");
    });
    row.addEventListener("dragover", (event) => {
      // Without preventDefault on every dragover Gecko refuses the drop
      // outright, which is what made folder-onto-folder nesting a no-op.
      event.preventDefault();
      event.stopPropagation();
      if (event.dataTransfer !== null) {
        event.dataTransfer.dropEffect = this.isAddModifier(event) ? "copy" : "move";
      }
      row.classList.add("ac-droptarget");
    });
    row.addEventListener("dragleave", () => {
      depth -= 1;
      if (depth <= 0) {
        clear();
      }
    });
    row.addEventListener("drop", (event) => {
      event.preventDefault();
      event.stopPropagation();
      clear();
      const payload: DragPayload | null = readDrag(event.dataTransfer);
      if (payload !== null) {
        const addOnly = this.isAddModifier(event);
        void this.commands.run("Drop", () =>
          this.commands.handleDrop(item, payload, target, addOnly),
        );
      }
    });
  }

  /** Command-drag on macOS, Alt-drag elsewhere: ADD without removing. */
  private isAddModifier(event: DragEvent): boolean {
    return Zotero.isMac ? event.metaKey : event.altKey;
  }

  private folderMenu(
    doc: Document,
    event: MouseEvent,
    item: Zotero.Item,
    state: PanelState,
    folder: FolderNode,
  ): void {
    const isSticky = this.isSticky(state, folder.key);
    // Every folder except this one and its own descendants is a legal new
    // parent; "Top level" un-nests. This is the menu-driven twin of dragging a
    // folder onto another folder.
    const destinations = this.pathsFor(item).filter(
      (path) =>
        pathKey(path) !== folder.key && !pathKey(path).startsWith(`${folder.key}/`),
    );
    const run = (what: string, task: () => Promise<unknown> | unknown) => (): void => {
      void this.commands.run(what, task);
    };
    openPopupMenu(doc, event, [
      {
        label: "Rename…",
        onCommand: run("Rename", () => this.commands.renameFolder(item, folder.path)),
      },
      {
        label: "New subfolder…",
        onCommand: run("New folder", () => this.commands.createFolder(item, folder.path)),
      },
      {
        label: "Move to top level",
        disabled: folder.path.length === 1,
        onCommand: run("Move folder", () =>
          this.commands.moveFolder(item, folder.path, []),
        ),
      },
      ...destinations.map((path) => ({
        label: `Move into: ${path.join(FLAT_SEPARATOR)}`,
        onCommand: run("Move folder", () =>
          this.commands.moveFolder(item, folder.path, path),
        ),
      })),
      {
        label: "Delete folder",
        onCommand: run("Delete folder", () =>
          this.commands.deleteFolder(item, folder.path),
        ),
      },
      {
        label: isSticky ? "Unpin sticky group" : "Pin as sticky group",
        onCommand: run("Sticky group", () =>
          this.commands.setSticky(item, isSticky ? null : folder.path),
        ),
      },
    ]);
  }

  /** Remove annotations from one folder (used by the reader menu too). */
  removeFromFolder(
    item: Zotero.Item,
    ids: readonly string[],
    path: FolderPath,
  ): Promise<void> {
    return this.commands.run("Remove from folder", () =>
      this.commands.removeFromFolder(item, ids, path),
    );
  }
}
