// runExplore: diff -> plan -> one QA run per scenario in a real browser -> report files.
import { lstat, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { LanguageModel } from "ai";
import type { Browser } from "playwright-core";
import { runBrowseAgent } from "../agent/aiSdk.js";
import { QA_JUDGE_CONTEXT_MAX_CHARS } from "../agent/qaJudge.js";
import { redactUrlSecrets, splitTraceAssets, type BrowseTrace } from "../shared/trace.js";
import type { QaOutcome } from "../shared/qaTypes.js";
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
  type ExploreScenarioReport,
} from "./report.js";

export const EXPLORE_DEFAULT_OUT = ".browser-agent/results/explore";
export const EXPLORE_DEFAULT_CONCURRENCY = 3;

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
      report.message = `No scenario passed or failed (${s.inconclusive} inconclusive, ${s.error} error): nothing was proven. See the scenarios below.`;
    } else {
      report.status = "passed";
      report.exitCode = 0;
      if (s.inconclusive + s.error > 0) report.message = `${s.inconclusive + s.error} scenario(s) ended without a verdict: read them before you count this as a pass.`;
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
  url: string;
  providerOptions?: Record<string, Record<string, unknown>>;
  opts: ExploreOptions;
  log: (line: string) => void;
}

async function runScenario(run: ScenarioRun): Promise<ExploreScenarioReport> {
  const { sc, id, outDir, opts } = run;
  const dir = join(outDir, id);
  const started = Date.now();
  const entry: ExploreScenarioReport = {
    id,
    title: sc.title,
    goal: sc.goal,
    checks: sc.checks,
    outcome: "error",
    consoleErrors: [],
    failedRequests: [],
    steps: 0,
    repro: [],
    durationMs: 0,
    files: { dir: id },
  };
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
      runId: id.replace(/[^A-Za-z0-9_-]/g, "-").slice(0, 64),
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
      entry.files.finalScreenshot = `${id}/${name}`;
    }
    if (trace) {
      await writeTrace(dir, trace);
      entry.files.trace = `${id}/trace.json`;
      entry.repro = reproSteps(trace);
    }
  } catch (e) {
    entry.error = [entry.error, `could not write the scenario files: ${errorText(e)}`].filter(Boolean).join("; ");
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
