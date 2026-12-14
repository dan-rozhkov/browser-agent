// Natural-language agent steps in a Playwright-driven test
// (docs/specs/2026-12-13-agent-test-steps-design.md). Node only.
import { generateText, Output, type LanguageModel } from "ai";
import { z } from "zod";
import type { Page } from "playwright-core";
import { PlaywrightTarget } from "../adapters/playwright.js";
import { controllerBridge } from "../adapters/controllerBridge.js";
import { BrowserController } from "../controller/index.js";
import type { BrowserBridge } from "../loop/bridge.js";
import { runBrowseAgent, type RunBrowseAgentOptions } from "../agent/aiSdk.js";
import type { BrowseAgentResult } from "../agent/result.js";
import type { BrowseTrace, BrowseTraceReproAction } from "../shared/trace.js";
import { stepHash, type CachedCheck, type StepCache, type StepCacheEntry } from "./cache.js";
import { writeOpenTestLog } from "./openTest.js";
import { evaluateChecks, isReplayableAction, isReplayableCheck, replayActions, REPLAY_TIMEOUT_MS } from "./replay.js";

export type AgentStepKind = "act" | "assert" | "extract";
export type AgentTesterMode = "auto" | "replay" | "live";
export type AgentStepParams = Record<string, string | number>;

export interface AgentTesterOptions {
  /** The test's page. Agent steps drive THIS page, so Playwright steps and agent steps share its state. */
  page: Page;
  /** The model of live steps. Without it a step that has to run live throws `AgentStepError`. */
  model?: LanguageModel;
  /** Optional QA judge model for live `assert` steps. */
  judge?: LanguageModel;
  /** The step cache. Absent: every step runs live and nothing is stored. */
  cache?: StepCache;
  /** Stable id of the test, e.g. "tests/todos.test.ts > todos > adds a todo". One cache file per scope. */
  scope: string;
  /** Default: env `BROWSER_AGENT_CACHE` (`auto`, `replay`, or `off` = `live`), else "auto". */
  mode?: AgentTesterMode;
  /** Provider options of every model request (the reasoning switch goes here). */
  providerOptions?: Record<string, Record<string, unknown>>;
  /** Extra prompt text for live steps (the project's verifier rules, app vocabulary). */
  instructions?: string;
  /** Deadline of one live step in ms. Default `runBrowseAgent`'s. */
  deadlineMs?: number;
  /** Per-action and per-assert timeout of a replay in ms. Default 5000. */
  replayTimeoutMs?: number;
  /** Called after each live step with its run trace (frames are recorded only when this is set). A throw is ignored. */
  onTrace?(trace: BrowseTrace, step: { kind: string; instruction: string }): void | Promise<void>;
}

export interface AgentStepOptions {
  /** Values of `{name}` placeholders in the instruction. Part of the cache key. */
  params?: AgentStepParams;
}

export interface AgentStepRecord {
  kind: AgentStepKind;
  /** The instruction template (placeholders not filled, so params never land here). */
  instruction: string;
  source: "replay" | "live";
  ms: number;
  ok: boolean;
}

export interface AgentTester {
  /** Does the step. Throws `AgentStepError` when it cannot. */
  act(instruction: string, opts?: AgentStepOptions): Promise<void>;
  /** Checks a claim about the page without changing it. Throws `AgentAssertionError` when the claim is false. */
  assert(claim: string, opts?: AgentStepOptions): Promise<void>;
  /** Answers a question about the page. Always live, never cached. */
  extract(question: string, opts?: AgentStepOptions): Promise<string>;
  /** The steps run so far, in order. */
  readonly steps: ReadonlyArray<AgentStepRecord>;
}

/** A step that could not run: the agent failed, the replay failed in `replay` mode, no cache entry, no model. */
export class AgentStepError extends Error {
  constructor(message: string, readonly step?: { kind: AgentStepKind; instruction: string }) {
    super(message);
    this.name = "AgentStepError";
  }
}

/** An `assert` step whose claim is false (or could not be shown true). */
export class AgentAssertionError extends Error {
  constructor(message: string, readonly step?: { kind: AgentStepKind; instruction: string }) {
    super(message);
    this.name = "AgentAssertionError";
  }
}

/** The message of a missing model. */
export const NO_MODEL_MESSAGE =
  "no model: set OPENROUTER_API_KEY or BROWSER_AGENT_API_KEY (or pass `model`) to run this step live, or record the cache with a model first and commit it";

