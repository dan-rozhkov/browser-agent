// The planner: one structured model call reads the diff and writes test scenarios for the
// user-visible behavior it changes.
import { generateText, Output, type LanguageModel } from "ai";
import { z } from "zod";

export const EXPLORE_DEFAULT_MAX_SCENARIOS = 5;
/** `--context` text is cut to this many characters in the planner prompt. */
export const EXPLORE_CONTEXT_MAX_CHARS = 20_000;

export const explorePlanSchema = z.object({
  userVisible: z.boolean().describe("True when the change can alter what a user sees or does in the running app."),
  reason: z.string().describe("One or two sentences: what the change does for a user, or why no user can see it."),
  scenarios: z
    .array(
      z.object({
        title: z.string().describe("Short name of the scenario, under 80 characters."),
        goal: z.string().describe("What a tester does in the browser, step by step, starting from the app's start page."),
        checks: z.array(z.string()).describe("What must be true on the page for the scenario to pass. Each item is one observable fact."),
      }),
    )
    .describe("Test scenarios. Empty when userVisible is false."),
});

export interface ExploreScenario {
  title: string;
  goal: string;
  checks: string[];
}

export interface ExplorePlan {
  userVisible: boolean;
  reason: string;
  scenarios: ExploreScenario[];
}

export const EXPLORE_PLANNER_SYSTEM = `You are a senior QA engineer. You read a code change (a git diff) of a web app and write exploratory test scenarios that a browser agent runs against the running app.

Rules:
- First decide if a user can see the change in the running app (UI, text, behavior, stored data, routing, errors). Docs, tests, CI, tooling, refactors without a behavior change and comments are not user-visible: then set userVisible to false and return no scenarios.
- Test the behavior the change adds or alters, not the rest of the app.
- Be adversarial. Each scenario tries to break the change: edge inputs (empty, whitespace only, very long, unicode and emoji, special characters, duplicates), empty states, many items, undo and cancel paths, reload the page and check that the state persists (or correctly does not), keyboard-only use (Tab, Enter, Escape), and what the user sees on errors.
- Each scenario runs alone in a fresh browser (no cookies, no storage) that starts on the app's start page. Write the goal so that it needs nothing from another scenario.
- A goal is concrete: name the controls by their visible text or label and the exact values to type. For keyboard use, name the control that must get focus and the key to press on it, not a number of Tab presses.
- Checks are observable facts on the page after the steps (text shown, an item count, a control's state, the URL). No checks about code, logs or internals.
- Each check must follow from the goal's own steps and the change. Before you answer, walk the steps of each goal in order and recount: which items exist, which are done, what each step removes or adds. A check that contradicts the steps makes a false bug report.
- Prefer fewer, stronger scenarios over many weak ones. Never write two scenarios that test the same thing.`;

export function buildPlannerPrompt(input: { diff: string; max: number; context?: string; files?: string[] }): string {
  const parts: string[] = [];
  parts.push(`Write at most ${input.max} scenario${input.max === 1 ? "" : "s"}.`);
  if (input.context?.trim()) {
    const ctx = input.context.length > EXPLORE_CONTEXT_MAX_CHARS ? `${input.context.slice(0, EXPLORE_CONTEXT_MAX_CHARS)}\n[context cut]` : input.context;
    parts.push(`Context of the change (the issue, its acceptance criteria). Cover each acceptance criterion a user can see:\n<context>\n${ctx.trim()}\n</context>`);
  }
  if (input.files?.length) parts.push(`Changed files:\n${input.files.map((f) => `- ${f}`).join("\n")}`);
  parts.push(`The diff:\n<diff>\n${input.diff}\n</diff>`);
  return parts.join("\n\n");
}

/** Checks the model's answer and caps the scenarios at `max`. Scenarios with an empty goal are dropped. */
export function parsePlan(value: unknown, max: number): ExplorePlan {
  const parsed = explorePlanSchema.parse(value);
  const scenarios = parsed.userVisible
    ? parsed.scenarios
        .map((s) => ({ title: s.title.trim() || s.goal.trim().slice(0, 60), goal: s.goal.trim(), checks: s.checks.map((c) => c.trim()).filter(Boolean) }))
        .filter((s) => s.goal !== "")
        .slice(0, max)
    : [];
  return { userVisible: parsed.userVisible, reason: parsed.reason.trim(), scenarios };
}

export interface PlanOptions {
  model: LanguageModel;
  diff: string;
  files?: string[];
  max?: number;
  context?: string;
  providerOptions?: Record<string, Record<string, unknown>>;
  signal?: AbortSignal;
}

/** One structured call: the plan. Throws on a provider error or an answer that does not fit the schema. */
export async function planScenarios(opts: PlanOptions): Promise<ExplorePlan> {
  const max = opts.max ?? EXPLORE_DEFAULT_MAX_SCENARIOS;
  const { output } = await generateText({
    model: opts.model,
    output: Output.object({ schema: explorePlanSchema }),
    instructions: EXPLORE_PLANNER_SYSTEM,
    prompt: buildPlannerPrompt({ diff: opts.diff, max, ...(opts.context ? { context: opts.context } : {}), ...(opts.files ? { files: opts.files } : {}) }),
    ...(opts.providerOptions ? { providerOptions: opts.providerOptions as never } : {}),
    ...(opts.signal ? { abortSignal: opts.signal } : {}),
  });
  return parsePlan(output, max);
}

/** The goal `runBrowseAgent` gets: the scenario goal plus its checks. */
export function scenarioGoal(s: ExploreScenario): string {
  if (s.checks.length === 0) return s.goal;
  return `${s.goal}\n\nPass only if all of these hold:\n${s.checks.map((c) => `- ${c}`).join("\n")}`;
}
