// Known secret values (docs/specs/2026-12-02-known-secret-values-design.md):
// real secrets the host knows (the password its saved-login fill typed). The
// controller scrubs them out of every string it returns, and lets an isolated
// page world find the fields of the current page's origin that hold one
// (SECRET_VALUES_FIND_JS) so the page-side rules hide them. Isomorphic (no
// node:* imports).
//
// The values are never logged, returned or put into an error message: nothing
// in this module formats one into a string other than the scrubbed output.

/** Values shorter than this are ignored: redacting "a" would break every text. */
export const SECRET_VALUE_MIN_CHARS = 4;
/** What a known value becomes in the controller's output. */
export const SECRET_VALUE_PLACEHOLDER = "[secret]";
/**
 * TOP-LEVEL result keys whose string value is an identifier the controller made and the caller sends back (a snapshot
 * id, a tab id, a fixture token): never scrubbed, or a value that happens to appear inside a UUID would break the next
 * call. Only at the top level (and in a top-level `snapshot`): the same key in nested page data is scrubbed.
 */
const ID_KEYS = new Set(["snapshotId", "tabId", "token", "fixtureToken", "captureId", "marker"]);
/** The host-only repro capture key (`REPRO_KEY` in shared/trace.ts): not scrubbed here, the controller turns a capture that holds a known value into a gap. */
const REPRO_KEY = "__repro";
/** A base64 image data URL: never scrubbed (the screenshot mask handles images; a replacement would corrupt it). */
const BASE64_IMAGE = /^data:image\/[a-z0-9.+-]+;base64,/i;
/** Raw base64 (an `imageData` without the data-URL prefix). */
const RAW_BASE64 = /^[A-Za-z0-9+/=\r\n]+$/;
const MAX_SCRUB_DEPTH = 32;
const MAX_CAUSE_DEPTH = 4;
/** A cut text ends with one of these (SNAPSHOT_JS, READ_JS...). */
const TRUNCATION_MARKS = ["...", "…"];

/** `scheme://host[:port]` of a URL or origin string, or null for an opaque origin ("null": data:, about:, file:...) or a bad string. */
export function originOf(url: string): string | null {
  try {
    const origin = new URL(url).origin;
    return origin && origin !== "null" ? origin : null;
  } catch {
    return null;
  }
}

