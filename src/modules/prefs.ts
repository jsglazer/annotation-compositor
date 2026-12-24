/**
 * Typed preference access. One module owns the pref keys and their defaults;
 * nothing else reads `Zotero.Prefs` directly.
 */
import { normalizePrefix } from "../core/path.js";
import {
  DEFAULT_ENTRY_FORMAT,
  normalizeLabelFilterMode,
  parseLabelList,
} from "../core/entryFormat.js";
import type { LabelFilter } from "../core/entryFormat.js";
import { DEFAULT_TEX_PREAMBLE } from "../core/texPreamble.js";
import { migrateKeyedMap } from "../core/itemScope.js";
import { TAG_TYPE_AUTOMATIC, TAG_TYPE_MANUAL } from "../core/types.js";
import type { ColorRule, FolderPath, TagType } from "../core/types.js";

const BRANCH = "extensions.zotero.annotationcompositor";

export const PREF_KEYS = {
  tagPrefix: `${BRANCH}.tagPrefix`,
  tagType: `${BRANCH}.tagType`,
  navigateOnClick: `${BRANCH}.navigateOnClick`,
  arrowKeysScroll: `${BRANCH}.arrowKeysScroll`,
  persistStickyGroup: `${BRANCH}.persistStickyGroup`,
  // Keyed by item key. The old `stickyGroups` pref was keyed by reader tab id;
  // a fresh key retires that data rather than re-importing pins that point at
  // recycled tab ids.
  stickyGroups: `${BRANCH}.stickyGroupsByItem`,
  libraryColorRules: `${BRANCH}.libraryColorRules`,
  itemColorRules: `${BRANCH}.itemColorRules`,
  templateId: `${BRANCH}.templateId`,
  includeSubfolders: `${BRANCH}.includeSubfolders`,
  includeUngrouped: `${BRANCH}.includeUngrouped`,
  warningAcknowledged: `${BRANCH}.warningAcknowledged`,
  useCustomSelectionColor: `${BRANCH}.useCustomSelectionColor`,
  selectionColor: `${BRANCH}.selectionColor`,
  stickyOnCreate: `${BRANCH}.stickyOnCreate`,
  syncSettings: `${BRANCH}.syncSettings`,
  pinGroupsPanel: `${BRANCH}.pinGroupsPanel`,
  entryFormat: `${BRANCH}.entryFormat`,
  labelFilterMode: `${BRANCH}.labelFilterMode`,
  labelFilter: `${BRANCH}.labelFilter`,
  texPageBreak: `${BRANCH}.texPageBreak`,
  texPreamble: `${BRANCH}.texPreamble`,
  // Local only, never synced: the same folder has a different path per machine.
  templatesFolder: `${BRANCH}.templatesFolder`,
  // Local only, never synced: when a synced pref last changed without the
  // change having reached the settings note yet (0 = nothing pending).
  syncPendingSince: `${BRANCH}.syncPendingSince`,
} as const;

/** Zotero's local HTTP server port (Zotero's own pref, default 23119). */
const HTTP_SERVER_PORT_PREF = "extensions.zotero.httpServer.port";
export const DEFAULT_HTTP_SERVER_PORT = 23119;

/**
 * The prefs that travel between machines via Zotero's synced settings.
 *
 * Deliberately excluded: `stickyGroups` (a local working state, not a setting),
 * `warningAcknowledged` (a per-install first-run notice) and `templatesFolder`
 * (a path on this machine).
 */
export const SYNCED_PREF_KEYS = [
  PREF_KEYS.tagPrefix,
  PREF_KEYS.tagType,
  PREF_KEYS.navigateOnClick,
  PREF_KEYS.arrowKeysScroll,
  PREF_KEYS.persistStickyGroup,
  PREF_KEYS.libraryColorRules,
  PREF_KEYS.itemColorRules,
  PREF_KEYS.templateId,
  PREF_KEYS.includeSubfolders,
  PREF_KEYS.includeUngrouped,
  PREF_KEYS.useCustomSelectionColor,
  PREF_KEYS.selectionColor,
  PREF_KEYS.stickyOnCreate,
  PREF_KEYS.pinGroupsPanel,
  PREF_KEYS.entryFormat,
  PREF_KEYS.labelFilterMode,
  PREF_KEYS.labelFilter,
  PREF_KEYS.texPageBreak,
  PREF_KEYS.texPreamble,
] as const;

