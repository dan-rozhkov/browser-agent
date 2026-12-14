// Arguments of the browser-agent-explore bin.
import { parseArgs } from "node:util";

export const EXPLORE_USAGE = `Usage: browser-agent-explore --changed-since <ref> [options]

Reads the diff since <ref>, writes test scenarios for the user-visible change, runs each
in a headless Chromium in QA mode and writes report.json and report.md.

Options:
  --changed-since <ref>  base of the diff: git diff <ref>...HEAD (required)
  --url <url>            the running app (default: $APP_URL)
  --out <dir>            report folder (default: .browser-agent/results/explore)
  --max <n>              most scenarios (default: 5)
  --concurrency <n>      scenarios at once (default: 3)
  --context <file>       extra text for the planner: the issue, acceptance criteria
  --no-confirm           report a failed scenario as is: no re-run, no triage
  -h, --help             show this help

Environment:
  BROWSER_AGENT_API_KEY or OPENROUTER_API_KEY   required
  BROWSER_AGENT_BASE_URL     default https://openrouter.ai/api/v1
  BROWSER_AGENT_MODEL        default deepseek/deepseek-v4.1-flash
  BROWSER_AGENT_JUDGE_MODEL  QA judge: default openai/gpt-6-luna on OpenRouter, "off" for none
  APP_URL                    the app, when --url is not given

Exit codes: 0 no scenario failed (or skipped: no user-visible change),
1 at least one scenario failed, 2 could not run.
`;

export interface ExploreArgs {
  changedSince: string;
  url?: string;
  out?: string;
  max?: number;
  concurrency?: number;
  contextFile?: string;
  /** False with --no-confirm. */
  confirmFailures?: boolean;
}

function positiveInt(name: string, value: string | undefined): number | undefined | { error: string } {
  if (value === undefined) return undefined;
  const n = Number(value);
  return /^\d+$/.test(value) && n >= 1 ? n : { error: `--${name} must be an integer of at least 1 (got "${value}")` };
}

export function parseExploreArgs(argv: string[]): ExploreArgs | { help: true } | { error: string } {
  let values;
  try {
    ({ values } = parseArgs({
      args: argv,
      options: {
        "changed-since": { type: "string" },
        url: { type: "string" },
        out: { type: "string" },
        max: { type: "string" },
        concurrency: { type: "string" },
        context: { type: "string" },
        "no-confirm": { type: "boolean" },
        help: { type: "boolean", short: "h" },
      },
      strict: true,
      allowPositionals: false,
    }));
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
  if (values.help) return { help: true };
  const changedSince = values["changed-since"];
  if (!changedSince) return { error: "--changed-since <ref> is required" };
  const max = positiveInt("max", values.max);
  if (typeof max === "object") return max;
  const concurrency = positiveInt("concurrency", values.concurrency);
  if (typeof concurrency === "object") return concurrency;
  return {
    changedSince,
    ...(values.url ? { url: values.url } : {}),
    ...(values.out ? { out: values.out } : {}),
    ...(max !== undefined ? { max } : {}),
    ...(concurrency !== undefined ? { concurrency } : {}),
    ...(values.context ? { contextFile: values.context } : {}),
    ...(values["no-confirm"] ? { confirmFailures: false } : {}),
  };
}
