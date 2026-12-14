import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { BROWSER_AGENT_MCP_TOOL_NAMES } from "../../src/mcp/index.js";
import { startClient, textJson, type TestClient } from "./helpers.js";

// No browser here: every call below is answered before a browser would launch.
let client: TestClient | undefined;
afterEach(async () => {
  await client?.end();
  client = undefined;
});

describe("MCP protocol", () => {
  it("answers initialize with the asked protocol version, server info and the tools capability", async () => {
    client = startClient();
    const r = await client.request("initialize", { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "t", version: "0" } });
    expect(r.result.protocolVersion).toBe("2025-03-26");
    expect(r.result.serverInfo.name).toBe("browser-agent");
    expect(r.result.capabilities).toEqual({ tools: {} });
    const other = await client.request("initialize", { protocolVersion: "1999-01-01" });
    expect(other.result.protocolVersion).toBe("2025-06-18");
  });

  it("ignores notifications and answers ping", async () => {
    client = startClient();
    client.notify("notifications/initialized");
    const r = await client.request("ping");
    expect(r.result).toEqual({});
    expect(client.lines).toHaveLength(1);
  });

  it("lists the tools with object input schemas", async () => {
    client = startClient();
    const r = await client.request("tools/list");
    const tools = r.result.tools as { name: string; description: string; inputSchema: any }[];
    expect(tools.map((t) => t.name)).toEqual([
      "browse_open",
      "browse_snapshot",
      "browse_screenshot",
      "browse_act",
      "browse_read",
      "browse_tabs",
      "browse_find_images",
      "browse_assert",
      "browse_open_test",
      "save_screenshot",
      "start_recording",
      "stop_recording",
    ]);
    expect(BROWSER_AGENT_MCP_TOOL_NAMES).toEqual(tools.map((t) => t.name));
    for (const t of tools) {
      expect(t.description.length).toBeGreaterThan(20);
      expect(t.inputSchema.type).toBe("object");
      expect(typeof t.inputSchema.properties).toBe("object");
    }
    const act = tools.find((t) => t.name === "browse_act")!.inputSchema;
    expect(act.properties.action.enum).toContain("click");
    expect(act.properties.actions.items.required).toEqual(["action"]);
    expect(act.required).toBeUndefined();
    const assert = tools.find((t) => t.name === "browse_assert")!.inputSchema;
    expect(assert.required).toEqual(["checks"]);
    expect(assert.properties.checks.maxItems).toBe(10);
    expect(assert.properties.checks.items.anyOf.map((s: any) => s.properties.type.const)).toEqual([
      "text",
      "element",
      "value",
      "count",
      "url",
      "no_console_errors",
      "no_failed_requests",
    ]);
    const shot = tools.find((t) => t.name === "save_screenshot")!.inputSchema;
    expect(shot.required).toEqual(["path"]);
    expect(tools.find((t) => t.name === "browse_open")!.inputSchema.required).toBeUndefined();
  });

  it("answers bad JSON-RPC with JSON-RPC errors", async () => {
    client = startClient();
    expect((await client.raw("{not json")).error?.code).toBe(-32700);
    expect((await client.raw("[1,2]")).error?.code).toBe(-32600);
    const noVersion = await client.raw(JSON.stringify({ id: 7, method: "ping" }));
    expect(noVersion).toMatchObject({ id: 7, error: { code: -32600 } });
    expect((await client.request("resources/list")).error?.code).toBe(-32601);
    expect((await client.request("tools/call", { name: "nope", arguments: {} })).error?.code).toBe(-32602);
    expect((await client.request("tools/call", { name: "browse_snapshot", arguments: [1] })).error?.code).toBe(-32602);
    // Still alive.
    expect((await client.request("ping")).result).toEqual({});
  });

  it("reports invalid tool arguments as an isError result", async () => {
    client = startClient();
    const r = await client.call("browse_act", { action: "fly" });
    expect(r.isError).toBe(true);
    expect(textJson(r).error).toMatch(/browse_act: invalid arguments/);
    const assert = await client.call("browse_assert", { checks: [] });
    expect(assert.isError).toBe(true);
  });

  it("refuses browse_open without a url when APP_URL is not set, and a relative url", async () => {
    client = startClient({ appUrl: undefined });
    const r = await client.call("browse_open", {});
    expect(r.isError).toBe(true);
    expect(textJson(r).error).toMatch(/APP_URL is not set/);
    const rel = await client.call("browse_open", { url: "/x" });
    expect(rel.isError).toBe(true);
  });

  it("refuses output paths outside the working directory", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "mcp-cwd-"));
    try {
      client = startClient({ cwd });
      for (const path of ["../escape.png", "/etc/escape.png", "a/../../escape.png"]) {
        const r = await client.call("save_screenshot", { path });
        expect(r.isError).toBe(true);
        expect(textJson(r).error).toMatch(/inside the server's working directory/);
      }
      const ext = await client.call("save_screenshot", { path: "shot.jpg" });
      expect(textJson(ext).error).toMatch(/\.png/);
      const video = await client.call("start_recording", { path: "../v.webm" });
      expect(video.isError).toBe(true);
      const stop = await client.call("stop_recording", {});
      expect(textJson(stop).error).toMatch(/no recording/);
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  });
});
