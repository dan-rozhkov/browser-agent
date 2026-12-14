// QA mode core of the browse agent (docs/specs/2026-10-17-qa-suite-design.md): the
// model checks a web app against a scenario and gives a verdict with the
// `qa_verdict` tool. These are the parts a host on the session core can
// assemble itself; `runBrowseAgent({ qa })` does it for the AI SDK loop.
// This is the zod-free core (exported from `agent/session` and `agent`); the zod
// schema of `qa_verdict` is in qa.ts. Imports the session and result only.
import { browseAgentErrorMessage, type BrowseAgentStatus } from "./result.js";
import { QA_ASSERT_TOOL, QA_ITEMS_MAX, QA_ITEM_ID_MAX_CHARS, QA_ITEM_REASON_MAX_CHARS, QA_VERDICT_TOOL, REASON_MAX_CHARS, cut, isObject, describeQaCheckFailure, type QaFinalSink } from "./qaChecks.js";
import { createSnapshotTracker, isIndexCheck } from "../shared/qaTargets.js";
import type { QaCheckRecord, QaOutcome, QaResult, QaStep, QaVerdictItem } from "./qaTypes.js";
import { createSeenList, harvestDiagnostics } from "../shared/diagnostics.js";
import { REPRO_KEY, redactTraceArgsTracked, redactTypedTextOfAct, withAllTypedTextRedacted, type TraceRedactionState } from "../shared/trace.js";
import { parseJsonObject, singleUseTool, type BrowseAgentExtraToolHooks, type BrowseAgentToolCall } from "./session.js";

export * from "./qaChecks.js";
export * from "../shared/qaTargets.js";
export * from "./qaJudge.js";

/** The principal of the QA prompt ("You are a browsing subagent working for a QA engineer"). */
export const QA_PRINCIPAL = "a QA engineer";
/** `qa.steps` of a result keeps this many steps (the last ones). */
export const QA_RESULT_MAX_STEPS = 30;
/** `text` values longer than this are cut in the recorded args. */
export const QA_STEP_TEXT_MAX_CHARS = 200;

/** The prompt section of a QA run. A host with its own full prompt text must include it. */
export const QA_PROMPT_SECTION = `You test a web app. The user message is one test scenario: do what it says in the browser, then check the expected result on the page.
To confirm an expected result, call \`${QA_ASSERT_TOOL}\`. It runs exact checks on the page: visible text, the state of an element, the value of an input, the number of matching elements, the page URL, console errors and failed requests. Use it for each result the scenario expects, before the verdict. A failed check does not end the test: look at the page, then decide.
When you have checked the result, call \`${QA_VERDICT_TOOL}\` exactly once, at the end. Use verdict \`pass\` when the app behaves as the scenario expects. Use verdict \`fail\` when it does not, and give the reason in one or two sentences: what you expected and what you saw. Give verdict \`pass\` only when the checks you rely on passed. Base the verdict only on what you saw on the page.
The scenario can list several checklist items, each with an ID. Then test all of them in this run. Sign in once and keep the session. Test the items in the order that needs the fewest steps. Give one entry in \`items\` for each listed item: \`pass\`, \`fail\`, or \`blocked\`. Use \`blocked\` when you could not test the item (an environment problem, a missing precondition, an external service that did not load). \`blocked\` is not a fail. Give verdict \`fail\` when any item failed. If you saw a defect outside the listed items (for example a crash), you can also give verdict \`fail\`. Then put that defect in \`reason\`. Otherwise give verdict \`pass\`.
Use the next rule only when you are about to give \`fail\` because a feature or an element is missing. First find the condition that makes it appear: a date near or after a deadline, a count at a limit, an amount above a threshold, an empty or a full list. If the scenario allows test data, make data at that boundary (just below, at, and just above the limit) and check again. Give \`fail\` for a missing feature only when it does not appear under its condition. Otherwise, mark it as missing and name the condition you tried in the reason.
Keyboard navigation: the result of a key press names the element that has focus after it (\`focused\`). When you move the focus with Tab or Shift+Tab, read \`focused\` after each press, and press Enter or Space only when \`focused\` names the element the scenario means. Do not count Tab presses blind. When the result has no \`focused\`, take a snapshot before the next key. A press with \`target\` or \`index\` focuses that element first: use it when the scenario does not test the Tab order.
Your own wrong step is not a defect of the app. When a step of yours acted on the wrong element (a wrong index, a key on the wrong focus), the result of that step says nothing about the app. Get back to the state the scenario needs (start the steps again, or make the data again), do the step on the right element, then check. Give verdict \`fail\` only for what the app did wrong after the right steps, and name the element you acted on in the reason. The other way round, do not hide a defect: when a step on the right element does not give the result the scenario expects, do not repeat that step or find another way until the result appears. Check the result after the step as the scenario says it.
Do not guess URLs. Reach a page through the links, buttons and menus of the app. Open a URL directly only when the scenario gives it, or when you saw it on a page or in a request of this app. A 404 on a URL you guessed is not a defect. It does not prove that a feature is missing.
A blocked step (a CAPTCHA, a login wall, a missing page) is not a fail. When the scenario has no items, do not call \`${QA_VERDICT_TOOL}\`. Explain in your final answer what blocked you. When the scenario has items, mark the item that the blocked step stops as \`blocked\`. Continue with the other items. Then call \`${QA_VERDICT_TOOL}\`. When every item is blocked, do not call \`${QA_VERDICT_TOOL}\`.`;

