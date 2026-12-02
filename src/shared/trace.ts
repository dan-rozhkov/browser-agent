// Browse run trace, format v1 (docs/specs/2026-10-20-browse-run-trace-design.md):
// types, constants and pure helpers. Zod-free, no imports except types, so the
// zod-free `agent/session` entry and any consumer (viewer, backend, desktop
// main) can use them. The recorder is in src/agent/traceRecorder.ts.
import type { QaCheck, QaResult } from "./qaTypes.js";
import type { FixtureEmulate, FixtureNetworkRule } from "../fixture/types.js";

export const BROWSE_TRACE_FORMAT = "sideform.browse-trace";
export const BROWSE_TRACE_VERSION = 1;

/** Valid trace ids. */
export const BROWSE_TRACE_ID = /^[A-Za-z0-9_-]{1,64}$/;
/** Valid published paths of trace assets: frames and DOM snapshots (`splitTraceAssets` makes them). */
export const BROWSE_TRACE_ASSET_PATH = /^(?:frames\/\d{1,4}\.(?:jpg|png|webp)|dom\/\d{1,4}\.(?:html|txt))$/;

export const BROWSE_TRACE_GOAL_MAX_CHARS = 4000;
export const BROWSE_TRACE_ANSWER_MAX_CHARS = 4000;
export const BROWSE_TRACE_ERROR_MAX_CHARS = 2000;
export const BROWSE_TRACE_OUTPUT_MAX_CHARS = 4000;
/** Strings longer than this are cut in the recorded `args`. */
export const BROWSE_TRACE_ARG_STRING_MAX_CHARS = 2000;

/** The body of a request in the log is cut to this many chars. */
export const BROWSE_TRACE_REQUEST_BODY_MAX_CHARS = 4000;
/** The url of a request in the log is cut to this many chars. */
export const BROWSE_TRACE_REQUEST_URL_MAX_CHARS = 2000;
const REQUEST_HEADER_VALUE_MAX_CHARS = 500;
const REQUEST_HEADERS_MAX = 60;

/** A step lists at most this many `actions`. */
export const BROWSE_TRACE_MAX_ACTIONS = 100;

/** One entry of a batched `browse_act`: an action that ran or was skipped. */
export interface BrowseTraceAction {
  /** `action` of the entry, "act" when missing. */
  action: string;
  ok: boolean;
  /** Capped at 2000 chars. */
  error?: string;
}

export interface BrowseTraceStep {
  /** 0-based, call order. */
  index: number;
  tool: string;
  /** Redacted. */
  args: unknown;
  startedAt: number;
  endedAt: number;
  ok: boolean;
  /** Capped at 2000 chars. */
  error?: string;
  /** JSON/text of the result with the image data removed, capped at 4000 chars. */
  output?: string;
  /**
   * A batched `browse_act`: one entry per action that ran (ok), and the one that stopped the batch (not ok).
   * Actions after it never ran and are not listed (a viewer counts them from `args.actions`). Absent when
   * the call failed before the batch ran, and for every other tool.
   */
  actions?: BrowseTraceAction[];
  /** Replayable actions of this step (docs/specs/2026-10-26-playwright-spec-export-design.md). Absent when recording was off, the step failed, or the tool does nothing replayable. */
  repro?: BrowseTraceReproAction[];
}

export interface BrowseTraceFrame {
  /** 0-based, unique in the trace. */
  id: number;
  /** Epoch ms. */
  at: number;
  /** The step the frame belongs to. */
  stepIndex?: number;
  kind: "step" | "screenshot" | "final";
  /** A data URL in memory; an asset path or URL after storage. */
  src: string;
  width?: number;
  height?: number;
}

/**
 * A DOM snapshot of a moment where the run went wrong (docs/specs/2026-10-26-trace-dom-snapshot-design.md).
 * `html`: a self-contained document (a page). `ax`: the accessibility/element list as text (a native app).
 */
export interface BrowseTraceDom {
  /** 0-based, unique in the trace. */
  id: number;
  /** Epoch ms. */
  at: number;
  stepIndex: number;
  kind: "html" | "ax";
  /** ax only: the step whose output the accessibility tree came from (it can be an earlier step than `stepIndex`). */
  sourceStepIndex?: number;
  /** `data:text/html;base64,...` (html) or `data:text/plain;base64,...` (ax) in memory; `dom/<id>.html` / `dom/<id>.txt` or a URL after storage. */
  src: string;
  /** Redacted. */
  url?: string;
  /** Capped at 300 chars. */
  title?: string;
  width?: number;
  height?: number;
  /** UTF-8 length of the stored text. */
  bytes: number;
}

export interface BrowseTraceLogEntry {
  at: number;
  stepIndex?: number;
  text: string;
}

/**
 * A Playwright locator, computed in the live page BEFORE the action
 * (docs/specs/2026-10-26-playwright-spec-export-design.md, "Locator").
 */
export type ReproLocator =
  | { kind: "testid"; value: string }
  | { kind: "attr"; name: "data-test" | "data-qa"; value: string }
  | { kind: "role"; role: string; name?: string }
  | { kind: "placeholder"; value: string }
  | { kind: "label"; value: string }
  | { kind: "alt"; value: string }
  | { kind: "text"; value: string }
  | { kind: "title"; value: string }
  | { kind: "css"; value: string };

