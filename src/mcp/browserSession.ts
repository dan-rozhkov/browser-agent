// One browser session per MCP server process: a headless Chromium launched on the first
// browser tool call, one context, one controller. A recording uses `page.screencast` (Playwright
// 1.59+) on the current page, so the page, its state and the controller stay as they are.
import { copyFile, lstat, mkdtemp, readdir, rm, stat } from "node:fs/promises";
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
  /** Where Playwright writes its own files. A video is finished here even when its tab closes. */
  artifactsDir: string;
  /** Removes `artifactsDir` when the session made it. */
  removeArtifacts: () => Promise<void>;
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
  /** Where the user asked for the video. */
  path: string;
  /** Private temp directory; the screencast writes `file` in it, never to `path`. */
  dir: string;
  file: string;
  page: Page;
  /** Playwright's files from before the recording, to tell the new video from them. */
  artifactsBefore: Set<string>;
}

/** Copies the finished video to `path`, refused when `path` has become a symlink since `start_recording` checked it. */
async function saveVideo(file: string, path: string): Promise<void> {
  if ((await lstat(path).catch(() => null))?.isSymbolicLink()) throw new Error("The recording path is now a symlink; the video was not written.");
  await copyFile(file, path);
}

/** Ends a screencast; gives up after `ms` so a stuck browser cannot hold `close()` forever. */
async function stopScreencast(page: Page, ms: number): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("The screencast did not stop in time.")), ms);
  });
  try {
    await Promise.race([page.screencast.stop(), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

async function webmFiles(dir: string): Promise<string[]> {
  return (await readdir(dir).catch(() => [])).filter((f) => f.endsWith(".webm"));
}

/**
 * The video of a recording whose tab was closed. `screencast.stop()` fails then, but Playwright still
 * finishes its own file. It gives no event for that, so this waits until the size stops changing.
 */
async function videoOfClosedTab(rec: Recording, artifactsDir: string): Promise<string | undefined> {
  const name = (await webmFiles(artifactsDir)).find((f) => !rec.artifactsBefore.has(f));
  if (!name) return undefined;
  const file = join(artifactsDir, name);
  let last = 0;
  for (let i = 0; i < 20; i++) {
    const size = (await stat(file).catch(() => null))?.size ?? 0;
    if (size > 0 && size === last) return file;
    last = size;
    await new Promise((r) => setTimeout(r, 250));
  }
  return undefined;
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
    const ownArtifacts = this.opts.launchOptions?.artifactsDir ? undefined : await mkdtemp(join(tmpdir(), "browser-agent-mcp-artifacts-"));
    const artifactsDir = this.opts.launchOptions?.artifactsDir ?? ownArtifacts!;
    const removeArtifacts = async () => {
      if (ownArtifacts) await rm(ownArtifacts, { recursive: true, force: true }).catch(() => undefined);
    };
    const launchOptions = { ...this.opts.launchOptions, headless, artifactsDir };
    if (port !== undefined) launchOptions.args = [...(launchOptions.args ?? []), `--remote-debugging-port=${port}`];
    const browser = await chromium.launch(launchOptions).catch(async (e) => {
      await removeArtifacts();
      throw e;
    });
    // Playwright does not clean a directory it was given.
    browser.once("disconnected", () => void removeArtifacts());
    try {
      const context = await browser.newContext({ viewport: VIEWPORT });
      await context.newPage();
      this.live = { browser, context, artifactsDir, removeArtifacts, ...(port !== undefined ? { cdpUrl: `http://127.0.0.1:${port}` } : {}) };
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
    this.live = { browser: live.browser, context, artifactsDir: live.artifactsDir, removeArtifacts: live.removeArtifacts, cdpUrl: live.cdpUrl! };
    await old.close().catch(() => undefined);
    return { cdpUrl: live.cdpUrl!, targetId: targetInfo.targetId, page, release: () => page.off("dialog", ignore) };
  }

  /** Starts a video of the current tab into `path` (absolute, `.webm`). The page is not touched. */
  async startRecording(path: string): Promise<{ url: string }> {
    if (this.recording) throw new Error(`A recording is already running (to ${this.recording.path}). Call stop_recording first.`);
    const page = await this.currentPage();
    // The peer range is ^1.55; only recording needs the newer API.
    if (typeof page.screencast?.start !== "function") {
      throw new Error("Recording needs playwright-core 1.59 or newer (page.screencast). Upgrade playwright-core next to @sideform/browser-agent.");
    }
    const dir = await mkdtemp(join(tmpdir(), "browser-agent-mcp-video-"));
    const file = join(dir, "recording.webm");
    const artifactsBefore = new Set(this.live ? await webmFiles(this.live.artifactsDir) : []);
    try {
      await page.screencast.start({ path: file, size: VIEWPORT });
    } catch (e) {
      // It may have started before it failed.
      await page.screencast.stop().catch(() => undefined);
      await rm(dir, { recursive: true, force: true }).catch(() => undefined);
      throw e;
    }
    this.recording = { path, dir, file, page, artifactsBefore };
    return { url: page.url() };
  }

  /** Ends the recording and writes the video to its path. The session is free to record again, also after an error. */
  async stopRecording(): Promise<{ path: string; url: string }> {
    const rec = this.recording;
    if (!rec) throw new Error("No recording is running. Call start_recording first.");
    // Clear first: a failed stop must not leave the session stuck in recording state.
    this.recording = null;
    await this.finishRecording(rec, this.live?.artifactsDir, 10_000);
    return { path: rec.path, url: (await this.currentPage()).url() };
  }

  /** Stops the screencast and copies the video to its path. A video that cannot be copied stays in the temp directory. */
  private async finishRecording(rec: Recording, artifactsDir: string | undefined, stopMs: number): Promise<void> {
    let file: string | undefined = rec.file;
    try {
      await stopScreencast(rec.page, stopMs);
    } catch (e) {
      file = rec.page.isClosed() && artifactsDir ? await videoOfClosedTab(rec, artifactsDir) : undefined;
      if (!file) {
        await rm(rec.dir, { recursive: true, force: true }).catch(() => undefined);
        throw rec.page.isClosed() ? new Error("The recorded tab was closed and its video could not be recovered. Call start_recording again.") : e;
      }
      // Out of the artifacts directory, which goes away with the browser.
      await copyFile(file, rec.file);
    }
    try {
      await saveVideo(rec.file, rec.path);
    } catch (e) {
      // For example the target folder was removed meanwhile: do not lose the only copy.
      throw new Error(`${(e as Error).message} The video is kept at ${rec.file}`);
    }
    await rm(rec.dir, { recursive: true, force: true }).catch(() => undefined);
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
      // Stop while the browser is still up, or the video file is never finished.
      await this.finishRecording(rec, live.artifactsDir, 5000).catch((e: Error) => this.opts.log?.(`recording: ${e.message}`));
    }
    await live.browser.close().catch(() => undefined);
    // Awaited here too: the process may exit right after close().
    await live.removeArtifacts();
  }
}
