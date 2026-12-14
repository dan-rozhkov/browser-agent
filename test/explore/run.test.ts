// runExplore end to end: a temp git repo, a tiny local HTTP page, a real headless Chromium, scripted models.
// The browser part is skipped when Chromium is not installed (npx playwright install chromium).
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { MockLanguageModelV3 } from "ai/test";
import type { Browser } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runExplore } from "../../src/explore/run.js";
import type { ExploreReport } from "../../src/explore/report.js";

const usage = {
  inputTokens: { total: 3, noCache: 3, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 4, text: 4, reasoning: undefined },
};
const text = (t: string) => ({ finishReason: { unified: "stop" as const, raw: "stop" }, usage, warnings: [] as never[], content: [{ type: "text", text: t }] }) as never;
const call = (id: string, name: string, input: unknown) =>
  ({ finishReason: { unified: "tool-calls" as const, raw: "tool_calls" }, usage, warnings: [] as never[], content: [{ type: "tool-call", toolCallId: id, toolName: name, input: JSON.stringify(input) }] }) as never;

const PLAN = {
  userVisible: true,
  reason: "Adds a Clear button to the todo list.",
  scenarios: [
    { title: "Clear empties the list", goal: "[ok] Click Clear and look at the list.", checks: ["The page says No todos"] },
    { title: "Clear survives a reload", goal: "[bug] Click Clear, reload the page, look at the list.", checks: ["The list stays empty after a reload"] },
  ],
};

/**
 * One scripted model for the planner and the acting agent. A request without tools is the planner.
 * An agent run reads the page, clicks Clear, then gives its verdict from the goal marker.
 */
function scriptedModel(plan: unknown = PLAN) {
  return new MockLanguageModelV3({
    doGenerate: async (options) => {
      if (!options.tools?.length) return text(JSON.stringify(plan));
      const prompt = options.prompt as { role: string; content: unknown }[];
      const tools = prompt.filter((m) => m.role === "tool").length;
      const all = JSON.stringify(prompt);
      const bug = all.includes("[bug]");
      if (tools === 0) return call(`c${tools}`, "browse_read", {});
      if (tools === 1) return call(`c${tools}`, "browse_act", { action: "click", target: "Clear" });
      return call(`c${tools}`, "qa_verdict", bug ? { verdict: "fail", reason: "After a reload the cleared todos are back." } : { verdict: "pass", reason: "The list says No todos." });
    },
  });
}
/** True for the triage request of a confirmed failure (its system prompt). */
const isTriage = (options: { prompt: unknown }) => JSON.stringify(options.prompt).includes("You review a failed exploratory test");
const judgeModel = (cause: "app" | "scenario" = "app") =>
  new MockLanguageModelV3({
    doGenerate: async (options) =>
      isTriage(options)
        ? text(
            JSON.stringify({
              walkthrough: "Clear empties the list; a reload keeps it empty.",
              reason: cause === "app" ? "The steps follow the scenario and the todos come back after a reload." : "The scenario expects a cleared todo to stay.",
              // A scenario answer must quote one of the scenario's checks; the app answer quotes none.
              impossibleExpected: cause === "app" ? "" : "- the list stays empty after a reload",
            }),
          )
        : text(JSON.stringify({ verdict: "pass", reason: "The page shows No todos." })),
  });

const PAGE = `<!doctype html><title>Todos</title><h1>Todos</h1>
<ul id="list"><li>Buy milk</li></ul><button type="button" onclick="document.getElementById('list').innerHTML='<li>No todos</li>'">Clear</button>
<script>console.error("todo store failed to load")</script>`;

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8" });
}

/** A repo with a base commit and one change on top. Returns the dir and the base sha. */
function repo(change: Record<string, string> = { "src/main.ts": "export const clear = () => [];\n", "package-lock.json": "{}\n" }) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "explore-run-")));
  git(dir, "init", "-q", "-b", "main");
  writeFileSync(join(dir, "README.md"), "app\n");
  git(dir, "add", ".");
  git(dir, "commit", "-qm", "base");
  const base = git(dir, "rev-parse", "HEAD").trim();
  for (const [file, body] of Object.entries(change)) {
    execFileSync("mkdir", ["-p", join(dir, file, "..")]);
    writeFileSync(join(dir, file), body);
  }
  git(dir, "add", ".");
  git(dir, "commit", "-qm", "change");
  return { dir, base };
}