/** Why a step cannot be replayed (the page script's reasons, plus the recorder's). */
export type ReproGapReason = "iframe" | "shadow" | "not-found" | "no-unique" | string;

/** What the controller adds to an `act` / `assert` result when `args.repro` is true (and `{ secret: true }` for a secret type without it). Never reaches the model. */
export interface ReproCapture {
  /** `act`: the target element. */
  locator?: ReproLocator;
  /** `act`: the element could not be named. */
  gap?: ReproGapReason;
  /** `act` select: the value of the chosen option. */
  value?: string;
  /**
   * `act` type: the text is a secret (a secret field: password, OTP, card; or text holding a known secret value); it
   * must not be recorded. Set with or without `repro` and also on a failed type: then the capture may hold only this.
   */
  secret?: true;
  /** `act` viewport: the size after the action. */
  viewport?: { width: number; height: number };
  /** `assert`: one entry per check, in order; null for a check without an `index`. */
  checks?: Array<{ locator: ReproLocator } | { gap: ReproGapReason } | null>;
}

/** The result key that carries a `ReproCapture`. */
export const REPRO_KEY = "__repro";

export type ReproOp = "goto" | "click" | "fill" | "select" | "press" | "hover" | "back" | "forward" | "reload" | "viewport" | "expect" | "gap";

/** One replayable action of a trace step. */
export interface BrowseTraceReproAction {
  op: ReproOp;
  locator?: ReproLocator;
  /** goto: redacted url. */
  url?: string;
  /** fill: the typed text. Absent when `secret`. */
  text?: string;
  secret?: true;
  /** select: the option value. */
  value?: string;
  /** press: the key. */
  key?: string;
  viewport?: { width: number; height: number };
  /** expect: the check as the agent gave it. */
  check?: QaCheck;
  /** expect: the live result in the run. */
  passed?: boolean;
  /** expect: why it failed in the run (the check's `actual`). */
  actual?: string;
  /** expect with an `index`: the element as a locator. */
  checkLocator?: ReproLocator;
  /** gap: why this step cannot be replayed. */
  gap?: ReproGapReason;
  /** goto: a secret query value was removed from `url` by redaction. */
  urlRedacted?: true;
  /** expect: the check could not run in the run (a tool error: invalid selector, refused value, ...). */
  error?: string;
  /** A short human text for the comment line. */
  note?: string;
}

/** A fixture step as the trace stores it: typed text of a secret field is not kept. */
export type ReproFixtureStep =
  | { action: "goto"; url: string; urlRedacted?: true }
  | { action: "click"; selector: string }
  | { action: "type"; selector: string; text?: string; secret?: true }
  | { action: "select"; selector: string; value: string }
  | { action: "press"; key: string; selector?: string }
  | { action: "waitFor"; selector: string; timeoutMs?: number }
  | { action: "wait"; ms: number };

/** A network mock rule as the trace stores it. */
export interface ReproNetworkRule extends FixtureNetworkRule {
  /** The rule cannot be exported (secret in the url, body too large or secret-looking). The renderer emits a GAP with this text. */
  gap?: string;
  /** A secret-named key of the body had its value replaced by "[redacted]". */
  bodyRedacted?: true;
  /** A secret header was removed. */
  headersRedacted?: true;
}

/** Run-level data of a Playwright export. */
export interface BrowseTraceRepro {
  setup?: {
    /** Network mocks of the QA setup. Bodies: secret-named keys lose their value; url and headers see `ReproNetworkRule`. */
    network?: ReproNetworkRule[];
    /** The fixture start url (redacted). The session runs the fixture instead of a pre-open, so there is no second goto. */
    url?: string;
    urlRedacted?: true;
    /** The fixture's deterministic steps on the main tab. */
    steps?: ReproFixtureStep[];
    /** The fixture opened this many extra tabs: not exported. */
    tabs?: number;
    emulate?: FixtureEmulate;
    /** The run started an Electron app: a Playwright web test cannot replay it. */
    app?: true;
    /** The setup had storage or cookies; they are NOT exported. */
    storage?: true;
  };
}

/** One network request of the run (docs/specs/2026-10-20-browse-run-trace-design.md, "v1 additions"). */
export interface BrowseTraceRequest {
  /** Epoch ms when the request started. */
  at: number;
  stepIndex?: number;
  method: string;
  /** Redacted (secret-looking query values), capped at 2000 chars. */
  url: string;
  /** CDP resource type, lower case: document, xhr, fetch, script, stylesheet, image, font, media, other... */
  type?: string;
  status?: number;
  /** Network error text (net::ERR_...). */
  error?: string;
  durationMs?: number;
  /** Encoded bytes received. */
  size?: number;
  mimeType?: string;
  /** Redacted. */
  requestHeaders?: Record<string, string>;
  /** Redacted. */
  responseHeaders?: Record<string, string>;
  /** fetch/xhr text responses only (json, text, xml, javascript, form), redacted, capped. */
  responseBody?: string;
  bodyTruncated?: boolean;
}

