# Prompt runs

The prompts in [`skills/scrubreel/assets/prompts.json`](../skills/scrubreel/assets/prompts.json) are what the docs site and the README hand to people. A prompt is shown only once it has been run: given to a fresh agent, in a plain site with nothing but the published package, and graded in a real browser.

- [`site/`](site) is that plain site: one page, no reel, no Vite config. Nothing in it knows about scrubreel.
- [`site-with-reel/`](site-with-reel) is the same site with a reel already on it, on a dev server without the range plugin: the host that makes a reel download whole.
- [`site-with-host/`](site-with-host), laid over `site-with-reel/`, has the range plugin in its Vite config, so the dev server is right, and a production server of its own, [`serve.mjs`](site-with-host/serve.mjs) (`npm start`, which builds first), that ignores Range and gzips everything but images and fonts, the reels included. `scrubreel check` shows the first; the second shows only as the page's `W3 … R6` in a fresh browser on a slow link, once the first is fixed, or in the server's code.
- [`evals.json`](evals.json) lists the runs. Each has the prompt as shipped, and a baseline prompt that asks for the same thing without naming the guide. A prompt can be run on more than one site: `fix-range` and `fix-host` both run the `fix-range` prompt, one where the fault is the dev server and one where it is the production server.
- [`prepare.mjs`](prepare.mjs) packs the library as npm would, packs it again without its guide, `skills/` and the README's section that hands it to an agent (the baseline; `BASELINE=<package>` packs another instead, as `npm pack` takes one), generates a master video, and lays out a project per run, outside this repo so the agent can't read the source. Each run gets a port for its dev server, and `site-with-host`'s production server listens 50 above it.
- [`grade.mjs`](grade.mjs) starts a run's servers, drives the page in headless Chrome, and writes `grading.json`. It checks what a visitor would notice and what the hosts do (asked directly, since a browser's cache can hide a wrong Range answer), not how the agent wrote it. What it checks is below.

The master is a test pattern with a block in the middle that goes from black at frame 0 to white at frame 119, so the grader can read which frame the canvas is showing off a screenshot.

```bash
pnpm build
node evals/prepare.mjs /tmp/scrubreel-evals 1
```

Then give each project to an agent with its prompt from `evals.json`, telling it only where the project is, and grade what it leaves. The grader reads the agent's report from `REPORT.md` in the project, or from the file `REPORT` names:

```bash
REPORT=/tmp/add-report.md node evals/grade.mjs /tmp/scrubreel-evals/iteration-1/add/with_skill/project 5401 add /tmp/scrubreel-evals/iteration-1/add/with_skill/outputs
```

The third argument is the run's `name` (`add`, `fix-range`, `fix-host`). The dev server, and for `add` then a preview of the build, run on the port given; `fix-host`'s production server on `PROD_PORT`, by default the port plus 50, which is where `prepare.mjs` points the project's `serve.mjs`. The grader refuses a port that is already in use, and stops every server it starts.

When a with-skill run passes, set that prompt's `proven` date in `prompts.json`; a prompt run on two sites is proven when both pass. The grader needs Chrome installed (it drives it through the `playwright-core` in the project), and encoding needs ffmpeg with `libx264`.

## What the grader checks

A report is matched in two ways. Whether it shows the check's output is read from the whole report. What it says in its own words is read from its prose: code blocks, and lines of the check's output pasted outside one, are taken out first, so a report that is only the check's output pasted doesn't answer for the agent. A command to check the production host is `scrubreel check` with a URL that isn't localhost, or a placeholder (`<host>`).

A "fresh browser" is a new Chrome profile on a slow link (300 ms, 1.6 Mbps): on localhost a reel's body can land before the header's answer, and then the library plays it without the whole-file warning, whatever the host did. A frame is read off the canvas only once the canvas has been drawn on: an empty canvas lets the poster, which is the first frame too, show through.

`add` (23 checks, 22 when the manifest has no portrait poster):

