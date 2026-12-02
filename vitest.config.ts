import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // The pure core runs as-is; the Zotero-facing modules run against the
    // in-memory Zotero stand-in in test/zoteroMock.ts. No DOM is needed, so the
    // whole suite runs headless in Node.
    include: ["test/**/*.test.ts"],
    environment: "node",
  },
});
