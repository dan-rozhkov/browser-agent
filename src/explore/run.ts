// runExplore: diff -> plan -> one QA run per scenario in a real browser -> report files.
import { lstat, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { LanguageModel } from "ai";
import type { Browser } from "playwright-core";
import { runBrowseAgent } from "../agent/aiSdk.js";
import { QA_JUDGE_CONTEXT_MAX_CHARS } from "../agent/qaJudge.js";
import { REASON_MAX_CHARS, cut } from "../shared/qaChecks.js";
import { redactUrlSecrets, splitTraceAssets, type BrowseTrace } from "../shared/trace.js";
import type { QaOutcome } from "../shared/qaTypes.js";
import { EXPLORE_TRIAGE_VOTES, triageFailure } from "./triage.js";
import { filterDiff, readGitDiff, type FilteredDiff } from "./diff.js";
import { modelFromEnv } from "./env.js";
import { EXPLORE_DEFAULT_MAX_SCENARIOS, planScenarios, scenarioGoal, type ExplorePlan, type ExploreScenario } from "./plan.js";
import {
  EXPLORE_REPORT_FORMAT,
  EXPLORE_REPORT_VERSION,
  renderMarkdown,
  reproSteps,
  slugify,
  summarize,
  type ExploreReport,
  type ExploreRerun,
  type ExploreScenarioReport,
} from "./report.js";

export const EXPLORE_DEFAULT_OUT = ".browser-agent/results/explore";
export const EXPLORE_DEFAULT_CONCURRENCY = 3;
/** Re-runs of a failed scenario at most (`confirmFailures`). */
export const EXPLORE_MAX_RERUNS = 2;

export interface ExploreOptions {
  /** Git ref of the base: the diff is `git diff <ref>...HEAD`. */
  changedSince: string;
  /** The running app. Default: `env.APP_URL`. Required unless the change is skipped. */
  url?: string;
  /** Report folder. Default `.browser-agent/results/explore` (relative to `cwd`). */
  out?: string;
  /** Most scenarios. Default 5. */
  max?: number;
  /** Scenarios at once, each in its own browser context. Default 3. */
  concurrency?: number;
  /** Extra text for the planner (the issue, acceptance criteria); the judge gets it as context too. */
  context?: string;
  /** The git checkout. Default `process.cwd()`. */
  cwd?: string;
  /** Environment for `modelFromEnv` and `APP_URL`. Default `process.env`. */
  env?: NodeJS.ProcessEnv;
  /** The planning and acting model. Default: `modelFromEnv(env).model`. */
  model?: LanguageModel;
  /** The QA judge. Default: `modelFromEnv(env).judge` (none when unset). */
  judge?: LanguageModel;
  /** Names for the report. */
  modelId?: string;
  judgeId?: string;
  /** Provider options of the acting model. Default: those of `modelFromEnv` (reasoning off on OpenRouter). */
  providerOptions?: Record<string, Record<string, unknown>>;
  /** A browser to use (not closed). Default: a headless Chromium from `playwright-core`, closed at the end. */
  browser?: Browser;
  /** Default true. */
  headless?: boolean;
  /**
   * Re-run a failed scenario, in a fresh browser context, before it counts as a finding. Default true.
   * Up to two re-runs: a failure that comes back in either is confirmed; one that both re-runs pass is
   * `inconclusive` (not reproduced), because a defect of the app fails every time while a wrong step of the
   * agent (a key on the wrong focus) does not. The re-runs are in `reruns` of the scenario; their files are
   * in `<scenario>/rerun-<n>/`.
   * When a re-run fails too, the judge (else the acting model) triages the failure twice, independently. When
   * both answers quote checks of the scenario that its own steps make impossible (such a scenario fails every
   * run), the scenario runs once more without those checks (`recheck`); only when that run passes is it
   * `inconclusive` ("Not a defect"). The deciding answer is in `triage` of the scenario.
   */
  confirmFailures?: boolean;
  /** Per-scenario request cap and deadline of `runBrowseAgent`. */
  maxRequests?: number;
  deadlineMs?: number;
  signal?: AbortSignal;
  /** Progress lines. Default: none. The CLI prints them to stderr. */
  log?: (line: string) => void;
}

export interface ExploreResult {
  /**
   * 0 ran, no scenario failed and at least one passed (or skipped); 1 at least one scenario failed;
   * 2 could not run, was stopped by the signal, or no scenario passed or failed (nothing was proven).
   */
  exitCode: 0 | 1 | 2;
  report: ExploreReport;
  outDir: string;
  /** Absent when the report could not be written (`writeError`). */
  reportPath?: string;
  jsonPath?: string;
  writeError?: string;
}

/** Thrown inside runExplore for a "could not run" condition. */
class CannotRun extends Error {}

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** Run `fn` over `items` with at most `limit` at once. Results keep the input order. */
async function pool<T, R>(items: T[], limit: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i]!, i);
      }
    }),
  );
  return out;
}

