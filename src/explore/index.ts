// `@sideform/browser-agent/explore`: exploratory testing of a change (Node only).
// Peers: `ai`, `playwright-core` (imported when the runs start), `@ai-sdk/openai-compatible` (for `modelFromEnv`).
export { modelFromEnv, EXPLORE_DEFAULT_BASE_URL, EXPLORE_DEFAULT_JUDGE_MODEL, EXPLORE_DEFAULT_MODEL, JUDGE_OFF, type EnvModels } from "./env.js";
export { runExplore, EXPLORE_DEFAULT_OUT, EXPLORE_DEFAULT_CONCURRENCY, EXPLORE_MAX_RERUNS, type ExploreOptions, type ExploreResult } from "./run.js";
export { filterDiff, readGitDiff, splitDiff, GitDiffError, EXPLORE_DIFF_MAX_BYTES, type DiffFile, type FilteredDiff } from "./diff.js";
export {
  planScenarios,
  parsePlan,
  buildPlannerPrompt,
  scenarioGoal,
  explorePlanSchema,
  EXPLORE_PLANNER_SYSTEM,
  EXPLORE_DEFAULT_MAX_SCENARIOS,
  EXPLORE_CONTEXT_MAX_CHARS,
  type ExplorePlan,
  type ExploreScenario,
  type PlanOptions,
} from "./plan.js";
export {
  renderMarkdown,
  reproSteps,
  describeTraceStep,
  slugify,
  EXPLORE_REPORT_FORMAT,
  EXPLORE_REPORT_VERSION,
  type ExploreReport,
  type ExploreRerun,
  type ExploreScenarioReport,
  type ExploreStatus,
} from "./report.js";
export {
  triageFailure,
  buildTriagePrompt,
  matchCheck,
  exploreTriageSchema,
  EXPLORE_TRIAGE_SYSTEM,
  EXPLORE_TRIAGE_CONTEXT_MAX_CHARS,
  EXPLORE_TRIAGE_MAX_STEPS,
  EXPLORE_TRIAGE_VOTES,
  EXPLORE_TRIAGE_TIMEOUT_MS,
  type ExploreTriage,
  type ExploreTriageCause,
  type TriageInput,
  type TriageRun,
  type TriageOptions,
} from "./triage.js";
export { parseExploreArgs, EXPLORE_USAGE, type ExploreArgs } from "./args.js";
