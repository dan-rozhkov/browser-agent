// One browser session per MCP server process: a headless Chromium launched on the first
// browser tool call, one context, one controller. A recording swaps the context for one
// with `recordVideo` (cookies, storage and the URL carry over) and back again.
import { lstat, mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Browser, BrowserContext, LaunchOptions, Page } from "playwright-core";
import { BrowserController } from "../controller/index.js";
import { PlaywrightTarget } from "../adapters/playwright.js";
import { controllerBridge } from "../adapters/controllerBridge.js";
import type { BrowserBridge } from "../loop/bridge.js";

export interface BrowserSessionOptions {
  /** Default true. `BROWSER_AGENT_HEADLESS=0` in the bin turns it off. */
  headless?: boolean;
  /** Extra Playwright launch options (an `executablePath`, args). */
  launchOptions?: LaunchOptions;
  log?: (message: string) => void;
}

const VIEWPORT = { width: 1280, height: 720 };

interface Live {
  browser: Browser;
  context: BrowserContext;
  /** The CDP endpoint, when the browser was launched with one (`browse_open_test` needs it). */
  cdpUrl?: string;
  /** The controller over `context`; made on first use (a page handed to a test is not wrapped until the test is done). */
  wrapped?: { target: PlaywrightTarget; bridge: BrowserBridge };
}

/** A page made for a test run in another process: it reaches the page over CDP by target id. */
export interface OpenTestPage {
  cdpUrl: string;
  targetId: string;
  page: Page;
  /** Call when the test process is done: the session's own tools take over the page. */
  release(): void;
}

interface Recording {
  path: string;
  dir: string;
  page: Page;
}

/** `video.saveAs(path)`, refused when `path` has become a symlink since `start_recording` checked it. */
async function saveVideo(video: { saveAs(path: string): Promise<void> }, path: string): Promise<void> {
  if ((await lstat(path).catch(() => null))?.isSymbolicLink()) throw new Error("The recording path is now a symlink; the video was not written.");
  await video.saveAs(path);
}

function isPlaywrightPage(value: unknown): value is Page {
  return !!value && typeof value === "object" && typeof (value as { screenshot?: unknown }).screenshot === "function" && typeof (value as { url?: unknown }).url === "function";
}

/** A free TCP port on 127.0.0.1 (for Chromium's DevTools endpoint). */
function freePort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close(() => (port > 0 ? resolvePort(port) : reject(new Error("no free port"))));
    });
  });
}

/** A URL worth reopening after a context swap (not `about:blank`). */
function reopenable(url: string | undefined): url is string {
  return !!url && /^https?:|^file:|^data:/i.test(url);
}

export class BrowserSession {
  private live: Live | null = null;
  private starting: Promise<Live> | null = null;
  private recording: Recording | null = null;
  private closed = false;

  constructor(private readonly opts: BrowserSessionOptions = {}) {}

  get isRecording(): boolean {
    return this.recording !== null;
  }

  /** The bridge of the live browser; launches it on the first call. */
  async bridge(): Promise<BrowserBridge> {
    return this.wrapped(await this.ensure()).bridge;
  }

  private wrapped(live: Live): { target: PlaywrightTarget; bridge: BrowserBridge } {
    live.wrapped ??= this.wrap(live.context);
    return live.wrapped;
  }

  /** The Playwright page the controller treats as current (the last page of the context as a fallback). */
  async currentPage(): Promise<Page> {
    const live = await this.ensure();
    // `PlaywrightTarget.currentPage()` is a handle that keeps its Playwright page in `page`.
    const handle = this.wrapped(live).target.currentPage() as unknown as { page?: unknown } | null;
    if (handle && isPlaywrightPage(handle.page) && !handle.page.isClosed()) return handle.page;
    const pages = live.context.pages().filter((p) => !p.isClosed());
    return pages[pages.length - 1] ?? (await live.context.newPage());
  }

  private ensure(): Promise<Live> {
    if (this.closed) return Promise.reject(new Error("The browser session is closed."));
    if (this.live) return Promise.resolve(this.live);
    this.starting ??= this.launch().finally(() => {
      this.starting = null;
    });
    return this.starting;
  }

  private async launch(cdp = false): Promise<Live> {
    let chromium: typeof import("playwright-core").chromium;
    try {
      ({ chromium } = await import("playwright-core"));
    } catch {
      throw new Error("playwright-core is not installed. Install it next to @sideform/browser-agent (npm i playwright-core) and a Chromium (npx playwright install chromium).");
    }
    const headless = this.opts.headless !== false;
    this.opts.log?.(`launching Chromium (${headless ? "headless" : "headed"})`);
    const port = cdp ? await freePort() : undefined;
    const launchOptions = { ...this.opts.launchOptions, headless };
    if (port !== undefined) launchOptions.args = [...(launchOptions.args ?? []), `--remote-debugging-port=${port}`];
    const browser = await chromium.launch(launchOptions);
    try {
      const context = await browser.newContext({ viewport: VIEWPORT });
      await context.newPage();
      this.live = { browser, context, ...(port !== undefined ? { cdpUrl: `http://127.0.0.1:${port}` } : {}) };
      return this.live;
    } catch (e) {
      await browser.close().catch(() => undefined);
      throw e;
    }
  }

