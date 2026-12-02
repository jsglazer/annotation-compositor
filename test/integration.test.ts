/**
 * Integration-style tests for the Zotero-facing modules, against the in-memory
 * stand-in in `zoteroMock.ts` (audit: Test Coverage).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NotifierLoopGuard } from "../src/core/guard.js";
import { assignAnnotations, renameFolder } from "../src/core/rewrite.js";
import { applyTagDiff, NOTIFIER_MARKER } from "../src/adapters/tagWriter.js";
import { ReaderMenuAdapter, readerLibraryID } from "../src/adapters/contextMenu.js";
import {
  StickyGroupRegistry,
  resetProbeWarning,
  selectedAnnotationKey,
} from "../src/adapters/reader.js";
import { colorLabelsEndpoint } from "../src/adapters/colorLabels.js";
import { resolveLegacyItemKey } from "../src/adapters/itemScope.js";
import { GroupService } from "../src/modules/groupService.js";
import { NotifierService } from "../src/modules/notifier.js";
import { assignNewAnnotations } from "../src/modules/autoAssign.js";
import { safeRun } from "../src/modules/safeRun.js";
import { SnapshotStore } from "../src/modules/snapshotStore.js";
import { parseDragPayload } from "../src/modules/panelDrag.js";
import {
  PREF_KEYS,
  getHttpServerPort,
  getItemColorRules,
  migratePersistedStickyGroups,
} from "../src/modules/prefs.js";
import {
  deferred,
  installFileSystem,
  installZotero,
  makeAnnotation,
  makeAttachment,
  register,
} from "./zoteroMock.js";
import type { ZoteroHandles } from "./zoteroMock.js";

let z: ZoteroHandles;

beforeEach(() => {
  z = installZotero();
  installFileSystem();
  resetProbeWarning();
});

/** A snapshot store whose captures resolve instantly, or when `gate` opens. */
function fakeStore(gate?: Promise<void>): SnapshotStore {
  const store = new SnapshotStore();
  vi.spyOn(store, "capture").mockImplementation(async (key, _records, _p, _t, reason) => {
    if (gate !== undefined) {
      await gate;
    }
    return {
      fileName: "x.json",
      path: `/snap/${key}/x.json`,
      snapshot: {
        version: 1,
        itemKey: key,
        prefix: "grp",
        tagType: 0,
        createdAt: "",
        reason,
        entries: [],
      },
    };
  });
  return store;
}

describe("safeRun (audit Reliability #1)", () => {
  it("catches a failing task, logs it, tells the user, and still runs `after`", async () => {
    const after = vi.fn();
    await safeRun(
      async () => {
        throw new Error("disk full");
      },
      { what: "Rename", after },
    );
    expect(z.logError).toHaveBeenCalledTimes(1);
    expect(z.notify).toHaveBeenCalledWith(
      "Annotation Compositor",
      "Rename failed: disk full",
      false,
    );
    expect(after).toHaveBeenCalledTimes(1);
  });

  it("never rejects, and stays quiet on success", async () => {
    const after = vi.fn();
    await expect(
      safeRun(async () => 1, { what: "Copy", after }),
    ).resolves.toBeUndefined();
    expect(z.logError).not.toHaveBeenCalled();
    expect(z.notify).not.toHaveBeenCalled();
    expect(after).toHaveBeenCalledTimes(1);
  });

  it("can log without notifying (background work)", async () => {
    await safeRun(
      () => {
        throw new Error("x");
      },
      { what: "Sync", notify: false },
    );
    expect(z.logError).toHaveBeenCalled();
    expect(z.notify).not.toHaveBeenCalled();
  });
});