export interface BrowseTrace {
  format: typeof BROWSE_TRACE_FORMAT;
  version: typeof BROWSE_TRACE_VERSION;
  /** `BROWSE_TRACE_ID`. */
  id: string;
  /** Capped at 4000 chars. */
  goal: string;
  /** Epoch ms. */
  startedAt: number;
  endedAt: number;
  /** `BrowseAgentResult.status`. */
  status: string;
  /** Capped at 4000 chars. */
  answer?: string;
  /** Capped at 2000 chars. */
  error?: string;
  /** Free-form host labels, for example `{ browser: "cloud" }`. */
  labels?: Record<string, string>;
  steps: BrowseTraceStep[];
  frames: BrowseTraceFrame[];
  /** DOM snapshots of failed steps and failed `qa_assert` calls, when the recorder had a `captureDom` source. */
  doms?: BrowseTraceDom[];
  /** Console errors. */
  console: BrowseTraceLogEntry[];
  /** Failed requests (`<METHOD> <status|error> <origin><path>`). */
  network: BrowseTraceLogEntry[];
  qa?: QaResult;
  /** Every network request of the run, when the recorder had a `requests` source. */
  requests?: BrowseTraceRequest[];
  /** How many entries the recorder's caps left out. */
  dropped?: { steps?: number; frames?: number; console?: number; network?: number; requests?: number; doms?: number };
  /** Present when the run was recorded for a Playwright export (`repro` on steps). */
  repro?: BrowseTraceRepro;
}

/** Cuts `text` to `max` chars. */
export function capTraceText(text: string, max: number): string {
  return text.length > max ? text.slice(0, max) : text;
}

const SECRET_KEY = /pass(word)?|secret|token|api[-_]?key|otp|cvv|card/i;
/** Words in the target of a type/fill action that mark a secret field (a password, a code, a card number). Over-matching is on purpose: a redacted search query costs less than a leaked password. */
const SECRET_FIELD = /pass|pwd|secret|otp|one.?time|code|pin|cvv|cvc|card|token|key|ssn/i;
const TARGET_KEYS = ["target", "element", "label", "selector", "name", "placeholder"] as const;
const TYPED_ACTIONS: readonly string[] = ["type", "fill"];
const FOCUS_ACTIONS: readonly string[] = ["click", "focus"];
const MAX_ARG_DEPTH = 8;

/** What a redactor remembers between calls: whether the field the last click/focus/type went to looked like a secret. */
export interface TraceRedactionState {
  secretFocus: boolean;
}

/**
 * `redactTraceArgs` with memory, for one run. `typedSecret` is true when a typed text was redacted because it
 * goes into a secret-looking field: a screenshot of the page would show it, so the recorder takes no frame for that step.
 */
export function redactTraceArgsTracked(args: unknown, state: TraceRedactionState): { value: unknown; typedSecret: boolean } {
  let typedSecret = false;
  const visit = (value: unknown, depth: number): unknown => {
    if (typeof value === "string") return capTraceText(value, BROWSE_TRACE_ARG_STRING_MAX_CHARS);
    if (!value || typeof value !== "object") return value;
    if (depth >= MAX_ARG_DEPTH) return Array.isArray(value) ? [] : {};
    if (Array.isArray(value)) return value.map((v) => visit(v, depth + 1));
    const record = value as Record<string, unknown>;
    const names = TARGET_KEYS.map((k) => record[k]).filter((v): v is string => typeof v === "string");
    const named = names.length > 0;
    const matches = names.some((n) => SECRET_FIELD.test(n));
    const action = typeof record.action === "string" ? record.action : undefined;
    let secretField = record.inputType === "password" || record.type === "password";
    if (action !== undefined && TYPED_ACTIONS.includes(action)) {
      // Typing without a target goes into the field the last click/focus (or type) reached.
      // With no target, index or element it goes into whatever has focus, and a Tab or other key may have
      // moved the focus since the last click: the field is unknown, so a blind type is always redacted.
      const atPoint = typeof record.x === "number" && typeof record.y === "number";
      const blind = !named && record.index == null;
      secretField ||= named ? matches : state.secretFocus || atPoint || blind;
      state.secretFocus = named ? matches : state.secretFocus;
      // Typing at a point clicks the field first: its name is unknown.
      if (!named && atPoint) state.secretFocus = true;
    } else if (action !== undefined && FOCUS_ACTIONS.includes(action)) {
      // A click by index moves the focus to a field we cannot name: the memory resets.
      state.secretFocus = named && matches;
      // A click at a point lands in a field we cannot name: treat the focus as a possible secret.
      if (!named && typeof record.x === "number" && typeof record.y === "number") state.secretFocus = true;
    }
    const out: Record<string, unknown> = {};
    for (const [key, v] of Object.entries(record)) {
      if (secretField && (key === "text" || key === "value") && typeof v === "string") {
        typedSecret = true;
        out[key] = "[redacted]";
      } else {
        out[key] = SECRET_KEY.test(key) ? "[redacted]" : visit(v, depth + 1);
      }
    }
    return out;
  };
  const value = visit(args, 0);
  return { value, typedSecret };
}

/**
 * The default redaction of tool `args`. Returns a copy; strings over 2000 chars are cut. Depth is bounded, so an
 * odd value cannot loop.
 * - The value of every object key that matches /pass(word)?|secret|token|api[-_]?key|otp|cvv|card/i becomes "[redacted]".
 * - Typed text: in an object with `action` "type" or "fill" (a `browse_act` call, also each entry of `actions`),
 *   `text` and `value` become "[redacted]" when its `target`, `element`, `label`, `selector`, `name` or `placeholder`
 *   matches /pass|pwd|secret|otp|one.?time|code|pin|cvv|cvc|card|token|key|ssn/i, or when the object has
 *   `inputType` or `type` "password". Other typed text (a search query) stays.
 * - A blind type (no target, element or index, so it goes into whatever has focus) or a type at `x` and `y` is
 *   always redacted, in both this stateless function and `redactTraceArgsTracked`: the focused field is unknown.
 * - Only `redactTraceArgsTracked` (the recorder's default) has memory: a type with an `index` but no name is
 *   redacted after a click on a secret field. In this stateless function such a call stays visible, as it has no word to match.
 */