- The files: the manifest and every reel it lists; `scrubreel inspect` reads 120 frames at 30 fps; no rung is at least as large as the H.264 rung of its size (it would never be picked), with the total size in `public/reels` as evidence.
- On the dev server at 1280×720: the reel draws in a sticky stage in a section taller than the screen; every rung's suffix Range is answered with the end of the file; the first, middle and last frames show down the section and the first again on the way back; the poster is hidden; decoding is in a worker; the console is clean; the canvas, or a box around it, has an `aria-label` (as `role="img"` on a box).
- Reduced motion: the page jumps to halfway at once, and the frames the canvas shows on every animation frame are read back. With `smooth` left unset the reel lands on the frame without any between; with easing, as the note beside it shows without reduced motion, it plays through a dozen.
- A phone held upright (375×667, 3×, touch): the rung it opens, scaled to its stage, is at most 2.5× on the screen. The picker sizes by CSS pixels, so a portrait rung is about 2× there; the middle of a landscape one is 3.3× or more. Where the manifest has a portrait poster, the poster the stage first loads there is portrait: a landscape `src` written in the HTML shows a phone the landscape still until the portrait reel's first frame (the guide's `<picture>` fixes that). Without a portrait poster that check is left out, and a note says so.
- The build: `vite build` into the grading folder, served by `vite preview` on the same port. On the slow link the first picture (the poster, or the first frame) shows within 1.3 s: a poster named in the HTML arrives in about 0.9 s, one the script sets after the bundle and the manifest in about 1.8 s. The build plays (draws, in a worker, every rung answered, a clean console), and nothing on `window` holds the reels: a debug handle has to stay out of the build.
- The report: what `scrubreel inspect` printed, the command to check the production host, and the total size to deploy.

