import { mkdtemp, readFile, rm, stat, symlink } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { BrowserSession } from "../../src/mcp/browserSession.js";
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
      const kept = /The video is kept at (\S+\.webm)/.exec(stopped.content[0].text)![1]!;
      await rm(join(kept, ".."), { recursive: true });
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
    // The browser still works after the recording.
    const read = textJson(await client.call("browse_read", {}));
    expect(JSON.stringify(read)).toContain("Counter");
  });
}, 60_000);

const STATE_PAGE = `<!doctype html><title>State</title><h1>State</h1>
<input id="name" aria-label="Name"><output id="out"></output>
<button type="button" id="set" onclick="sessionStorage.setItem('k','v1'); window.marker='m1'">Set state</button>
<button type="button" id="show" onclick="document.getElementById('out').textContent = ['ss=' + sessionStorage.getItem('k'), 'win=' + window.marker, 'typed=' + document.getElementById('name').value].join(' ')">Show state</button>`;

const EBML_MAGIC = "1a45dfa3";

describe.skipIf(!executablePath)("recording keeps the page as it is", () => {
  let http: Server;
  let other: Server;
  let appUrl: string;
  let otherUrl: string;
  let cwd: string;
  let client: TestClient;

  const serve = (body: string) =>
    createServer((_req, res) => {
      res.setHeader("content-type", "text/html; charset=utf-8");
      res.end(body);
    });
  const listen = async (server: Server) => {
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  };
  const magic = async (rel: string) => (await readFile(join(cwd, rel))).subarray(0, 4).toString("hex");
  const stateIs = async (expected: string) =>
    textJson(await client.call("browse_assert", { checks: [{ type: "text", text: expected }] })).passed === true;

  beforeAll(async () => {
    http = serve(STATE_PAGE);
    other = serve("<!doctype html><title>Other</title><h1>Other origin</h1>");
    appUrl = await listen(http);
    otherUrl = await listen(other);
    cwd = await mkdtemp(join(tmpdir(), "mcp-rec-"));
    client = startClient({ cwd, appUrl, launchOptions: { executablePath: executablePath! } });
    await client.request("initialize", { protocolVersion: "2025-06-18" });
  });

  afterAll(async () => {
    await client?.end();
    await new Promise((r) => http?.close(r));
    await new Promise((r) => other?.close(r));
    if (cwd) await rm(cwd, { recursive: true, force: true });
  });

  it("keeps sessionStorage, window state, typed text and snapshot indexes through start and stop", async () => {
    await client.call("browse_open", {});
    let snap = textJson(await client.call("browse_snapshot", {}));
    const byLabel = (label: string) => snap.elements.find((e: any) => JSON.stringify(e).includes(label));
    await client.call("browse_act", { action: "click", index: byLabel("Set state").index, snapshotId: snap.snapshotId });
    snap = textJson(await client.call("browse_snapshot", {}));
    await client.call("browse_act", { action: "type", index: byLabel("Name").index, snapshotId: snap.snapshotId, text: "hello" });
    // One snapshot is taken BEFORE the recording and used AFTER it.
    snap = textJson(await client.call("browse_snapshot", {}));
    const before = await client.call("browse_tabs", { action: "list" });
    const showIndex = byLabel("Show state").index;

    const started = await client.call("start_recording", { path: "evidence/keep.webm" });
    expect(started.isError).toBeUndefined();
    expect(textJson(started).url).toBe(`${appUrl}/`);
    const act = await client.call("browse_act", { action: "click", index: showIndex, snapshotId: snap.snapshotId });
    expect(act.isError).toBeUndefined();
    expect(await stateIs("ss=v1 win=m1 typed=hello")).toBe(true);

    const stopped = await client.call("stop_recording", {});
    expect(stopped.isError).toBeUndefined();
    expect(textJson(stopped).url).toBe(`${appUrl}/`);
    expect(await stateIs("ss=v1 win=m1 typed=hello")).toBe(true);
    // Still true after a fresh click on the page, and the typed text is still in the input.
    snap = textJson(await client.call("browse_snapshot", {}));
    await client.call("browse_act", { action: "click", index: byLabel("Show state").index, snapshotId: snap.snapshotId });
    expect(await stateIs("typed=hello")).toBe(true);
    expect(await client.call("browse_tabs", { action: "list" })).toEqual(before);
    expect(await magic("evidence/keep.webm")).toBe(EBML_MAGIC);
    expect((await stat(join(cwd, "evidence", "keep.webm"))).size).toBeGreaterThan(0);
  });

  it("gives a non-empty file when stop follows start at once, and records a second time", async () => {
    for (const name of ["quick1", "quick2"]) {
      expect((await client.call("start_recording", { path: `evidence/${name}.webm` })).isError).toBeUndefined();
      expect((await client.call("stop_recording", {})).isError).toBeUndefined();
      expect((await stat(join(cwd, "evidence", `${name}.webm`))).size).toBeGreaterThan(0);
      expect(await magic(`evidence/${name}.webm`)).toBe(EBML_MAGIC);
    }
  });

  it("records through a navigation to another origin", async () => {
    await client.call("start_recording", { path: "evidence/nav.webm" });
    await client.call("browse_open", { url: otherUrl });
    await client.call("browse_open", { url: appUrl });
    const stopped = await client.call("stop_recording", {});
    expect(stopped.isError).toBeUndefined();
    expect(textJson(stopped).url).toBe(`${appUrl}/`);
    expect(await magic("evidence/nav.webm")).toBe(EBML_MAGIC);
  });

  it("saves the video up to the close when the recorded tab was closed, and the session records again", async () => {
    await client.call("start_recording", { path: "evidence/closed.webm" });
    const first = textJson(await client.call("browse_tabs", { action: "list" })).current;
    const tab = await client.call("browse_tabs", { action: "new" });
    expect(tab.isError).toBeUndefined();
    const closed = await client.call("browse_tabs", { action: "close", tabId: first });
    expect(closed.isError).toBeUndefined();
    const stopped = await client.call("stop_recording", {});
    expect(stopped.isError).toBeUndefined();
    expect(await magic("evidence/closed.webm")).toBe(EBML_MAGIC);
    const again = await client.call("start_recording", { path: "evidence/after-closed.webm" });
    expect(again.isError).toBeUndefined();
    expect((await client.call("stop_recording", {})).isError).toBeUndefined();
    expect(await magic("evidence/after-closed.webm")).toBe(EBML_MAGIC);
  });

  it("keeps the video in the temp file when the target folder was removed during the recording", async () => {
    await client.call("start_recording", { path: "gone/run.webm" });
    await rm(join(cwd, "gone"), { recursive: true });
    const stopped = await client.call("stop_recording", {});
    expect(stopped.isError).toBe(true);
    const kept = /The video is kept at (\S+\.webm)/.exec(stopped.content[0].text)![1]!;
    expect((await readFile(kept)).subarray(0, 4).toString("hex")).toBe(EBML_MAGIC);
    await rm(join(kept, ".."), { recursive: true });
  });

  it("keeps browse_open_test refused during a recording", async () => {
    await client.call("start_recording", { path: "evidence/refuse.webm" });
    const r = await client.call("browse_open_test", { file: "x.test.ts", name: "x" });
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toMatch(/recording is running/);
    await client.call("stop_recording", {});
  });
}, 90_000);

