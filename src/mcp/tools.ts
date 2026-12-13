// The tools of the MCP server: the seven browse tools (run by the package's one executor,
// `executeBrowseTool`), `browse_assert` (the QA checks of `qa_assert`), `save_screenshot`
// and `start_recording` / `stop_recording`.
import { lstat, mkdir, realpath } from "node:fs/promises";
import { dirname, extname, isAbsolute, relative, resolve, sep } from "node:path";
import { z, type ZodTypeAny } from "zod";
import { browseToolDefinitions } from "../agent/tools.js";
import { BROWSE_AGENT_TOOL_NAMES } from "../agent/toolNames.js";
import { executeBrowseTool, parseResultObject } from "../agent/execute.js";
import { qaAssertDefinition } from "../agent/qa.js";
import { executeQaAssert } from "../agent/qaChecks.js";
import { zodToJsonSchema, type JsonSchema } from "./jsonSchema.js";
import type { BrowserSession } from "./browserSession.js";

export type McpContent = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };

export interface McpToolResult {
  content: McpContent[];
  isError?: boolean;
}

export interface McpToolContext {
  session: BrowserSession;
  /** Files are written only inside this directory. */
  cwd: string;
  /** `APP_URL`: the base of relative `browse_open` URLs. */
  appUrl?: string;
  /** Console errors and failed requests seen so far (for `no_console_errors` / `no_failed_requests`). */
  history: DiagnosticsHistory;
}

interface McpTool {
  name: string;
  description: string;
  schema: ZodTypeAny;
  run(args: Record<string, unknown>, ctx: McpToolContext): Promise<McpToolResult>;
}

/** What the checks `no_console_errors` and `no_failed_requests` look back on: everything the tools drained. */
export class DiagnosticsHistory {
  private console = new Set<string>();
  private requests = new Set<string>();
  seenConsoleErrors(): readonly string[] {
    return [...this.console];
  }
  seenFailedRequests(): readonly string[] {
    return [...this.requests];
  }
  /** Takes the drained lists of one tool output. */
  harvest(output: Record<string, unknown>): void {
    for (const [key, set] of [["consoleErrors", this.console], ["failedRequests", this.requests]] as const) {
      const list = output[key];
      if (Array.isArray(list)) for (const v of list) if (typeof v === "string") set.add(v);
    }
  }
  addChecks(): void {
    // The MCP server keeps no check records: the caller sees each result.
  }
}

const text = (value: string): McpContent => ({ type: "text", text: value });

/**
 * Removes `user:pass@` from every URL in `value`. Chromium keeps the userinfo of `APP_URL` in the page URL,
 * so without this each `url` in a result (browse_open, browse_tabs, save_screenshot, ...) would echo it.
 */
