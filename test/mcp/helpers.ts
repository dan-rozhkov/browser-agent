import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { startBrowserAgentMcpServer, type BrowserAgentMcpOptions, type BrowserAgentMcpServer } from "../../src/mcp/index.js";

export interface RpcResponse {
  jsonrpc: "2.0";
  id: string | number | null;
  result?: any;
  error?: { code: number; message: string };
}

/** An in-process client: writes lines to the server's input, reads its output lines. */
export interface TestClient {
  server: BrowserAgentMcpServer;
  /** Sends a request and waits for the response with its id. */
  request(method: string, params?: unknown): Promise<RpcResponse>;
  /** Writes a raw line; resolves with the next response that has no matching request (or id null). */
  raw(line: string): Promise<RpcResponse>;
  notify(method: string, params?: unknown): void;
  call(name: string, args?: unknown): Promise<any>;
  /** All output lines so far. */
  lines: string[];
  end(): Promise<void>;
}

export function startClient(opts: Partial<BrowserAgentMcpOptions> = {}): TestClient {
  const input = new PassThrough();
  const output = new PassThrough();
  const server = startBrowserAgentMcpServer({ input, output, log: () => undefined, ...opts });
  const lines: string[] = [];
  const waiters = new Map<string | number | null, (r: RpcResponse) => void>();
  const orphans: ((r: RpcResponse) => void)[] = [];
  let buf = "";
  output.on("data", (chunk: Buffer) => {
    buf += chunk.toString("utf8");
    let nl: number;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl);
      buf = buf.slice(nl + 1);
      lines.push(line);
      const msg = JSON.parse(line) as RpcResponse;
      const w = waiters.get(msg.id);
      if (w && msg.id !== null) {
        waiters.delete(msg.id);
        w(msg);
      } else orphans.shift()?.(msg);
    }
  });
  let seq = 0;
  const request = (method: string, params?: unknown) =>
    new Promise<RpcResponse>((resolve) => {
      const id = ++seq;
      waiters.set(id, resolve);
      input.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, ...(params !== undefined ? { params } : {}) })}\n`);
    });
  return {
    server,
    lines,
    request,
    raw: (line) =>
      new Promise<RpcResponse>((resolve) => {
        orphans.push(resolve);
        input.write(`${line}\n`);
      }),
    notify: (method, params) => input.write(`${JSON.stringify({ jsonrpc: "2.0", method, ...(params !== undefined ? { params } : {}) })}\n`),
    call: async (name, args) => {
      const r = await request("tools/call", { name, arguments: args ?? {} });
      if (r.error) throw new Error(`rpc error ${r.error.code}: ${r.error.message}`);
      return r.result;
    },
    end: async () => {
      input.end();
      await server.closed;
    },
  };
}

/** The JSON of a tool result's first text part. */
export function textJson(result: any): any {
  return JSON.parse(result.content[0].text);
}

/**
 * A Chromium Playwright can launch: the one playwright-core expects, else any headless shell or
 * Chromium in the browsers folder (another revision works for these tests). Null when none.
 */
export async function findChromium(): Promise<string | null> {
  const { chromium } = await import("playwright-core");
  const expected = chromium.executablePath();
  if (expected && existsSync(expected)) return expected;
  const roots = [process.env.PLAYWRIGHT_BROWSERS_PATH, join(homedir(), "Library/Caches/ms-playwright"), join(homedir(), ".cache/ms-playwright")].filter(
    (r): r is string => !!r && existsSync(r),
  );
  const candidates = [
    ["chromium_headless_shell-", ["chrome-headless-shell-mac-arm64/chrome-headless-shell", "chrome-headless-shell-mac-x64/chrome-headless-shell", "chrome-headless-shell-linux64/chrome-headless-shell", "chrome-linux/headless_shell"]],
    ["chromium-", ["chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing", "chrome-mac/Chromium.app/Contents/MacOS/Chromium", "chrome-linux64/chrome", "chrome-linux/chrome"]],
  ] as const;
  for (const root of roots) {
    const dirs = readdirSync(root).sort().reverse();
    for (const [prefix, rels] of candidates) {
      for (const dir of dirs.filter((d) => d.startsWith(prefix))) {
        for (const rel of rels) {
          const p = join(root, dir, rel);
          if (existsSync(p)) return p;
        }
      }
    }
  }
  return null;
}