describe("tagWriter", () => {
  it("writes the whole diff in one transaction, marked for the notifier", async () => {
    const attachment = makeAttachment();
    const a1 = makeAnnotation(attachment, "A1", ["grp/Old"]);
    const save = vi.spyOn(a1, "save");
    const guard = new NotifierLoopGuard({ now: () => 0 });
    const result = await applyTagDiff(
      [{ itemId: "A1", add: ["grp/New"], remove: ["grp/Old"] }],
      {
        itemsByKey: new Map([["A1", a1 as unknown as Zotero.Item]]),
        tagType: 0,
        guard,
      },
    );
    expect(result).toEqual({ changedItemIds: ["A1"], addCount: 1, removeCount: 1 });
    expect(a1.tags).toEqual([{ tag: "grp/New", type: 0 }]);
    expect(save.mock.calls[0][0]).toMatchObject({
      notifierData: { [NOTIFIER_MARKER]: true },
    });
    // The guard swallows the self-caused event.
    expect(guard.filterEvent(["A1"])).toEqual([]);
  });

  it("releases the guard when the transaction rolls back, then rethrows", async () => {
    const attachment = makeAttachment();
    const a1 = makeAnnotation(attachment, "A1");
    const guard = new NotifierLoopGuard({ now: () => 0 });
    z.transaction.fail = new Error("database is locked");
    await expect(
      applyTagDiff([{ itemId: "A1", add: ["grp/X"], remove: [] }], {
        itemsByKey: new Map([["A1", a1 as unknown as Zotero.Item]]),
        tagType: 0,
        guard,
      }),
    ).rejects.toThrow("database is locked");
    // A real user edit right after must not be mistaken for our own write.
    expect(guard.filterEvent(["A1"])).toEqual(["A1"]);
  });
});

describe("GroupService serialisation (audit Concurrency)", () => {
  it("a mutation queued behind another computes from the first one's result", async () => {
    const attachment = makeAttachment();
    makeAnnotation(attachment, "A1", ["grp/Old"]);
    makeAnnotation(attachment, "A2", []);
    register(z, attachment);
    const gate = deferred();
    const service = new GroupService(
      new NotifierLoopGuard({ now: () => 0 }),
      fakeStore(gate.promise),
    );
    const item = attachment as unknown as Zotero.Item;

    // A rename is in its snapshot write when an auto-assign arrives for A2.
    const rename = service.mutate(item, "pre-rename", (records, prefix) =>
      renameFolder(records, prefix, ["Old"], "New"),
    );
    let seen: string[] = [];
    const second = service.mutate(item, "pre-auto-assign", (records, prefix) => {
      seen = records.flatMap((record) => record.tags);
      return assignAnnotations(records, prefix, ["A2"], ["New"], { mode: "add" });
    });
    gate.resolve();
    await Promise.all([rename, second]);

    // Before serialisation, the second compute ran on pre-rename records.
    expect(seen).toContain("grp/New");
    expect(seen).not.toContain("grp/Old");
    expect(attachment.annotations.map((a) => a.tags.map((t) => t.tag))).toEqual([
      ["grp/New"],
      ["grp/New"],
    ]);
  });

  it("a failed operation does not block the next one on the same item", async () => {
    const attachment = makeAttachment();
    makeAnnotation(attachment, "A1", []);
    const service = new GroupService(
      new NotifierLoopGuard({ now: () => 0 }),
      fakeStore(),
    );
    const item = attachment as unknown as Zotero.Item;
    z.transaction.fail = new Error("busy");
    const add = (path: string) =>
      service.mutate(item, "pre-assign", (records, prefix) =>
        assignAnnotations(records, prefix, ["A1"], [path], { mode: "add" }),
      );
    await expect(add("One")).rejects.toThrow("busy");
    await expect(add("Two")).resolves.toMatchObject({ ok: true });
    expect(attachment.annotations[0].tags.map((t) => t.tag)).toEqual(["grp/Two"]);
  });

  it("auto-assign files new annotations into the sticky folder, through the serialised path", async () => {
    const attachment = makeAttachment();
    const a1 = makeAnnotation(attachment, "A1", []);
    register(z, attachment, a1);
    const store = fakeStore();
    const service = new GroupService(new NotifierLoopGuard({ now: () => 0 }), store);
    const sticky = new StickyGroupRegistry({ [`1/${attachment.key}`]: ["Pinned"] });
    await assignNewAnnotations(service, sticky, [a1 as unknown as Zotero.Item]);
    expect(a1.tags.map((t) => t.tag)).toEqual(["grp/Pinned"]);
    expect(vi.mocked(store.capture).mock.calls[0][4]).toBe("pre-auto-assign");
  });
});

