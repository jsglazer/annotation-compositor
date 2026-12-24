/**
 * Lifecycle hooks. This is the boundary where the Zotero globals enter the
 * plugin: everything below `src/core/` receives plain data instead.
 */
import { keyToPath } from "./core/path.js";
import type { FolderPath } from "./core/types.js";
import { assignAnnotations } from "./core/rewrite.js";
import { ReaderMenuAdapter } from "./adapters/contextMenu.js";
import type { ReaderMenuTarget } from "./adapters/contextMenu.js";
import { alert } from "./adapters/dialogs.js";
import { getAnnotationItems } from "./adapters/annotations.js";
import { resolveLegacyItemKey } from "./adapters/itemScope.js";
import Addon from "./addon.js";
import { assignNewAnnotations } from "./modules/autoAssign.js";
import { NotifierService } from "./modules/notifier.js";
import { GroupsPanel } from "./modules/panel.js";
import {
  PREF_KEYS,
  SYNCED_PREF_KEYS,
  getPersistedStickyGroups,
  getPinGroupsPanel,
  getWarningAcknowledged,
  migrateItemColorRules,
  migratePersistedStickyGroups,
  setPersistedStickyGroups,
  setTemplatesFolder,
  setWarningAcknowledged,
} from "./modules/prefs.js";
import { SettingsSync } from "./modules/settingsSync.js";
import { reportFailure, safeRun } from "./modules/safeRun.js";
import {
  chooseTemplatesFolder,
  fillTemplateMenu,
  openTemplatesFolder,
} from "./modules/templateService.js";

let addon: Addon | null = null;
let settingsSync: SettingsSync | null = null;
/** Pref-observer handles, so the observers are removed again on shutdown. */
let prefObservers: symbol[] = [];

/**
 * The item the reader context menu is acting on, resolved from an annotation
 * in the READER's library — a group-library PDF's annotation keys mean
 * nothing in My Library. Falls back to My Library only when the reader's
 * library could not be determined.
 */
function itemForAnnotations(target: ReaderMenuTarget): Zotero.Item | null {
  const libraryID = target.libraryID ?? Zotero.Libraries.userLibraryID;
  for (const annotation of getAnnotationItems(libraryID, target.keys).values()) {
    const attachment = annotation.parentItem;
    if (attachment !== undefined) {
      return attachment.parentItem ?? attachment;
    }
  }
  return null;
}

function buildAddon(): Addon {
  return new Addon((self) => {
    const panel = new GroupsPanel({
      service: self.service,
      sticky: self.sticky,
      exportItem: (item, paths, options) => self.exports.run(item, paths, options),
    });

    const readerMenu = new ReaderMenuAdapter({
      pathsFor: (target): FolderPath[] => {
        const item = itemForAnnotations(target);
        // The panel's listing, not the raw tag listing: it also carries the
        // folders created in this session that hold nothing yet.
        return item === null ? [] : panel.pathsFor(item);
      },
      recentsFor: (target): string[] => {
        const item = itemForAnnotations(target);
        return item === null ? [] : panel.recentsFor(item);
      },
      assign: async (target, path): Promise<void> => {
        const item = itemForAnnotations(target);
        if (item === null) {
          // Used to return silently, so the menu looked like it had worked.
          alert(
            "Annotation Compositor",
            "Could not find the item these annotations belong to, so nothing was added to the group.",
          );
          return;
        }
        const outcome = await self.service.mutate(item, "pre-assign", (records, prefix) =>
          assignAnnotations(records, prefix, target.keys, path, { mode: "add" }),
        );
        if (!outcome.ok) {
          alert("Annotation Compositor", outcome.error ?? "Assignment failed.");
          return;
        }
        panel.refresh();
      },
    });

    const notifier = new NotifierService(self.guard, {
      onRefresh: () => panel.refresh(),
      onAnnotationsCreated: (annotations) =>
        assignNewAnnotations(self.service, self.sticky, annotations),
    });

    return { panel, notifier, readerMenu };
  });
}