export function redactTraceArgs(args: unknown): unknown {
  return redactTraceArgsTracked(args, { secretFocus: false }).value;
}

const SECRET_HEADER = /^(authorization|proxy-authorization|cookie|set-cookie|x-api-key|x-auth-token|x-csrf-token)$/i;
const SECRET_PART = new Set(["session", "sid", "auth", "code", "sig", "signature"]);
const REDACTED = "[redacted]";

/**
 * The one key rule of the request log (body keys, header names, query params): the args rule (`SECRET_KEY`, a
 * substring), or a name that has `session`, `sid`, `auth`, `code`, `sig` or `signature` as a whole part. Parts are
 * split at `_`, `-`, `.` and camelCase boundaries: `sessionId`, `x-session-id`, `auth`, `code` match; `zipcode`,
 * `author`, `design` do not.
 */
function isSecretName(name: string): boolean {
  if (SECRET_KEY.test(name) || /^(session|signature)/i.test(name)) return true;
  return name.split(/[_\-.\s]+|(?<=[a-z0-9])(?=[A-Z])/).some((part) => SECRET_PART.has(part.toLowerCase()));
}

/**
 * The secret-name rules as plain data, for the CAPTURE_JS page script (`controller/pageScripts.ts`), which cannot
 * import code: it rebuilds `SECRET_KEY`, `SECRET_FIELD` and `isSecretName` from these, so the page and the host
 * keep one rule.
 */
export const TRACE_SECRET_RULES = { key: SECRET_KEY.source, field: SECRET_FIELD.source, parts: [...SECRET_PART] } as const;

/** True when `name` is a secret-named key, header or query param (the one key rule of the request log). */
export function isSecretKeyName(name: string): boolean {
  return isSecretName(name);
}

/** True when the typed text of a field named `name` (a selector, a label) must not be stored: the `SECRET_FIELD` rule. */
export function isSecretFieldName(name: string): boolean {
  return SECRET_FIELD.test(name);
}

/** True when `text` holds a secret-looking word (the args key rule, anywhere in the text). */
export function hasSecretWord(text: string): boolean {
  return SECRET_KEY.test(text);
}

/** True when a header name is secret (the request-log rule). */
export function isSecretHeaderName(name: string): boolean {
  return SECRET_HEADER.test(name) || isSecretName(name);
}

function paramsHaveSecret(params: string): boolean {
  return params.split("&").some((part) => {
    const eq = part.indexOf("=");
    if (eq < 0) return false;
    let name = part.slice(0, eq);
    try {
      name = decodeURIComponent(name);
    } catch {
      // keep the raw name
    }
    return isSecretName(name);
  });
}

/** True when `redactTraceUrl` would change `url` for a secret reason: userinfo, or a secret-named query or fragment param. (The length cap does not count.) */
export function urlHasSecret(url: string): boolean {
  const hash = url.indexOf("#");
  const base = hash < 0 ? url : url.slice(0, hash);
  if (/^[a-z][a-z0-9+.-]*:\/\/[^/?#@]*@/i.test(base)) return true;
  const q = base.indexOf("?");
  if (q >= 0 && paramsHaveSecret(base.slice(q + 1))) return true;
  const frag = hash < 0 ? "" : url.slice(hash);
  return frag.includes("=") && paramsHaveSecret(frag.slice(1));
}

/** `a=1&b=2` with the value of each secret-named param replaced. */
function redactParams(params: string): string {
  return params
    .split("&")
    .map((part) => {
      const eq = part.indexOf("=");
      if (eq < 0) return part;
      let name = part.slice(0, eq);
      try {
        name = decodeURIComponent(name);
      } catch {
        // keep the raw name
      }
      return isSecretName(name) ? `${part.slice(0, eq + 1)}${REDACTED}` : part;
    })
    .join("&");
}

/** Redacts the userinfo and the secret-looking query values (and fragment params) of a url, then caps it. */
export function redactTraceUrl(url: string): string {
  return capTraceText(redactUrlSecrets(url), BROWSE_TRACE_REQUEST_URL_MAX_CHARS);
}

/** `redactTraceUrl` without the length cap (for urls inside HTML and CSS, which must not be cut). */
export function redactUrlSecrets(url: string): string {
  const hash = url.indexOf("#");
  // `user:pass@` in front of the host goes.
  const base = (hash < 0 ? url : url.slice(0, hash)).replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/?#@]*@/i, "$1");
  const frag = hash < 0 ? "" : url.slice(hash);
  const q = base.indexOf("?");
  const out = q < 0 ? base : `${base.slice(0, q + 1)}${redactParams(base.slice(q + 1))}`;
  // A fragment that looks like `#access_token=...&x=1` is redacted the same way.
  const fragOut = frag.includes("=") ? `#${redactParams(frag.slice(1))}` : frag;
  return out + fragOut;
}

/** Every `url(...)` and `@import` url in CSS text goes through the url redaction. `data:` and `#fragment` urls stay. */
export function redactCssUrls(css: string): string {
  const fix = (u: string): string => redactUrlSecrets(u).replace(/"/g, "%22");
  return css
    .replace(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^)"'\s][^)]*?))\s*\)/gi, (m, a?: string, b?: string, c?: string) => {
      const u = (a ?? b ?? c ?? "").trim();
      if (!u || u.startsWith("#") || /^data:/i.test(u)) return m;
      return `url("${fix(u)}")`;
    })
    .replace(/@import\s+(?:"([^"]*)"|'([^']*)')/gi, (m, a?: string, b?: string) => {
      const u = (a ?? b ?? "").trim();
      return !u || /^data:/i.test(u) ? m : `@import url("${fix(u)}")`;
    });
}

