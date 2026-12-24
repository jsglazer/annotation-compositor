import { beforeEach, describe, expect, it, vi } from "vitest";
import { NotifierLoopGuard } from "../src/core/guard.js";
import { ExportService } from "../src/modules/exportService.js";
import { GroupService } from "../src/modules/groupService.js";
import { PREF_KEYS, SYNCED_PREF_KEYS } from "../src/modules/prefs.js";
import { SnapshotStore } from "../src/modules/snapshotStore.js";
import {
  installFileSystem,
  installZotero,
  makeAnnotation,
  makeAttachment,
  register,
} from "./zoteroMock.js";
import type { ZoteroHandles } from "./zoteroMock.js";

vi.mock("../src/adapters/colorLabels.js", () => ({
  getCustomColorLabels: async () => ({}),
}));

const COPY_ROW = "Copy a built-in template to my folder…";
let handles: ZoteroHandles;
let files: Map<string, string>;
/** Row labels to pick, in order; `null` cancels that dialog. */
let picks: (string | null)[];
let lists: string[][];
let pickFolder: ReturnType<typeof vi.fn>;
let item: Zotero.Item;
let exportsService: ExportService;

beforeEach(() => {
  handles = installZotero();
  files = installFileSystem();
  picks = [];
  lists = [];
  pickFolder = vi.fn(async () => "/vault/T");
  const globals = globalThis as unknown as {
    Zotero: Record<string, unknown>;
    ztoolkit: Record<string, unknown>;
    Services: unknown;
  };
  globals.ztoolkit.pickFolder = pickFolder;
  globals.Zotero.getMainWindow = () => ({});
  globals.Services = {
    prompt: {
      select: (
        _window: unknown,
        _title: string,
        _message: string,
        rows: string[],
        out: { value: number },
      ) => {
        lists.push(rows);
        const pick = picks.shift() ?? null;
        if (pick === null) {
          return false;
        }
        out.value = rows.findIndex((row) => row.startsWith(pick));
        expect(out.value, `row "${pick}"`).toBeGreaterThanOrEqual(0);
        return true;
      },
    },
  };
  const attachment = makeAttachment();
  register(handles, attachment, makeAnnotation(attachment, "AAA", ["grp/A"]));
  Object.assign(attachment, { getDisplayTitle: () => "Doc", getField: () => "" });
  item = attachment as unknown as Zotero.Item;
  exportsService = new ExportService(
    new GroupService(new NotifierLoopGuard({ now: () => 0 }), new SnapshotStore()),
  );
});

const run = (): Promise<void> => exportsService.run(item, [["A"]], { all: true });

describe("export with user templates", () => {
  it("offers only the built-ins, and touches no folder, until one is picked", async () => {
    const makeDirectory = vi.spyOn(IOUtils, "makeDirectory");
    picks = ["Markdown  (built-in)", "Clipboard"];
    await run();
    expect(lists[0]).toHaveLength(6);
    expect(lists[0].at(-1)).toBe(COPY_ROW);
    expect(makeDirectory).not.toHaveBeenCalled();
    expect(handles.copyText.mock.calls[0][0]).toContain("- text-AAA (Yellow: 1)");
  });

  it("re-reads the folder on every export, partials included", async () => {
    handles.prefs.set(PREF_KEYS.templatesFolder, "/vault/T");
    files.set("/vault/T/_x.md.liquid", "partial");
    files.set("/vault/T/Mine.md.liquid", "one {% render '_x.md' %}");
    picks = ["Mine", "Clipboard"];
    await run();
    files.set("/vault/T/Mine.md.liquid", "two");
    picks = ["Mine", "Clipboard"];
    await run();
    expect(handles.copyText.mock.calls.map((call) => call[0])).toEqual([
      "one partial",
      "two",
    ]);
    // The last-used template is pre-selected next time.
    expect(lists[2][0]).toBe("Mine [Markdown]  (my folder)");
  });

  it("copies a built-in, asking for a folder first, and lists the copy", async () => {
    picks = [COPY_ROW, "HTML", null];
    await run();
    expect(pickFolder).toHaveBeenCalledOnce();
    expect(handles.prefs.get(PREF_KEYS.templatesFolder)).toBe("/vault/T");
    expect(files.has("/vault/T/HTML.html.liquid")).toBe(true);
    expect(lists[2]).toContain("HTML [HTML]  (my folder)");
  });

  it("copies nothing when the folder picker is cancelled", async () => {
    pickFolder.mockResolvedValue(false);
    picks = [COPY_ROW, "HTML", null];
    await run();
    expect(files.size).toBe(0);
  });

  it("keeps the built-ins when the folder cannot be read", async () => {
    handles.prefs.set(PREF_KEYS.templatesFolder, "/gone/T");
    vi.spyOn(IOUtils, "makeDirectory").mockRejectedValue(new Error("no parent"));
    picks = ["Markdown  (built-in)", "Clipboard"];
    await run();
    expect(handles.notify.mock.calls[0][1]).toContain("no parent");
    expect(handles.copyText).toHaveBeenCalledOnce();
  });

  it("names the template and the line when it is faulty", async () => {
    handles.prefs.set(PREF_KEYS.templatesFolder, "/vault/T");
    files.set("/vault/T/Bad.md.liquid", "ok\n{{ title | nope }}");
    picks = ["Bad"];
    await run();
    const message = String(handles.notify.mock.calls[0][1]);
    expect(message).toContain("Bad");
    expect(message).toContain("line:2");
    expect(handles.copyText).not.toHaveBeenCalled();
  });

  it("keeps the folder path out of settings sync", () => {
    expect(SYNCED_PREF_KEYS).not.toContain(PREF_KEYS.templatesFolder);
  });
});
