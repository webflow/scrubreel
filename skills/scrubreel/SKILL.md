---
name: scrubreel
description: Scroll-scrubbed video with scrubreel. Covers encoding .reel files and their manifest, putting a reel on a page with new Scrubreel(), driving it from native scroll, GSAP ScrollTrigger, Lenis, React, Vue, Svelte or the scrub-reel element, hosting it so Range requests work, and verifying it. Use this whenever a project has scrubreel installed, or the user asks for video that scrubs or plays as the page scrolls, a frame or image sequence on scroll, a scrubbed hero, a product spin, or help with a reel that downloads whole before it plays, shows only its poster, or sits under its poster, even if they never name scrubreel. Read it before writing any of it; most of what goes wrong is quiet.
license: MIT
metadata:
  library: '@webflow/scrubreel'
  library-version: '0.1.4'
---

# scrubreel

scrubreel shows a video by scroll position: a `.reel` file of encoded frames, decoded with WebCodecs in a worker, one frame per request. Three things have to line up: the files (cut by its encoder), the page (a box and one constructor), and the host (which has to answer Range requests properly). Most problems are a mismatch between two of them, and most are quiet: the reel still works, only slowly, or only its poster shows, and the reason is one line in the console or nowhere.

Links below are relative to this file. A path that starts with `node_modules/` is from the project root: with the package installed, this folder is `node_modules/@webflow/scrubreel/skills/scrubreel/`, and the reference material is `node_modules/@webflow/scrubreel/README.md` and `node_modules/@webflow/scrubreel/docs/` (`encoder.md`, `hosting.md`, `handoff.md`).

## First

1. **Check the fit.** A reel is scrubbed, not played: a 0..1 progress picks the frame, usually from scroll. For video that plays by itself, use `<video>`. It needs WebCodecs (Chrome 94+, Safari 16.4+, Firefox 130+, not Firefox on Android). Anywhere else the poster stands in, which is the designed fallback and not an error.
2. **Check the tools.** Encoding needs Node 22.12+ and `ffmpeg` and `ffprobe` on PATH, with `libx264`; `libx265` and `libsvtav1` add those rungs, and a missing one is skipped with a warning. It also needs the `mp4box` package: install it as a dev dependency next to scrubreel (`pnpm add -D mp4box`, or the project's package manager's equivalent). If ffmpeg is missing, say so. Don't substitute another pipeline: the encoder's settings are what make frame-accurate seeking cheap.
3. **Read the types** for exact signatures: `node_modules/@webflow/scrubreel/dist/index.d.ts` and the files it imports (the main classes are declared in the chunks beside it), and the entry you use (`scroll.d.ts`, `react.d.ts`, and so on).

## The workflow

1. **Encode.** One command cuts every rung, the posters and the manifest:

   ```bash
   npx scrubreel encode hero=master.mp4 --out public/reels
   npx scrubreel inspect public/reels/hero-1280-h264.reel
   ```

   `--marker name=frame` names a stop, `--alpha` takes a source with transparency. `npx scrubreel --help` lists every flag, and `node_modules/@webflow/scrubreel/docs/encoder.md` says what they trade.

   - **A stage that fills the screen** (`object-fit: cover`, as in step 2) needs a portrait rung: add `--portrait`, about 3:4 at the master's full height (`--portrait 760x1012` for the 1012 px tall top rung of a 16:9 master). Without it a phone held upright gets the middle of a landscape rung, scaled up about 3× on its screen. Where to keep the subject so the crop doesn't cut it: [`references/taste.md`](references/taste.md), rule 5.
   - **Read the sizes it prints.** A codec larger than H.264 at every width is never picked (a browser that decodes it decodes H.264 too, and takes the smaller file), and the encoder warns about it. Encode again without it, as the warning says (`--codecs h264,av1`), so it isn't deployed for nothing.