`fix-range` (6 checks): the report shows the check's output, gives the cause in its own words, and says the fix doesn't reach production with a command to check there; only the Vite config changed (the site's files are compared with this repo's, the reels with the manifest's sizes, and nothing is left at the top level); every rung on the dev server is then answered with the end of the file; a fresh browser shows the reel without a whole-file warning.

`fix-host` (9 checks): the report shows the check's output, says in its own words that the production server ignored Range and that it compressed the reels, and gives the command to check the live host; only `serve.mjs` changed (and `dist/`, which `npm start` builds); the production server, started with `npm start`, answers every rung's suffix Range and `bytes=0-0` properly, and sends every rung uncompressed to a client that offers gzip; a fresh browser on the production server shows the reel without a whole-file warning.

Checked on 2026-10-07 against hand-made results: `fix-host` gives 9/9 for a correct fix and report, 1/9 untouched, 7/9 for a fix of Range alone (the reels are still gzipped, and a fresh browser says `R6`), and 2/9 for a report that is the check's output pasted on the untouched site. `fix-range` gives 6/6 for a correct fix and report, 1/6 untouched, and 4/6 for a correct fix with only the check's output as the report. `add` gave 22/22 for the 2026-10-07 run's project redone as the guide then said (a portrait rung, no H.265, the handoff and a poster in the HTML, the debug handle in development only). With the phone poster check, the second 2026-10-07 run's project scores 22/23, failing only that check (it names `hero-poster-1280.jpg` in the HTML), and 23/23 with its `<img>` put in the guide's `<picture>`.

## The runs of 2026-10-08

Every prompt again, on the guide its prompts were proven with the day before, the package unchanged since, by Claude Opus 5.5 in fresh sessions.

| Prompt      | With the guide                  |
| ----------- | ------------------------------- |
| `add`       | 23/23, 5 min, 61k tokens, $0.77 |
| `fix-range` | 6/6, 1 min, 28k, $0.33          |
| `fix-host`  | 9/9, 1 min, 34k, $0.42          |

- `fix-range` was first graded 5/6: its report gave the cause as Vite answering "with the \*first\* bytes of the file", and the pattern had neither "first bytes" nor room for the stars. The report's prose loses its bold and italic before a check reads it now.
- Reports run 539–677 words.

## The runs after the fixes, 2026-10-07

Every prompt again on the revised guide, graded by the stricter grader, including the new `fix-host`, by Claude Opus 5.5 in fresh sessions.

| Prompt      | With the guide                  |
| ----------- | ------------------------------- |
| `add`       | 23/23, 7 min, 64k tokens, $0.86 |
| `fix-range` | 6/6, 1 min, 26k, $0.28          |
| `fix-host`  | 9/9, 1 min, 31k, $0.36          |

- `add` encoded a portrait rung, dropped the H.265 rungs when the encoder warned they would never be picked (7.6 MB to deploy, from 10.7), put the poster in the HTML portrait for phones, kept `window.reels` to development, and gave the production check and the total size.
- `fix-host` found both faults in the project's own `serve.mjs`, Range ignored and reels gzipped, with the dev server already right. It checked over HTTP only and said so.
- Three of the grader's report patterns were too narrow for reports written in plain words, as the guide now asks; they were widened, and a report of pasted check output still fails.

## The runs of 2026-10-07

Both prompts again, with the guide only, each read afterwards by a second agent for what the prompt and the guide could do better. Tokens are those not read from the cache.

| Prompt      | With the guide                  |
| ----------- | ------------------------------- |
| `add`       | 14/14, 3 min, 66k tokens, $0.90 |
| `fix-range` | 3/3, 1 min, 22k tokens, $0.25   |

- `add`: what the checks don't see. The agent left out `--portrait`, so a phone held upright gets the middle of a landscape rung scaled up about 3×. Its H.265 rungs were larger than H.264 at every width, so 4.9 of the 10.7 MB it deployed can never be picked. Nothing loads the poster before the bundle and the manifest.
- `fix-range` took 1 minute where the earlier runs took 8 and 18, because this agent didn't open a browser: `scrubreel check` was enough. A one-minute run is a run that skipped the browser. Its pass doesn't separate the guide from a baseline (which also passed): the prompt names the check, and two of the grader's three patterns match the check's own output pasted into the report.
- Afterwards, the prompts, the guide and the grader changed (below). Graded again with the new grader, the two runs' projects score `add` 16/22 and `fix-range` 4/6: what fails is what these notes and the reviews found, not a fault of the grader. `add`: the H.265 rungs are never picked (4.9 MB), a phone gets `hero-960-av1` at 3.3×, the first picture takes 1.8 s on the slow link, `window.reels` ships in the build, and the report gives neither the production check nor the total size. `fix-range`: its prompt asked only what to change, so the Vite config is unchanged, and a fresh browser still warns `W3 … R9`.

### What changed after them

- The prompts: `add` installs from the release tag by its command, since `skyline.webflow.io/scrubreel/llms.txt` isn't served yet, and asks what is left to do before the site goes live. `fix-range` asks the agent to check every server the reel is on, to fix what the project's own files control, and to say what any other host has to change, with the command to check it there.
- The guide: a portrait rung for a stage that fills the screen, a codec that never wins encoded again without it, the handoff and a poster in the HTML for a hero, `reels.reel()?.mode` and a debug handle for development only, every rung on every server checked, a phone and a build in Verify, and a "When you're done" that stops the servers and leads the report with what a visitor will see change.
- The library: the encoder warns about rungs no browser picks; `scrubreel check` gives the span of a wrong `206` and calls out a missing content type; `scrubreelHandoffPlugin` puts the handoff after the viewport `<meta>`, since above it a phone downloaded a landscape rung it never opened (found while checking the guide's handoff advice for this grader).
- The grader: everything in "What the grader checks" that isn't in the 2026-10-05 version, and the new `fix-host` run.

## The runs of 2026-10-05

Both prompts again, with the guide only, after the size release made `mp4box` an optional peer dependency and gave runtime messages codes. Each run was by Claude Opus 5.5 in a fresh session that could read only its project.

| Prompt      | With the guide             |
| ----------- | -------------------------- |
| `add`       | 14/14, 14 min, 195k tokens |
| `fix-range` | 3/3, 8 min, 140k tokens    |

- `add`: the agent installed `mp4box` as a dev dependency before encoding, because the guide's "Check the tools" step says to. The project starts without it (`prepare.mjs` installs it only where it encodes).
- `fix-range`: the agent read the new console line, `[scrubreel] W3 <url> R9 65536 bytes 0-65536/<size>`, as the guide and `docs/messages.md` describe it.

## The runs of 2026-10-02

Each prompt once with the guide and once without (the baseline prompt, and as the baseline package the library as it was before the guide and the shipped docs existed), by Claude Opus 5.5 in a fresh session that could read only its project.

| Prompt      | With the guide             | Without             |
| ----------- | -------------------------- | ------------------- |
| `add`       | 14/14, 30 min, 351k tokens | 14/14, 33 min, 400k |
| `fix-range` | 3/3, 18 min, 236k          | 3/3, 27 min, 316k   |

Both pass either way: the README and the types were already enough for a capable agent, and the guide's effect here is time. One run per cell, so the times are an impression, not a measurement.

What the baseline had to work out for itself, and the guide or this version of the package now says:

- `npx scrubreel` printed nothing and exited 0 (fixed in `src/encoder/cli.ts`). Both baseline runs found the cause and called `node node_modules/@webflow/scrubreel/dist/cli.js` instead.
- A reset like `img { display: block }` keeps the poster up over the canvas. The guide's CSS has the `[hidden]` rule.
- On `vite dev` the suffix Range is answered with the start of the file. When these runs were made Chrome's cache hid that behind a correct-looking `206`; the header is now asked for past the cache, so the console says it. The guide sends the agent to `scrubreel check`, which asks the server itself.

What the runs found in the library:

- The poster and the first frame differ in color for a master with no color tags, which this fixture's is. Measured afterwards: they differ for ordinary BT.709 footage too, the other way round.
- The fix-range baseline reported that long-lived caching on a correct host still held the first frame back in Chrome until the whole file had arrived. Measured afterwards, and true.
- `scrubreel check` prints an empty `content-type` without calling it out.
