import { describe, expect, it } from "vitest";
import {
  clickKind,
  clickSelection,
  contextMenuTargets,
  externalSelection,
  rangeSelection,
  selectedAnnotationIds,
} from "../src/core/selection.js";

const order = ["a", "b", "c", "d", "e"];
const none = { shiftKey: false, metaKey: false, ctrlKey: false };

describe("clickKind", () => {
  it("Shift is a range on every platform", () => {
    expect(clickKind({ ...none, shiftKey: true }, true)).toBe("range");
    expect(clickKind({ ...none, shiftKey: true }, false)).toBe("range");
  });

  it("Command toggles on macOS; Ctrl-click is left to the context menu there", () => {
    expect(clickKind({ ...none, metaKey: true }, true)).toBe("toggle");
    expect(clickKind({ ...none, ctrlKey: true }, true)).toBe("plain");
  });

  it("Ctrl toggles elsewhere", () => {
    expect(clickKind({ ...none, ctrlKey: true }, false)).toBe("toggle");
  });

  it("no modifier is a plain click", () => {
    expect(clickKind(none, true)).toBe("plain");
  });
});

describe("clickSelection", () => {
  it("Shift selects the contiguous range from the anchor, either direction", () => {
    expect([...clickSelection(new Set(["b"]), order, "b", "d", "range")]).toEqual([
      "b",
      "c",
      "d",
    ]);
    expect([...clickSelection(new Set(["d"]), order, "d", "a", "range")]).toEqual([
      "a",
      "b",
      "c",
      "d",
    ]);
  });

  it("Command adds and removes single rows ad hoc", () => {
    const one = clickSelection(new Set(["a"]), order, "a", "c", "toggle");
    expect([...one].sort()).toEqual(["a", "c"]);
    const two = clickSelection(one, order, "c", "e", "toggle");
    expect([...two].sort()).toEqual(["a", "c", "e"]);
    const three = clickSelection(two, order, "e", "a", "toggle");
    expect([...three].sort()).toEqual(["c", "e"]);
  });

  it("a plain click selects that row alone", () => {
    expect([...clickSelection(new Set(["a", "b"]), order, "a", "d", "plain")]).toEqual([
      "d",
    ]);
  });

  it("a range with no visible anchor falls back to the clicked row", () => {
    expect(rangeSelection(order, null, "c")).toEqual(["c"]);
    expect(rangeSelection(order, "gone", "c")).toEqual(["c"]);
  });
});

describe("selectedAnnotationIds", () => {
  it("drops folder rows and returns on-screen order", () => {
    const selection = new Set(["d", "folder:Methods", "a", "c"]);
    expect(selectedAnnotationIds(selection, order)).toEqual(["a", "c", "d"]);
  });

  it("keeps selected rows that are no longer visible, after the visible ones", () => {
    expect(selectedAnnotationIds(new Set(["hidden", "b"]), order)).toEqual([
      "b",
      "hidden",
    ]);
  });
});

describe("contextMenuTargets", () => {
  it("right-click inside a multi-selection acts on all of it, in on-screen order", () => {
    const result = contextMenuTargets(new Set(["e", "b", "c"]), order, "c");
    expect(result.ids).toEqual(["b", "c", "e"]);
    expect(result.selection).toBeNull();
  });

  it("right-click outside the selection selects that row alone first", () => {
    const result = contextMenuTargets(new Set(["a", "b"]), order, "d");
    expect(result.ids).toEqual(["d"]);
    expect([...(result.selection ?? [])]).toEqual(["d"]);
  });
});

describe("externalSelection (reader → panel)", () => {
  it("replaces the selection when the reader picks a new annotation", () => {
    expect([...(externalSelection(new Set(["a"]), "c") ?? [])]).toEqual(["c"]);
  });

  // Regression (audit Reliability #3): an annotation already selected kept the
  // selection, and the caller then skipped focusing the panel too.
  it("keeps a selection that already contains the annotation", () => {
    expect(externalSelection(new Set(["a", "b", "c"]), "b")).toBeNull();
  });
});
