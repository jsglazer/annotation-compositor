import { describe, expect, it } from "vitest";
import { DefaultPane } from "../src/adapters/defaultPane.js";

const PANE = "groups";

describe("default pane in reader tabs", () => {
  it("pins the panel when a reader tab first shows an item", () => {
    const details = { tabType: "reader", pinnedPane: null as string | null };
    expect(new DefaultPane().pinOnFirstOpen(details, PANE)).toBe(true);
    expect(details.pinnedPane).toBe(PANE);
  });

  it("leaves the library tab to Zotero's own pinnedPane pref", () => {
    const details = { tabType: "library", pinnedPane: "" };
    expect(new DefaultPane().pinOnFirstOpen(details, PANE)).toBe(false);
    expect(details.pinnedPane).toBe("");
  });

  it("does not replace a pin the tab already has", () => {
    const details = { tabType: "reader", pinnedPane: "notes" };
    expect(new DefaultPane().pinOnFirstOpen(details, PANE)).toBe(false);
    expect(details.pinnedPane).toBe("notes");
  });

  it("does not re-pin a tab the user unpinned, but still pins a new one", () => {
    const defaults = new DefaultPane();
    const first = { tabType: "reader", pinnedPane: "" };
    defaults.pinOnFirstOpen(first, PANE);
    first.pinnedPane = "";
    expect(defaults.pinOnFirstOpen(first, PANE)).toBe(false);
    expect(first.pinnedPane).toBe("");
    expect(defaults.pinOnFirstOpen({ tabType: "reader", pinnedPane: "" }, PANE)).toBe(
      true,
    );
  });

  it("ignores a section outside an item pane", () => {
    expect(new DefaultPane().pinOnFirstOpen(null, PANE)).toBe(false);
  });
});
