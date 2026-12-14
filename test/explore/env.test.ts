import { describe, expect, it } from "vitest";
import { EXPLORE_DEFAULT_JUDGE_MODEL, EXPLORE_DEFAULT_MODEL, modelFromEnv } from "../../src/explore/env.js";
import { parseExploreArgs } from "../../src/explore/args.js";

describe("modelFromEnv", () => {
  it("has no model without a key", async () => {
    expect(await modelFromEnv({ BROWSER_AGENT_MODEL: "m", BROWSER_AGENT_JUDGE_MODEL: "j" })).toEqual({});
    expect(await modelFromEnv({ OPENROUTER_API_KEY: "  " })).toEqual({});
  });

  it("builds the model and the judge on OpenRouter, with reasoning off", async () => {
    const r = await modelFromEnv({ OPENROUTER_API_KEY: "sk-secret-1", BROWSER_AGENT_JUDGE_MODEL: "judge/x" });
    expect(r.modelId).toBe(EXPLORE_DEFAULT_MODEL);
    expect(r.judgeId).toBe("judge/x");
    expect(r.model).toMatchObject({ modelId: EXPLORE_DEFAULT_MODEL, provider: expect.stringContaining("openrouter") });
    expect(r.judge).toMatchObject({ modelId: "judge/x" });
    expect(r.providerOptions).toEqual({ openrouter: { reasoning: { effort: "none" } } });
  });

  it("judges with the default model on OpenRouter when BROWSER_AGENT_JUDGE_MODEL is unset or empty", async () => {
    for (const env of [{ OPENROUTER_API_KEY: "sk-secret-1" }, { OPENROUTER_API_KEY: "sk-secret-1", BROWSER_AGENT_JUDGE_MODEL: " " }]) {
      const r = await modelFromEnv(env);
      expect(r.judgeId).toBe(EXPLORE_DEFAULT_JUDGE_MODEL);
      expect(r.judge).toMatchObject({ modelId: EXPLORE_DEFAULT_JUDGE_MODEL, provider: expect.stringContaining("openrouter") });
    }
    expect(EXPLORE_DEFAULT_JUDGE_MODEL.split("/")[0]).not.toBe(EXPLORE_DEFAULT_MODEL.split("/")[0]);
  });

  it("runs without a judge for BROWSER_AGENT_JUDGE_MODEL=off, in any case", async () => {
    for (const off of ["off", " OFF "]) {
      const r = await modelFromEnv({ OPENROUTER_API_KEY: "sk-secret-1", BROWSER_AGENT_JUDGE_MODEL: off });
      expect(r.model).toBeDefined();
      expect(r.judge).toBeUndefined();
      expect(r.judgeId).toBeUndefined();
    }
  });

  it("has no default judge on another base URL, but takes a named one", async () => {
    const env = { BROWSER_AGENT_API_KEY: "k1", BROWSER_AGENT_BASE_URL: "http://127.0.0.1:1/v1" };
    expect((await modelFromEnv(env)).judge).toBeUndefined();
    expect(await modelFromEnv({ ...env, BROWSER_AGENT_JUDGE_MODEL: "local/j" })).toMatchObject({ judgeId: "local/j", judge: { modelId: "local/j" } });
  });

  it("turns structured outputs on, so a JSON schema reaches the model", async () => {
    const r = await modelFromEnv({ OPENROUTER_API_KEY: "sk-secret-1" });
    expect((r.model as unknown as { supportsStructuredOutputs: boolean }).supportsStructuredOutputs).toBe(true);
  });

  it("prefers BROWSER_AGENT_API_KEY and takes the base URL and model id", async () => {
    const r = await modelFromEnv({ BROWSER_AGENT_API_KEY: "k1", OPENROUTER_API_KEY: "k2", BROWSER_AGENT_BASE_URL: "http://127.0.0.1:1/v1", BROWSER_AGENT_MODEL: "local/m" });
    expect(r.modelId).toBe("local/m");
    expect(r.judge).toBeUndefined();
    expect(r.providerOptions).toBeUndefined();
    const text = JSON.stringify({ ...r, model: undefined });
    expect(text).not.toContain("k1");
  });
});

describe("parseExploreArgs", () => {
  it("parses the flags", () => {
    expect(parseExploreArgs(["--changed-since", "origin/main", "--url", "http://x", "--out", "o", "--max", "2", "--concurrency", "4", "--context", "c.md"])).toEqual({
      changedSince: "origin/main",
      url: "http://x",
      out: "o",
      max: 2,
      concurrency: 4,
      contextFile: "c.md",
    });
    expect(parseExploreArgs(["--changed-since", "m"])).toEqual({ changedSince: "m" });
    expect(parseExploreArgs(["--changed-since", "m", "--no-confirm"])).toEqual({ changedSince: "m", confirmFailures: false });
  });

  it("rejects bad input", () => {
    expect(parseExploreArgs([])).toEqual({ error: "--changed-since <ref> is required" });
    expect(parseExploreArgs(["--changed-since", "m", "--max", "0"])).toMatchObject({ error: expect.stringContaining("--max") });
    expect(parseExploreArgs(["--changed-since", "m", "--concurrency", "1.5"])).toMatchObject({ error: expect.stringContaining("--concurrency") });
    expect(parseExploreArgs(["--changed-since", "m", "--nope"])).toMatchObject({ error: expect.any(String) });
    expect(parseExploreArgs(["-h"])).toEqual({ help: true });
  });
});