/** Added to a failed replay when no model can re-run the step live. */
const NO_REPLAY_FALLBACK = "No model to re-run the step live: set OPENROUTER_API_KEY or BROWSER_AGENT_API_KEY (or pass `model`), or re-record the cache";

const ACT_SECTION = [
  "You execute ONE step of an automated end-to-end test, in the browser tab that is already open (it is the test's page).",
  "Do exactly this step and nothing more: no extra clicks, no extra typing, no navigation the step does not ask for, no exploring. Do not open a URL unless the step names one. Do not check the result beyond what you need to know the step is done: the test checks it with its own steps.",
  "Start with browse_snapshot to see the page. Prefer one browse_act call (a batch is fine) on elements by index.",
  "When the step is done, stop calling tools and give an answer that starts with `STEP DONE`, then one short sentence. If you cannot do the step (the element is missing, the page is wrong), give an answer that starts with `STEP FAILED:` and say why in one sentence. An answer with neither marker counts as a failed step.",
].join("\n");

const READ_ONLY_SECTION = "This is a step of an automated test. Do not change the page: no clicks that change data, no typing, no navigation. Read the page as it is now.";

/** Tools that read the page: a verdict after one of them (and after the last qa_assert) rests on more than the checks. */
const PAGE_READ_TOOLS: ReadonlySet<string> = new Set(["browse_snapshot", "browse_read", "browse_screenshot", "browse_find_images"]);
/** Time limit of the coverage question before an `assert` is cached. */
const COVERAGE_TIMEOUT_MS = 60_000;

const SECRET_PARAM = /pass|pwd|secret|token|key|otp|pin|code|card|cvv|cvc|ssn/i;
const MESSAGE_MAX = 1000;

function modeFromEnv(): AgentTesterMode {
  const v = (typeof process !== "undefined" ? process.env.BROWSER_AGENT_CACHE : undefined)?.trim().toLowerCase();
  if (v === "replay") return "replay";
  if (v === "off" || v === "live") return "live";
  return "auto";
}

/** Fills `{name}` placeholders that `params` names; others stay as they are. */
export function fillInstruction(template: string, params?: AgentStepParams): string {
  if (!params) return template;
  return template.replace(/\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (m, name: string) => (Object.prototype.hasOwnProperty.call(params, name) ? String(params[name]) : m));
}

/** The secret-looking param values (by param name), which must not reach a message or the cache. */
function secretValues(params?: AgentStepParams): string[] {
  if (!params) return [];
  return Object.entries(params)
    .filter(([k, v]) => SECRET_PARAM.test(k) && String(v).length >= 4)
    .map(([, v]) => String(v));
}

/** True when any string in `value` (deep) contains one of `secrets`. */
function holdsSecret(value: unknown, secrets: string[], depth = 0): boolean {
  if (secrets.length === 0) return false;
  if (typeof value === "string") return secrets.some((s) => value.includes(s));
  if (depth > 20 || !value || typeof value !== "object") return false;
  return Object.values(value as Record<string, unknown>).some((v) => holdsSecret(v, secrets, depth + 1));
}

/** The http(s) origin of a URL, or undefined. */
function httpOrigin(url: string): string | undefined {
  try {
    const u = new URL(url);
    return u.protocol === "http:" || u.protocol === "https:" ? u.origin : undefined;
  } catch {
    return undefined;
  }
}

/** A message safe to throw: no data URLs, no long base64, no secret param values, capped. */
export function safeMessage(text: string, secrets: string[] = []): string {
  let out = text.replace(/data:[a-z]+\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=]+/gi, "[data]").replace(/[A-Za-z0-9+/=]{200,}/g, "[base64]");
  for (const s of secrets) out = out.split(s).join("[secret]");
  out = out.replace(/\s+/g, " ").trim();
  return out.length > MESSAGE_MAX ? `${out.slice(0, MESSAGE_MAX - 3)}...` : out;
}

/**
 * The replayable actions of a live `act` run, or a reason it cannot be cached. Read-only and check ops are dropped.
 * `origin`: the origin of the test's page when the step started. A goto to that origin is stored as path, query and
 * hash, and replay resolves it against the page's origin when the replayed step starts (the app may run on another port).
 */