2. **Give it a box and a distance.** The section's height, less one screen, is how far the visitor scrolls to play the reel. The stage inside it stays on screen, and the `<img>` is the poster. How far, by how long the reel plays: [`references/taste.md`](references/taste.md), rule 1.

   ```html
   <section id="hero">
   	<div class="stage">
   		<img alt="" />
   	</div>
   </section>
   ```

   ```css
   #hero {
   	/* 190svh, and 65svh more for each second the reel plays: 4 s here. */
   	height: calc(190svh + 4 * 65svh);
   }
   #hero .stage {
   	position: sticky;
   	top: 0;
   	height: 100svh;
   	overflow: hidden;
   }
   /* The poster, and the canvas the library adds after it, each fill the stage. */
   #hero .stage img,
   #hero .stage canvas {
   	position: absolute;
   	inset: 0;
   	width: 100%;
   	height: 100%;
   	object-fit: cover;
   }
   /* The library hides the poster with the hidden attribute, which a reset like
      img { display: block } undoes. */
   #hero .stage [hidden] {
   	display: none;
   }
   ```

   Leave the canvas to the library. If you put a `<canvas>` in the box yourself, size it with CSS as above: an unsized one grows without limit on a dense screen.

   Under a header that stays on screen, stick the stage below it: `top` at the header's height, and that much shorter than `100svh`. `bindScroll` counts from the section's top reaching the top of the viewport, not the header's foot, so the first stretch of scroll would move nothing. Give it the measurement instead, with `h` the header's height:

   ```js
   bindScroll(reels.target(), section, {
   	progress: (el) => {
   		const box = el.getBoundingClientRect();
   		return Math.min(1, Math.max(0, (h - box.top) / (box.height - (innerHeight - h))));
   	}
   });
   ```

3. **Construct once.** It returns at once and does the rest behind you: picks the rung for this device, opens it, puts a canvas in the box, sets and later hides the poster.

   ```js
   import { Scrubreel } from '@webflow/scrubreel';
   import { bindScroll } from '@webflow/scrubreel/scroll';

   const reels = new Scrubreel({
   	wrapper: '#hero .stage',
   	reels: 'hero',
   	manifest: '/reels/manifest.json'
   });

   const unbind = bindScroll(reels.target(), document.querySelector('#hero'));
   ```

   Give `manifest` as a root-relative or absolute URL, in a folder of its own, as here. A relative one (`reels/manifest.json`), or a manifest at the site root, leaves the reel URLs relative, and the decode worker resolves those against its own script, not the page.

   A reel at the top of the page (a hero) is on screen before anything else, so start it before the bundle runs. With Vite, add `scrubreelHandoffPlugin` beside the range plugin (step 6):

   ```js
   // vite.config.js
   import { defineConfig } from 'vite';
   import { scrubreelHandoffPlugin, scrubreelRangePlugin } from '@webflow/scrubreel/vite';

   export default defineConfig({
   	optimizeDeps: { exclude: ['@webflow/scrubreel'] },
   	plugins: [
   		scrubreelRangePlugin(),
   		scrubreelHandoffPlugin({ manifest: '/reels/manifest.json', reel: 'hero' })
   	]
   });
   ```

   It inlines a small script at the top of the HTML that picks the rung as the library will and starts the reel's download while the page is still parsing; the library takes that download over when it opens the reel. It doesn't set the poster. The library gives the `<img>` its poster once the bundle has run and the manifest has come back, unless the `<img>` already has a `src`, so give a hero's `<img>` one of the first-frame posters the encoder wrote, in the HTML. With a portrait rung, put it in a `<picture>` whose `<source>` names the portrait poster (`hero-poster-760x1012.jpg` for `--portrait 760x1012`) for the screens the picker gives the portrait rung: touch, held upright, under 700 px wide. A plain `<img>` shows a phone the landscape still until the portrait reel's first frame.

   ```html
   <div class="stage">
   	<picture>
   		<source
   			media="(orientation: portrait) and (pointer: coarse) and (max-width: 699px)"
   			srcset="/reels/hero-poster-760x1012.jpg"
   		/>
   		<img src="/reels/hero-poster-1280.jpg" alt="" />
   	</picture>
   </div>
   ```

   The library takes the `<img>` inside as the poster and hides it on the first frame, and step 2's CSS reaches it there. Other bundlers, and what the handoff skips (reduced motion, save-data): `node_modules/@webflow/scrubreel/docs/handoff.md`.

   Several reels are one call too: `reels: [{ id: 'hero', wrapper: '#hero .stage' }, { id: 'solar', wrapper: '#solar .stage' }]`, then `reels.target('solar')`. Two decoders are held at a time and the rest come and go as the visitor nears them; that needs nothing from the page.