export function stripUrlUserinfo(value: string): string {
  return value.replace(/\b([a-z][a-z0-9+.-]*:\/\/)[^/?#@\s"'<>`\\]*@/gi, "$1");
}

/** The result with the userinfo of every URL in its text parts removed. */
function withoutUserinfo(result: McpToolResult): McpToolResult {
  return { ...result, content: result.content.map((c) => (c.type === "text" ? { ...c, text: stripUrlUserinfo(c.text) } : c)) };
}

/** A tool output string (JSON) as an MCP result; an output with a top-level `error` is an error result. */
function fromOutput(output: string, ctx: McpToolContext): McpToolResult {
  const parsed = parseResultObject(output);
  ctx.history.harvest(parsed);
  return { content: [text(output)], ...(typeof parsed.error === "string" ? { isError: true } : {}) };
}

function failure(message: string): McpToolResult {
  return { content: [text(JSON.stringify({ error: message }))], isError: true };
}

/** `browse_open`'s URL: a path starting with `/` resolves against `APP_URL`; no URL opens `APP_URL`. */
function resolveOpenUrl(url: unknown, appUrl: string | undefined): { url: string } | { error: string } {
  const given = typeof url === "string" ? url.trim() : "";
  if (given === "") {
    return appUrl ? { url: appUrl } : { error: "browse_open: give a `url`. There is no app URL (APP_URL is not set) to open by default." };
  }
  if (given.startsWith("/") && !given.startsWith("//")) {
    if (!appUrl) return { error: "browse_open: a relative `url` needs APP_URL, which is not set. Give a full URL." };
    try {
      return { url: new URL(given, appUrl).toString() };
    } catch {
      return { error: "browse_open: APP_URL is not a valid URL, so the relative `url` cannot be resolved." };
    }
  }
  return { url: given };
}

/**
 * Resolves `path` against `cwd` and refuses a path outside it (`..`, an absolute path elsewhere,
 * or a symlinked directory that leads out) and a path that is itself a symlink (it could point
 * anywhere). Creates the parent directory.
 */
export async function resolveOutputPath(path: string, cwd: string, ext: string): Promise<string> {
  if (path.trim() === "") throw new Error("`path` is empty.");
  if (extname(path).toLowerCase() !== ext) throw new Error(`\`path\` must end with ${ext}.`);
  const root = await realpath(cwd);
  const inside = (p: string) => {
    const rel = relative(root, p);
    return rel !== "" && !rel.startsWith(`..${sep}`) && rel !== ".." && !isAbsolute(rel);
  };
  const abs = resolve(root, path);
  if (!inside(abs)) throw new Error("`path` must be inside the server's working directory.");
  await mkdir(dirname(abs), { recursive: true });
  // A symlink in the directory part could lead out of the working directory.
  const real = resolve(await realpath(dirname(abs)), abs.slice(dirname(abs).length + 1));
  if (!inside(real)) throw new Error("`path` must be inside the server's working directory.");
  await refuseSymlink(real);
  return real;
}

/** Throws when `path` is a symlink (dangling or not): writing through it could leave the working directory. */
export async function refuseSymlink(path: string): Promise<void> {
  const st = await lstat(path).catch(() => null);
  if (st?.isSymbolicLink()) throw new Error("`path` is a symlink; refusing to write through it.");
}

/** Splits a `data:image/...;base64,` URL into the MCP image fields. */
function imagePart(dataUrl: unknown): McpContent | null {
  if (typeof dataUrl !== "string") return null;
  const m = /^data:(image\/(?:png|jpeg|webp));base64,(.+)$/s.exec(dataUrl);
  return m ? { type: "image", mimeType: m[1]!, data: m[2]! } : null;
}

const OPEN_DESCRIPTION_EXTRA =
  " Here `url` is optional: a path that starts with `/` opens on the app under test (APP_URL), and no `url` opens the app's start page.";

const browseOpenSchema = z.object({
  url: z
    .string()
    .optional()
    .describe("The URL to navigate the browser tab to. A path that starts with `/` is resolved against the app under test. Omit it to open the app."),
});

function browseTool(name: (typeof BROWSE_AGENT_TOOL_NAMES)[number]): McpTool {
  const def = browseToolDefinitions[name];
  return {
    name,
    description: def.description,
    schema: def.inputSchema,
    async run(args, ctx) {
      const bridge = await ctx.session.bridge();
      return fromOutput(await executeBrowseTool(bridge, name, args), ctx);
    },
  };
}

const TOOLS: McpTool[] = [
  {
    name: "browse_open",
    description: browseToolDefinitions.browse_open.description + OPEN_DESCRIPTION_EXTRA,
    schema: browseOpenSchema,
    async run(args, ctx) {
      const resolved = resolveOpenUrl(args.url, ctx.appUrl);
      if ("error" in resolved) return failure(resolved.error);
      const bridge = await ctx.session.bridge();
      return fromOutput(await executeBrowseTool(bridge, "browse_open", { url: resolved.url }), ctx);
    },
  },
  browseTool("browse_snapshot"),
  {
    ...browseTool("browse_screenshot"),
    async run(args, ctx) {
      const bridge = await ctx.session.bridge();
      const output = await executeBrowseTool(bridge, "browse_screenshot", args);
      const parsed = parseResultObject(output);
      ctx.history.harvest(parsed);
      if (typeof parsed.error === "string") return { content: [text(output)], isError: true };
      const image = imagePart(parsed.imageData);
      const { imageData: _drop, ...rest } = parsed;
      const note = image ? { ...rest, imageNote: "The image is attached to this result." } : rest;
      return { content: [text(JSON.stringify(note)), ...(image ? [image] : [])] };
    },
  },
  browseTool("browse_act"),
  browseTool("browse_read"),
  browseTool("browse_tabs"),
  browseTool("browse_find_images"),
  {
    name: "browse_assert",
    description: qaAssertDefinition.description.replace("before the verdict", "before you report a result") + " `no_console_errors` and `no_failed_requests` count everything since the browser started.",
    schema: qaAssertDefinition.inputSchema,
    async run(args, ctx) {
      const bridge = await ctx.session.bridge();
      return fromOutput(await executeQaAssert(args, bridge, ctx.history), ctx);
    },
  },
  {
    name: "save_screenshot",
    description:
      "Save a PNG of the current page to a file, as evidence. `path` is relative to the server's working directory (for example evidence/cart.png) and must stay inside it; missing folders are made. `fullPage: true` captures the whole scrollable page. Returns the saved path. The image is not sent back: use browse_screenshot to look at the page.",
    schema: z.object({
      path: z.string().min(1).describe("Where to write the PNG, relative to the working directory, ending with .png."),
      fullPage: z.boolean().optional().describe("true: the whole scrollable page. Default false: the viewport."),
    }),
    async run(args, ctx) {
      let abs: string;
      try {
        abs = await resolveOutputPath(String(args.path), ctx.cwd, ".png");
      } catch (e) {
        return failure(`save_screenshot: ${(e as Error).message}`);
      }
      const page = await ctx.session.currentPage();
      await page.screenshot({ path: abs, type: "png", fullPage: args.fullPage === true });
      return { content: [text(JSON.stringify({ ok: true, path: relative(await realpath(ctx.cwd), abs), url: page.url() }))] };
    },
  },
  {
    name: "start_recording",
    description:
      "Start a video of the browser tab, saved as a .webm file when you call stop_recording. `path` is relative to the server's working directory (for example evidence/checkout.webm) and must stay inside it. The browser moves to a new session with the same cookies and storage and reopens the current URL, so in-page state that is not in the URL or storage (an open dialog, typed text) is lost. Only the first tab is recorded.",
    schema: z.object({
      path: z.string().min(1).describe("Where to write the video, relative to the working directory, ending with .webm."),
    }),
    async run(args, ctx) {
      if (ctx.session.isRecording) return failure("start_recording: a recording is already running. Call stop_recording first.");
      let abs: string;
      try {
        abs = await resolveOutputPath(String(args.path), ctx.cwd, ".webm");
      } catch (e) {
        return failure(`start_recording: ${(e as Error).message}`);
      }
      const started = await ctx.session.startRecording(abs);
      return { content: [text(JSON.stringify({ ok: true, recording: relative(await realpath(ctx.cwd), abs), url: started.url }))] };
    },
  },
  {
    name: "stop_recording",
    description: "Stop the video that start_recording began and write the .webm file. The browser moves back to a session without video, on the same URL, cookies and storage. Returns the saved path.",
    schema: z.object({}),
    async run(_args, ctx) {
      if (!ctx.session.isRecording) return failure("stop_recording: no recording is running.");
      const stopped = await ctx.session.stopRecording();
      return { content: [text(JSON.stringify({ ok: true, path: relative(await realpath(ctx.cwd), stopped.path), url: stopped.url }))] };
    },
  },
];

const BY_NAME = new Map(TOOLS.map((t) => [t.name, t]));

/** The names of the server's tools, in `tools/list` order. */
export const BROWSER_AGENT_MCP_TOOL_NAMES: readonly string[] = TOOLS.map((t) => t.name);

/** The `tools/list` entries. A top-level schema is always an object schema. */
export function listTools(): { name: string; description: string; inputSchema: JsonSchema }[] {
  return TOOLS.map((t) => {
    const schema = zodToJsonSchema(t.schema);
    return { name: t.name, description: t.description, inputSchema: schema.type === "object" ? schema : { type: "object", properties: {} } };
  });
}

export function hasTool(name: string): boolean {
  return BY_NAME.has(name);
}

/**
 * Runs one tool. Invalid arguments and thrown errors become `isError` results; never rejects.
 * No text part carries the `user:pass@` of a URL (the credentials of `APP_URL`).
 */
export async function callTool(name: string, rawArgs: unknown, ctx: McpToolContext): Promise<McpToolResult> {
  return withoutUserinfo(await runTool(name, rawArgs, ctx));
}

async function runTool(name: string, rawArgs: unknown, ctx: McpToolContext): Promise<McpToolResult> {
  const tool = BY_NAME.get(name);
  if (!tool) return failure(`Unknown tool: ${name}.`);
  const parsed = tool.schema.safeParse(rawArgs ?? {});
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.length > 0 ? i.path.join(".") : "input"}: ${i.message}`);
    return failure(`${name}: invalid arguments. ${issues.join("; ")}`);
  }
  try {
    return await tool.run((parsed.data ?? {}) as Record<string, unknown>, ctx);
  } catch (e) {
    return failure(`${name}: ${e instanceof Error ? e.message : String(e)}`);
  }
}