export function actCacheOf(trace: BrowseTrace | undefined, secrets: string[] = [], origin?: string): { actions: BrowseTraceReproAction[] } | { skip: string } {
  if (!trace) return { skip: "no trace" };
  if (trace.dropped?.steps) return { skip: "the trace dropped steps" };
  const actions: BrowseTraceReproAction[] = [];
  for (const step of trace.steps) {
    for (const a of step.repro ?? []) {
      if (a.op === "expect") continue;
      if (a.op === "gap") return { skip: `a step cannot be replayed (${a.gap ?? "gap"})` };
      if (a.secret === true || a.urlRedacted === true) return { skip: "a step holds a secret" };
      if (holdsSecret(a, secrets)) return { skip: "a step holds a secret" };
      if (!isReplayableAction(a)) return { skip: `a ${a.op} step cannot be replayed` };
      const { note: _note, ...kept } = a;
      if (kept.op === "goto" && origin && typeof kept.url === "string" && httpOrigin(kept.url) === origin) {
        const u = new URL(kept.url);
        kept.url = `${u.pathname}${u.search}${u.hash}`;
      }
      actions.push(kept);
    }
  }
  if (actions.length === 0) return { skip: "no replayable action was recorded" };
  return { actions };
}

/**
 * The checks of a passed live `assert` run, or a reason it cannot be cached. Not cached: a check or locator that holds
 * a secret value, and a run that read the page (snapshot, read, screenshot, find images) after its last qa_assert,
 * because then the verdict rests on what the agent read, not only on the checks.
 */
export function assertCacheOf(trace: BrowseTrace | undefined, secrets: string[] = []): { checks: CachedCheck[] } | { skip: string } {
  if (!trace) return { skip: "no trace" };
  if (trace.dropped?.steps) return { skip: "the trace dropped steps" };
  const checks: CachedCheck[] = [];
  let lastAssert = -1;
  let lastRead = -1;
  trace.steps.forEach((step, i) => {
    if (step.tool === "qa_assert") lastAssert = i;
    else if (PAGE_READ_TOOLS.has(step.tool)) lastRead = i;
  });
  if (lastRead > lastAssert) return { skip: "the run read the page after its last check" };
  for (const step of trace.steps) {
    for (const a of step.repro ?? []) {
      if (a.op === "gap") return { skip: `a step cannot be replayed (${a.gap ?? "gap"})` };
      // The agent changed the page while it checked: replaying only the checks would not see the same page.
      if (a.op !== "expect") return { skip: `the run did a ${a.op}` };
      if (a.passed !== true || a.error !== undefined || !a.check) return { skip: "a check did not pass" };
      const c: CachedCheck = { check: a.check, ...(a.checkLocator ? { locator: a.checkLocator } : {}) };
      if (!isReplayableCheck(c)) return { skip: `a ${a.check.type} check cannot be replayed` };
      if (holdsSecret(c, secrets)) return { skip: "a check holds a secret" };
      checks.push(c);
    }
  }
  if (checks.length === 0) return { skip: "the run made no check" };
  return { checks };
}

const coverageSchema = z.object({
  covers: z.boolean().describe("true only when the checks, all true, prove every part of the claim on their own."),
  reason: z.string().describe("One sentence: what the checks prove, or what part of the claim they leave unproven."),
});

const COVERAGE_SYSTEM = [
  "You review the cache of an automated end-to-end test.",
  "An agent checked a claim about a web page and judged it true. Its deterministic checks passed. Later test runs will re-run ONLY these checks, without the agent, and pass the step when they all pass.",
  "Answer `covers: true` only when the checks, all true, prove the whole claim on their own: every item, number and state the claim names. A check that is weaker than the claim (a URL check for a claim about content, the text \"milk\" for \"milk, eggs and bread\", a count of at least 1 for \"exactly 3\") does not cover it. When in doubt, answer false.",
].join("\n");

/**
 * Asks the model whether the cached checks prove the claim on their own. Any failure (no answer, invalid answer,
 * timeout) counts as `covers: false`.
 */
export async function checksCoverClaim(
  model: LanguageModel,
  claim: string,
  checks: CachedCheck[],
  opts: { providerOptions?: Record<string, Record<string, unknown>>; timeoutMs?: number } = {},
): Promise<{ covers: boolean; reason: string }> {
  try {
    const { output } = await generateText({
      model,
      output: Output.object({ schema: coverageSchema }),
      instructions: COVERAGE_SYSTEM,
      prompt: `Claim: ${claim}\n\nChecks (JSON, all passed):\n${JSON.stringify(checks, null, 2)}\n\nDo these deterministic checks, all true, prove the claim on their own?`,
      ...(opts.providerOptions ? { providerOptions: opts.providerOptions as never } : {}),
      abortSignal: AbortSignal.timeout(opts.timeoutMs ?? COVERAGE_TIMEOUT_MS),
    });
    const parsed = coverageSchema.safeParse(output);
    if (!parsed.success) return { covers: false, reason: "invalid answer" };
    return parsed.data;
  } catch (error) {
    return { covers: false, reason: error instanceof Error ? error.message : String(error) };
  }
}

