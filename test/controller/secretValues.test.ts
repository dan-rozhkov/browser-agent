import { describe, expect, it, vi } from "vitest";
import { BrowserController, type BrowserPageHandle, type BrowserTarget } from "../../src/controller/controller.js";
import { SecretValueStore } from "../../src/controller/secretValues.js";
import { REPRO_KEY } from "../../src/shared/trace.js";

type Args = Record<string, unknown>;

const SIG = { title: "Example", nodeCount: 1, textLength: 0, textHash: 0, mainImageSrc: "", scrollY: 0, focusedValueLength: 0 };

const isFind = (code: string) => code.includes("location.origin !== args.origin");
const isAdopt = (code: string) => code.includes("penMarkSecret(els[i])");
const argsOf = (code: string): Args => JSON.parse(/var args = (\{.*?\});\n/s.exec(code)![1]!) as Args;

/**
 * A fake tab: `url` can change; `answer(code)` answers a main-world script. The isolated-world find script and the
 * main-world adopt script are recorded (`marks` = the find args, `adopts` = the adopt args). `isolated: false` gives a
 * handle without `executeJavaScriptIsolated`; `found` is what the find answers.
 */
function rig(answer: (code: string) => unknown = () => ({ ok: true }), onMark?: () => void, opts: { isolated?: boolean; found?: number; hangFind?: boolean; adoptFails?: boolean } = {}) {
  let url = "https://site.test/login";
  const marks: Args[] = [];
  const adopts: Args[] = [];
  const page: BrowserPageHandle = {
    loadURL: vi.fn(() => Promise.resolve()),
    executeJavaScript: vi.fn((code: string) => {
      if (isAdopt(code)) {
        const a = argsOf(code);
        adopts.push(a);
        if (opts.adoptFails && a.nonce !== null) return Promise.reject(new Error("adopt failed"));
        return Promise.resolve({ marked: 1 });
      }
      if (code.includes("data-pen-sig-mainimg")) return Promise.resolve({ url, ...SIG });
      const a = answer(code);
      return a instanceof Error ? Promise.reject(a) : Promise.resolve(a);
    }),
    getURL: vi.fn(() => url),
    getTitle: vi.fn(() => "Example"),
    goBack: vi.fn(),
    goForward: vi.fn(),
    reload: vi.fn(),
    canGoBack: vi.fn(() => false),
    canGoForward: vi.fn(() => false),
    isLoading: vi.fn(() => false),
    onceDomReady: vi.fn(() => Promise.resolve()),
  };
  if (opts.isolated !== false) {
    page.executeJavaScriptIsolated = vi.fn((code: string) => {
      if (!isFind(code)) return Promise.resolve(null);
      marks.push(argsOf(code));
      onMark?.();
      if (opts.hangFind) return new Promise<unknown>(() => {});
      return Promise.resolve({ found: opts.found ?? 1 });
    });
  }
  const target: BrowserTarget = { ensurePage: async () => page, currentPage: () => page };
  const mainCodes = () => (page.executeJavaScript as ReturnType<typeof vi.fn>).mock.calls.map((c) => String(c[0]));
  return {
    page,
    marks,
    adopts,
    mainCodes,
    setUrl: (u: string) => {
      url = u;
    },
    controller: new BrowserController(target, { cursor: false }),
  };
}

const withoutNonce = (m: Args) => {
  const { nonce: _n, ...rest } = m;
  return rest;
};

const snapshotAnswer = (text: string) => (code: string) =>
  code.includes("maxElements") ? { url: "https://site.test/login", title: `Hi ${text}`, elements: [{ index: 0, tag: "input", label: `value ${text}` }] } : { ok: true };