/** Headless shells installed for other Playwright versions, newest first (the default one may be missing). */
function installedShells(): string[] {
  const root = process.env.PLAYWRIGHT_BROWSERS_PATH || join(homedir(), process.platform === "darwin" ? "Library/Caches/ms-playwright" : ".cache/ms-playwright");
  if (!existsSync(root)) return [];
  return readdirSync(root)
    .filter((d) => d.startsWith("chromium_headless_shell-"))
    .sort()
    .reverse()
    .flatMap((d) => readdirSync(join(root, d)).filter((p) => p.startsWith("chrome-headless-shell")).map((p) => join(root, d, p, process.platform === "win32" ? "chrome-headless-shell.exe" : "chrome-headless-shell")))
    .filter((p) => existsSync(p));
}

async function launch(): Promise<Browser | undefined> {
  const { chromium } = await import("playwright-core");
  for (const executablePath of [undefined, ...installedShells()]) {
    try {
      return await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) });
    } catch {
      // try the next one
    }
  }
  return undefined;
}
const browser = await launch();

describe("runExplore: could not run (exit 2)", () => {
  it("without a model key: exit 2 and a report that says why", async () => {
    const { dir, base } = repo();
    const r = await runExplore({ changedSince: base, cwd: dir, env: { APP_URL: "http://127.0.0.1:9" } });
    expect(r.exitCode).toBe(2);
    expect(r.report.status).toBe("error");
    expect(r.report.message).toMatch(/BROWSER_AGENT_API_KEY or OPENROUTER_API_KEY/);
    expect(readFileSync(r.reportPath!, "utf8")).toContain("could not run");
    expect(r.outDir).toBe(join(dir, ".browser-agent/results/explore"));
  });

  it("without an app URL", async () => {
    const { dir, base } = repo();
    const model = scriptedModel();
    const r = await runExplore({ changedSince: base, cwd: dir, env: {}, model });
    expect(r.exitCode).toBe(2);
    expect(r.report.message).toMatch(/--url/);
    expect(model.doGenerateCalls).toHaveLength(0);
  });

  it("with a bad ref (git error)", async () => {
    const { dir } = repo();
    const r = await runExplore({ changedSince: "no-such-ref", cwd: dir, env: {}, model: scriptedModel(), url: "http://127.0.0.1:9" });
    expect(r.exitCode).toBe(2);
    expect(r.report.message).toMatch(/^git: /);
  });

  it("the bin: missing key exits 2 with a message on stderr and prints the report path", () => {
    const { dir, base } = repo();
    const cli = join(import.meta.dirname, "../../src/explore/cli.ts");
    const env = { PATH: process.env.PATH, HOME: process.env.HOME, APP_URL: "http://127.0.0.1:9" };
    const r = spawnSync(process.execPath, ["--import", import.meta.resolve("tsx"), cli, "--changed-since", base], { cwd: dir, env, encoding: "utf8" });
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("could not run: no model");
    expect(r.stdout.trim()).toBe(join(dir, ".browser-agent/results/explore/report.md"));
    const bad = spawnSync(process.execPath, ["--import", import.meta.resolve("tsx"), cli], { cwd: dir, env, encoding: "utf8" });
    expect(bad.status).toBe(2);
    expect(bad.stderr).toContain("--changed-since <ref> is required");
  });
});

describe("runExplore: secrets in the app URL", () => {
  it("never writes the user:pass of APP_URL to report.json or report.md", async () => {
    const { dir, base } = repo();
    const model = scriptedModel({ userVisible: false, reason: "Only internals changed.", scenarios: [] });
    const r = await runExplore({ changedSince: base, cwd: dir, env: { APP_URL: "http://admin:s3cret@127.0.0.1:9/app?token=abc123" }, model });
    expect(r.report.status).toBe("skipped");
    expect(r.report.url).toBe("http://127.0.0.1:9/app?token=[redacted]");
    for (const file of [r.jsonPath!, r.reportPath!]) {
      const body = readFileSync(file, "utf8");
      expect(body).not.toContain("s3cret");
      expect(body).not.toContain("abc123");
    }
  });

  it("redacts the URL in the invalid-URL error", async () => {
    const { dir, base } = repo();
    const r = await runExplore({ changedSince: base, cwd: dir, env: {}, model: scriptedModel(), url: "ftp://admin:s3cret@host/" });
    expect(r.exitCode).toBe(2);
    expect(r.report.message).toMatch(/invalid app URL/);
    expect(r.report.message).not.toContain("s3cret");
    expect(readFileSync(r.jsonPath!, "utf8")).not.toContain("s3cret");
  });
});

