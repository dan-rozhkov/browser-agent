# CLAUDE.md

`@sideform/browser-agent`: a goal-driven browser agent library, extracted from pen-editor. `README.md` has the API, `docs/design.md` the design, `docs/migration-plan.md` how consumers move onto it, `docs/controller-notes.md` the controller design notes and fix history (moved from pen-editor-desktop).

Run `npm run lint`, `test` and `build` before you call work done. Don't pipe them through `tail` and trust the exit code (a pipe hides it); check the output. `npm run example` and the `*-smoke` scripts need API keys and network.

## Invariants

- No imports from the pen-editor repos, Electron, Fastify or Zustand. This package must stand alone.
- `src/loop`, `src/policy` and `src/fixture` are isomorphic (they run in browsers): no `node:*` imports, no `ai` import outside `src/adapters/aiSdk.ts` and `src/agent/aiSdk.ts` (the rest of `src/agent` is `ai`-free, `qa.ts` included), no Playwright outside `src/adapters/playwright.ts`.
- `src/shared` is neutral, zod-free code for both controller and agent; the controller must not import from `src/agent`. The `agent/session` and `agent/execute` entries stay zod-free.
- The loop never imports the policy at runtime (type-only imports are fine). It reaches the policy only through a `BrowseBackend`.
- The action-cache `localStorage` key and blob format stay compatible with pen-editor, so a consumer keeps its existing cache after migration.
- The HTTP-response shape at the loop/backend seam stays (status, ok, body, retryAfterSec). `createLocalBackend` and `createHttpBackend` must stay indistinguishable to the loop.
- Adapters carry optional peer dependencies; the root barrel never re-exports them. Name collisions between layers are resolved explicitly in `src/index.ts`.
- `package.json` `exports` and `typesVersions` map each subpath to `dist/`; keep them in step when you add an entry point.
- `BrowserTarget.resetSession` and `routeRequests` (QA start) clear or intercept a whole browser context. A target in a profile the user also logs into (pen-editor-desktop's built-in browser) must scope them: `routeRequests` to the agent's own tabs (CDP `Fetch` per tab, never a profile-wide hook) and `resetSession` to the `origins` it is given (never "clear everything", or the user is logged out of every site). A network mock must be removed by `release()` when the task ends.
- Relative imports use the `.js` suffix.
- Fixes land here first. Don't patch the copies in the consumer repos (pen-editor, backend, desktop).

## Releases

- release-please makes releases. Use Conventional Commits. When a release PR is open, merge it: this bumps the version, writes `CHANGELOG.md`, makes the tag and the GitHub release. Don't write manual `chore: release` commits or tags.
- Versioning while 0.x: `feat` and `fix` bump the patch (0.2.x). A breaking change bumps the minor (0.3.0).
- Consumers pin an exact git tag (`#v0.2.13`). Renovate in each consumer opens a PR that moves the tag; it automerges a patch bump when the consumer's CI is green, a minor bump waits for a human.
- The release PR is made with `GITHUB_TOKEN`, so CI does not run on it. The publish job runs lint and test again before `npm publish`. If it fails, the tag exists but npm does not have the version: fix the cause and re-run the job.
- Don't run `npm publish` by hand (`prepublishOnly` stops it outside GitHub Actions). Publishing uses npm trusted publishing (OIDC from `release.yml`, no `NPM_TOKEN`); on a 404 or 403, check the trusted publisher on npmjs.com first.

## Testing

- Fakes, not mocks of host modules: `test/policy/browseFakes.ts`, `structuredModelFakes.ts`, `test/loop/helpers.ts`.
- No network, no real LLM, no real browser. Browser tests use fake `BrowserTarget`/`BrowserPageHandle`.
- The policy fails open (a throwing `DecisionClient` becomes a `retry` decision), so to test an error branch of a wrapper, make the entry point throw (see `test/adapters/localBackend.test.ts`).
- Don't weaken a moved assertion to make a test pass.

## Provenance

The code was copied from pen-editor-desktop `3d8f975`, pen-editor-backend `53f710e` and pen-editor `792b4e30`. Comments that cite pen-editor specs (`docs/superpowers/specs/...`, "Addendum", "Review Focus") are historical provenance: those files are not in this repo. Keep them; they explain why a rule exists.
