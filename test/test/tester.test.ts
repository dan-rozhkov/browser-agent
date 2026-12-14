// `@sideform/browser-agent/test` against a real headless Chromium and scripted models.
// Skipped when no Chromium can start (set BROWSER_AGENT_SKIP_BROWSER_TESTS=1 to skip on purpose).
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Server } from "node:http";
import type { BrowserContext, Page } from "playwright-core";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { AgentAssertionError, AgentStepError, createAgentTester, fileStepCache, scopeFileName, stepHash, type StepCacheFile } from "../../src/test/index.js";
import { MockLanguageModelV3 } from "ai/test";
import { coverageAnswer, isCoverageRequest, launchChromium, scriptedModel, startTodoServer, throwingModel, type Turn } from "./helpers.js";

const browser = await launchChromium();
const SCOPE = "tests/todos.test.ts > todos > adds a todo";

/** Types the item named in the goal ("add <item>") and clicks the button with the given name. */
const addScript = (button = "Add") => (goal: string): Turn[] => {
  const item = /Test step: add (\w+)/.exec(goal)?.[1] ?? "milk";
  return [
    { tool: "browse_act", input: { action: "type", target: "#new", text: item } },
    { tool: "browse_act", input: { action: "click", target: button } },
    { text: "STEP DONE: added." },
  ];
};

/** Asserts with one text check; `pass` decides the verdict. */
const assertScript = (text: string, pass: boolean) => (): Turn[] => [
  { tool: "qa_assert", input: { checks: [{ type: "text", text }] } },
  { tool: "qa_verdict", input: { verdict: pass ? "pass" : "fail", reason: pass ? `The page shows ${text}.` : `The page does not show ${text}.` } },
];

const listItems = (page: Page) => page.locator("#list li").allInnerTexts();

