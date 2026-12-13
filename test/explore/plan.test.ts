import { MockLanguageModelV3 } from "ai/test";
import { describe, expect, it } from "vitest";
import { buildPlannerPrompt, parsePlan, planScenarios, scenarioGoal } from "../../src/explore/plan.js";

const usage = {
  inputTokens: { total: 3, noCache: 3, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 4, text: 4, reasoning: undefined },
};
function answering(value: unknown) {
  return new MockLanguageModelV3({
    doGenerate: async () =>
      ({
        finishReason: { unified: "stop" as const, raw: "stop" },
        usage,
        warnings: [] as never[],
        content: [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value) }],
      }) as never,
  });
}
const scenario = (n: number) => ({ title: `S${n}`, goal: `Do thing ${n}`, checks: [`Fact ${n}`] });

describe("planScenarios", () => {
  it("parses a structured answer and caps it at max", async () => {
    const model = answering({ userVisible: true, reason: "Adds a clear button.", scenarios: [1, 2, 3, 4].map(scenario) });
    const plan = await planScenarios({ model, diff: "diff --git a/x b/x", files: ["src/main.ts"], max: 2, context: "Issue: add a clear button" });
    expect(plan).toEqual({ userVisible: true, reason: "Adds a clear button.", scenarios: [scenario(1), scenario(2)] });
    const call = model.doGenerateCalls[0]!;
    expect(call.responseFormat).toMatchObject({ type: "json" });
    const prompt = JSON.stringify(call.prompt);
    expect(prompt).toContain("at most 2 scenarios");
    expect(prompt).toContain("Issue: add a clear button");
    expect(prompt).toContain("src/main.ts");
    expect(prompt).toContain("adversarial");
  });

  it("returns no scenarios for a change no user sees, even if the model wrote some", async () => {
    const plan = await planScenarios({ model: answering({ userVisible: false, reason: "Docs only.", scenarios: [scenario(1)] }), diff: "d" });
    expect(plan).toEqual({ userVisible: false, reason: "Docs only.", scenarios: [] });
  });

  it("throws on an answer that does not fit the schema", async () => {
    await expect(planScenarios({ model: answering({ userVisible: "yes" }), diff: "d" })).rejects.toThrow();
    await expect(planScenarios({ model: answering("not json"), diff: "d" })).rejects.toThrow();
  });
});

describe("parsePlan", () => {
  it("trims, drops empty goals and empty checks, and fills a missing title", () => {
    const plan = parsePlan({ userVisible: true, reason: " r ", scenarios: [{ title: " ", goal: " Add an item ", checks: [" a ", ""] }, { title: "x", goal: "  ", checks: [] }] }, 5);
    expect(plan).toEqual({ userVisible: true, reason: "r", scenarios: [{ title: "Add an item", goal: "Add an item", checks: ["a"] }] });
  });
});

describe("prompt and goal", () => {
  it("cuts a long context", () => {
    const prompt = buildPlannerPrompt({ diff: "d", max: 1, context: "x".repeat(30_000) });
    expect(prompt).toContain("at most 1 scenario.");
    expect(prompt).toContain("[context cut]");
    expect(prompt.length).toBeLessThan(21_000);
  });

  it("puts the checks into the goal", () => {
    expect(scenarioGoal({ title: "t", goal: "Add an item.", checks: ["The list shows 1 item"] })).toBe("Add an item.\n\nPass only if all of these hold:\n- The list shows 1 item");
    expect(scenarioGoal({ title: "t", goal: "Add an item.", checks: [] })).toBe("Add an item.");
  });
});