/** Headers whose value is a url (a query in it can hold a token). */
const URL_HEADER = /^(referer|location|content-location|origin)$/i;

function redactHeaders(headers: unknown): Record<string, string> | undefined {
  if (!isObject(headers)) return undefined;
  const out: Record<string, string> = {};
  let n = 0;
  for (const [name, value] of Object.entries(headers)) {
    if (n >= REQUEST_HEADERS_MAX) break;
    if (typeof value !== "string") continue;
    const isUrl = URL_HEADER.test(name) || /^https?:\/\//i.test(value);
    out[name] = SECRET_HEADER.test(name) || isSecretName(name) ? REDACTED : capTraceText(isUrl ? redactTraceUrl(value) : value, REQUEST_HEADER_VALUE_MAX_CHARS);
    n++;
  }
  return out;
}

function redactJsonKeys(value: unknown, depth: number): unknown {
  if (!value || typeof value !== "object") return value;
  if (depth >= MAX_ARG_DEPTH) return Array.isArray(value) ? [] : {};
  if (Array.isArray(value)) return value.map((v) => redactJsonKeys(v, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [key, v] of Object.entries(value)) out[key] = isSecretName(key) ? REDACTED : redactJsonKeys(v, depth + 1);
  return out;
}

const UNPARSED_BODY = "[redacted: unparsed body with a secret-looking key]";

/**
 * Redacts a text body. JSON (after a BOM and an anti-XSSI prefix): secret-named keys lose their whole subtree. Form
 * bodies: secret-named fields. Any other text (cut JSON, JSONP, script, plain text) that has a secret-looking word
 * anywhere is replaced as a whole; else it is kept. Then caps it.
 */
function redactBody(body: string, mimeType: string | undefined, alreadyCut: boolean): { text: string; truncated: boolean } {
  const cleaned = body.replace(/^\uFEFF/, "").replace(/^\)\]\}',?\s*/, "").trim();
  let text: string | undefined;
  try {
    if (cleaned !== "") text = JSON.stringify(redactJsonKeys(JSON.parse(cleaned), 0));
  } catch {
    // Not JSON.
  }
  if (text === undefined) {
    if (mimeType !== undefined && /x-www-form-urlencoded/i.test(mimeType)) text = redactParams(body);
    else if (SECRET_KEY.test(body)) return { text: UNPARSED_BODY, truncated: false };
    else text = body;
  }
  const cut = text.length > BROWSE_TRACE_REQUEST_BODY_MAX_CHARS;
  return { text: capTraceText(text, BROWSE_TRACE_REQUEST_BODY_MAX_CHARS), truncated: cut || alreadyCut };
}

/**
 * Turns a raw request entry (the controller's `PageRequestEntry`, or the JSON of one) into a trace entry: the url,
 * header values and body are redacted and capped. Returns undefined for a value that is not a request (no finite
 * `at`, no string `method` or `url`). Never throws.
 * - Headers named authorization, proxy-authorization, cookie, set-cookie, x-api-key, x-auth-token, x-csrf-token or
 *   matching the args key rule: "[redacted]". Values are cut to 500 chars, at most 60 headers.
 * - Header values that are urls (`referer`, `location`, `content-location`, `origin`, or any absolute http(s) value) go
 *   through `redactTraceUrl`.
 * - Url: `user:pass@` is removed; query (and fragment) params with a secret name (`isSecretName`) are "[redacted]".
 * - A JSON `body` is parsed, a secret-named key loses its whole subtree and it is stringified again. A body that is not
 *   JSON and has a secret-looking word (the args key rule) anywhere is replaced by a fixed text; a form body keeps
 *   its field redaction; other text is kept. Cut to `BROWSE_TRACE_REQUEST_BODY_MAX_CHARS`; `bodyTruncated` is set
 *   when anything was cut.
 */
export function redactTraceRequest(raw: unknown): BrowseTraceRequest | undefined {
  try {
    if (!isObject(raw) || !isNum(raw.at) || !isStr(raw.method) || !isStr(raw.url)) return undefined;
    const out: BrowseTraceRequest = { at: raw.at, method: capTraceText(raw.method, 16), url: redactTraceUrl(raw.url) };
    if (isStr(raw.type)) out.type = capTraceText(raw.type.toLowerCase(), 32);
    if (isNum(raw.status)) out.status = raw.status;
    if (isStr(raw.error)) out.error = capTraceText(raw.error, BROWSE_TRACE_ERROR_MAX_CHARS);
    if (isNum(raw.durationMs)) out.durationMs = raw.durationMs;
    if (isNum(raw.size)) out.size = raw.size;
    if (isStr(raw.mimeType)) out.mimeType = capTraceText(raw.mimeType, 200);
    const reqHeaders = redactHeaders(raw.requestHeaders);
    if (reqHeaders) out.requestHeaders = reqHeaders;
    const resHeaders = redactHeaders(raw.responseHeaders);
    if (resHeaders) out.responseHeaders = resHeaders;
    const body = isStr(raw.body) ? raw.body : isStr(raw.responseBody) ? raw.responseBody : undefined;
    if (body !== undefined) {
      const { text, truncated } = redactBody(body, out.mimeType, raw.bodyTruncated === true);
      out.responseBody = text;
      if (truncated) out.bodyTruncated = true;
    } else if (raw.bodyTruncated === true) out.bodyTruncated = true;
    return out;
  } catch {
    return undefined;
  }
}

