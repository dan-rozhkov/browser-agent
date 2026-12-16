# @sideform/browser-agent

A goal-driven browser agent as a TypeScript library. Give it a goal and a
browser; it loops (snapshot the page, decide the next step, act) until the
goal is done, blocked, or out of budget, and returns a `Transcript`.

It has three layers and a set of adapters:

- **controller** – drives one browser tab (`BrowserController`: open, act,
  read, snapshot, perform, screenshot, tabs). Talks to a `BrowserTarget`.
- **policy** – decides the next step from a page snapshot (`decideStep`),
  splits multi-item goals (`planGoal`) and resolves element descriptions
  (`locateTarget`). Talks to a `DecisionClient` and two `TextModel`s.
- **loop** – `runBrowseTask`, the browse_task loop. Talks to a
  `BrowserBridge` (the browser) and a `BrowseBackend` (the policy).
- **adapters** – ready implementations of those interfaces. They live
  behind subpath exports because some need optional peer dependencies.

## Provenance

Copied, not redesigned, from the pen-editor stack:

| Layer | Source | Commit |
|---|---|---|
| controller | `pen-editor-desktop` `src/main/browser/*`, `src/main/navigation.ts` | `3d8f975` |
| policy, adapters | `pen-editor-backend` `src/ai/browse*.ts`, `src/browser/*`, `src/services/systemone.ts` | `53f710e` |
| loop | `pen-editor` `src/lib/tools/browser/*` | `792b4e30` |

Comments that cite pen-editor specs are the history of why a rule exists.
See `docs/design.md` for the design and `docs/migration-plan.md` for how the
three pen-editor repos move onto this package.

## Install

Install it from the Git repo by tag:

```bash
npm install github:dan-rozhkov/browser-agent#v0.5.2 # x-release-please-version
```

Releases are also published to npm as `@sideform/browser-agent`
(`npm install @sideform/browser-agent`). A git install runs `prepare`, which builds `dist/`. Peer dependencies are optional:
`playwright-core` (for `adapters/playwright`) and `ai` (for
`adapters/ai-sdk`). `zod` is a normal dependency. Node >= 20.

## Quick start

`examples/run-task.ts` runs a task with local Chromium (or `CDP_URL`),
System One decisions and two OpenRouter text models. See `examples/README.md`.

```bash
TYPESAFE_API_KEY=... OPENROUTER_API_KEY=... npm run example -- "open example.com and read the heading"
```

The core of it:

```ts
import { runBrowseTask, memoryStorage } from "@sideform/browser-agent";
import { controllerBridge } from "@sideform/browser-agent/adapters/controller-bridge";
import { createLocalBackend } from "@sideform/browser-agent/adapters/local-backend";
import { connectOverCdp } from "@sideform/browser-agent/adapters/playwright";
import { createSystemOneClient } from "@sideform/browser-agent/adapters/systemone-http";

const { controller, close } = await connectOverCdp(process.env.CDP_URL!);
const transcript = await runBrowseTask("find the cheapest laptop on example.com", {
  browser: controllerBridge(controller),
  backend: createLocalBackend({
    decisions: createSystemOneClient({ apiKey: process.env.TYPESAFE_API_KEY! }),
    models: { structured: myTextModel, cascade: myTextModel },
  }),
  storage: memoryStorage(),
});
await close();
```

## Architecture

```
               ┌──────────── loop (isomorphic) ────────────┐
 goal ───────► │ runBrowseTask(goal, { browser, backend }) │
               └──────┬────────────────────────┬───────────┘
          BrowserBridge│                        │BrowseBackend
     ┌─────────────────▼───┐        ┌───────────▼────────────────┐
     │ controllerBridge()  │        │ createLocalBackend()  OR   │
     │  (in-process)       │        │ createHttpBackend(baseUrl) │
     └─────────┬───────────┘        └───────────┬────────────────┘
               │                                 │ (local)
     ┌─────────▼───────────┐        ┌───────────▼────────────────┐
     │ BrowserController   │        │ policy: decideStep()       │
     │  BrowserTarget /    │        │  captcha → ultrafast|legacy│
     │  BrowserPageHandle  │        │  → commitGuard; plan;locate│
     └─────────┬───────────┘        └──────┬───────────┬─────────┘
     ┌─────────▼───────────┐     DecisionClient     TextModel
     │ PlaywrightTarget    │     ┌──────▼──────┐ ┌────▼──────────┐
     │ (connectOverCdp /   │     │ createSystem│ │ aiSdkTextModel│
     │  any BrowserContext)│     │ OneClient   │ │ (AI SDK model)│
     └─────────────────────┘     └─────────────┘ └───────────────┘
```

## Entry points

| Import | Contents |
|---|---|
| `@sideform/browser-agent` | controller + policy + loop + fixture barrels (no adapters) |
| `@sideform/browser-agent/controller` | controller layer |
| `@sideform/browser-agent/policy` | policy layer |
| `@sideform/browser-agent/loop` | loop layer |
| `@sideform/browser-agent/adapters/playwright` | `PlaywrightTarget`, `connectOverCdp`, `playwrightContexts` |
| `@sideform/browser-agent/adapters/electron` | `launchElectronApp`: start an Electron app with a CDP port and drive its windows (Node only, peer: `playwright-core`) |
| `@sideform/browser-agent/adapters/systemone-http` | `createSystemOneClient` |
| `@sideform/browser-agent/adapters/ai-sdk` | `aiSdkTextModel` |
| `@sideform/browser-agent/adapters/http-backend` | `createHttpBackend` |
| `@sideform/browser-agent/adapters/local-backend` | `createLocalBackend` |
| `@sideform/browser-agent/adapters/controller-bridge` | `controllerBridge` |
| `@sideform/browser-agent/fixture` | `PageFixture` types, `parsePageFixture`, `applyFixture`, `captureFixture`, `CheckpointResult` (isomorphic, no zod) |
| `@sideform/browser-agent/agent` | the browse agent mode: prompt, tool definitions, limits, session core (zod only, no `ai`) |
| `@sideform/browser-agent/agent/session` | the light part of `/agent`: limits, result helpers, session core, `singleUseTool`. No zod, no schemas, no descriptions: use it in a browser bundle |
| `@sideform/browser-agent/agent/ai-sdk` | `runBrowseAgent` (peer: `ai`) |
| `@sideform/browser-agent/test` | `createAgentTester`, `fileStepCache`: agent steps in a Playwright-driven test with a committed step cache (Node only, peers: `ai`, `playwright-core`) |

**Name collisions at the root.** Two names exist in more than one layer.
The root barrel exports the controller's `MAX_SNAPSHOT_ELEMENTS` (both are
`120`) and the loop's `BrowsePermissions` (the type `runBrowseTask` takes).
The policy's versions stay available from `@sideform/browser-agent/policy`.

## API: layers

### controller

```ts
class BrowserController {
  constructor(target: BrowserTarget, opts?: { timeoutMs?: number; openTimeoutMs?: number;
    cursor?: boolean | (() => boolean); /* ... */ });
  open(args: unknown): Promise<BrowserCommandResult>;
  act(args: unknown): Promise<BrowserCommandResult>;
  read(args: unknown): Promise<BrowserCommandResult>;
  snapshot(): Promise<BrowserCommandResult>;
  perform(args: unknown): Promise<BrowserCommandResult>;
  findImages(args: unknown): Promise<BrowserCommandResult>;
  screenshot(args: unknown): Promise<BrowserCommandResult>;
  tabs(args: unknown): Promise<BrowserCommandResult>;
  capture(args?: unknown): Promise<BrowserCommandResult>; // { html, width, height, url, title } of the page or one snapshot element
  addSecretValues(values: string[], opts?: { origin?: string }): void; // known secrets (e.g. a saved-login password)
  clearSecretValues(): void;
}
type BrowserCommandResult = Record<string, unknown>;
decideBrowserNavigation(targetUrl: string): "allow" | "deny";
```

Also exported: `BrowserTarget`, `BrowserPageHandle`, key helpers
(`parseKeySpec`, `resolveNamedKey`, `modifiersBitmask`, `resolveEditCommand`),
page scripts and timing constants (`BROWSER_COMMAND_TIMEOUT_MS`,
`MAX_SNAPSHOT_ELEMENTS`, ...). Commands never throw for a page failure; they
resolve `{ error }`.

Known secret values: `addSecretValues` takes real secrets the host knows (values
under 4 chars are ignored; they are never logged, returned or put into an
error). Every string a command returns (snapshot, read, act, errors, console and
network entries, title, url, `requests()`, thrown errors with their `cause`) has
each value replaced by `[secret]`, also in its HTML-escaped, URL-encoded (`%20`
and `+`) and JSON-escaped forms; overlapping matches become one placeholder, and
the start of a value (4+ chars) right before a cut mark (`...` or `…`) is masked
too. Left as they are: base64 image data URLs, the top-level ids a caller sends
back (`snapshotId`, `tabId`, `token`, `fixtureToken`), the host-only `__repro`
capture (a repro locator that holds a known value becomes a `secret` gap
instead), and `captureFixture` / the checkpoint fixture (host use). With
`origin` (`scheme://host[:port]`), before a snapshot, a screenshot, a capture and
an assert on a top document of exactly that origin, the values go to a script in
an ISOLATED world (`BrowserPageHandle.executeJavaScriptIsolated`). It tags the
input/textarea fields (shadow roots included, iframes not) whose value contains
one, and the page's main world gets only a nonce to hide those fields like
password fields. If that mark cannot finish (no isolated world, a timeout, an
error), a screenshot is refused like one whose password mask fails; text output
goes on (it is scrubbed). The screenshot mask covers input/textarea fields only:
a value shown as plain page text is visible in a screenshot. Values of another
origin are never sent to a page. A `type` act whose text contains a known value,
or whose field is secret (password-like or marked, autocomplete `one-time-code`
/ `cc-number` / `cc-csc` / `cc-exp`), answers `__repro: { secret: true }` with
or without `repro`, also when it fails. The trace recorder and the QA step trail
then keep no text (and the trace takes no frame or DOM for that step); a typed
action with no controller result (refused before it ran, after a batch stop,
still pending) loses its text too. The checkpoint journal flags such a step
`secret: true`. Call `clearSecretValues()` when the session ends.

### policy

```ts
interface BrowsePolicyOptions {
  decisions: DecisionClient;
  models: { structured: TextModel; cascade: TextModel };
  policy?: "ultrafast" | "legacy";   // default "ultrafast"
  vision?: boolean;
  decisionModel?: string;
}
decideStep(opts: BrowsePolicyOptions, body: BrowseStepBody): Promise<BrowseStepResult>;  // result carries `diag`
planGoal(opts: BrowsePolicyOptions, body: BrowsePlanBody, signal?: AbortSignal): Promise<BrowsePlanResult>; // never throws
locateTarget(opts: BrowsePolicyOptions, body: BrowseLocateBody): Promise<BrowseLocateResult>;
browseStepBodySchema, browsePlanBodySchema, browseLocateBodySchema   // zod, same as the HTTP routes
normalizeScreenshot(raw: string | undefined): string | undefined;
```

