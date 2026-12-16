// Watches the browse tool calls of one run and reports every control with a
// commit-like label (reserve, buy, send, delete, publish, subscribe...) just
// before the agent uses it. It only reports: it never blocks, changes or delays
// a call. The host asks a decision model about the candidate (`checkCommit` in
// src/policy) and logs the answer. Zod-free (entry: `agent/session`).
//
// The label comes from the last element table the model got: the result of
// browse_snapshot, or the `snapshot` in a browse_open / browse_act result.
import { commitKind, type CommitKind } from "../shared/commitLabels.js";

export interface CommitCandidate {
  kind: CommitKind;
  /** The text of the control. */
  label: string;
  /** Set when the action is Enter in this field, beside the control `label`. */
  enterField?: string;
  /** The page of the last snapshot. */
  url: string;
  title: string;
}

export interface CommitObserver {
  /** Call it before the tool runs. Never throws. */
  beforeCall(toolName: string, input: unknown): void;
  /** Call it with the result string. Never throws. */
  afterCall(toolName: string, output: unknown): void;
}

interface Element {
  index: number;
  tag: string;
  label: string;
  role?: string;
  checked?: boolean;
  ops: string[];
}
interface Page {
  snapshotId: string;
  url: string;
  title: string;
  elements: Element[];
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const text = (v: unknown): string => (typeof v === "string" ? v : "");
const same = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();

// A radio, checkbox or option only selects a value: no commit. A switch can save at once, so it is not here.
const CHOICE_ROLES = new Set(["radio", "checkbox", "option", "menuitemradio"]);
const isChoice = (el: Element): boolean =>
  (el.role !== undefined && CHOICE_ROLES.has(el.role.toLowerCase())) || (el.tag === "input" && el.checked !== undefined);
const isButton = (el: Element): boolean =>
  !isChoice(el) &&
  (el.tag === "button" || el.role === "button" || (el.tag === "input" && el.ops.includes("CLICK") && !el.ops.includes("TYPE_TEXT")));
const SEARCH_LIKE = /(?<![\p{L}\p{N}])(?:search|find|query)|поиск|suche/iu;

function pageOf(value: unknown): Page | undefined {
  if (!isObject(value) || !Array.isArray(value.elements)) return undefined;
  const elements = value.elements.filter(
    (e): e is Record<string, unknown> => isObject(e) && typeof e.index === "number" && typeof e.label === "string",
  );
  return {
    snapshotId: text(value.snapshotId),
    url: text(value.url),
    title: text(value.title),
    elements: elements.map((e) => ({
      index: e.index as number,
      tag: text(e.tag),
      label: e.label as string,
      ops: Array.isArray(e.ops) ? e.ops.filter((op): op is string => typeof op === "string") : [],
      ...(typeof e.role === "string" ? { role: e.role } : {}),
      ...(typeof e.checked === "boolean" ? { checked: e.checked } : {}),
    })),
  };
}

export function createCommitObserver(onCandidate: (candidate: CommitCandidate) => void): CommitObserver {
  let page: Page | undefined;
  /** The field of the last `type`, until another action follows. */
  let typedInto: string | undefined;

  /** The element an entry names, or its own words when the table does not have it. */
  function controlOf(entry: Record<string, unknown>, snapshotId: string): { label: string; el?: Element } | undefined {
    if (typeof entry.index === "number") {
      // An index of another snapshot names another element: no guess.
      if (!page || (snapshotId !== "" && snapshotId !== page.snapshotId)) return undefined;
      const el = page.elements.find((e) => e.index === entry.index);
      return el ? { label: el.label, el } : undefined;
    }
    const words = text(entry.target) || text(entry.element);
    if (words === "") return undefined;
    const el = page?.elements.find((e) => same(e.label, words));
    return el ? { label: el.label, el } : { label: words };
  }

  function report(label: string, enterField?: string): void {
    const kind = commitKind(label);
    if (!kind) return;
    onCandidate({ kind, label, ...(enterField !== undefined ? { enterField } : {}), url: page?.url ?? "", title: page?.title ?? "" });
  }

  function observe(entry: Record<string, unknown>, topSnapshotId: string): void {
    const snapshotId = text(entry.snapshotId) || topSnapshotId;
    const action = text(entry.action);
    if (action === "type") {
      typedInto = controlOf(entry, snapshotId)?.label ?? "";
      return;
    }
    const field = typedInto;
    typedInto = undefined;
    if (action === "click") {
      const control = controlOf(entry, snapshotId);
      if (control && !(control.el && isChoice(control.el))) report(control.label);
    } else if (action === "press" && same(text(entry.key), "enter")) {
      const control = controlOf(entry, snapshotId);
      // Enter on a button is a click on it.
      if (control?.el && isButton(control.el)) return report(control.label);
      // Enter in a field that was just filled submits its form: look for the commit button beside it.
      if (field === undefined || SEARCH_LIKE.test(control?.label ?? field)) return;
      const button = page?.elements.find((e) => isButton(e) && commitKind(e.label) !== null);
      if (button) report(button.label, control?.label ?? field);
    }
  }

  return {
    beforeCall(toolName, input) {
      try {
        if (toolName !== "browse_act" || !isObject(input)) return;
        const top = text(input.snapshotId);
        if (!Array.isArray(input.actions)) return observe(input, top);
        for (const entry of input.actions) if (isObject(entry)) observe(entry, top);
      } catch {
        // An observer must not change the run.
      }
    },
    afterCall(_toolName, output) {
      try {
        if (typeof output !== "string" || !output.includes('"elements"')) return;
        const result: unknown = JSON.parse(output);
        if (!isObject(result)) return;
        page = pageOf(result.snapshot) ?? pageOf(result) ?? page;
      } catch {
        // Not JSON: no new page.
      }
    },
  };
}
