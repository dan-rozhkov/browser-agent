// Runs cached steps with Playwright, without a model
// (docs/specs/2026-12-13-agent-test-steps-design.md, "Replay"). Locators resolve
// the way `src/shared/playwrightSpec.ts` renders them, so a cached step and an
// exported spec do the same thing. Playwright is reached through the test's own
// `Page` (type-only import).
import type { Locator, Page } from "playwright-core";
import type { QaCheck } from "../shared/qaTypes.js";
import { PLAYWRIGHT_ARIA_ROLES } from "../shared/playwrightSpec.js";
import type { BrowseTraceReproAction, ReproLocator } from "../shared/trace.js";
import type { CachedCheck } from "./cache.js";

/** Default per-action (and per-assert) timeout of a replay. */
export const REPLAY_TIMEOUT_MS = 5_000;

/** The ops a cached `act` may hold. */
export const REPLAY_ACT_OPS: ReadonlySet<string> = new Set(["goto", "click", "fill", "select", "press", "hover", "back", "forward", "reload", "viewport"]);
/** The check types a cached `assert` may hold. */
export const REPLAY_CHECK_TYPES: ReadonlySet<string> = new Set(["text", "element", "value", "count", "url"]);

/** The Playwright locator of a recorded `ReproLocator`; throws for a shape it cannot resolve. */
export function resolveLocator(page: Page, l: ReproLocator): Locator {
  switch (l.kind) {
    case "testid":
      return page.getByTestId(l.value);
    case "attr":
      return page.locator(`[${l.name}="${l.value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"]`);
    case "role":
      if (!PLAYWRIGHT_ARIA_ROLES.has(l.role)) throw new Error(`unknown role ${l.role}`);
      return l.name !== undefined ? page.getByRole(l.role as never, { name: l.name, exact: true }) : page.getByRole(l.role as never);
    case "placeholder":
      return page.getByPlaceholder(l.value, { exact: true });
    case "label":
      return page.getByLabel(l.value, { exact: true });
    case "alt":
      return page.getByAltText(l.value, { exact: true });
    case "text":
      return page.getByText(l.value, { exact: true });
    case "title":
      return page.getByTitle(l.value, { exact: true });
    case "css":
      return page.locator(l.value);
    default:
      throw new Error("invalid locator");
  }
}

/** A short text of an action for an error message (never the typed text). */
export function describeReplayAction(a: BrowseTraceReproAction, i: number): string {
  const l = a.locator;
  const where = !l ? "" : l.kind === "role" ? ` ${l.role}${l.name !== undefined ? ` "${l.name}"` : ""}` : ` ${l.kind} "${"value" in l ? l.value : ""}"`;
  const extra = a.op === "press" && a.key ? ` ${a.key}` : a.op === "goto" && a.url ? ` ${a.url}` : "";
  return `action ${i + 1} (${a.op}${extra}${where})`;
}

/** True when the action can be replayed (shape check of untrusted JSON). */
export function isReplayableAction(a: BrowseTraceReproAction): boolean {
  if (!a || typeof a !== "object" || !REPLAY_ACT_OPS.has(a.op)) return false;
  if (a.secret === true || a.urlRedacted === true) return false;
  switch (a.op) {
    case "goto":
      return typeof a.url === "string" && a.url !== "";
    case "click":
    case "hover":
      return !!a.locator;
    case "fill":
      return !!a.locator && typeof a.text === "string";
    case "select":
      return !!a.locator && typeof a.value === "string";
    case "press":
      return typeof a.key === "string" && a.key !== "";
    case "viewport":
      return !!a.viewport && Number.isFinite(a.viewport.width) && Number.isFinite(a.viewport.height);
    default:
      return true;
  }
}

/** True for a goto URL stored relative to the page's origin (a path, not `//host`). */
export function isOriginRelative(url: string): boolean {
  return url.startsWith("/") && !url.startsWith("//");
}

/**
 * Runs cached actions in order. Stops at the first failure and names it. A goto stored as a path (same origin as the
 * page when the step was recorded) resolves against the page's URL when the replay starts.
 */
export async function replayActions(page: Page, actions: BrowseTraceReproAction[], timeoutMs = REPLAY_TIMEOUT_MS): Promise<{ ok: true } | { ok: false; error: string }> {
  const base = page.url();
  for (let i = 0; i < actions.length; i++) {
    const a = actions[i]!;
    try {
      if (!isReplayableAction(a)) throw new Error("not replayable");
      const loc = () => resolveLocator(page, a.locator!);
      switch (a.op) {
        case "goto":
          await page.goto(isOriginRelative(a.url!) ? new URL(a.url!, base).href : a.url!, { timeout: timeoutMs });
          break;
        case "click":
          await loc().click({ timeout: timeoutMs });
          break;
        case "hover":
          await loc().hover({ timeout: timeoutMs });
          break;
        case "fill":
          await loc().fill(a.text!, { timeout: timeoutMs });
          break;
        case "select":
          await loc().selectOption(a.value!, { timeout: timeoutMs });
          break;
        case "press":
          if (a.locator) await loc().press(a.key!, { timeout: timeoutMs });
          else await page.keyboard.press(a.key!);
          break;
        case "back":
          await page.goBack({ timeout: timeoutMs });
          break;
        case "forward":
          await page.goForward({ timeout: timeoutMs });
          break;
        case "reload":
          await page.reload({ timeout: timeoutMs });
          break;
        case "viewport":
          await page.setViewportSize({ width: Math.round(a.viewport!.width), height: Math.round(a.viewport!.height) });
          break;
      }
    } catch (error) {
      return { ok: false, error: `${describeReplayAction(a, i)} failed: ${firstLine(error)}` };
    }
  }
  return { ok: true };
}