describe("runExplore: the --out folder", () => {
  const skippedModel = () => scriptedModel({ userVisible: false, reason: "Only docs.", scenarios: [] });

  it("never deletes files or folders this tool did not make, even when named like a scenario", async () => {
    const { dir, base } = repo();
    const out = join(dir, "evidence");
    mkdirSync(join(out, "01-user-folder"), { recursive: true });
    writeFileSync(join(out, "01-user-folder", "keep.txt"), "mine\n");
    writeFileSync(join(out, "2024-notes.txt"), "mine\n");
    const r = await runExplore({ changedSince: base, cwd: dir, env: {}, model: skippedModel(), url: "http://127.0.0.1:9", out: "evidence" });
    expect(r.report.status).toBe("skipped");
    expect(readFileSync(join(out, "2024-notes.txt"), "utf8")).toBe("mine\n");
    expect(readFileSync(join(out, "01-user-folder", "keep.txt"), "utf8")).toBe("mine\n");
  });

  it("removes only the folders an earlier report.json of this tool lists, and only directories", async () => {
    const { dir, base } = repo();
    const out = join(dir, "out");
    mkdirSync(join(out, "01-old-scenario"), { recursive: true });
    mkdirSync(join(out, "02-not-listed"), { recursive: true });
    writeFileSync(join(out, "03-a-file"), "mine\n");
    const previous = {
      format: "sideform.browser-agent-explore",
      version: 1,
      scenarios: [{ files: { dir: "01-old-scenario" } }, { files: { dir: "03-a-file" } }, { files: { dir: "../escape" } }],
    };
    writeFileSync(join(out, "report.json"), JSON.stringify(previous));
    writeFileSync(join(out, "report.md"), "# old\n");
    const r = await runExplore({ changedSince: base, cwd: dir, env: {}, model: skippedModel(), url: "http://127.0.0.1:9", out: "out" });
    expect(r.report.status).toBe("skipped");
    expect(readdirSync(out).sort()).toEqual(["02-not-listed", "03-a-file", "report.json", "report.md"]);
    expect(readFileSync(join(out, "report.md"), "utf8")).not.toBe("# old\n");
  });

  it("refuses a folder whose report.json or report.md is not this tool's, and changes nothing", async () => {
    const { dir, base } = repo();
    const out = join(dir, "docs-out");
    mkdirSync(join(out, "01-x"), { recursive: true });
    writeFileSync(join(out, "report.json"), JSON.stringify({ mine: true }));
    const r = await runExplore({ changedSince: base, cwd: dir, env: {}, model: skippedModel(), url: "http://127.0.0.1:9", out: "docs-out" });
    expect(r.exitCode).toBe(2);
    expect(r.report.message).toMatch(/not a report of browser-agent-explore/);
    expect(r.reportPath).toBeUndefined();
    expect(readFileSync(join(out, "report.json"), "utf8")).toBe(JSON.stringify({ mine: true }));
    expect(readdirSync(out).sort()).toEqual(["01-x", "report.json"]);

    const out2 = join(dir, "md-out");
    mkdirSync(out2);
    writeFileSync(join(out2, "report.md"), "# my notes\n");
    const r2 = await runExplore({ changedSince: base, cwd: dir, env: {}, model: skippedModel(), url: "http://127.0.0.1:9", out: "md-out" });
    expect(r2.exitCode).toBe(2);
    expect(readFileSync(join(out2, "report.md"), "utf8")).toBe("# my notes\n");
    expect(readdirSync(out2)).toEqual(["report.md"]);
  });
});

