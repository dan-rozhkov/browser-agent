// Helpers of the `/test` entry tests: a real headless Chromium (skipped when none is installed),
// a tiny local todo page and scripted models. No network, no real LLM.
import { existsSync, readdirSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import { chromium, type Browser } from "playwright-core";
import { MockLanguageModelV3 } from "ai/test";

/** Candidate executables in the Playwright browser cache, for a cache whose revision differs from playwright-core's. */
function cachedChromiums(): string[] {
  const roots = [process.env.PLAYWRIGHT_BROWSERS_PATH, join(homedir(), "Library", "Caches", "ms-playwright"), join(homedir(), ".cache", "ms-playwright")].filter(
    (r): r is string => !!r && existsSync(r),
  );
  const out: string[] = [];
  for (const root of roots) {
    for (const dir of readdirSync(root).sort().reverse()) {
      if (!dir.startsWith("chromium")) continue;
      const base = join(root, dir);
      for (const sub of existsSync(base) ? readdirSync(base) : []) {
        for (const rel of [
          "chrome-headless-shell",
          "headless_shell",
          "chrome",
          join("Google Chrome for Testing.app", "Contents", "MacOS", "Google Chrome for Testing"),
          join("Chromium.app", "Contents", "MacOS", "Chromium"),
        ]) {
          const p = join(base, sub, rel);
          if (existsSync(p)) out.push(p);
        }
      }
    }
  }
  return out;
}

/** A headless Chromium, or undefined when none can start (the browser tests are skipped then). */
export async function launchChromium(): Promise<Browser | undefined> {
  if (process.env.BROWSER_AGENT_SKIP_BROWSER_TESTS === "1") return undefined;
  try {
    return await chromium.launch({ headless: true });
  } catch {
    // The installed revision may differ from playwright-core's: try what the cache has.
  }
  for (const executablePath of cachedChromiums()) {
    try {
      return await chromium.launch({ headless: true, executablePath });
    } catch {
      // Next.
    }
  }
  return undefined;
}

/**
 * The todo page. `?v=2` names the add button "Create" instead of "Add" (a changed screen for the replay fallback).
 * `?items=a,b` starts with these items.
 */
export async function startTodoServer(): Promise<{ base: string; server: Server }> {
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    const button = url.searchParams.get("v") === "2" ? "Create" : "Add";
    const popup = url.searchParams.get("popup") === "1" ? `<a href="/?v=2" target="_blank">Open help</a>` : "";
    const items = (url.searchParams.get("items") ?? "").split(",").filter((s) => s !== "");
    res.setHeader("content-type", "text/html");
    res.end(`<!doctype html><html><head><title>Todos</title></head><body>
<h1>Todos</h1>
<label for="new">New todo</label> <input id="new">
<button id="add" type="button">${button}</button>
${popup}
<ul id="list">${items.map((i) => `<li>${i}</li>`).join("")}</ul>
<script>
document.getElementById("add").addEventListener("click", () => {
  const input = document.getElementById("new");
  if (!input.value) return;
  const li = document.createElement("li");
  li.textContent = input.value;
  document.getElementById("list").append(li);
  input.value = "";
});
</script></body></html>`);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return { base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, server };
}

const usage = {
  inputTokens: { total: 3, noCache: 3, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 4, text: 4, reasoning: undefined },
};

/** One scripted turn: a tool call, or the final text. */
export type Turn = { tool: string; input: unknown } | { text: string };

/** The marker of the tester's coverage question (asked before an `assert` is cached). */
export const COVERAGE_QUESTION = "Do these deterministic checks, all true, prove the claim on their own?";

/** True when a model request is the coverage question. */
export const isCoverageRequest = (options: { prompt?: unknown }): boolean => JSON.stringify(options.prompt ?? "").includes(COVERAGE_QUESTION);

/** The JSON answer of the coverage question. */
export const coverageAnswer = (covers: boolean) =>
  ({
    finishReason: { unified: "stop", raw: "stop" },
    usage,
    warnings: [],
    content: [{ type: "text", text: JSON.stringify({ covers, reason: covers ? "The checks prove it." : "The checks are weaker than the claim." }) }],
  }) as never;

/**
 * A model that plays `script(goal)` turn by turn in each run: the turn index is the number of tool results in the
 * prompt. `goal` is the user message of the run. `calls.n` counts requests (`calls.coverage` the coverage questions,
 * which it answers with `covers`, default true).
 */
export function scriptedModel(script: (goal: string) => Turn[], o: { covers?: boolean } = {}): { model: MockLanguageModelV3; calls: { n: number; coverage: number } } {
  const calls = { n: 0, coverage: 0 };
  const model = new MockLanguageModelV3({
    doGenerate: async (options: { prompt?: unknown }) => {
      if (isCoverageRequest(options)) {
        calls.coverage++;
        return coverageAnswer(o.covers ?? true);
      }
      calls.n++;
      const msgs = options.prompt as { role: string; content: unknown }[];
      const user = msgs.find((m) => m.role === "user");
      const goal = typeof user?.content === "string" ? user.content : JSON.stringify(user?.content ?? "");
      const toolResults = msgs.filter((m) => m.role === "tool").length;
      const turns = script(goal);
      const turn = turns[toolResults] ?? { text: "STEP DONE" };
      if ("text" in turn) return { finishReason: { unified: "stop", raw: "stop" }, usage, warnings: [], content: [{ type: "text", text: turn.text }] } as never;
      return {
        finishReason: { unified: "tool-calls", raw: "tool_calls" },
        usage,
        warnings: [],
        content: [{ type: "tool-call", toolCallId: `c${calls.n}`, toolName: turn.tool, input: JSON.stringify(turn.input) }],
      } as never;
    },
  });
  return { model, calls };
}

/** A model that fails the test when called: replay must not reach it. */
export function throwingModel(): MockLanguageModelV3 {
  return new MockLanguageModelV3({
    doGenerate: async () => {
      throw new Error("the model must not be called");
    },
  });
}
