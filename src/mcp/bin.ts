#!/usr/bin/env node
// `browser-agent-mcp`: the MCP server on stdin/stdout. Env: APP_URL (base of relative URLs),
// BROWSER_AGENT_HEADLESS=0 (show the browser), BROWSER_AGENT_EXECUTABLE_PATH (a Chromium binary).
// Logs go to stderr only; env values are never printed.
import { startBrowserAgentMcpServer } from "./server.js";

const log = (message: string) => process.stderr.write(`[browser-agent-mcp] ${message}\n`);
const executablePath = process.env.BROWSER_AGENT_EXECUTABLE_PATH?.trim();

const server = startBrowserAgentMcpServer({
  input: process.stdin,
  output: process.stdout,
  appUrl: process.env.APP_URL,
  headless: process.env.BROWSER_AGENT_HEADLESS !== "0",
  launchOptions: executablePath ? { executablePath } : undefined,
  log,
});

let exiting = false;
const shutdown = (code: number) => {
  if (exiting) return;
  exiting = true;
  // Do not hang on a browser that will not close.
  setTimeout(() => process.exit(code), 10_000).unref();
  void server.close().finally(() => process.exit(code));
};

void server.closed.then(() => shutdown(0));
process.on("SIGTERM", () => shutdown(0));
process.on("SIGINT", () => shutdown(0));
process.stdout.on("error", () => shutdown(0)); // the client went away (EPIPE)
