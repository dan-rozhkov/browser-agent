// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from "vitest";
import { ARGS_MARKER, CAPTURE_JS, CLICK_RESOLVE_JS, LOCATOR_JS, PASSWORD_MASK_JS, SECRET_MARK_ATTR, SECRET_VALUES_ADOPT_JS, SECRET_VALUES_FIND_JS, SELECTOR_JS, SNAPSHOT_JS } from "../../src/controller/pageScripts.js";

/** Runs a page script in the happy-dom document, like page.evaluate would. */
function run(script: string, args: unknown): any {
  return (0, eval)(script.replace(ARGS_MARKER, () => JSON.stringify(args)));
}
const here = () => String(location.origin);

beforeEach(() => {
  document.body.innerHTML = "";
  (window as any).__penSecretFields = undefined;
  (window as any).__penMaskedFields = [];
  Element.prototype.scrollIntoView = function () {};
  Element.prototype.getBoundingClientRect = function () {
    return { x: 0, y: 0, top: 0, left: 0, right: 100, bottom: 20, width: 100, height: 20, toJSON() {} } as DOMRect;
  };
});

const snapshotValueOf = (label: string) =>
  (run(SNAPSHOT_JS, { snapshotId: "s", maxElements: 100 }).elements as { label: string; value?: string; hasValue?: boolean }[]).find((e) => e.label === label);

/** Both steps, like the controller: find (in an isolated world; here the same happy-dom world), then adopt with the nonce only. */
function mark(values: string[], origin = here(), nonce = "n-1") {
  const find = run(SECRET_VALUES_FIND_JS, { origin, values, nonce });
  const adopt = run(SECRET_VALUES_ADOPT_JS, { nonce });
  return { find, adopt };
}

describe("SECRET_VALUES_FIND_JS + SECRET_VALUES_ADOPT_JS", () => {
  it("marks a plain field holding a known value; the snapshot then hides it and the mask covers it", () => {
    document.body.innerHTML =
      '<input id="k" name="key" aria-label="Key" value="sk-live-123456"><input id="q" name="q" aria-label="Query" value="shoes">';
    expect(snapshotValueOf("Key")!.value).toBe("sk-live-123456");
    const { find, adopt } = mark(["sk-live-123456"]);
    expect(find).toEqual({ found: 1 });
    expect(adopt).toEqual({ marked: 1 });
    expect(JSON.stringify([find, adopt])).not.toContain("sk-live");
    // The hand-over attribute is gone.
    expect(document.querySelectorAll(`[${SECRET_MARK_ATTR}]`)).toHaveLength(0);
    expect(snapshotValueOf("Key")!.value).toBeUndefined();
    expect(snapshotValueOf("Query")!.value).toBe("shoes");
    run(PASSWORD_MASK_JS, { masked: true });
    expect(((window as any).__penMaskedFields as { el: HTMLElement }[]).map((m) => m.el.id)).toEqual(["k"]);
  });

  it("matches a value inside a longer text and reaches open shadow roots and textareas", () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = host.attachShadow({ mode: "open" });
    root.innerHTML = '<input id="inner" value="token: sk-live-123456 end">';
    document.body.insertAdjacentHTML("beforeend", '<textarea id="t">sk-live-123456</textarea>');
    expect(mark(["sk-live-123456"])).toEqual({ find: { found: 2 }, adopt: { marked: 2 } });
  });

  it("find does nothing when the document's origin is not the one the values belong to", () => {
    document.body.innerHTML = '<input name="key" aria-label="Key" value="sk-live-123456">';
    expect(mark(["sk-live-123456"], "https://other.test")).toEqual({ find: { skipped: true }, adopt: { marked: 0 } });
    expect(snapshotValueOf("Key")!.value).toBe("sk-live-123456");
  });

  it("adopt marks only the fields tagged with its own nonce and clears every tag", () => {
    document.body.innerHTML = `<input aria-label="A" value="x" ${SECRET_MARK_ATTR}="other"><input aria-label="B" value="y" ${SECRET_MARK_ATTR}="n-2">`;
    expect(run(SECRET_VALUES_ADOPT_JS, { nonce: "n-2" })).toEqual({ marked: 1 });
    expect(document.querySelectorAll(`[${SECRET_MARK_ATTR}]`)).toHaveLength(0);
    expect(snapshotValueOf("A")!.value).toBe("x");
    expect(snapshotValueOf("B")!.value).toBeUndefined();
  });
});