const DATA_URL = /^data:image\/(jpeg|png|webp);base64,/i;
const DOM_HTML_PREFIX = "data:text/html;base64,";
const DOM_TEXT_PREFIX = "data:text/plain;base64,";

/** UTF-8 bytes as base64. Chunked, so a big text cannot overflow the argument limit of `String.fromCharCode`. Works in browsers and Node (no `Buffer`). */
export function utf8BytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return globalThis.btoa(binary);
}

/** UTF-8 text as base64. */
export function utf8ToBase64(text: string): string {
  return utf8BytesToBase64(new TextEncoder().encode(text));
}

/** `data:text/html;base64,...` for an html DOM, `data:text/plain;base64,...` for an ax DOM, from the already encoded UTF-8 bytes. */
export function domBytesToDataUrl(kind: BrowseTraceDom["kind"], bytes: Uint8Array): string {
  return (kind === "html" ? DOM_HTML_PREFIX : DOM_TEXT_PREFIX) + utf8BytesToBase64(bytes);
}

/** `data:text/html;base64,...` for an html DOM, `data:text/plain;base64,...` for an ax DOM. */
export function domTextToDataUrl(kind: BrowseTraceDom["kind"], text: string): string {
  return domBytesToDataUrl(kind, new TextEncoder().encode(text));
}

/**
 * Moves data-URL frames and DOM snapshots out of the manifest. `frame.src` becomes
 * `frames/<id>.<ext>`; a `data:text/html;base64,` DOM (kind html) becomes `dom/<id>.html`, a
 * `data:text/plain;base64,` DOM (kind ax) `dom/<id>.txt`. Both are stored as `text/plain; charset=utf-8`
 * (never as HTML; the viewer renders the text in a sandboxed iframe). The prefix match ignores case. A source that is not such a data URL is left as it is.
 * Returns a copy; the input is not changed.
 */
export function splitTraceAssets(trace: BrowseTrace): { manifest: BrowseTrace; assets: { path: string; dataUrl: string; contentType: string }[] } {
  const assets: { path: string; dataUrl: string; contentType: string }[] = [];
  const frames = trace.frames.map((frame) => {
    const match = DATA_URL.exec(frame.src);
    if (!match) return { ...frame };
    const type = match[1]!.toLowerCase();
    const path = `frames/${frame.id}.${type === "jpeg" ? "jpg" : type}`;
    assets.push({ path, dataUrl: frame.src, contentType: `image/${type}` });
    return { ...frame, src: path };
  });
  if (!trace.doms) return { manifest: { ...trace, frames }, assets };
  const doms = trace.doms.map((dom) => {
    // Prefix match ignores case (as `isDomSrc` does); the stored header is normalised to lower case.
    const html = dom.kind === "html" && dom.src.slice(0, DOM_HTML_PREFIX.length).toLowerCase() === DOM_HTML_PREFIX;
    const text = dom.kind === "ax" && dom.src.slice(0, DOM_TEXT_PREFIX.length).toLowerCase() === DOM_TEXT_PREFIX;
    if (!html && !text) return { ...dom };
    const path = `dom/${dom.id}.${html ? "html" : "txt"}`;
    const prefix = html ? DOM_HTML_PREFIX : DOM_TEXT_PREFIX;
    // Both kinds are stored as text/plain: a stored file must never be served as HTML. The viewer reads it as text.
    assets.push({ path, dataUrl: prefix + dom.src.slice(prefix.length), contentType: "text/plain; charset=utf-8" });
    return { ...dom, src: path };
  });
  return { manifest: { ...trace, frames, doms }, assets };
}

/** Maps each `frame.src` and each `doms[].src` through `resolve` (for a stored manifest). Returns a copy. (The name predates DOM snapshots.) */
export function mapTraceFrames(trace: BrowseTrace, resolve: (src: string) => string): BrowseTrace {
  return {
    ...trace,
    frames: trace.frames.map((frame) => ({ ...frame, src: resolve(frame.src) })),
    ...(trace.doms ? { doms: trace.doms.map((dom) => ({ ...dom, src: resolve(dom.src) })) } : {}),
  };
}