describe("runExplore: skipped (exit 0)", () => {
  it("a change no user can see: no browser, a skipped report", async () => {
    const { dir, base } = repo({ "docs/x.md": "# docs\n" });
    const model = scriptedModel({ userVisible: false, reason: "Only docs changed.", scenarios: [] });
    const r = await runExplore({ changedSince: base, cwd: dir, env: {}, model, url: "http://127.0.0.1:9" });
    expect(r.exitCode).toBe(0);
    expect(r.report.status).toBe("skipped");
    const md = readFileSync(r.reportPath!, "utf8");
    expect(md).toContain("skipped: no user-visible change");
    expect(md).toContain("Only docs changed.");
  });

  it("a user-visible change with no scenario is not a pass: exit 2", async () => {
    const { dir, base } = repo();
    const model = scriptedModel({ userVisible: true, reason: "Adds a Clear button.", scenarios: [] });
    const r = await runExplore({ changedSince: base, cwd: dir, env: {}, model, url: "http://127.0.0.1:9" });
    expect(r.exitCode).toBe(2);
    expect(r.report.status).toBe("error");
    expect(r.report.message).toMatch(/nothing was tested/);
  });

  it("a diff of lockfiles only: skipped before any model call", async () => {
    const { dir, base } = repo({ "package-lock.json": "{\"a\":1}\n" });
    const model = scriptedModel();
    const r = await runExplore({ changedSince: base, cwd: dir, env: {}, model });
    expect(r.exitCode).toBe(0);
    expect(r.report.status).toBe("skipped");
    expect(model.doGenerateCalls).toHaveLength(0);
  });
});