describe("SELECTOR_JS secret flag for type (journal)", () => {
  it("flags a secret field or a one-time-code field for type only", () => {
    document.body.innerHTML = '<input id="otp" autocomplete="one-time-code"><input id="pw" type="password"><input id="q">';
    expect(run(SELECTOR_JS, { op: "type", target: "#otp" })).toMatchObject({ ok: true, secret: true });
    expect(run(SELECTOR_JS, { op: "type", target: "#pw" })).toMatchObject({ ok: true, secret: true });
    const plain = run(SELECTOR_JS, { op: "type", target: "#q" });
    expect(plain.ok).toBe(true);
    expect(plain).not.toHaveProperty("secret");
    const click = run(SELECTOR_JS, { op: "click", target: "#otp" });
    expect(click.ok).toBe(true);
    expect(click).not.toHaveProperty("secret");
  });
});

describe("LOCATOR_JS secret autocomplete for type", () => {
  it.each(["one-time-code", "cc-number", "cc-csc", "cc-exp", "billing cc-number"])("autocomplete %s is secret for type", (ac) => {
    document.body.innerHTML = `<input id="f" aria-label="Field" autocomplete="${ac}">`;
    expect(run(LOCATOR_JS, { op: "type", target: "#f" })).toMatchObject({ ok: true, secret: true });
    // Only typed text is the secret: a click on it is not.
    const click = run(LOCATOR_JS, { op: "click", target: "#f" });
    expect(click.ok).toBe(true);
    expect(click).not.toHaveProperty("secret");
  });

  it("a plain field is not secret", () => {
    document.body.innerHTML = '<input id="f" aria-label="Field" autocomplete="email">';
    const answer = run(LOCATOR_JS, { op: "type", target: "#f" });
    expect(answer.ok).toBe(true);
    expect(answer).not.toHaveProperty("secret");
  });
});

describe("known secret values, review round 2", () => {
  it("find removes tags a failed earlier run left behind", () => {
    document.body.innerHTML = `<input aria-label="Old" value="plain" ${SECRET_MARK_ATTR}="n-old"><input aria-label="Key" value="sk-live-123456">`;
    expect(run(SECRET_VALUES_FIND_JS, { origin: here(), values: ["sk-live-123456"], nonce: "n-new" })).toEqual({ found: 1 });
    const tagged = Array.from(document.querySelectorAll(`[${SECRET_MARK_ATTR}]`)).map((e) => e.getAttribute(SECRET_MARK_ATTR));
    expect(tagged).toEqual(["n-new"]);
  });

  it("CAPTURE_JS drops the hand-over attribute", () => {
    document.body.innerHTML = `<p ${SECRET_MARK_ATTR}="n-1">Hello</p>`;
    const res = run(CAPTURE_JS, { snapshotId: null, index: null, maxChars: 3_000_000 });
    expect(res.bodyHtml).toContain("Hello");
    expect(res.bodyHtml).not.toContain(SECRET_MARK_ATTR);
  });

  it("CLICK_RESOLVE_JS reports a secret field for TYPE_TEXT only", () => {
    document.body.innerHTML = '<input id="otp" autocomplete="one-time-code"><input id="q">';
    expect(run(CLICK_RESOLVE_JS, { target: "#otp", operation: "TYPE_TEXT" })).toMatchObject({ found: true, secret: true });
    expect(run(CLICK_RESOLVE_JS, { target: "#q", operation: "TYPE_TEXT" })).not.toHaveProperty("secret");
    expect(run(CLICK_RESOLVE_JS, { target: "#otp", operation: "CLICK" })).not.toHaveProperty("secret");
  });

  it("a group context cut to 50 chars ends with a cut mark", () => {
    const legend = "Pick the range for correct-horse-battery-staple-and-more words";
    document.body.innerHTML = `<fieldset><legend>${legend}</legend><input type="range" min="0" max="10" value="3" aria-label="Max"></fieldset>`;
    const el = (run(SNAPSHOT_JS, { snapshotId: "s", maxElements: 100 }).elements as { label: string; tag: string }[]).find((e) => e.label.includes("Max"))!;
    expect(el.label.startsWith(legend.slice(0, 49) + "\u2026: Max")).toBe(true);
  });
});
