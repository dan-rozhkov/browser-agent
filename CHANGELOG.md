# Changelog

## [0.5.3](https://github.com/dan-rozhkov/browser-agent/compare/v0.5.2...v0.5.3) (2026-12-16)


### Features

* **adapters:** route google/* decision models to OpenRouter ([7aab8ba](https://github.com/dan-rozhkov/browser-agent/commit/7aab8ba7f4b280022b287d1f08879efa8edaee58))
* **adapters:** route google/* decision models to OpenRouter ([840c247](https://github.com/dan-rozhkov/browser-agent/commit/840c247b2a707e120120ce2c79782a466832ed6c))
* **agent:** commit observer, checkCommit and a wider commit-label filter ([4eb20e8](https://github.com/dan-rozhkov/browser-agent/commit/4eb20e8acc9bcfdb934a57c6cc908a96cec81362))
* **agent:** commit observer, checkCommit and a wider commit-label filter ([5050ea6](https://github.com/dan-rozhkov/browser-agent/commit/5050ea662aefc0fa4bb3de850895496363a80a9a))

## [0.5.2](https://github.com/dan-rozhkov/browser-agent/compare/v0.5.1...v0.5.2) (2026-12-16)


### Features

* **controller:** required and inert in the page snapshot ([51d0ef7](https://github.com/dan-rozhkov/browser-agent/commit/51d0ef7b437fe1b70b6ce2e77a62d86f366248b0))
* **mcp:** record the current page in place with page.screencast ([6b74c66](https://github.com/dan-rozhkov/browser-agent/commit/6b74c6608c4e26d50976f2d2d2f8e5c99f1abbd9))

## [0.5.1](https://github.com/dan-rozhkov/browser-agent/compare/v0.5.0...v0.5.1) (2026-12-14)


### Features

* **agent:** stop rule in the subagent prompt ([2c5de9b](https://github.com/dan-rozhkov/browser-agent/commit/2c5de9b914064c227c088596d9ea3845b43629bb))
* **agent:** stop rule in the subagent prompt ([255b115](https://github.com/dan-rozhkov/browser-agent/commit/255b1152a6ac428cd3798599a73161aeddeadcc1))

## [0.5.0](https://github.com/dan-rozhkov/browser-agent/compare/v0.4.13...v0.5.0) (2026-12-14)


### ⚠ BREAKING CHANGES

* **explore:** with an OpenRouter key and no BROWSER_AGENT_JUDGE_MODEL, live asserts and explore scenarios now make a judge request, and a judge error fails an assert. Set BROWSER_AGENT_JUDGE_MODEL=off for the old behavior.

### Features

* **explore:** judge passes with openai/gpt-6-luna by default on OpenRouter ([cabd542](https://github.com/dan-rozhkov/browser-agent/commit/cabd5420382fe73161cd425d8505772a72dc9c87))
* **mcp:** browse_open_test opens a test and stops where it failed ([b6fd6d8](https://github.com/dan-rozhkov/browser-agent/commit/b6fd6d8e59640fec5a4a8c7105e5b000f4544afa))
* **mcp:** browse_open_test runs one test on the session's browser and stops where it failed ([1a11922](https://github.com/dan-rozhkov/browser-agent/commit/1a11922b3cb7d90d7028fb6a9c15acd6f65ca740))


### Bug Fixes

* **explore:** cut false alarms: show key focus, re-run and triage failures ([deddaac](https://github.com/dan-rozhkov/browser-agent/commit/deddaac5c0cd5d3f7d9dd55b9b53fc2095e9ca71))
* **explore:** cut false alarms: show key focus, re-run and triage failures ([89efeaf](https://github.com/dan-rozhkov/browser-agent/commit/89efeaf03b000b91b570aa9fdf8881e9072b6a7c))
* **explore:** keep the finding when every check is quoted, sample the second triage answer, keep field text out of focused labels ([e9f88fb](https://github.com/dan-rozhkov/browser-agent/commit/e9f88fb0de811c53523efc0d9254fbeb4f9caba1))
* **mcp:** browse_open_test runs exactly the chosen test, once ([b3a1435](https://github.com/dan-rozhkov/browser-agent/commit/b3a1435444a22bf4ab6b4d976b711a42a95e65f8))

## [0.4.13](https://github.com/dan-rozhkov/browser-agent/compare/v0.4.12...v0.4.13) (2026-12-13)


### Features

* agent steps in tests, MCP server and explore CLI ([1e80892](https://github.com/dan-rozhkov/browser-agent/commit/1e8089269e42bcf8714e7c59341be23fb26d27bd))
* **explore:** add browser-agent-explore, a diff-driven exploratory QA CLI ([db51020](https://github.com/dan-rozhkov/browser-agent/commit/db51020a31da500d709185877cbc34ef374ef2be))
* **mcp:** add a stdio MCP server with a live browser for coding agents ([f778b88](https://github.com/dan-rozhkov/browser-agent/commit/f778b88775483123c072583fc7f39218934a05a1))
* **test:** add the /test entry for agent steps in Playwright tests ([e7eb142](https://github.com/dan-rozhkov/browser-agent/commit/e7eb142ff3a2bde37e2c5d5ffd3819b1fcca070e))


### Bug Fixes

* **controller:** resolve a text target that matches a label to its control ([a46518c](https://github.com/dan-rozhkov/browser-agent/commit/a46518cd8f7c0b4617d053e4f533b7761102b911))
* **explore:** no pass for a stopped or unproven run, safe --out cleanup, redacted app URL ([f527a76](https://github.com/dan-rozhkov/browser-agent/commit/f527a76150c86529e8b1ed422cc0a5ee591676b0))
* **explore:** turn structured outputs on in modelFromEnv ([e66698e](https://github.com/dan-rozhkov/browser-agent/commit/e66698e9d7f0724d8c051953520972caa830d904))
* **mcp:** refuse a symlink at the output path and strip URL userinfo from results ([c154f8c](https://github.com/dan-rozhkov/browser-agent/commit/c154f8c7015ddcf0c6e2d79ed53e14fe8068a923))
* **test:** accept the STEP DONE marker anywhere in the answer ([3b1428b](https://github.com/dan-rozhkov/browser-agent/commit/3b1428b31960bb387e133330b76da3c0439e9d2b))
* **test:** cache only agent steps that replay what the live run proved ([01289e0](https://github.com/dan-rozhkov/browser-agent/commit/01289e0011dcaa89187e5f934dba1fde6e71743b))
* **test:** mark a browse_act that opened a tab as a popup gap in the repro ([dfc4896](https://github.com/dan-rozhkov/browser-agent/commit/dfc48966fee309fd4e8f3afce20365d4d490936c))

## [0.4.12](https://github.com/dan-rozhkov/browser-agent/compare/v0.4.11...v0.4.12) (2026-12-02)


### Features

* **controller:** hide known secret values the host registers ([c39cbb3](https://github.com/dan-rozhkov/browser-agent/commit/c39cbb3816a1f45b18d2447942d4ee98bfa9c7d7))

## [0.4.11](https://github.com/dan-rozhkov/browser-agent/compare/v0.4.10...v0.4.11) (2026-11-24)


### Bug Fixes

* **controller:** type short text into plain inputs key by key ([e6eaad4](https://github.com/dan-rozhkov/browser-agent/commit/e6eaad4bd3d238fdfa341c5657e28379f7cf4eb6))

## [0.4.10](https://github.com/dan-rozhkov/browser-agent/compare/v0.4.9...v0.4.10) (2026-11-15)


### Bug Fixes

* **controller:** no trusted popup keys on a focused dropdown &lt;select&gt; ([c396c19](https://github.com/dan-rozhkov/browser-agent/commit/c396c19bf133739afd1e8901ccfd9fae088aa22a))

## [0.4.9](https://github.com/dan-rozhkov/browser-agent/compare/v0.4.8...v0.4.9) (2026-11-15)


### Bug Fixes

* **controller:** no trusted mouse-down on a dropdown &lt;select&gt; ([efaaad7](https://github.com/dan-rozhkov/browser-agent/commit/efaaad70b9fc038a0a1b5412b5b9dac20c4af3d7))

## [0.4.8](https://github.com/dan-rozhkov/browser-agent/compare/v0.4.7...v0.4.8) (2026-11-01)


### Bug Fixes

* **cursor:** light arrow-only shadow, no grey smudge on light pages ([35d6455](https://github.com/dan-rozhkov/browser-agent/commit/35d645503ae8ac53b0d36cb6d0fbefa522c3aafb))

## [0.4.7](https://github.com/dan-rozhkov/browser-agent/compare/v0.4.6...v0.4.7) (2026-11-01)


### Features

* **cursor:** label pill looks like the app's Tooltip ([54ad178](https://github.com/dan-rozhkov/browser-agent/commit/54ad178c07e1ade23b82aa737bc28cbfc3273c81))

## [0.4.6](https://github.com/dan-rozhkov/browser-agent/compare/v0.4.5...v0.4.6) (2026-11-01)


### Features

* **cursor:** optional label pill and colour for CURSOR_JS ([398969c](https://github.com/dan-rozhkov/browser-agent/commit/398969c2d0f1a3c3aed39ecf5e4d8ef3fdb7181d))

## [0.4.5](https://github.com/dan-rozhkov/browser-agent/compare/v0.4.4...v0.4.5) (2026-10-30)


### Features

* **agent:** click and type at screenshot coordinates in native app windows ([7545245](https://github.com/dan-rozhkov/browser-agent/commit/754524525f64c36d17c4500a4bcea02b3358b3cd))

## [0.4.4](https://github.com/dan-rozhkov/browser-agent/compare/v0.4.3...v0.4.4) (2026-10-27)


### Bug Fixes

* **qa:** judge sees which element a check addressed and the page at the last check ([9f981c2](https://github.com/dan-rozhkov/browser-agent/commit/9f981c2ab94cc9837387c150136e025abf77a41a))

## [0.4.3](https://github.com/dan-rozhkov/browser-agent/compare/v0.4.2...v0.4.3) (2026-10-26)


### Features

* **qa:** export a QA run as a Playwright test ([d2cf6c6](https://github.com/dan-rozhkov/browser-agent/commit/d2cf6c603b0093996bba02ae02320bc6bd79cbfc))
* **trace:** DOM snapshot of a failed step ([0042019](https://github.com/dan-rozhkov/browser-agent/commit/0042019ba39517d90bd477ec51dbee3c089c90c3))

## [0.4.2](https://github.com/dan-rozhkov/browser-agent/compare/v0.4.1...v0.4.2) (2026-10-24)


### Features

* **qa:** tell the QA subagent not to guess URLs ([077d8f8](https://github.com/dan-rozhkov/browser-agent/commit/077d8f88decd98fd7e3d8c93707d39bace2cdbe6))

## [0.4.1](https://github.com/dan-rozhkov/browser-agent/compare/v0.4.0...v0.4.1) (2026-10-24)


### Features

* **qa:** per-item results in qa_verdict, boundary rule for missing features ([a1fdffc](https://github.com/dan-rozhkov/browser-agent/commit/a1fdffc5948258063332b0348208e52965f95afa))

## [0.4.0](https://github.com/dan-rozhkov/browser-agent/compare/v0.3.9...v0.4.0) (2026-10-23)


### ⚠ BREAKING CHANGES

* the optional ai peer dependency is now ^7.0.0 (was ^6.0.0 || ^7.0.0). Consumers of the ai-sdk adapter and agent/ai-sdk must use AI SDK 7.

### Features

* require AI SDK 7; browse_screenshot image as a file part ([c8d1e6b](https://github.com/dan-rozhkov/browser-agent/commit/c8d1e6bf1981cf37e12f94ac0981b7eaa3c19847))


### Bug Fixes

* use generateText with Output.object instead of deprecated generateObject ([94b06e4](https://github.com/dan-rozhkov/browser-agent/commit/94b06e4768455e92966c653479735f794c5e24bd))

## [0.3.9](https://github.com/dan-rozhkov/browser-agent/compare/v0.3.8...v0.3.9) (2026-10-23)


### Features

* accept AI SDK 7 as the ai peer ([eb8c0b0](https://github.com/dan-rozhkov/browser-agent/commit/eb8c0b08cdfa3c5dc851bbf929c7540eb1d819dc))

## [0.3.8](https://github.com/dan-rozhkov/browser-agent/compare/v0.3.7...v0.3.8) (2026-10-22)


### Features

* **qa:** infer the type of a QA check when it is unambiguous ([6da89a0](https://github.com/dan-rozhkov/browser-agent/commit/6da89a0e440682294a1b246a7d60292d2b5b2510))

## [0.3.7](https://github.com/dan-rozhkov/browser-agent/compare/v0.3.6...v0.3.7) (2026-10-22)


### Features

* **qa:** unmatched mocks, CSS-only checks, screenshot waitFor ([1e36b44](https://github.com/dan-rozhkov/browser-agent/commit/1e36b44f4bcb6648be73c2f39f17b7da2660475f))

## [0.3.6](https://github.com/dan-rozhkov/browser-agent/compare/v0.3.5...v0.3.6) (2026-10-21)


### Bug Fixes

* **controller:** a revealed password never reaches the model ([78e6dfe](https://github.com/dan-rozhkov/browser-agent/commit/78e6dfee33d4fe333f0c8636c89efa33869043fe))

## [0.3.5](https://github.com/dan-rozhkov/browser-agent/compare/v0.3.4...v0.3.5) (2026-10-21)


### Features

* **agent:** secret placeholders the model never sees ([8a950fd](https://github.com/dan-rozhkov/browser-agent/commit/8a950fd742bdaf22243ad67d2b670c1ce9c909eb))

## [0.3.4](https://github.com/dan-rozhkov/browser-agent/compare/v0.3.3...v0.3.4) (2026-10-21)


### Features

* **trace:** request log, batch actions and a frame after a failed step ([d531838](https://github.com/dan-rozhkov/browser-agent/commit/d531838bd23ca0d2c62813a393d048af658636dd))

## [0.3.3](https://github.com/dan-rozhkov/browser-agent/compare/v0.3.2...v0.3.3) (2026-10-21)


### Bug Fixes

* **trace:** no typed secrets in trace.qa, page-load errors on the open step ([a560596](https://github.com/dan-rozhkov/browser-agent/commit/a5605965403aba8080bd783e9bca68f95680b186))

## [0.3.2](https://github.com/dan-rozhkov/browser-agent/compare/v0.3.1...v0.3.2) (2026-10-20)


### Features

* **agent:** browse run trace format and recorder ([bdbf4c9](https://github.com/dan-rozhkov/browser-agent/commit/bdbf4c9451b56ac86b79ac8b298d9b8b21289962))

## [0.3.1](https://github.com/dan-rozhkov/browser-agent/compare/v0.3.0...v0.3.1) (2026-10-20)


### Bug Fixes

* **electron:** drive the app window, not an empty service window ([6dc8618](https://github.com/dan-rozhkov/browser-agent/commit/6dc86181e1fd4f3bf1ee1bd9e2cd42a1b0705dbd))

## [0.3.0](https://github.com/dan-rozhkov/browser-agent/compare/v0.2.29...v0.3.0) (2026-10-20)


### ⚠ BREAKING CHANGES

* **cursor:** BrowserController no longer accepts `cursorMotion`.

### Features

* **cursor:** one agent cursor motion ([f196795](https://github.com/dan-rozhkov/browser-agent/commit/f196795f9249678bded44b31b09ab6713d58b707))

## [0.2.29](https://github.com/dan-rozhkov/browser-agent/compare/v0.2.28...v0.2.29) (2026-10-20)


### Bug Fixes

* **electron:** a failed launch on the user's profile does not kill the app ([3965410](https://github.com/dan-rozhkov/browser-agent/commit/396541010a70238f8ed3cba26d2082b5b754c63a))

## [0.2.28](https://github.com/dan-rozhkov/browser-agent/compare/v0.2.27...v0.2.28) (2026-10-20)


### Bug Fixes

* **electron:** never kill an app that runs on the user's profile ([7682a45](https://github.com/dan-rozhkov/browser-agent/commit/7682a45b6ff8b22db3347c3e4fceea4d8ae78959))

## [0.2.27](https://github.com/dan-rozhkov/browser-agent/compare/v0.2.26...v0.2.27) (2026-10-20)


### Features

* **electron:** work with an app the user already has open ([db10f65](https://github.com/dan-rozhkov/browser-agent/commit/db10f651e9e18cf7b2f9fcc4a3fd15b7b7bbc301))

## [0.2.26](https://github.com/dan-rozhkov/browser-agent/compare/v0.2.25...v0.2.26) (2026-10-19)


### Features

* **agent:** opt-in browse_open app field to launch a desktop app ([2ac2093](https://github.com/dan-rozhkov/browser-agent/commit/2ac2093ed99ff1a07f819d3ec8024a78634b234b))

## [0.2.25](https://github.com/dan-rozhkov/browser-agent/compare/v0.2.24...v0.2.25) (2026-10-19)


### Features

* **adapters:** drive Electron desktop apps over CDP (launchElectronApp) ([9f9b50a](https://github.com/dan-rozhkov/browser-agent/commit/9f9b50a9bd7fbbb964f0f136b6d1341e19903934))

## [0.2.24](https://github.com/dan-rozhkov/browser-agent/compare/v0.2.23...v0.2.24) (2026-10-19)


### Features

* **agent:** qa.judge — a second model reviews a passed QA outcome ([fa8645d](https://github.com/dan-rozhkov/browser-agent/commit/fa8645d1f271ce14047ddb493a46f530a39900f4))

## [0.2.23](https://github.com/dan-rozhkov/browser-agent/compare/v0.2.22...v0.2.23) (2026-10-18)


### Features

* **agent:** browse_act viewport action to change device emulation mid-run ([180243d](https://github.com/dan-rozhkov/browser-agent/commit/180243d97a213e8d7946bc17f86292473e3cd00e))

## [0.2.22](https://github.com/dan-rozhkov/browser-agent/compare/v0.2.21...v0.2.22) (2026-10-18)


### Bug Fixes

* emulation fidelity and data-URL screenshots found by the live smoke ([6de0ccb](https://github.com/dan-rozhkov/browser-agent/commit/6de0ccbaf9bfef8e10a6100353cc1223ffabf9c4))

## [0.2.21](https://github.com/dan-rozhkov/browser-agent/compare/v0.2.20...v0.2.21) (2026-10-18)


### Features

* QA diagnostics, deterministic checks, device emulation and file upload ([eb82ee1](https://github.com/dan-rozhkov/browser-agent/commit/eb82ee1a77ea6c1ecf111ec48c7f63c5200651fb))

## [0.2.20](https://github.com/dan-rozhkov/browser-agent/compare/v0.2.19...v0.2.20) (2026-10-17)


### Bug Fixes

* **agent:** QA prompt lets the scenario submit forms and ends on the verdict ([a5753b1](https://github.com/dan-rozhkov/browser-agent/commit/a5753b1c2f1ad74f4c39f75df8db7fe4620994b7))

## [0.2.19](https://github.com/dan-rozhkov/browser-agent/compare/v0.2.18...v0.2.19) (2026-10-17)


### Features

* **agent:** zod-free QA core in agent/session, endsRun hook ([8e675fb](https://github.com/dan-rozhkov/browser-agent/commit/8e675fb7d0282c5ea590446cc6dbc70ecaf10699))

## [0.2.18](https://github.com/dan-rozhkov/browser-agent/compare/v0.2.17...v0.2.18) (2026-10-17)


### Features

* **agent:** QA mode in runBrowseAgent, replaces runQaSuite ([d50018b](https://github.com/dan-rozhkov/browser-agent/commit/d50018b52b0a8be0d48ceb422bae2b6f32eccffe))

## [0.2.17](https://github.com/dan-rozhkov/browser-agent/compare/v0.2.16...v0.2.17) (2026-10-16)


### Features

* **agent:** createRunCheckpoint, the run-end checkpoint lifecycle ([1a7c13b](https://github.com/dan-rozhkov/browser-agent/commit/1a7c13b7399e9cee1c6f7b9a638f1a6c345a86d1))

## [0.2.16](https://github.com/dan-rozhkov/browser-agent/compare/v0.2.15...v0.2.16) (2026-10-16)


### Features

* **fixture:** mid-task checkpoint journal ([f26532c](https://github.com/dan-rozhkov/browser-agent/commit/f26532c302a57de24e53da715f01c15026087197))

## [0.2.15](https://github.com/dan-rozhkov/browser-agent/compare/v0.2.14...v0.2.15) (2026-10-15)


### Bug Fixes

* **agent:** release fixture mocks that arrive after the run ended ([27cfa95](https://github.com/dan-rozhkov/browser-agent/commit/27cfa95c8367977fe272c65eff2f3baf6c612355))

## [0.2.14](https://github.com/dan-rozhkov/browser-agent/compare/v0.2.13...v0.2.14) (2026-10-15)


### Features

* **fixture:** PageFixture core — prepare browser state before a task ([13f9494](https://github.com/dan-rozhkov/browser-agent/commit/13f94941697b4a560a8da049eb8389daccee33b4))
* **fixture:** QA start — expect, network mocks, fresh session ([479d3d3](https://github.com/dan-rozhkov/browser-agent/commit/479d3d3e3c82ae6cdfef4f31afb6a48c44c88194))
