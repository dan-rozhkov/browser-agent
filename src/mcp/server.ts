// A stdio MCP server, written by hand: newline-delimited JSON-RPC 2.0 over two streams.
// Methods: initialize, ping, tools/list, tools/call; notifications are taken and ignored.
// Tool calls run one at a time, in arrival order (one browser, one page). Nothing but
// JSON-RPC goes to `output`; logs go to `log` (stderr in the bin).
import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";
import type { LaunchOptions } from "playwright-core";
import { BrowserSession } from "./browserSession.js";
import { stopOpenTestRuns } from "./openTest.js";
import { DiagnosticsHistory, callTool, hasTool, listTools, type McpToolContext } from "./tools.js";

/** Protocol versions this server speaks; a client's version from this list is echoed, else the first. */
export const SUPPORTED_PROTOCOL_VERSIONS = ["2025-06-18", "2025-11-25", "2025-03-26", "2024-11-05"] as const;

const SERVER_INFO = { name: "browser-agent", version: "1.0.0" };

const INSTRUCTIONS =
  "A live browser on the app under test. Start with browse_open (no url opens the app; a path like /settings opens on the app). " +
  "Act on the returned snapshot with browse_act by index, look with browse_screenshot, check results with browse_assert, " +
  "and keep evidence with save_screenshot or start_recording/stop_recording (paths are relative to the working directory). " +
  "To fix a failing test, browse_open_test {file: \"tests/x.test.ts\", line: 12} runs it in this browser and stops on the screen where it failed.";

export interface BrowserAgentMcpOptions {
  input: Readable;
  output: Writable;
  /** Where save_screenshot and recordings may write. Default `process.cwd()`. */
  cwd?: string;
  /** Base of relative `browse_open` URLs, and the page `browse_open` opens without a URL. */
  appUrl?: string;
  /** Default true. */
  headless?: boolean;
  launchOptions?: LaunchOptions;
  /** Diagnostics; never written to `output`. */
  log?: (message: string) => void;
}

export interface BrowserAgentMcpServer {
  /** Resolves once the input has ended and the browser is closed. */
  readonly closed: Promise<void>;
  /** Stops reading, waits for the running tool call and closes the browser. */
  close(): Promise<void>;
}

type JsonRpcId = string | number | null;

const PARSE_ERROR = -32700;
const INVALID_REQUEST = -32600;
const METHOD_NOT_FOUND = -32601;
const INVALID_PARAMS = -32602;
const INTERNAL_ERROR = -32603;

class RpcError extends Error {
  constructor(readonly code: number, message: string) {
    super(message);
  }
}

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** Starts the server on `input` / `output`. The browser is launched on the first browser tool call. */
export function startBrowserAgentMcpServer(opts: BrowserAgentMcpOptions): BrowserAgentMcpServer {
  const log = opts.log ?? (() => undefined);
  const session = new BrowserSession({ headless: opts.headless, launchOptions: opts.launchOptions, log });
  const ctx: McpToolContext = {
    session,
    cwd: opts.cwd ?? process.cwd(),
    appUrl: opts.appUrl && opts.appUrl.trim() !== "" ? opts.appUrl.trim() : undefined,
    history: new DiagnosticsHistory(),
  };

  const send = (message: unknown) => {
    if (!opts.output.writable) return;
    opts.output.write(`${JSON.stringify(message)}\n`);
  };
  const reply = (id: JsonRpcId, result: unknown) => send({ jsonrpc: "2.0", id, result });
  const replyError = (id: JsonRpcId, code: number, message: string) => send({ jsonrpc: "2.0", id, error: { code, message } });

  // Tool calls run one after another.
  let queue: Promise<unknown> = Promise.resolve();
  const enqueue = <T>(job: () => Promise<T>): Promise<T> => {
    const run = queue.then(job, job);
    queue = run.catch(() => undefined);
    return run;
  };

  async function answer(method: string, params: Record<string, unknown>): Promise<unknown> {
    switch (method) {
      case "initialize": {
        const asked = params.protocolVersion;
        const protocolVersion =
          typeof asked === "string" && (SUPPORTED_PROTOCOL_VERSIONS as readonly string[]).includes(asked) ? asked : SUPPORTED_PROTOCOL_VERSIONS[0];
        return { protocolVersion, capabilities: { tools: {} }, serverInfo: SERVER_INFO, instructions: INSTRUCTIONS };
      }
      case "ping":
        return {};
      case "tools/list":
        return { tools: listTools() };
      case "tools/call": {
        const name = params.name;
        if (typeof name !== "string" || !hasTool(name)) throw new RpcError(INVALID_PARAMS, `Unknown tool: ${String(name)}`);
        if (params.arguments !== undefined && !isObject(params.arguments)) throw new RpcError(INVALID_PARAMS, "`arguments` must be an object.");
        return enqueue(() => callTool(name, params.arguments ?? {}, ctx));
      }
      default:
        throw new RpcError(METHOD_NOT_FOUND, `Method not found: ${method}`);
    }
  }

  const pending = new Set<Promise<void>>();

  function handleLine(line: string): void {
    if (line.trim() === "") return;
    let message: unknown;
    try {
      message = JSON.parse(line);
    } catch {
      replyError(null, PARSE_ERROR, "Parse error");
      return;
    }
    if (!isObject(message)) {
      replyError(null, INVALID_REQUEST, "Invalid Request: expected a JSON-RPC object (batches are not supported).");
      return;
    }
    const rawId = message.id;
    const hasId = rawId !== undefined;
    const id: JsonRpcId = typeof rawId === "string" || typeof rawId === "number" ? rawId : null;
    if (message.jsonrpc !== "2.0" || typeof message.method !== "string" || (hasId && id === null)) {
      // A response from the client (no method) is not ours to answer.
      if (hasId && message.method === undefined && ("result" in message || "error" in message)) return;
      replyError(id, INVALID_REQUEST, "Invalid Request");
      return;
    }
    if (!hasId) return; // a notification: notifications/initialized, notifications/cancelled, ...
    const params = isObject(message.params) ? message.params : {};
    const method = message.method;
    const job = answer(method, params).then(
      (result) => reply(id, result),
      (e: unknown) => {
        if (e instanceof RpcError) replyError(id, e.code, e.message);
        else {
          log(`${method} failed: ${e instanceof Error ? e.message : String(e)}`);
          replyError(id, INTERNAL_ERROR, "Internal error");
        }
      },
    );
    pending.add(job);
    void job.finally(() => pending.delete(job));
  }

  const lines = createInterface({ input: opts.input, crlfDelay: Infinity });
  lines.on("line", handleLine);

  let closing: Promise<void> | null = null;
  const close = (): Promise<void> => {
    closing ??= (async () => {
      lines.close();
      // A browse_open_test run can take minutes: stop it rather than wait for it.
      stopOpenTestRuns();
      await Promise.allSettled([...pending]);
      await session.close();
      log("closed");
    })();
    return closing;
  };
  const closed = new Promise<void>((resolveClosed) => {
    lines.once("close", () => {
      void close().then(resolveClosed, resolveClosed);
    });
  });

  return { closed, close };
}
