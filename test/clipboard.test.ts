import { describe, expect, it } from "vitest";
import { formatClipboardEntries, formatClipboardEntry } from "../src/core/clipboard.js";
import { annotation } from "./fixtures.js";

describe("clipboard formatting", () => {
  it("formats one annotation as text (Color: page)", () => {
    expect(formatClipboardEntry(annotation("a1", [], { pageLabel: "12" }), {})).toBe(
      "text-a1 (Yellow: 12)",
    );
  });

  it("puts the comment on the next line", () => {
    expect(
      formatClipboardEntry(annotation("a1", [], { comment: "why it matters" }), {}),
    ).toBe("text-a1 (Yellow: 1)\nwhy it matters");
  });

  it("uses a custom colour label when one is set", () => {
    expect(formatClipboardEntry(annotation("a1"), { Yellow: "Key" })).toBe(
      "text-a1 (Key: 1)",
    );
  });

  it("joins several annotations in the given order without blank lines", () => {
    const text = formatClipboardEntries(
      [
        annotation("b2", [], { pageLabel: "3" }),
        annotation("a1", [], { pageLabel: "1" }),
      ],
      {},
    );
    expect(text).toBe("text-b2 (Yellow: 3)\ntext-a1 (Yellow: 1)");
  });

  it("removes blank lines inside highlights and comments", () => {
    const text = formatClipboardEntries(
      [
        annotation("a1", [], { text: "one\n\ntwo", comment: "\nc1\r\n \r\nc2\n" }),
        annotation("a2"),
      ],
      {},
    );
    expect(text).toBe("one\ntwo (Yellow: 1)\nc1\nc2\ntext-a2 (Yellow: 1)");
  });

  it("copies nothing for no annotations", () => {
    expect(formatClipboardEntries([], {})).toBe("");
  });
});
