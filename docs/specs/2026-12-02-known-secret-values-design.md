# Known secret values

Date: 2026-12-02. Status: approved (autopilot).

## Problem

The controller hides a secret only by the field that holds it (`penIsSecretField`:
type=password, autocomplete current-/new-password, password-like name or id, or a
field once seen as type=password). Two gaps remain:

1. A secret in a field that is not password-like (an API token in `name="key"`, a
   login form with a plain `type=text` password) is shown by the snapshot (value up to
   100 chars), by `browse_read`, and in screenshots.
2. Text the agent types is dropped from a trace only when the target looks secret
   by name. A secret typed into another field is stored in the trace args and the
   repro `fill` verbatim, and a frame of that step shows it.

The host (Sideform Light's main process) knows real secret values: the password its
saved-login fill types. The controller has no way to learn them.

## Design

### Controller API

```ts
controller.addSecretValues(values: string[], opts?: { origin?: string }): void
controller.clearSecretValues(): void
```

- Values shorter than 4 chars are ignored (redacting "a" would break every text).
- Stored in memory per controller. Never logged, never returned, never put in an error.
- `origin` (scheme://host[:port]) scopes the page-side check below. Without it the
  value is used only for output scrubbing (Node side).

### Output scrubbing (Node side)

Every string the controller returns to its caller (snapshot text, read text, find,
act results, error messages, extract, console/network entries, title, url) is
scrubbed: each occurrence of a known value becomes `[secret]`. Image data is not
touched (screenshots are handled by the mask). Longest value first, so a value that
contains another is replaced whole.

### Page side (marks the field)

Before a snapshot, a screenshot (mask), a fixture capture and an assert, when the top
document's origin has values, the controller runs `SECRET_VALUES_FIND_JS` with those
values in an isolated world (`executeJavaScriptIsolated`: own globals and DOM
prototypes, so a page cannot patch a function the script calls and read the values).
The script compares `location.origin` with the origin the values belong to before it
touches a value (the tab may have navigated), and tags every input/textarea (shadow
roots included) whose `.value` contains a value with a random nonce attribute. The
main world (`SECRET_VALUES_ADOPT_JS`) gets only the nonce: it puts the tagged fields
into the existing per-document WeakSet (`penMarkSecret`) and removes the attribute.
From then on the existing rules hide the field everywhere (`penIsSecretField` sees the
WeakSet). The find first removes any tag an earlier failed run left; after a failed
adopt the controller runs a cleanup (adopt with no nonce), and the capture drops every
`data-pen-*` attribute anyway. A handle without an isolated world gets no values at all.
Each step is bounded (3 s). When the mark does not finish (no isolated world, a timeout,
an error) a screenshot is refused, like a failed password mask; the snapshot, capture
and assert go on (their text is scrubbed). Values of another origin are never sent to a
page.

### Typed text

A `type` action reports its capture as secret (`ReproCapture.secret`, which the trace
recorder already honours) when:
- the target is a secret field after typing (existing rule plus the mark above), or
- the typed text contains a known value, or
- the field has autocomplete `one-time-code`, `cc-number`, `cc-csc` or `cc-exp`.

The field check comes from the repro locator (before the action) or, with or without
`repro`, from CLICK_RESOLVE_JS while typing (the CDP typing path: a password-like or
marked field, or the autocomplete above); a field marked by an earlier snapshot counts. The marker `__repro: { secret: true }` is attached with or
without `repro`, also to a failed type (the controller resolves `{ error }` with the
marker instead of throwing); a batch carries it in `__repro.batch`, at the failed
entry's index too.

The trace recorder: when the capture of a typed action is secret, the recorded args
of that action do not hold the text (`[redacted]`), its repro is `fill` with
`secret: true`, and no frame or DOM snapshot is taken for that step (same as
`typedSecret`), also when the step failed. A typed action without a controller result
loses its text too, without the frame rule changing (fail closed): a failed or thrown
single `type`, batch entries at and after the stop, a batch refused before it started,
and a `browse_act` still pending at `finish()`. The QA step trail redacts the same way
(plus the name-based `redactTraceArgsTracked` rules).

A repro locator (act or assert) that holds a known value becomes a `secret` gap: the
`__repro` capture is host-only and is not scrubbed.

The checkpoint journal flags a `type` step `secret: true` (the text stays in the host's
fixture) when its text contains a known value or SELECTOR_JS finds the field secret; a
trace's fixture setup never keeps the text of a flagged step.

## Not covered

- A secret the user pasted into the chat and the agent types into a plain field
  that has no secret marker: nothing can tell it from normal text. The model has
  the value anyway (it is in the chat).
- Iframes: the page-side mark runs in the top document and its shadow roots.
- A page handle without `executeJavaScriptIsolated` (the Playwright adapter today):
  no page-side mark; the output scrub still applies.
- The screenshot mask covers input/textarea fields only. A value the page shows as
  plain text is scrubbed from text output but visible in a screenshot.
- Scrubbing finds a value as is and in its HTML-escaped, URL-encoded (`%20` and `+`)
  and JSON-escaped forms. Other encodings (base64, a page's own masking, case
  changes) are not found. A value cut by page-side truncation is masked only when its
  start (4+ chars) is directly followed by a cut mark (`...` or `…`). The group context
  of a slider label (cut to 50) and its own label (cut to 40) now end with `…`. Cuts
  without a mark are not covered: the element label cap (120 chars), the nearby text
  of a slider (40), a field value cut by the snapshot, and a value whose start was cut
  off. Text without a cut mark is never masked by a prefix.
- Without `repro`, the field check runs only on the CDP typing path (CLICK_RESOLVE_JS);
  the legacy DOM typing path and frame-routed types are marked only by a known value
  in the text. The name-based trace redaction still applies.
- A step whose tool call throws before any output (the bridge, not the controller)
  carries no marker; the controller itself resolves `{ error }` with the marker for
  a secret type instead of throwing.

## Consumers

Sideform Light main calls `addSecretValues([password], { origin })` when its
saved-login fill types a password, and `clearSecretValues()` when the agent session
ends or resets.
