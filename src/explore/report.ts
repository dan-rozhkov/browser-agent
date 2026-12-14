// The report a reviewer reads: report.json (the record) and report.md (the summary).
import type { BrowseTrace, BrowseTraceStep } from "../shared/trace.js";
import type { QaJudgeResult, QaOutcome } from "../shared/qaTypes.js";
import type { ExploreTriage } from "./triage.js";

export const EXPLORE_REPORT_FORMAT = "sideform.browser-agent-explore";
export const EXPLORE_REPORT_VERSION = 1;

export type ExploreStatus = "passed" | "failed" | "skipped" | "error";

export interface ExploreScenarioReport {
  /** `<nn>-<slug>`, also the name of the scenario's folder. */
  id: string;
  title: string;
  goal: string;
  checks: string[];
  /** The QA outcome; `error` also when the run threw. */
  outcome: QaOutcome;
  /** The run status of `runBrowseAgent` (`done`, `error`, `timeout`, ...). */
  status?: string;
  verdict?: "pass" | "fail";
  /** The verdict reason (lowered by the judge: `Judge: ... Agent verdict: ...`). */
  reason?: string;
  judge?: QaJudgeResult;
  /** Run error (model, browser). */
  error?: string;
  consoleErrors: string[];
  failedRequests: string[];
  /** Number of tool calls of the acting model. */
  steps: number;
  /** Repro steps from the trace, in plain words. */
  repro: string[];
  durationMs: number;
  /** Paths relative to the report folder. */
  files: { dir: string; finalScreenshot?: string; trace?: string };
  /**
   * The re-runs of a scenario whose first run failed (`confirmFailures`), at most two. When both passed,
   * `outcome` above is `inconclusive` (not reproduced); otherwise the finding stays `failed` (unless the
   * triage puts it on the scenario). The fields above are the first run's.
   */
  reruns?: ExploreRerun[];
  /**
   * When both triage answers quote impossible checks: one more run without them (`checks` are the ones it kept).
   * Only a pass of this run makes the outcome `inconclusive` ("Not a defect").
   */
  recheck?: ExploreRerun & { checks: string[] };
  /**
   * The triage of a failure that a re-run confirmed: `app` or `{ error }` keeps the finding; `scenario` (checks
   * that the scenario's own steps make impossible, in `expected`) leads to `recheck`.
   */
  triage?: ExploreTriage;
}

/** One re-run of a failed scenario. */
export interface ExploreRerun {
  outcome: QaOutcome;
  reason?: string;
  error?: string;
  steps: number;
  repro: string[];
  durationMs: number;
  /** Paths relative to the report folder, under `<id>/rerun-<n>/`. */
  files: { finalScreenshot?: string; trace?: string };
}

export interface ExploreReport {
  format: typeof EXPLORE_REPORT_FORMAT;
  version: typeof EXPLORE_REPORT_VERSION;
  status: ExploreStatus;
  /** 0 ran, no scenario failed and one passed (or skipped); 1 a scenario failed; 2 could not run, was stopped, or proved nothing. */
  exitCode: 0 | 1 | 2;
  changedSince: string;
  url?: string;
  model?: string;
  judgeModel?: string;
  startedAt: string;
  endedAt: string;
  /** Why the run was skipped or could not run. */
  message?: string;
  diff?: { files: string[]; dropped: { path: string; reason: string }[]; bytes: number; truncated: boolean };
  plan?: { userVisible: boolean; reason: string };
  summary: { total: number; passed: number; failed: number; inconclusive: number; error: number };
  scenarios: ExploreScenarioReport[];
}

/** `My scenario: Ünïcode!` -> `my-scenario-unicode`, at most 40 chars. */
export function slugify(text: string): string {
  const slug = text
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/, "");
  return slug || "scenario";
}

function quote(value: unknown): string {
  return JSON.stringify(String(value));
}

