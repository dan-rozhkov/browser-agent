import { describe, expect, it } from "vitest";
import { createCommitObserver, type CommitCandidate } from "../../src/agent/commitObserver.js";

const snapshot = (elements: unknown[], snapshotId = "s1") => ({ snapshotId, url: "https://shop.test/cart", title: "Cart", elements });
const ELEMENTS = [
  { index: 0, tag: "a", label: "Home", ops: ["CLICK"] },
  { index: 1, tag: "button", label: "Place your order", ops: ["CLICK"] },
  { index: 2, tag: "input", label: "Phone", ops: ["CLICK", "TYPE_TEXT"] },
  { index: 3, tag: "input", role: "radio", checked: false, label: "Pay with card", ops: ["CLICK"] },
  { index: 4, tag: "input", label: "Search products", ops: ["CLICK", "TYPE_TEXT"] },
];

function setup(elements: unknown[] = ELEMENTS) {
  const seen: CommitCandidate[] = [];
  const observer = createCommitObserver((c) => seen.push(c));
  observer.afterCall("browse_open", JSON.stringify({ url: "https://shop.test/cart", snapshot: snapshot(elements) }));
  return { seen, observer, act: (input: unknown) => observer.beforeCall("browse_act", input) };
}

describe("createCommitObserver", () => {
  it("reports a click by index with the label, the kind and the page", () => {
    const { seen, act } = setup();
    act({ action: "click", index: 1, snapshotId: "s1" });
    expect(seen).toEqual([{ kind: "purchase", label: "Place your order", url: "https://shop.test/cart", title: "Cart" }]);
  });

  it("ignores harmless labels, choice controls, other actions and other tools", () => {
    const { seen, act, observer } = setup();
    act({ action: "click", index: 0 });
    act({ action: "click", index: 3 });
    act({ action: "hover", index: 1 });
    act({ action: "click", index: 99 });
    observer.beforeCall("browse_read", { action: "click", index: 1 });
    expect(seen).toEqual([]);
  });

  it("does not resolve an index of another snapshot", () => {
    const { seen, act } = setup();
    act({ action: "click", index: 1, snapshotId: "old" });
    expect(seen).toEqual([]);
  });

  it("uses the newest element table, from browse_snapshot too", () => {
    const { seen, act, observer } = setup();
    observer.afterCall("browse_snapshot", JSON.stringify(snapshot([{ index: 1, tag: "button", label: "Delete account" }], "s2")));
    act({ action: "click", index: 1, snapshotId: "s2" });
    expect(seen.map((c) => c.kind)).toEqual(["delete"]);
  });

  it("reports a click by target or element text, also without a table entry", () => {
    const { seen, act } = setup();
    act({ action: "click", target: "place your order" });
    act({ action: "click", element: "the Buy now button" });
    act({ action: "click", target: "Home" });
    expect(seen.map((c) => c.label)).toEqual(["Place your order", "the Buy now button"]);
  });

  it("reports every commit click of a batch; entries take the top-level snapshotId", () => {
    const { seen, act } = setup();
    act({ snapshotId: "s1", actions: [{ action: "type", index: 2, text: "1" }, { action: "click", index: 1 }] });
    act({ snapshotId: "old", actions: [{ action: "click", index: 1 }] });
    expect(seen).toHaveLength(1);
  });

  it("reports Enter after typing beside a commit button, not in a search field and not without typing", () => {
    const { seen, act } = setup();
    act({ action: "press", key: "Enter" });
    act({ action: "type", index: 4, text: "mug" });
    act({ action: "press", key: "Enter" });
    expect(seen).toEqual([]);
    act({ action: "type", index: 2, text: "555" });
    act({ action: "press", key: "Enter" });
    expect(seen).toMatchObject([{ label: "Place your order", enterField: "Phone" }]);
    act({ action: "press", key: "Enter" });
    expect(seen).toHaveLength(1);
  });

  it("treats Enter on a button as a click", () => {
    const { seen, act } = setup();
    act({ action: "press", key: "Enter", index: 1 });
    expect(seen).toMatchObject([{ label: "Place your order" }]);
    expect(seen[0]).not.toHaveProperty("enterField");
  });

  it("never throws: bad input, bad output, a throwing callback", () => {
    const observer = createCommitObserver(() => {
      throw new Error("boom");
    });
    expect(() => {
      observer.afterCall("browse_snapshot", '{"elements":');
      observer.afterCall("browse_snapshot", undefined);
      observer.beforeCall("browse_act", null);
      observer.beforeCall("browse_act", { actions: [null, 1] });
      observer.beforeCall("browse_act", { action: "click", target: "Buy now" });
    }).not.toThrow();
  });
});
