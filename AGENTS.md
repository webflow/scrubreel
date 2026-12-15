# AGENTS.md

Guidance for coding agents (and people) working on this repository. `CLAUDE.md` imports this file, so there is one copy.

If you are here to _use_ scrubreel in a site, this is the wrong file: read `skills/scrubreel/SKILL.md`.

## Project overview

scrubreel shows video by scroll position: a `.reel` file of encoded frames, decoded with WebCodecs in a worker, one frame per request. The package is the player, the encoder that cuts the files (an ffmpeg-based CLI), and what sits between them: the rung picker, the canvas sinks, the decoder pool, scroll and framework adapters, a Vite plugin and a test kit.

The container and the decode strategy derive from Active Theory's activeframe (MIT). `NOTICE` says which files; `docs/upstream.md` catalogs every divergence.

## Commands

```bash
pnpm install
pnpm build         # tsdown -> dist/ (not committed; `npm publish` builds it first)
pnpm check         # tsc, browser and node configs
pnpm lint          # prettier --check .
pnpm test          # unit + encoder + vite + docs projects
pnpm test:browser  # the built package in Playwright Chromium (needs ffmpeg with libsvtav1)
pnpm check:pkg     # publint + are-the-types-wrong
node scripts/release.mjs prepare x.y.z   # from a clean main: verify, bump and commit on a release-x.y.z branch, for a pull request
node scripts/release.mjs publish         # once that is merged, from a clean main: verify, publish to npm, tag
```

Node 22.12 or later, pnpm 11. The encoder tests need `ffmpeg` and `ffprobe` on PATH; a codec whose encoder this ffmpeg lacks is skipped. An SVT-AV1 that refuses frames under 64 px tall (Homebrew's ffmpeg 7.1 ships one) fails `test/encoder/ladder.test.ts` and the browser project's setup, whose test clip is 64×36; CI installs a static ffmpeg 8.1, which accepts it.

The docs and demo site lives in [webflow/library-docs](https://github.com/webflow/library-docs), which vendors `dist/` from this checkout (`npm run sync:scrubreel` at that repo's root).

The demos' GSAP host runs GSAP 3, from npm (`examples/demos/package.json`). The library itself doesn't import GSAP: `scrollTriggerVars()` only shapes the vars a ScrollTrigger takes.

## Where things are

`src/`, by what a file is for:

|                                                                       |                                                                                                                        |
| --------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `index.ts`                                                            | The `@webflow/scrubreel` entry. Nothing in it touches `window`, `Worker` or `VideoDecoder` at import time.             |
| `scrubreel.ts`                                                        | `Scrubreel`: the whole pipeline behind one constructor (pick, pool, sink, poster).                                     |
| `pool.ts`, `plan.ts`                                                  | `ReelPool`, the decoder budget, and its pure planner (`@webflow/scrubreel/plan`).                                      |
| `session.ts`, `default-session.ts`                                    | `ReelSession`: the worker, the main-thread fallback, the byte cache; `configure`, `session`, `shutdown`, `decodeMode`. |
| `main-thread.ts`, `adopt.ts`                                          | Loaded on demand: the main-thread decode path, and handoff adoption. Internal.                                         |
| `handle.ts`                                                           | The `Reel` a caller holds: `setProgress`, `ready`, `on`.                                                               |
| `cues.ts`, `markers.ts`                                               | Cues and marker lookups (`@webflow/scrubreel/cues`).                                                                   |
| `source.ts`                                                           | The progressive byte source: the header's suffix Range, the streaming body, seeking. Internal.                         |
| `decoder.ts`                                                          | The WebCodecs decode strategy. Derived from activeframe. Internal.                                                     |
| `container.ts`, `format.ts`                                           | The `.reel` layout (`@webflow/scrubreel/format`). Derived from activeframe.                                            |
| `worker.ts`, `protocol.ts`                                            | The decode worker and its messages.                                                                                    |
| `manifest.ts`, `pick.ts`, `support.ts`                                | The ladder's types, the rung picker, the codec probe.                                                                  |
| `sink.ts`, `webgl.ts`, `fit.ts`                                       | The canvas sink: 2D, or WebGL (loaded on demand) for a stacked alpha reel.                                             |
| `scroll.ts`, `a11y.ts`                                                | Scroll adapters and the keyboard.                                                                                      |
| `element.ts`, `react.ts`, `vue.ts`, `svelte.ts`, `internal/pooled.ts` | `<scrub-reel>` and the framework wrappers.                                                                             |
| `handoff*.ts`                                                         | The inlineable parse-time handoff (`docs/handoff.md`).                                                                 |
| `persist.ts`                                                          | The Cache API store.                                                                                                   |
| `vite.ts`                                                             | The Range and handoff plugins. Node only.                                                                              |
| `testing.ts`, `fake-reel.ts`                                          | The test kit (`@webflow/scrubreel/testing`).                                                                           |
| `encoder/`                                                            | The ladder encoder and the CLI. Node only; `codecs.ts` and `mux.ts` derive from activeframe.                           |

Elsewhere: `docs/` (`encoder.md`, `hosting.md` and `handoff.md` ship in the package; `upstream.md` and `internals.md` are for maintainers), `skills/scrubreel/` (the guide an integrating agent reads, shipped), `examples/demos` (one app: a host picker crossed with a feature picker), `test/` (browser, encoder, vite and docs projects; unit tests sit beside their sources), `evals/` (the prompt runs: a plain site, a setup script and a browser grader; `evals/README.md`).

## Conventions

- **Every change starts on a new branch off `main` and is finished as a pull request into `main`.** Nothing is committed to `main` itself. Make the branch before the first edit, from `main` as GitHub has it (fetch first).
- **Comments in `src/` are for someone using the library, not someone maintaining it.** Doc comments ship in the `.d.ts` (the built JS is minified), so each one states a public symbol's contract: what it does, its unit and default ("Default 3000."), what the caller must or must not do. No history, no narration, no implementation rationale, no docs on private members or module headers (they don't reach the `.d.ts`). Plain prose, no `@param` tags. Rationale a maintainer needs goes in `docs/internals.md`; history goes in `CHANGELOG.md` and `docs/upstream.md`.
- **Nothing degrades silently.** When the library takes a fallback an integrator would want to know about (a reel downloading whole, a pick that failed, a selector that matched nothing), it says so once through the logger, with a message code and the values that locate the problem (a URL, a status, a reason code). `docs/messages.md` gives each code's reason and where to look, and the console line links to it. A new fallback gets a new code, an entry there, and a test that it speaks and that it stays quiet when nothing is wrong. Codes are never reused.
- **Attribution stays.** The headers of `src/decoder.ts` and `src/container.ts` say what derives from activeframe, and `NOTICE` and `LICENSES/` back them. Don't remove or reword those.
- **`@internal` members are stripped from the published types** (`stripInternal`). Tag anything a consumer must not call.
- **The README is the reference** and ships with the package. When behavior changes, change it, the relevant `docs/` file and `skills/scrubreel/` together. `test/docs/guide.test.ts` holds the guide to the code: every path, command, flag, export and default it names has to exist.
- **A prompt in `skills/scrubreel/assets/prompts.json` gets its `proven` date only after it has been run** by a fresh agent with only the published package. `evals/` is how: `prepare.mjs` lays the projects out, `grade.mjs` grades what the agent leaves.
- Tabs, single quotes, 100 columns: `pnpm format`.
- `main` stays free of `dist/`. Releases publish to npm.
- A git install downloads the tag's archive, so `.gitattributes` export-ignores every tracked path that `files` does not ship. A new top-level file goes in one or the other; `test/docs/guide.test.ts` checks.