/** The input of `qa_verdict`. */
export interface QaVerdict {
  verdict: "pass" | "fail";
  reason: string;
  items?: QaVerdictItem[];
}

export type { QaAssertResult, QaCheck, QaCheckRecord, QaCheckResult, QaElementState, QaOutcome, QaResult, QaStep, QaVerdictItem } from "./qaTypes.js";

/**
 * Strict-mode placeholders: `items: null` and `items: []` mean "no items". Both the zod schema
 * (as a `z.preprocess`) and `parseQaVerdict` use it, so they agree.
 */
export function normalizeQaItems(input: unknown): unknown {
  if (input === null || (Array.isArray(input) && input.length === 0)) return undefined;
  return input;
}

/**
 * The cross-field rule of `qa_verdict` (one function for the zod `superRefine` and the hand check).
 * Returns the error text, or undefined when the verdict agrees with the items or there are no items.
 * A `fail` verdict with no failed item is allowed (a defect outside the listed items).
 */
export function qaItemsRuleError(verdict: "pass" | "fail", items: readonly QaVerdictItem[] | undefined): string | undefined {
  if (!items) return undefined;
  if (new Set(items.map((i) => i.id)).size !== items.length) return "items: ids must be unique.";
  const failed = items.some((i) => i.result === "fail");
  const passed = items.some((i) => i.result === "pass");
  if (!failed && !passed) return `items: every item is blocked. Do not call ${QA_VERDICT_TOOL}. Explain in your final answer what blocked you.`;
  if (failed && verdict !== "fail") return 'verdict: must be "fail" because an item failed.';
  return undefined;
}

/**
 * Checks `qa_verdict` input by hand (no zod). The rules are those of
 * `qaVerdictSchema`: verdict "pass" or "fail"; reason a string, trimmed, 1 to 500 chars;
 * optional `items` (1 to 20 entries; `null` and `[]` count as absent) that agree with the verdict.
 */