export const DEFAULT_TAG_PREFIX = "grp";
export const DEFAULT_SELECTION_COLOR = "#2ea8e5";

function readString(key: string, fallback: string): string {
  const value = Zotero.Prefs.get(key, true);
  return typeof value === "string" && value.length > 0 ? value : fallback;
}

function readBool(key: string, fallback: boolean): boolean {
  const value = Zotero.Prefs.get(key, true);
  return typeof value === "boolean" ? value : fallback;
}

function readJSON<T>(key: string, fallback: T): T {
  const raw = Zotero.Prefs.get(key, true);
  if (typeof raw !== "string" || raw.length === 0) {
    return fallback;
  }
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

/** The configured tag prefix, normalised. Never changed silently. */
export function getTagPrefix(): string {
  const result = normalizePrefix(readString(PREF_KEYS.tagPrefix, DEFAULT_TAG_PREFIX));
  return result.ok && result.value !== undefined ? result.value : DEFAULT_TAG_PREFIX;
}

export function setTagPrefix(prefix: string): void {
  Zotero.Prefs.set(PREF_KEYS.tagPrefix, prefix, true);
}

/**
 * Group tags are AUTOMATIC (type 1) by default (see `addon/prefs.js`), which
 * Zotero's "Delete Automatic Tags in This Library" removes in bulk; the pref
 * can switch them to MANUAL (type 0), which that command ignores.
 */
export function getTagType(): TagType {
  const value = Zotero.Prefs.get(PREF_KEYS.tagType, true);
  return value === 1 || value === "1" ? TAG_TYPE_AUTOMATIC : TAG_TYPE_MANUAL;
}

export function setTagType(tagType: TagType): void {
  Zotero.Prefs.set(PREF_KEYS.tagType, tagType, true);
}

export function getNavigateOnClick(): boolean {
  return readBool(PREF_KEYS.navigateOnClick, true);
}

/** Whether Up/Down scroll the panel (true) or move the selection (false, the default). */
export function getArrowKeysScroll(): boolean {
  return readBool(PREF_KEYS.arrowKeysScroll, false);
}

export function getPersistStickyGroup(): boolean {
  return readBool(PREF_KEYS.persistStickyGroup, true);
}

export function getLibraryColorRules(): ColorRule[] {
  return readJSON<ColorRule[]>(PREF_KEYS.libraryColorRules, []);
}

export function setLibraryColorRules(rules: readonly ColorRule[]): void {
  Zotero.Prefs.set(PREF_KEYS.libraryColorRules, JSON.stringify(rules), true);
}

/**
 * Per-item colour rules, keyed by library-qualified item key
 * (`${libraryID}/${key}`). Rules written by 1.0.15 and earlier under the bare
 * key are still honoured via `legacyKey` until {@link migrateItemColorRules}
 * re-keys them.
 */
export function getItemColorRules(scopedKey: string, legacyKey?: string): ColorRule[] {
  const all = readJSON<Record<string, ColorRule[]>>(PREF_KEYS.itemColorRules, {});
  return all[scopedKey] ?? (legacyKey === undefined ? undefined : all[legacyKey]) ?? [];
}

export function setItemColorRules(scopedKey: string, rules: readonly ColorRule[]): void {
  const all = readJSON<Record<string, ColorRule[]>>(PREF_KEYS.itemColorRules, {});
  if (rules.length === 0) {
    delete all[scopedKey];
  } else {
    all[scopedKey] = [...rules];
  }
  Zotero.Prefs.set(PREF_KEYS.itemColorRules, JSON.stringify(all), true);
}

/** Re-key bare-key per-item colour rules (see `core/itemScope.ts`). */
export function migrateItemColorRules(
  resolve: (bareKey: string) => string | null,
): boolean {
  const all = readJSON<Record<string, ColorRule[]>>(PREF_KEYS.itemColorRules, {});
  const { map, changed } = migrateKeyedMap(all, resolve);
  if (changed) {
    Zotero.Prefs.set(PREF_KEYS.itemColorRules, JSON.stringify(map), true);
  }
  return changed;
}

/**
 * Sticky folder per library-qualified item key, persisted only when the pref
 * says so. Bare keys from 1.0.15 and earlier are re-keyed via `resolve`.
 */
export function migratePersistedStickyGroups(
  resolve: (bareKey: string) => string | null,
): boolean {
  if (!getPersistStickyGroup()) {
    return false;
  }
  const stored = readJSON<Record<string, FolderPath>>(PREF_KEYS.stickyGroups, {});
  const { map, changed } = migrateKeyedMap(stored, resolve);
  if (changed) {
    Zotero.Prefs.set(PREF_KEYS.stickyGroups, JSON.stringify(map), true);
  }
  return changed;
}

/** Sticky folder per item key, persisted only when the pref says so. */
export function getPersistedStickyGroups(): Record<string, FolderPath> {
  return getPersistStickyGroup()
    ? readJSON<Record<string, FolderPath>>(PREF_KEYS.stickyGroups, {})
    : {};
}

export function setPersistedStickyGroups(groups: Record<string, FolderPath>): void {
  if (getPersistStickyGroup()) {
    Zotero.Prefs.set(PREF_KEYS.stickyGroups, JSON.stringify(groups), true);
  }
}

export function getTemplateId(): string {
  return readString(PREF_KEYS.templateId, "markdown");
}

export function setTemplateId(id: string): void {
  Zotero.Prefs.set(PREF_KEYS.templateId, id, true);
}

/** Folder holding the user's own `.liquid` templates; `null` until one is picked. */
export function getTemplatesFolder(): string | null {
  const folder = readString(PREF_KEYS.templatesFolder, "");
  return folder.length > 0 ? folder : null;
}

export function setTemplatesFolder(folder: string): void {
  Zotero.Prefs.set(PREF_KEYS.templatesFolder, folder, true);
}

export function getIncludeSubfolders(): boolean {
  return readBool(PREF_KEYS.includeSubfolders, true);
}

export function setIncludeSubfolders(value: boolean): void {
  Zotero.Prefs.set(PREF_KEYS.includeSubfolders, value, true);
}

export function getIncludeUngrouped(): boolean {
  return readBool(PREF_KEYS.includeUngrouped, true);
}

export function setIncludeUngrouped(value: boolean): void {
  Zotero.Prefs.set(PREF_KEYS.includeUngrouped, value, true);
}

/** One-line format for each exported annotation (see `core/entryFormat.ts`). */
export function getEntryFormat(): string {
  return readString(PREF_KEYS.entryFormat, DEFAULT_ENTRY_FORMAT);
}

/** Which colour labels an export keeps: none filtered, only these, or all but these. */
export function getLabelFilter(): LabelFilter {
  return {
    mode: normalizeLabelFilterMode(readString(PREF_KEYS.labelFilterMode, "off")),
    labels: parseLabelList(readString(PREF_KEYS.labelFilter, "")),
  };
}

/** TeX exports start every top-level group on a new page. */
export function getTexPageBreak(): boolean {
  return readBool(PREF_KEYS.texPageBreak, false);
}

/** The LaTeX preamble of a TeX export; blank means the shipped default. */
export function getTexPreamble(): string {
  return readString(PREF_KEYS.texPreamble, DEFAULT_TEX_PREAMBLE);
}

export function getUseCustomSelectionColor(): boolean {
  return readBool(PREF_KEYS.useCustomSelectionColor, false);
}

export function setUseCustomSelectionColor(value: boolean): void {
  Zotero.Prefs.set(PREF_KEYS.useCustomSelectionColor, value, true);
}

/** Custom background colour for a selected row in the panel. */
export function getSelectionColor(): string {
  return readString(PREF_KEYS.selectionColor, DEFAULT_SELECTION_COLOR);
}

export function setSelectionColor(color: string): void {
  Zotero.Prefs.set(PREF_KEYS.selectionColor, color, true);
}

/** Whether the "new folder" dialog pre-ticks "pin as this tab's sticky folder". */
export function getStickyOnCreate(): boolean {
  return readBool(PREF_KEYS.stickyOnCreate, false);
}

export function setStickyOnCreate(value: boolean): void {
  Zotero.Prefs.set(PREF_KEYS.stickyOnCreate, value, true);
}

/**
 * Whether this plugin pins its Groups panel as Zotero's default item-pane
 * view (via Zotero's own global `pinnedPane` pref) on every startup,
 * overriding whatever the user pinned themselves in the meantime.
 */
export function getPinGroupsPanel(): boolean {
  return readBool(PREF_KEYS.pinGroupsPanel, true);
}

export function setPinGroupsPanel(value: boolean): void {
  Zotero.Prefs.set(PREF_KEYS.pinGroupsPanel, value, true);
}

/** Whether settings are mirrored into Zotero's synced settings. */
export function getSyncSettings(): boolean {
  return readBool(PREF_KEYS.syncSettings, true);
}

export function setSyncSettings(value: boolean): void {
  Zotero.Prefs.set(PREF_KEYS.syncSettings, value, true);
}

/** Every syncable pref and its current value, for the settings-sync payload. */
export function collectSyncedPrefs(): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of SYNCED_PREF_KEYS) {
    const value = Zotero.Prefs.get(key, true);
    if (value !== undefined) {
      out[key] = value;
    }
  }
  return out;
}

