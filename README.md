# scrubreel

Scroll-scrubbed, frame-accurate video in the browser via WebCodecs, with no
`<video>` element, no scroll hijacking, no framework.

A `.reel` is a stream of encoded frames with its header at the end. The
decoder starts on the first frame while the rest is still downloading, seeks
to wherever the visitor lands, and answers any scroll driver (GSAP
ScrollTrigger, Lenis, a plain `scroll` listener) one frame index at a time.

- **Progressive.** A suffix Range request fetches the header while the body
  streams; frame 0 decodes a few hundred kilobytes in. A visitor who lands deep
  in a reel gets that frame's own GOP first, not the megabytes before it.
- **Off the main thread.** Fetch, parse and every `VideoDecoder` live in a
  worker; frames come back transferred. Where workers or WebCodecs are missing
  it decodes on the main thread instead, automatically.
- **Frame-exact and cheap to drive.** `setProgress()` at any event rate;
  repeats are deduped, forward steps feed the decoder onward without a reset,
  and only the frame you asked for last is ever delivered.
- **A whole pipeline.** An encoder CLI that cuts a ladder of rungs and a
  manifest, a picker that takes the right rung for the device, a sink that
  draws it, adapters for the scroll libraries and frameworks, a Vite plugin
  for correct local Range serving, and a test kit.

