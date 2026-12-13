import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const BIN = fileURLToPath(new URL("../../src/mcp/bin.ts", import.meta.url));

describe("browser-agent-mcp bin", () => {
  it("answers initialize and tools/list on stdio, writes only JSON-RPC to stdout and exits when stdin ends", async () => {
    const child = spawn(process.execPath, ["--import", "tsx", BIN], {
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env, APP_URL: "http://127.0.0.1:9/secret-token-value" },
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d: Buffer) => (stdout += d.toString()));
    child.stderr.on("data", (d: Buffer) => (stderr += d.toString()));
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "0" } } })}\n`);
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" })}\n`);
    const code = await new Promise<number | null>((resolve) => {
      // End stdin once both answers are in.
      const timer = setInterval(() => {
        if (stdout.split("\n").filter(Boolean).length >= 2) {
          clearInterval(timer);
          child.stdin.end();
        }
      }, 20);
      child.on("exit", (c) => {
        clearInterval(timer);
        resolve(c);
      });
    });
    expect(code).toBe(0);
    const lines = stdout.split("\n").filter(Boolean).map((l) => JSON.parse(l));
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatchObject({ id: 1, result: { protocolVersion: "2025-06-18", capabilities: { tools: {} } } });
    expect(lines[1].result.tools.length).toBe(11);
    expect(stdout + stderr).not.toContain("secret-token-value");
  }, 30_000);
});