describe("SecretValueStore", () => {
  it("ignores values shorter than 4 chars and non-strings", () => {
    const s = new SecretValueStore();
    s.add(["abc", "", 5 as unknown as string]);
    expect(s.empty).toBe(true);
    expect(s.scrubText("abc abc")).toBe("abc abc");
    s.add(["abcd"]);
    expect(s.scrubText("xabcdx abc")).toBe("x[secret]x abc");
  });

  it("replaces the longest value first", () => {
    const s = new SecretValueStore();
    s.add(["pass", "password123"]);
    expect(s.scrubText("my password123 and pass")).toBe("my [secret] and [secret]");
  });

  it("scrubs nested strings but never image data", () => {
    const s = new SecretValueStore();
    s.add(["hunter22"]);
    const img = "data:image/png;base64,hunter22";
    const out = s.scrub({ a: ["x hunter22"], imageData: "hunter22", shot: img, n: 1 });
    expect(out).toEqual({ a: ["x [secret]"], imageData: "hunter22", shot: img, n: 1 });
  });

  it("an invalid origin throws without the value; values are scoped per origin", () => {
    const s = new SecretValueStore();
    expect(() => s.add(["topsecret"], "not an origin")).toThrow(/origin/);
    try {
      s.add(["topsecret"], "nope");
    } catch (e) {
      expect(String((e as Error).message)).not.toContain("topsecret");
    }
    s.add(["topsecret"], "https://a.test:443/path");
    expect(s.forOrigin("https://a.test")).toEqual(["topsecret"]);
    expect(s.forOrigin("https://b.test")).toEqual([]);
    expect(s.forOrigin(null)).toEqual([]);
  });

  it("scrubs the HTML-escaped, URL-encoded, form-encoded and JSON-escaped forms", () => {
    const s = new SecretValueStore();
    s.add([`p&ss "w<o>rd" it's`]);
    expect(s.scrubText("a p&amp;ss &quot;w&lt;o&gt;rd&quot; it&#39;s b")).toBe("a [secret] b");
    expect(s.scrubText(`x=${encodeURIComponent(`p&ss "w<o>rd" it's`)}&y`)).toBe("x=[secret]&y");
    expect(s.scrubText(`x=${encodeURIComponent(`p&ss "w<o>rd" it's`).replace(/%20/g, "+")}&y`)).toBe("x=[secret]&y");
    expect(s.scrubText(JSON.stringify({ v: `p&ss "w<o>rd" it's` }))).toBe('{"v":"[secret]"}');
  });

  it("overlapping values become one placeholder", () => {
    const s = new SecretValueStore();
    s.add(["abcdef", "defghi"]);
    expect(s.scrubText("1abcdefghi2")).toBe("1[secret]2");
    expect(s.scrubText("abcdef-defghi")).toBe("[secret]-[secret]");
  });

  it("masks the start of a value only right before a cut mark", () => {
    const s = new SecretValueStore();
    s.add(["correct-horse-battery"]);
    expect(s.scrubText("value correct-hor...")).toBe("value [secret]...");
    expect(s.scrubText("value correct-hor…")).toBe("value [secret]…");
    // No cut mark: ordinary text stays.
    expect(s.scrubText("value correct-hor")).toBe("value correct-hor");
    // A cut in the middle (a group context cut to 50 chars, then ": own label").
    expect(s.scrubText("Login correct-hor…: Password")).toBe("Login [secret]…: Password");
    s.add(["Summer2024!"]);
    expect(s.scrubText("Collection: Summer")).toBe("Collection: Summer");
    expect(s.scrubText("Collection: Summer sale")).toBe("Collection: Summer sale");
    // Fewer than 4 chars of it: left alone.
    expect(s.scrubText("value cor...")).toBe("value cor...");
  });

  it("leaves identifier keys and base64 images alone, scrubs a non-base64 data:image url", () => {
    const s = new SecretValueStore();
    s.add(["beef"]);
    const out = s.scrub({ snapshotId: "1beef-2", tabId: "beef1", token: "fixture-beef", label: "beef", svg: "data:image/svg+xml,<text>beef</text>", png: "data:image/png;base64,beef", snapshot: { snapshotId: "beef-9" } });
    expect(out).toEqual({ snapshotId: "1beef-2", tabId: "beef1", token: "fixture-beef", label: "[secret]", svg: "data:image/svg+xml,<text>[secret]</text>", png: "data:image/png;base64,beef", snapshot: { snapshotId: "beef-9" } });
    // The same keys in nested page data are scrubbed.
    expect(s.scrub({ elements: [{ token: "beef", marker: "beef", id: "beef" }] })).toEqual({ elements: [{ token: "[secret]", marker: "[secret]", id: "[secret]" }] });
    // The host-only repro capture is left to the controller.
    expect(s.scrub({ __repro: { locator: { kind: "text", value: "beef" } }, a: "beef" })).toEqual({ __repro: { locator: { kind: "text", value: "beef" } }, a: "[secret]" });
  });

  it("scrubError keeps the class and own props, scrubs message, stack and cause; duck-types plain objects", () => {
    class MyError extends Error {
      code = "E_X";
    }
    const s = new SecretValueStore();
    s.add(["tok-123456"]);
    const inner = new Error("inner tok-123456");
    const err = new MyError("outer tok-123456", { cause: inner });
    const out = s.scrubError(err) as MyError;
    expect(out).not.toBe(err);
    expect(out).toBeInstanceOf(MyError);
    expect(out.code).toBe("E_X");
    expect(out.message).toBe("outer [secret]");
    expect(String(out.stack)).not.toContain("tok-123456");
    expect((out.cause as Error).message).toBe("inner [secret]");
    const plain = s.scrubError({ message: "x tok-123456", extra: "tok-123456" }) as Record<string, unknown>;
    expect(plain).toEqual({ message: "x [secret]", extra: "[secret]" });
    const clean = new Error("nothing here");
    expect(s.scrubError(clean)).toBe(clean);
  });

  it("scrubError: name, String(err) and the stack of an ordinary error survive", () => {
    const s = new SecretValueStore();
    s.add(["tok-123456"]);
    const err = new TypeError("bad tok-123456");
    const out = s.scrubError(err) as TypeError;
    expect(out).toBeInstanceOf(TypeError);
    expect(out.name).toBe("TypeError");
    expect(String(out)).toBe("TypeError: bad [secret]");
    expect(typeof out.stack).toBe("string");
    expect(out.stack).toContain("TypeError: bad [secret]");
    expect(out.stack).not.toContain("tok-123456");
  });

  it("scrubError: a DOMException becomes a plain Error with its name, code, message and stack", () => {
    const s = new SecretValueStore();
    s.add(["tok-123456"]);
    const err = new DOMException("blocked tok-123456", "SecurityError");
    const out = s.scrubError(err) as Error & { code?: number };
    expect(out).toBeInstanceOf(Error);
    expect(out.name).toBe("SecurityError");
    expect(out.code).toBe(err.code);
    expect(out.message).toBe("blocked [secret]");
    expect(String(out)).toBe("SecurityError: blocked [secret]");
    expect(String(out.stack ?? "")).not.toContain("tok-123456");
  });
});

describe("BrowserController known secret values", () => {
  it("scrubs the snapshot text; values under 4 chars change nothing", async () => {
    const r = rig(snapshotAnswer("s3cr3t-pw and abc"));
    r.controller.addSecretValues(["s3cr3t-pw", "abc"]);
    const snap = await r.controller.snapshot();
    const json = JSON.stringify(snap);
    expect(json).not.toContain("s3cr3t-pw");
    expect(json).toContain("[secret] and abc");
    expect(snap.title).toBe("Hi [secret] and abc");
  });

  it("scrubs act results and error results", async () => {
    const r = rig((code) => (code.includes("var args") && code.includes('"target":"Go"') ? { matched: "Go s3cr3t-pw" } : { ok: true }));
    r.controller.addSecretValues(["s3cr3t-pw"]);
    const bad = await r.controller.act({ action: "nope-s3cr3t-pw" });
    expect(String(bad.error)).not.toContain("s3cr3t-pw");
    expect(String(bad.error)).toContain("[secret]");
    // A successful act: the url it reports goes through the same scrub.
    r.setUrl("https://site.test/?k=s3cr3t-pw");
    const ok = await r.controller.act({ action: "wait", ms: 1 });
    expect(ok).not.toHaveProperty("error");
    expect(ok.url).toBe("https://site.test/?k=[secret]");
    const raw = rig();
    raw.setUrl("https://site.test/?k=s3cr3t-pw");
    expect((await raw.controller.act({ action: "wait", ms: 1 })).url).toBe("https://site.test/?k=s3cr3t-pw");
  });

  it("scrubs a thrown error message", async () => {
    const r = rig((code) => (code.includes("maxElements") ? new Error("boom s3cr3t-pw") : { ok: true }));
    r.controller.addSecretValues(["s3cr3t-pw"]);
    const out = await r.controller.snapshot().then(
      (v) => JSON.stringify(v),
      (e: Error) => e.message,
    );
    expect(out).not.toContain("s3cr3t-pw");
  });

  it("clearSecretValues stops the scrubbing and the mark", async () => {
    const r = rig(snapshotAnswer("s3cr3t-pw"));
    r.controller.addSecretValues(["s3cr3t-pw"], { origin: "https://site.test" });
    r.controller.clearSecretValues();
    const snap = await r.controller.snapshot();
    expect(JSON.stringify(snap)).toContain("s3cr3t-pw");
    expect(r.marks).toEqual([]);
  });

  it("the isolated find script gets only the values of the page's own origin; the main world gets only the nonce", async () => {
    const r = rig(snapshotAnswer("x"));
    r.controller.addSecretValues(["same-origin-pw"], { origin: "https://site.test" });
    r.controller.addSecretValues(["other-origin-pw"], { origin: "https://evil.test" });
    r.controller.addSecretValues(["no-origin-pw"]);
    await r.controller.snapshot();
    expect(r.marks.map(withoutNonce)).toEqual([{ origin: "https://site.test", values: ["same-origin-pw"] }]);
    expect(typeof r.marks[0]!.nonce).toBe("string");
    expect(r.adopts).toEqual([{ nonce: r.marks[0]!.nonce }]);
    const codes = r.mainCodes();
    const adoptAt = codes.findIndex(isAdopt);
    const snapAt = codes.findIndex((c) => c.includes("maxElements"));
    expect(adoptAt).toBeGreaterThanOrEqual(0);
    expect(adoptAt).toBeLessThan(snapAt);
    // No main-world script ever carries a value.
    for (const c of codes) for (const v of ["same-origin-pw", "other-origin-pw", "no-origin-pw"]) expect(c).not.toContain(v);
  });

  it("no isolated world: no page script gets a value; nothing found: no adopt step", async () => {
    const bare = rig(snapshotAnswer("x"), undefined, { isolated: false });
    bare.controller.addSecretValues(["same-origin-pw"], { origin: "https://site.test" });
    await bare.controller.snapshot();
    expect(bare.adopts).toEqual([]);
    for (const c of bare.mainCodes()) expect(c).not.toContain("same-origin-pw");
    const none = rig(snapshotAnswer("x"), undefined, { found: 0 });
    none.controller.addSecretValues(["same-origin-pw"], { origin: "https://site.test" });
    await none.controller.snapshot();
    expect(none.marks).toHaveLength(1);
    expect(none.adopts).toEqual([]);
  });

  it("a find that hangs is cut off and the snapshot goes on", async () => {
    const r = rig(snapshotAnswer("x"), undefined, { hangFind: true });
    r.controller.addSecretValues(["same-origin-pw"], { origin: "https://site.test" });
    const snap = await r.controller.snapshot();
    expect(snap).not.toHaveProperty("error");
    expect(r.marks).toHaveLength(1);
    expect(r.adopts).toEqual([]);
  }, 10_000);

  it("a page of another origin (or an opaque one) gets no find script", async () => {
    const r = rig(snapshotAnswer("x"));
    r.controller.addSecretValues(["same-origin-pw"], { origin: "https://site.test" });
    r.setUrl("https://evil.test/");
    await r.controller.snapshot();
    r.setUrl("about:blank");
    await r.controller.snapshot();
    r.setUrl("https://site.test.evil.test/");
    await r.controller.snapshot();
    expect(r.marks).toEqual([]);
    for (const c of r.mainCodes()) expect(c).not.toContain("same-origin-pw");
  });

  it("marks before assert", async () => {
    const r = rig((code) => (code.includes("function checkElement") ? { results: [{ passed: true }] } : { ok: true }));
    r.controller.addSecretValues(["same-origin-pw"], { origin: "https://site.test" });
    await r.controller.assert({ checks: [{ type: "text", text: "Hello" }] });
    expect(r.marks).toHaveLength(1);
  });

  it("typed text that contains a known value makes the capture secret", async () => {
    const found = { ok: true, locator: { kind: "label", value: "API key" } };
    const r = rig((code) => (code.includes("function locatorFor") ? found : { matched: "API key" }));
    r.controller.addSecretValues(["tok-123456"]);
    const typed = await r.controller.act({ action: "type", target: "API key", text: "Bearer tok-123456", repro: true });
    expect(typed[REPRO_KEY]).toEqual({ locator: found.locator, secret: true });
    const plain = await r.controller.act({ action: "type", target: "API key", text: "hello", repro: true });
    expect(plain[REPRO_KEY]).toEqual({ locator: found.locator });
  });


  it("a secret type reports __repro.secret without repro, on an error result and instead of a throw", async () => {
    const r = rig((code) => (code.includes("function locatorFor") ? { ok: true, locator: { kind: "label", value: "K" } } : { matched: "K" }));
    r.controller.addSecretValues(["tok-123456"]);
    const noRepro = await r.controller.act({ action: "type", target: "K", text: "tok-123456" });
    expect(noRepro[REPRO_KEY]).toEqual({ secret: true });
    const plain = await r.controller.act({ action: "type", target: "K", text: "hello" });
    expect(plain).not.toHaveProperty(REPRO_KEY);
    // Every page script fails: the type fails (or throws inside), and the marker still comes back.
    const broken = rig(() => new Error("page gone tok-123456"));
    broken.controller.addSecretValues(["tok-123456"]);
    const failed = await broken.controller.act({ action: "type", target: "K", text: "tok-123456" });
    expect(failed).toHaveProperty("error");
    expect(failed[REPRO_KEY]).toEqual({ secret: true });
    expect(JSON.stringify(failed)).not.toContain("tok-123456");
  });

  it("the tokenless release that bypasses the queue is scrubbed too", async () => {
    const r = rig();
    r.controller.addSecretValues(["tok-123456"]);
    const c = r.controller as unknown as { fixtureApplyInFlight: symbol | null; fixtureActive: unknown };
    c.fixtureApplyInFlight = Symbol("apply");
    c.fixtureActive = { token: "fixture-1", release: async () => { throw new Error("release failed tok-123456"); } };
    const msg = await r.controller.releaseFixture().then(
      () => "resolved",
      (e: Error) => e.message,
    );
    expect(msg).toBe("release failed [secret]");
  });

  it("screenshots fail closed when the fields of an origin with values cannot be marked", async () => {
    const shotOf = (opts: Parameters<typeof rig>[2]) => {
      const r = rig(() => ({ changed: false }), undefined, opts);
      r.page.capture = vi.fn(() => Promise.resolve({ imageData: "data:image/jpeg;base64,AAAA", width: 4, height: 4 }));
      r.controller.addSecretValues(["same-origin-pw"], { origin: "https://site.test" });
      return r;
    };
    const bare = shotOf({ isolated: false });
    const refused = await bare.controller.screenshot(undefined);
    expect(String(refused.error)).toMatch(/Screenshot refused/);
    expect(bare.page.capture).not.toHaveBeenCalled();
    expect(await bare.controller.screenshot({ annotate: true })).toHaveProperty("error");
    // The snapshot (text output, scrubbed) goes on without the mark.
    expect(await bare.controller.snapshot()).not.toHaveProperty("error");
    const adoptFails = shotOf({ adoptFails: true });
    expect(await adoptFails.controller.screenshot(undefined)).toHaveProperty("error");
    // A failed adopt is followed by a cleanup run (no nonce: it only removes the tags).
    expect(adoptFails.adopts.map((a) => a.nonce === null)).toEqual([false, true]);
    // Values of another origin only: nothing to mark, the screenshot is taken.
    const other = shotOf({ isolated: false });
    other.setUrl("https://elsewhere.test/");
    expect(await other.controller.screenshot(undefined)).toHaveProperty("imageData");
  });

  it("a hung find refuses the screenshot", async () => {
    const r = rig(() => ({ changed: false }), undefined, { hangFind: true });
    r.page.capture = vi.fn(() => Promise.resolve({ imageData: "data:image/jpeg;base64,AAAA", width: 4, height: 4 }));
    r.controller.addSecretValues(["same-origin-pw"], { origin: "https://site.test" });
    expect(await r.controller.screenshot(undefined)).toHaveProperty("error");
    expect(r.page.capture).not.toHaveBeenCalled();
  }, 15_000);

  it("a repro locator that names its element by a known value becomes a gap", async () => {
    const r = rig((code) => {
      if (code.includes("function locatorFor")) return { ok: true, locator: { kind: "text", value: "Hi tok-123456" } };
      if (code.includes("function checkElement")) return { results: [{ passed: true }] };
      return { matched: "x" };
    });
    r.controller.addSecretValues(["tok-123456"]);
    const clicked = await r.controller.act({ action: "click", target: "Hi", repro: true });
    expect(clicked[REPRO_KEY]).toEqual({ gap: "secret" });
    const snap = (await r.controller.snapshot()) as { snapshotId: string };
    const asserted = await r.controller.assert({ snapshotId: snap.snapshotId, repro: true, checks: [{ type: "element", index: 0, state: "visible" }] });
    expect(asserted[REPRO_KEY]).toEqual({ checks: [{ gap: "secret" }] });
  });

  it("without repro, a type into a field CLICK_RESOLVE_JS reports secret (one-time-code, password-like, marked) is marked", async () => {
    const answer = (secret: boolean) => (code: string) => {
      if (code.includes("__busyBefore: busyBefore") && code.includes('"operation":"TYPE_TEXT"')) return { found: true, x: 5, y: 6, hitOk: true, matched: "Code", editable: true, ...(secret ? { secret: true } : {}) };
      if (code.includes("var __penReveal = true")) return { found: true, hitOk: true };
      if (code.includes("Target element not found for typing.")) return { editable: true };
      if (code.includes("penReadText(moved) === expected")) return { matches: true, present: true };
      if (code.includes("present: true, busy: penTargetIsBusy(el)")) return { present: false, busy: false };
      return { ok: true };
    };
    const r = rig(answer(true));
    r.page.sendCdp = vi.fn(() => Promise.resolve({}));
    const typed = await r.controller.act({ action: "type", target: "Code", text: "123456" });
    expect(typed).not.toHaveProperty("error");
    expect(typed[REPRO_KEY]).toEqual({ secret: true });
    const plain = rig(answer(false));
    plain.page.sendCdp = vi.fn(() => Promise.resolve({}));
    expect(await plain.controller.act({ action: "type", target: "Code", text: "123456" })).not.toHaveProperty(REPRO_KEY);
  });

  it("requests are scrubbed", async () => {
    const r = rig();
    (r.page as { drainRequests?: () => Promise<unknown[]> }).drainRequests = async () => [{ at: 1, method: "GET", url: "https://site.test/?k=tok-123456" }];
    r.controller.addSecretValues(["tok-123456"]);
    const out = await r.controller.requests();
    expect(out.requests).toHaveLength(1);
    expect(JSON.stringify(out)).not.toContain("tok-123456");
  });

  it("marks before the screenshot mask; the image data is not scrubbed", async () => {
    const order: string[] = [];
    const r = rig((code) => {
      if (code.includes("__penMaskedFields")) {
        order.push(code.includes('"masked":true') ? "mask" : "unmask");
        return { changed: false };
      }
      return { ok: true };
    }, () => order.push("mark"));
    const img = "data:image/jpeg;base64,c2VjcmV0LXZhbHVl";
    r.page.capture = vi.fn(() => {
      order.push("capture");
      return Promise.resolve({ imageData: img, width: 4, height: 4 });
    });
    r.controller.addSecretValues(["c2VjcmV0", "same-origin-pw"], { origin: "https://site.test" });
    const shot = await r.controller.screenshot(undefined);
    expect(shot.imageData).toBe(img);
    expect(order).toEqual(["mark", "mask", "capture", "unmask"]);
  });
});
