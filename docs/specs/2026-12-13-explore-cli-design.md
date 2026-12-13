# Explore a change: `browser-agent-explore` (2026-12-13)

Status: implemented. Consumer: the e2e software factory, "browser-agent" mode, where it
replaces `e2e explore --changed-since origin/<base>` in the reviewer's run.

## Problem

The factory's reviewer runs an exploratory pass over every pull request: find the
user-visible change, try to break it in a real browser, and read a report. The package
has the parts (QA mode, the judge, the run trace, `playwrightContexts`) but no command
that ties them to a diff. `examples/qa-suite.ts` runs a hand-written scenario list; the
reviewer has no list, only a diff.

## Decision

A Node-only entry `@sideform/browser-agent/explore` and a bin `browser-agent-explore`.
The bin is a thin wrapper over `runExplore(opts)`; a host that wants other models,
another browser or its own logging calls the function.

```
browser-agent-explore --changed-since <ref> [--url <url>] [--out <dir>] [--max <n>]
  [--concurrency <n>] [--context <file>]
```

Pipeline:

1. **Diff.** `git diff <ref>...HEAD` (what the branch changed since the merge base),
   falling back to `git diff <ref>` (no merge base, or a ref that is not a commit range
   end). Dropped per file: lockfiles (npm, pnpm, yarn, bun, deno, Cargo, Gemfile,
   composer, poetry, uv, go.sum), any path with a `.browser-agent`, `.e2e` or `dist`
   directory segment, binary files. Capped at 60 000 bytes: whole files while they fit,
   the first file that does not fit is cut at a line end, the rest are named in a
   closing note. A diff with nothing left is `skipped` before any model call.
2. **Models.** `modelFromEnv(env)`: an OpenAI-compatible provider (dynamic import of
   the optional peer `@ai-sdk/openai-compatible`). `BROWSER_AGENT_BASE_URL` (default
   OpenRouter), `BROWSER_AGENT_API_KEY` ?? `OPENROUTER_API_KEY`, `BROWSER_AGENT_MODEL`
   (default `deepseek/deepseek-v4.1-flash`), `BROWSER_AGENT_JUDGE_MODEL` (optional). On
   OpenRouter the acting and planning requests get `reasoning: { effort: "none" }`: the
   browse agent wants a non-reasoning model. No key means no model: exit 2. The key is
   never in the result, a log line or an error.
3. **URL.** `--url`, else `APP_URL`. Required (exit 2) unless step 1 skipped.
4. **Plan.** One structured call (`generateText` with `Output.object`, the form this
   package uses instead of the deprecated `generateObject`) with the schema
   `{ userVisible, reason, scenarios: [{ title, goal, checks[] }] }`. The prompt asks for
   adversarial goals (edge inputs, empty states, reload persistence, keyboard-only use,
   error paths), self-contained goals (each scenario starts in a fresh context), and
   observable checks. `--context` (the issue, acceptance criteria; cut at 20 000 chars)
   is added. The answer is capped at `--max` after parsing, so an over-long answer is not
   a failure. `userVisible: false` ends `skipped`, exit 0. `userVisible: true` with no
   scenario is exit 2: nothing was tested.
5. **Runs.** One headless Chromium (`playwright-core`, dynamic import), one isolated
   context per scenario (`playwrightContexts`), at most `--concurrency` at once. Each
   scenario is one `runBrowseAgent(goal + "Pass only if all of these hold: <checks>",
   { url, qa: { onScreenshot, judge? }, trace: { onTrace } })`. The judge gets
   `--context` (cut to 16 KiB) as its app vocabulary.
6. **Report** in `--out` (default `.browser-agent/results/explore`).

## Output

- `report.json` (`format: "sideform.browser-agent-explore"`, `version: 1`): `status`
  (`passed`, `failed`, `skipped`, `error`), `exitCode`, `message?`, `changedSince`,
  `url`, `model`, `judgeModel`, times, `diff` (kept files, dropped files with reason,
  bytes, truncated), `plan` (`userVisible`, `reason`), `summary` counts, and
  `scenarios[]`: `id` (`<nn>-<slug>`), title, goal, checks, `outcome`, run `status`,
  `verdict`, `reason`, `judge`, `error`, `consoleErrors`, `failedRequests`, `steps`,
  `repro` (plain-word steps), `durationMs`, `files` (paths relative to the folder).
- `report.md`: a headline with the result, a table, then one section per scenario,
  failed first, with steps to reproduce from the trace and links to the files.
- Per scenario `<nn>-<slug>/final.<ext>` (the QA final screenshot; the extension is the
  real image type, usually `jpg`) and `trace.json` (the `splitTraceAssets` manifest;
  frames in `frames/`).
- A new run removes what an earlier run of this tool wrote in the same folder, so stale
  scenarios never mix in: only when `report.json` has this tool's `format`, and then only
  `report.json`, `report.md` and the folders its `scenarios[].files.dir` list (a
  `<nn>-<slug>` name, a real directory, not a symlink). Other files stay. A `report.json` that
  is not this tool's, or a `report.md` without one, is refused: exit 2 and nothing is
  written, so `--out evidence` never deletes or overwrites a user's file. A scenario folder
  that already exists without being listed is left alone (that scenario ends `error`).
- `url` (and the invalid-URL message) has `user:pass@` and secret-named query params
  redacted (`redactUrlSecrets`); so do URLs in `message`, scenario `error`, `reason` and
  `repro`.

Repro steps come from `trace.steps`: `browse_open`, each `browse_act` action (batched
ones too), `browse_tabs`, `browse_read` and `qa_assert` become a line; snapshots,
screenshots and `qa_verdict` do not. Typed text is as redacted as in the trace.

## Exit codes

- `0`: ran, no scenario `failed` and at least one `passed`; or skipped. When some passed,
  scenarios that ended `inconclusive` or `error` do not fail the run; the report says how
  many and asks the reader to look.
- `1`: at least one scenario `failed` (the verdict, a judge `fail`, or a failed final
  check). This is a finding, not a crash.
- `2`: could not run or proved nothing: bad arguments, no model key, no URL, git error,
  planner error, no scenario for a user-visible change, Chromium did not launch, the run
  was stopped (SIGINT/SIGTERM in the bin, `signal` in code; a stopped run is incomplete
  even when a scenario passed or failed before the stop), or no scenario `passed` or
  `failed` (all `inconclusive` or `error`: nothing was proven).
  The bin writes the reason to stderr; `report.json` and `report.md` are still written
  when the folder is writable.

The bin prints the path of `report.md` as the last stdout line; progress goes to stderr.

## Not done

- No `--headed`, no network mocks or fixtures per scenario, no Playwright spec export
  of a failed scenario (`browseTraceToPlaywrightSpec` can do it from `trace.json` with
  `repro`; the bin does not record `repro`).
- The planner sees the diff and the context, not the running app. A scenario can name
  a control the app does not have; the agent then ends `inconclusive` or `failed`, and
  the reviewer reads the reason.
