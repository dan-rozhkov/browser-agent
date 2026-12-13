// @vitest-environment happy-dom
import { describe, it, expect, beforeEach } from "vitest";
import { ARGS_MARKER, CLICK_JS, CLICK_RESOLVE_JS, TYPE_JS } from "../../src/controller/pageScripts.js";

/** Runs a page script in the happy-dom document, like page.evaluate would. */
function run(script: string, args: unknown): any {
  return (0, eval)(script.replace(ARGS_MARKER, () => JSON.stringify(args)));
}

const SR_ONLY_STYLE =
  "<style>.visually-hidden{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}</style>";

beforeEach(() => {
  document.body.innerHTML = "";
  (window as any).__penSigTarget = null;
  // happy-dom has no layout: every element gets a box, except the sr-only
  // pattern (1x1) and display:none.
  Element.prototype.getBoundingClientRect = function (this: Element) {
    if (this.classList.contains("visually-hidden")) {
      return { x: 0, y: 0, top: 0, left: 0, right: 1, bottom: 1, width: 1, height: 1, toJSON() {} } as DOMRect;
    }
    if (getComputedStyle(this).display === "none") {
      return { x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, toJSON() {} } as DOMRect;
    }
    return { x: 0, y: 0, top: 0, left: 0, right: 100, bottom: 20, width: 100, height: 20, toJSON() {} } as DOMRect;
  };
});

function stamped(): Element | null {
  return document.querySelector("[data-pen-sig-target]");
}

const TODO_FORM =
  SR_ONLY_STYLE +
  '<form><label for="new-todo" class="visually-hidden">New todo</label>' +
  '<input id="new-todo" placeholder="What needs to be done?"><button>Add</button></form>';

describe("a text target that names a control through a label", () => {
  it("types into the input an sr-only <label for> names (TYPE_JS)", () => {
    document.body.innerHTML = TODO_FORM;
    const res = run(TYPE_JS, { target: "New todo", text: "Buy milk" });
    expect(res.error).toBeUndefined();
    expect((document.getElementById("new-todo") as HTMLInputElement).value).toBe("Buy milk");
  });

  it("resolves the sr-only label to its input for a type (CLICK_RESOLVE_JS, TYPE_TEXT)", () => {
    document.body.innerHTML = TODO_FORM;
    const res = run(CLICK_RESOLVE_JS, { target: "New todo", operation: "TYPE_TEXT" });
    expect(res.error).toBeUndefined();
    expect(res.editable).toBe(true);
    expect(stamped()).toBe(document.getElementById("new-todo"));
  });

  it("aims a click at the input, not the 1x1 sr-only label (CLICK_RESOLVE_JS, CLICK)", () => {
    document.body.innerHTML = TODO_FORM;
    const res = run(CLICK_RESOLVE_JS, { target: "New todo", operation: "CLICK" });
    expect(res.error).toBeUndefined();
    expect(stamped()).toBe(document.getElementById("new-todo"));
  });

  it("clicks the input an sr-only label names (CLICK_JS)", () => {
    document.body.innerHTML = TODO_FORM;
    let clicked = "";
    document.getElementById("new-todo")!.addEventListener("click", () => (clicked = "input"));
    run(CLICK_JS, { target: "New todo" });
    expect(clicked).toBe("input");
    expect(stamped()).toBe(document.getElementById("new-todo"));
  });

  it("types into the control a visible wrapping label names", () => {
    document.body.innerHTML = "<label><span>Email</span> <input id='email' type='email'></label>";
    const res = run(TYPE_JS, { target: "Email", text: "a@b.c" });
    expect(res.error).toBeUndefined();
    expect((document.getElementById("email") as HTMLInputElement).value).toBe("a@b.c");
  });

  it("types into the textbox an aria-labelledby source names, even a display:none one", () => {
    document.body.innerHTML =
      "<span id='lbl' style='display:none'>Search query</span><div><input id='q' aria-labelledby='lbl'></div>";
    const res = run(TYPE_JS, { target: "Search query", text: "milk" });
    expect(res.error).toBeUndefined();
    expect((document.getElementById("q") as HTMLInputElement).value).toBe("milk");
  });

  it("keeps a visible label as the click target", () => {
    document.body.innerHTML = "<label for='agree'>I agree</label><input id='agree' type='checkbox'>";
    const res = run(CLICK_RESOLVE_JS, { target: "I agree", operation: "CLICK" });
    expect(res.error).toBeUndefined();
    expect(stamped()?.tagName).toBe("LABEL");
  });

  it("keeps the visible label of a hidden-on-purpose checkbox as the click target", () => {
    document.body.innerHTML =
      "<label for='opt' class='visually-hidden'>Hidden</label><input id='opt' type='checkbox' style='opacity:0'>" +
      "<label for='opt2'>Dark mode</label><input id='opt2' type='checkbox' style='opacity:0'>";
    run(CLICK_RESOLVE_JS, { target: "Dark mode", operation: "CLICK" });
    expect(stamped()?.tagName).toBe("LABEL");
  });

  it("does not swap a heading that titles a dialog for the dialog", () => {
    document.body.innerHTML =
      "<div role='dialog' aria-labelledby='t'><h2 id='t'>Settings</h2><input></div>";
    run(CLICK_RESOLVE_JS, { target: "Settings", operation: "CLICK" });
    expect(stamped()?.tagName).toBe("H2");
  });
});
