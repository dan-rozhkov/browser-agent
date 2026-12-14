import { describe, expect } from "vitest";
import { test } from "./support.js";

describe("counter", () => {
  test("counts to three", async ({ agent, page }) => {
    await agent.act("Click Add one");
    await agent.act("Click Add one");
    await page.fill("#note", "typed by the test");
    await agent.assert("The count is 3");
    await agent.act("Click Add one");
  });

  test("shows the count after a click", async ({ page }) => {
    await page.click("#inc");
    expect(await page.textContent("#count")).toBe("5");
  });

  test("keeps the answer of a confirm the test accepts", async ({ page }) => {
    page.once("dialog", (d) => void d.accept());
    await page.click("#ask");
    await expect.poll(() => page.textContent("#answer")).toBe("yes");
  });
});