/**
 * Push the settings up whenever one of them changes. Every synced pref gets its
 * own observer; the sync itself is debounced, so a burst of edits in the
 * preferences pane still produces a single write.
 */
function registerPrefObservers(sync: SettingsSync): void {
  const watched: [string, () => void][] = [
    ...SYNCED_PREF_KEYS.map((key): [string, () => void] => [
      key,
      () => sync.schedulePush(),
    ]),
    [PREF_KEYS.syncSettings, () => void sync.onToggle()],
  ];
  for (const [key, onChange] of watched) {
    try {
      prefObservers.push(Zotero.Prefs.registerObserver(key, onChange, true) as symbol);
    } catch {
      // A pref that cannot be observed simply syncs on the next shutdown flush.
    }
  }
}

function unregisterPrefObservers(): void {
  for (const id of prefObservers) {
    try {
      Zotero.Prefs.unregisterObserver(id);
    } catch {
      // Already gone.
    }
  }
  prefObservers = [];
}

/** Called from `bootstrap.js` once Zotero is ready. */
export async function onStartup(rootURI: string): Promise<void> {
  await Zotero.initializationPromise;
  addon = buildAddon();
  addon.data.rootURI = rootURI;
  // The toolkit facade is exposed as a sandbox global so UI code can reach it
  // without threading it through every constructor.
  (globalThis as unknown as { ztoolkit: Addon["toolkit"] }).ztoolkit = addon.toolkit;

  // Adopt any settings synced from another machine BEFORE anything reads a
  // pref, so the first render already uses them.
  settingsSync = new SettingsSync();
  await settingsSync.start();
  registerPrefObservers(settingsSync);

  // Per-item state is keyed `${libraryID}/${key}` since 1.0.16; re-key what
  // earlier versions stored under the bare item key. Best-effort.
  try {
    migratePersistedStickyGroups(resolveLegacyItemKey);
    migrateItemColorRules(resolveLegacyItemKey);
  } catch (error) {
    reportFailure("Migrating per-item settings", error, false);
  }

  // adopt(), not set(): loading the stored map must not immediately write it
  // back out again.
  addon.sticky.adopt(getPersistedStickyGroups());

  addon.panel.register();
  addon.notifier.register();
  addon.readerMenu.register();
  addon.readerSelection.register();
  addon.data.initialized = true;

  // Zotero's own "pin a section" feature, applied to our Groups panel so it
  // is the default item-pane view instead of Info. This pref reaches the
  // library tab only; the panel pins itself in PDF tabs (adapters/defaultPane). A single global pref, so
  // this is opt-out (see the "pinGroupsPanel" preference). It must hold the
  // pane ID Zotero registered (namespaced with the plugin ID), not SECTION_ID —
  // the bare ID matches no pane, so Zotero just cleared the pin again.
  const paneID = addon.panel.paneID;
  if (getPinGroupsPanel() && paneID !== null) {
    Zotero.Prefs.set("pinnedPane", paneID);
  }

  // Unregistered automatically by Zotero when the plugin shuts down.
  Promise.resolve(
    Zotero.PreferencePanes.register({
      pluginID: "annotation-compositor@jsglazer.com",
      src: rootURI + "chrome/content/preferences.xhtml",
      label: "Annotation Compositor",
      image: "chrome://annotationcompositor/content/icons/icon-20.svg",
    }),
  ).catch((error: unknown) =>
    reportFailure("Registering the settings pane", error, false),
  );

  if (!getWarningAcknowledged()) {
    alert(
      "Annotation Compositor",
      [
        "Folder membership is stored as tags on your annotations.",
        "",
        'Zotero\'s "Delete Automatic Tags in This Library" command removes automatic tags in bulk. Group tags are stored as AUTOMATIC tags by default, so that command would remove them too. To protect them, switch to manual tags in Settings → Annotation Compositor; this affects newly written tags only.',
        "",
        "A snapshot is written before every change, and “Restore previous grouping…” (Settings → Annotation Compositor) can put the structure back.",
      ].join("\n"),
    );
    setWarningAcknowledged(true);
  }
}

