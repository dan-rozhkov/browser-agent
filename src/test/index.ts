// `@sideform/browser-agent/test` — natural-language agent steps (`act`, `assert`,
// `extract`) in a Playwright-driven test, with a committed per-step cache that
// replays verified steps without a model call
// (docs/specs/2026-12-13-agent-test-steps-design.md). Node only.
// Peer dependencies: `ai` (live steps) and `playwright-core` (the test's page).
export {
  createAgentTester,
  AgentStepError,
  AgentAssertionError,
  NO_MODEL_MESSAGE,
  fillInstruction,
  type AgentTester,
  type AgentTesterOptions,
  type AgentTesterMode,
  type AgentStepKind,
  type AgentStepOptions,
  type AgentStepParams,
  type AgentStepRecord,
} from "./tester.js";
export {
  fileStepCache,
  stepHash,
  scopeFileName,
  AGENT_STEP_CACHE_FORMAT,
  AGENT_STEP_CACHE_VERSION,
  type StepCache,
  type StepCacheEntry,
  type StepCacheFile,
  type CachedCheck,
} from "./cache.js";
export { REPLAY_TIMEOUT_MS } from "./replay.js";
export {
  attachToOpenTest,
  openTestSpec,
  OPEN_TEST_ENV,
  type OpenTestAttachment,
  type OpenTestSpec,
  type OpenTestLogRecord,
} from "./openTest.js";
