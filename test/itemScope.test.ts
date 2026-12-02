import { describe, expect, it } from "vitest";
import {
  isScopedKey,
  migrateKeyedMap,
  scopeKey,
  scopeSegment,
} from "../src/core/itemScope.js";

describe("library-qualified item keys (audit Architecture #2)", () => {
  it("qualifies a key with its library", () => {
    expect(scopeKey(1, "ABCD2345")).toBe("1/ABCD2345");
    expect(scopeKey(7, "ABCD2345")).not.toBe(scopeKey(1, "ABCD2345"));
  });

  it("tells scoped keys from bare ones", () => {
    expect(isScopedKey("1/ABCD2345")).toBe(true);
    expect(isScopedKey("ABCD2345")).toBe(false);
  });

  it("gives a directory-safe segment", () => {
    expect(scopeSegment("12/ABCD2345")).toBe("12_ABCD2345");
  });

  it("migrates bare keys and keeps unresolvable ones for later", () => {
    const { map, changed } = migrateKeyedMap(
      { ABCD2345: ["Theory"], ZZZZ9999: ["Lost"], "2/EFGH6789": ["Kept"] },
      (bare) => (bare === "ABCD2345" ? "1/ABCD2345" : null),
    );
    expect(changed).toBe(true);
    expect(map).toEqual({
      "1/ABCD2345": ["Theory"],
      ZZZZ9999: ["Lost"],
      "2/EFGH6789": ["Kept"],
    });
  });

  it("never lets a legacy entry overwrite a scoped one", () => {
    const { map } = migrateKeyedMap(
      { "1/ABCD2345": ["New"], ABCD2345: ["Old"] },
      () => "1/ABCD2345",
    );
    expect(map).toEqual({ "1/ABCD2345": ["New"] });
  });

  it("reports no change when nothing needed migrating", () => {
    expect(migrateKeyedMap({ "1/A": 1 }, () => null).changed).toBe(false);
  });
});