/** Called from `bootstrap.js` on disable/uninstall/app shutdown. */
export function onShutdown(): void {
  if (addon === null) {
    return;
  }
  setPersistedStickyGroups(addon.sticky.toJSON());
  unregisterPrefObservers();
  settingsSync?.unregister();
  settingsSync = null;
  addon.notifier.unregister();
  addon.readerMenu.unregister();
  addon.readerMenu.resetProbe();
  addon.readerSelection.unregister();
  addon.panel.unregister();
  addon.sticky.clear();
  addon.guard.reset();
  // Removes every element and listener the toolkit is tracking.
  addon.toolkit.unregisterAll();
  addon.data.alive = false;
  addon.data.initialized = false;
  delete (globalThis as unknown as { ztoolkit?: unknown }).ztoolkit;
  delete (Zotero as unknown as { AnnotationCompositor?: unknown }).AnnotationCompositor;
  addon = null;
}

/** Re-render when a new main window appears. */
export function onMainWindowLoad(): void {
  addon?.panel.refresh();
}

export function onMainWindowUnload(): void {
  addon?.panel.refresh();
}

/**
 * The item the user is looking at in the main window: the parent of the PDF
 * open in the current reader tab, else the first selected library item.
 */
function currentItem(): Zotero.Item | null {
  const win = Zotero.getMainWindow() as unknown as {
    Zotero_Tabs?: { selectedID: string; selectedType: string };
    ZoteroPane?: { getSelectedItems(): Zotero.Item[] };
  };
  const tabs = win.Zotero_Tabs;
  if (tabs !== undefined && tabs.selectedType !== "library") {
    const reader = Zotero.Reader.getByTabID(tabs.selectedID);
    const attachment =
      reader?.itemID === undefined ? false : Zotero.Items.get(reader.itemID);
    if (attachment) {
      return attachment.parentItem ?? attachment;
    }
  }
  const selected = win.ZoteroPane?.getSelectedItems() ?? [];
  const item = selected.find((entry) => entry.isRegularItem() || entry.isAttachment());
  return item ?? null;
}

/**
 * "Restore previous grouping…" in the plugin's settings pane. It used to be a
 * panel toolbar button; from the settings pane it acts on whatever item is
 * current in the main window.
 */
export async function onRestoreFromPrefs(): Promise<void> {
  if (addon === null) {
    return;
  }
  const item = currentItem();
  if (item === null) {
    alert(
      "Restore grouping",
      "Select an item in your library (or open its PDF) first, then click Restore again.",
    );
    return;
  }
  try {
    if (await addon.restores.run(item)) {
      addon.panel.refresh();
    }
  } catch (error) {
    reportFailure("Restore grouping", error);
    addon.panel.refresh();
  }
}

/** The settings pane opened: add the user's own templates to the template list. */
export function onPrefsLoad(doc: Document): Promise<void> {
  return safeRun(() => fillTemplateMenu(doc), { what: "Listing your templates" });
}

/** The templates-folder buttons in the settings pane. */
export function onTemplatesFolderCommand(
  command: "choose" | "open" | "clear",
  doc: Document,
): Promise<void> {
  return safeRun(
    async () => {
      if (command === "choose") {
        await chooseTemplatesFolder();
      } else if (command === "open") {
        await openTemplatesFolder();
      } else {
        setTemplatesFolder("");
      }
      await fillTemplateMenu(doc);
    },
    { what: "Changing the templates folder" },
  );
}

/** Exposed for the "expand a stored folder key" path in tests and the console. */
export { keyToPath };

export function getAddon(): Addon | null {
  return addon;
}