describe("GroupService.eraseAnnotations (delete from the panel)", () => {
  it("erases editable annotations and skips read-only and file-embedded ones", async () => {
    const attachment = makeAttachment();
    const a1 = makeAnnotation(attachment, "A1");
    const a2 = makeAnnotation(attachment, "A2", [], { annotationIsExternal: true });
    const a3 = makeAnnotation(attachment, "A3");
    a3.editable = false;
    const a4 = makeAnnotation(attachment, "A4");
    register(z, attachment, a1, a2, a3, a4);
    const service = new GroupService(
      new NotifierLoopGuard({ now: () => 0 }),
      fakeStore(),
    );
    const outcome = await service.eraseAnnotations(attachment as unknown as Zotero.Item, [
      "A1",
      "A2",
      "A3",
      "A4",
      "missing",
    ]);
    expect(outcome).toEqual({ erased: 2, skipped: 2 });
    expect(z.erase).toHaveBeenCalledWith([a1.id, a4.id]);
    expect(attachment.annotations.map((a) => a.key)).toEqual(["A2", "A3"]);
  });
});

describe("NotifierService", () => {
  function setup(onCreated: () => Promise<void>) {
    const guard = new NotifierLoopGuard({ now: () => 0 });
    const onRefresh = vi.fn();
    const service = new NotifierService(
      guard,
      { onRefresh, onAnnotationsCreated: onCreated },
      0,
    );
    service.register();
    const observer = [...z.observers.values()][0];
    return { guard, onRefresh, observer };
  }

  it("catches a failing auto-assign, logs it and still refreshes (audit Reliability #1)", async () => {
    const attachment = makeAttachment();
    const a1 = makeAnnotation(attachment, "A1");
    register(z, a1);
    const { onRefresh, observer } = setup(async () => {
      throw new Error("snapshot write failed");
    });
    await observer.notify("add", "item", [a1.id], {});
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(z.logError).toHaveBeenCalledTimes(1);
    expect(z.notify).toHaveBeenCalledWith(
      "Annotation Compositor",
      "Automatic filing failed: snapshot write failed",
      false,
    );
    expect(onRefresh).toHaveBeenCalled();
  });

  it("ignores its own marked writes", async () => {
    const attachment = makeAttachment();
    const a1 = makeAnnotation(attachment, "A1");
    register(z, a1);
    const created = vi.fn(async () => undefined);
    const { onRefresh, observer } = setup(created);
    await observer.notify("add", "item", [a1.id], {
      [a1.id]: { [NOTIFIER_MARKER]: true },
    });
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(created).not.toHaveBeenCalled();
    expect(onRefresh).not.toHaveBeenCalled();
  });

  it("refreshes on delete events even though the items are gone", async () => {
    const { onRefresh, observer } = setup(async () => undefined);
    await observer.notify("delete", "item", [999], {});
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });
});

describe("reader menu library (audit Reliability #2)", () => {
  it("resolves the library from the reader's attachment, not My Library", () => {
    const attachment = makeAttachment(2);
    register(z, attachment);
    expect(readerLibraryID({ itemID: attachment.id })).toBe(2);
    expect(readerLibraryID({})).toBeNull();
    expect(readerLibraryID(null)).toBeNull();
  });

  it("hands the host the reader's library with the annotation keys", () => {
    const attachment = makeAttachment(2);
    register(z, attachment);
    const pathsFor = vi.fn(() => []);
    const adapter = new ReaderMenuAdapter({
      pathsFor,
      recentsFor: () => [],
      assign: async () => undefined,
    });
    adapter.register();
    const handler = z.readerListeners.get("createAnnotationContextMenu");
    handler?.({
      reader: { itemID: attachment.id },
      params: { ids: ["GRPANN1"] },
      append: vi.fn(),
    });
    expect(pathsFor).toHaveBeenCalledWith({ libraryID: 2, keys: ["GRPANN1"] });
  });
});

describe("reader selection probe (audit Architecture #1)", () => {
  const reader = (internal: unknown) =>
    ({ itemID: 1, navigate: () => undefined, _internalReader: internal }) as never;

  it("reads a single selected annotation", () => {
    expect(
      selectedAnnotationKey(reader({ _state: { selectedAnnotationIDs: ["K1"] } })),
    ).toBe("K1");
    expect(z.logError).not.toHaveBeenCalled();
  });

  it("treats a still-loading reader as no selection, silently", () => {
    expect(selectedAnnotationKey(reader(undefined))).toBeNull();
    expect(z.logError).not.toHaveBeenCalled();
  });

  it("logs an unrecognised shape exactly once per session", () => {
    expect(selectedAnnotationKey(reader({ _state: { selected: "K1" } }))).toBeNull();
    expect(selectedAnnotationKey(reader({}))).toBeNull();
    expect(z.logError).toHaveBeenCalledTimes(1);
  });
});