export function parseQaVerdict(input: unknown): { ok: true; value: QaVerdict } | { ok: false; errors: string[] } {
  const obj = isObject(input) ? input : undefined;
  const errors: string[] = [];
  const verdict: "pass" | "fail" | undefined = obj?.verdict === "pass" || obj?.verdict === "fail" ? obj.verdict : undefined;
  if (verdict === undefined) errors.push('verdict: expected "pass" or "fail"');
  const reason = typeof obj?.reason === "string" ? obj.reason.trim() : undefined;
  if (reason === undefined) errors.push("reason: expected a string");
  else if (reason.length < 1) errors.push("reason: must not be empty");
  else if (reason.length > REASON_MAX_CHARS) errors.push(`reason: must be at most ${REASON_MAX_CHARS} characters`);
  const rawItems = normalizeQaItems(obj?.items);
  let items: QaVerdictItem[] | undefined;
  if (rawItems !== undefined) {
    if (!Array.isArray(rawItems)) errors.push("items: expected an array");
    else if (rawItems.length > QA_ITEMS_MAX) errors.push(`items: at most ${QA_ITEMS_MAX} items`);
    else {
      const parsed: QaVerdictItem[] = [];
      rawItems.forEach((raw, i) => {
        const at = `items[${i}]`;
        if (!isObject(raw)) return void errors.push(`${at}: expected an object`);
        const id = typeof raw.id === "string" ? raw.id.trim() : undefined;
        if (id === undefined) errors.push(`${at}.id: expected a string`);
        else if (id.length < 1) errors.push(`${at}.id: must not be empty`);
        else if (id.length > QA_ITEM_ID_MAX_CHARS) errors.push(`${at}.id: must be at most ${QA_ITEM_ID_MAX_CHARS} characters`);
        const result = raw.result === "pass" || raw.result === "fail" || raw.result === "blocked" ? raw.result : undefined;
        if (result === undefined) errors.push(`${at}.result: expected "pass", "fail" or "blocked"`);
        const itemReason = typeof raw.reason === "string" ? raw.reason.trim() : undefined;
        if (itemReason === undefined) errors.push(`${at}.reason: expected a string`);
        else if (itemReason.length < 1) errors.push(`${at}.reason: must not be empty`);
        else if (itemReason.length > QA_ITEM_REASON_MAX_CHARS) errors.push(`${at}.reason: must be at most ${QA_ITEM_REASON_MAX_CHARS} characters`);
        if (id !== undefined && result !== undefined && itemReason !== undefined) parsed.push({ id, result, reason: itemReason });
      });
      items = parsed;
    }
  }
  if (errors.length === 0 && verdict !== undefined && items !== undefined) {
    const rule = qaItemsRuleError(verdict, items);
    if (rule) errors.push(rule);
  }
  if (errors.length > 0 || verdict === undefined || reason === undefined) return { ok: false, errors };
  return { ok: true, value: { verdict, reason, ...(items ? { items } : {}) } };
}

/** QA variant of the irreversible-step rule: the scenario asks for submits and test data, so the subagent rule ("stop") does not apply. */
export const QA_IRREVERSIBLE_LINE =
  "- Do the steps the scenario asks for, including submitting forms and creating test data on the app under test. Do a destructive or irreversible step (delete, send, pay, confirm) only when the scenario names that step. If the scenario asks you to open, read or check a dialog, do not confirm it. Close it or cancel it. Never pay with a real payment method, never send messages to real people outside the app, and never enter real personal data: use the test data the scenario gives or obvious fake data.";

/** The closing paragraph of a QA prompt. It names `qa_verdict`, so it is the last thing the model reads. */
export const QA_AGENT_CLOSING = `When you have checked the expected result, call \`${QA_VERDICT_TOOL}\` once. Do not call it when a blocked step (a CAPTCHA, a login or anti-bot wall, a missing page) stopped the whole scenario, or when every item is blocked. Then give a short final answer in plain text: what you checked, what you saw, and the final URL. Do not add facts you did not see. Do not open other pages after the verdict.`;

/** The result field the verdict tool hooks fill (`qaResultOf` folds it into `qa`). */
export const QA_VERDICT_FIELD = "qaVerdict";

/**
 * Hooks of `qa_verdict`: a second call is refused by the guard before it runs,
 * the first success ends the run (`endsRun`: the session stops asking the model),
 * and puts `{ verdict, reason, items? }` into the run result field
 * `qaVerdict`. A call with bad input is an error and does not use up the one
 * verdict. State is per session (`fork`).
 */
