# MCP server

Date: 2026-12-13. Status: approved (autopilot).

## Problem

The software factory gives its coding agents (Claude Code, Codex over ACP) a live browser
on the app under test through the e2e.dev MCP server. In the factory's "browser-agent"
mode that browser should be this package's: the same controller, snapshot and executor
that `runBrowseAgent` uses, so what an agent sees while it works is what the package's
QA runs see. The agents need to look at the app, click through it, check results, and
keep screenshots and videos as evidence files.

## Design

### Entry and bin

- Subpath `@sideform/browser-agent/mcp` (`src/mcp/index.ts`): `startBrowserAgentMcpServer`,
  `BROWSER_AGENT_MCP_TOOL_NAMES`, `listBrowserAgentMcpTools`, `zodToJsonSchema`,
  `SUPPORTED_PROTOCOL_VERSIONS`. Node only.
- Bin `browser-agent-mcp` (`dist/mcp/bin.js`): the server on stdin/stdout. Env `APP_URL`,
  `BROWSER_AGENT_HEADLESS=0`, `BROWSER_AGENT_EXECUTABLE_PATH`. Exits when stdin ends, on
  SIGTERM and SIGINT (at most 10 s for the browser to close).

### Protocol

Hand-written, no new dependency (the house style of the factory's `result-mcp.ts`).
Newline-delimited JSON-RPC 2.0:

- `initialize`: echoes the client's `protocolVersion` when it is one of
  `2025-06-18`, `2025-11-25`, `2025-03-26`, `2024-11-05`, else answers `2025-06-18`;
  `capabilities: { tools: {} }`, `serverInfo`, short `instructions`.
- `ping`, `tools/list`, `tools/call`. Notifications (no `id`) are ignored.
- Errors: parse error -32700, a non-object or batch or a message without `jsonrpc: "2.0"`
  -32600, unknown method -32601, unknown tool or non-object `arguments` -32602, an
  unexpected throw -32603.
- A tool failure is a result with `isError: true`: invalid arguments (the zod issues), a
  refused path, or a tool output with a top-level `error`.
- Tool calls run one at a time in arrival order (one browser, one page). `ping` and `tools/list` are answered at once.
- stdout carries only JSON-RPC. Logs go to stderr and never contain env values or tool
  arguments (typed text may be a secret).
- No tool result carries the `user:pass@` of a URL: Chromium keeps the credentials of
  `APP_URL` in the page URL, so `callTool` removes the userinfo of every URL in each text part.

### Browser

`BrowserSession` (`src/mcp/browserSession.ts`): `playwright-core` is imported dynamically on
the first browser tool call (a missing peer is an `isError` result with the install hint).
One Chromium, one context (viewport 1280x720), one controller
(`new BrowserController(new PlaywrightTarget(context), { cursor: false })`, no cursor
overlay on the app under test) and `controllerBridge` over it.

### Tools

| Tool | Runs |
|---|---|
| `browse_open`, `browse_snapshot`, `browse_screenshot`, `browse_act`, `browse_read`, `browse_tabs`, `browse_find_images` | `executeBrowseTool` with the descriptions and zod schemas of `browseToolDefinitions` |
| `browse_assert` | `executeQaAssert` (the `qa_assert` executor) with `qaAssertDefinition`'s schema |
| `save_screenshot` | `page.screenshot({ type: "png", fullPage })` of the current page |
| `start_recording`, `stop_recording` | `page.screencast` on the current page |

- `browse_open`: its schema makes `url` optional. A `url` starting with `/` (not `//`)
  resolves against `APP_URL`; no `url` opens `APP_URL`. Without `APP_URL` both are refused.
- `browse_screenshot`: the text part is the JSON without `imageData`; the image goes as MCP
  image content (`data` base64, `mimeType` from the data URL; the controller gives JPEG).
- `browse_assert`: `no_console_errors` and `no_failed_requests` look at what every tool
  output of the session drained (a `DiagnosticsHistory`), not only the last call.
- Output paths (`save_screenshot`, `start_recording`): resolved against the server's
  working directory, refused when outside it (`..`, an absolute path elsewhere, or a
  symlinked directory that leads out, checked with `realpath` after the parent directory is
  made), and refused when the path itself is a symlink (`lstat`; checked again before
  `stop_recording` saves the video). The extension must be `.png` / `.webm`. The result
  carries the path relative to the working directory.
- Recording: `start_recording` calls `page.screencast.start({ path, size })` on the current
  page (Playwright 1.59+; with an older playwright-core it fails with a clear error, the peer
  range stays ^1.55). The page is not touched, so sessionStorage, window state, typed text,
  open dialogs, tab ids and controller snapshots all survive. The screencast writes into a
  private temp directory; `stop_recording` stops it and copies the file to the requested path
  (symlink check right before the copy). Only the tab that was current at the start is in the
  video. If that tab is closed before `stop_recording`, `screencast.stop()` fails, but
  Playwright still finishes its own file in the browser's `artifactsDir` (a temp directory the
  session makes); the session waits until that file stops growing and saves it, so the video
  ends at the close. When the copy to the requested path fails (folder removed, symlink), the
  temp file is kept and the error names it. Closing the server during a recording stops the
  screencast (5 s limit) and saves the video (best effort).

### Input schemas

zod 3.25 has no JSON Schema export for zod 3 schemas (`toJSONSchema` is zod 4 only), and
`ai`'s `asSchema` is a dev dependency here. `src/mcp/jsonSchema.ts` converts the kinds
the schemas use: object, string, number (int, min, max, exclusive bounds), boolean, enum,
literal, array (min, max), optional, default, nullable, union, discriminated union, and
effects (`preprocess`, `superRefine`: the inner schema). What JSON Schema cannot say
(browse_act's "exactly one of `action` or `actions`", placeholder clean-up) is enforced by
validating each call with the zod schema; the parsed (normalized) value goes to the tool.

## Tests

`test/mcp/`: the protocol in-process over `PassThrough` streams (no browser), the JSON Schema
converter, the bin spawned with `tsx` (initialize and tools/list on stdio, exit on stdin end,
no env value printed), and a real headless Chromium against a local HTTP page (open via
`APP_URL`, snapshot, click by index, `browse_assert` pass and fail, image content,
`save_screenshot` PNG, symlink escape refused, relative URL, recording). The browser suite
looks for Playwright's expected Chromium, then any installed headless shell or Chromium
revision, and is skipped when there is none.

## Left out

- MCP resources, prompts, progress and cancellation (`notifications/cancelled` is ignored).
- `browse_act` `element` targeting (needs a host locator model) and app launch.
- Known secret values (`addSecretValues`): the server has no source of secrets yet.
