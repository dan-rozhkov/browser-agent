import { mkdtemp, readFile, rm, stat, symlink } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { findChromium, startClient, textJson, type TestClient } from "./helpers.js";

// A real headless Chromium against a tiny local page. Skipped when no Chromium is installed.
const executablePath = await findChromium();

const PAGE = `<!doctype html><html><head><title>Counter</title></head><body>
<h1>Counter</h1>
<p>Count: <output id="count">0</output></p>
<button type="button" id="inc" onclick="document.getElementById('count').textContent = String(Number(document.getElementById('count').textContent) + 1)">Add one</button>
<a href="/about">About</a>
</body></html>`;

describe.skipIf(!executablePath)("MCP server in a real Chromium", () => {
  let http: Server;
  let appUrl: string;
  let cwd: string;
  let client: TestClient;

  beforeAll(async () => {
    http = createServer((req, res) => {
      res.setHeader("content-type", "text/html; charset=utf-8");
      res.end(req.url === "/about" ? "<!doctype html><title>About</title><h1>About us</h1>" : PAGE);
    });
    await new Promise<void>((r) => http.listen(0, "127.0.0.1", r));
    appUrl = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
    cwd = await mkdtemp(join(tmpdir(), "mcp-browser-"));
    client = startClient({ cwd, appUrl, launchOptions: { executablePath: executablePath! } });
    await client.request("initialize", { protocolVersion: "2025-06-18" });
  });

  afterAll(async () => {
    await client?.end();
    await new Promise((r) => http?.close(r));
    if (cwd) await rm(cwd, { recursive: true, force: true });
  });

  it("opens APP_URL without a url and returns a snapshot", async () => {
    const r = await client.call("browse_open", {});
    expect(r.isError).toBeUndefined();
    const out = textJson(r);
    expect(out.title).toBe("Counter");
    expect(out.snapshot.elements.length).toBeGreaterThan(0);
  });

  it("clicks a button by snapshot index and checks the result with browse_assert", async () => {
    const snap = textJson(await client.call("browse_snapshot", {}));
    const button = snap.elements.find((e: any) => JSON.stringify(e).includes("Add one"));
    expect(button).toBeDefined();
    const act = await client.call("browse_act", { action: "click", index: button.index, snapshotId: snap.snapshotId });
    expect(act.isError).toBeUndefined();

    const pass = await client.call("browse_assert", {
      checks: [
        { type: "text", text: "Count: 1" },
        { type: "element", selector: "#inc", state: "visible" },
        { type: "no_console_errors" },
      ],
    });
    expect(pass.isError).toBeUndefined();
    expect(textJson(pass).passed).toBe(true);

    const fail = await client.call("browse_assert", { checks: [{ type: "text", text: "Count: 5" }] });
    const failed = textJson(fail);
    expect(failed.passed).toBe(false);
    expect(failed.results[0].passed).toBe(false);
  });

  it("returns browse_screenshot as an image part plus text", async () => {
    const r = await client.call("browse_screenshot", {});
    expect(r.isError).toBeUndefined();
    expect(r.content[0].type).toBe("text");
    expect(r.content[0].text).not.toContain("base64");
    const image = r.content[1];
    expect(image.type).toBe("image");
    expect(image.mimeType).toMatch(/^image\/(png|jpeg)$/);
    expect(Buffer.from(image.data, "base64").length).toBeGreaterThan(1000);
  });

  it("saves a PNG inside the working directory", async () => {
    const r = await client.call("save_screenshot", { path: "evidence/counter.png", fullPage: true });
    expect(r.isError).toBeUndefined();
    expect(textJson(r).path).toBe(join("evidence", "counter.png"));
    const bytes = await readFile(join(cwd, "evidence", "counter.png"));
    expect(bytes.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
  });

  it("refuses a path through a symlink that leads out of the working directory", async () => {
    const outside = await mkdtemp(join(tmpdir(), "mcp-outside-"));
    try {
      await symlink(outside, join(cwd, "link"));
      const r = await client.call("save_screenshot", { path: "link/x.png" });
      expect(r.isError).toBe(true);
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });

  it("refuses to save a recording through a symlink made at its path after start_recording", async () => {
    const outside = await mkdtemp(join(tmpdir(), "mcp-outside-"));
    try {
      const started = await client.call("start_recording", { path: "evidence/swapped.webm" });
      expect(started.isError).toBeUndefined();
      await symlink(join(outside, "victim.webm"), join(cwd, "evidence", "swapped.webm"));
      const stopped = await client.call("stop_recording", {});
      expect(stopped.isError).toBe(true);
      expect(stopped.content[0].text).toMatch(/symlink/);
      await expect(stat(join(outside, "victim.webm"))).rejects.toThrow();
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });

  it("opens a relative url on APP_URL", async () => {
    const out = textJson(await client.call("browse_open", { url: "/about" }));
    expect(out.url).toBe(`${appUrl}/about`);
    expect(out.title).toBe("About");
  });

  it("records a video and keeps the URL", async () => {
    const started = await client.call("start_recording", { path: "evidence/run.webm" });
    expect(started.isError).toBeUndefined();
    expect(textJson(started).url).toBe(`${appUrl}/about`);
    const again = await client.call("start_recording", { path: "evidence/other.webm" });
    expect(again.isError).toBe(true);
    await client.call("browse_open", { url: "/" });
    const stopped = await client.call("stop_recording", {});
    expect(stopped.isError).toBeUndefined();
    expect(textJson(stopped).url).toBe(`${appUrl}/`);
    expect((await stat(join(cwd, "evidence", "run.webm"))).size).toBeGreaterThan(0);
    // The browser still works after the swap.
    const read = textJson(await client.call("browse_read", {}));
    expect(JSON.stringify(read)).toContain("Counter");
  });
}, 60_000);

describe.skipIf(!executablePath)("MCP server with credentials in APP_URL", () => {
  let http: Server;
  let appUrl: string;
  let cwd: string;
  let client: TestClient;

  beforeAll(async () => {
    http = createServer((_req, res) => {
      res.setHeader("content-type", "text/html; charset=utf-8");
      res.end(PAGE);
    });
    await new Promise<void>((r) => http.listen(0, "127.0.0.1", r));
    appUrl = `http://admin:s3cret@127.0.0.1:${(http.address() as AddressInfo).port}/`;
    cwd = await mkdtemp(join(tmpdir(), "mcp-creds-"));
    client = startClient({ cwd, appUrl, launchOptions: { executablePath: executablePath! } });
    await client.request("initialize", { protocolVersion: "2025-06-18" });
  });

  afterAll(async () => {
    await client?.end();
    await new Promise((r) => http?.close(r));
    if (cwd) await rm(cwd, { recursive: true, force: true });
  });

  it("never echoes the password of APP_URL in a tool result", async () => {
    const open = await client.call("browse_open", {});
    expect(open.isError).toBeUndefined();
    await client.call("browse_open", { url: "/about" });
    await client.call("save_screenshot", { path: "evidence/a.png" });
    await client.call("start_recording", { path: "evidence/a.webm" });
    await client.call("stop_recording", {});
    await client.call("browse_tabs", { action: "list" });
    expect(client.lines.join("\n")).not.toContain("s3cret");
  });
}, 60_000);