function describeAction(a: Record<string, unknown>): string {
  const action = typeof a.action === "string" ? a.action : "act";
  const where = typeof a.target === "string" ? ` ${quote(a.target)}` : typeof a.index === "number" ? ` element [${a.index}]` : "";
  switch (action) {
    case "type":
    case "fill":
      return `Type ${quote(a.text ?? "")}${where ? ` into${where}` : ""}`;
    case "select":
      return `Select ${quote(a.text ?? "")}${where ? ` in${where}` : ""}`;
    case "press":
      return `Press ${typeof a.key === "string" ? a.key : "a key"}${where ? ` on${where}` : ""}`;
    case "scroll":
      return `Scroll${where ? ` in${where}` : ""}${typeof a.amount === "number" ? ` by ${a.amount}` : ""}`;
    case "wait":
      return `Wait${typeof a.ms === "number" ? ` ${a.ms} ms` : ""}`;
    case "navigate":
    case "goto":
      return `Go to ${typeof a.url === "string" ? a.url : (a.text ?? "a page")}`;
    case "viewport":
      return `Set the viewport to ${typeof a.device === "string" ? a.device : `${a.width}x${a.height}`}`;
    default:
      return `${action.charAt(0).toUpperCase()}${action.slice(1)}${where}`;
  }
}

/** One trace step in plain words, or undefined for a step that is not a user action (snapshots, the verdict). */
export function describeTraceStep(step: BrowseTraceStep): string[] {
  const args = (step.args && typeof step.args === "object" ? step.args : {}) as Record<string, unknown>;
  const failed = step.ok ? "" : ` (failed${step.error ? `: ${step.error.slice(0, 160)}` : ""})`;
  switch (step.tool) {
    case "browse_open":
      return [`Open ${typeof args.url === "string" ? args.url : "the page"}${failed}`];
    case "browse_act": {
      const entries = Array.isArray(args.actions) ? (args.actions as Record<string, unknown>[]) : [args];
      return entries.map((e, i) => `${describeAction(e)}${i === entries.length - 1 ? failed : ""}`);
    }
    case "browse_tabs":
      return [`Tabs: ${typeof args.action === "string" ? args.action : "list"}${failed}`];
    case "browse_read":
      return [`Read the page${failed}`];
    case "qa_assert": {
      const passed = /"passed"\s*:\s*false/.test(step.output ?? "") ? " -> failed" : step.ok ? "" : failed;
      return [`Check ${JSON.stringify(args.checks ?? args).slice(0, 200)}${passed}`];
    }
    default:
      return [];
  }
}

/** Repro steps from a trace: user actions and checks, in order. */
export function reproSteps(trace: BrowseTrace | undefined): string[] {
  if (!trace) return [];
  return trace.steps.flatMap(describeTraceStep).slice(0, 60);
}

export function summarize(scenarios: ExploreScenarioReport[]): ExploreReport["summary"] {
  const count = (o: QaOutcome[]) => scenarios.filter((s) => o.includes(s.outcome)).length;
  return {
    total: scenarios.length,
    passed: count(["passed"]),
    failed: count(["failed"]),
    inconclusive: count(["inconclusive"]),
    error: count(["error", "setup_failed", "aborted"]),
  };
}

function cell(text: string | undefined): string {
  return (text ?? "").replace(/\|/g, "\\|").replace(/\s+/g, " ").trim().slice(0, 160);
}

function judgeText(judge: QaJudgeResult | undefined): string {
  if (!judge) return "";
  return "error" in judge ? `error: ${judge.error}` : `${judge.verdict}: ${judge.reason}`;
}

const OUTCOME_ORDER: QaOutcome[] = ["failed", "error", "setup_failed", "inconclusive", "aborted", "passed"];

