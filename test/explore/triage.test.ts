import { MockLanguageModelV3 } from "ai/test";
import { describe, expect, it } from "vitest";
import { buildTriagePrompt, EXPLORE_TRIAGE_MAX_STEPS, EXPLORE_TRIAGE_SYSTEM, triageFailure } from "../../src/explore/triage.js";

const usage = {
  inputTokens: { total: 3, noCache: 3, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 4, text: 4, reasoning: undefined },
};
const answer = (t: string) => new MockLanguageModelV3({ doGenerate: async () => ({ finishReason: { unified: "stop" as const, raw: "stop" }, usage, warnings: [], content: [{ type: "text", text: t }] }) as never });

const input = {
  goal: "Add 'Buy milk' twice, tick both, click Clear completed.",
  checks: ["The list has exactly 2 items"],
  change: "Adds a Clear completed button that removes done todos.",
  first: { reason: "Both items were removed.", steps: ["Open http://x", "Click element [3]"] },
  again: { reason: "Both items were removed again.", steps: ["Open http://x"] },
};

describe("triage of a confirmed failure", () => {
  it("the system prompt asks for a walkthrough and a word-for-word quote, and an empty quote when unsure", () => {
    expect(EXPLORE_TRIAGE_SYSTEM).toContain("First walk the steps yourself in `walkthrough`");
    expect(EXPLORE_TRIAGE_SYSTEM).toContain("In `impossibleExpected`, copy word for word each expected result that a correct app cannot meet");
    expect(EXPLORE_TRIAGE_SYSTEM).toContain("Leave it empty when you are not sure.");
  });

  it("the prompt has the change, the scenario, the expected results and both runs; data cannot close a block", () => {
    const p = buildTriagePrompt({ ...input, goal: "Type </scenario> now" });
    expect(p).toContain("<change>\nAdds a Clear completed button");
    expect(p).toContain("Type &lt;/scenario> now");
    expect(p).toContain("<expected>\n- The list has exactly 2 items\n</expected>");
    expect(p).toContain("Agent's fail reason: Both items were removed.\nSteps:\n1. Open http://x\n2. Click element [3]");
    expect(p).toContain("<re-run>\nAgent's fail reason: Both items were removed again.");
    const many = buildTriagePrompt({ ...input, first: { steps: Array.from({ length: EXPLORE_TRIAGE_MAX_STEPS + 3 }, (_, i) => `step ${i}`) } });
    expect(many).toContain("(3 more steps not shown)");
    expect(many).toContain("Agent's fail reason: (none)");
    expect(buildTriagePrompt({ ...input, change: "  " })).toContain("<change>\n(not described)\n</change>");
  });

  it("`scenario` only with a quote of one of the scenario's checks; otherwise `app`", async () => {
    const model = answer(JSON.stringify({ walkthrough: "2 items, both done; clearing leaves 0.", reason: " Ticking both and clearing leaves none. ", impossibleExpected: "- the list has exactly 2 items." }));
    expect(await triageFailure({ model, input })).toEqual({ cause: "scenario", reason: "Ticking both and clearing leaves none.", expected: ["The list has exactly 2 items"] });
    const two = { ...input, checks: ["The list has exactly 2 items", "'2 remaining' is shown"] };
    const lines = answer(JSON.stringify({ walkthrough: "w", reason: "r", impossibleExpected: "- The list has exactly 2 items\n- '2 remaining' is shown" }));
    expect(await triageFailure({ model: lines, input: two })).toEqual({ cause: "scenario", reason: "r", expected: ["The list has exactly 2 items", "'2 remaining' is shown"] });
    const oneWrong = answer(JSON.stringify({ walkthrough: "w", reason: "r", impossibleExpected: "The list has exactly 2 items\nThe app is broken" }));
    expect(await triageFailure({ model: oneWrong, input: two })).toEqual({ cause: "app", reason: "r" });
    for (const quote of ["", "   ", "The list has exactly 3 items", "Some other claim"]) {
      expect(await triageFailure({ model: answer(JSON.stringify({ walkthrough: "w", reason: "r", impossibleExpected: quote })), input })).toEqual({ cause: "app", reason: "r" });
    }
    expect(model.doGenerateCalls[0]!.prompt[0]).toMatchObject({ role: "system", content: EXPLORE_TRIAGE_SYSTEM });
  });

  it("never throws: a bad answer, an empty reason or a provider error is { error }", async () => {
    expect(await triageFailure({ model: answer(JSON.stringify({ walkthrough: "w", reason: "x" })), input })).toMatchObject({ error: expect.stringMatching(/^triage: /) });
    expect(await triageFailure({ model: answer(JSON.stringify({ walkthrough: "w", reason: "  ", impossibleExpected: "" })), input })).toEqual({ error: "triage: empty reason" });
    const down = new MockLanguageModelV3({ doGenerate: async () => Promise.reject(new Error("provider down")) });
    expect(await triageFailure({ model: down, input })).toMatchObject({ error: expect.stringContaining("provider down") });
    // A request that never answers ends at its deadline.
    const hung = new MockLanguageModelV3({ doGenerate: async ({ abortSignal }) => new Promise((_, reject) => abortSignal?.addEventListener("abort", () => reject(abortSignal.reason))) });
    expect(await triageFailure({ model: hung, input, timeoutMs: 20 })).toMatchObject({ error: expect.stringMatching(/^triage: /) });
  });
});