/** Write a settings-sync payload back into the local pref branch. */
export function applySyncedPrefs(values: Readonly<Record<string, unknown>>): number {
  let applied = 0;
  const allowed = new Set<string>(SYNCED_PREF_KEYS);
  for (const [key, value] of Object.entries(values)) {
    // Only keys this version knows about, and only primitives — a hostile or
    // stale payload must never be able to set an arbitrary Zotero pref.
    if (!allowed.has(key)) {
      continue;
    }
    if (
      typeof value !== "string" &&
      typeof value !== "number" &&
      typeof value !== "boolean"
    ) {
      continue;
    }
    if (Zotero.Prefs.get(key, true) !== value) {
      Zotero.Prefs.set(key, value as string | number | boolean, true);
      applied += 1;
    }
  }
  return applied;
}

/** When a synced pref changed without reaching the settings note yet; 0 = none. */
export function getSyncPendingSince(): number {
  const value = Zotero.Prefs.get(PREF_KEYS.syncPendingSince, true);
  // Stored as a string: integer prefs are 32-bit and a ms timestamp is not.
  const parsed = typeof value === "string" ? Number(value) : Number.NaN;
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

export function setSyncPendingSince(value: number): void {
  Zotero.Prefs.set(PREF_KEYS.syncPendingSince, String(Math.max(0, value)), true);
}

/** The port Zotero's local HTTP server listens on. */
export function getHttpServerPort(): number {
  const value = Zotero.Prefs.get(HTTP_SERVER_PORT_PREF, true);
  const port = typeof value === "number" ? value : Number(value);
  return Number.isInteger(port) && port > 0 && port < 65536
    ? port
    : DEFAULT_HTTP_SERVER_PORT;
}

/** First-run warning about "Delete Automatic Tags in This Library". */
export function getWarningAcknowledged(): boolean {
  return readBool(PREF_KEYS.warningAcknowledged, false);
}

export function setWarningAcknowledged(value: boolean): void {
  Zotero.Prefs.set(PREF_KEYS.warningAcknowledged, value, true);
}
