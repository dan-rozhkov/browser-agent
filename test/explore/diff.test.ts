import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { filterDiff, GitDiffError, readGitDiff, splitDiff } from "../../src/explore/diff.js";

function fileDiff(path: string, body = "+hello\n"): string {
  return `diff --git a/${path} b/${path}\nindex 1111111..2222222 100644\n--- a/${path}\n+++ b/${path}\n@@ -1 +1 @@\n-old\n${body}`;
}

describe("splitDiff", () => {
  it("splits per file and reads the new path", () => {
    const files = splitDiff(fileDiff("src/a.ts") + fileDiff("src/b.ts"));
    expect(files.map((f) => f.path)).toEqual(["src/a.ts", "src/b.ts"]);
    expect(files[0]!.text.startsWith("diff --git a/src/a.ts")).toBe(true);
  });

  it("uses the old path for a deleted file", () => {
    const raw = "diff --git a/gone.ts b/gone.ts\ndeleted file mode 100644\n--- a/gone.ts\n+++ /dev/null\n@@ -1 +0,0 @@\n-x\n";
    expect(splitDiff(raw)[0]!.path).toBe("gone.ts");
  });
});

describe("filterDiff", () => {
  it("drops lockfiles, generated folders and binary files", () => {
    const raw = [
      fileDiff("src/main.ts"),
      fileDiff("package-lock.json"),
      fileDiff("pnpm-lock.yaml"),
      fileDiff("packages/x/yarn.lock"),
      fileDiff(".browser-agent/results/explore/report.json"),
      fileDiff(".e2e/cache/x.json"),
      fileDiff("dist/index.js"),
      fileDiff("packages/x/dist/index.js"),
      "diff --git a/logo.png b/logo.png\nindex 1..2 100644\nBinary files a/logo.png and b/logo.png differ\n",
      fileDiff("src/distance.ts"),
    ].join("");
    const out = filterDiff(raw);
    expect(out.files).toEqual(["src/main.ts", "src/distance.ts"]);
    expect(out.dropped).toEqual([
      { path: "package-lock.json", reason: "lockfile" },
      { path: "pnpm-lock.yaml", reason: "lockfile" },
      { path: "packages/x/yarn.lock", reason: "lockfile" },
      { path: ".browser-agent/results/explore/report.json", reason: "generated" },
      { path: ".e2e/cache/x.json", reason: "generated" },
      { path: "dist/index.js", reason: "generated" },
      { path: "packages/x/dist/index.js", reason: "generated" },
      { path: "logo.png", reason: "binary" },
    ]);
    expect(out.truncated).toBe(false);
    expect(out.text).not.toContain("package-lock.json");
    expect(out.text).toContain("src/distance.ts");
  });

  it("keeps the text whole under the cap", () => {
    const raw = fileDiff("a.ts");
    expect(filterDiff(raw, 10_000)).toMatchObject({ text: raw, truncated: false, bytes: Buffer.byteLength(raw) });
  });

  it("caps at whole files, cuts the first file that does not fit, and names the rest", () => {
    const big = Array.from({ length: 200 }, (_, i) => `+line ${i} ${"x".repeat(40)}\n`).join("");
    const raw = fileDiff("a.ts") + fileDiff("b.ts", big) + fileDiff("c.ts") + fileDiff("d.ts");
    const out = filterDiff(raw, 3000);
    expect(out.truncated).toBe(true);
    expect(out.files).toEqual(["a.ts", "b.ts", "c.ts", "d.ts"]);
    expect(out.bytes).toBe(Buffer.byteLength(raw));
    expect(out.text).toContain("diff --git a/a.ts");
    expect(out.text).toContain("[... b.ts: the rest of this file is cut]");
    expect(out.text).not.toContain("diff --git a/c.ts");
    expect(out.text).toMatch(/\[diff truncated: \d+ of \d+ bytes shown\. Files not shown: c\.ts, d\.ts\.\]\n$/);
    // The cut is at a line end, and the shown part stays near the cap.
    expect(out.text).not.toMatch(/x\[\.\.\./);
    expect(Buffer.byteLength(out.text)).toBeLessThan(3000 + 300);
  });
});

describe("readGitDiff", () => {
  const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8" });

  it("diffs since the merge base, and falls back to a plain diff", async () => {
    const dir = mkdtempSync(join(tmpdir(), "explore-git-"));
    git(dir, "init", "-q", "-b", "main");
    writeFileSync(join(dir, "a.txt"), "one\n");
    git(dir, "add", ".");
    git(dir, "commit", "-qm", "base");
    const base = git(dir, "rev-parse", "HEAD").trim();
    writeFileSync(join(dir, "a.txt"), "two\n");
    git(dir, "commit", "-qam", "change");
    const diff = await readGitDiff(base, dir);
    expect(diff).toContain("-one");
    expect(diff).toContain("+two");
    await expect(readGitDiff("no-such-ref", dir)).rejects.toBeInstanceOf(GitDiffError);
    await expect(readGitDiff("--output=/tmp/x", dir)).rejects.toThrow(/invalid ref/);
  });
});