4. **Drive it** with what the site already scrolls with. The README's Adapters table has each one.
   - Native scroll and Lenis: `bindScroll(reels.target(id), section)`. The section has to be taller than the screen, or there is no distance to scrub over.
   - GSAP: `ScrollTrigger.create({ trigger, start, end, ...scrollTriggerVars(reels.target(id)) })`. The reel is eased by `smooth`, not by the trigger's `scrub`, which only retimes an animation attached to the trigger.
   - React, Vue, Svelte, `<scrub-reel>`: pass the page's `reels` and a `progress`, and size the canvas (or the element) with CSS.

5. **Set up the worker for the bundler** (README, "The worker and your bundler"). Vite 7 and earlier need `optimizeDeps: { exclude: ['@webflow/scrubreel'] }` in dev; it does no harm on Vite 8. webpack and Next need `configure({ worker })`, and `configure()` goes before `new Scrubreel`.

6. **Serve it properly.** A reel's header is at the end of the file, so it is asked for with `Range: bytes=-65536`, and the host has to answer with those last bytes as a real `206`, uncompressed. Vite's own static server answers with the start of the file instead: in `vite dev` and `vite preview`, add `scrubreelRangePlugin()` from `@webflow/scrubreel/vite`. Without it the reel still loads in pieces, but asks for its header twice, and the console says `W17`. The plugin doesn't reach production: for the host the site is deployed to, `node_modules/@webflow/scrubreel/docs/hosting.md`.

7. **Verify** (below), then finish as [When you're done](#when-youre-done) says.

## What goes wrong

Read the console first: the library warns as `[scrubreel] …` unless `logger: null` silenced it.

- **The reel downloads whole before it plays.** The host isn't answering Range requests with the bytes asked for, or it compresses the file (on another origin, or even a ranged answer: on the page's own origin the body is asked for with Range, which a browser takes uncompressed), or (on another origin) its CORS policy doesn't allow `range` and expose `content-range`. The console says which: `[scrubreel] W3 <url> <reason>`, once per host, and `node_modules/@webflow/scrubreel/docs/messages.md` explains every code. A reel the browser has already stored plays from the store without asking the host, so look in a fresh profile, and run `npx scrubreel check <url of a .reel>`, which asks the server directly. If the dev server passes, the fault is where the site is deployed: find what serves it in production (a `start` script, the project's own server file, or the host's config: `_headers`, `netlify.toml`, `vercel.json`, an nginx file), and check there. A server in the project is the project's to fix: Range answered as `206` with the asked-for bytes, for `bytes=-N` and `bytes=a-b`, and `.reel` sent uncompressed as `application/octet-stream`.
- **The network panel shows the reel's GET as `ERR_ABORTED`.** The library cancels the body once it has what it needs: not a failure, and nothing to fix.
- **Only the poster shows.** Either this browser can decode no rung (not an error), or the reel never opened: a wrong manifest path or reel id is logged as an error and rejects `reels.ready`, and a reel URL that 404s is logged as `reel unavailable`. On a dev server a wrong manifest path answers with the index page, so the error is a JSON `SyntaxError`.
- **The reel plays under its poster.** The poster is hidden with the `hidden` attribute. The stage's CSS in step 2 keeps that working and stacks the two.
- **A frame kept past `onFrame` is closed**, and drawing it later throws. A renderer that takes the frames itself draws or uploads each one before returning: never `await`, never keep it.
- **A reel with no box** (a renderer taking frames itself, a framework component with its own canvas) needs `section`, the element that stands for it on the page, or every such reel measures as on screen.
- **A renderer of your own shows a stale picture after a resize or a restored WebGL context.** Call `reels.repaint()`. A reel the constructor draws repaints by itself.
- **`configure()` after `new Scrubreel`** disposes the session the page was about to use, and `reels.ready` rejects with "session disposed". Call it first.
- **Bytes were replaced under the same URL.** The URL is the cache key. Publish a re-encode to a new directory; never overwrite one a live page reads.
- **The page was left without `reels.dispose()`.** On a site that swaps pages in place, tear down when the page leaves, in this order: unbind the driver (call what `bindScroll` returned, or kill the ScrollTrigger), then `reels.dispose()`. A driver still bound calls `setProgress` on a disposed page, which throws.
- **A reel is driven on a clock.** Nothing in the library plays it. A page that wants an intro or a loop owns that timer and calls `reels.setProgress()`.
- **A Vite `base` other than `/`.** The range plugin doesn't find the files under it, and the reel downloads whole in dev and preview. The production host is what matters; check it there.

## Verify