/** True when the check can be evaluated without a model: a replayable type, and an element to check when it needs one. */
export function isReplayableCheck(c: CachedCheck): boolean {
  const check = c.check as QaCheck | undefined;
  if (!check || !REPLAY_CHECK_TYPES.has(check.type)) return false;
  if (check.type === "element" || check.type === "value") return typeof check.selector === "string" || !!c.locator;
  return true;
}

type CheckResult = { passed: true } | { passed: false; actual: string };

function targetOf(page: Page, c: CachedCheck, check: { selector?: string }): Locator {
  if (typeof check.selector === "string") return page.locator(check.selector).first();
  if (c.locator) return resolveLocator(page, c.locator);
  throw new Error("no element to check");
}

async function evalOnce(page: Page, c: CachedCheck): Promise<CheckResult> {
  const check = c.check;
  const fail = (actual: string): CheckResult => ({ passed: false, actual });
  switch (check.type) {
    case "text": {
      const body = (await page.locator("body").innerText({ timeout: 1000 })).toLowerCase();
      const has = body.includes(check.text.toLowerCase());
      if (check.absent === true) return has ? fail("the text is on the page") : { passed: true };
      return has ? { passed: true } : fail("the text is not on the page");
    }
    case "element": {
      const t = targetOf(page, c, check);
      const count = await t.count();
      switch (check.state) {
        case "exists":
          return count > 0 ? { passed: true } : fail("no such element");
        case "absent":
          return count === 0 ? { passed: true } : fail("the element exists");
        case "hidden":
          return (await t.isHidden()) ? { passed: true } : fail("the element is visible");
        case "visible":
          return count > 0 && (await t.isVisible()) ? { passed: true } : fail(count > 0 ? "the element is hidden" : "no such element");
        default: {
          if (count === 0) return fail("no such element");
          const want = check.state;
          const ok =
            want === "enabled" ? await t.isEnabled({ timeout: 1000 }) :
            want === "disabled" ? await t.isDisabled({ timeout: 1000 }) :
            want === "checked" ? await t.isChecked({ timeout: 1000 }) :
            want === "unchecked" ? !(await t.isChecked({ timeout: 1000 })) : false;
          return ok ? { passed: true } : fail(`the element is not ${want}`);
        }
      }
    }
    case "value": {
      const t = targetOf(page, c, check);
      if ((await t.count()) === 0) return fail("no such element");
      const v = await t.inputValue({ timeout: 1000 });
      if (check.equals !== undefined && v !== check.equals) return fail("the value differs");
      if (check.contains !== undefined && !v.includes(check.contains)) return fail("the value does not contain the text");
      return { passed: true };
    }
    case "count": {
      const base = page.locator(check.selector);
      const n = await (check.visible === true ? base.filter({ visible: true }) : base).count();
      if (check.equals !== undefined && n !== check.equals) return fail(`count is ${n}`);
      if (check.min !== undefined && n < check.min) return fail(`count is ${n}`);
      if (check.max !== undefined && n > check.max) return fail(`count is ${n}`);
      return { passed: true };
    }
    case "url": {
      const u = page.url();
      if (check.equals !== undefined && u !== check.equals) return fail("the URL differs");
      if (check.contains !== undefined && !u.includes(check.contains)) return fail("the URL does not contain the text");
      if (check.matches !== undefined && !new RegExp(check.matches).test(u)) return fail("the URL does not match");
      return { passed: true };
    }
    default:
      return fail("not replayable");
  }
}

/** A short text of a check for an error message. */
export function describeCachedCheck(c: CachedCheck): string {
  const check = c.check;
  const where = "selector" in check && typeof check.selector === "string" ? ` ${check.selector}` : c.locator ? ` ${c.locator.kind}` : "";
  switch (check.type) {
    case "text":
      return `text${check.absent ? " absent" : ""} "${check.text}"`;
    case "element":
      return `element${where} ${check.state}`;
    case "value":
      return `value${where}`;
    case "count":
      return `count ${check.selector}`;
    case "url":
      return "url";
    default:
      return String((check as { type?: unknown }).type);
  }
}

/**
 * Evaluates cached checks, polling (web-first, like `expect`) until all pass or `timeoutMs` ends.
 * The failure names the first check that did not pass on the last poll.
 */
export async function evaluateChecks(page: Page, checks: CachedCheck[], timeoutMs = REPLAY_TIMEOUT_MS): Promise<{ ok: true } | { ok: false; error: string }> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    let failure: string | undefined;
    for (let i = 0; i < checks.length; i++) {
      const c = checks[i]!;
      let r: CheckResult;
      try {
        r = isReplayableCheck(c) ? await evalOnce(page, c) : { passed: false, actual: "not replayable" };
      } catch (error) {
        r = { passed: false, actual: firstLine(error) };
      }
      if (!r.passed) {
        failure = `check ${i + 1} (${describeCachedCheck(c)}) failed: ${r.actual}`;
        break;
      }
    }
    if (failure === undefined) return { ok: true };
    if (Date.now() >= deadline) return { ok: false, error: failure };
    await new Promise((r) => setTimeout(r, 100));
  }
}

/** The first line of an error, at most 300 chars (Playwright errors carry a long call log). */
export function firstLine(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  const line = text.split(/\r?\n/)[0] ?? "";
  return line.length > 300 ? `${line.slice(0, 299)}...` : line;
}