When neither `decisionModel` nor `DecisionClient.model` is set, the policy
assumes `jev-latest`: a text-only model, so screenshots are not sent and the
Luna branch is off. A custom vision-capable client must set one of them.

Lower-level pieces are exported too: `decideBrowseStep`,
`decideBrowseStepUltrafast`, `commitGuard`, `detectBotWall`/`botWallResult`,
`decideBrowseLocate`, `planBrowseGoal`, `scrubPii`/`containsPii`, the
System One types and error classes (`SystemOneError`,
`SystemOneRateLimitError`, ...), `isJevModel`, `TextModelInvalidObjectError`.

### loop

```ts
runBrowseTask(goal: string, opts: RunBrowseTaskOptions): Promise<Transcript>;
interface RunBrowseTaskOptions {
  browser: BrowserBridge;
  backend: BrowseBackend;
  maxSteps?: number;                 // per sub-goal, capped at 25
  url?: string;                      // open before the loop
  signal?: AbortSignal;
  permissions?: BrowsePermissions;   // { allowPasswordEntry?, confirmIrreversible? }
  storage?: KeyValueStorage;         // action cache; omitted = cache off
  cloud?: boolean;                   // remote browser: cloud deadlines
  stepScreenshots?: boolean;
  now?: () => number; sleep?: (ms: number) => Promise<void>;
  deadlineMs?: number; overallDeadlineMs?: number;
}
memoryStorage(): KeyValueStorage;
```

`runBrowseTask` never throws for a browser or backend failure; it resolves a
`Transcript` (`status`, steps, observations). Also exported: `runBrowseTaskLoop`,
`runBrowseTaskCore`, the deadline helpers and the action-cache, effect and
loop-guard modules.

## Desktop apps (Electron)

`launchElectronApp` (`@sideform/browser-agent/adapters/electron`, Node only, peer `playwright-core`)
starts an Electron app with `--remote-debugging-port` and a profile dir, waits for the first window,
and connects the controller over CDP. Each `BrowserWindow` is a tab; the snapshot and all page
commands work as in a browser.

```ts
const app = await launchElectronApp({ app: "/Applications/Orca.app" });
try {
  const result = await runBrowseAgent(goal, { model, browser: app.browser });
} finally {
  await app.close();
}
```

- `app` is a macOS `.app` bundle (the executable comes from `Info.plist`) or a direct executable path.
  The app is spawned directly, so the launcher owns the pid. `close()` sends SIGTERM, waits 3 s, then SIGKILL.
- **Fresh profile.** Without `userDataDir` the launcher makes a temp profile (clean state: no login, no
  settings) and deletes it on `close()`. A `userDataDir` you pass is kept.
- **Navigation lock.** The controller runs with `lockNavigation: true`. `open` and `tabs` `new` return
  `{ error }` ("This is a desktop app window, not a browser tab ..."), because loading a URL in the only
  window destroys the app UI. Switching windows, reload and back still work. Tell the model it drives a
  desktop app, for example with `prompt: { sections: [...] }` (see `examples/run-app.ts`).
- **Service windows.** Some apps keep an empty window (a `data:` URL, `about:blank` or no URL) beside the real one. The
  launcher keeps polling for a page with a real URL for up to `placeholderGraceMs` (default 5000, never past
  `timeoutMs`), then connects anyway. The controller never makes such a window the current tab while a real window
  exists, and switches to a real window when a page navigates to a real URL. An app with only empty windows still
  launches. A service window that appears while a real window is current (or already exists at connect time) becomes current on its first real navigation, but only within 10 s of appearing and only while the agent has not picked a tab itself. The last real window cannot be closed even when a service window exists. `isPlaceholderPageUrl` (`adapters/playwright`; empty, any `about:` URL, `data:`; not `chrome-error://`) is the test; `PlaywrightTarget` takes
  `{ skipPlaceholderPages: true }` and `connectOverCdp` takes it as a third argument, and the launcher passes it to `deps.connect` too. Normal browser mode is unchanged.
- **Apps that block the debug port.** Some apps strip `--remote-debugging-port` (Figma is one). No port opens,
  and the launcher kills the child and throws an error that says so after `timeoutMs` (default 30 s).
- **Limits.** Native menus, file dialogs and other OS windows are not web content: the agent does not see them.

### An app that is already open

The debug port is set only when an app starts, so you cannot attach to a running instance. To work with the
app the user already has open: find it, quit it gracefully, and relaunch it with its own profile.

```ts
const [running] = await findRunningElectronApp("/Applications/Orca.app");
if (running && !(await quitElectronApp(running.pid))) throw new Error("The app did not quit (a dialog may be open).");
const app = await launchElectronApp({ app: "/Applications/Orca.app", useAppProfile: true });
```

- `findRunningElectronApp(app)` lists the main processes of the app (`pid`, `debugPort`, `userDataDir`; Chromium
  helpers are skipped; `[]` if `ps` fails).
- `quitElectronApp(pid, { timeoutMs })` quits like Cmd+Q (macOS: `NSRunningApplication.terminate`; Linux:
  SIGTERM) and never kills. On Windows a signal is a hard kill, so it does nothing there and resolves `false`.
  It resolves `true` when the process is gone, `false` when it still runs after `timeoutMs` (default 15 s,
  counted from the call), for example because of a "save changes?" dialog.
- `useAppProfile: true` passes no `--user-data-dir`, so the app keeps its logins and data. Nothing is removed on
  `close()`. The app is never killed: `close()` and a failed launch ask it to quit (up to 10 s) and leave it running if it does not
  (check `pid`), and a host exit leaves it running. It cannot be combined with `userDataDir`.
- `macQuitScript(pid)` is the JXA quit script, for a host that must quit from a detached or synchronous process.
- The debug port stays open while the app runs. When you are done, quit the app and reopen it normally.
  Deciding whether to ask the user before the restart is up to the consumer.

## API: adapters

```ts
// adapters/playwright   (peer: playwright-core)
class PlaywrightTarget implements BrowserTarget { constructor(context: BrowserContext, opts?: { skipPlaceholderPages?: boolean }) }
isPlaceholderPageUrl(url: string | null | undefined): boolean;
connectOverCdp(cdpUrl: string, controllerOptions?, targetOptions?: { skipPlaceholderPages?: boolean }): Promise<{ controller: BrowserController; close(): Promise<void>; onDisconnected(cb: () => void): void }>;
redactedError(e: unknown, secret: string): Error;
playwrightContexts(browser: Browser, contextOptions?: BrowserContextOptions, controllerOptions?: ConstructorParameters<typeof BrowserController>[1]): () => Promise<OpenedBrowser>;  // a new isolated context per call, for parallel runs

// adapters/electron   (Node only; peer: playwright-core)
launchElectronApp(opts: { app: string; args?: string[]; env?: NodeJS.ProcessEnv; userDataDir?: string; useAppProfile?: boolean; port?: number; timeoutMs?: number; placeholderGraceMs?: number;
  controllerOptions?: ConstructorParameters<typeof BrowserController>[1] }, deps?: ElectronLaunchDeps):
  Promise<{ controller: BrowserController; browser: BrowserBridge; cdpUrl: string; pid: number; close(): Promise<void> }>;
findRunningElectronApp(app: string, deps?: ElectronLaunchDeps): Promise<{ pid: number; debugPort: number | null; userDataDir: string | null }[]>;
quitElectronApp(pid: number, opts?: { timeoutMs?: number }, deps?: ElectronLaunchDeps): Promise<boolean>;
macQuitScript(pid: number): string;

// adapters/systemone-http
createSystemOneClient(opts: { apiKey?: string; model?: string; baseUrl?: string;
  openRouterApiKey?: string; fetch?: typeof fetch; sleep?: (ms: number, signal: AbortSignal) => Promise<void> }): DecisionClient;

// adapters/ai-sdk   (peer: ai)
aiSdkTextModel(model: LanguageModel, opts?: { id?: string; providerOptions?: Record<string, unknown> }): TextModel;

// agent/ai-sdk   (peer: ai)
runBrowseAgent(goal: string, opts: { model: LanguageModel; browser: BrowserBridge; url?: string; signal?: AbortSignal;
  providerOptions?: Record<string, Record<string, unknown>>; extraTools?: Record<string, BrowseAgentExtraTool>;
  prompt?: string | BuildBrowseAgentPromptOptions; toolDefinitions?: BrowseToolDefinitions; screenshots?: boolean;
  toolResultImages?: boolean;
  maxRequests?: number; deadlineMs?: number; runId?: string; maxOutputTokens?: number;
  qa?: boolean | { onScreenshot?(img: { mediaType: string; base64: string }): void | Promise<void> };
  onToolCall?(call: { toolName: string; input: unknown; toolCallId: string; preOpen?: true }): ((result: { output?: string; error?: unknown }) => void) | void }): Promise<BrowseAgentResult>;

// adapters/http-backend
createHttpBackend(opts: { baseUrl: string; fetch?: typeof fetch;
  headers?: Record<string, string> | (() => Record<string, string>);
  credentials?: RequestCredentials | (() => RequestCredentials | undefined) }): BrowseBackend;

// adapters/local-backend
createLocalBackend(opts: BrowsePolicyOptions): BrowseBackend;

// adapters/controller-bridge
controllerBridge(c: BrowserController): BrowserBridge;
```

`createLocalBackend` mirrors the backend routes: invalid body -> `400
{ error }`; any error thrown by the policy -> `502` with the route's fixed
message (the HTTP routes did the same; their `429` came from a rate-limit
plugin that has no in-process equivalent); unknown path -> `404`. The request
signal (and `timeoutMs`) also reaches the decision client and text models, so a
Stop stops paid calls. It strips `diag` (step) and `fallbackReason` (plan). It
never throws for a policy failure. An aborted signal, or `timeoutMs` passing,
rejects with an `AbortError`, as `fetch` does.

## Adapter interfaces (implement your own)

```ts
// controller: a browser the controller can drive
interface BrowserTarget {
  ensurePage(): Promise<BrowserPageHandle>;
  currentPage(): BrowserPageHandle | null;
  listPages?(): Promise<BrowserTabInfo[]>; selectPage?(id: number): Promise<boolean>;
  closePage?(id: number): Promise<boolean>; newPage?(url?: string): Promise<BrowserTabInfo>;
  pageHandles?(): Promise<{ tabId: number; page: BrowserPageHandle }[]>;
}
interface BrowserPageHandle {   // one tab
  loadURL(url: string): Promise<void>; executeJavaScript(code: string): Promise<unknown>;
  getURL(): string; getTitle(): string; goBack(): void; goForward(): void; reload(): void;
  canGoBack(): boolean; canGoForward(): boolean; isLoading(): boolean; onceDomReady(): Promise<void>;
  /* plus optional members: isVisible, capture, input and dialog hooks */
}

// policy: the decision service (System One contract)
interface DecisionClient {
  evaluate<Q extends Record<string, DecisionQuestion>>(p: {
    state: string | Record<string, unknown> | unknown[]; questions: Q; signal?: AbortSignal;
  }): Promise<{ model: string; answers: Partial<Record<keyof Q, DecisionAnswer>>;
               refused?: string[]; usage: { input_tokens: number; output_tokens: number } }>;
}

// policy: a small structured-output text model
interface TextModel {
  readonly id: string;
  generateObject<T>(req: { schema: z.ZodType<T>; prompt: string | TextModelMessage[];
    abortSignal?: AbortSignal }): Promise<{ object: T; usage?: { inputTokens?: number; outputTokens?: number } }>;
}   // throw TextModelInvalidObjectError when the output does not match the schema

// loop
interface KeyValueStorage { getItem(k: string): string | null; setItem(k: string, v: string): void; removeItem?(k: string): void }
interface BrowserBridge {   // open, act, read, snapshot, perform; optional findImages, screenshot, tabs, capture
  open(args: { url: string }): Promise<unknown>; act(args: Record<string, unknown>): Promise<unknown>;
  read(args: Record<string, unknown>): Promise<unknown>; snapshot(): Promise<unknown>;
  perform(args: { snapshotId: string; index?: number; operation: string; text?: string }): Promise<unknown>;
  findImages?(...): Promise<unknown>; screenshot?(...): Promise<unknown>; tabs?(...): Promise<unknown>;
}
interface BrowseBackend {
  request(path: "/api/browse/step" | "/api/browse/plan" | "/api/browse/locate",
          body: Record<string, unknown>, opts: { timeoutMs: number; signal?: AbortSignal }):
    Promise<{ status: number; ok: boolean; body: unknown; retryAfterSec?: number }>;
}
```

