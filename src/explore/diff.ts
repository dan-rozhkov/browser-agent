// The diff the planner reads: `git diff <ref>...HEAD` (fallback `git diff <ref>`), without
// lockfiles, generated output and binary files, capped in size.
import { execFile } from "node:child_process";

/** The diff text the planner gets is cut to about this many bytes. */
export const EXPLORE_DIFF_MAX_BYTES = 60_000;

/** Lockfiles: noise for a planner, never a user-visible change by themselves. */
const LOCKFILES = new Set([
  "package-lock.json",
  "npm-shrinkwrap.json",
  "pnpm-lock.yaml",
  "yarn.lock",
  "bun.lock",
  "bun.lockb",
  "deno.lock",
  "Cargo.lock",
  "Gemfile.lock",
  "composer.lock",
  "poetry.lock",
  "uv.lock",
  "go.sum",
]);
/** A path with one of these directory segments is dropped (run output, caches, build output). */
const DROPPED_DIRS = new Set([".browser-agent", ".e2e", "dist"]);

export interface DiffFile {
  path: string;
  /** The diff text of this file (from its `diff --git` line). */
  text: string;
}

export interface FilteredDiff {
  /** The diff text for the planner (capped, with a note when cut). */
  text: string;
  /** Files kept, in diff order. */
  files: string[];
  /** Files dropped, with the reason. */
  dropped: { path: string; reason: "lockfile" | "generated" | "binary" }[];
  /** True when the text was cut at `maxBytes`. */
  truncated: boolean;
  /** Byte size of the kept diff before the cap. */
  bytes: number;
}

/** Splits a unified git diff into one entry per file. Text before the first `diff --git` line is ignored. */
export function splitDiff(raw: string): DiffFile[] {
  const files: DiffFile[] = [];
  const parts = raw.split(/^(?=diff --git )/m);
  for (const part of parts) {
    if (!part.startsWith("diff --git ")) continue;
    files.push({ path: diffPath(part), text: part.endsWith("\n") ? part : `${part}\n` });
  }
  return files;
}

/** The new path of a file diff (`+++ b/x`, else the `b/` half of the header; `/dev/null` means deleted: the old path). */
function diffPath(part: string): string {
  const plus = /^\+\+\+ (?:b\/)?(.+)$/m.exec(part)?.[1];
  if (plus && plus !== "/dev/null") return plus.trim();
  const minus = /^--- (?:a\/)?(.+)$/m.exec(part)?.[1];
  if (minus && minus !== "/dev/null") return minus.trim();
  const header = /^diff --git a\/(.+?) b\/(.+)$/m.exec(part);
  return (header?.[2] ?? header?.[1] ?? "").trim();
}

function dropReason(file: DiffFile): "lockfile" | "generated" | "binary" | undefined {
  const segments = file.path.split("/");
  if (LOCKFILES.has(segments[segments.length - 1]!)) return "lockfile";
  if (segments.slice(0, -1).some((s) => DROPPED_DIRS.has(s))) return "generated";
  if (/^Binary files .* differ$/m.test(file.text) || /^GIT binary patch$/m.test(file.text)) return "binary";
  return undefined;
}

/** Drops lockfiles, `.browser-agent/`, `.e2e/`, `dist/` and binary files, then caps the text at `maxBytes`. */
export function filterDiff(raw: string, maxBytes = EXPLORE_DIFF_MAX_BYTES): FilteredDiff {
  const kept: DiffFile[] = [];
  const dropped: FilteredDiff["dropped"] = [];
  for (const file of splitDiff(raw)) {
    const reason = dropReason(file);
    if (reason) dropped.push({ path: file.path, reason });
    else kept.push(file);
  }
  const full = kept.map((f) => f.text).join("");
  const bytes = Buffer.byteLength(full, "utf8");
  if (bytes <= maxBytes) return { text: full, files: kept.map((f) => f.path), dropped, truncated: false, bytes };

  // Keep whole files while they fit; cut the first file that does not fit at a line end; list the rest by name.
  let out = "";
  let used = 0;
  let fits = true;
  const notShown: string[] = [];
  for (const file of kept) {
    const size = Buffer.byteLength(file.text, "utf8");
    if (fits && used + size <= maxBytes) {
      out += file.text;
      used += size;
      continue;
    }
    if (fits && maxBytes - used > 200) {
      const head = Buffer.from(file.text, "utf8").subarray(0, maxBytes - used).toString("utf8");
      const cut = head.slice(0, head.lastIndexOf("\n") + 1);
      out += `${cut}[... ${file.path}: the rest of this file is cut]\n`;
      used += Buffer.byteLength(cut, "utf8");
    } else {
      notShown.push(file.path);
    }
    fits = false;
  }
  out += `\n[diff truncated: ${used} of ${bytes} bytes shown.${notShown.length ? ` Files not shown: ${notShown.join(", ")}.` : ""}]\n`;
  return { text: out, files: kept.map((f) => f.path), dropped, truncated: true, bytes };
}

/** Thrown when git cannot produce the diff. */
export class GitDiffError extends Error {
  override name = "GitDiffError";
}

function git(args: string[], cwd: string): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile("git", args, { cwd, maxBuffer: 256 * 1024 * 1024, encoding: "utf8" }, (error, stdout, stderr) => {
      if (error) reject(new Error((stderr || error.message).trim()));
      else resolve(stdout);
    });
  });
}

/**
 * The raw diff of the change: `git diff <ref>...HEAD` (what the branch changed since the merge base),
 * falling back to `git diff <ref>` (for example when there is no merge base). Throws `GitDiffError`.
 */
export async function readGitDiff(ref: string, cwd: string = process.cwd()): Promise<string> {
  if (!ref || ref.startsWith("-")) throw new GitDiffError(`invalid ref "${ref}"`);
  const base = ["-c", "core.quotepath=off", "diff", "--no-color", "--no-ext-diff"];
  try {
    return await git([...base, `${ref}...HEAD`, "--"], cwd);
  } catch (first) {
    try {
      return await git([...base, ref, "--"], cwd);
    } catch (second) {
      throw new GitDiffError(`git diff ${ref}...HEAD failed (${(first as Error).message}); git diff ${ref} failed too (${(second as Error).message})`);
    }
  }
}