  private wrap(context: BrowserContext): { target: PlaywrightTarget; bridge: BrowserBridge } {
    const target = new PlaywrightTarget(context);
    // No cursor overlay: the app under test should look as a user sees it.
    const bridge = controllerBridge(new BrowserController(target, { cursor: false }));
    return { target, bridge };
  }

  /**
   * A fresh context with one blank page for a test that runs in another process (`browse_open_test`).
   * The browser is relaunched with a DevTools endpoint on 127.0.0.1 when it has none. The old context
   * is closed. Until `release()`, the page has no controller (its dialog policy would answer the test's
   * dialogs) and a no-op `dialog` listener (else this Playwright would dismiss every dialog first).
   */
  async openTestPage(): Promise<OpenTestPage> {
    if (this.recording) throw new Error("A recording is running. Call stop_recording first.");
    if (this.closed) throw new Error("The browser session is closed.");
    let live = this.live ?? (this.starting ? await this.starting : null);
    if (!live?.cdpUrl) {
      if (live) {
        this.opts.log?.("relaunching Chromium with a DevTools endpoint for browse_open_test");
        this.live = null;
        await live.browser.close().catch(() => undefined);
      }
      this.starting = this.launch(true).finally(() => {
        this.starting = null;
      });
      live = await this.starting;
    }
    const context = await live.browser.newContext({ viewport: VIEWPORT });
    const page = await context.newPage();
    const ignore = () => undefined;
    page.on("dialog", ignore);
    const cdp = await context.newCDPSession(page);
    const { targetInfo } = (await cdp.send("Target.getTargetInfo")) as { targetInfo: { targetId: string } };
    await cdp.detach().catch(() => undefined);
    // The port came from freePort(), which another process could have taken before Chromium bound it:
    // the endpoint must list this page, or the test would attach to someone else's browser.
    const listed = await fetch(`${live.cdpUrl}/json/list`, { signal: AbortSignal.timeout(5000) })
      .then((r) => r.json() as Promise<{ id?: string }[]>)
      .catch(() => []);
    if (!Array.isArray(listed) || !listed.some((t) => t.id === targetInfo.targetId)) {
      await context.close().catch(() => undefined);
      // The next call relaunches with another port.
      delete live.cdpUrl;
      throw new Error("The browser's DevTools endpoint does not answer for this browser (its port may be taken). Try again.");
    }
    const old = live.context;
    this.live = { browser: live.browser, context, cdpUrl: live.cdpUrl! };
    await old.close().catch(() => undefined);
    return { cdpUrl: live.cdpUrl!, targetId: targetInfo.targetId, page, release: () => page.off("dialog", ignore) };
  }

  /**
   * Replaces the context with a new one (with `recordVideo` when `videoDir` is given). Cookies and
   * local storage carry over, and the current page's URL is opened again. Returns the new page.
   */
  private async swapContext(videoDir: string | undefined): Promise<Page> {
    const live = await this.ensure();
    const url = (await this.currentPage()).url();
    const storageState = await live.context.storageState();
    const context = await live.browser.newContext({
      viewport: VIEWPORT,
      storageState,
      ...(videoDir ? { recordVideo: { dir: videoDir, size: VIEWPORT } } : {}),
    });
    const page = await context.newPage();
    const old = live.context;
    this.live = { browser: live.browser, context, ...(live.cdpUrl ? { cdpUrl: live.cdpUrl } : {}), wrapped: this.wrap(context) };
    if (reopenable(url)) await page.goto(url, { waitUntil: "load", timeout: 30_000 }).catch(() => undefined);
    await old.close().catch(() => undefined);
    return page;
  }

  /** Starts a video of the current tab into `path` (absolute, `.webm`). */
  async startRecording(path: string): Promise<{ url: string }> {
    if (this.recording) throw new Error(`A recording is already running (to ${this.recording.path}). Call stop_recording first.`);
    const dir = await mkdtemp(join(tmpdir(), "browser-agent-mcp-video-"));
    try {
      const page = await this.swapContext(dir);
      this.recording = { path, dir, page };
      return { url: page.url() };
    } catch (e) {
      await rm(dir, { recursive: true, force: true }).catch(() => undefined);
      throw e;
    }
  }

  /** Ends the recording, writes the video to its path and goes back to a context without video. */
  async stopRecording(): Promise<{ path: string; url: string }> {
    const rec = this.recording;
    if (!rec) throw new Error("No recording is running. Call start_recording first.");
    this.recording = null;
    const video = rec.page.video();
    try {
      // The swap closes the recording context, which finishes the video file.
      const page = await this.swapContext(undefined);
      if (!video) throw new Error("The browser made no video.");
      await saveVideo(video, rec.path);
      return { path: rec.path, url: page.url() };
    } finally {
      await rm(rec.dir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  /** Closes the browser. A running recording is saved first (best effort). Safe to call twice. */
  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    const live = this.live ?? (this.starting ? await this.starting.catch(() => null) : null);
    this.live = null;
    if (!live) return;
    const rec = this.recording;
    this.recording = null;
    if (rec) {
      const video = rec.page.video();
      await live.context.close().catch(() => undefined);
      if (video) await saveVideo(video, rec.path).catch(() => undefined);
      await rm(rec.dir, { recursive: true, force: true }).catch(() => undefined);
    }
    await live.browser.close().catch(() => undefined);
  }
}