function htmlEscaped(v: string): string {
  return v.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

/** The forms a value takes in output text: as is, HTML-escaped, URL-encoded (also the form `+` variant) and JSON-escaped. */
function formsOf(v: string): string[] {
  const forms = new Set<string>([v, htmlEscaped(v), JSON.stringify(v).slice(1, -1)]);
  try {
    const enc = encodeURIComponent(v);
    forms.add(enc);
    forms.add(enc.replace(/%20/g, "+"));
  } catch {
    // a lone surrogate: no encoded form
  }
  return [...forms].filter((f) => f.length >= SECRET_VALUE_MIN_CHARS);
}

export class SecretValueStore {
  /** origin -> values; the key "" holds values without an origin (output scrubbing only). */
  private readonly byOrigin = new Map<string, Set<string>>();
  /** Every raw value; null when it must be rebuilt. */
  private raw: string[] | null = [];
  /** Every form of every value, longest first; null when it must be rebuilt. */
  private forms: string[] | null = [];

  /**
   * Adds `values` (shorter than 4 chars are ignored). `origin` scopes the page-side mark; an origin that is not
   * `scheme://host[:port]` throws (the message names the origin only, never a value).
   */
  add(values: readonly string[], origin?: string): void {
    let key = "";
    if (origin !== undefined) {
      const normalized = originOf(origin);
      if (normalized === null) throw new TypeError("addSecretValues: origin must be scheme://host[:port]");
      key = normalized;
    }
    if (!Array.isArray(values)) throw new TypeError("addSecretValues: values must be an array of strings");
    let set = this.byOrigin.get(key);
    for (const v of values) {
      if (typeof v !== "string" || v.length < SECRET_VALUE_MIN_CHARS) continue;
      if (!set) {
        set = new Set();
        this.byOrigin.set(key, set);
      }
      set.add(v);
      this.raw = null;
      this.forms = null;
    }
  }

  clear(): void {
    this.byOrigin.clear();
    this.raw = [];
    this.forms = [];
  }

  get empty(): boolean {
    return this.byOrigin.size === 0;
  }

  /** The values scoped to exactly this origin (never the unscoped ones, never another origin's). */
  forOrigin(origin: string | null): string[] {
    if (origin === null) return [];
    const set = this.byOrigin.get(origin);
    return set ? [...set] : [];
  }

  private allRaw(): string[] {
    if (this.raw === null) {
      const every = new Set<string>();
      for (const set of this.byOrigin.values()) for (const v of set) every.add(v);
      this.raw = [...every];
    }
    return this.raw;
  }

  private allForms(): string[] {
    if (this.forms === null) {
      const every = new Set<string>();
      for (const v of this.allRaw()) for (const f of formsOf(v)) every.add(f);
      this.forms = [...every].sort((a, b) => b.length - a.length);
    }
    return this.forms;
  }

  /** True when `text` contains any known value (any origin). */
  contains(text: string): boolean {
    if (this.empty || !text) return false;
    return this.allRaw().some((v) => text.includes(v));
  }

  /**
   * `text` with each occurrence of a known value (any of its forms) replaced by `[secret]`. Every occurrence of every
   * form is found first and overlapping or touching ranges are merged, so two values that overlap become one
   * placeholder. A text cut by page-side truncation holds the start of a value right before the cut mark: a prefix of
   * a form of at least 4 chars directly followed by "..." or "…" (anywhere in the text) is masked too. Text without a
   * cut mark is never masked by a prefix ("Collection: Summer" stays when "Summer2024!" is known). A value whose start
   * was cut off, or a cut without a mark, is not covered.
   */
  scrubText(text: string): string {
    if (this.empty || !text) return text;
    const ranges: Array<[number, number]> = [];
    for (const f of this.allForms()) {
      let at = text.indexOf(f);
      while (at !== -1) {
        ranges.push([at, at + f.length]);
        at = text.indexOf(f, at + 1);
      }
    }
    for (const r of this.cutPrefixes(text)) ranges.push(r);
    if (ranges.length === 0) return text;
    ranges.sort((a, b) => a[0] - b[0]);
    let out = "";
    let pos = 0;
    let cur = ranges[0]!;
    const flush = (r: [number, number]) => {
      out += text.slice(pos, r[0]) + SECRET_VALUE_PLACEHOLDER;
      pos = r[1];
    };
    for (let i = 1; i < ranges.length; i++) {
      const r = ranges[i]!;
      if (r[0] <= cur[1]) cur = [cur[0], Math.max(cur[1], r[1])];
      else {
        flush(cur);
        cur = r;
      }
    }
    flush(cur);
    return out + text.slice(pos);
  }

  /** The ranges of value prefixes (>= 4 chars) that end right before a truncation mark ("..." or "…"). */
  private cutPrefixes(text: string): Array<[number, number]> {
    const out: Array<[number, number]> = [];
    for (const m of TRUNCATION_MARKS) {
      let end = text.indexOf(m);
      while (end !== -1) {
        const body = text.slice(0, end);
        let best = 0;
        for (const f of this.allForms()) {
          for (let k = Math.min(f.length, body.length); k >= SECRET_VALUE_MIN_CHARS && k > best; k--) {
            if (body.endsWith(f.slice(0, k))) {
              best = k;
              break;
            }
          }
        }
        if (best > 0) out.push([end - best, end]);
        end = text.indexOf(m, end + m.length);
      }
    }
    return out;
  }

  /**
   * A copy of `value` with every string scrubbed (plain objects and arrays, depth-bounded). Base64 image data, the
   * top-level identifier keys (`snapshotId`, `tabId`, `token`, ...), the top-level `__repro` capture and non-plain
   * objects are left as they are. Returns `value` itself when nothing changed or no value is known.
   */
  scrub<T>(value: T): T {
    if (this.empty) return value;
    // `idKeys`: the identifier keys are skipped at this level (the top level, and a top-level `snapshot`).
    const visit = (v: unknown, depth: number, key?: string, idKeys = false): unknown => {
      if (typeof v === "string") {
        if (idKeys && key !== undefined && ID_KEYS.has(key)) return v;
        if (BASE64_IMAGE.test(v)) return v;
        if (key === "imageData" && RAW_BASE64.test(v)) return v;
        return this.scrubText(v);
      }
      if (!v || typeof v !== "object" || depth >= MAX_SCRUB_DEPTH) return v;
      if (Array.isArray(v)) {
        let changed = false;
        const out = v.map((item) => {
          const next = visit(item, depth + 1);
          if (next !== item) changed = true;
          return next;
        });
        return changed ? out : v;
      }
      const proto = Object.getPrototypeOf(v) as unknown;
      if (proto !== Object.prototype && proto !== null) return v;
      let changed = false;
      const out: Record<string, unknown> = {};
      for (const [k, item] of Object.entries(v as Record<string, unknown>)) {
        if (depth === 0 && k === REPRO_KEY) {
          out[k] = item;
          continue;
        }
        const next = visit(item, depth + 1, k, depth === 0 || (depth === 1 && key === "snapshot"));
        if (next !== item) changed = true;
        out[k] = next;
      }
      return changed ? out : v;
    };
    return visit(value, 0, undefined, true) as T;
  }

  /**
   * `err` with its message, stack, name, `cause` (recursively, bounded) and other own enumerable data properties
   * scrubbed. Anything with a string `message` counts (an Error of another realm, a plain object). Returns `err`
   * itself when nothing changed. An ordinary error becomes `Object.create(prototype)` with its own enumerable data
   * properties copied and `message`, `stack` and `name` as own data properties read from the original first (Node's
   * `stack` is an accessor that a bare copy would lose). A host object (a `DOMException`, or anything whose
   * prototype getters need the real internals) becomes a plain `Error` with the scrubbed message, stack and name and
   * its `code` copied.
   */
  scrubError(err: unknown, depth = 0): unknown {
    if (this.empty) return err;
    if (typeof err === "string") return this.scrubText(err);
    if (!err || typeof err !== "object") return err;
    const src = err as Record<string, unknown>;
    let message: unknown;
    let stack: unknown;
    let name: unknown;
    try {
      message = src.message;
      stack = src.stack;
      name = src.name;
    } catch {
      return err;
    }
    if (typeof message !== "string") return err;
    let changed = false;
    const str = (v: unknown): unknown => {
      if (typeof v !== "string") return v;
      const next = this.scrubText(v);
      if (next !== v) changed = true;
      return next;
    };
    const sMessage = str(message) as string;
    const sStack = str(stack);
    const sName = str(name);
    const props: Array<[string, unknown]> = [];
    for (const key of Object.keys(src)) {
      if (key === "message" || key === "stack" || key === "name") continue;
      const desc = Object.getOwnPropertyDescriptor(src, key);
      if (!desc || !("value" in desc)) continue;
      let next: unknown;
      if (key === "cause") next = depth < MAX_CAUSE_DEPTH ? this.scrubError(desc.value, depth + 1) : str(desc.value);
      else next = typeof desc.value === "string" ? this.scrubText(desc.value) : depth < MAX_CAUSE_DEPTH ? this.scrub(desc.value) : desc.value;
      if (next !== desc.value) changed = true;
      props.push([key, next]);
    }
    // `cause` is often an own NON-enumerable property (`new Error(m, { cause })`).
    const causeDesc = Object.getOwnPropertyDescriptor(src, "cause");
    let cause: { value: unknown } | undefined;
    if (causeDesc && "value" in causeDesc && !causeDesc.enumerable) {
      const next = depth < MAX_CAUSE_DEPTH ? this.scrubError(causeDesc.value, depth + 1) : str(causeDesc.value);
      if (next !== causeDesc.value) changed = true;
      cause = { value: next };
    }
    if (!changed) return err;
    const hidden = (o: object, key: string, value: unknown) => Object.defineProperty(o, key, { value, writable: true, configurable: true, enumerable: false });
    if (this.isHostError(err)) {
      const out = new Error(sMessage);
      if (typeof sStack === "string") hidden(out, "stack", sStack);
      if (typeof sName === "string") hidden(out, "name", sName);
      let code: unknown;
      try {
        code = src.code;
      } catch {
        code = undefined;
      }
      if (code !== undefined) hidden(out, "code", code);
      if (cause) hidden(out, "cause", cause.value);
      return out;
    }
    const out = Object.create(Object.getPrototypeOf(err) as object | null) as Record<string, unknown>;
    for (const [key, value] of props) out[key] = value;
    // Own data properties, enumerable as they were on the original (non-enumerable when inherited or an accessor).
    const like = (key: string, value: unknown) =>
      Object.defineProperty(out, key, { value, writable: true, configurable: true, enumerable: Object.getOwnPropertyDescriptor(src, key)?.enumerable === true });
    like("message", sMessage);
    if (sStack !== undefined) like("stack", sStack);
    if (sName !== undefined && (Object.prototype.hasOwnProperty.call(src, "name") || sName !== name)) like("name", sName);
    if (cause) hidden(out, "cause", cause.value);
    return out;
  }

  /** A host object error: a DOMException, or an object whose `name` read through a bare clone of its prototype throws. */
  private isHostError(err: object): boolean {
    if (typeof DOMException === "function" && err instanceof DOMException) return true;
    try {
      const probe = Object.create(Object.getPrototypeOf(err) as object | null) as { name?: unknown };
      void probe.name;
      return false;
    } catch {
      return true;
    }
  }
}
