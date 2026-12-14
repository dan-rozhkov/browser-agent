// Prompt text of the browse subagent, moved from Pen Editor's backend
// (src/ai/system-prompt.ts). The lines that name host features (the canvas,
// browse_capture, "a design assistant") are parameters. With Pen Editor's
// values the built strings are byte-identical to the old constants.
import { QA_AGENT_CLOSING, QA_IRREVERSIBLE_LINE, QA_PRINCIPAL, QA_PROMPT_SECTION } from "./qaCore.js";

/** The header and the four bullets every host keeps. */
export const BROWSE_GUIDANCE_CORE = `Drive the built-in browser yourself with the browse tools: \`browse_open\`, \`browse_snapshot\`, \`browse_act\`, \`browse_read\`, \`browse_tabs\`, \`browse_find_images\`, and \`browse_screenshot\` when it is available.
- Take a snapshot before you act on a page you have not seen. Put several actions on the same page into one \`browse_act\` call when no action depends on the result of an earlier one.
- Report a value (name, price, rating, time) only if you saw it in a snapshot or in \`browse_read\` output. Never invent a value.
- Report a goal that failed as not completed. Say what you tried. Never say that the thing does not exist on the site, and never invent reasons (availability, shipping, restrictions).
- Never type a password. If a login, password, CAPTCHA or anti-bot wall stops you, tell the user what to do in the browser tab, then continue after they confirm.`;

/** Irreversible-step rule when the model can ask the user in a chat. */
export const MANUAL_IRREVERSIBLE_LINE =
  "- Before an irreversible step that the user did not ask for (reserve, buy, pay, submit an order or a form that sends data), stop. Report what you found and ask the user to confirm in chat. Do the step only after the user confirms. If the user's request asks for that step, do it.";

/** Irreversible-step rule for a subagent: it has no chat to ask in, so it stops and reports. */
export const SUBAGENT_IRREVERSIBLE_LINE =
  "- Before an irreversible step (purchase, booking, payment, sending, submitting a form with personal data, deleting), stop. Do not do the step. Give your final answer: say what is pending and what you found. Exception: if the task text says the user already confirmed that exact step, do it.";

/**
 * Stop rule for a subagent. A/B on Online-Mind2Web, 14.12.2026 (deepseek-v4.1-flash-1214, 30 tasks x 3):
 * steps p75 51 -> 33, runs at the step limit 11 -> 6, solved 67% -> 72% (tasks without anti-bot walls).
 * Not in the chat guidance (the model can ask the user there) and not in QA mode (QA explores on purpose).
 */
export const SUBAGENT_STOP_LINE =
  "- Stop as soon as you have the answer. When the page shows the value or the result that the task asks for, give your final answer. Do not check it again with another tool (screenshot, read, scroll), and do not open more pages to confirm it. If you looked in the likely places (the site search, the main menu, the matching section) and did not find what the task asks for, stop and report the goal as not completed. Do not try every row, every selector or every page.";

/** The guidance for a model that drives the browser in a chat (Pen Editor's "manual" mode). */
export function buildManualBrowserGuidance(opts: { extraBullets?: readonly string[] } = {}): string {
  return [BROWSE_GUIDANCE_CORE, MANUAL_IRREVERSIBLE_LINE, ...(opts.extraBullets ?? [])].join("\n");
}

/** The guidance for a subagent: the same core, the stop-and-report rule for irreversible steps, the stop rule. */
export function buildSubagentBrowserGuidance(opts: { extraBullets?: readonly string[] } = {}): string {
  return [BROWSE_GUIDANCE_CORE, SUBAGENT_IRREVERSIBLE_LINE, SUBAGENT_STOP_LINE, ...(opts.extraBullets ?? [])].join("\n");
}

export interface BuildBrowseAgentPromptOptions {
  /** Who the subagent works for: "You are a browsing subagent working for <principal>."
   * Default "an assistant". Pen Editor: "a design assistant". */
  principal?: string;
  /** Extra guidance bullets (host tools, for example "put a screenshot on the canvas"). */
  guidanceBullets?: readonly string[];
  /** Extra paragraphs between the guidance and the closing paragraph. */
  sections?: readonly string[];
  /**
   * QA mode (docs/specs/2026-10-17-qa-suite-design.md). The principal defaults to
   * `QA_PRINCIPAL` (a host `principal` wins), the irreversible-step rule is
   * `QA_IRREVERSIBLE_LINE`, `QA_PROMPT_SECTION` follows the host sections, and the
   * closing paragraph is `QA_AGENT_CLOSING` (it names `qa_verdict`).
   */
  qa?: boolean;
}

/** The closing paragraph: when to stop and how to write the answer. */
export const BROWSE_AGENT_CLOSING = `When the task is done, or when you are blocked (a CAPTCHA, a login or anti-bot wall, a missing page), stop calling tools and give your final answer in plain text. Before you stop, make sure the current tab shows the page that holds the answer (the results list, the filtered search, the forecast or the detail page you report from). If you went to another page after you found the answer, go back to the answer page first. Do not open other pages after that: the user sees the page you stop on. The final answer holds only facts you observed on the pages, the final URL, and what is missing or not completed. Do not add facts you did not see.`;

/** The system prompt of the browse subagent. */
export function buildBrowseAgentPrompt(opts: BuildBrowseAgentPromptOptions = {}): string {
  const qa = opts.qa === true;
  const principal = opts.principal ?? (qa ? QA_PRINCIPAL : "an assistant");
  const guidance = qa
    ? [BROWSE_GUIDANCE_CORE, QA_IRREVERSIBLE_LINE, ...(opts.guidanceBullets ?? [])].join("\n")
    : buildSubagentBrowserGuidance({ extraBullets: opts.guidanceBullets });
  return [
    `You are a browsing subagent working for ${principal}. The user message is your whole task. You do not see any earlier conversation. Work only in the browser with the browse tools. Do not ask questions: if the task is unclear, make the most reasonable choice and say so in your answer.`,
    guidance,
    ...(opts.sections ?? []),
    ...(qa ? [QA_PROMPT_SECTION] : []),
    qa ? QA_AGENT_CLOSING : BROWSE_AGENT_CLOSING,
  ].join("\n\n");
}