- A new browser (Electron, Puppeteer): implement `BrowserTarget` and wrap it in
  `new BrowserController(target)`, then `controllerBridge(controller)`. Or
  implement `BrowserBridge` directly (for example over IPC).
- A new LLM provider: implement `TextModel` (the example does it with `fetch`).
- A new decision service: implement `DecisionClient`.
- The policy on a server: run `createLocalBackend` there, and use
  `createHttpBackend` in the client.

## The browse agent mode (`/agent`)

A second way to run a goal, next to `runBrowseTask`. A **non-reasoning chat
model** drives seven tools (`browse_open`, `browse_snapshot`, `browse_screenshot`,
`browse_act`, `browse_tabs`, `browse_find_images`, `browse_read`) in a plain tool
loop and gives a text answer. There is no decision service and no cascade: the
chat model reads the snapshot and picks the action. It is fast and cheap when
reasoning is off. Pen Editor calls this mode `BROWSE_MODE=agent`.

Minimal example (`ai` is a peer dependency; the model is yours):

```ts
import { runBrowseAgent } from "@sideform/browser-agent/agent/ai-sdk";
import { controllerBridge } from "@sideform/browser-agent/adapters/controller-bridge";

const result = await runBrowseAgent("find the price of the first result", {
  model,                                  // any AI SDK LanguageModel, reasoning OFF
  browser: controllerBridge(controller),  // any BrowserBridge
  url: "https://example.com",             // optional: opened before the first request
  providerOptions: { openrouter: { reasoning: { effort: "none" } } },
});
// { status: "done" | "error" | "aborted" | "step_limit" | "timeout" | "setup_failed", answer, steps, error?, setupStage? }
```

`examples/run-agent.ts` runs it end to end with local Chromium and OpenRouter.

What the package owns:

- **Prompt**: `buildBrowseAgentPrompt({ principal?, guidanceBullets?, sections? })`.
- **Tool definitions**: `browseToolDefinitions` (`description` and a zod
  `inputSchema` per tool), `createBrowseToolDefinitions(slots)` and
  `BROWSE_AGENT_TOOL_NAMES`. Text that names a host feature (a canvas, a
  wider `browse_task` tool, examples) is a *slot* in `BrowseDescriptionSlots`.
  The defaults are neutral. A host that needs other fields extends the schema
  (`browseScreenshotInputSchema.extend({...})`). `browse_act` has no `element`
  field in the neutral definitions: a host that resolves `element` itself passes
  `elementTargeting: true` in the slots (text and schema, in one switch).
  Likewise `appLaunch: true` makes `browse_open` take an optional `app` (a macOS
  .app path of an Electron app) instead of `url` (exactly one of the two), with
  the text slot `openApp`; `createBrowseOpenInputSchema({ appLaunch })` builds
  the schema alone. `executeBrowseTool` forwards a non-empty `app` to the optional
  `BrowserBridge.launchApp({ app })` (the host implements it, for example with
  `launchElectronApp`) and attaches a snapshot; without `launchApp` it answers
  with a neutral error (`texts.appLaunchMissing`). The controller ignores `app`.
  `coordinateActions: true` adds `x`, `y`, `button` and `clicks` to `browse_act`
  (click and type at a pixel of the latest screenshot) and one passage to its
  description. Only a host with a native desktop app controller sets it:
  `BrowserController` refuses these fields in a browser tab.
- **Limits**: `BROWSE_AGENT_MAX_REQUESTS` (60), `BROWSE_AGENT_DEADLINE_MS`
  (14 min), answer and error caps.
- **Session core**: `createBrowseAgentSession`. The deadline, the abort signal,
  the request cap (`step_limit`), the step counter, the allowlist, host tool
  guards (`singleUseTool`) and the status choice. Hooks with state (`fork`) get
  a fresh copy per session, so one `singleUseTool` object serves every run.
  `deadlineMs` and `maxRequests` must be positive numbers (else creation
  throws); a `deadlineMs` above 2^31-1 ms or `Infinity` means no deadline.
  Host result fields cannot replace `status`, `answer`, `steps` or `error`. A host plugs in how a tool
  runs (`executeTool`) and how the model is driven (`BrowseAgentDriver`).
  `runBrowseAgent` is one driver (AI SDK `generateText`); Pen Editor's nested
  `Chat` is another, on the same core.
- **Result helpers**: `finalAnswer(messages, status)` over a minimal message
  type that `UIMessage` satisfies, and `preOpenText(goal, url, openedResult)`.
- **Tool execution**: `executeBrowseTool(browser, name, input, opts?)` maps the seven
  tools onto a `BrowserBridge` (a snapshot follows `browse_open` and a changed page;
  `browse_act` batches up to 10 entries). It is the one implementation: Pen
  Editor's handlers are thin wrappers over it. `opts` plugs in what only a host
  has: `locateElement` (resolves `browse_act`'s `element` description to an
  index; see the next list), `texts` (`notAvailable`, `commandFailed`,
  `methodMissing` for `browse_screenshot` and `browse_tabs`), `elementActions` (the
  actions the locator can resolve; default click, type, select, hover, press),
  `afterScreenshot` (a hook that runs after `browse_screenshot`
  when the input has `placeOnCanvas: true`) and `now`. `browser` may be
  `undefined`: every tool then answers `texts.notAvailable`. `runActionsBatch`
  (also exported) runs a batch with an injectable clock (the positional `now`,
  else `opts.now`, else `Date.now`); its 60 s deadline is `BATCH_DEADLINE_MS`.
  A locator outcome `failed` without a message answers a default
  "element lookup failed" error, never a silent success.

What stays in the host:

- **Model choice and provider routing.** Pick a non-reasoning model and switch
  reasoning off in `providerOptions` (the package does not know your provider).
  A reasoning model is slow here and gains little.
- **Host tools.** Pass them as `extraTools` (with an optional guard such as
  `singleUseTool`). Their fields can join the result.
- **Nested chat transport.** A product that streams the sub-run through its
  own chat (Pen Editor: a headless `Chat` against `/api/chat`) writes its driver
  and uses `createBrowseAgentSession` for everything else.
- **`element` targeting** of `browse_act` (a description instead of an index).
  The package owns the routing, the checks, the snapshot rules and the result
  (`resolved`), but the lookup itself is the host's `locateElement` (Pen Editor
  calls its backend). Without a locator `executeBrowseTool` answers "not
  available, use target or index", so the neutral definitions do not offer the
  field and `runBrowseAgent` passes none.
- **Vision.** By default the `browse_screenshot` result is text only: the JSON
  without `imageData`, plus an `imageNote` that an image was taken but is not
  attached. OpenAI-compatible providers (`@ai-sdk/openai-compatible`) print an
  image part as JSON text, so base64 would fill the prompt of every later
  request. Pass `toolResultImages: true` ONLY for a provider whose AI SDK
  integration carries tool-result images natively. For a model that cannot read
  images at all, pass `screenshots: false` to drop the tool.

### Light entry for browsers

`@sideform/browser-agent/agent/session` exports the limits, the result helpers,
`createBrowseAgentSession` and `singleUseTool` and imports no zod, no schemas
and no descriptions (about 13 KB of text). A frontend that drives the session
with its own chat (Pen Editor) imports this entry, not `/agent`.