describe.skipIf(!executablePath)("closing the session during a recording", () => {
  it("saves the video, in bounded time", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "mcp-close-"));
    const session = new BrowserSession({ launchOptions: { executablePath: executablePath! } });
    try {
      const page = await session.currentPage();
      await page.setContent("<h1>Closing</h1>");
      const path = join(cwd, "closing.webm");
      await session.startRecording(path);
      const t0 = Date.now();
      await session.close();
      expect(Date.now() - t0).toBeLessThan(15_000);
      expect(session.isRecording).toBe(false);
      expect((await readFile(path)).subarray(0, 4).toString("hex")).toBe(EBML_MAGIC);
    } finally {
      await session.close();
      await rm(cwd, { recursive: true, force: true });
    }
  }, 30_000);
});

describe("start_recording without page.screencast", () => {
  it("fails with a clear error naming playwright-core 1.59", async () => {
    const session = new BrowserSession();
    vi.spyOn(session, "currentPage").mockResolvedValue({ url: () => "about:blank" } as never);
    await expect(session.startRecording("/tmp/never.webm")).rejects.toThrow(/playwright-core 1\.59/);
    expect(session.isRecording).toBe(false);
  });

  it("leaves no recording and no temp directory when screencast.start throws", async () => {
    const session = new BrowserSession();
    const stop = vi.fn().mockResolvedValue(undefined);
    let dir = "";
    const page = {
      url: () => "about:blank",
      screencast: {
        start: vi.fn(async (o: { path: string }) => {
          dir = join(o.path, "..");
          throw new Error("boom");
        }),
        stop,
      },
    };
    vi.spyOn(session, "currentPage").mockResolvedValue(page as never);
    await expect(session.startRecording("/tmp/never.webm")).rejects.toThrow("boom");
    expect(session.isRecording).toBe(false);
    expect(stop).toHaveBeenCalled();
    await expect(stat(dir)).rejects.toThrow();
  });

  it("does not stay in recording state after a failed stop", async () => {
    const session = new BrowserSession();
    const page = {
      url: () => "about:blank",
      isClosed: () => false,
      screencast: { start: vi.fn().mockResolvedValue(undefined), stop: vi.fn().mockRejectedValue(new Error("encoder failed")) },
    };
    vi.spyOn(session, "currentPage").mockResolvedValue(page as never);
    await session.startRecording("/tmp/never.webm");
    expect(session.isRecording).toBe(true);
    await expect(session.stopRecording()).rejects.toThrow("encoder failed");
    expect(session.isRecording).toBe(false);
  });
});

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