export function qaVerdictHooks(): BrowseAgentExtraToolHooks {
  return singleUseTool({
    name: QA_VERDICT_TOOL,
    isSuccess: (parsed) => parsed.ok === true,
    fields: (parsed) => ({ [QA_VERDICT_FIELD]: { verdict: parsed.verdict, reason: parsed.reason, ...(parsed.items !== undefined ? { items: parsed.items } : {}) } }),
    endsRun: true,
    doneMessage: (parsed) => `${QA_VERDICT_TOOL} was already called. The first verdict stays: ${String(parsed.verdict)}.`,
  });
}

/** Runs `qa_verdict` (zod-free): checks the input and returns the result string. */
export function executeQaVerdict(input: unknown): string {
  const parsed = parseQaVerdict(input);
  if (!parsed.ok) return JSON.stringify({ error: `${QA_VERDICT_TOOL}: ${parsed.errors.join("; ")}` });
  return JSON.stringify({ ok: true, ...parsed.value });
}

/** The outcome of a run. A verdict wins over a later `step_limit` or `timeout`. */
export function qaOutcome(status: BrowseAgentStatus, verdict: QaVerdict | undefined, failedAgentCheck?: QaCheckRecord): QaOutcome {
  if (status === "setup_failed") return "setup_failed";
  if (status === "aborted") return "aborted";
  if (verdict?.verdict === "pass") return failedAgentCheck ? "inconclusive" : "passed";
  if (verdict?.verdict === "fail") return "failed";
  return status === "done" ? "inconclusive" : "error";
}

/** The first failed check of the agent's MOST RECENT `qa_assert` call (an earlier, replaced check does not count). */
function failedInLastCall(lastCall: readonly QaCheckRecord[] | undefined): QaCheckRecord | undefined {
  return lastCall?.find((r) => !r.passed);
}

const STATUS_REASONS: Partial<Record<BrowseAgentStatus, string>> = {
  step_limit: "request limit reached",
  timeout: "deadline reached",
};

function verdictOf(fields: Record<string, unknown>): QaVerdict | undefined {
  // The hooks put validated data here; a host on the session core may put anything.
  const parsed = parseQaVerdict(fields[QA_VERDICT_FIELD]);
  return parsed.ok ? parsed.value : undefined;
}

/** `Agent said pass, but check failed: <check> (<detail>). Agent reason: <reason>`, within `REASON_MAX_CHARS`. */
function downgradedReason(failed: QaCheckRecord, agentReason: string): string {
  const head = `Agent said pass, but check failed: ${cut(describeQaCheckFailure(failed), 200)}. Agent reason: `;
  return `${head}${cut(agentReason, REASON_MAX_CHARS - head.length)}`;
}

/** The run-level lists a step recorder collects (`StepRecorder.extras()`): console errors, failed requests, check records. */
export type QaRunExtras = Pick<QaResult, "consoleErrors" | "consoleErrorsDropped" | "failedRequests" | "failedRequestsDropped" | "checks" | "pageAtCheck">;

/**
 * Builds the `qa` field from a run result (any object with `status`, `error`
 * and the `qaVerdict` field) and the recorded steps. `extras` (from the step
 * recorder) adds the console errors, failed requests and checks.
 */
export function qaResultOf(result: { status: BrowseAgentStatus; error?: unknown; [k: string]: unknown }, steps: readonly QaStep[], extras?: QaRunExtras, lastAgentCall?: readonly QaCheckRecord[]): QaResult {
  const verdict = verdictOf(result);
  // A pass verdict is downgraded when the agent's last qa_assert call still had a failed check.
  // Not with items: the last call covers only the last item, and the agent judged each item itself.
  const failed = verdict?.verdict === "pass" && !verdict.items ? failedInLastCall(lastAgentCall) : undefined;
  const outcome = qaOutcome(result.status, verdict, failed);
  // The run's own `error` is on the result already; `reason` does not copy it.
  const reason = failed && verdict ? downgradedReason(failed, verdict.reason) : verdict?.reason ?? (outcome === "error" && typeof result.error !== "string" ? (STATUS_REASONS[result.status] ?? `the run ended with status ${result.status}`) : undefined);
  const kept = steps.slice(-QA_RESULT_MAX_STEPS);
  return {
    outcome,
    ...(verdict ? { verdict: verdict.verdict } : {}),
    ...(reason !== undefined ? { reason } : {}),
    // The items stay as the agent gave them, also when a check downgraded the pass (see `applyFinalChecks`).
    ...(verdict?.items ? { items: verdict.items } : {}),
    steps: kept.map(({ ms: _ms, ...step }) => step),
    ...(steps.length > kept.length ? { stepsDropped: steps.length - kept.length } : {}),
    ...(extras ?? {}),
  };
}