const MAX_ENTRIES = 2000;
const SAFE_SRC = /^(?:data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/=]+|https:\/\/[^\s]+|http:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?(?:[/?#][^\s]*)?)$/i;
/** A frame source a consumer may put into an `<img>`: an image data URL, a stored asset path, an `https:` URL, or `http://localhost` / `127.0.0.1`. */
function isFrameSrc(src: string): boolean {
  return /^frames\//.test(src) ? BROWSE_TRACE_ASSET_PATH.test(src) : !/^dom\//i.test(src) && SAFE_SRC.test(src);
}

const WEB_SRC = /^(?:https:\/\/[^\s]+|http:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?(?:[/?#][^\s]*)?)$/i;
/** A DOM source of `kind`: a matching data URL, an asset path with the right extension, an `https:` URL or `http://localhost`. */
function isDomSrc(src: string, kind: string): boolean {
  if (kind === "html") return /^data:text\/html;base64,[A-Za-z0-9+/=]*$/i.test(src) || /^dom\/\d{1,4}\.html$/.test(src) || WEB_SRC.test(src);
  return /^data:text\/plain;base64,[A-Za-z0-9+/=]*$/i.test(src) || /^dom\/\d{1,4}\.txt$/.test(src) || WEB_SRC.test(src);
}

const FRAME_KINDS: readonly string[] = ["step", "screenshot", "final"];

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const isStr = (v: unknown): v is string => typeof v === "string";
const optNum = (v: unknown) => v === undefined || isNum(v);
const optStr = (v: unknown) => v === undefined || isStr(v);

const isStrRecord = (v: unknown) => isObject(v) && Object.values(v).every(isStr);
const isAction = (a: unknown) => isObject(a) && isStr(a.action) && typeof a.ok === "boolean" && optStr(a.error);

function listProblem(name: string, list: unknown, check: (entry: Record<string, unknown>) => boolean): string | undefined {
  if (!Array.isArray(list)) return `${name}: expected an array`;
  if (list.length > MAX_ENTRIES) return `${name}: too many entries`;
  for (const [i, entry] of list.entries()) {
    if (!isObject(entry) || !check(entry)) return `${name}[${i}]: invalid`;
  }
  return undefined;
}

/** `doms[].id` is an integer 0..9999 and unique; `doms[].url`, when present, is an `http:` or `https:` URL. */
function domsProblem(doms: unknown): string | undefined {
  if (!Array.isArray(doms)) return undefined;
  const seen = new Set<number>();
  for (const [i, d] of doms.entries()) {
    const dom = d as Record<string, unknown>;
    const id = dom.id as number;
    if (!Number.isInteger(id) || id < 0 || id > 9999) return `doms[${i}]: id must be an integer 0..9999`;
    if (seen.has(id)) return `doms[${i}]: duplicate id`;
    seen.add(id);
    if (dom.url !== undefined) {
      let ok = false;
      try {
        const proto = new URL(dom.url as string).protocol;
        ok = proto === "http:" || proto === "https:";
      } catch {
        // not a URL
      }
      if (!ok) return `doms[${i}]: url must be an http or https URL`;
    }
  }
  return undefined;
}

/**
 * Structural check of an unknown JSON value (the trust boundary of every
 * consumer): `format`, `version`, `id`, the arrays and their entry fields. A `frame.src` must be an image data
 * URL (jpeg, png, webp), an asset path (`BROWSE_TRACE_ASSET_PATH`), an `https:` URL or `http://localhost`;
 * anything else (`javascript:`, `file:`, another data type) is an error. A `doms[].src` follows the same rule for its kind:
 * a matching `text/html` (html) or `text/plain` (ax) data URL, `dom/<n>.html` / `dom/<n>.txt`, an `https:` URL or `http://localhost`.
 * A `doms[].id` is an integer 0..9999, unique; a `doms[].url` is `http:` or `https:`.
 * A trace without `doms` (older) parses as before.
 * Extra fields (for example a stored `owner`) are kept. Returns the same value
 * typed as a trace, or an error text.
 */
export function parseBrowseTrace(value: unknown): { trace: BrowseTrace } | { error: string } {
  if (!isObject(value)) return { error: "trace: expected an object" };
  if (value.format !== BROWSE_TRACE_FORMAT) return { error: `format: expected "${BROWSE_TRACE_FORMAT}"` };
  if (value.version !== BROWSE_TRACE_VERSION) return { error: `version: expected ${BROWSE_TRACE_VERSION}` };
  if (!isStr(value.id) || !BROWSE_TRACE_ID.test(value.id)) return { error: "id: invalid" };
  if (!isStr(value.goal)) return { error: "goal: expected a string" };
  if (!isNum(value.startedAt) || !isNum(value.endedAt)) return { error: "startedAt, endedAt: expected numbers" };
  if (!isStr(value.status)) return { error: "status: expected a string" };
  if (!optStr(value.answer) || !optStr(value.error)) return { error: "answer, error: expected strings" };
  if (value.labels !== undefined && (!isObject(value.labels) || !Object.values(value.labels).every(isStr))) return { error: "labels: expected string values" };
  if (value.qa !== undefined && (!isObject(value.qa) || !isStr(value.qa.outcome) || !Array.isArray(value.qa.steps))) return { error: "qa: invalid" };
  if (value.qa !== undefined && value.qa.unmatchedMocks !== undefined && !(Array.isArray(value.qa.unmatchedMocks) && value.qa.unmatchedMocks.every((m) => isObject(m) && isStr(m.url) && optStr(m.method)))) return { error: "qa.unmatchedMocks: invalid" };
  if (value.dropped !== undefined && (!isObject(value.dropped) || !Object.values(value.dropped).every(isNum))) return { error: "dropped: expected numbers" };
  const problem =
    listProblem("steps", value.steps, (s) => isNum(s.index) && isStr(s.tool) && isNum(s.startedAt) && isNum(s.endedAt) && typeof s.ok === "boolean" && optStr(s.error) && optStr(s.output) && (s.actions === undefined || (Array.isArray(s.actions) && s.actions.length <= BROWSE_TRACE_MAX_ACTIONS && s.actions.every(isAction)))) ??
    listProblem("frames", value.frames, (f) => isNum(f.id) && isNum(f.at) && optNum(f.stepIndex) && isStr(f.kind) && FRAME_KINDS.includes(f.kind) && isStr(f.src) && isFrameSrc(f.src) && optNum(f.width) && optNum(f.height)) ??
    (value.doms === undefined
      ? undefined
      : listProblem("doms", value.doms, (d) => isNum(d.id) && isNum(d.at) && isNum(d.stepIndex) && isStr(d.kind) && (d.kind === "html" || d.kind === "ax") && isStr(d.src) && isDomSrc(d.src, d.kind) && (d.sourceStepIndex === undefined || (Number.isInteger(d.sourceStepIndex) && (d.sourceStepIndex as number) >= 0)) && optStr(d.url) && optStr(d.title) && optNum(d.width) && optNum(d.height) && isNum(d.bytes))) ??
    domsProblem(value.doms) ??
    listProblem("console", value.console, (e) => isNum(e.at) && optNum(e.stepIndex) && isStr(e.text)) ??
    listProblem("network", value.network, (e) => isNum(e.at) && optNum(e.stepIndex) && isStr(e.text)) ??
    (value.requests === undefined
      ? undefined
      : listProblem(
          "requests",
          value.requests,
          (r) =>
            isNum(r.at) && optNum(r.stepIndex) && isStr(r.method) && isStr(r.url) && optStr(r.type) && optNum(r.status) && optStr(r.error) && optNum(r.durationMs) && optNum(r.size) && optStr(r.mimeType) &&
            (r.requestHeaders === undefined || isStrRecord(r.requestHeaders)) && (r.responseHeaders === undefined || isStrRecord(r.responseHeaders)) && optStr(r.responseBody) && (r.bodyTruncated === undefined || typeof r.bodyTruncated === "boolean"),
        ));
  if (problem) return { error: problem };
  return { trace: value as unknown as BrowseTrace };
}

// ---- Known secret values: typed text of browse_act calls (trace recorder and QA step trail) ----

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

/** `args` with `text`/`value` of a typed entry replaced by "[redacted]" (a copy; `args` itself when it is not an object). */
export function withTypedTextRedacted(args: unknown): unknown {
  if (!isPlainObject(args)) return args;
  const out: Record<string, unknown> = { ...args };
  for (const key of ["text", "value"] as const) if (typeof out[key] === "string") out[key] = "[redacted]";
  return out;
}

/** Fail closed for a `browse_act` step still open at `finish()` (its capture never came): every typed text leaves the args. */
export function withAllTypedTextRedacted(args: unknown): unknown {
  if (!isPlainObject(args)) return args;
  if (Array.isArray(args.actions)) {
    return { ...args, actions: args.actions.map((a) => (isPlainObject(a) && a.action === "type" ? withTypedTextRedacted(a) : a)) };
  }
  return args.action === "type" ? withTypedTextRedacted(args) : args;
}

/**
 * Known secret values spec, for one finished `browse_act`. A typed action loses its text in the recorded args when
 * - the controller capture marks it secret (`ReproCapture.secret`: a secret field, text holding a known secret value,
 *   a one-time code / card field): `secret: true`, and the step then gets no frame or DOM; or
 * - it has no controller result to say it is not (fail closed, `secret` stays false): a single `type` whose step
 *   failed or threw, and a batch entry at or after the one the batch stopped at (or every entry when the batch was
 *   refused before it started, or threw).
 * A successful type without the mark keeps its text.
 */
export function redactTypedTextOfAct(
  input: unknown,
  args: unknown,
  capture: unknown,
  outcome: { failed: boolean; completed?: number },
): { args: unknown; secret: boolean; changed: boolean } {
  if (!isPlainObject(input)) return { args, secret: false, changed: false };
  const cap = isPlainObject(capture) ? capture : {};
  if (Array.isArray(input.actions)) {
    const caps = Array.isArray(cap.batch) ? cap.batch : [];
    const redList = isPlainObject(args) && Array.isArray(args.actions) ? args.actions : undefined;
    const ran = outcome.completed ?? 0;
    let secret = false;
    let changed = false;
    const nextList = redList ? [...redList] : undefined;
    input.actions.forEach((entry, i) => {
      if (!isPlainObject(entry) || entry.action !== "type") return;
      const c = caps[i];
      const marked = isPlainObject(c) && c.secret === true;
      if (marked) secret = true;
      if (!marked && i < ran) return;
      if (nextList && i < nextList.length) {
        const next = withTypedTextRedacted(nextList[i]);
        if (JSON.stringify(next) !== JSON.stringify(nextList[i])) changed = true;
        nextList[i] = next;
      }
    });
    if (!changed) return { args, secret, changed: false };
    return { args: isPlainObject(args) ? { ...args, actions: nextList } : args, secret, changed: true };
  }
  if (input.action !== "type") return { args, secret: false, changed: false };
  const secret = cap.secret === true;
  if (!secret && !outcome.failed) return { args, secret: false, changed: false };
  const next = withTypedTextRedacted(args);
  return { args: next, secret, changed: JSON.stringify(next) !== JSON.stringify(args) };
}