Derived from Active Theory's [activeframe](https://github.com/activetheory/activeframe)
(MIT); `.reel` and `.af` are the same bytes.
[`docs/upstream.md`](https://github.com/webflow/scrubreel/blob/main/docs/upstream.md),
in the repository, catalogs the differences.

## Hand it to an agent

Everything an AI coding agent needs to use scrubreel well ships in the package:

- **The guide**, `node_modules/@webflow/scrubreel/skills/scrubreel/`: the encode, page,
  host workflow in order, the failures that are silent and how to tell them
  apart, what to verify, how the docs sites pace and frame a reel
  (`references/taste.md`), and the few settings that trade one thing for
  another. It is an [Agent Skill](https://agentskills.io), so it can also be
  installed for your agent with `npx skills add webflow/scrubreel`.
- **The types**, `dist/*.d.ts`, with the contract of each option that needs
  one, and this README and `docs/` beside them.
- **The checks**: `scrubreel inspect <file.reel>` says what is in a file, and
  `scrubreel check <url>` says whether a host answers Range requests properly.
  In the browser, the console says why when a reel downloads whole or cannot
  open: each line starts with a code that `docs/messages.md` explains.

A prompt to start from:

> Add scrubreel to this project: encode ./master.mp4 into public/reels and scrub it with the scroll in a sticky hero section. If scrubreel isn't installed, install it: `npm install @webflow/scrubreel`, or the same with the project's package manager. Then read node_modules/@webflow/scrubreel/skills/scrubreel/SKILL.md and follow it. Before you call it done, run its verify steps, in a real browser where they need one, and tell me what you checked, what `scrubreel inspect` says about the file, and what I have to do before it goes live.

There is one more in [`skills/scrubreel/assets/prompts.json`](skills/scrubreel/assets/prompts.json),
for a reel that downloads whole before it plays.

To have your agent read the guide whenever it touches a reel, add this to the
project's `AGENTS.md` or `CLAUDE.md`. It ships as
`node_modules/@webflow/scrubreel/skills/scrubreel/assets/agents-snippet.md`, and its
markers let a later version of it replace this one:

```md
<!-- BEGIN:scrubreel-agent-rules -->

## Scroll-scrubbed video

This site uses scrubreel. Before adding or changing a reel, read
`node_modules/@webflow/scrubreel/skills/scrubreel/SKILL.md` and follow it: cut
reels with its encoder, take how far a reel scrolls, its smoothing and
its framing from its house rules (`references/taste.md`), and check the
host with `npx scrubreel check` before calling the work done.
<!-- END:scrubreel-agent-rules -->
```

## Install

```bash
pnpm add @webflow/scrubreel
```

Needs `moduleResolution: bundler | node16 | nodenext`. Browser side: any
evergreen browser with WebCodecs (Chrome 94+, Safari 16.4+, Firefox 130+;
not Firefox Android, where the poster stands in). Encoder side: Node 22.12+,
`ffmpeg`/`ffprobe` on PATH, and the `mp4box` package for `encode` and `mux`
(`pnpm add -D mp4box`); `check` and `inspect` run without it.

## Quick start

Encode a reel and its manifest:

```bash
scrubreel encode hero=master.mp4 --out public/reels
```

Then, on the page:

```html
<section id="hero"><img alt="" /></section>
```

```js
import { Scrubreel } from '@webflow/scrubreel';
import { bindScroll } from '@webflow/scrubreel/scroll';

const reels = new Scrubreel({
	wrapper: '#hero',
	reels: 'hero',
	manifest: '/reels/manifest.json'
});
bindScroll(reels.target(), document.querySelector('#hero'));
```

A wrapper and the reels to put in it. That is the whole of it: the constructor
returns at once and does the rest behind you. It asks the browser what it can
decode, loads the ladder, takes the rung for this viewport, opens it, puts a
canvas in your box and draws the frames on it, sets the `<img>` to the poster
the pick chose and lifts it on the first frame, and repaints when the box
changes size. You never touch a canvas or a decoder.

`reels.target()` is a `setProgress` the scroll adapters bind to, and
`bindScroll` turns the section's travel through the viewport into frames, eased
so a fast scroll reads as motion rather than a cut. `reels.dispose()` on the
way out takes everything it made with it; unbind the scroll driver first (call
what `bindScroll` returned), since a driver still bound throws on its next
event.

The `<img>` is optional and so is the `<canvas>`: put one in the box and it is
used as it is, leave it out and one is made. Nothing has to be awaited, but
`await reels.ready` resolves once the picks have landed, and `reels.picked()`
says what was chosen. A reel with no rung this browser can decode is not an
error: it simply never opens, and the poster is the experience. A rung the
probe passed but the decoder then refuses (`E5`, a level or size past what it
supports) is picked again without its codec, with a `W16` warning.

`manifest` takes the path to that `manifest.json`, or the object it holds
(one your build imported, one a CMS handed you, one you cut down to the reels a
page opens), in which case nothing is fetched:

```js
import ladder from './reels/manifest.json';

const reels = new Scrubreel({
	wrapper: '#hero',
	reels: 'hero',
	manifest: ladder,
	pick: { base: '/reels/' }
});
```

A path names the directory the ladder's `file` and poster names resolve
against. An object names none, so they resolve against the page instead: say
where the files live with `pick: { base }`, as above, or write the ladder with
absolute paths and leave it out.

**One reel or fifty, the call is the same.** Pass a list and you have a page of
them, each naming the box it fills and addressed by id:

```js
const reels = new Scrubreel({
	reels: [
		{ id: 'hero', wrapper: '#hero' },
		{ id: 'solar', wrapper: '#solar' },
		{ id: 'rail', wrapper: '#rail' }
	],
	manifest: '/reels/manifest.json'
});
bindScroll(reels.target('solar'), sections.solar);
```

The box travels with the reel that fills it, so there is no order to keep in
step and no count to get wrong. That object is also where a reel's own
`section`, `pick` or `sink` goes when it needs one. Where the boxes already
share a class and sit in the reels' order, the page `wrapper` says it in one
line instead: `wrapper: '.reel-stage', reels: ['hero', 'solar', 'rail']`. That
form wants one box per reel and throws when it does not find them, rather than
pairing off what matches and leaving the odd reels drawing nowhere.

Nothing else differs between those two calls. Three reels do not mean three
decoders: two are held at a time and the rest come and go as the visitor
approaches, without a word from the page; see
[Several reels](#several-reels). Everything underneath (the picker, the
decoder pool, the canvas sink) stays exported and usable on its own, and
`openReel(url, options)` is still the way to open exactly one decoder and
drive it yourself.

With GSAP ScrollTrigger, spread the reel's callbacks into the trigger and keep
`scrub: true`:

```js
import { scrollTriggerVars } from '@webflow/scrubreel/scroll';

ScrollTrigger.create({
	trigger: section,
	start: 'top top',
	end: 'bottom bottom',
	scrub: true,
	...scrollTriggerVars(reels.target('hero'))
});
```

Lenis needs nothing: it moves the real scroll offset, so `bindScroll` follows
it as it is.

The runnable version of all this is `examples/demos` (a hosted version is
coming soon; locally: `cd examples/demos && pnpm media && pnpm dev`). It is one page with
two pickers. Pick what drives the reel (GSAP ScrollTrigger, Lenis,
`<scrub-reel>`, three.js, React, Vue, Svelte, native infinite scroll) and pick
a feature (markers, the pool, alpha, the persistent cache, progressive loading,
the picker), and the combination is built for you, with the code a page would
write for it beside the copy: the imports, the `new Scrubreel`, the driver's
code, and, for markers, the one feature that needs any, the handful of extra
calls, which you can edit in place. The rest show the constructor and nothing
else, because that is all they take. `pnpm media` cuts the
demo ladder from four stock aerial clips, in the directory `SOURCE_REELS`
names.

## The handle

| Member                                 |                                                                                                                                               |
| -------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `setProgress(0..1)` / `setFrame(i)`    | Ask for a frame. Deduped; safe at any event rate.                                                                                             |
| `ready`                                | Header parsed and decoder configured, long before the file has landed. Rejects with a `ReelError` when the reel cannot open; keep the poster. |
| `firstFrame`                           | Resolves with the first delivered frame: the moment to hide a poster.                                                                         |
| `shownFrame`, `shownProgress`          | What is on screen. Display lags a request by a decode.                                                                                        |
| `frameCount`, `fps`, `width`, `height` | From the file's header.                                                                                                                       |
| `repaint()`                            | Re-decode the shown frame after a canvas resize or a WebGL context loss.                                                                      |
| `dispose()`                            | Close the decoder. The bytes stay cached, so re-opening costs a configure, not a download.                                                    |

`onFrame(frame, index, header)` is the frame consumer, and the sink is one.
Writing your own: **consume the frame synchronously.** It is closed the
instant `onFrame` returns, even if it throws. Draw it (`drawImage`), upload
it (`texImage2D`, three's `VideoFrameTexture.setFrame`) or copy it before
returning; never `await`, never `createImageBitmap(frame)` and read the
result later, never stash the frame. A `VideoFrame` pins a decoder output
buffer, hardware decoders have a handful, and holding two or three stalls
decoding outright with no error. `header` is the reel's own, which is how a
sink knows an alpha reel when it sees one.

## Several reels

Hardware decoder handles are scarce and fail quietly, so a page of many reels
keeps two open and moves the rest in and out as the visitor approaches. That
is not something to switch on. It is what the constructor above already does:

```js
const reels = new Scrubreel({ reels: [{ id, wrapper }, ...], manifest });
```

Each reel's box is measured every frame; a reel is armed a screen away, let go
two screens away, and its bytes are pulled in from three, so arming is a
decoder configure and not a download. A reel three seconds out of view hands
its decoder back, keeps its last pixels, and comes back on the frame the
scroll left it at. `maxActive` (default 2), `idleReleaseMs` (default 3000) and
the reaches move those numbers; none of them turns the thing on. The bytes
fetched ahead go at the browser's default priority:
`configure({ prefetchPriority: 'low' })` keeps them from competing with the
reel on screen.

The one case that needs a word from you is a reel with no box (a renderer
taking the frames itself through `attach`, a framework component owning its
own canvas), because then there is nothing to measure. Give it the element
that stands for it on the page:

```js
const reels = new Scrubreel({
	reels: ids.map((id) => ({ id, section: `#section-${id}` })),
	manifest
});
```

Without that they all measure 0, tie, and the slots go to whichever came
first; `Scrubreel` says so in a warning when a page has more of them than the
budget.

Measuring the distances yourself, because the reels are in a scroller of
your own, or a carousel, or laid out in time rather than space, is
`measure: false` and `update`:

```js
const reels = new Scrubreel({
	reels: [{ id, wrapper }, ...],
	manifest,
	measure: false
});
// every frame, in pixels from the viewport, or any unit the reaches are set in:
reels.update({ hero: 0, solar: 180, rail: 520 });
```

`ReelPool` underneath is the same object it always was, exported, and
`reels.pool` is it: its diagnostics, its `arm`/`ready`/`release`/`fail`
events, and `prime`. Hand it the reels yourself if you would rather own the
lifecycle:

```js
import { ReelPool } from '@webflow/scrubreel';

const pool = new ReelPool(reels); // [{ id, url }], from pickReel
const hero = pool.attach('hero', sink.onFrame); // stands in for a reel: bindScroll(hero, section)
pool.update({ hero: 0, solar: 180, rail: 520 });
```

The reaches and the release behave the same either way.

The React, Vue and Svelte wrappers take `reels` and `reelId` in place of
`url`, and `<scrub-reel>` takes `.reels`, so a component owns its canvas while
the page owns the pick and the budget. `reelId` may be left off when there is
only one reel it could mean. Nothing else about them changes.

```jsx
<ScrubReel reels={reels} reelId="solar" progress={progress} />
```

## Markers and cues

The encoder can name frames and ranges (stops a driver snaps to, chapters,
cue points) and it forces a keyframe at each marker start, so landing on a
stop costs one decode instead of a GOP walk:

```bash
scrubreel encode hero=master.mp4 --out public/reels --marker open=120-160 --marker hero:dock=240
```

```js
import { cue, cueRange, frameOf } from '@webflow/scrubreel/cues';

reel.header?.markers; // [{ name: 'open', start: 120, end: 160 }, { name: 'dock', start: 240 }]
reel.setFrame(frameOf(reel, 'dock'));
cue(reel, 'dock', ({ frame, direction }) => sound.play()); // on landing or crossing, either way
cueRange(reel, 'open', { enter: () => caption.show(), exit: () => caption.hide() });
```

Give `cue` and `cueRange` the page's `Scrubreel` and a reel id instead of a
reel (`cue(reels, 'hero', 'dock', fn)`), and the cue outlives the decoder: it
binds again whenever that reel is re-armed. `markerAt(reel, frame)` names the
marker a frame is in.

A reel is scrubbed, not played. Nothing here drives it on a clock: a page that
wants an intro or an idle loop owns that timer and calls `setFrame` from it,
which is the same request path a scroll uses.

## Alpha reels

`scrubreel encode --alpha` takes a source with an alpha channel (ProRes 4444,
a PNG sequence) and encodes each frame as the color image stacked over its
matte, so one ordinary opaque stream carries both, and says so in the header.
Nothing on the page changes: the sink reads the header, draws through WebGL
and turns the matte back into transparency, a product cutout scrubbing over
the page. `reel.width` and `height` describe the visible picture.

## Across visits

A reel that finishes downloading is written to the Cache API and mounted from
there on the next visit, before any fetch, so the second visit decodes from
disk. Safe because URLs carry a content hash, so an entry can be unused, never
stale. `session().clearPersisted()` drops the store.

Within a visit, a reel's bytes stay in the session until `evict(url)` or
`dispose({ evictCache: true })` drops them. Opened again, a reel the store
holds comes back from it; any other asks for its header again, a request that
skips the HTTP cache (`docs/hosting.md`). A site that evicts reels as its pages
leave and comes back to them can keep the last 64 reels' headers, a few KB
each, with `configure({ keepTails: 64 })`.

## Accessibility

`import { attachKeyboard } from '@webflow/scrubreel/a11y'`. `attachKeyboard(reel, element)`
makes any element a keyboard-scrubbable slider: arrows step frames, Page
Up/Down jump a tenth, Home/End the ends, Shift+arrows the marker starts, with
`role="slider"` and the `aria-value*` attributes kept current.
`prefersReducedMotion()` and `onReducedMotionChange(fn)` report the
preference, for a page that should hold still or show a poster instead.

## Adapters

|                      |                                                                                                                                            |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Native scroll, Lenis | `bindScroll(reel, section)`, or `reel.setProgress(sectionProgress(section))` from your own event                                           |
| GSAP ScrollTrigger   | `ScrollTrigger.create({ trigger, start, end, scrub: true, ...scrollTriggerVars(reel) })`                                                   |
| Web component        | `import { defineScrubReel } from '@webflow/scrubreel/element'` → `<scrub-reel manifest="/reels/manifest.json" reel="hero" progress="0.3">` |
| React                | `import { ScrubReel } from '@webflow/scrubreel/react'` → `<ScrubReel reels={reels} progress={progress} />`                                 |
| Vue                  | `import { ScrubReel } from '@webflow/scrubreel/vue'` → `<ScrubReel :reels="reels" :progress="progress" />`                                 |
| Svelte               | `import { scrubReel } from '@webflow/scrubreel/svelte'` → `<canvas use:scrubReel={{ reels, progress }}>`                                   |
| three.js             | `openReel(url, { onFrame: (frame) => texture.setFrame(frame) })` on a `VideoFrameTexture`; see below                                       |

`<scrub-reel>` and the wrappers own the canvas and the sink; give each one the
page's `reels` and it owns nothing else, or a `url` and it opens for itself.
The element also picks for itself, from a `manifest` attribute. Each takes
`progress` and nothing else it needs.

## The parse-time handoff

`@webflow/scrubreel/handoff` is an inlineable script of under 4 KB that picks the rung exactly
as `pickReel` would and starts the first reel's download before your bundle
is requested; `openReel` adopts it by URL. With Vite,
`scrubreelHandoffPlugin({ manifest, reel })` inlines it into every HTML entry.
`docs/handoff.md`.

## The worker and your bundler

By default the library spawns `new Worker(new URL('./worker.js', import.meta.url))`
next to its own bundle; `dist/worker.js` is a single self-contained file.

| Setup                                       | Needs                                                                                                                      |
| ------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| Plain `<script type="module">`, import maps | nothing                                                                                                                    |
| Vite dev                                    | `optimizeDeps: { exclude: ['@webflow/scrubreel'] }` (pre-bundling relocates the library and the relative URL breaks)       |
| Vite build                                  | nothing, or `import W from '@webflow/scrubreel/worker?worker'; configure({ worker: () => new W() })` which also covers dev |
| webpack 5 / Next                            | `configure({ worker: () => new Worker(new URL('@webflow/scrubreel/worker', import.meta.url), { type: 'module' }) })`       |
| JS served from a CDN                        | workers must be same-origin: a same-origin copy of `worker.js`, or a blob trampoline (`worker-src blob:`)                  |

`configure()` runs first: before `new Scrubreel`, a `ReelPool` or the first
`openReel`. A worker that fails to load falls back to main-thread decode
within one event-loop turn, with a warning. CSP needs `worker-src 'self'`.

## Behavior you should know

- **A scrubber, not a player.** A request is for one frame, and the frames
  between two requests are never shown: fast scrubbing skips frames by design.
  A backward step costs up to one GOP of decodes; forward steps are nearly
  free. GOP is the latency knob. `keepFrames` (a reel's option, or
  `configure({ keepFrames })`) keeps that many of the frames a backward walk
  decoded, so stepping back through them costs no decode. Each one costs
  width × height × 4 bytes of memory, about 8 MB at 1080p. Default 0.
- **Errors carry their code.** `ready`, `firstFrame` and `prefetch` reject with
  a `ReelError` whose `code` and `values` are the ones `docs/messages.md`
  gives, in worker mode too: `error.code === 'E5'`, and `error.values[0]` is
  the codec the decoder refused.
- **A decoder that answers late** (Android's, which holds a few frames; a
  phone decoding a wide rung in software) still shows the frames it was asked
  for, each as it lands, in the order asked, behind the requests by its
  latency. One that falls behind is fed as it catches up, and skips on to the
  next keyframe rather than decode the rest of a GOP it can no longer show in
  time. Nothing is flushed while requests keep coming.
- **Past the download watermark**, a request shows the furthest decodable
  frame and catches up as bytes land, except the first request deep in a
  reel, which re-aims the download at that frame's GOP once and holds the
  picture until it lands. The seek happens **once per file**. Under
  `prefers-reduced-motion: reduce` nothing catches up: the frame on show
  holds, and the picture cuts to the frame asked for once it can decode it.
- **Handoff sources cannot seek** (`docs/handoff.md`).
- **iOS reclaims idle decoders.** The decoder reopens itself on the next
  request (three consecutive failures, then `state: 'failed'`).
- **The URL is the cache key, query string included.** Never overwrite bytes
  under a URL a live page may be reading; publish to a new prefix.
- **Worker mode caches bytes in the worker.** If it dies, the reel fails over
  to the main thread by itself and its bytes re-download.
- **Color range** comes from the header (`fullRange`, written by the
  encoder); files from upstream's encoder are limited range.

## Hosting

Real `206` on suffix ranges (test with a **GET**), no compression,
`application/octet-stream`, CORS with `range` allowed and `content-range`
exposed, immutable caching by `?v=` hash. `scrubreel check <url>` verifies how
a host answers Range; `@webflow/scrubreel/vite` fixes local serving. Two faults cost
less than they used to. A reel on the page's own origin is asked for with
`Range: bytes=0-`, so the browser takes it uncompressed from a host that
compresses only plain answers. A host that answers the suffix form with the
start of the file is asked again from the explicit offset: one more request
per reel, and a `W17` warning. A reel on a host that gets it wrong otherwise
still plays, after downloading whole, and the console says why (`W3` and a
reason code, in `docs/messages.md`). Details in `docs/hosting.md`.

## Entry points

|                                               |                                                                                                           |
| --------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `scrubreel`                                   | `Scrubreel`, and the pieces under it: `pickReel`, `openReel`, `createCanvasSink`, `ReelPool`, the session |
| `@webflow/scrubreel/scroll`                   | `bindScroll`, `sectionProgress`, `smoothProgress`, `scrollTriggerVars`                                    |
| `@webflow/scrubreel/a11y`                     | `attachKeyboard`, `prefersReducedMotion`, `onReducedMotionChange`                                         |
| `@webflow/scrubreel/cues`                     | `cue`, `cueRange`, and the marker lookups `frameOf`, `markerAt`, `marker`                                 |
| `@webflow/scrubreel/element`                  | `<scrub-reel>`                                                                                            |
| `@webflow/scrubreel/react`, `/vue`, `/svelte` | the wrappers                                                                                              |
| `@webflow/scrubreel/webgl`                    | `createWebGLSink`, the WebGL sink on its own, for a page that wants it for every reel                     |
| `@webflow/scrubreel/worker`                   | the decode worker script (for `?worker` imports and explicit URLs)                                        |
| `@webflow/scrubreel/handoff`                  | the inlineable parse-time handoff script, which sets `scrubreelHandoff.start(options)`                    |
| `@webflow/scrubreel/format`                   | container helpers: `parseHeader`, `assembleReel`, `maxDecodableFrame`, types                              |
| `@webflow/scrubreel/plan`                     | the pool's pure planner, `planReels`, `planKey`, `arrivalTimes`                                           |
| `@webflow/scrubreel/testing`                  | `fakeReel`, `rangeServer`, `controlledBody`, `FakeVideoDecoder`, `installFakeWebCodecs`, `mountReel`      |
| `@webflow/scrubreel/vite`                     | `scrubreelRangePlugin()`, `scrubreelHandoffPlugin()`                                                      |
| `@webflow/scrubreel/encoder`                  | `muxReel`, `encodeLadder`, `buildManifest`, `inspectReel`, `checkRange`                                   |
| `scrubreel` (bin)                             | `encode`, `manifest`, `mux`, `inspect`, `check`. See `docs/encoder.md`                                    |

## WebGL and three.js

Upload inside `onFrame`: `gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, frame)`,
or with three `texture.setFrame(frame); renderer.initTexture(texture)` on a
`VideoFrameTexture`, then point `texture.image` at a blank 2×2 canvas so a
context restore does not re-upload a closed frame. After a context restore
call `reel.repaint()`.

## Development

```bash
pnpm install
pnpm build        # tsdown → dist/ (worker.js is one self-contained file)
pnpm check        # tsc, browser and node configs
pnpm test         # unit + encoder (needs ffmpeg) + vite projects
pnpm test:browser # the built package in Playwright Chromium (AV1)
pnpm check:pkg    # publint + arethetypeswrong
```

A release is a pull request, then a publish.
`node scripts/release.mjs prepare x.y.z` commits the version, the guide's
`library-version` too, to a branch of its own. Once that is merged,
`node scripts/release.mjs publish` puts `main` on npm and tags it. `main` stays
dist-free.

## License

[MIT](LICENSE) © [Webflow, Inc](https://webflow.com/). Written by [Josh Kirk](https://x.com/joshgkirk). Portions derived from activeframe, © [Active Theory](https://activetheory.net/): see `NOTICE`.

The MIT license covers the code in this repository. It does not grant any rights to the Webflow name, the Webflow logo, or Webflow's fonts, which are trademarks or proprietary assets of Webflow, Inc.