describe.skipIf(!browser)("createAgentTester (real Chromium)", () => {
  let server: Server;
  let base: string;
  let context: BrowserContext;
  let page: Page;
  let dir: string;

  beforeEach(async () => {
    if (!server) ({ server, base } = await startTodoServer());
    context = await browser!.newContext();
    page = await context.newPage();
    await page.goto(base);
    dir = await mkdtemp(join(tmpdir(), "agent-steps-"));
  });
  afterEach(async () => {
    await context.close();
    await rm(dir, { recursive: true, force: true });
  });
  afterAll(async () => {
    server?.close();
    await browser?.close();
  });

  const readCache = async (scope = SCOPE): Promise<StepCacheFile> => JSON.parse(await readFile(join(dir, scopeFileName(scope)), "utf8"));

  it("act live drives the test's page, records the actions and writes the cache file", async () => {
    // A newer tab in the same context: the agent must still act on the test's page.
    const other = await context.newPage();
    await other.goto(`${base}/?v=2`);
    const { model, calls } = scriptedModel(addScript());
    const t = createAgentTester({ page, model, cache: fileStepCache(dir), scope: SCOPE, mode: "auto" });
    await t.act("add milk");
    expect(await listItems(page)).toEqual(["milk"]);
    expect(await listItems(other)).toEqual([]);
    expect(calls.n).toBe(3);
    expect(t.steps).toEqual([expect.objectContaining({ kind: "act", instruction: "add milk", source: "live", ok: true })]);

    const file = await readCache();
    expect(file.format).toBe("sideform.agent-steps");
    expect(file.scope).toBe(SCOPE);
    const entry = file.steps[`${stepHash("act", "add milk")}#0`];
    expect(entry).toBeDefined();
    expect(entry!.kind).toBe("act");
    const actions = (entry as { actions: { op: string; text?: string; locator?: unknown }[] }).actions;
    expect(actions.map((a) => a.op)).toEqual(["fill", "click"]);
    expect(actions[0]!.text).toBe("milk");
    expect(actions[1]!.locator).toEqual({ kind: "role", role: "button", name: "Add" });
  });

  it("a second tester replays the cached act and assert without a model call", async () => {
    const { model } = scriptedModel((goal) => (goal.includes("Check this claim") ? assertScript("milk", true)() : addScript()(goal)));
    const first = createAgentTester({ page, model, cache: fileStepCache(dir), scope: SCOPE });
    await first.act("add milk");
    await first.assert("the list shows milk");
    const recorded = await readCache();
    const assertEntry = recorded.steps[`${stepHash("assert", "the list shows milk")}#0`];
    expect(assertEntry).toEqual({ kind: "assert", instruction: "the list shows milk", checks: [{ check: { type: "text", text: "milk" } }] });

    await page.goto(base);
    const second = createAgentTester({ page, model: throwingModel(), cache: fileStepCache(dir), scope: SCOPE });
    await second.act("add milk");
    await second.assert("the list shows milk");
    expect(await listItems(page)).toEqual(["milk"]);
    expect(second.steps.map((s) => `${s.kind}:${s.source}:${s.ok}`)).toEqual(["act:replay:true", "assert:replay:true"]);
  });

  it("a failing act replay falls back to live in auto mode and re-records", async () => {
    const rec = scriptedModel(addScript());
    await createAgentTester({ page, model: rec.model, cache: fileStepCache(dir), scope: SCOPE }).act("add milk");

    // The button is now called "Create": the cached click fails, the live run uses the new name.
    await page.goto(`${base}/?v=2`);
    const live = scriptedModel(addScript("Create"));
    const t = createAgentTester({ page, model: live.model, cache: fileStepCache(dir), scope: SCOPE, mode: "auto", replayTimeoutMs: 300 });
    await t.act("add milk");
    expect(live.calls.n).toBe(3);
    expect(t.steps[0]).toMatchObject({ source: "live", ok: true });
    expect(await listItems(page)).toEqual(["milk"]);
    const entry = (await readCache()).steps[`${stepHash("act", "add milk")}#0`] as { actions: { locator?: unknown }[] };
    expect(entry.actions[1]!.locator).toEqual({ kind: "role", role: "button", name: "Create" });
  });

  it("a failing act replay throws in replay mode, naming the action, without a model call", async () => {
    const rec = scriptedModel(addScript());
    await createAgentTester({ page, model: rec.model, cache: fileStepCache(dir), scope: SCOPE }).act("add milk");
    await page.goto(`${base}/?v=2`);
    const t = createAgentTester({ page, model: throwingModel(), cache: fileStepCache(dir), scope: SCOPE, mode: "replay", replayTimeoutMs: 300 });
    const err = await t.act("add milk").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AgentStepError);
    expect((err as Error).message).toMatch(/replay failed: action 2 \(click button "Add"\) failed/);
    expect(t.steps[0]).toMatchObject({ source: "replay", ok: false });
  });

  it("replay mode without a cached entry throws AgentStepError", async () => {
    const t = createAgentTester({ page, model: throwingModel(), cache: fileStepCache(dir), scope: SCOPE, mode: "replay" });
    await expect(t.act("add milk")).rejects.toThrow(/no cached entry \(mode replay\)/);
  });

  it("assert live: a passed verdict passes, a failed verdict throws AgentAssertionError and is not cached", async () => {
    await page.goto(`${base}/?items=milk`);
    const pass = scriptedModel(assertScript("milk", true));
    await createAgentTester({ page, model: pass.model, cache: fileStepCache(dir), scope: SCOPE }).assert("the list shows milk");

    const fail = scriptedModel(assertScript("bread", false));
    const t = createAgentTester({ page, model: fail.model, cache: fileStepCache(dir), scope: SCOPE });
    const err = await t.assert("the list shows bread").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AgentAssertionError);
    expect((err as Error).message).toMatch(/assert "the list shows bread" failed: The page does not show bread/);
    const steps = (await readCache()).steps;
    expect(Object.values(steps).map((e) => e.instruction)).toEqual(["the list shows milk"]);
  });

  it("assert replay: a failing cached check falls back to live in auto and throws in replay mode", async () => {
    await page.goto(`${base}/?items=milk`);
    const pass = scriptedModel(assertScript("milk", true));
    await createAgentTester({ page, model: pass.model, cache: fileStepCache(dir), scope: SCOPE }).assert("the list shows milk");

    // The page no longer shows milk.
    await page.goto(`${base}/?items=bread`);
    const strict = createAgentTester({ page, model: throwingModel(), cache: fileStepCache(dir), scope: SCOPE, mode: "replay", replayTimeoutMs: 300 });
    const err = await strict.assert("the list shows milk").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AgentAssertionError);
    expect((err as Error).message).toMatch(/check 1 \(text "milk"\) failed: the text is not on the page/);

    // auto: the live verdict decides. It fails here, and the stale entry is removed.
    const live = scriptedModel(assertScript("milk", false));
    const auto = createAgentTester({ page, model: live.model, cache: fileStepCache(dir), scope: SCOPE, mode: "auto", replayTimeoutMs: 300 });
    await expect(auto.assert("the list shows milk")).rejects.toBeInstanceOf(AgentAssertionError);
    expect(live.calls.n).toBe(2);
    expect(await readdir(dir)).toEqual([]);

    // auto with a live pass: re-recorded.
    await page.goto(`${base}/?items=milk`);
    const again = scriptedModel(assertScript("milk", true));
    await createAgentTester({ page, model: again.model, cache: fileStepCache(dir), scope: SCOPE }).assert("the list shows milk");
    expect(Object.keys((await readCache()).steps)).toHaveLength(1);
  });

  it("params fill placeholders and are part of the key; a repeated step gets the next ordinal", async () => {
    const { model } = scriptedModel(addScript());
    const t = createAgentTester({ page, model, cache: fileStepCache(dir), scope: SCOPE });
    await t.act("add {item}", { params: { item: "milk" } });
    await t.act("add {item}", { params: { item: "milk" } });
    await t.act("add {item}", { params: { item: "bread" } });
    expect(await listItems(page)).toEqual(["milk", "milk", "bread"]);
    const milk = stepHash("act", "add {item}", { item: "milk" });
    const bread = stepHash("act", "add {item}", { item: "bread" });
    expect(milk).not.toBe(bread);
    const steps = (await readCache()).steps;
    expect(Object.keys(steps).sort()).toEqual([`${bread}#0`, `${milk}#0`, `${milk}#1`].sort());
    expect(steps[`${milk}#0`]!.instruction).toBe("add {item}");
    expect(t.steps.map((s) => s.instruction)).toEqual(["add {item}", "add {item}", "add {item}"]);

    await page.goto(base);
    const replay = createAgentTester({ page, model: throwingModel(), cache: fileStepCache(dir), scope: SCOPE, mode: "replay" });
    await replay.act("add {item}", { params: { item: "milk" } });
    await replay.act("add {item}", { params: { item: "milk" } });
    await replay.act("add {item}", { params: { item: "bread" } });
    expect(await listItems(page)).toEqual(["milk", "milk", "bread"]);
  });

  it("mode live never reads the cache but writes it", async () => {
    const first = scriptedModel(addScript());
    await createAgentTester({ page, model: first.model, cache: fileStepCache(dir), scope: SCOPE }).act("add milk");
    const second = scriptedModel(addScript());
    const t = createAgentTester({ page, model: second.model, cache: fileStepCache(dir), scope: SCOPE, mode: "live" });
    await t.act("add milk");
    expect(second.calls.n).toBe(3);
    expect(t.steps[0]!.source).toBe("live");
  });

  it("a step that must run live without a model throws a clear error", async () => {
    const t = createAgentTester({ page, cache: fileStepCache(dir), scope: SCOPE });
    const err = await t.act("add milk").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AgentStepError);
    expect((err as Error).message).toMatch(/no model: set OPENROUTER_API_KEY/);
    await expect(createAgentTester({ page, scope: SCOPE }).extract("what is listed?")).rejects.toThrow(/no model/);
  });

  it("act: the agent's STEP FAILED answer throws and nothing is cached", async () => {
    const { model } = scriptedModel(() => [{ text: "STEP FAILED: there is no Delete button." }]);
    const t = createAgentTester({ page, model, cache: fileStepCache(dir), scope: SCOPE });
    await expect(t.act("delete milk")).rejects.toThrow(/act "delete milk" failed \(done\): there is no Delete button/);
    expect(await readdir(dir)).toEqual([]);
  });

  it("extract returns the answer live and throws in replay mode", async () => {
    await page.goto(`${base}/?items=milk,bread`);
    const { model } = scriptedModel(() => [{ tool: "browse_read", input: {} }, { text: "  milk, bread  " }]);
    const t = createAgentTester({ page, model, cache: fileStepCache(dir), scope: SCOPE });
    expect(await t.extract("which items are listed?")).toBe("milk, bread");
    const r = createAgentTester({ page, model, cache: fileStepCache(dir), scope: SCOPE, mode: "replay" });
    await expect(r.extract("which items are listed?")).rejects.toThrow(/cannot run in mode replay/);
  });

  it("assert: weak checks the model says do not prove the claim are not cached", async () => {
    await page.goto(`${base}/?items=milk`);
    // The agent judged from one weak check: "milk" for "milk, eggs and bread".
    const weak = scriptedModel(assertScript("milk", true), { covers: false });
    await createAgentTester({ page, model: weak.model, cache: fileStepCache(dir), scope: SCOPE }).assert("the list shows milk, eggs and bread");
    expect(weak.calls.coverage).toBe(1);
    expect(await readdir(dir)).toEqual([]);

    // A coverage question that fails counts as "does not cover".
    let asked = 0;
    const broken = scriptedModel(assertScript("milk", true));
    const failing = new MockLanguageModelV3({
      doGenerate: async (options: { prompt?: unknown }) => {
        if (isCoverageRequest(options)) {
          asked++;
          throw new Error("provider down");
        }
        return broken.model.doGenerate(options as never);
      },
    });
    await createAgentTester({ page, model: failing, cache: fileStepCache(dir), scope: SCOPE }).assert("the list shows milk");
    expect(asked).toBe(1);
    expect(await readdir(dir)).toEqual([]);
  });

  it("assert: the coverage question goes to the judge model when one is given", async () => {
    await page.goto(`${base}/?items=milk`);
    const main = scriptedModel(assertScript("milk", true), { covers: false });
    let judged = 0;
    const judge = new MockLanguageModelV3({
      doGenerate: async (options: { prompt?: unknown }) => {
        if (isCoverageRequest(options)) {
          judged++;
          return coverageAnswer(true);
        }
        return {
          finishReason: { unified: "stop", raw: "stop" },
          usage: { inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined }, outputTokens: { total: 1, text: 1, reasoning: undefined } },
          warnings: [],
          content: [{ type: "text", text: JSON.stringify({ verdict: "pass", reason: "The list shows milk." }) }],
        } as never;
      },
    });
    await createAgentTester({ page, model: main.model, judge, cache: fileStepCache(dir), scope: SCOPE }).assert("the list shows milk");
    expect(judged).toBe(1);
    expect(main.calls.coverage).toBe(0);
    expect(Object.keys((await readCache()).steps)).toHaveLength(1);
  });

  it("assert: a pass the judge could not review fails the step and is not cached", async () => {
    await page.goto(`${base}/?items=milk`);
    const main = scriptedModel(assertScript("milk", true));
    const judge = new MockLanguageModelV3({
      doGenerate: async (options: { prompt?: unknown }) => {
        if (isCoverageRequest(options)) return coverageAnswer(true);
        throw new Error("provider down");
      },
    });
    const err = await createAgentTester({ page, model: main.model, judge, cache: fileStepCache(dir), scope: SCOPE })
      .assert("the list shows milk")
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AgentStepError);
    expect(err).not.toBeInstanceOf(AgentAssertionError);
    expect((err as Error).message).toMatch(/the judge could not review the pass: .*provider down/);
    expect(await readdir(dir)).toEqual([]);
  });

  it("assert: a run that read the page after its last check is not cached", async () => {
    await page.goto(`${base}/?items=milk`);
    const { model, calls } = scriptedModel(() => [
      { tool: "qa_assert", input: { checks: [{ type: "url", contains: "127.0.0.1" }] } },
      { tool: "browse_read", input: {} },
      { tool: "qa_verdict", input: { verdict: "pass", reason: "The page shows milk." } },
    ]);
    await createAgentTester({ page, model, cache: fileStepCache(dir), scope: SCOPE }).assert("the list shows milk");
    expect(calls.coverage).toBe(0);
    expect(await readdir(dir)).toEqual([]);
  });

  it("assert: a check that holds a secret param value is not cached", async () => {
    await page.goto(`${base}/?items=tok-998877`);
    const { model } = scriptedModel(assertScript("tok-998877", true));
    await createAgentTester({ page, model, cache: fileStepCache(dir), scope: SCOPE }).assert("the list shows {token}", { params: { token: "tok-998877" } });
    expect(await readdir(dir)).toEqual([]);
  });

  it("act: a click that opened a popup is not cached", async () => {
    await page.goto(`${base}/?popup=1`);
    const { model } = scriptedModel(() => [{ tool: "browse_act", input: { action: "click", target: "Open help" } }, { text: "STEP DONE: opened." }]);
    const t = createAgentTester({ page, model, cache: fileStepCache(dir), scope: SCOPE });
    await t.act("open the help");
    expect(context.pages()).toHaveLength(2);
    expect(t.steps[0]).toMatchObject({ source: "live", ok: true });
    expect(await readdir(dir)).toEqual([]);
  });

  it("act: an answer without a STEP DONE marker fails the step and is not cached", async () => {
    const { model } = scriptedModel(() => [
      { tool: "browse_act", input: { action: "type", target: "#new", text: "milk" } },
      { text: "I typed it but could not find the button." },
    ]);
    const t = createAgentTester({ page, model, cache: fileStepCache(dir), scope: SCOPE });
    const err = await t.act("add milk").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AgentStepError);
    expect((err as Error).message).toMatch(/no STEP DONE marker/);
    expect(await readdir(dir)).toEqual([]);
  });

  it("act: STEP DONE after a sentence still counts, and STEP FAILED anywhere wins", async () => {
    const ok = scriptedModel(() => [
      { tool: "browse_act", input: { action: "type", target: "#new", text: "milk" } },
      { tool: "browse_act", input: { action: "click", target: "Add" } },
      { text: "The todo was added. STEP DONE: milk is in the list." },
    ]);
    await createAgentTester({ page, model: ok.model, cache: fileStepCache(dir), scope: SCOPE }).act("add milk");
    expect((await readdir(dir)).length).toBe(1);

    const both = scriptedModel(() => [{ text: "STEP DONE? No. STEP FAILED: the Add button is missing." }]);
    const err = await createAgentTester({ page, model: both.model, scope: SCOPE }).act("add eggs").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AgentStepError);
    expect((err as Error).message).toMatch(/the Add button is missing/);
  });

  it("auto without a model: a failed replay throws the replay error, not the no-model error", async () => {
    const rec = scriptedModel((goal) => (goal.includes("Check this claim") ? assertScript("milk", true)() : addScript()(goal)));
    const first = createAgentTester({ page, model: rec.model, cache: fileStepCache(dir), scope: SCOPE });
    await first.act("add milk");
    await first.assert("the list shows milk");

    await page.goto(`${base}/?v=2`);
    const t = createAgentTester({ page, cache: fileStepCache(dir), scope: SCOPE, mode: "auto", replayTimeoutMs: 300 });
    const actErr = await t.act("add milk").catch((e: unknown) => e);
    expect(actErr).toBeInstanceOf(AgentStepError);
    expect((actErr as Error).message).toMatch(/replay failed: action 2 \(click button "Add"\) failed/);
    expect((actErr as Error).message).toMatch(/No model to re-run the step live/);
    const assertErr = await t.assert("the list shows milk").catch((e: unknown) => e);
    expect(assertErr).toBeInstanceOf(AgentAssertionError);
    expect((assertErr as Error).message).toMatch(/check 1 \(text "milk"\) failed/);
    expect(t.steps.map((s) => `${s.source}:${s.ok}`)).toEqual(["replay:false", "replay:false"]);
  });

  it("a cached goto on the app's origin replays on the app's current origin", async () => {
    const { model } = scriptedModel(() => [{ tool: "browse_open", input: { url: `${base}/?items=milk` } }, { text: "STEP DONE: opened." }]);
    await createAgentTester({ page, model, cache: fileStepCache(dir), scope: SCOPE }).act("open the list with milk");
    const entry = (await readCache()).steps[`${stepHash("act", "open the list with milk")}#0`] as { actions: { op: string; url?: string }[] };
    expect(entry.actions).toEqual([{ op: "goto", url: "/?items=milk" }]);

    // The app now runs on another port.
    const other = await startTodoServer();
    try {
      await page.goto(other.base);
      const t = createAgentTester({ page, model: throwingModel(), cache: fileStepCache(dir), scope: SCOPE, mode: "replay" });
      await t.act("open the list with milk");
      expect(page.url()).toBe(`${other.base}/?items=milk`);
      expect(await listItems(page)).toEqual(["milk"]);
    } finally {
      other.server.close();
    }
  });

  it("after a live step the page's dialog listeners are as the test left them", async () => {
    const before = (page as unknown as { listeners(e: string): unknown[] }).listeners("dialog").length;
    const { model } = scriptedModel(addScript());
    await createAgentTester({ page, model, scope: SCOPE }).act("add milk");
    expect((page as unknown as { listeners(e: string): unknown[] }).listeners("dialog")).toHaveLength(before);
    // The test's own handler decides the dialog: nothing dismisses it first.
    page.once("dialog", (d) => void d.accept());
    expect(await page.evaluate(() => confirm("sure?"))).toBe(true);
  });

  it("onTrace gets the trace of each live step", async () => {
    const { model } = scriptedModel(addScript());
    const seen: string[] = [];
    const t = createAgentTester({ page, model, scope: SCOPE, onTrace: (trace, step) => void seen.push(`${step.kind}:${trace.steps.length}`) });
    await t.act("add milk");
    expect(seen).toEqual(["act:2"]);
  });
});
