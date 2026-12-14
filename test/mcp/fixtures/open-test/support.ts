// The page fixture of a project that supports browse_open_test: in a run by the MCP tool it attaches
// to the session's page, else it opens its own browser.
import { chromium, type Page } from "playwright-core";
import { test as base } from "vitest";
import { attachToOpenTest, createAgentTester, fileStepCache, type AgentTester } from "../../../../src/test/index.js";

const appUrl = process.env.FIXTURE_APP_URL ?? "http://127.0.0.1:9";

export const test = base.extend<{ page: Page; agent: AgentTester }>({
  // eslint-disable-next-line no-empty-pattern
  page: async ({}, use) => {
    const attached = await attachToOpenTest();
    const browser = attached ? null : await chromium.launch({ headless: true, executablePath: process.env.FIXTURE_CHROMIUM });
    const context = attached?.context ?? (await browser!.newContext());
    const page = attached?.page ?? (await context.newPage());
    await page.goto(appUrl);
    await use(page);
    if (attached) await attached.detach();
    else await browser!.close();
  },
  agent: async ({ page, task }, use) => {
    await use(createAgentTester({ page, scope: task.name, mode: "replay", cache: fileStepCache(process.env.FIXTURE_CACHE_DIR ?? ".cache") }));
  },
});
