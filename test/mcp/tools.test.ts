import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resolveOutputPath } from "../../src/mcp/tools.js";

describe("resolveOutputPath", () => {
  let cwd: string;
  let outside: string;
  beforeEach(async () => {
    cwd = await realpath(await mkdtemp(join(tmpdir(), "mcp-out-")));
    outside = await realpath(await mkdtemp(join(tmpdir(), "mcp-outside-")));
  });
  afterEach(async () => {
    await rm(cwd, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  });

  it("resolves a path inside the working directory and makes its folder", async () => {
    expect(await resolveOutputPath("evidence/a.png", cwd, ".png")).toBe(join(cwd, "evidence", "a.png"));
  });

  it("refuses a symlink at the output path itself (it would write outside the working directory)", async () => {
    await mkdir(join(cwd, "evidence"));
    await writeFile(join(outside, "victim.png"), "x");
    await symlink(join(outside, "victim.png"), join(cwd, "evidence", "shot.png"));
    await expect(resolveOutputPath("evidence/shot.png", cwd, ".png")).rejects.toThrow(/symlink/);
    // A dangling symlink (target not yet there) is refused too.
    await symlink(join(outside, "new.webm"), join(cwd, "evidence", "run.webm"));
    await expect(resolveOutputPath("evidence/run.webm", cwd, ".webm")).rejects.toThrow(/symlink/);
  });

  it("allows overwriting a regular file", async () => {
    await mkdir(join(cwd, "evidence"));
    await writeFile(join(cwd, "evidence", "shot.png"), "old");
    expect(await resolveOutputPath("evidence/shot.png", cwd, ".png")).toBe(join(cwd, "evidence", "shot.png"));
  });
});