`@sideform/browser-agent/agent/execute` exports `executeBrowseTool`,
`runActionsBatch`, `parseResultObject`, `callBridge`, `attachSnapshot` and their types, and imports no zod, no
`ai` and no schemas. A frontend that runs the browse tools against its own
bridge (Pen Editor's handlers) imports this entry, not `/agent`. Pinned by
`test/agent/executeEntry.test.ts`.

#### Notes: one executor for the seven tools

The tool executor now serves Pen Editor and `runBrowseAgent` alike. For
`runBrowseAgent` (no locator, no hooks) these edge cases changed:

- **A malformed `browse_act` result** (not a JSON object): the entry result is
  `{ "error": "browse_act: malformed result from the browser bridge." }`, no
  longer `{}`. In a batch this now stops the batch.
- **`browse_open`** forwards all its input to `bridge.open`, not only `{ url }`.
- **`browse_find_images`** no longer checks that the bridge has `findImages`:
  a bridge without it throws a `TypeError`, and its message is the `error`
  (before: `browse_find_images is not supported by this browser.`). Pen Editor's
  handler never checked either.
- **`browse_screenshot`** forwards all its input except `placeOnCanvas`, `x`
  and `y`, not only `annotate`.
- **Unchanged**: `element` alone is still refused (before any bridge call).
  A batch with no locator has no stale-order check; an `element` entry stops
  the batch at its own error.

## QA mode (`runBrowseAgent({ qa })`)

One scenario is one ordinary run. The package does not orchestrate: the consumer decides
how many runs go in parallel. Each parallel run needs its OWN browser;
`playwrightContexts(browser)` (in `adapters/playwright`) makes a new isolated
`BrowserContext` per call. Design: `docs/specs/2026-10-17-qa-suite-design.md`.

```ts
import { chromium } from "playwright-core";
import { playwrightContexts } from "@sideform/browser-agent/adapters/playwright";
import { runBrowseAgent } from "@sideform/browser-agent/agent/ai-sdk";

const browser = await chromium.launch();
const open = playwrightContexts(browser);
const opened = await open();                       // { browser, close }
try {
  const r = await runBrowseAgent("Add 2 items, check the cart badge says 2", {
    model,
    browser: opened.browser,
    fixture: { version: 1, fresh: true, url: "https://shop.test/" },
    qa: { onScreenshot: (img) => save(img) },      // or qa: true
  });
  // r.qa = { outcome, verdict?, reason?, steps, stepsDropped? }
} finally {
  await opened.close();
}
```

With `qa` on, the model gets `qa_verdict({ verdict: "pass" | "fail", reason, items? })` (once; a
repeat is refused; `items` is optional, 1 to 20 entries `{ id, result: "pass" | "fail" | "blocked", reason }` for a scenario with several checklist items, and it must agree with `verdict`: any `fail` item means `fail`; a `fail` verdict with no failed item is allowed (a defect outside the items, named in `reason`); all items blocked means no `qa_verdict` call; with items the agent's last-`qa_assert`-call downgrade is skipped, the final checks and the judge still apply; the items go to `qa.items` unchanged), the prompt gets a QA section (principal "a QA engineer" unless you
set one; with `prompt` as a string, include the exported `QA_PROMPT_SECTION` and end with `QA_AGENT_CLOSING` yourself; QA also swaps the "stop before submitting a form" rule for `QA_IRREVERSIBLE_LINE`), and
the result gets an extra `qa` field before `error`. A QA check without `type` is inferred only when unambiguous (an `element`, `count`, `url` or `text` check; never `value`, so `{selector, contains}` needs `type`); otherwise it fails with "type: missing". Outcome: `passed` / `failed` (the
verdict), `inconclusive` (the run ended without a verdict), `error` (model error, timeout or
step limit without a verdict; `reason` says why when the result has no `error` of its own), `setup_failed` (the fixture broke; `error` and
`setupStage` stay on the result) and `aborted`. `qa.steps` is one entry per tool call of the
model (the last 30, `stepsDropped` counts the rest), built from the `onToolCall` hook, so
fixture data cannot reach it. `JSON.stringify(result)` stays the string for a main model: no
screenshot and no base64. The final screenshot goes only to `qa.onScreenshot` (jpeg, png or webp; taken within 10 s before the fixture release, the callback runs after the release; not for `setup_failed`, `aborted` or `timeout`). The run ends right after the verdict, so `answer` can be empty. A host tool named `qa_verdict` throws; host result fields `qa` and `qaVerdict` are dropped.

A host on the session core (no zod) assembles the same from `@sideform/browser-agent/agent/session`
(the zod-free QA core `qaCore.ts`; `agent` exports it too, plus `qaVerdictSchema` and
`qaVerdictDefinition` for hosts that want the zod schema):

```ts
import { createBrowseAgentSession, createStepRecorder, executeQaVerdict, qaResultOf,
  qaVerdictHooks, QA_PRINCIPAL, QA_PROMPT_SECTION, QA_VERDICT_TOOL } from "@sideform/browser-agent/agent/session";

const trail = createStepRecorder();
const session = createBrowseAgentSession({
  extraTools: { [QA_VERDICT_TOOL]: qaVerdictHooks() },   // a successful verdict ends the run
  executeTool: async (call, ctx) => {
    // The recorder wraps the host's executeTool (as runBrowseAgent does), so calls the guard
    // refuses and unknown tools are not steps.
    const done = trail.onToolCall(call);
    try {
      const output = call.toolName === QA_VERDICT_TOOL ? executeQaVerdict(call.input) : await myExecute(call, ctx);
      done({ output });
      return output;
    } catch (error) {
      done({ error });
      throw error;
    }
  },
});
// Your prompt (the same as buildBrowseAgentPrompt({ qa: true }) from `/agent`): principal QA_PRINCIPAL,
// QA_IRREVERSIBLE_LINE instead of the subagent stop rule, QA_PROMPT_SECTION after your sections,
// and QA_AGENT_CLOSING (names qa_verdict) as the last paragraph.
// The session core only executes. The tool schema reaches the model from the host's server:
// declare qa_verdict there with `qaVerdictDefinition` from `@sideform/browser-agent/agent`
// (verdict "pass" | "fail", reason 1..500 chars).
// Run every tool call through session.runTool. Stop the model loop when
// session.continueRequest() is false (also after the verdict).
const result = await session.run(goal, driver);
const qa = qaResultOf(result, trail.steps());            // the `qa` field
```

`qaVerdictHooks()` sets `endsRun`: after a successful call `session.continueRequest()`
returns false, so the host makes no extra model request. A verdict with bad input is an error
and does not end the run. `executeQaVerdict(input)` checks the input by hand with the rules
of `qaVerdictSchema`.

`examples/qa-suite.ts <scenarios.json>` runs a list with OpenRouter and a small pool of its own;
`npm run qa-smoke` runs three parallel runs with a scripted model in a real Chromium, no keys.

### QA judge

The model that runs the scenario also gives the verdict, so it grades its own work. Add a second
model to review a `passed` outcome:

```ts
const result = await runBrowseAgent("Add a task and see it in the list", {
  model, browser, url,
  qa: { judge: { model: judgeModel, context: "The list screen is called Inbox." } },
});
result.qa.judge;   // { verdict: "pass" | "fail" | "inconclusive", reason } or { error }
```

The judge sees the scenario, your `context`, the steps (without the `qa_verdict` call), the checks, the
console errors, the failed requests and the final page (URL, title and full text from one `browse_read`, with `browse_snapshot` as the fallback).
It does not see the text, the reasoning or the verdict of the acting model. It can only lower the
outcome: `fail` makes it `failed` and `inconclusive` makes it `inconclusive`, with the reason
`Judge: <reason>. Agent verdict: <reason>`. It runs only for `passed`, after the final checks, so a
failed check always wins. A judge error (timeout, provider error, invalid answer) does not fail the run:
the outcome stays `passed` and `qa.judge` is `{ error }`. You decide if such a pass counts.
The judge request does not delay the screenshot, the checkpoint or the fixture release. The result waits for it.
`context` is at most 16 KiB. `timeoutMs` (an integer from 1 to 2147483647, default 60 s) is the judge's own budget, outside `deadlineMs`.
An abort of `signal` during the judge gives `{ error }` and keeps the outcome. A bad `qa.judge` option makes the call throw before any browser command. A host on the session core uses the parts
from `agent/session`: `QA_JUDGE_SYSTEM`, `buildQaJudgePrompt`, `parseQaJudgeVerdict`, `applyQaJudge`
and `judgePageOf`.

## Run trace

A trace is a recorded run that a viewer can replay: steps with timing, a screenshot per
step, console errors, failed requests and the QA result. It is our own JSON format
(`sideform.browse-trace`, version 1), not Playwright's `trace.zip`, and it has no DOM
snapshots. The package builds the object only; storage and UI are the host's job.
Design: `docs/specs/2026-10-20-browse-run-trace-design.md`.

```ts
// Light, zod-free entry (also exported from `/agent`):
import { createBrowseTraceRecorder, splitTraceAssets, mapTraceFrames, parseBrowseTrace,
  redactTraceArgs, BROWSE_TRACE_ID, BROWSE_TRACE_ASSET_PATH } from "@sideform/browser-agent/agent/session";
```

With `runBrowseAgent`, turn it on with `trace`:

```ts
const r = await runBrowseAgent(goal, {
  model, browser, qa: true,
  trace: {
    labels: { browser: "cloud" },
    onTrace: async (trace) => {                      // once, after the run ends; frames are data URLs
      const { manifest, assets } = splitTraceAssets(trace);   // manifest.frames[].src = "frames/<id>.<ext>"
      await store(manifest, assets);
    },
  },
});
JSON.stringify(r);                    // the string for the model: no trace in it
```

The trace is not a field of the result. `onTrace` runs after the fixture release and the journal stop,
like `qa.onScreenshot`: a throw or a rejection is ignored, and an async callback is awaited for at most
15 s. It is not called when `runBrowseAgent` throws. `trace.capture: false` records no frames. In QA
mode the final screenshot (the one `qa.onScreenshot` gets; taken once) is added as a `"final"` frame.

On the session core, build the recorder yourself and feed it from the same place as the QA
step recorder. Await the function it returns before the result goes back to the model, so
the step frame shows the page right after the step:

```ts
const rec = createBrowseTraceRecorder({
  goal,
  // dialogs: every controller command, a screenshot too, drains the pending JS dialogs. Hand them back.
  capture: async () => { const s = await browser.screenshot?.({}); return s ? { imageData: s.imageData, dialogs: s.dialogs } : undefined; },
});
// in executeTool:
const end = rec.onToolCall(call, { signal });
const output = await run(call);
const carried = await end({ output });   // never rejects; { dialogs? }
return mergeCarriedDialogs(output, carried.dialogs);   // the model sees the dialogs as without tracing
// when the run ends:
const trace = rec.finish({ status: result.status, answer: result.answer, qa: result.qa });
```

Format (`BrowseTrace`): `format`, `version`, `id` (`BROWSE_TRACE_ID`), `goal`, `startedAt`,
`endedAt`, `status`, `answer?`, `error?`, `labels?`, `steps[]`, `frames[]`, `console[]`,
`network[]`, `requests?`, `qa?`, `dropped?`.

- `steps`: `{ index (0-based, call order), tool, args, startedAt, endedAt, ok, error?, output?, actions? }`. For a batched `browse_act`, `actions` is `{ action, ok, error? }[]`: the actions that ran and the one that stopped the batch (later ones never ran).
  `args` are redacted: the value of a key that matches `/pass(word)?|secret|token|api[-_]?key|otp|cvv|card/i`
  becomes `"[redacted]"`, recursively, and strings over 2000 chars are cut. Pass `redactArgs`
  to use your own rule. Typed text is redacted too: for `browse_act` `type`/`fill` (also each entry of `actions`),
  `text` becomes `"[redacted]"` when the target (`target`, `element`, `label`, `selector`) matches
  `/pass|pwd|secret|otp|one.?time|code|pin|cvv|cvc|card|token|key|ssn/i`, or when `inputType`/`type` is `"password"`.
  The match is wide on purpose. The default redaction remembers the last `click`/`focus` target, so a `type` without a
  target after a click on a secret field is redacted. A call that names the field only by `index` (the click too)
  has no word to match, so its text stays visible: use a custom `redactArgs` if you need more. `output` has the image data removed and is cut at 4000 chars.
- `frames`: `{ id, at, stepIndex?, kind: "step" | "screenshot" | "final", src, width?, height? }`.
  A `"step"` frame is taken with `capture` after `browse_open`, `browse_act` (not a lone `wait`) and
  `browse_tabs` `switch`, `close` or `new` (not `list`), also when the call failed (the viewer shows the page at
  the failure (not for a call refused by argument validation, and one frame per run of consecutive failures); `captureAfter` changes this. A step whose typed text was redacted gets no frame (it would show the secret). A `browse_screenshot` result becomes a `"screenshot"`
  frame (raw base64 is turned into a data URL). A capture that throws gives no frame and no error. A capture that
  takes more than `captureTimeoutMs` (4000) also gives no frame, and it stops all later step captures of the run (the
  screenshot may still hold the browser). No step capture is taken after the run is aborted, and an abort during
  a capture ends the wait at once. Every capture lost
  or skipped this way is counted in `dropped.frames`. `src` is a data URL in memory.
- `console` / `network`: `{ at, stepIndex?, text }`, from the `consoleErrors` and `failedRequests`
  of tool outputs (also the entries of a batched `browse_act`) and from `qa`; deduped over the whole run. The controller's own `consoleErrorsDropped` / `failedRequestsDropped` counts
  are added to `dropped.console` / `dropped.network`.
- `requests`: every network request of the run (`BrowseTraceRequest`: `at`, `stepIndex?`, `method`, `url`, `type?`,
  `status?`, `error?`, `durationMs?`, `size?`, `mimeType?`, `requestHeaders?`, `responseHeaders?`, `responseBody?`,
  `bodyTruncated?`). Pass the option `requests: () => bridge.requests()` (`BrowserBridge.requests`, from
  `BrowserController.requests()`; the page handle needs `drainRequests`, the Playwright adapter has it) and await
  `rec.flush()` before `finish`. Headers, url params (userinfo too) and bodies are redacted (`redactTraceRequest`, one key rule: secret substrings, or `session`/`sid`/`auth`/`code`/`sig`/`signature` as a whole name part). A JSON body loses the subtree of a secret-named key; a body that does not parse (cut at 16 KB, JSONP, text) with a secret-looking word is replaced as a whole. Bodies exist
  only for fetch/xhr text responses and are cut to 4000 chars. `flush()` still drains once after an abort. `maxRequests` (500); the overflow is in `dropped.requests`.
- Caps (`maxSteps` 300, `maxFrames` 150, `maxLogEntries` 300 per log): the oldest frames go first
  (the first frame stays); steps and log entries past the cap are dropped. Counts are in `dropped`.
- Calls still pending at `finish(...)` become steps with `ok: false` and `error: "unfinished"`. Steps are in call
  order; a call takes its slot when it starts.
- `finish(...)` is idempotent and never throws. The recorder never throws into the host.

Helpers: `splitTraceAssets(trace)` moves data-URL frames out of the manifest (`frames/<id>.<jpg|png|webp>`,
for upload); `mapTraceFrames(trace, resolve)` maps each `frame.src` (for a stored manifest);
`mergeCarriedDialogs(output, dialogs)` puts dialogs that a capture drained back into the tool output the model gets
(same rule as the controller: the output's own `dialogs` first, the carried ones after). `parseBrowseTrace(value)` is the structural check at a trust boundary and returns `{ trace }` or `{ error }`.
A `frame.src` must be an image data URL (jpeg, png, webp), an asset path, an `https:` URL or `http://localhost`
(or `127.0.0.1`); anything else is an error.
`BROWSE_TRACE_ASSET_PATH` is the pattern of a valid asset path (`frames/<id>.<ext>`, `dom/<id>.html`, `dom/<id>.txt`).

DOM snapshots (`docs/specs/2026-10-26-trace-dom-snapshot-design.md`): with `trace: { dom: true }` (recorder option
`captureDom`), a failed step that gets a failure frame and a `qa_assert` call with `passed: false` also store the page
as self-contained HTML in `trace.doms` (`kind: "html"`, from `browser.capture({ budgetMs: 4500, forTrace: true })`).
The capture runs INLINE at the end of the step (the step result waits, at most 5 s), so it shows the page of that
step. `forTrace` also drops hidden-input values, secret-field values and secret URL params from the HTML. When
`capture` answers `{ error }` (a native app), throws, or the bridge has none, the entry holds the latest `snapshot` a
step output carried, as text (`kind: "ax"`, `formatSnapshotForTrace`): no extra browser call. At most 5 per run
(`maxDoms`), 2 MB each (`maxDomBytes`); every wanted snapshot that was not stored is counted in `dropped.doms`. A step
with redacted typed text gets none. `splitTraceAssets` moves them to `dom/<id>.html|txt`, both with content type
`text/plain; charset=utf-8` (a viewer renders the text in a sandboxed iframe; never serve the file as HTML).

## Playwright test from a QA run

A QA run (`qa: true`) ends with a verdict, and the next run is a new LLM run. To keep a failing run as a regression
test, record it with `repro` and render the trace as a Playwright `.spec.ts` file. The file replays the run without an
LLM. Design: `docs/specs/2026-10-26-playwright-spec-export-design.md`.

```ts
import { browseTraceToPlaywrightSpec } from "@sideform/browser-agent/agent/session";   // zod-free, also in `/agent`

const out = browseTraceToPlaywrightSpec(trace, { title: "Cart keeps the item" });
if (out.ok) {
  await writeFile(out.fileName, out.code);          // e.g. cart-keeps-the-item.spec.ts
  console.log(out.actions, out.gaps, out.failingChecks);
} else {
  console.error(out.error);                         // for example: the trace was recorded without repro
}
```

Every `qa_assert` check becomes an `expect`, passing or failing. A check that failed in the run carries a
`// FAILED in the run: ...` comment, so the test is red until the bug is fixed. A step the file cannot replay
(an iframe, an upload, tabs, an Electron app) is a visible `// GAP:` comment and is counted in the header.
Secret text becomes `process.env.QA_SECRET_<n>`; cookies and storage are not exported. Network mocks become
`page.route` and the emulation becomes `test.use`. The renderer checks every field it reads, so a hand-edited trace
gives gaps and never broken code.

## Agent steps in tests (`/test`)

Natural-language steps in a test that drives its own Playwright page (Vitest + `playwright-core`, or any runner).
A verified step is stored in a committed cache and replays with Playwright, without a model call, in CI too.
Design: `docs/specs/2026-12-13-agent-test-steps-design.md`.

```ts
import { chromium } from "playwright-core";
import { createAgentTester, fileStepCache } from "@sideform/browser-agent/test";

const cache = fileStepCache(".browser-agent/cache");      // commit this directory
const page = await (await chromium.launch()).newPage();
await page.goto("http://localhost:5173");                  // deterministic steps stay plain Playwright

const agent = createAgentTester({
  page,                                                    // the agent drives THIS page (same context, same state)
  model,                                                   // optional: only live steps need it
  cache,
  scope: "tests/todos.test.ts > todos > adds a todo",      // stable id of the test; one cache file per scope
});
await agent.act("add a todo called {item}", { params: { item: "milk" } });
await agent.assert("the list shows milk");                 // throws AgentAssertionError when false
const count = await agent.extract("how many todos are listed?");   // always live
```

- **`act(instruction)`**: live, `runBrowseAgent` runs one test step (do exactly the step, nothing more) and is
  recorded with `trace: { repro: true }`. Success is status `done` and an answer with the `STEP DONE` marker (anywhere; `STEP FAILED` wins); any
  other status or answer (`STEP FAILED: <why>` included) throws `AgentStepError` and caches nothing. The replayable
  actions of the run (goto, click, fill, select, press, hover, back, forward, reload, viewport) are cached, unless a
  step was a gap (iframe, upload, tabs, a click that opened a popup...), any field of an action (URL, text, value,
  key, locator) holds a secret, the step left the agent on another tab, or nothing replayable ran. A goto to the
  page's own origin is stored as path, query and hash and replays against the page's origin when the step starts, so
  the cache survives the app moving to another port. Replay runs the actions with Playwright, the locators resolved
  as in the Playwright export (`getByRole` with an exact name, `getByTestId`, `getByLabel` exact...), 5 s per action
  (`replayTimeoutMs`).
- **`assert(claim)`**: live, a QA run (`qa`, with `judge` when given) checks the claim without changing the page.
  `passed` passes; anything else throws `AgentAssertionError` with the reason or the outcome. A `passed` outcome the
  judge could not review (`qa.judge` is `{ error }`: timeout, provider error, invalid answer) throws `AgentStepError`
  and is not cached: an unreviewed pass is not proven. `act` and `extract` have no judge: the test's own checks
  after them verify their effect. It is cached only when
  the outcome is `passed`, every `qa_assert` check of the run passed and is deterministic (`text`, `element`,
  `value`, `count`, `url`, with a selector or a recorded locator), no check holds a secret param value, the run did
  not act on the page, the run did not read the page (snapshot, read, screenshot, find images) after its last
  `qa_assert`, and the model (`judge` when given, else `model`) answers that the checks, all true, prove the claim on
  their own (`{ covers, reason }`; a failed question counts as no). A pass needs no checks, so without this a weak
  check (the text "milk" for "milk, eggs and bread") would replay green after a regression. Otherwise the assert runs
  live every time. Replay polls the cached checks for up to 5 s, like `expect`.
- **`extract(question)`**: always live, never cached; it throws in `replay` mode. Returns the answer text.
- **Modes** (`mode`, else env `BROWSER_AGENT_CACHE`): `auto` (default) replays a cached step and runs live when there
  is no entry or the replay fails (the live result decides, and re-records or removes the entry); `replay` never calls
  a model: a missing entry throws `AgentStepError`, a failed act replay throws `AgentStepError` naming the action, a
  failed assert replay throws `AgentAssertionError` naming the check; `live` (env `off` or `live`) never reads the
  cache and always writes it. In `auto` without a model, a failed replay throws the replay error the same way (with a
  note that a model would re-run the step live), not the no-model error.
- **Keys**: sha256 of the kind, the instruction template and the params (sorted JSON), plus `#<n>`, the ordinal of
  the same key in the test, so a repeated step has its own entry. `{name}` placeholders are filled from `params`.
- **No model**: a step that has to run live throws `AgentStepError` "no model: set OPENROUTER_API_KEY or BROWSER_AGENT_API_KEY ...". The host builds the model (the package does not read keys here).
- **Messages** never hold base64, data URLs or the values of secret-named params (`password`, `token`, `code`...).
- **Dialogs**: during a live step the agent's tab accepts alerts and dismisses confirms and prompts. After the step
  those listeners are taken off the test's page, so its own `page.on("dialog")` (or Playwright's default) decides.
- **Several processes**: `flush` reads the scope file again and applies only its own sets and deletes, with a random
  temp file name, so workers that record the same scope one after the other keep each other's entries.
- `onTrace(trace, step)` gets the run trace of each live step (with frames). `steps` lists every step with its
  source (`replay` or `live`), time and result.
- A failed replay in `auto` may have run part of its actions before the live run starts; the live agent sees that page.

Cache file (`<dir>/<scope slug>-<sha256(scope)[:10]>.json`, written after every change, sorted keys, no timestamps):

```json
{
  "format": "sideform.agent-steps",
  "version": 1,
  "scope": "tests/todos.test.ts > todos > adds a todo",
  "steps": {
    "<sha256>#0": { "kind": "act", "instruction": "add a todo called {item}", "actions": [
      { "op": "fill", "locator": { "kind": "label", "value": "New todo" }, "text": "milk" },
      { "op": "click", "locator": { "kind": "role", "role": "button", "name": "Add" } } ] },
    "<sha256>#0": { "kind": "assert", "instruction": "the list shows milk", "checks": [
      { "check": { "type": "text", "text": "milk" } } ] }
  }
}
```

Commit the files your tests record; delete a file to re-record its test. `StepCache` (`get`, `set`, `delete`,
`flush`) is the interface for another store.

`attachToOpenTest()` lets the MCP tool `browse_open_test` run a test on its browser and stop on the failing screen;
see "Open a failing test" under the MCP server.

## Explore a change (`/explore`)

`browser-agent-explore` tests a pull request the way a QA engineer would. It reads the git diff,
writes test scenarios for the user-visible behavior that changed, runs each one in a headless
Chromium in QA mode (with the judge when one is set), and writes a report for a reviewer.
Design: `docs/specs/2026-12-13-explore-cli-design.md`.

```bash
OPENROUTER_API_KEY=... APP_URL=http://localhost:5173 \
  npx browser-agent-explore --changed-since origin/main [--url <url>] [--out <dir>] \
  [--max 5] [--concurrency 3] [--context issue.md] [--no-confirm]
```

- Diff: `git diff <ref>...HEAD`, else `git diff <ref>`. Lockfiles, `.browser-agent/`, `.e2e/`, `dist/`
  and binary files are dropped. The planner gets at most about 60 KB; the cut is noted in the text.
- Plan: one structured call gives `{ userVisible, reason, scenarios: [{ title, goal, checks }] }`, at most
  `--max`. The goals are adversarial: edge inputs, empty states, reload persistence, keyboard use.
  `--context <file>` (the issue, the acceptance criteria) goes to the planner, and to the judge as context.
  A change no user can see (or a diff of only dropped files) ends `skipped`: no browser, exit 0.
- Runs: one isolated browser context per scenario (`playwrightContexts`), `--concurrency` at once,
  `runBrowseAgent(goal + checks, { url, qa: { judge, onScreenshot }, trace })`.
- Confirmation: a scenario that failed runs again, in a fresh context, before it counts as a finding: up
  to two re-runs (`reruns`, files in `<id>/rerun-<n>/`). A failure that comes back in either is confirmed.
  One that both re-runs pass is `inconclusive` with a reason that starts `Not reproduced:` (a wrong step of
  the agent, such as a key pressed on the wrong focus, or an intermittent defect: read it). It does not
  count as a pass: a run where nothing else passed ends with exit 2.
- Triage: a confirmed failure is triaged twice, independently, by the judge (else the acting model, 60 s
  each). An answer puts it on the scenario only when it quotes, word for word, checks of that scenario that
  its own steps make impossible (tick both todos, clear completed, expect both to stay: such a scenario
  fails every run). When both answers do, the scenario runs once more without the checks they both quote
  (`recheck`, files in `<id>/recheck/`; not when they quote every check: then the finding stays). The second
  answer is sampled at temperature 1. Only when that run passes is the scenario `inconclusive`, with a
  reason that starts `Not a defect`; a defect on another check still fails it. A triage error keeps the
  finding. The deciding answer is in `triage`.
- `--no-confirm` (`confirmFailures: false`) skips both and reports the first failure as is.
- Models (`modelFromEnv`): an OpenAI-compatible provider (peer `@ai-sdk/openai-compatible`).
  `BROWSER_AGENT_BASE_URL` (default OpenRouter), `BROWSER_AGENT_API_KEY` or `OPENROUTER_API_KEY`,
  `BROWSER_AGENT_MODEL` (default `deepseek/deepseek-v4.1-flash`, reasoning off on OpenRouter),
  `BROWSER_AGENT_JUDGE_MODEL`: the QA judge. Unset or empty on OpenRouter, it is `openai/gpt-6-luna`
  (`EXPLORE_DEFAULT_JUDGE_MODEL`, another family than the acting model); on another base URL there is no default
  judge. `off` runs without one. A pass the judge could not review counts as `inconclusive` (reason
  `Judge error: ...`). The key is never printed.

Output in `--out` (default `.browser-agent/results/explore`). A new run removes only what an earlier run of
this tool wrote there: `report.json`, `report.md` and the scenario folders that `report.json` lists. Other
files stay. A folder whose `report.json` or `report.md` is not this tool's is refused (exit 2, nothing written).
`user:pass@` and secret-named query params of the app URL are redacted in the report.

```
report.json   status, exitCode, diff files, plan, summary, scenarios[] with outcome, verdict reason,
              judge, consoleErrors, failedRequests, steps, repro steps, file paths (relative to the folder)
report.md     a table, then each scenario (failed first): goal, expected checks, verdict, judge,
              steps to reproduce (from the trace), console errors, failed requests, links
01-<slug>/final.<jpg|png|webp>   the final screenshot
01-<slug>/trace.json             the run trace; frames in 01-<slug>/frames/
```

Exit codes: `0` ran, no scenario failed and at least one passed (or skipped); `1` at least one scenario
failed (a finding); `2` could not run or proved nothing: no model key, no URL, a git error, Chromium did
not launch, the planner failed or wrote no scenario for a user-visible change, the run was stopped
(SIGINT/SIGTERM, the `signal`), or no scenario passed or failed (all `inconclusive` or `error`). The
message goes to stderr. The last line on stdout is the path of `report.md`. When some scenarios passed,
one that ended `inconclusive` or `error` does not fail the run, but `report.md` says so.

The same from code:

```ts
import { modelFromEnv, runExplore } from "@sideform/browser-agent/explore";

const { model, judge } = await modelFromEnv();          // or pass your own LanguageModel
const r = await runExplore({ changedSince: "origin/main", url, model, judge, log: console.error });
r.exitCode;  r.reportPath;  r.report;                   // never throws for a run failure
```

## Page fixtures

A `PageFixture` is the state of a browser before a task: cookies, localStorage,
sessionStorage, the start URL, extra tabs and deterministic setup steps (`goto`,
`click`, `type`, `press`, `waitFor`, `wait`; no LLM). Design:
`docs/specs/2026-10-15-page-fixture-design.md`.

```ts
import { applyFixture, captureFixture, parsePageFixture } from "@sideform/browser-agent/fixture";

const parsed = parsePageFixture(JSON.parse(text));          // { ok, value } | { ok, error }
await controller.applyFixture(fixture);                     // under the controller lock; { ok, url, title, summary }
const saved = await controller.captureFixture();            // { ok, fixture } - for the host only, it holds secrets

await runBrowseAgent(goal, { model, browser: controllerBridge(controller), fixture });
```

Apply order: session reset (`fresh`), network mocks, cookies, storage per origin,
start URL, extra tabs, steps, `expect`. Cookies need a target with `setCookies`
(`PlaywrightTarget` has it, so Steel too). The model never sees the fixture:
`runBrowseAgent({ fixture })` gives it a summary with counts only (for example
`1 cookie; 2 network mocks; fresh session; expect checked`), plus a snapshot. `url` and
`fixture` together are an error. A host that prepares the browser its own way
uses `BrowseAgentRunOptions.setup`. Capture takes storage, URL and tabs, not the
DOM state of a page.

### Environment emulation: `emulate`

`PageFixture.emulate` makes the page look like another device or environment. Design:
`docs/specs/2026-10-18-qa-diagnostics-design.md` (section 3).

```ts
{ version: 1, url: "https://shop.test/", emulate: { device: "iphone-15", locale: "de-DE", timezone: "Europe/Berlin", colorScheme: "dark" } }
```

- Fields: `device` (preset `iphone-15`, `pixel-8`, `ipad`, `desktop-1440`, `desktop-1920`), `viewport`
  (`width`, `height` 200..4000, `deviceScaleFactor` 0.5..4, `mobile`), `touch`, `userAgent` (max 512
  characters), `locale` (BCP 47), `timezone` (IANA), `colorScheme`, `reducedMotion`. An explicit field
  overrides the preset. A desktop preset keeps the browser's own user agent.
- Applied through `page.sendCdp` after `fresh` and before `url` and `steps`, on the main tab and on `tabs`.
  A page without `sendCdp` fails with stage `emulate` ("This browser does not support emulation.").
  Popups and tabs opened later are NOT emulated. Geolocation is not supported.
- `release()` (the controller's `releaseFixture`) clears every override, and the original user agent returns.
  It is one release with the network mocks, so a fixture with only `emulate` has a release too.
- While an emulation is active, `BrowserController.screenshot` uses `Page.captureScreenshot`
  (JPEG, quality 70, at most 1280 px wide) because an embedder's own capture may show the view, not the
  emulated viewport. `captureFixture` and `captureCheckpoint` include the active `emulate`, so a resumed run
  gets the same device.

### QA start: expect, network mocks, fresh session

Design: `docs/specs/2026-10-15-qa-start-design.md`. A QA host turns a fixture
into a test case: prepare state X, check that X is really there, then give the
task to the agent.

```ts
const fixture: PageFixture = {
  version: 1,
  fresh: true,                                   // reset the session first (needs target.resetSession)
  url: "https://shop.test/cart",
  network: [                                     // needs allowNetworkMocks and target.routeRequests
    { url: "https://api.shop.test/cart*", method: "GET", body: { items: [] } },
    { url: "https://api.shop.test/pay*", status: 500, times: 1 },
    { url: "https://cdn.shop.test/ads*", abort: true },
  ],
  expect: { selector: "#cart", text: "Your cart is empty", url: "https://shop.test/cart*", timeoutMs: 5000 },
};
```

- `expect` is checked on the main tab after `steps`. All given conditions must
  hold at once; the check polls up to `timeoutMs` (default 5000, max 30000).
  `url` and the network `url` use one matcher: the full URL, `*` is any run of characters.
- `network` rules: the first matching rule wins (fixture order); a rule with
  `times` stops after N answers and later requests go through. `body` as an object is sent as JSON.
- `allowNetworkMocks` is a host gate: `applyFixture(fixture, { allowNetworkMocks: true })`,
  `controller.applyFixture(fixture, { allowNetworkMocks: true })`, or
  `runBrowseAgent(goal, { ..., fixture, allowNetworkMocks: true })`. Without it a
  non-empty `network` fails with stage `network`. So does a target without
  `routeRequests`. `PlaywrightTarget` implements it for the whole context (every tab and popup).
- Mocks live until the task ends, not until `applyFixture` returns. `applyFixture`
  returns `release()` (idempotent) when it installed any; a failed apply removes them itself.
  `BrowserController` keeps the release: `controller.releaseFixture()` calls it, and a new
  `applyFixture` releases the previous one first. `runBrowseAgent({ fixture })` calls
  `browser.releaseFixture()` in `finally` for every outcome, and refuses (status `setup_failed`,
  stage `network`) a bridge with mocks but no `releaseFixture`.
- Unmatched mocks: `createNetworkHandler(rules).hits()` and the `mockHits()` of an `applyFixture`
  result give the hit count per rule (`{ method?, url, hits }`). `controller.releaseFixture()`
  resolves to `{ mockHits }` when it released mocks, and `runBrowseAgent({ qa: true, fixture })`
  puts the rules with 0 hits into `qa.unmatchedMocks` (`{ method?, url }[]`, absent when none), also in
  `trace.qa`. A host that drives the session itself reads `createFixtureSetup(...).mockHits()` after
  `release()` and calls `unmatchedMocks(hits)` (both zod-free, from `agent/session`). A bridge
  must forward the `releaseFixture` result for this to work; one that drops it gives no counts.
- `fresh: true` calls `target.resetSession(origins)` before anything else. `PlaywrightTarget` closes
  ALL tabs and opens one new blank tab (sessionStorage and history are gone), then clears cookies,
  permissions and storage (CDP `Storage.clearDataForOrigin`). **Limit:** cookies are cleared everywhere,
  but storage only for the origins this `PlaywrightTarget` instance saw in main-frame navigations plus the
  fixture's own origins. A reconnected target (a new `PlaywrightTarget`) or a third-party iframe may keep storage.
  For full isolation use one new `BrowserContext` per run; `fresh` covers a reused context. A reset
  that runs past 15 s fails with `resetting the session took too long`.
- URL patterns (network `url`, `expect.url`): scheme and host match without case, a bare origin
  (`https://a.test`) means `https://a.test/`, and a pattern matches the encoded URL (no percent-encoding
  normalization). A mock `status` is 200-599; header names are HTTP tokens and values hold no line break.
- Ownership: the controller's apply result carries `fixtureToken` when it installed mocks;
  `releaseFixture(token)` removes only that fixture. `runBrowseAgent` uses the token of its own apply, so
  two runs on one controller cannot remove each other's mocks; a run whose apply returned no token releases nothing.
- Every apply failure has a `stage`: `validate`, `prepare`, `network`, `reset`, `cookies`, `storage`, `url`,
  `tabs`, `steps`, `expect`. In an agent run it comes back as status `setup_failed`
  (the model never ran) with `result.setupStage`; `done`, `error`, `timeout` and so on
  mean the agent or the site failed, not the preparation. A `setup` hook can throw `SetupError(stage, message)`
  to do the same. No error or summary holds a mock URL query, header or body.

```ts
const context = await browser.newContext();                       // a new context per QA run
const controller = new BrowserController(new PlaywrightTarget(context));
const result = await runBrowseAgent("Pay for the order", {
  model, browser: controllerBridge(controller), fixture, allowNetworkMocks: true,
});
if (result.status === "setup_failed") console.error("setup broke at", result.setupStage, result.error);
await context.close();
```

A host that drives `createBrowseAgentSession` itself (no `runBrowseAgent`) uses the same
setup and release logic through `createFixtureSetup` (zod-free, from `agent/session`):

```ts
import { createBrowseAgentSession, createFixtureSetup } from "@sideform/browser-agent/agent/session";

const fx = createFixtureSetup(browser, fixture, {
  allowNetworkMocks: true,
  snapshot: () => executeBrowseTool(browser, "browse_snapshot", {}),
  onApplied: ({ mockCount }) => log(mockCount),   // not called if release() ran first
});
try {
  await session.run(goal, driver, { setup: fx.setup });
} finally {
  await fx.release();   // idempotent, bounded (releaseTimeoutMs, 10 s), never throws
}
```

`release()` does not wait for an apply that is still in flight (a run aborted at the deadline;
a remote bridge cannot cancel): when that apply later resolves with a token, the helper releases it
at once and does not call `onApplied`.

A target in a profile the user also logs into (Pen Editor's desktop built-in
browser) must scope both: `routeRequests` to the agent's own tabs (CDP `Fetch` per
tab, never a profile-wide hook), and `resetSession` to the `origins` it is given.
A "clear everything" reset there would log the user out of every site.

### Checkpoint: save the browser in the middle of a task

A host can take a checkpoint of the browser at the end (or in the middle) of a task, and rebuild
it later with `applyFixture`, also in a new browser. The DOM and the JS state of a page cannot be
serialized, so a checkpoint is `base state + journal`: the URL, cookies and storage read at the
last new document, plus the agent's state-changing actions since then (click, type, select, press),
recorded as `FixtureStep`s with a CSS selector computed BEFORE each action. It is a normal
`PageFixture`: no new apply code. The `select` step (`{ action: "select", selector, value }`) was added for it.

```ts
await runBrowseAgent("Fill the order form", {
  model, browser: controllerBridge(controller), url,
  checkpoint: {                                  // origins?: string[] limits the base cookies and storage
    onCapture(result) {                          // called ONCE when the run ends; not after setup_failed or aborted, nor when no browser command ran; may be async
      if (result.ok) save(result.fixture);       // for the HOST only: cookie values, storage values, typed text
    },
  },
});
// later, in a new browser: await controller2.applyFixture(saved);
```

Without the agent: `const token = controller.startJournal({ origins? })`, `controller.captureCheckpoint(token)`,
`controller.stopJournal(token)`. The journal is off by default and costs nothing while off. The token is the owner
of the journal: a second `startJournal` replaces the running journal and the old token goes stale (its `stopJournal`
does nothing, its `captureCheckpoint` returns an error). Without a token both act on whatever journal runs.
Only commands that may change the page (click, type, select, press, open, reload, back, forward, tabs new/switch/close)
cost the journal anything; a snapshot, read or screenshot reads no marker.

- **One journal per tab.** The journal follows the current tab. Switching away and back continues that tab's
  journal. A tab the journal sees for the first time gets a fresh base at that moment. The checkpoint is the
  current tab's journal; the other tabs are listed as `tabs` URLs.
- **Reset = a new document.** The journal plants a marker in the page at base time (a random token on a
  non-enumerable `window` property). After each command it checks the marker. A missing or different marker is
  a new document: `open`, reload, a link, a form POST (also to the same URL), back/forward that restores another
  document. The steps are cleared and the base is re-read. An action that caused the change is not recorded: the new
  page is the base. A `pushState` or hash change is NOT a reset: the steps continue on the old base, and the replay
  reproduces the SPA route because the recorded click that pushed the state replays. A page that cannot be asked for
  its marker is a gap.
- **Base storage is read at the reset, not at capture.** A step such as "Add to cart" that writes `localStorage`
  must not be applied twice by the replay. The current page is read first (sessionStorage is per tab); other origins
  in `origins` come from the other tabs. `origins: []` reads no cookie and no storage.
- **`waitFor` before each action.** The journal records `{ action: "waitFor", selector }` before each click, type,
  select and press-with-selector, so a replay waits for async content (an autocomplete list). These steps are not
  counted toward `CHECKPOINT_MAX_STEPS`, and the summary counts actions.
- **Gaps** (`complete: false`, `gap` says why, recording stops until the next reset; the steps before the gap
  stay). The rule: when the journal cannot be sure a step was recorded correctly, it sets a gap. It never
  silently drops a possibly-effective action. Gaps: an element in an iframe or a shadow tree; a back or forward inside the
  same document (an SPA popstate; a back to a new document is a normal reset); steps on a base with no http(s) URL; no unique selector
  (also when the lookup found nothing: the action may still succeed); an element a `type` step cannot replay
  (range, file, contenteditable); a `type` that was retargeted to another element; a command that failed or timed
  out after it staged something (or a timed-out action); a document that could not be checked; more than
  `CHECKPOINT_MAX_STEPS` (100) actions; a successful `hover` (it opens menus and tooltips that no step replays);
  a `select` whose option value another option shares (the replay would pick the first one); an `open` that
  changes only the hash (the document stays, nothing replays it). A command rejected by argument validation
  before any page effect leaves no trace; so does an action whose page script refused before it touched the
  page (no element matched, a disabled control, no such option).
- **A key-only `press`** records the focused element (`document.activeElement`) as its target, so the replay focuses it
  before the key (the replayed `click` is `el.click()` and does not focus). Focus on the body records a bare press.
- **A fixture applied with the journal on becomes the base** of the current tab: base URL = `fixture.url`, base
  steps = the fixture's steps (they do not count toward the cap), base storage = the state the profile held BEFORE the apply
  (for the journal's origins and the fixture's) with the fixture's storage on top (the fixture wins per cookie and per key).
  With `fresh: true` the earlier state is ignored and the checkpoint says `fresh: true`.
  `network` and `expect` are not copied: the host owns them. A fixture with steps and no URL is a gap (its steps
  ran on a page the checkpoint does not know). A failed apply is a normal reset on the current page plus a gap.
- **Not recorded.** `scroll`, `wait` and read-only commands (a `hover` is a gap, see above). Known limit: a scroll
  is not replayed, so a page that loads content on scroll (infinite scroll, lazy lists) may lack the element
  when the replay reaches the next step. Then `applyFixture` fails at that step (its `waitFor` times out), loudly, not
  silently. Server-side state is out of reach: a replayed
  "Add to cart" that calls the server adds a second item there. The host owns this (test server, network mocks, `fresh`).
- **Secrets.** `fixture` holds secrets. `summary` and `gap` hold counts, step kinds and origin + pathname only.
  The checkpoint reaches the host only through `onCapture`: `BrowseAgentResult` has no checkpoint field, so
  `JSON.stringify(result)` cannot leak it. A bridge without `startJournal`, `stopJournal` and `captureCheckpoint`
  gives `{ ok: false, error }` to `onCapture`, not a failed run. When the run ends the journal is stopped, but the result
  waits for that at most 2 s.
- A host that drives `createBrowseAgentSession` itself uses `createCheckpointRecorder(browser, { origins? })`
  (`start()`, `capture()` returns the `CheckpointResult`, `stop()`; zod-free, from `agent/session`).
- `createRunCheckpoint(browser, { enabled?, origins?, signal?, startWaitMs?, stopWaitMs? })` is the whole run-end lifecycle in
  one helper (also from `agent/session`; `runBrowseAgent` always uses it): `await cp.begin()` before the run touches the
  browser. It is true only when the journal runs; it is false after `startWaitMs` = 5 s (the start bound is the smaller of
  `startWaitMs` and `timeoutMs`), an abort, a failed or timed-out start, an already aborted signal or a `finish()` that
  came first (the browser is not called) or `enabled: false` (no recorder and no timer exist). At the end
  `await cp.finish({ status, steps }, { beforeStop })` returns `undefined` ONLY for a deliberate skip (disabled, status
  `setup_failed` or `aborted`, `steps` not above 0). Otherwise it returns the capture, or `{ ok: false, error }`; when the journal did not
  start the error is the recorder's own (unsupported browser, failed or timed-out start), or the fixed text
  "the checkpoint journal did not start" after a begin abort. `beforeStop(captured)` runs next (put the host
  callback and the fixture release there: capture, callback, release, stop). The journal is always stopped, and the stop
  wait is `stopWaitMs` = 2 s. A capture already taken is returned even if the signal aborted meanwhile: a host that must not
  keep a checkpoint after an abort checks its signal after `finish()`. Never throws, idempotent.
  `cp.settled` is one promise, readable at any time; it resolves once when the journal's calls (start, the stop of a late
  start, stop) have settled, or at the latest `CHECKPOINT_SETTLE_CAP_MS` (30 s, option `settleCapMs`) after the stop was requested
  when the browser does not answer (best effort). The recorder has `idle()` for the unbounded wait.
- Pen Editor does not use this yet (its browser lives on between `browse_agent` calls).

## MCP server (`/mcp`)

A stdio MCP server that gives a coding agent (Claude Code, Codex, any MCP client) a live
browser on the app under test: look at it, click through it, check results, and save
screenshots and videos as evidence files. Node only; peer: `playwright-core` and a
Chromium (`npx playwright install chromium`). No other dependency: the protocol
(newline-delimited JSON-RPC 2.0: `initialize`, `ping`, `tools/list`, `tools/call`) is
written by hand. Design: `docs/specs/2026-12-13-mcp-server-design.md`.

```json
{
  "mcpServers": {
    "browser": {
      "command": "node",
      "args": ["node_modules/@sideform/browser-agent/dist/mcp/bin.js"],
      "env": { "APP_URL": "http://localhost:5173" }
    }
  }
}
```

With the package installed (`npm i @sideform/browser-agent playwright-core`), the bin is
`npx browser-agent-mcp`. Claude Code: `claude mcp add browser --env APP_URL=http://localhost:5173 -- npx browser-agent-mcp`.
Codex (`~/.codex/config.toml`): `[mcp_servers.browser]` with `command = "npx"`, `args = ["browser-agent-mcp"]`,
`env = { APP_URL = "http://localhost:5173" }`.

Environment:

| Variable | Meaning |
|---|---|
| `APP_URL` | The app under test. `browse_open` without `url` opens it; a `url` that starts with `/` resolves against it. |
| `BROWSER_AGENT_HEADLESS=0` | Show the browser window (default headless). |
| `BROWSER_AGENT_EXECUTABLE_PATH` | A Chromium binary to launch instead of Playwright's own. |

One server process has one browser, one context and one current page. Chromium starts on
the first browser tool call and closes when stdin ends or on SIGTERM/SIGINT. Tool calls
run one at a time. stdout carries only JSON-RPC; logs go to stderr and never print env
values. Tool results never carry the `user:pass@` of a URL (Chromium keeps the credentials
of `APP_URL` in the page URL; the server removes them from every text part).

Tools:

| Tool | Arguments | What it does |
|---|---|---|
| `browse_open` | `url?` | The package's `browse_open` (result with a `snapshot`), plus the `APP_URL` rules above. |
| `browse_snapshot` | none | Interactive elements with indexes and a `snapshotId`. |
| `browse_screenshot` | `annotate?`, `waitFor?` | The JSON (without `imageData`) as text, and the image as MCP image content (JPEG). |
| `browse_act` | `action` or `actions[]`, `index` + `snapshotId` or `target`, `text`, `key`, ... | Click, type, select, press, scroll, upload, viewport, ...; a batch of up to 10. |
| `browse_read` | `maxChars?`, `selector?` | Visible text. |
| `browse_tabs` | `action`, `tabId?`, `url?` | List, switch, close and open tabs. |
| `browse_find_images` | `minWidth?`, `minHeight?`, `limit?` | Images on the page. |
| `browse_assert` | `checks` (1 to 10 `QaCheck`s) | The deterministic checks of `qa_assert` (QA mode): `{ passed, results }`, one result per check. `no_console_errors` / `no_failed_requests` count everything since the browser started. |
| `browse_open_test` | `file`, `line?` or `name?`, `project?`, `cache?`, `timeoutMs?` | Runs ONE Vitest test of the project on this browser and stops where it failed. See "Open a failing test" below. |
| `save_screenshot` | `path` (`.png`), `fullPage?` | Writes a PNG of the current page; `path` is relative to the server's working directory and must stay inside it (no `..`, no absolute path elsewhere, no symlinked folder out, and `path` itself must not be a symlink). Returns the path. |
| `start_recording` | `path` (`.webm`) | Records the current tab in place with `page.screencast` (Playwright 1.59+; in-page state, tab ids and snapshots are kept). Same path rules; `stop_recording` checks again that `path` is not a symlink. |
| `stop_recording` | none | Stops the screencast and writes the video. Only the tab that was current at the start is in the video; if that tab was closed, the video ends there. If the file cannot be written to `path`, the error names the temp file that keeps the video. |

The seven browse tools run through `executeBrowseTool` over
`controllerBridge(new BrowserController(new PlaywrightTarget(context), { cursor: false }))`,
with the descriptions of `browseToolDefinitions`. Their input schemas are the zod schemas,
converted to JSON Schema by a small converter (`zodToJsonSchema`, exported); each call is
validated with the zod schema itself, so `browse_act`'s strict-mode placeholder clean-up
still runs. Invalid arguments, a refused path and a tool `{ error }` come back as a tool
result with `isError: true`; an unknown method or tool is a JSON-RPC error.

In-process (tests, a host with its own streams):

```ts
import { startBrowserAgentMcpServer } from "@sideform/browser-agent/mcp";

const server = startBrowserAgentMcpServer({ input, output, appUrl, cwd, headless: true });
await server.closed; // after `input` ends and the browser is closed
```

### Open a failing test (`browse_open_test`)

The MCP twin of e2e's `open_session {test: "tests/x.e2e.ts:12"}`: the agent names a test, the server runs it in its
own browser, and the browser stays on the screen where the test stopped, so the agent can look at it with
`browse_snapshot` / `browse_screenshot` / `browse_assert`, try things with `browse_act`, fix the code, and call
`browse_open_test` again.

```jsonc
// tools/call browse_open_test
{ "file": "tests/todos.test.ts", "line": 25 }           // any line inside the test (a stack-trace line works)
{ "file": "tests/todos.test.ts:25" }                     // the same
{ "file": "tests/todos.test.ts", "name": "marks a todo as done", "cache": "replay" }
```

Result (text JSON; `isError` only when the run gave no test result):

```jsonc
{
  "status": "failed",                                    // passed | failed | error
  "test": "todos > marks a todo as done",
  "file": "tests/todos.test.ts:17",                      // where the test starts
  "failure": {
    "message": "Error: expected false to be true // Object.is equality",
    "line": 26,                                          // the line of the test file in the error's stack
    "step": { "kind": "act", "instruction": "...", "status": "failed", "source": "replay", "error": "..." } // when an agent step failed
  },
  "steps": [{ "index": 0, "kind": "act", "instruction": "Add a todo named {title}", "status": "passed", "source": "replay", "ms": 109 }],
  "warnings": [],
  "page": { "url": "http://127.0.0.1:5173/", "title": "Todos" },
  "next": "The browser is on the screen where the test stopped. ...",
  "snapshot": { "elements": [ ... ], "snapshotId": "..." } // as browse_snapshot returns it
}
```

How it works:

1. `vitest list --json --includeTaskLocation <file>` (the project's own Vitest, resolved from the server's working
   directory) finds the test: with `line`, the nearest test that starts on or above it; with `name`, an exact full
   name or last segment, else a unique part. Several matches are refused with the list.
2. The server makes a fresh context with one blank page in its browser (Chromium is relaunched once with a DevTools
   port on 127.0.0.1 if it has none; a running recording refuses the call), then runs
   `vitest run <abs file>:<line> --reporter=json --retry=0` in a child process with env `BROWSER_AGENT_OPEN_TEST` = `{ cdpUrl,
   targetId, stepLog }`. The project's config, global setup and fixtures run as in a normal run.
3. The project's page fixture calls `attachToOpenTest()`: it connects to the server's browser over CDP
   (`connectOverCDP`) and returns that page instead of a new one. When the test ends, `detach()` disconnects and the
   page stays as the test left it, in-page state included (typed text, an open menu), not only URL and storage.
4. `createAgentTester` appends each step (start, end, source, error) to the step log. The server reads it and Vitest's
   json report, takes the page back (only now does its controller wrap the page, so during the run the test alone
   answers dialogs), and returns the result above with a fresh snapshot.

The fixture (Vitest), the one change a project makes:

```ts
import { attachToOpenTest, createAgentTester, fileStepCache } from "@sideform/browser-agent/test";

export const test = base.extend<{ page: Page; agent: AgentTester }>({
  page: async ({ browser }, use) => {
    const attached = await attachToOpenTest();          // null in a normal run
    const context = attached?.context ?? (await browser.newContext({ baseURL: appUrl }));
    const page = attached?.page ?? (await context.newPage());
    await page.goto(appUrl);                             // absolute: an attached context has no baseURL
    await use(page);
    if (attached) await attached.detach();               // leave the page open for the MCP server
    else await context.close();
  },
  // agent: createAgentTester({ page, ... }) as before
});
```

- **Cache**: agent steps use the step cache as in any run: `cache` sets `BROWSER_AGENT_CACHE` for the child (`auto`,
  `replay`, `live`), else the server's env decides (default `auto`). `replay` shows exactly what CI sees without a
  model call; `auto` re-runs a step whose replay fails live (the child gets the server's env, so the model keys) and
  re-records the cache file, as a normal run would.
- **App URL and dev server**: the test finds the app the way it always does (its global setup, `APP_URL`); the server
  passes its env through. Start the dev server before you call the tool: a server that the test's global setup starts
  stops when the run ends, and the page left open could not reload.
- **Time**: `timeoutMs` (default 10 min) stops the run (the whole process group); the result then has `status:
  "error"`, a warning, the step that was running, and the tail of Vitest's output.

Limits:

- Vitest only, and the page fixture must call `attachToOpenTest()`. Without it the test runs on its own browser and
  the result warns that the page is blank.
- The attached `context` is the default context Playwright shows over CDP, not the page's real context: it has no
  `baseURL`, and context-wide calls (`addCookies`, `route`, `addInitScript`, `storageState`, `close`) do not reach the
  page. Page calls (`page.route`, `page.goto`, locators, `page.on("dialog")`) work.
- One test per call; only the first test of the run attaches. A popup the page opens stays in the server's context;
  `context.newPage()` on the attached context opens a tab the server does not see.
- Retries are off for the run (`--retry=0`): only one attempt can stop on the session's page.
- The DevTools port listens on 127.0.0.1 from the first `browse_open_test` until the server exits: another local
  process could drive the test browser. The server checks that the endpoint lists its own page before a run.
- Closing the server stops a running test (its whole process group) instead of waiting for it.

## Isomorphism

`src/loop` and `src/policy` use no Node built-ins and no Playwright, so they
run in a browser (a web page can run the loop against `createHttpBackend`, or
even the policy with `createLocalBackend`). The loop never imports the policy at
runtime. Only the adapters (`playwright`, `ai-sdk`) bring in peer dependencies.

## Configuration: old pen-editor env vars to options

| Old (pen-editor-backend) | Option |
|---|---|
| `BROWSE_STEP_POLICY` | `BrowsePolicyOptions.policy` (`"ultrafast"` default, or `"legacy"`) |
| `BROWSE_STEP_VISION=on` | `BrowsePolicyOptions.vision: true` |
| `TYPESAFE_MODEL` | `BrowsePolicyOptions.decisionModel` and `createSystemOneClient({ model })` |
| `TYPESAFE_API_KEY` | `createSystemOneClient({ apiKey })` |
| `STRUCTURED_MODEL` | `BrowsePolicyOptions.models.structured` |
| `BROWSE_CASCADE_MODEL` | `BrowsePolicyOptions.models.cascade` |
| `OPENROUTER_API_KEY` (Luna and Gemini decisions) | `createSystemOneClient({ openRouterApiKey })` |
| loop Zustand permissions store | `RunBrowseTaskOptions.permissions` |
| `localStorage` action cache | `RunBrowseTaskOptions.storage` |

## Develop

```bash
npm run lint   # tsc --noEmit && eslint
npm test       # vitest
npm run build  # tsc -> dist/
```

## Releases

Releases are made by release-please. Use Conventional Commits. Merge the
release PR it opens: this bumps the version, updates `CHANGELOG.md`, and makes
the tag and the GitHub release. Do not write manual `chore: release` commits
or tags.

While the version is 0.x, `feat` and `fix` bump the patch (0.2.x). A breaking
change bumps the minor (0.3.0). Consumers pin an exact git tag. Renovate in
each consumer opens a PR that moves the tag, and automerges a patch bump when
the consumer's CI is green.

npm publish runs after the release from `release.yml` with npm trusted publishing
(OIDC, no token). The trusted publisher on npmjs.com is `dan-rozhkov/browser-agent`,
workflow `release.yml`, with "Allow npm publish" on.

Migration of the three pen-editor repos: [docs/migration-plan.md](docs/migration-plan.md).