/** report.md: a headline, a table, then the findings (failed first) with repro steps. */
export function renderMarkdown(report: ExploreReport): string {
  const lines: string[] = [];
  lines.push(`# Explore report: changes since \`${report.changedSince}\``);
  lines.push("");
  const s = report.summary;
  if (report.status === "skipped") {
    lines.push(`**Result: skipped: no user-visible change.** ${report.message ?? report.plan?.reason ?? ""}`.trim());
  } else if (report.status === "error" && s.total === 0) {
    lines.push(`**Result: could not run.** ${report.message ?? ""}`.trim());
  } else {
    const verdict = report.status === "failed" ? "FAILED: at least one scenario found a defect" : report.status === "error" ? "ERROR: no usable result, nothing was proven" : "passed: no scenario failed";
    lines.push(`**Result: ${verdict}.** ${s.total} scenarios: ${s.passed} passed, ${s.failed} failed, ${s.inconclusive} inconclusive, ${s.error} error.`);
    if (report.message) lines.push("", report.message);
  }
  lines.push("");
  const meta = [
    report.url ? `App: ${report.url}` : undefined,
    report.model ? `Model: ${report.model}` : undefined,
    report.judgeModel ? `Judge: ${report.judgeModel}` : "Judge: none",
    report.diff ? `Diff: ${report.diff.files.length} file${report.diff.files.length === 1 ? "" : "s"}${report.diff.truncated ? " (cut for the planner)" : ""}` : undefined,
  ].filter(Boolean);
  lines.push(meta.join(" | "));
  if (report.plan && report.status !== "skipped") lines.push("", `What changed for a user: ${report.plan.reason}`);
  if (report.scenarios.length === 0) return `${lines.join("\n")}\n`;

  lines.push("", "| # | Scenario | Outcome | Reason | Judge | Console errors | Failed requests | Steps |", "|---|---|---|---|---|---|---|---|");
  report.scenarios.forEach((sc, i) => {
    lines.push(`| ${i + 1} | ${cell(sc.title)} | ${sc.outcome} | ${cell(sc.reason ?? sc.error)} | ${cell(judgeText(sc.judge))} | ${sc.consoleErrors.length} | ${sc.failedRequests.length} | ${sc.steps} |`);
  });

  const ordered = [...report.scenarios].sort((a, b) => OUTCOME_ORDER.indexOf(a.outcome) - OUTCOME_ORDER.indexOf(b.outcome));
  lines.push("", "## Scenarios");
  for (const sc of ordered) {
    lines.push("", `### ${sc.outcome === "failed" ? "FAILED" : sc.outcome}: ${sc.title}`, "");
    lines.push(`Goal: ${sc.goal}`);
    if (sc.checks.length) lines.push("", "Expected:", ...sc.checks.map((c) => `- ${c}`));
    if (sc.reason) lines.push("", `Verdict: ${sc.reason}`);
    if (sc.judge) lines.push("", `Judge: ${judgeText(sc.judge)}`);
    if (sc.error) lines.push("", `Error: ${sc.error}`);
    if (sc.repro.length) lines.push("", "Steps to reproduce:", ...sc.repro.map((r, i) => `${i + 1}. ${r}`));
    if (sc.consoleErrors.length) lines.push("", "Console errors:", ...sc.consoleErrors.map((e) => `- \`${e.replace(/`/g, "'").slice(0, 300)}\``));
    if (sc.failedRequests.length) lines.push("", "Failed requests:", ...sc.failedRequests.map((e) => `- \`${e.replace(/`/g, "'").slice(0, 300)}\``));
    const files = [sc.files.finalScreenshot ? `[final screenshot](${sc.files.finalScreenshot})` : undefined, sc.files.trace ? `[trace](${sc.files.trace})` : undefined].filter(Boolean);
    if (files.length) lines.push("", `Files: ${files.join(", ")}`);
    (sc.reruns ?? []).forEach((rr, n) => {
      const rrFiles = [rr.files.finalScreenshot ? `[final screenshot](${rr.files.finalScreenshot})` : undefined, rr.files.trace ? `[trace](${rr.files.trace})` : undefined].filter(Boolean);
      lines.push("", `Re-run ${n + 1} to confirm the failure: ${rr.outcome}${rr.reason || rr.error ? `. ${rr.reason ?? rr.error}` : ""}${rrFiles.length ? ` (${rrFiles.join(", ")})` : ""}`);
    });
    if (sc.triage) lines.push("", `Triage: ${"error" in sc.triage ? `error: ${sc.triage.error}` : `${sc.triage.cause}: ${sc.triage.reason}${sc.triage.expected?.length ? ` Impossible expected results: ${sc.triage.expected.map((e) => `"${e}"`).join(", ")}` : ""}`}`);
    if (sc.recheck) lines.push("", `Run without the impossible expected results: ${sc.recheck.outcome}${sc.recheck.reason || sc.recheck.error ? `. ${sc.recheck.reason ?? sc.recheck.error}` : ""}`);
  }
  lines.push(
    "",
    "Findings are the agent's claims plus evidence, not verified reproductions: compare the verdict with the screenshot before you file a bug.",
  );
  return `${lines.join("\n")}\n`;
}
