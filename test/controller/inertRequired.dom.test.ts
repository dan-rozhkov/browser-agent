// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from "vitest";
import { ARGS_MARKER, CLICK_RESOLVE_JS, REVEAL_TARGET_JS, SNAPSHOT_JS, UPLOAD_JS } from "../../src/controller/pageScripts.js";

function run(script: string, args: unknown): any {
  return (0, eval)(script.replace(ARGS_MARKER, () => JSON.stringify(args)));
}

const snap = (id = "s1") => run(SNAPSHOT_JS, { snapshotId: id, maxElements: 100 });
const labels = (res: any): string[] => (res.elements as any[]).map((e) => e.label);
const entry = (res: any, label: string): any => (res.elements as any[]).find((e) => e.label === label);

beforeEach(() => {
  document.body.innerHTML = "";
  Element.prototype.scrollIntoView = function () {};
  Element.prototype.getBoundingClientRect = function () {
    return { x: 0, y: 0, top: 0, left: 0, right: 100, bottom: 20, width: 100, height: 20, toJSON() {} } as DOMRect;
  };
});

describe("SNAPSHOT_JS inert", () => {
  it("does not list an inert element or one under an inert ancestor", () => {
    document.body.innerHTML = '<button>Live</button><button inert>Self</button><div inert><button>Nested</button></div>';
    expect(labels(snap())).toEqual(["Live"]);
  });

  it("does not list a control across a shadow root under an inert host", () => {
    document.body.innerHTML = '<button>Live</button><div id="host" inert></div>';
    const root = document.getElementById("host")!.attachShadow({ mode: "open" });
    root.innerHTML = "<button>Shadowed</button>";
    expect(labels(snap())).toEqual(["Live"]);
  });

  it("lists a showModal() dialog inside an inert parent", () => {
    document.body.innerHTML = '<div inert><dialog id="d"><button>Inside</button></dialog><button>Behind</button></div>';
    const dialog = document.getElementById("d")!;
    const orig = dialog.matches.bind(dialog);
    // happy-dom has no :modal.
    dialog.matches = (sel: string) => (sel === ":modal" ? true : orig(sel));
    dialog.setAttribute("open", "");
    const res = snap();
    expect(labels(res)).toContain("Inside");
    expect(labels(res)).not.toContain("Behind");
  });

  it("lists the control again once inert is removed", () => {
    document.body.innerHTML = '<div id="w" inert><button>Go</button></div>';
    expect(labels(snap("a"))).toEqual([]);
    document.getElementById("w")!.removeAttribute("inert");
    expect(labels(snap("b"))).toEqual(["Go"]);
  });

  it("skips an inert scroll container", () => {
    document.body.innerHTML = '<div id="sc" inert style="overflow:auto"><p>text</p></div><button>Live</button>';
    const sc = document.getElementById("sc")!;
    Object.defineProperty(sc, "scrollHeight", { value: 500 });
    Object.defineProperty(sc, "clientHeight", { value: 100 });
    const res = snap();
    expect((res.elements as any[]).some((e) => e.scrollable)).toBe(false);
  });
});

describe("acting on an inert target", () => {
  it("CLICK_RESOLVE_JS refuses an index that became inert after the snapshot", () => {
    document.body.innerHTML = '<div id="w"><button>Go</button></div>';
    const res = snap("s2");
    const index = entry(res, "Go").index;
    document.getElementById("w")!.setAttribute("inert", "");
    expect(run(CLICK_RESOLVE_JS, { snapshotId: "s2", index, operation: "CLICK" })).toMatchObject({ error: "the control is inert", noEffect: true });
    expect(run(CLICK_RESOLVE_JS, { snapshotId: "s2", index, operation: "TYPE_TEXT" })).toMatchObject({ error: "the control is inert", noEffect: true });
  });

  it("REVEAL_TARGET_JS reports it as disabled so the controller waits briefly, then refuses", () => {
    document.body.innerHTML = '<input id="f" inert>';
    expect(run(REVEAL_TARGET_JS, { target: "#f", operation: "TYPE_TEXT" })).toMatchObject({ found: true, disabled: true, error: "the control is inert" });
  });

  it("a text lookup prefers the live copy over an inert one", () => {
    document.body.innerHTML = '<div inert><button id="dead">Save</button></div><button id="live">Save</button>';
    expect(run(CLICK_RESOLVE_JS, { target: "Save", operation: "CLICK" })).not.toHaveProperty("error");
    expect(document.querySelector("[data-pen-sig-target]")?.id).toBe("live");
  });
});

describe("text lookup and upload on inert content", () => {
  it("refuses an inert exact match instead of clicking a live partial match", () => {
    document.body.innerHTML = "<div inert><button>Save</button></div><button>Save as template</button>";
    expect(run(CLICK_RESOLVE_JS, { target: "Save", operation: "CLICK" })).toMatchObject({ error: "the control is inert", noEffect: true });
  });

  it("gives an inert-only text match the short wait, not a hidden-element error", () => {
    document.body.innerHTML = "<div inert><button>Continue</button></div>";
    expect(run(REVEAL_TARGET_JS, { target: "Continue", operation: "CLICK" })).toMatchObject({ found: true, disabled: true, error: "the control is inert" });
  });

  it("does not dispatch a drop on an inert drop zone without an input", async () => {
    document.body.innerHTML = '<div id="zone" inert>Drop here</div>';
    let drops = 0;
    document.getElementById("zone")!.addEventListener("drop", () => drops++);
    const files = [{ name: "a.txt", mimeType: "text/plain", data: "YQ==", base64: "YQ==" }];
    expect(await run(UPLOAD_JS, { target: "#zone", files })).toMatchObject({ error: expect.stringContaining("inert"), noEffect: true });
    expect(drops).toBe(0);
  });
});

describe("SNAPSHOT_JS required", () => {
  it("flags a native required input, select and textarea, and omits the flag otherwise", () => {
    document.body.innerHTML =
      '<input aria-label="Email" required><select aria-label="Country" required><option>A</option></select><textarea aria-label="Bio" required></textarea><input aria-label="Nick">';
    const res = snap();
    expect(entry(res, "Email").required).toBe(true);
    expect(entry(res, "Country").required).toBe(true);
    expect(entry(res, "Bio").required).toBe(true);
    expect(entry(res, "Nick")).not.toHaveProperty("required");
  });

  it("flags an own aria-required=true, not aria-required=false", () => {
    document.body.innerHTML = '<div role="textbox" contenteditable="true" aria-label="A" aria-required="true"></div><div role="textbox" contenteditable="true" aria-label="B" aria-required="false"></div>';
    const res = snap();
    expect(entry(res, "A").required).toBe(true);
    expect(entry(res, "B")).not.toHaveProperty("required");
  });

  it("flags every native radio of a group when one is required", () => {
    document.body.innerHTML =
      '<form><input type="radio" name="p" aria-label="One" required><input type="radio" name="p" aria-label="Two"></form><input type="radio" name="q" aria-label="Other">';
    const res = snap();
    expect(entry(res, "One").required).toBe(true);
    expect(entry(res, "Two").required).toBe(true);
    expect(entry(res, "Other")).not.toHaveProperty("required");
  });

  it("flags role=radio inside an aria-required radiogroup", () => {
    document.body.innerHTML =
      '<div role="radiogroup" aria-required="true"><div role="radio" aria-checked="false" tabindex="0">Red</div></div><div role="radiogroup"><div role="radio" aria-checked="false" tabindex="0">Blue</div></div>';
    const res = snap();
    expect(entry(res, "Red").required).toBe(true);
    expect(entry(res, "Blue")).not.toHaveProperty("required");
  });
});