describe.skipIf(!browser)("runExplore: real Chromium", () => {
  let server: Server;
  let url: string;
  beforeAll(async () => {
    server = createServer((_req, res) => {
      res.setHeader("content-type", "text/html");
      res.end(PAGE);
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  });
  afterAll(async () => {
    server?.close();
    await browser?.close();
  });

  it("runs every scenario, writes the report files, and exits 1 for a failed scenario", async () => {
    const { dir, base } = repo();
    const model = scriptedModel();
    const judge = judgeModel();
    const logs: string[] = [];
    const r = await runExplore({
      changedSince: base,
      cwd: dir,
      env: {},
      model,
      modelId: "scripted",
      judge,
      judgeId: "scripted-judge",
      url,
      browser: browser!,
      context: "Issue: add a Clear button.",
      log: (l) => logs.push(l),
    });
    expect(r.exitCode).toBe(1);
    const report = JSON.parse(readFileSync(r.jsonPath!, "utf8")) as ExploreReport;
    expect(report).toMatchObject({ status: "failed", exitCode: 1, url, model: "scripted", judgeModel: "scripted-judge", summary: { total: 2, passed: 1, failed: 1, inconclusive: 0, error: 0 } });
    expect(report.diff).toMatchObject({ files: ["src/main.ts"], dropped: [{ path: "package-lock.json", reason: "lockfile" }] });

    // The planner saw the diff and the context; the lockfile stayed out.
    const plannerPrompt = JSON.stringify(model.doGenerateCalls.find((c) => !c.tools?.length)!.prompt);
    expect(plannerPrompt).toContain("export const clear");
    expect(plannerPrompt).toContain("Issue: add a Clear button.");
    expect(plannerPrompt).not.toContain("package-lock.json");

    const [ok, bug] = report.scenarios;
    expect(ok).toMatchObject({ id: "01-clear-empties-the-list", outcome: "passed", verdict: "pass", judge: { verdict: "pass" }, steps: 3 });
    expect(bug).toMatchObject({ id: "02-clear-survives-a-reload", outcome: "failed", verdict: "fail", reason: "After a reload the cleared todos are back." });
    expect(bug!.judge).toBeUndefined(); // the judge reviews passes only
    expect(ok!.consoleErrors.join()).toContain("todo store failed to load");
    expect(bug!.repro).toEqual([`Open ${url}`, "Read the page", 'Click "Clear"']);
    // A real defect fails again on the re-run: it stays a finding, with the re-run as evidence.
    expect(ok!.reruns).toBeUndefined();
    expect(bug!.reruns).toHaveLength(1); // failed again on the first re-run: confirmed, no second re-run
    expect(bug!.reruns![0]).toMatchObject({ outcome: "failed", reason: "After a reload the cleared todos are back.", steps: 3, files: { trace: "02-clear-survives-a-reload/rerun-1/trace.json" } });
    expect(bug!.reruns![0]!.files.finalScreenshot).toMatch(/^02-clear-survives-a-reload\/rerun-1\/final\./);
    expect(existsSync(join(r.outDir, bug!.reruns![0]!.files.trace!))).toBe(true);
    // The triage (the judge model here) saw both runs and the change, and named the app: the finding stays.
    expect(bug!.triage).toEqual({ cause: "app", reason: "The steps follow the scenario and the todos come back after a reload." });
    expect(ok!.triage).toBeUndefined();
    const triageCalls = judge.doGenerateCalls.filter(isTriage);
    expect(triageCalls).toHaveLength(2); // two independent answers
    expect(triageCalls.map((c) => c.temperature)).toEqual([undefined, 1]); // the second answer is sampled
    const triagePrompt = JSON.stringify(triageCalls[0]!.prompt);
    expect(triagePrompt).toContain("Adds a Clear button to the todo list.");
    expect(triagePrompt).toContain("Issue: add a Clear button.");
    expect(triagePrompt).toContain("<re-run>");

    for (const sc of report.scenarios) {
      expect(sc.files.finalScreenshot).toMatch(new RegExp(`^${sc.id}/final\\.(png|jpg|webp)$`));
      expect(readFileSync(join(r.outDir, sc.files.finalScreenshot!)).length).toBeGreaterThan(500);
      const trace = JSON.parse(readFileSync(join(r.outDir, sc.files.trace!), "utf8"));
      expect(trace.format).toBe("sideform.browse-trace");
      expect(trace.frames.length).toBeGreaterThan(0);
      for (const f of trace.frames) {
        expect(f.src).toMatch(/^frames\//);
        expect(existsSync(join(r.outDir, sc.id, f.src))).toBe(true);
      }
      expect(JSON.stringify(trace)).not.toContain("base64,");
    }

    const md = readFileSync(r.reportPath!, "utf8");
    expect(md).toContain("FAILED: at least one scenario found a defect");
    expect(md).toContain("| 2 | Clear survives a reload | failed |");
    expect(md).toContain("### FAILED: Clear survives a reload");
    expect(md.indexOf("### FAILED")).toBeLessThan(md.indexOf("### passed"));
    expect(md).toContain('3. Click "Clear"');
    expect(md).toContain("todo store failed to load");
    expect(md).toContain("(02-clear-survives-a-reload/final.");
    expect(md).toContain("Re-run 1 to confirm the failure: failed. After a reload the cleared todos are back. ([final screenshot](02-clear-survives-a-reload/rerun-1/final.");
    expect(logs.some((l) => l.includes("failed") && l.includes("02-clear-survives-a-reload"))).toBe(true);

    // A second run in the same folder replaces the scenario folders of the first.
    const again = await runExplore({ changedSince: base, cwd: dir, env: {}, model: scriptedModel({ ...PLAN, scenarios: [PLAN.scenarios[0]] }), url, browser: browser! });
    expect(again.exitCode).toBe(0);
    expect(again.report.status).toBe("passed");
    expect(readdirSync(r.outDir).sort()).toEqual(["01-clear-empties-the-list", "report.json", "report.md"]);
  });

  it("a failure that the re-run does not reproduce is inconclusive, not a finding", async () => {
    const { dir, base } = repo();
    // The first run of the flaky scenario fails (the agent's own wrong step); the re-run passes.
    let flakyVerdicts = 0;
    const model = new MockLanguageModelV3({
      doGenerate: async (options) => {
        if (!options.tools?.length) return text(JSON.stringify({ ...PLAN, scenarios: [PLAN.scenarios[0], { title: "Clear by keyboard", goal: "[flaky] Tab to Clear and press Enter.", checks: ["The page says No todos"] }] }));
        const prompt = options.prompt as { role: string }[];
        if (!prompt.some((m) => m.role === "tool")) return call("r", "browse_read", {});
        if (!JSON.stringify(prompt).includes("[flaky]")) return call("v", "qa_verdict", { verdict: "pass", reason: "Fine." });
        return call("v", "qa_verdict", flakyVerdicts++ === 0 ? { verdict: "fail", reason: "Enter on the focused element deleted a todo." } : { verdict: "pass", reason: "The list says No todos." });
      },
    });
    const logs: string[] = [];
    const r = await runExplore({ changedSince: base, cwd: dir, env: {}, model, url, browser: browser!, log: (l) => logs.push(l) });
    expect(flakyVerdicts).toBe(3); // the first run and two re-runs
    expect(r.exitCode).toBe(0);
    expect(r.report.status).toBe("passed");
    expect(r.report.summary).toMatchObject({ passed: 1, failed: 0, inconclusive: 1 });
    const flaky = r.report.scenarios[1]!;
    expect(flaky).toMatchObject({ outcome: "inconclusive", verdict: "fail", reruns: [{ outcome: "passed", reason: "The list says No todos." }, { outcome: "passed" }] });
    expect(flaky.triage).toBeUndefined();
    expect(flaky.reason).toMatch(/^Not reproduced: .*First run: Enter on the focused element deleted a todo\.$/);
    expect(logs.some((l) => l.includes("re-running to confirm"))).toBe(true);
    expect(readFileSync(r.reportPath!, "utf8")).toContain("Re-run 2 to confirm the failure: passed");

    // The only scenario, not reproduced: nothing passed, so nothing was proven (exit 2), and the message says why.
    flakyVerdicts = 0;
    const alone = new MockLanguageModelV3({
      doGenerate: async (options) =>
        !options.tools?.length ? text(JSON.stringify({ ...PLAN, scenarios: [{ title: "Clear by keyboard", goal: "[flaky] Tab to Clear and press Enter.", checks: ["x"] }] })) : model.doGenerate(options),
    });
    const single = await runExplore({ changedSince: base, cwd: dir, env: {}, model: alone, url, browser: browser! });
    expect(single.report.summary).toMatchObject({ total: 1, passed: 0, inconclusive: 1 });
    expect(single.exitCode).toBe(2);
    expect(single.report.message).toMatch(/failed once and passed both re-runs: not reproduced, maybe an intermittent defect/);

    // Without the confirmation the first failure is the finding.
    flakyVerdicts = 0;
    const once = await runExplore({ changedSince: base, cwd: dir, env: {}, model, url, browser: browser!, confirmFailures: false });
    expect(flakyVerdicts).toBe(1);
    expect(once.exitCode).toBe(1);
    expect(once.report.scenarios[1]).toMatchObject({ outcome: "failed", reason: "Enter on the focused element deleted a todo." });
    expect(once.report.scenarios[1]!.reruns).toBeUndefined();
  });

  it("a failure that comes back on the second re-run is confirmed; one `scenario` vote of two keeps the finding", async () => {
    const { dir, base } = repo();
    // fail, pass, fail: the defect is intermittent but real.
    const verdicts = [false, true, false];
    let n = 0;
    const model = new MockLanguageModelV3({
      doGenerate: async (options) => {
        if (!options.tools?.length) return text(JSON.stringify({ ...PLAN, scenarios: [PLAN.scenarios[0], { title: "Sometimes", goal: "[sometimes] Clear twice.", checks: ["The page says No todos"] }] }));
        const prompt = options.prompt as { role: string }[];
        if (!prompt.some((m) => m.role === "tool")) return call("r", "browse_read", {});
        if (!JSON.stringify(prompt).includes("[sometimes]")) return call("v", "qa_verdict", { verdict: "pass", reason: "Fine." });
        return call("v", "qa_verdict", verdicts[n++] ? { verdict: "pass", reason: "Cleared." } : { verdict: "fail", reason: "The todos came back." });
      },
    });
    let votes = 0;
    const split = new MockLanguageModelV3({
      doGenerate: async (options) =>
        isTriage(options)
          ? text(JSON.stringify(votes++ === 0 ? { walkthrough: "w", reason: "Wrong check.", impossibleExpected: "The page says No todos" } : { walkthrough: "w", reason: "A real defect.", impossibleExpected: "" }))
          : text(JSON.stringify({ verdict: "pass", reason: "Fine." })),
    });
    const r = await runExplore({ changedSince: base, cwd: dir, env: {}, model, judge: split, url, browser: browser! });
    expect(n).toBe(3);
    expect(votes).toBe(2);
    expect(r.exitCode).toBe(1);
    expect(r.report.scenarios[1]).toMatchObject({ outcome: "failed", reason: "The todos came back.", reruns: [{ outcome: "passed" }, { outcome: "failed" }], triage: { cause: "app", reason: "A real defect." } });
  });

  it("a confirmed failure with an impossible check: lowered only when the scenario passes without that check", async () => {
    const { dir, base } = repo();
    // The [two] scenario fails while its goal names the bad check, and passes without it.
    const twoChecks = { ...PLAN, scenarios: [PLAN.scenarios[0], { title: "Clear survives a reload", goal: "[two] Click Clear, reload, look at the list.", checks: ["The list stays empty after a reload", "The page says No todos"] }] };
    const model = (failWithout: boolean) =>
      new MockLanguageModelV3({
        doGenerate: async (options) => {
          if (!options.tools?.length) return text(JSON.stringify(twoChecks));
          const prompt = options.prompt as { role: string }[];
          if (!prompt.some((m) => m.role === "tool")) return call("r", "browse_read", {});
          const all = JSON.stringify(prompt);
          const fails = all.includes("[two]") && (all.includes("The list stays empty after a reload") || failWithout);
          return call("v", "qa_verdict", fails ? { verdict: "fail", reason: "After a reload the cleared todos are back." } : { verdict: "pass", reason: "The list says No todos." });
        },
      });
    const r = await runExplore({ changedSince: base, cwd: dir, env: {}, model: model(false), judge: judgeModel("scenario"), url, browser: browser! });
    expect(r.exitCode).toBe(0);
    const bug = r.report.scenarios[1]!;
    expect(bug).toMatchObject({
      outcome: "inconclusive",
      verdict: "fail",
      reruns: [{ outcome: "failed" }],
      triage: { cause: "scenario", expected: ["The list stays empty after a reload"] },
      recheck: { checks: ["The page says No todos"], outcome: "passed", files: { trace: "02-clear-survives-a-reload/recheck/trace.json" } },
    });
    expect(bug.reason).toBe("Not a defect (the scenario's expected result is wrong; it passed without it): The scenario expects a cleared todo to stay. First run: After a reload the cleared todos are back.");
    const md = readFileSync(r.reportPath!, "utf8");
    expect(md).toContain('Impossible expected results: "The list stays empty after a reload"');
    expect(md).toContain("Run without the impossible expected results: passed");

    // The app also breaks another check: the run without the impossible check fails too, and the finding stays.
    const still = await runExplore({ changedSince: base, cwd: dir, env: {}, model: model(true), judge: judgeModel("scenario"), url, browser: browser! });
    expect(still.exitCode).toBe(1);
    expect(still.report.scenarios[1]).toMatchObject({ outcome: "failed", reason: "After a reload the cleared todos are back.", recheck: { outcome: "failed" } });

    // Both answers quote every check: no run is left to test anything, so there is no recheck and the finding stays.
    const all = await runExplore({ changedSince: base, cwd: dir, env: {}, model: scriptedModel(), judge: judgeModel("scenario"), url, browser: browser! });
    expect(all.exitCode).toBe(1);
    expect(all.report.scenarios[1]).toMatchObject({ outcome: "failed", triage: { cause: "scenario", expected: ["The list stays empty after a reload"] } });
    expect(all.report.scenarios[1]!.recheck).toBeUndefined();

    // No judge: the acting model triages. Its answer here does not fit the schema: the finding stays, no recheck.
    const noJudge = await runExplore({ changedSince: base, cwd: dir, env: {}, model: scriptedModel(), url, browser: browser! });
    expect(noJudge.exitCode).toBe(1);
    expect(noJudge.report.scenarios[1]).toMatchObject({ outcome: "failed", triage: { error: expect.stringMatching(/^triage: /) } });
    expect(noJudge.report.scenarios[1]!.recheck).toBeUndefined();
  });

  it("no scenario passed or failed (all inconclusive): exit 2, nothing was proven", async () => {
    const { dir, base } = repo();
    // The agent stops without a verdict: the run is done, the outcome inconclusive.
    const silent = new MockLanguageModelV3({
      doGenerate: async (options) => (!options.tools?.length ? text(JSON.stringify(PLAN)) : text("I looked at the page.")),
    });
    const r = await runExplore({ changedSince: base, cwd: dir, env: {}, model: silent, url, browser: browser! });
    expect(r.report.summary).toMatchObject({ total: 2, passed: 0, failed: 0, inconclusive: 2 });
    expect(r.exitCode).toBe(2);
    expect(r.report.status).toBe("error");
    expect(r.report.message).toMatch(/nothing was proven/);
    expect(readFileSync(r.reportPath!, "utf8")).toContain("nothing was proven");
  });

  it("a pass the judge could not review is inconclusive, not passed", async () => {
    const { dir, base } = repo();
    const broken = new MockLanguageModelV3({
      doGenerate: async () => {
        throw new Error("provider down");
      },
    });
    const r = await runExplore({ changedSince: base, cwd: dir, env: {}, model: scriptedModel(), judge: broken, url, browser: browser! });
    const [ok, bug] = r.report.scenarios;
    expect(ok).toMatchObject({ outcome: "inconclusive", verdict: "pass", reason: expect.stringMatching(/^Judge error: .*provider down.*\. Agent verdict: The list says No todos\.$/), judge: { error: expect.stringContaining("provider down") } });
    expect(bug).toMatchObject({ outcome: "failed" });
    expect(r.report.summary).toMatchObject({ passed: 0, failed: 1, inconclusive: 1 });
  });

  it("some passed, some inconclusive: exit 0 with a warning", async () => {
    const { dir, base } = repo();
    const mixed = new MockLanguageModelV3({
      doGenerate: async (options) => {
        if (!options.tools?.length) return text(JSON.stringify({ ...PLAN, scenarios: [PLAN.scenarios[0], { title: "Look", goal: "[inc] Look at the page.", checks: ["x"] }] }));
        const prompt = options.prompt as { role: string }[];
        if (JSON.stringify(prompt).includes("[inc]")) return text("I looked at the page.");
        return prompt.some((m) => m.role === "tool") ? call("v", "qa_verdict", { verdict: "pass", reason: "Fine." }) : call("r", "browse_read", {});
      },
    });
    const r = await runExplore({ changedSince: base, cwd: dir, env: {}, model: mixed, url, browser: browser! });
    expect(r.report.summary).toMatchObject({ passed: 1, inconclusive: 1 });
    expect(r.exitCode).toBe(0);
    expect(r.report.status).toBe("passed");
    expect(r.report.message).toMatch(/without a verdict/);
  });

  it("stopped by the signal after a scenario passed: exit 2, not a pass", async () => {
    const { dir, base } = repo();
    const ac = new AbortController();
    const model = new MockLanguageModelV3({
      doGenerate: async (options) => {
        if (!options.tools?.length) return text(JSON.stringify(PLAN));
        const prompt = options.prompt as { role: string }[];
        if (JSON.stringify(prompt).includes("[bug]")) {
          ac.abort(); // SIGINT arrives while the second scenario runs
          return call("r", "browse_read", {});
        }
        return prompt.some((m) => m.role === "tool") ? call("v", "qa_verdict", { verdict: "pass", reason: "Fine." }) : call("r", "browse_read", {});
      },
    });
    const r = await runExplore({ changedSince: base, cwd: dir, env: {}, model, url, browser: browser!, concurrency: 1, signal: ac.signal });
    expect(r.report.scenarios[0]!.outcome).toBe("passed");
    expect(r.report.scenarios[1]!.outcome).not.toBe("passed");
    expect(r.exitCode).toBe(2);
    expect(r.report.status).toBe("error");
    expect(r.report.message).toMatch(/stopped/);
  });

  it("every scenario in error: exit 2", async () => {
    const { dir, base } = repo();
    const broken = new MockLanguageModelV3({
      doGenerate: async (options) => {
        if (!options.tools?.length) return text(JSON.stringify({ ...PLAN, scenarios: [PLAN.scenarios[0]] }));
        throw new Error("provider down");
      },
    });
    const r = await runExplore({ changedSince: base, cwd: dir, env: {}, model: broken, url, browser: browser! });
    expect(r.exitCode).toBe(2);
    expect(r.report.scenarios[0]).toMatchObject({ outcome: "error", error: expect.stringContaining("provider down") });
  });
});