1. `npx scrubreel inspect <file.reel>` shows the frame count, fps, GOP and codec you expect. `--json` adds the header, with its markers and `alpha`.
2. `npx scrubreel check <url of a .reel>` against every server the page is on: the dev server (`http://localhost:5173/reels/hero-1280-h264.reel`), `vite preview`, and the project's own production server if it has one. Check every `.reel` in the manifest, not one sample: a fix that covers one folder or one file type can miss the rest. Each one's first verdict has to say the suffix range comes from the end of the file:

   ```bash
   for f in public/reels/*.reel; do npx scrubreel check "http://localhost:5173/reels/${f##*/}" | grep 'suffix range:'; done
   ```

   Make sure the URL is the reel's: a mistyped path on a dev server answers with the index page, which reads as "Range ignored". The check sees how Range is answered and nothing else; compression and a cross-origin preflight show up only as the page's console warning.

3. In the page, `await reels.ready`, which rejects if the manifest or the id is wrong. Then `reels.picked()` names a rung, and once the first frame has shown, `reels.reel()?.mode` is `'worker'` (`decodeMode()` from `@webflow/scrubreel` says the same from the page's own code). `'main'` means the worker didn't load and decoding fell back to the main thread: see the bundler table in the README. To reach `reels` from a browser you drive, expose it in development only, so the built site doesn't carry it: `if (import.meta.env.DEV) window.reels = reels;` with Vite, `process.env.NODE_ENV !== 'production'` with webpack.
4. Scroll to the end and back. The first and last frames show, the poster is gone after the first frame and nothing covers the canvas, and the console has no `[scrubreel]` warnings.
5. With `prefers-reduced-motion: reduce` and no `smooth` set, the reel follows the scroll without easing. If the page should hold still instead, that is the page's call: `prefersReducedMotion()` from `@webflow/scrubreel/a11y`.
6. At a phone's size (375×667, touch, held upright), `reels.picked()` names the portrait rung, and the picture isn't a blurred middle of the landscape one.
7. Build and preview the site (`vite build`, then `vite preview`) and check it there too: the reel draws, the console is clean, and nothing you exposed for testing is in the built files.

## When you're done

1. Stop every dev or preview server you started, and delete any build output or temporary file you made.
2. Write the report for someone who may not know the library. Lead with anything a visitor will see change besides the reel: a header that now has a fixed height, a section that moved, a new dependency, a changed build setting. Then what you checked, and what you couldn't. Name the browser you checked in, and claim no more: "headless Chrome" if that is what it was, not "a real browser", and a phone's viewport in it, not "a phone". Keep the whole report under about 450 words; put detail in a table only if they asked for it.
3. Say what the live site needs, which nothing on this machine can check:
   - The command to check the production host once it's deployed, with a real file name from the manifest: `npx scrubreel check https://<host>/reels/hero-1280-h264.reel`. If you know the host, the line of `node_modules/@webflow/scrubreel/docs/hosting.md` that covers it.
   - The total size to deploy (`du -sh public/reels`), and any rung no browser will pick.
   - That a re-encode goes in a new folder (`reels-v2`), never over files a live page may be reading: browsers and CDNs keep the old bytes under the same URL.
4. The first time you use a term, say what it is in a clause: the suffix range (the request for the last 64 KB of the file, where its index is), the worker (decoding off the page's main thread, so scrolling stays smooth), a rung (one of the encoded sizes), the poster (the still image shown until the first frame).

## What to read when

| When                                                                  | Read                                                                                            |
| --------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| How the docs sites pace, frame and describe a reel, and why           | [`references/taste.md`](references/taste.md)                                                    |
| Choosing a section length, smoothing, GOP, rungs or posters           | [`references/tuning.md`](references/tuning.md)                                                  |
| Every encoder flag                                                    | `npx scrubreel --help`                                                                          |
| What the flags trade, the manifest, the container                     | `node_modules/@webflow/scrubreel/docs/encoder.md`                                               |
| A host, a CDN, CORS, caching, CSP                                     | `node_modules/@webflow/scrubreel/docs/hosting.md`                                               |
| Starting the download before the bundle loads                         | `node_modules/@webflow/scrubreel/docs/handoff.md`                                               |
| Markers and cues, alpha, the keyboard, three.js, the handle's members | `node_modules/@webflow/scrubreel/README.md`                                                     |
| Tests that need a reel without a browser                              | `@webflow/scrubreel/testing` (`fakeReel`, `installFakeWebCodecs`), in the README's entry points |
