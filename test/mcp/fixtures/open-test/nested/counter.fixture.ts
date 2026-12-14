import { expect } from "vitest";
import { test } from "../support.js";

// Its path contains "counter.fixture.ts": browse_open_test on the top-level file must not run or pick it.
test("nested test that would pass", async ({ page }) => {
  expect(await page.textContent("#count")).toBe("0");
});