/** Creates the step runner of one test. One tester per test: the ordinal of repeated steps counts per tester. */
export function createAgentTester(opts: AgentTesterOptions): AgentTester {
  if (!opts || !opts.page) throw new Error("createAgentTester: page is required");
  if (typeof opts.scope !== "string" || opts.scope.trim() === "") throw new Error("createAgentTester: scope is required");
  const page = opts.page;
  const mode: AgentTesterMode = opts.mode ?? modeFromEnv();
  const cache = opts.cache;
  const replayTimeout = opts.replayTimeoutMs ?? REPLAY_TIMEOUT_MS;
  const steps: AgentStepRecord[] = [];
  const ordinals = new Map<string, number>();

  let bridge: { target: PlaywrightTarget; bridge: BrowserBridge } | undefined;
  /**
   * The `dialog` listeners the target put on the test's page (it accepts alerts and dismisses confirms for the agent).
   * They are on the page only during a live step: `detachDialogs` takes them off after it, so the test's own
   * dialog handling (or Playwright's default) is as the test left it.
   */
  let dialogListeners: ((...args: unknown[]) => void)[] = [];
  const emitter = page as unknown as { listeners?(event: string): ((...args: unknown[]) => void)[] };
  const dialogListenersNow = () => (typeof emitter.listeners === "function" ? [...emitter.listeners("dialog")] : []);
  const ownHandle = async () => {
    const handles = await bridge!.target.pageHandles();
    return handles.find((h) => (h.page as unknown as { page?: Page }).page === page);
  };
  /** The controller over the page's context, made once; the test's page is made current before each live step. */
  const browserFor = async (): Promise<BrowserBridge> => {
    if (!bridge) {
      const before = dialogListenersNow();
      const target = new PlaywrightTarget(page.context());
      bridge = { target, bridge: controllerBridge(new BrowserController(target, { cursor: false })) };
      const own = await ownHandle();
      // The page installs its listeners when its CDP setup is done.
      await (own?.page as unknown as { ready?: Promise<void> } | undefined)?.ready?.catch(() => {});
      dialogListeners = dialogListenersNow().filter((f) => !before.includes(f));
    } else {
      const now = dialogListenersNow();
      for (const f of dialogListeners) if (!now.includes(f)) page.on("dialog", f);
    }
    const own = await ownHandle();
    if (!own) throw new Error("the test's page is closed or not in its context");
    if (bridge.target.currentPage() !== own.page) await bridge.target.selectPage(own.tabId);
    return bridge.bridge;
  };
  const detachDialogs = () => {
    for (const f of dialogListeners) page.off("dialog", f);
  };
  /** True when the test's page is still the agent's current tab (a popup the step opened did not take over). */
  const ownIsCurrent = async (): Promise<boolean> => {
    if (!bridge) return true;
    const own = await ownHandle();
    return !!own && bridge.target.currentPage() === own.page;
  };

  const keyOf = (kind: AgentStepKind, template: string, params?: AgentStepParams): string => {
    const hash = stepHash(kind, template, params);
    const n = ordinals.get(hash) ?? 0;
    ordinals.set(hash, n + 1);
    return `${hash}#${n}`;
  };

  const store = async (key: string, entry: StepCacheEntry | undefined) => {
    if (!cache) return;
    if (entry) await cache.set(opts.scope, key, entry);
    else await cache.delete(opts.scope, key);
    await cache.flush();
  };

  const live = async (
    kind: AgentStepKind,
    template: string,
    goal: string,
    extra: Pick<RunBrowseAgentOptions, "qa" | "prompt">,
  ): Promise<{ result: BrowseAgentResult; trace: BrowseTrace | undefined }> => {
    const step = { kind, instruction: template };
    if (!opts.model) throw new AgentStepError(`${kind} "${safeMessage(template)}": ${NO_MODEL_MESSAGE}`, step);
    let trace: BrowseTrace | undefined;
    let result: BrowseAgentResult;
    try {
      const browser = await browserFor();
      result = await runBrowseAgent(goal, {
        model: opts.model,
        browser,
        ...extra,
        ...(opts.providerOptions ? { providerOptions: opts.providerOptions } : {}),
        ...(opts.deadlineMs !== undefined ? { deadlineMs: opts.deadlineMs } : {}),
        runId: `agent_${kind}`,
        trace: {
          repro: true,
          capture: !!opts.onTrace,
          onTrace: (t) => {
            trace = t;
          },
        },
      });
    } finally {
      detachDialogs();
    }
    if (trace && opts.onTrace) {
      try {
        await opts.onTrace(trace, step);
      } catch {
        // Ignored.
      }
    }
    return { result, trace };
  };

  const sections = (first: string): string[] => [first, ...(opts.instructions ? [opts.instructions] : [])];

  const timed = async <T>(kind: AgentStepKind, template: string, secrets: string[], run: () => Promise<{ value: T; source: "replay" | "live" }>): Promise<T> => {
    const started = Date.now();
    const index = steps.length;
    let source: "replay" | "live" = "live";
    // Under the MCP tool browse_open_test: the step log tells it which step the test stopped on.
    const base = { index, kind, instruction: template, scope: opts.scope };
    writeOpenTestLog({ phase: "start", ...base });
    try {
      const out = await run();
      source = out.source;
      const record: AgentStepRecord = { kind, instruction: template, source, ms: Date.now() - started, ok: true };
      steps.push(record);
      writeOpenTestLog({ phase: "end", ...base, ok: true, source, ms: record.ms });
      return out.value;
    } catch (error) {
      const s = (error as { source?: "replay" | "live" }).source;
      const record: AgentStepRecord = { kind, instruction: template, source: s ?? source, ms: Date.now() - started, ok: false };
      steps.push(record);
      const message = safeMessage(error instanceof Error ? error.message : String(error), secrets);
      writeOpenTestLog({ phase: "end", ...base, ok: false, source: record.source, ms: record.ms, error: message });
      throw error;
    }
  };

  /** Tags an error with where it came from (for `steps`), and returns it. */
  const from = <E extends Error>(e: E, source: "replay" | "live"): E => Object.assign(e, { source });

  async function act(template: string, o?: AgentStepOptions): Promise<void> {
    const params = o?.params;
    const key = keyOf("act", template, params);
    const instruction = fillInstruction(template, params);
    const secrets = secretValues(params);
    const step = { kind: "act" as const, instruction: template };
    return timed("act", template, secrets, async () => {
      if (mode !== "live" && cache) {
        const entry = await cache.get(opts.scope, key);
        if (entry && entry.kind === "act") {
          const r = await replayActions(page, entry.actions, replayTimeout);
          if (r.ok) return { value: undefined, source: "replay" as const };
          if (mode === "replay") throw from(new AgentStepError(safeMessage(`act "${template}": replay failed: ${r.error}`, secrets), step), "replay");
          // auto without a model: the replay failure is the real error (a model would re-run the step live).
          if (!opts.model) throw from(new AgentStepError(safeMessage(`act "${template}": replay failed: ${r.error}. ${NO_REPLAY_FALLBACK}`, secrets), step), "replay");
        } else if (mode === "replay") {
          throw from(new AgentStepError(safeMessage(`act "${template}": no cached entry (mode replay)`, secrets), step), "replay");
        }
      } else if (mode === "replay") {
        throw from(new AgentStepError(safeMessage(`act "${template}": no cache (mode replay)`, secrets), step), "replay");
      }
      const origin = httpOrigin(page.url());
      const { result, trace } = await live("act", template, `Test step: ${instruction}`, { prompt: { principal: "an automated end-to-end test", sections: sections(ACT_SECTION) } });
      const answer = result.answer ?? "";
      // Models often write a sentence before the marker, so the marker counts anywhere in the answer.
      // STEP FAILED wins over STEP DONE: an answer that names both did not do the step.
      const failed = /\bSTEP FAILED\b/.test(answer);
      const done = /\bSTEP DONE\b/.test(answer);
      if (result.status !== "done" || failed || !done) {
        const why = failed
          ? answer.slice(answer.search(/\bSTEP FAILED\b/)).replace(/^STEP FAILED:?\s*/, "")
          : result.status !== "done"
            ? result.error || answer || result.status
            : `the answer has no STEP DONE marker: ${answer.trim() || "(empty)"}`;
        throw from(new AgentStepError(safeMessage(`act "${template}" failed (${result.status}): ${why}`, secrets), step), "live");
      }
      // A popup the step opened took over the agent's tab: replay runs everything on the test's page, so do not cache.
      const c = (await ownIsCurrent()) ? actCacheOf(trace, secrets, origin) : { skip: "the step moved to another tab" };
      await store(key, "actions" in c ? { kind: "act", instruction: template, actions: c.actions } : undefined);
      return { value: undefined, source: "live" as const };
    });
  }

  async function assert(template: string, o?: AgentStepOptions): Promise<void> {
    const params = o?.params;
    const key = keyOf("assert", template, params);
    const claim = fillInstruction(template, params);
    const secrets = secretValues(params);
    const step = { kind: "assert" as const, instruction: template };
    return timed("assert", template, secrets, async () => {
      if (mode !== "live" && cache) {
        const entry = await cache.get(opts.scope, key);
        if (entry && entry.kind === "assert") {
          const r = await evaluateChecks(page, entry.checks, replayTimeout);
          if (r.ok) return { value: undefined, source: "replay" as const };
          if (mode === "replay") throw from(new AgentAssertionError(safeMessage(`assert "${template}" failed: ${r.error}`, secrets), step), "replay");
          if (!opts.model) throw from(new AgentAssertionError(safeMessage(`assert "${template}" failed: ${r.error}. ${NO_REPLAY_FALLBACK}`, secrets), step), "replay");
        } else if (mode === "replay") {
          throw from(new AgentStepError(safeMessage(`assert "${template}": no cached entry (mode replay)`, secrets), step), "replay");
        }
      } else if (mode === "replay") {
        throw from(new AgentStepError(safeMessage(`assert "${template}": no cache (mode replay)`, secrets), step), "replay");
      }
      const goal = `Check this claim about the current page WITHOUT changing anything: ${claim}\nPrefer qa_assert checks (by selector where you can), then give qa_verdict.`;
      const { result, trace } = await live(
        "assert",
        template,
        goal,
        { qa: opts.judge ? { judge: { model: opts.judge, ...(opts.instructions ? { context: opts.instructions.slice(0, 16_000) } : {}) } } : true, prompt: { sections: sections(READ_ONLY_SECTION) } },
      );
      const qa = result.qa;
      if (!qa || qa.outcome !== "passed") {
        const outcome = qa?.outcome ?? result.status;
        const why = qa?.reason || result.error || result.answer || "no verdict";
        // A failed or unproven claim: the stale entry (if any) must not hide the next run's live check.
        await store(key, undefined);
        throw from(new AgentAssertionError(safeMessage(`assert "${template}" ${outcome === "failed" ? "failed" : `ended with outcome ${outcome}`}: ${why}`, secrets), step), "live");
      }
      // A pass the judge could not review (timeout, provider error, invalid answer) is not proven: the step fails
      // and nothing is cached. runBrowseAgent leaves that choice to its caller.
      if (qa.judge && "error" in qa.judge) {
        await store(key, undefined);
        throw from(new AgentStepError(safeMessage(`assert "${template}": the judge could not review the pass: ${qa.judge.error}`, secrets), step), "live");
      }
      const c = assertCacheOf(trace, secrets);
      let entry: StepCacheEntry | undefined;
      if ("checks" in c && cache) {
        // A pass needs no checks: cache only checks that prove the claim on their own, or a weak check replays green.
        const cover = await checksCoverClaim(opts.judge ?? opts.model!, claim, c.checks, opts.providerOptions ? { providerOptions: opts.providerOptions } : {});
        if (cover.covers) entry = { kind: "assert", instruction: template, checks: c.checks };
      }
      await store(key, entry);
      return { value: undefined, source: "live" as const };
    });
  }

  async function extract(template: string, o?: AgentStepOptions): Promise<string> {
    const params = o?.params;
    const question = fillInstruction(template, params);
    const secrets = secretValues(params);
    const step = { kind: "extract" as const, instruction: template };
    return timed("extract", template, secrets, async () => {
      if (mode === "replay") throw from(new AgentStepError(safeMessage(`extract "${template}": extract always runs live; it cannot run in mode replay`, secrets), step), "replay");
      const goal = `Answer this question about the current page WITHOUT changing anything: ${question}\nGive only the answer as plain text, with no preamble.`;
      const { result } = await live("extract", template, goal, { prompt: { principal: "an automated end-to-end test", sections: sections(READ_ONLY_SECTION) } });
      if (result.status !== "done") {
        throw from(new AgentStepError(safeMessage(`extract "${template}" failed (${result.status}): ${result.error || result.answer || "no answer"}`, secrets), step), "live");
      }
      return { value: (result.answer ?? "").trim(), source: "live" as const };
    });
  }

  return {
    act,
    assert,
    extract,
    get steps() {
      return steps;
    },
  };
}
