# Agent steps in tests (`/test`) — design (2026-12-13)

A test suite (Vitest + `playwright-core`) runs natural-language steps (`act`, `assert`, `extract`) on the test's own
Playwright page. A verified step is stored in a committed cache and replays with Playwright, without a model call,
in CI too. This lets a software factory switch from the e2e.dev runner to this package: same idea (agent steps,
committed replay cache), our own stack.

## Entry point

`@sideform/browser-agent/test`, Node only (`node:crypto`, `node:fs`). Peers: `ai` (live steps) and `playwright-core`
(type-only: the test owns the browser). Files: `src/test/{index,tester,cache,replay}.ts`.

```ts
createAgentTester({ page, model?, judge?, cache?, scope, mode?, providerOptions?, instructions?, deadlineMs?, replayTimeoutMs?, onTrace? })
  -> { act(i, { params }?), assert(c, { params }?), extract(q, { params }?), steps }
fileStepCache(dir) -> StepCache { get, set, delete, flush }
AgentStepError, AgentAssertionError
```

## The browser bridge

Live steps wrap `page.context()` in `PlaywrightTarget` + `BrowserController` (`cursor: false`) + `controllerBridge`,
made once per tester. `PlaywrightTarget` makes the NEWEST page current, so before each live step the tester finds the
handle whose Playwright page is the test's `page` (`pageHandles()`) and `selectPage`s it when it is not current. The
agent never opens a tab or navigates unless the step asks for it. Playwright steps and agent steps share one page and
one state.

`PlaywrightTarget` puts a `dialog` listener on each page (alert accept, confirm/prompt dismiss). The tester notes the
listeners it added to the test's page and keeps them there only during a live step (on before, off after), so between
steps the test's own dialog handling, or Playwright's default, applies.

## Steps

| Step | Live | Cached | Replay |
|---|---|---|---|
| `act` | `runBrowseAgent` (non-QA), a prompt section "one test step, exactly this, nothing more", ending with `STEP DONE` or `STEP FAILED: <why>`; `trace: { repro: true }`. Success: status `done` and an answer with the `STEP DONE` marker anywhere and no `STEP FAILED`; else `AgentStepError`. | The non-`expect` repro actions of all steps. Not cached on a `gap` (the recorder adds a `popup` gap after a `browse_act` whose result has `openedTab`), a secret fill, a redacted URL, a secret param value in any string field of an action (URL, text, value, key, locator), the agent's tab not being the test's page at the end, dropped steps, or no replayable action. A goto to the origin the page had when the step started is stored as path + query + hash. | Playwright, per action 5 s: goto, click, fill, select, press, hover, back, forward, reload, viewport. Locators as `playwrightSpec.ts` renders them. A goto stored as a path resolves against the page URL when the replay starts. |
| `assert` | QA mode (`qa: true` or `{ judge }`), goal "Check this claim ... WITHOUT changing anything ... qa_assert ... qa_verdict". `passed` passes; any other outcome throws `AgentAssertionError` (reason or outcome) and deletes a stale entry. | Only `passed` runs whose `expect` actions all passed, have no error, are `text`/`element`/`value`/`count`/`url` (element and value with a selector or a recorded locator), hold no secret param value (check or locator), and with no other repro action (the agent did not change the page). At least one check. Not cached when the run called `browse_snapshot`/`browse_read`/`browse_screenshot`/`browse_find_images` after its last `qa_assert`. Then one structured question (`generateText` + `Output.object`, the judge model when given, else the main model): "Do these deterministic checks, all true, prove the claim on their own? `{ covers, reason }`"; cached only on `covers: true`, and a failed question means not cached. | The checks, polled until all pass or 5 s (web-first, like `expect`). |
| `extract` | Read-only goal, answer text. | Never. | Throws in `replay` mode. |

An assert that is not cacheable runs live every time. This is on purpose: a check we cannot run deterministically
must not turn into a silent pass.

## Modes

`mode`, else env `BROWSER_AGENT_CACHE`: `auto` (default), `replay`, `off` (= `live`).

- `auto`: entry -> replay; replay ok -> done. Miss or failed replay -> live; the live result re-records or deletes.
- `replay`: no model call ever. Miss -> `AgentStepError`; failed act replay -> `AgentStepError` naming the action;
  failed assert replay -> `AgentAssertionError` naming the check.
- `auto` with no model: a failed replay throws as in `replay` (the message adds that a model would re-run it live);
  a miss throws the no-model `AgentStepError`.
- `live`: never reads, always writes.

A failed act replay in `auto` may have run some actions; the live agent starts from that page. The step is written
to be idempotent from the agent's point of view ("add milk" sees the field and acts).

## Cache

Key: `sha256(stableJson([kind, template, params ?? {}]))#<ordinal>`; the ordinal counts the same hash within the
tester (one tester per test), so a repeated step has its own entry. The template is stored, not the filled text, so
params are not written as text (a fill keeps the text it typed, unless it is a secret).

One file per scope: `<dir>/<slug(scope)>-<sha256(scope)[:10]>.json`,
`{ format: "sideform.agent-steps", version: 1, scope, steps: { [key]: entry } }`, keys sorted, no timestamps, so an
unchanged cache gives no diff. Entry: `{ kind: "act", instruction, actions: BrowseTraceReproAction[] }` (without
`note`) or `{ kind: "assert", instruction, checks: { check: QaCheck, locator?: ReproLocator }[] }`. The tester flushes
after each change: it reads the file again, applies only its own sets and deletes, and writes a temp file with a random
name + rename, so two processes that record the same scope one after the other keep each other's entries (two
flushes at the same moment can still race; the last rename wins). A missing, unreadable or foreign file is empty. One
file per scope keeps parallel test workers from writing the same file. The factory passes `.browser-agent/cache/`.

## Safety

Thrown messages pass `safeMessage`: data URLs and base64 runs are dropped, values of secret-named params
(`pass`, `token`, `key`, `code`, `pin`, `card`...) become `[secret]`, 1000 chars max. `steps` holds templates only.

## Not in scope

Pruning entries of removed steps (delete the scope file to re-record), iframes, several tabs, upload replay,
`no_console_errors` / `no_failed_requests` replay.