const MAX_DEPTH = 6;

/** A copy of `value` with every long `text` string cut. Bounded depth, so an odd value cannot loop. */
function cutText(value: unknown, depth = 0): unknown {
  if (Array.isArray(value)) return depth >= MAX_DEPTH ? [] : value.map((v) => cutText(v, depth + 1));
  if (!value || typeof value !== "object") return value;
  if (depth >= MAX_DEPTH) return {};
  const out: Record<string, unknown> = {};
  for (const [key, v] of Object.entries(value)) {
    out[key] = key === "text" && typeof v === "string" && v.length > QA_STEP_TEXT_MAX_CHARS ? v.slice(0, QA_STEP_TEXT_MAX_CHARS) : cutText(v, depth + 1);
  }
  return out;
}

/** At most this many console errors (and as many failed requests) go into a `QaResult`. */
export const QA_RESULT_MAX_DIAGNOSTICS = 20;
/** The recorder remembers this many distinct entries per list (for check evaluation). */
const DIAGNOSTICS_MEMORY = 200;

export interface StepRecorder extends QaFinalSink {
  /** Pass this as `onToolCall`. */
  onToolCall(call: BrowseAgentToolCall): (result: { output?: string; error?: unknown }) => void;
  /** The check records of the agent's most recent `qa_assert` call (empty when none ran). */
  lastAgentCall(): QaCheckRecord[];
  /** Feeds the tracker with a tool output the model saw outside `onToolCall` (the snapshot of a fixture setup). Never throws. */
  observeOutput(output: unknown, tool?: string): void;
  /** The steps so far in call order. A call that has not ended is not ok. */
  steps(): QaStep[];
  /** The run-level lists for `qaResultOf`: deduped, first-seen order, capped, with dropped counters. Empty lists are absent. */
  extras(): QaRunExtras;
}

/**
 * The trail of a run: one step per tool the model called. It holds what the
 * MODEL asked (tool name and input), not the bridge calls the tool made, and
 * not the session's own pre-open. The fixture is applied outside the model's
 * tools, so its data cannot get here.
 */
