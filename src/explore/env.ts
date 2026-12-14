// Models from environment variables, through an OpenAI-compatible provider (OpenRouter by default).
import type { LanguageModel } from "ai";

export const EXPLORE_DEFAULT_BASE_URL = "https://openrouter.ai/api/v1";
export const EXPLORE_DEFAULT_MODEL = "deepseek/deepseek-v4.1-flash";
/**
 * The QA judge on OpenRouter when `BROWSER_AGENT_JUDGE_MODEL` is unset: a model of another family than the
 * acting model, so the two do not share blind spots. Cheap, with structured outputs.
 */
export const EXPLORE_DEFAULT_JUDGE_MODEL = "openai/gpt-6-luna";
/** `BROWSER_AGENT_JUDGE_MODEL=off` (any case) runs without a judge. */
export const JUDGE_OFF = "off";

export interface EnvModels {
  /** The acting and planning model. Absent when no API key is set. */
  model?: LanguageModel;
  /**
   * The QA judge. Absent without a key, with `BROWSER_AGENT_JUDGE_MODEL=off`, or on another base URL than
   * OpenRouter when `BROWSER_AGENT_JUDGE_MODEL` is unset.
   */
  judge?: LanguageModel;
  modelId?: string;
  judgeId?: string;
  /**
   * Provider options for the acting model's requests: reasoning off for OpenRouter (the browse agent
   * wants a non-reasoning model). Absent for other base URLs.
   */
  providerOptions?: Record<string, Record<string, unknown>>;
}

/**
 * Reads the models from `env`:
 * - `BROWSER_AGENT_BASE_URL` (default https://openrouter.ai/api/v1)
 * - `BROWSER_AGENT_API_KEY`, else `OPENROUTER_API_KEY`. No key: `model` is undefined.
 * - `BROWSER_AGENT_MODEL` (default "deepseek/deepseek-v4.1-flash")
 * - `BROWSER_AGENT_JUDGE_MODEL`: the QA judge. Unset or empty: "openai/gpt-6-luna" on OpenRouter, none on
 *   another base URL (the default id is OpenRouter's). `off`: no judge.
 *
 * Imports `@ai-sdk/openai-compatible` (an optional peer) only when a key is set; a missing package throws.
 * The key never appears in the result or in an error message.
 */
export async function modelFromEnv(env: NodeJS.ProcessEnv = process.env): Promise<EnvModels> {
  const apiKey = nonEmpty(env.BROWSER_AGENT_API_KEY) ?? nonEmpty(env.OPENROUTER_API_KEY);
  const modelId = nonEmpty(env.BROWSER_AGENT_MODEL) ?? EXPLORE_DEFAULT_MODEL;
  if (!apiKey) return {};
  const baseURL = nonEmpty(env.BROWSER_AGENT_BASE_URL) ?? EXPLORE_DEFAULT_BASE_URL;
  const openrouter = isOpenRouter(baseURL);
  const judgeSetting = nonEmpty(env.BROWSER_AGENT_JUDGE_MODEL);
  const judgeId = judgeSetting?.toLowerCase() === JUDGE_OFF ? undefined : (judgeSetting ?? (openrouter ? EXPLORE_DEFAULT_JUDGE_MODEL : undefined));
  let createOpenAICompatible: typeof import("@ai-sdk/openai-compatible").createOpenAICompatible;
  try {
    ({ createOpenAICompatible } = await import("@ai-sdk/openai-compatible"));
  } catch {
    throw new Error("modelFromEnv: the package @ai-sdk/openai-compatible is not installed (npm i @ai-sdk/openai-compatible)");
  }
  const name = openrouter ? "openrouter" : "openaiCompatible";
  // Structured outputs on: without it the provider sends no JSON schema, and the planner's and the
  // tester's structured answers (scenarios, the assert coverage question) do not match their schemas.
  const provider = createOpenAICompatible({ name, baseURL, apiKey, supportsStructuredOutputs: true });
  return {
    model: provider(modelId),
    modelId,
    ...(judgeId ? { judge: provider(judgeId), judgeId } : {}),
    ...(openrouter ? { providerOptions: { openrouter: { reasoning: { effort: "none" } } } } : {}),
  };
}

function nonEmpty(value: string | undefined): string | undefined {
  const v = value?.trim();
  return v ? v : undefined;
}

function isOpenRouter(baseURL: string): boolean {
  try {
    return new URL(baseURL).hostname.endsWith("openrouter.ai");
  } catch {
    return false;
  }
}