describe("colour-label endpoint port (audit Maintainability)", () => {
  it("uses Zotero's configured HTTP server port", () => {
    z.prefs.set("extensions.zotero.httpServer.port", 24119);
    expect(getHttpServerPort()).toBe(24119);
    expect(colorLabelsEndpoint()).toBe(
      "http://127.0.0.1:24119/enhanced-notes/color-labels",
    );
  });

  it("falls back to 23119 when unset or junk", () => {
    expect(getHttpServerPort()).toBe(23119);
    z.prefs.set("extensions.zotero.httpServer.port", "nope");
    expect(getHttpServerPort()).toBe(23119);
  });
});

describe("per-item state migration (audit Architecture #2)", () => {
  it("re-keys bare sticky pins to the library that holds the item", () => {
    const groupItem = makeAttachment(2, "GRPITEM1");
    register(z, groupItem);
    z.prefs.set(
      PREF_KEYS.stickyGroups,
      JSON.stringify({ GRPITEM1: ["Pinned"], NOWHERE1: ["Kept"] }),
    );
    expect(resolveLegacyItemKey("GRPITEM1")).toBe("2/GRPITEM1");
    expect(migratePersistedStickyGroups(resolveLegacyItemKey)).toBe(true);
    expect(JSON.parse(String(z.prefs.get(PREF_KEYS.stickyGroups)))).toEqual({
      "2/GRPITEM1": ["Pinned"],
      NOWHERE1: ["Kept"],
    });
  });

  it("still honours per-item colour rules stored under the bare key", () => {
    const rule = { color: "#ffd400", path: ["Key"] };
    z.prefs.set(PREF_KEYS.itemColorRules, JSON.stringify({ ITEM1: [rule] }));
    expect(getItemColorRules("1/ITEM1", "ITEM1")).toEqual([rule]);
    expect(getItemColorRules("1/OTHER", "OTHER")).toEqual([]);
  });

  it("moves legacy snapshots only to the item whose annotations they describe", async () => {
    const files = installFileSystem();
    const legacy = "/data/annotation-compositor/snapshots/SAMEKEY1";
    const mine = JSON.stringify({
      version: 1,
      itemKey: "SAMEKEY1",
      prefix: "grp",
      tagType: 0,
      createdAt: "2026-01-01T00:00:00.000Z",
      reason: "pre-rename",
      entries: [{ id: "MYANN1", tags: ["grp/A"] }],
    });
    const theirs = mine.replace("MYANN1", "OTHERANN");
    files.set(`${legacy}/2026-01-01T00-00-00-000Z.json`, mine);
    files.set(`${legacy}/2026-01-02T00-00-00-000Z.json`, theirs);

    const store = new SnapshotStore();
    const listed = await store.list("2/SAMEKEY1", {
      bareKey: "SAMEKEY1",
      annotationIds: new Set(["MYANN1"]),
    });
    expect(listed).toHaveLength(1);
    expect(listed[0].snapshot.entries[0].id).toBe("MYANN1");
    expect(files.has(`${legacy}/2026-01-01T00-00-00-000Z.json`)).toBe(false);
    // The other library's item keeps its history where it was.
    expect(files.has(`${legacy}/2026-01-02T00-00-00-000Z.json`)).toBe(true);
    expect(
      files.has(
        "/data/annotation-compositor/snapshots/2_SAMEKEY1/2026-01-01T00-00-00-000Z.json",
      ),
    ).toBe(true);
  });

  it("names automatic-filing snapshots so retention can tell them apart", async () => {
    installFileSystem();
    const store = new SnapshotStore(undefined, () => new Date("2026-03-01T00:00:00Z"));
    const auto = await store.capture("1/ITEM1", [], "grp", 0, "pre-auto-assign");
    const manual = await store.capture("1/ITEM1", [], "grp", 0, "pre-rename");
    expect(auto.fileName.endsWith("-auto.json")).toBe(true);
    expect(manual.fileName.endsWith("-auto.json")).toBe(false);
  });
});

describe("drag payload codec", () => {
  it("round-trips and rejects foreign drops", () => {
    expect(parseDragPayload('{"ids":["a"],"sourceKey":"F","folderKey":null}')).toEqual({
      ids: ["a"],
      sourceKey: "F",
      folderKey: null,
    });
    expect(parseDragPayload("file:///tmp/x.pdf")).toBeNull();
    expect(parseDragPayload('{"ids":[1],"folderKey":null}')).toBeNull();
    expect(parseDragPayload("")).toBeNull();
  });
});