const DATA_URL = /^data:([^;,]+)(;base64)?,(.*)$/s;
function decodeDataUrl(url: string): Buffer | undefined {
  const m = DATA_URL.exec(url);
  if (!m) return undefined;
  return m[2] ? Buffer.from(m[3]!, "base64") : Buffer.from(decodeURIComponent(m[3]!), "utf8");
}

function imageExt(mediaType: string): string {
  const t = mediaType.toLowerCase();
  return t.includes("png") ? "png" : t.includes("webp") ? "webp" : "jpg";
}

/** A scenario folder name as `runExplore` makes it: `<nn>-<slug>`. Nothing else is ever deleted as one. */
const SCENARIO_DIR = /^\d{2,}-[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Text of the report with each URL's `user:pass@` and secret-named params redacted. */
function scrubUrls(text: string): string {
  return text.replace(/[a-z][a-z0-9+.-]*:\/\/[^\s"'<>`]+/gi, (u) => redactUrlSecrets(u));
}

/**
 * Prepares `outDir` for a run and removes the files of an earlier run of this tool there: only when
 * `report.json` is this tool's report (its `format`), and then only `report.json`, `report.md` and the
 * scenario folders that report lists (real directories, not symlinks). Other files are never touched.
 * Throws `CannotRun` when the folder holds a `report.json` or `report.md` that is not this tool's, so a
 * run never overwrites a user's file.
 */
async function clearOut(outDir: string): Promise<void> {
  const jsonPath = join(outDir, "report.json");
  const mdPath = join(outDir, "report.md");
  const exists = async (p: string) => (await lstat(p).catch(() => null)) !== null;
  let previous: unknown;
  if (await exists(jsonPath)) {
    try {
      previous = JSON.parse(await readFile(jsonPath, "utf8"));
    } catch {
      previous = undefined;
    }
    if (!previous || typeof previous !== "object" || (previous as { format?: unknown }).format !== EXPLORE_REPORT_FORMAT) {
      throw new CannotRun(`${jsonPath} is not a report of browser-agent-explore: choose another --out folder (nothing was changed)`);
    }
  } else if (await exists(mdPath)) {
    throw new CannotRun(`${mdPath} exists without a report.json of browser-agent-explore: choose another --out folder (nothing was changed)`);
  }
  if (!previous) return;
  const scenarios = (previous as { scenarios?: unknown }).scenarios;
  const dirs = Array.isArray(scenarios)
    ? scenarios.map((sc) => (sc && typeof sc === "object" ? (sc as { files?: { dir?: unknown } }).files?.dir : undefined)).filter((d): d is string => typeof d === "string" && SCENARIO_DIR.test(d))
    : [];
  for (const d of new Set(dirs)) {
    const p = join(outDir, d);
    const st = await lstat(p).catch(() => null);
    if (st?.isDirectory()) await rm(p, { recursive: true, force: true });
  }
  await rm(mdPath, { force: true });
  await rm(jsonPath, { force: true });
}

async function writeTrace(dir: string, trace: BrowseTrace): Promise<void> {
  const { manifest, assets } = splitTraceAssets(trace);
  for (const asset of assets) {
    const bytes = decodeDataUrl(asset.dataUrl);
    if (!bytes) continue;
    const file = join(dir, asset.path);
    await mkdir(join(file, ".."), { recursive: true });
    await writeFile(file, bytes);
  }
  await writeFile(join(dir, "trace.json"), `${JSON.stringify(manifest, null, 2)}\n`);
}

/**
 * Explores a change: reads the diff since `changedSince`, plans scenarios for the user-visible behavior it
 * changes, runs each in QA mode (with the judge when there is one) in its own browser context, and writes
 * `report.json` and `report.md` to `out`. Never throws for a run failure: the exit code says it.
 */
export async function runExplore(opts: ExploreOptions): Promise<ExploreResult> {
  const env = opts.env ?? process.env;
  const cwd = opts.cwd ?? process.cwd();
  const outDir = resolve(cwd, opts.out ?? EXPLORE_DEFAULT_OUT);
  const log = opts.log ?? (() => undefined);
  const max = opts.max ?? EXPLORE_DEFAULT_MAX_SCENARIOS;
  const concurrency = opts.concurrency ?? EXPLORE_DEFAULT_CONCURRENCY;
  const startedAt = new Date().toISOString();
  const report: ExploreReport = {
    format: EXPLORE_REPORT_FORMAT,
    version: EXPLORE_REPORT_VERSION,
    status: "error",
    exitCode: 2,
    changedSince: opts.changedSince,
    startedAt,
    endedAt: startedAt,
    summary: summarize([]),
    scenarios: [],
  };

  // Set once `outDir` is known to hold no file of someone else: only then are the report files written.
  let outReady = false;
  try {
    if (!Number.isInteger(max) || max < 1) throw new CannotRun(`max must be an integer of at least 1 (got ${max})`);
    if (!Number.isInteger(concurrency) || concurrency < 1) throw new CannotRun(`concurrency must be an integer of at least 1 (got ${concurrency})`);
    await mkdir(outDir, { recursive: true });
    await clearOut(outDir);
    outReady = true;

    // 1. The diff.
    let diff: FilteredDiff;
    try {
      diff = filterDiff(await readGitDiff(opts.changedSince, cwd));
    } catch (e) {
      throw new CannotRun(`git: ${errorText(e)}`);
    }
    report.diff = { files: diff.files, dropped: diff.dropped, bytes: diff.bytes, truncated: diff.truncated };
    log(`explore: ${diff.files.length} changed files since ${opts.changedSince}${diff.dropped.length ? ` (${diff.dropped.length} skipped: lockfiles, generated, binary)` : ""}`);
    if (diff.files.length === 0) {
      report.status = "skipped";
      report.exitCode = 0;
      report.message = "The diff has no files to test (empty, or only lockfiles, generated or binary files).";
      return await finish(report, outDir);
    }

    // 2. The models.
    let model = opts.model;
    let judge = opts.judge;
    let modelId = opts.modelId;
    let judgeId = opts.judgeId;
    let providerOptions = opts.providerOptions;
    if (!model) {
      let fromEnv;
      try {
        fromEnv = await modelFromEnv(env);
      } catch (e) {
        throw new CannotRun(errorText(e));
      }
      if (!fromEnv.model) throw new CannotRun("no model: set BROWSER_AGENT_API_KEY or OPENROUTER_API_KEY (and optionally BROWSER_AGENT_MODEL, BROWSER_AGENT_BASE_URL)");
      model = fromEnv.model;
      modelId ??= fromEnv.modelId;
      providerOptions ??= fromEnv.providerOptions;
      if (!judge && fromEnv.judge) {
        judge = fromEnv.judge;
        judgeId ??= fromEnv.judgeId;
      }
    }
    if (modelId) report.model = modelId;
    if (judge) report.judgeModel = judgeId ?? "custom";

    // 3. The app URL.
    const url = opts.url ?? env.APP_URL;
    if (!url) throw new CannotRun("no app URL: pass --url <url> or set APP_URL");
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") throw new Error("not http(s)");
    } catch {
      throw new CannotRun(`invalid app URL "${redactUrlSecrets(url)}"`);
    }
    report.url = redactUrlSecrets(url);

    // 4. The plan.
    log(`explore: planning scenarios with ${modelId ?? "the model"}`);
    let plan: ExplorePlan;
    try {
      plan = await planScenarios({
        model,
        diff: diff.text,
        files: diff.files,
        max,
        ...(opts.context ? { context: opts.context } : {}),
        ...(providerOptions ? { providerOptions } : {}),
        ...(opts.signal ? { signal: opts.signal } : {}),
      });
    } catch (e) {
      throw new CannotRun(`planner: ${errorText(e)}`);
    }
    report.plan = { userVisible: plan.userVisible, reason: plan.reason };
    if (!plan.userVisible) {
      report.status = "skipped";
      report.exitCode = 0;
      report.message = plan.reason;
      log(`explore: skipped: no user-visible change. ${plan.reason}`);
      return await finish(report, outDir);
    }
    if (plan.scenarios.length === 0) {
      // The planner saw a user-visible change and wrote nothing to test it: nothing was proven.
      throw new CannotRun(`the planner says the change is user-visible but wrote no scenario: nothing was tested. ${plan.reason}`);
    }
    log(`explore: ${plan.scenarios.length} scenarios`);

    // 5. The runs.
    let browser = opts.browser;
    const ownBrowser = !browser;
    let playwrightContexts: typeof import("../adapters/playwright.js").playwrightContexts;
    try {
      ({ playwrightContexts } = await import("../adapters/playwright.js"));
      if (!browser) {
        const { chromium } = await import("playwright-core");
        browser = await chromium.launch({ headless: opts.headless ?? true });
      }
    } catch (e) {
      throw new CannotRun(`browser: could not launch Chromium (${errorText(e)}). Install it with: npx playwright install chromium`);
    }
    try {
      const open = playwrightContexts(browser);
      const judgeContext = opts.context?.slice(0, QA_JUDGE_CONTEXT_MAX_CHARS);
      const width = Math.max(2, String(plan.scenarios.length).length);
      report.scenarios = await pool(plan.scenarios, concurrency, (sc, i) =>
        runScenario({
          sc,
          id: `${String(i + 1).padStart(width, "0")}-${slugify(sc.title)}`,
          outDir,
          open,
          model: model!,
          url,
          ...(judge ? { judge } : {}),
          ...(judgeContext ? { judgeContext } : {}),
          change: [plan.reason, opts.context?.trim()].filter(Boolean).join("\n\n"),
          ...(providerOptions ? { providerOptions } : {}),
          opts,
          log,
        }),
      );
    } finally {
      if (ownBrowser) await browser.close().catch(() => undefined);
    }

    report.summary = summarize(report.scenarios);
    const s = report.summary;
    const aborted = opts.signal?.aborted === true || report.scenarios.some((sc) => sc.outcome === "aborted");
    if (aborted) {
      // A stopped run is not a result: a scenario that did not finish could have failed.
      report.status = "error";
      report.exitCode = 2;
      report.message = `The run was stopped (interrupted or aborted) before every scenario finished: the result is incomplete.${s.failed > 0 ? ` ${s.failed} scenario(s) failed before the stop: read them.` : ""}`;
    } else if (s.failed > 0) {
      report.status = "failed";
      report.exitCode = 1;
    } else if (s.error === s.total) {
      report.status = "error";
      report.exitCode = 2;
      report.message = "Every scenario ended in an error: nothing was tested. See the errors below.";
    } else if (s.passed === 0) {
      report.status = "error";
      report.exitCode = 2;
      const notRepro = report.scenarios.filter(notReproduced).length;
      report.message = `No scenario passed or failed (${s.inconclusive} inconclusive, ${s.error} error${notRepro ? `; ${notRepro} failed once and passed both re-runs: not reproduced, maybe an intermittent defect` : ""}): nothing was proven. See the scenarios below.`;
    } else {
      report.status = "passed";
      report.exitCode = 0;
      const unproven = s.inconclusive + s.error;
      const notRepro = report.scenarios.filter(notReproduced).length;
      if (unproven > 0)
        report.message = `${unproven} scenario(s) ended without a verdict${notRepro ? ` (${notRepro} failed once and passed both re-runs: not reproduced, maybe an intermittent defect)` : ""}: read them before you count this as a pass.`;
    }
    return await finish(report, outDir);
  } catch (e) {
    report.status = "error";
    report.exitCode = 2;
    report.message = e instanceof CannotRun ? e.message : `unexpected error: ${errorText(e)}`;
    if (!outReady) {
      report.endedAt = new Date().toISOString();
      const r = ordered(report);
      return { exitCode: r.exitCode, report: r, outDir, writeError: `not written: ${r.message}` };
    }
    return await finish(report, outDir);
  }
}

interface ScenarioRun {
  sc: ExploreScenario;
  id: string;
  outDir: string;
  open: () => Promise<{ browser: import("../loop/bridge.js").BrowserBridge; close(): Promise<void> }>;
  model: LanguageModel;
  judge?: LanguageModel;
  judgeContext?: string;
  /** What the change does for a user (the plan's reason, then `context`): for the triage. */
  change: string;
  url: string;
  providerOptions?: Record<string, Record<string, unknown>>;
  opts: ExploreOptions;
  log: (line: string) => void;
}

/** One run of a scenario: what `runBrowseAgent` gave, with its files written to `dir` (`files` paths start with `prefix`). `rerun`: 0 for the first run, else the number of the re-run of a failure. */
interface Attempt {
  outcome: QaOutcome;
  status?: string;
  verdict?: "pass" | "fail";
  reason?: string;
  judge?: ExploreScenarioReport["judge"];
  error?: string;
  consoleErrors: string[];
  failedRequests: string[];
  steps: number;
  repro: string[];
  durationMs: number;
  files: { finalScreenshot?: string; trace?: string };
}

async function runAttempt(run: ScenarioRun, dir: string, prefix: string, rerun: number | "recheck", sc: ExploreScenario = run.sc): Promise<Attempt> {
  const { id, opts } = run;
  const started = Date.now();
  const entry: Attempt = { outcome: "error", consoleErrors: [], failedRequests: [], steps: 0, repro: [], durationMs: 0, files: {} };
  let shot: { mediaType: string; base64: string } | undefined;
  let trace: BrowseTrace | undefined;
  let opened: Awaited<ReturnType<ScenarioRun["open"]>> | undefined;
  try {
    // Not recursive: a folder of the same name that an earlier run of this tool did not make is not reused.
    await mkdir(dir).catch((e: NodeJS.ErrnoException) => {
      throw e.code === "EEXIST" ? new Error(`${dir} already exists and no earlier report.json of this tool lists it: it was left alone`) : e;
    });
    opened = await run.open();
    const result = await runBrowseAgent(scenarioGoal(sc), {
      model: run.model,
      browser: opened.browser,
      url: run.url,
      runId: `${id}${rerun === "recheck" ? "-recheck" : rerun ? `-rerun-${rerun}` : ""}`.replace(/[^A-Za-z0-9_-]/g, "-").slice(0, 64),
      ...(run.providerOptions ? { providerOptions: run.providerOptions } : {}),
      ...(opts.signal ? { signal: opts.signal } : {}),
      ...(opts.maxRequests !== undefined ? { maxRequests: opts.maxRequests } : {}),
      ...(opts.deadlineMs !== undefined ? { deadlineMs: opts.deadlineMs } : {}),
      qa: {
        onScreenshot: (img) => {
          shot = img;
        },
        ...(run.judge ? { judge: { model: run.judge, ...(run.judgeContext ? { context: run.judgeContext } : {}) } } : {}),
      },
      trace: {
        labels: { tool: "browser-agent-explore", scenario: id },
        onTrace: (t) => {
          trace = t;
        },
      },
    });
    const qa = result.qa;
    entry.status = result.status;
    entry.outcome = (qa?.outcome ?? "error") as QaOutcome;
    if (qa?.verdict) entry.verdict = qa.verdict;
    if (qa?.reason) entry.reason = qa.reason;
    if (qa?.judge) entry.judge = qa.judge;
    // A pass the judge could not review is not proven: it counts as inconclusive, not as passed.
    if (entry.outcome === "passed" && qa?.judge && "error" in qa.judge) {
      entry.outcome = "inconclusive";
      entry.reason = `Judge error: ${qa.judge.error}. Agent verdict: ${qa.reason ?? ""}`.trim();
    }
    if (result.error) entry.error = result.error;
    entry.consoleErrors = qa?.consoleErrors ?? [];
    entry.failedRequests = qa?.failedRequests ?? [];
    entry.steps = (qa?.steps.length ?? 0) + (qa?.stepsDropped ?? 0);
  } catch (e) {
    entry.outcome = "error";
    entry.error = errorText(e);
  } finally {
    await opened?.close().catch(() => undefined);
  }
  entry.durationMs = Date.now() - started;
  try {
    if (shot) {
      const name = `final.${imageExt(shot.mediaType)}`;
      await writeFile(join(dir, name), Buffer.from(shot.base64, "base64"));
      entry.files.finalScreenshot = `${prefix}${name}`;
    }
    if (trace) {
      await writeTrace(dir, trace);
      entry.files.trace = `${prefix}trace.json`;
      entry.repro = reproSteps(trace);
    }
  } catch (e) {
    entry.error = [entry.error, `could not write the scenario files: ${errorText(e)}`].filter(Boolean).join("; ");
  }
  return entry;
}

/** A scenario that failed once and passed every re-run (`Not reproduced`). */
function notReproduced(sc: ExploreScenarioReport): boolean {
  return sc.outcome === "inconclusive" && sc.reruns !== undefined && sc.reruns.length > 0 && sc.reruns.every((r) => r.outcome === "passed");
}

/** Read through a call: TypeScript narrows a property it saw before an await. */
function stopped(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true;
}

/** `Not reproduced: ...` within `REASON_MAX_CHARS`. */
function notReproducedReason(first: string | undefined): string {
  const head = "Not reproduced: the scenario failed once, then passed on two re-runs in a fresh browser. Read the first run before you file a bug. First run: ";
  return `${head}${cut(first ?? "fail", REASON_MAX_CHARS - head.length)}`;
}

/** `Not a defect (...): <triage reason>. First run: <reason>`, within `REASON_MAX_CHARS`. */
function notADefectReason(triage: string, first: string | undefined): string {
  const head = "Not a defect (the scenario's expected result is wrong; it passed without it): ";
  const room = REASON_MAX_CHARS - head.length - ". First run: ".length;
  const t = cut(triage.trim().replace(/\.+$/, ""), Math.max(room >> 1, room - (first ?? "fail").length));
  return `${head}${t}. First run: ${cut(first ?? "fail", room - t.length)}`;
}

async function runScenario(run: ScenarioRun): Promise<ExploreScenarioReport> {
  const { sc, id, outDir, opts } = run;
  const dir = join(outDir, id);
  const first = await runAttempt(run, dir, `${id}/`, 0);
  const entry: ExploreScenarioReport = {
    id,
    title: sc.title,
    goal: sc.goal,
    checks: sc.checks,
    outcome: first.outcome,
    ...(first.status !== undefined ? { status: first.status } : {}),
    ...(first.verdict !== undefined ? { verdict: first.verdict } : {}),
    ...(first.reason !== undefined ? { reason: first.reason } : {}),
    ...(first.judge !== undefined ? { judge: first.judge } : {}),
    ...(first.error !== undefined ? { error: first.error } : {}),
    consoleErrors: first.consoleErrors,
    failedRequests: first.failedRequests,
    steps: first.steps,
    repro: first.repro,
    durationMs: first.durationMs,
    files: { dir: id, ...first.files },
  };
  // A finding needs a second failed run. A failure that does not come back in two re-runs (a wrong step of
  // the agent) is not reproduced; one that comes back in either is confirmed. A re-run without a verdict
  // (inconclusive, error) does not show that the first run was wrong: the finding stays, and no more runs.
  if (first.outcome === "failed" && opts.confirmFailures !== false && opts.signal?.aborted !== true) {
    run.log(`explore: failed       ${id}  re-running to confirm`);
    const reruns: ExploreRerun[] = [];
    let failedAgain: Attempt | undefined;
    for (let n = 1; n <= EXPLORE_MAX_RERUNS && failedAgain === undefined; n++) {
      const again = await runAttempt(run, join(dir, `rerun-${n}`), `${id}/rerun-${n}/`, n);
      reruns.push({
        outcome: again.outcome,
        ...(again.reason !== undefined ? { reason: again.reason } : {}),
        ...(again.error !== undefined ? { error: again.error } : {}),
        steps: again.steps,
        repro: again.repro,
        durationMs: again.durationMs,
        files: again.files,
      });
      entry.durationMs += again.durationMs;
      if (again.outcome === "failed") failedAgain = again;
      else if (again.outcome !== "passed" || stopped(opts.signal)) break;
    }
    entry.reruns = reruns;
    if (failedAgain) {
      // Failed again: a defect of the app, or a wrong expectation of the plan (it fails every time too).
      // Two independent answers; only two `scenario` answers lower the finding (one wrong answer must not hide a defect).
      // The second answer is sampled (temperature 1), so the two do not repeat one deterministic mistake.
      const ask = (_: unknown, i: number) =>
        triageFailure({
          ...(i > 0 ? { temperature: 1 } : {}),
          model: run.judge ?? run.model,
          input: { goal: sc.goal, checks: sc.checks, change: run.change, first: { ...(first.reason !== undefined ? { reason: first.reason } : {}), steps: first.repro }, again: { ...(failedAgain.reason !== undefined ? { reason: failedAgain.reason } : {}), steps: failedAgain.repro } },
          ...(run.judge ? {} : run.providerOptions ? { providerOptions: run.providerOptions } : {}),
          ...(opts.signal ? { signal: opts.signal } : {}),
        });
      const answers = await Promise.all(Array.from({ length: EXPLORE_TRIAGE_VOTES }, ask));
      const triage = answers.find((a) => !("cause" in a) || a.cause !== "scenario") ?? answers[0]!;
      entry.triage = triage;
      // Every answer names impossible checks: the checks they all name. The finding is lowered only when the
      // scenario then passes without those checks, so a real defect on another check (or a crash) still shows.
      const impossible = answers.every((a) => "cause" in a && a.cause === "scenario")
        ? sc.checks.filter((c) => answers.every((a) => "expected" in a && a.expected?.includes(c)))
        : [];
      // At least one check must stay: a run without checks has nothing left to fail.
      if (impossible.length > 0 && impossible.length < sc.checks.length && !stopped(opts.signal)) {
        const rest = { ...sc, checks: sc.checks.filter((c) => !impossible.includes(c)) };
        run.log(`explore: failed       ${id}  re-running without ${impossible.length} impossible check(s)`);
        const again = await runAttempt(run, join(dir, "recheck"), `${id}/recheck/`, "recheck", rest);
        entry.recheck = {
          checks: rest.checks,
          outcome: again.outcome,
          ...(again.reason !== undefined ? { reason: again.reason } : {}),
          ...(again.error !== undefined ? { error: again.error } : {}),
          steps: again.steps,
          repro: again.repro,
          durationMs: again.durationMs,
          files: again.files,
        };
        entry.durationMs += again.durationMs;
        if (again.outcome === "passed" && "cause" in triage) {
          entry.outcome = "inconclusive";
          entry.reason = notADefectReason(triage.reason, first.reason);
        }
      }
    } else if (reruns.length === EXPLORE_MAX_RERUNS && reruns.every((r) => r.outcome === "passed")) {
      entry.outcome = "inconclusive";
      entry.reason = notReproducedReason(first.reason);
    }
  }
  run.log(`explore: ${entry.outcome.padEnd(12)} ${id}  ${scrubUrls(entry.reason ?? entry.error ?? "").slice(0, 160)}`);
  return entry;
}

/** The report with its keys in the documented order (the run fills them in another order). */
function ordered(r: ExploreReport): ExploreReport {
  const out: ExploreReport = {
    format: r.format,
    version: r.version,
    status: r.status,
    exitCode: r.exitCode,
    ...(r.message !== undefined ? { message: scrubUrls(r.message) } : {}),
    changedSince: r.changedSince,
    ...(r.url !== undefined ? { url: redactUrlSecrets(r.url) } : {}),
    ...(r.model !== undefined ? { model: r.model } : {}),
    ...(r.judgeModel !== undefined ? { judgeModel: r.judgeModel } : {}),
    startedAt: r.startedAt,
    endedAt: r.endedAt,
    ...(r.diff ? { diff: r.diff } : {}),
    ...(r.plan ? { plan: r.plan } : {}),
    summary: r.summary,
    scenarios: r.scenarios.map((sc) => ({
      id: sc.id,
      title: sc.title,
      goal: sc.goal,
      checks: sc.checks,
      outcome: sc.outcome,
      ...(sc.status !== undefined ? { status: sc.status } : {}),
      ...(sc.verdict !== undefined ? { verdict: sc.verdict } : {}),
      ...(sc.reason !== undefined ? { reason: scrubUrls(sc.reason) } : {}),
      ...(sc.judge !== undefined ? { judge: sc.judge } : {}),
      ...(sc.error !== undefined ? { error: scrubUrls(sc.error) } : {}),
      consoleErrors: sc.consoleErrors,
      failedRequests: sc.failedRequests,
      steps: sc.steps,
      repro: sc.repro.map(scrubUrls),
      durationMs: sc.durationMs,
      files: sc.files,
      ...(sc.triage !== undefined
        ? { triage: "error" in sc.triage ? { error: scrubUrls(sc.triage.error) } : { cause: sc.triage.cause, reason: scrubUrls(sc.triage.reason), ...(sc.triage.expected !== undefined ? { expected: sc.triage.expected } : {}) } }
        : {}),
      ...(sc.recheck !== undefined
        ? {
            recheck: {
              checks: sc.recheck.checks,
              outcome: sc.recheck.outcome,
              ...(sc.recheck.reason !== undefined ? { reason: scrubUrls(sc.recheck.reason) } : {}),
              ...(sc.recheck.error !== undefined ? { error: scrubUrls(sc.recheck.error) } : {}),
              steps: sc.recheck.steps,
              repro: sc.recheck.repro.map(scrubUrls),
              durationMs: sc.recheck.durationMs,
              files: sc.recheck.files,
            },
          }
        : {}),
      ...(sc.reruns !== undefined
        ? {
            reruns: sc.reruns.map((rr) => ({
              outcome: rr.outcome,
              ...(rr.reason !== undefined ? { reason: scrubUrls(rr.reason) } : {}),
              ...(rr.error !== undefined ? { error: scrubUrls(rr.error) } : {}),
              steps: rr.steps,
              repro: rr.repro.map(scrubUrls),
              durationMs: rr.durationMs,
              files: rr.files,
            })),
          }
        : {}),
    })),
  };
  return out;
}

async function finish(draft: ExploreReport, outDir: string): Promise<ExploreResult> {
  draft.endedAt = new Date().toISOString();
  const report = ordered(draft);
  const jsonPath = join(outDir, "report.json");
  const reportPath = join(outDir, "report.md");
  try {
    await mkdir(outDir, { recursive: true });
    await writeFile(jsonPath, `${JSON.stringify(report, null, 2)}\n`);
    await writeFile(reportPath, renderMarkdown(report));
    return { exitCode: report.exitCode, report, outDir, reportPath, jsonPath };
  } catch (e) {
    return { exitCode: report.exitCode, report, outDir, writeError: errorText(e) };
  }
}
