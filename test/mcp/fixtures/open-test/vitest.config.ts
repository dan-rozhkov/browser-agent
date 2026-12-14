import { defineConfig } from "vitest/config";

// The project `browse_open_test` runs in test/mcp/openTest.browser.test.ts (not part of the package's own run).
export default defineConfig({
  test: {
    include: ["*.fixture.ts"],
    testTimeout: 30_000,
  },
});