export function createStepRecorder(now: () => number = Date.now): StepRecorder {
  // One record per call, in call order: the step, when it started, and whether it is still running.
  const slots: { step: QaStep; started: number; open: boolean }[] = [];
  // Typed text: the trace recorder's redaction (secret-looking fields, with memory of the focused field).
  const redactState: TraceRedactionState = { secretFocus: false };
  const argsOf = (input: unknown): unknown => {
    try {
      return cutText(redactTraceArgsTracked(input, redactState).value);
    } catch {
      return "[unavailable]";
    }
  };
  const consoleErrors = createSeenList(DIAGNOSTICS_MEMORY, QA_RESULT_MAX_DIAGNOSTICS);
  const failedRequests = createSeenList(DIAGNOSTICS_MEMORY, QA_RESULT_MAX_DIAGNOSTICS);
  const checks: QaCheckRecord[] = [];
  let lastAgentCall: QaCheckRecord[] = [];
  // Fallback for an assert answer without `target`: the latest element list the model received. Best effort; with parallel
  // tool calls "latest" can be the wrong snapshot. The authoritative source is the `target` in the answer.
  const snapshots = createSnapshotTracker();
  let pageAtCheck: { url: string; title: string } | undefined;
  return {
    seenConsoleErrors: () => consoleErrors.list(),
    seenFailedRequests: () => failedRequests.list(),
    addChecks(records, page) {
      // An answer with top-level `url` or `title` comes from a target-capable controller: its `target`s are all there is,
      // an index check without one stays unnamed on purpose (not evaluated). Only an answer with neither gets the tracker.
      const named = page
        ? records
        : records.map((r) => {
            if (r.target !== undefined || !isIndexCheck(r.check)) return r;
            const target = snapshots.describe((r.check as { index: number }).index);
            return target !== undefined ? { ...r, target } : r;
          });
      checks.push(...named);
      // The agent's records of one call arrive in one batch.
      if (named.some((r) => r.source === "agent")) {
        lastAgentCall = named.filter((r) => r.source === "agent");
        pageAtCheck = page ? (page.url !== "" ? { ...page } : undefined) : snapshots.page();
      }
    },
    lastAgentCall: () => [...lastAgentCall],
    addDiagnostics(d) {
      consoleErrors.add(d.consoleErrors);
      consoleErrors.lose(d.consoleErrorsDropped);
      failedRequests.add(d.failedRequests);
      failedRequests.lose(d.failedRequestsDropped);
    },
    extras() {
      return {
        ...(consoleErrors.list().length > 0 ? { consoleErrors: consoleErrors.kept() } : {}),
        ...(consoleErrors.dropped() > 0 ? { consoleErrorsDropped: consoleErrors.dropped() } : {}),
        ...(failedRequests.list().length > 0 ? { failedRequests: failedRequests.kept() } : {}),
        ...(failedRequests.dropped() > 0 ? { failedRequestsDropped: failedRequests.dropped() } : {}),
        ...(checks.length > 0 ? { checks: [...checks] } : {}),
        ...(pageAtCheck ? { pageAtCheck } : {}),
      };
    },
    onToolCall(call) {
      if (call.preOpen) {
        // No step, but the page load of the start page is the first thing the run saw: its errors count.
        return (result) => {
          if (result.error !== undefined) return;
          const parsed = parseJsonObject(result.output ?? "");
          harvestDiagnostics(parsed, consoleErrors, failedRequests);
          snapshots.observe(parsed, call.toolName);
        };
      }
      // The slot is taken when the call starts, so parallel calls keep their order.
      const slot = { step: { index: slots.length + 1, tool: call.toolName, args: argsOf(call.input), ok: false, error: "did not finish", ms: 0 } as QaStep, started: now(), open: true };
      slots.push(slot);
      return (result) => {
        const step: QaStep = { index: slot.step.index, tool: call.toolName, args: slot.step.args, ok: true, ms: Math.max(0, now() - slot.started) };
        let parsed: Record<string, unknown> = {};
        if (result.error !== undefined) {
          step.ok = false;
          step.error = browseAgentErrorMessage(result.error);
        } else {
          parsed = parseJsonObject(result.output ?? "");
          harvestDiagnostics(parsed, consoleErrors, failedRequests);
          snapshots.observe(parsed, call.toolName);
          const error = parsed.error;
          if (typeof error === "string") {
            step.ok = false;
            step.error = browseAgentErrorMessage(error);
          }
        }
        // Known secret values: the controller's secret mark, or no controller result, drops the typed text (as the trace does).
        if (call.toolName === "browse_act") {
          try {
            const completed = result.error === undefined && typeof parsed.completed === "number" ? Math.max(0, Math.floor(parsed.completed)) : 0;
            const marked = redactTypedTextOfAct(call.input, step.args, parsed[REPRO_KEY], { failed: !step.ok, completed });
            if (marked.changed) step.args = marked.args;
          } catch {
            step.args = withAllTypedTextRedacted(step.args);
          }
        }
        slot.step = step;
        slot.open = false;
      };
    },
    observeOutput(output, tool) {
      try {
        snapshots.observe(typeof output === "string" ? parseJsonObject(output) : output, tool);
      } catch {
        // Best effort.
      }
    },
    steps() {
      // A browse_act still running has no controller result yet: its typed text is dropped (fail closed).
      return slots.map((s) =>
        s.open ? { ...s.step, ms: Math.max(0, now() - s.started), ...(s.step.tool === "browse_act" ? { args: withAllTypedTextRedacted(s.step.args) } : {}) } : s.step,
      );
    },
  };
}
