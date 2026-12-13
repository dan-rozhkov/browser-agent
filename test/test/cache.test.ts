import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fileStepCache, scopeFileName, stepHash } from "../../src/test/cache.js";
import { actCacheOf, assertCacheOf, fillInstruction, safeMessage } from "../../src/test/tester.js";
import type { BrowseTrace } from "../../src/shared/trace.js";

describe("step keys", () => {
  it("hash kind, template and params; param order does not matter", () => {
    expect(stepHash("act", "add {x}", { x: "a", y: 1 })).toBe(stepHash("act", "add {x}", { y: 1, x: "a" }));
    expect(stepHash("act", "add {x}", { x: "a" })).not.toBe(stepHash("assert", "add {x}", { x: "a" }));
    expect(stepHash("act", "add {x}", { x: "a" })).not.toBe(stepHash("act", "add {x}", { x: "b" }));
    expect(stepHash("act", "add {x}")).toMatch(/^[0-9a-f]{64}$/);
  });
  it("scope file names are readable and unique", () => {
    expect(scopeFileName("tests/a.test.ts > a > b")).toMatch(/^tests-a-test-ts-a-b-[0-9a-f]{10}\.json$/);
    expect(scopeFileName("a b")).not.toBe(scopeFileName("a-b"));
  });
  it("fillInstruction fills only the params it has", () => {
    expect(fillInstruction("add {item} to {list}", { item: "milk", n: 2 })).toBe("add milk to {list}");
    expect(fillInstruction("json {a}", undefined)).toBe("json {a}");
  });
});

describe("fileStepCache", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "agent-cache-"));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("writes one sorted file per scope on flush, and only when something changed", async () => {
    const c = fileStepCache(dir);
    await c.set("s", "b#0", { kind: "act", instruction: "b", actions: [{ op: "reload" }] });
    await c.set("s", "a#0", { kind: "assert", instruction: "a", checks: [{ check: { type: "url", contains: "/x" } }] });
    expect(await readdir(dir)).toEqual([]);
    await c.flush();
    const file = join(dir, scopeFileName("s"));
    const text = await readFile(file, "utf8");
    expect(Object.keys(JSON.parse(text).steps)).toEqual(["a#0", "b#0"]);
    await writeFile(file, "sentinel");
    await c.set("s", "a#0", { kind: "assert", instruction: "a", checks: [{ check: { type: "url", contains: "/x" } }] });
    await c.flush();
    expect(await readFile(file, "utf8")).toBe("sentinel");
  });

  it("reads back, ignores a foreign file, and removes the file when the last entry goes", async () => {
    const c = fileStepCache(dir);
    await c.set("s", "k#0", { kind: "act", instruction: "x", actions: [{ op: "reload" }] });
    await c.flush();
    const fresh = fileStepCache(dir);
    expect(await fresh.get("s", "k#0")).toEqual({ kind: "act", instruction: "x", actions: [{ op: "reload" }] });
    await fresh.delete("s", "k#0");
    await fresh.flush();
    expect(await readdir(dir)).toEqual([]);
    await writeFile(join(dir, scopeFileName("t")), JSON.stringify({ format: "other", steps: { "k#0": {} } }));
    expect(await fileStepCache(dir).get("t", "k#0")).toBeUndefined();
  });
});

const trace = (repro: unknown[][]): BrowseTrace =>
  ({ steps: repro.map((r, i) => ({ index: i, tool: "browse_act", args: {}, startedAt: 0, endedAt: 0, ok: true, repro: r })) }) as unknown as BrowseTrace;

describe("what gets cached", () => {
  const button = { kind: "role", role: "button", name: "Add" };
  it("act: replayable actions only; a gap, a secret or a secret param value skips the cache", () => {
    expect(actCacheOf(trace([[{ op: "fill", locator: button, text: "milk", note: "fill" }, { op: "click", locator: button }]]))).toEqual({
      actions: [{ op: "fill", locator: button, text: "milk" }, { op: "click", locator: button }],
    });
    expect(actCacheOf(trace([[{ op: "click", locator: button }], [{ op: "gap", gap: "iframe" }]]))).toEqual({ skip: expect.stringContaining("iframe") });
    expect(actCacheOf(trace([[{ op: "fill", locator: button, secret: true }]]))).toEqual({ skip: expect.stringContaining("secret") });
    expect(actCacheOf(trace([[{ op: "fill", locator: button, text: "hunter22" }]]), ["hunter22"])).toEqual({ skip: expect.stringContaining("secret") });
    expect(actCacheOf(trace([[{ op: "expect", check: { type: "text", text: "x" }, passed: true }]]))).toEqual({ skip: expect.stringContaining("no replayable") });
  });
  it("assert: only passed, replayable checks, and no page change", () => {
    const ok = { op: "expect", check: { type: "element", index: 3, state: "visible" }, passed: true, checkLocator: button };
    expect(assertCacheOf(trace([[ok]]))).toEqual({ checks: [{ check: ok.check, locator: button }] });
    expect(assertCacheOf(trace([[{ ...ok, passed: false }]]))).toEqual({ skip: expect.any(String) });
    expect(assertCacheOf(trace([[{ op: "expect", check: { type: "element", index: 3, state: "visible" }, passed: true }]]))).toEqual({ skip: expect.any(String) });
    expect(assertCacheOf(trace([[{ op: "expect", check: { type: "no_console_errors" }, passed: true }]]))).toEqual({ skip: expect.any(String) });
    expect(assertCacheOf(trace([[{ op: "click", locator: button }], [ok]]))).toEqual({ skip: expect.stringContaining("click") });
    expect(assertCacheOf(trace([]))).toEqual({ skip: expect.stringContaining("no check") });
  });
  it("safeMessage drops data URLs, base64 and secret values", () => {
    const m = safeMessage(`saw data:image/png;base64,${"A".repeat(50)} and ${"B".repeat(300)} with pw hunter22`, ["hunter22"]);
    expect(m).toBe("saw [data] and [base64] with pw [secret]");
  });
});
