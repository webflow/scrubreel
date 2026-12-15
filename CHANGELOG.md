# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Fixed

- The guide, the README's entry points and the Vite plugin's error name the package as npm has it,
  `@webflow/scrubreel`, where they said `scrubreel`. The library isn't on npm by its short name,
  which anyone can publish.

## [0.1.4] - 2026-12-14

### Changed

- The README says a hosted demo is coming soon, in place of a link to one.

## [0.1.3] - 2026-11-28

### Added

- **`keepFrames`: a step back onto a frame already decoded costs nothing.** A
  backward request decodes from the keyframe before it, and the frames it
  passed through were dropped, so stepping back through one GOP decoded it
  over and over. `configure({ keepFrames: n })`, or a reel's own `keepFrames`,
  keeps a copy of the last `n` frames of each walk, the target among them, and
  a step onto one shows it with no decode. A request for a frame the decoder
  is still working on waits for it instead of starting the walk again. Each
  copy costs width × height × 4 bytes, about 8 MB at 1080p. Default 0: none. A
  browser that cannot copy a frame keeps none and says so (`W18`).
  `ReelDiagnostics` reports `keepFrames`, `kept` and `stats.reused`, and
  `FakeVideoFrame` in `@webflow/scrubreel/testing` has `clone()`.
- **`ReelError`: an error that carries its code.** `ready`, `firstFrame` and
  `prefetch` reject with a `ReelError` whose `code` and `values` are the
  message's own: `E5` and the codec string, say. In worker mode the error used
  to arrive as a plain `Error` with only its message. `WorkerLostError` is a
  `ReelError` too, with code `E34`.
- **A rung the decoder refuses is picked again without its codec.** The codec
  probe asks about one codec string per codec, and a rung's own string can
  declare a level or a size the decoder lacks. When such a reel fails with
  `E5`, `Scrubreel` and `<scrub-reel>` now pick again without that codec, and
  warn (`W16`).
- **`--roi x,y,w,h,q`: more bits where they matter.** `scrubreel encode` and
  `mux` take regions of the frame, as fractions, each with a quantizer offset
  from -1 to 1, and pass them to ffmpeg's `addroi` after the scale on every
  h264 and h265 rung. The portrait rung gets each region where its crop puts
  it, and a stacked alpha frame gets it on both halves. SVT-AV1 ignores
  regions, so the av1 rungs are encoded without them, with a warning.
  `encodeLadder` and `muxReel` take `roi`.

### Changed

- **The encoder lets x264 and x265 pick the level.** It passed `-level:v 5.1`,
  so every h264 and h265 rung declared level 5.1 (`avc1.42c033`) whatever its
  size. A decoder that stops at 4.1 refused such a rung even at 1080p, after
  the codec probe, which asks about 4.0, had picked it. Each rung now declares
  the lowest level it fits: 4.0 for 1920×1080 at 30 fps (`avc1.42c028`). A
  reel encoded before keeps its 5.1 until it is encoded again.
- **A reel on the page's own origin is asked for with `Range: bytes=0-`.** A
  browser asks for a ranged answer uncompressed, so a host that compresses
  plain answers (GitHub Pages compresses `application/octet-stream`) no longer
  sends every reel down the whole-file path (`R6`), where frame 0 waited for
  the last byte. The parse-time handoff asks the same way, and a `206` that
  stops short of the end is filled in by range. A reel on another origin is
  asked for as before.
- **A host that misreads the suffix form is asked again.** A host that answers
  `bytes=-65536` with the start of the file, as sirv does under `vite dev` and
  `vite preview`, used to send the reel down the whole-file path (`R9`). The
  header is now asked for again from the offset the answer's size gives, and
  the reel loads in pieces, at one more request per reel and a `W17` warning,
  once per host. `scrubreel check` tries that second ask too, and says
  whether it works.

## [0.1.2] - 2026-11-26

### Changed

- The package is published to npm as `@webflow/scrubreel`, in place of an install from a release
  tag: `pnpm add @webflow/scrubreel`. Import from `@webflow/scrubreel` and its subpaths.
- A console line or an error message ends at its code and values. It no longer carries a link;
  `docs/messages.md`, which ships in the package, explains every code.

### Added

- **`settle`: how near the picture comes before it lands.** `smoothProgress`,
  and with it `bindScroll` and `scrollTriggerVars`, take `settle`, the progress
  within which an ease lands on its target and stops asking for animation
  frames. The default, `DEFAULT_SETTLE` (`1e-4`), is the distance they used
  before: a tenth of a frame of a 1,000-frame reel. A driver that knows its
  reel's frame count can pass a quarter of a frame, `0.25 / (frameCount - 1)`,
  and land on the same frame sooner: on a reel of 200 frames, about 0.3 s
  sooner each time the scroll stops.
- **`keepTails`: a reel opened again skips its header request.**
  `configure({ keepTails: n })` keeps the header and trailer of the last `n`
  reels the session opened, by URL, past `evict()` and
  `dispose({ evictCache: true })`. The header is asked for with
  `cache: 'no-store'`, so a site that evicted a reel as its page left asked the
  network for its 64 KB tail every time it came back, unless the persistent
  store held the whole file. Kept, the open goes straight to the body, which
  the HTTP cache serves. A few KB a reel, and only for URLs whose bytes never
  change, as the manifest's `?v=` hashes see to. Default 0: none.
- **`prefetchPriority`: fetching ahead without competing.**
  `configure({ prefetchPriority: 'low' })` sends `prefetch()`'s requests, and so
  the pool's fetching ahead, at that fetch priority, so the reels a page is
  fetching for later don't share the link with the one on screen. A reel
  opened while its prefetch is still running goes on at that priority.
  Default: the browser's.

### Changed

- **The house rules give a reel a run as long as it plays.** Rule 1 of
  `skills/scrubreel/references/taste.md` gave a reel its run by what it was
  for: 300svh for a page's subject, 450svh for footage, 200svh for one of
  several. It now works the run out from the reel's length, as the docs sites
  do: 190svh, and about 65svh more for each second the reel plays, so every
  reel moves at one pace under the scroll. `tuning.md` and the guide's second
  step say the same.
- **A page ships about 40% less.** The main-thread decode path (the fallback
  for when the worker cannot run), handoff adoption and the WebGL alpha sink
  now load on demand. In a Vite build, a `Scrubreel` page's main bundle drops
  from 19.2 KB to 11.3 KB gzip, and with the worker from 30.6 KB to 18.4 KB.
  Nothing behaves differently: the
  fallback loads when the worker is unavailable or dies, adoption when a
  handoff is parked, and WebGL at the first stacked frame, which `Scrubreel`
  and `<scrub-reel>` start loading as soon as the pick says the rung is
  stacked.
- **`dist` is minified and ships no source maps.** The `.d.ts` files keep every
  doc comment. A Vite build that copies `worker.js` as an asset now copies a
  minified one (11.5 KB to 7.8 KB gzip), and a page that loads `dist` without a
  bundler loads about half as much.
- **Cues and marker lookups moved to `scrubreel/cues`.** `reel.cue(at, fn)` is
  now `cue(reel, at, fn)`, `reels.cue(id, at, fn)` is `cue(reels, id, at, fn)`,
  and `cueRange` follows the same pattern. `reel.frameOf(target)`,
  `reel.markerAt(frame)` and `reel.marker(name)` are `frameOf(reel, target)`,
  `markerAt(reel, frame)` and `marker(reel, name)`, and `reel.markers` is
  `reel.header?.markers`. `Reel.on('shown')` now also passes the frame shown
  before, null after a reset, which is what a cue reads.
- **Messages carry codes.** Every warning and error the runtime logs or throws
  starts with a code (`W3`, `E5`) and the values that locate the problem.
  `docs/messages.md` explains each code, and the console line links to it. A
  custom `logger` gets the code, then the values. Code that matched message
  text has to match the code instead.
- **`mp4box` is an optional peer dependency.** A browser-only install no longer
  downloads it (2.26 MB). `scrubreel encode` and `mux` need it
  (`pnpm add -D mp4box`), and say so before running ffmpeg when it is missing.
  `check`, `inspect` and `manifest` run without it.
- **A git install downloads only what ships.** `.gitattributes` keeps the
  demos, tests and sources out of release archives: about 3.9 MB down to
  about 0.14 MB.
- **`mountReel` takes the session.** In `scrubreel/testing`,
  `mountReel(session, url, file)` mounts into the session's main-thread cache.
  `ReelSession.cache` is internal now, and null until the session first decodes
  on the main thread.
- **A scrub no longer restyles the poster on every frame.** `Scrubreel` set
  the poster `<img>`'s `hidden` on every frame a reel showed, though the first
  had hidden it already, and in Chrome each of those writes restyled the
  element. It now writes `hidden` only while the poster shows.

### Removed

- `Reel.markers`, `Reel.marker`, `Reel.frameOf`, `Reel.markerAt`, `Reel.cue`,
  `Reel.cueRange`, `Scrubreel.cue` and `Scrubreel.cueRange`, for
  `scrubreel/cues`. The types `CueEvent`, `CueRangeHandlers` and `FrameTarget`
  come from `scrubreel/cues` too.
- `CHANGELOG.md` from the package. It stays in the repository.

### Changed

- **Under reduced motion, a reel no longer plays ahead as it downloads.** A
  request past what had downloaded showed the furthest frame it could decode
  and caught up as bytes landed: the footage moving on its own, after the
  visitor's input had stopped. While the visitor asks for reduced motion, the
  frame on show now holds, and the picture cuts to the frame asked for once it
  can decode it. The session tells its decode worker the preference as it
  starts and whenever it changes (`DecoderDeps.hold`).
- **`smooth` left unset follows the preference as it changes.**
  `smoothProgress`, and with it `bindScroll` and `scrollTriggerVars`, read
  `prefers-reduced-motion` once, when made. It now asks at each request, so a
  visitor who turns reduced motion on mid-session gets raw progress from their
  next scroll, and eased progress again once they turn it off.
- **A reel carries the box it fills.** `reels: [{ id, wrapper }, ...]` is now
  the form the docs lead with for a page of several, and the page-level
  `wrapper` is the shorthand for the two cases that read well on one line: a
  page of one reel, and a selector matching one box per reel in the reels' own
  order. Nothing about the API changed — `ScrubreelReel.wrapper` was always
  there — but the pairing is now checked. A `wrapper` resolving to any number
  of boxes other than the number of reels throws, where before only a count
  above one was checked: `{ wrapper: '#hero', reels: ['a', 'b', 'c'] }` used to
  hand the box to `a` and leave `b` and `c` drawing nowhere, measuring 0, and
  holding the decoders `a` was waiting for. A `wrapper` selector that matches
  nothing warns for the same reason.
- **The decoder budget is no longer opt-in.** `new Scrubreel({ wrapper, reels,
  manifest })` now holds two decoders at a time and hands one back three
  seconds after its reel goes out of view: `maxActive` defaults to 2 and
  `idleReleaseMs` to 3000 (was 4000 in `ReelPool`, and disabled entirely
  unless a `maxActive` was passed). Every reel's box is measured each frame,
  where before nothing was measured without a `maxActive`. A page of many
  reels that used to open every decoder at once now opens two — which is what
  a phone can afford — and the numbers are still yours to move. The one thing
  to check: a reel with **no box** (a renderer taking the frames through
  `attach`, a framework component owning its canvas) has nothing to measure
  and so ties at distance 0 with every other one like it. Give those a
  `section`; `Scrubreel` warns when a page holds more of them than the budget.
- `ScrubreelReel.section` takes a selector as well as an element, so a page
  naming one reads like `wrapper` does.

### Added

- **`pickReel(manifest, id)`: one call from a ladder to a reel.** It probes
  what the browser decodes (once per page), loads the manifest (once per
  URL), takes the rung for this viewport and answers `{ url, poster,
  posterEnd, variant, spec, target, support }`, `url` being null where
  nothing decodes. `codecs`, `width`, `maxWidth`, `orientation` and `base`
  override its defaults. `<scrub-reel>` picks through it, so the two cannot
  disagree, and the probe and picker it is built from stay exported.
- **The canvas sink reads the reel's header.** `onFrame` now receives the
  reel's `header` as a third argument, and `createCanvasSink` takes its
  context on the first frame from it: a stacked alpha reel gets WebGL and
  its matte becomes transparency, an opaque reel gets 2D, and `fit` defaults
  to `'contain'` for the former. Nothing on the page says which kind of reel
  it has. `createWebGLSink` reads the header the same way, so its `stacked`
  is an override rather than a requirement.
- **`ReelPool` defaults.** `new ReelPool(reels)` is a working pool: the
  reaches are cut from the screen height in pixels (arm within one, release
  past two, prefetch from three), two decoders at once, on the default
  session. `pool.attach` answers a `PoolHandle`, a `setProgress` with the
  live `reel` and a `dispose`, so a pooled reel is driven and torn down with
  the same two calls as an opened one.
- The demos show, for every host and feature, the code a page would write
  and nothing else: the pick, the host's driving code, and the feature's few
  extra calls, editable; the imports are only those that code uses.

### Changed

- **Persistence is on by default.** A session writes complete reels to the
  Cache API under `'scrubreel'` and mounts them from there on the next visit;
  `persist: false` keeps nothing. The parse-time handoff checks that store by
  default too.
- The session's `hardwareAcceleration` defaults to `'prefer-software'` on
  Android, where hardware decoders handle random access poorly; the probe's
  `preferSoftware` no longer needs passing on.
- `pool.attach` returns a handle rather than a detach function; call
  `dispose()` on it. `prefetchReach` defaults to 1.5 × `releaseReach`.
- The React, Vue and Svelte wrappers and `<scrub-reel>` lose their `sink` and
  `stacked` options: the sink decides from the header.
- The progressive demo's byte map no longer goes blank between a restart and
  the header landing: it draws the bytes down from the front, the frame table
  of the previous run of the same file, and the frame the handle has parked.
- CI installs a static ffmpeg 8.1 build in place of Ubuntu's 6.1, whose
  SVT-AV1 refuses rungs under 64 px, which the ladder tests exercise.

- **`arrivalTimes`: pool distances measured in time rather than in space.** The
  planner is unit-free, so `ReelPool.update` can take the milliseconds until
  the visitor reaches each reel instead of the pixels between them, which is
  the number the reaches usually mean: a reel 300 px ahead is a third of a
  second away at a reading scroll and a twentieth of one at a fling. Each gap
  is divided by the speed it is closing at, read per reel from the gap itself
  and floored, so a standstill degrades to the pixel behavior rather than
  putting every reel infinitely far away. Exported from `scrubreel` and from
  `scrubreel/plan`, with `ArrivalOptions`, `Arrivals` and
  `DEFAULT_ARRIVAL_SMOOTH`.

### Changed

- **The pick takes the next rung up from the viewport.** `suggestTarget` now
  answers `width`, the viewport width as it is (halved on save-data), in place
  of a `maxWidth` bucket, and `pickVariant` takes the narrowest rung above it,
  the widest past the ladder. A 960 px viewport is handed the 1280 rung, never
  the 960 stretched across it; a 375 px phone the 640. `maxWidth` stays as a
  cap over `width`, on `PickOptions`, `pickPoster` and the handoff's options.
  `<scrub-reel>` and the handoff pick this way on their own.
- **`ReelPool` rejects an `evictMargin` that leaves eviction unsatisfiable.** It
  must be under `releaseReach - armReach`. A live reel is never further than
  `releaseReach` and a candidate arrives at `armReach`, so that span is the
  widest gap the eviction test can ever see; a margin at or above it means a
  reel entering the arm band can never displace one on its way out, and the
  budget stops meaning "the nearest `maxActive` reels" and starts meaning "the
  first `maxActive` to arm". The symptom is late arming on the third and
  fourth reels of a page while the first two look perfect. Raise `maxActive`
  for stickier slots instead.
- **`ReelPool` rejects a `releaseReach` that does not exceed `armReach`.** The
  gap between the two is what stops a reel parked on the threshold from arming
  and releasing on alternate frames, so one shared threshold, an inverted pair
  or a `NaN` reach now throws from the constructor instead of churning decoder
  handles at 60 Hz. Nothing is registered before the check, so a rejected pool
  leaves no listener behind.

### Fixed

- **A decoder that answers late still shows the frames it was asked for.** A
  frame was delivered only if it answered the latest request, so a decoder
  whose frames came out later than the next request had every one of them
  overtaken: a page asking for the next frame every 33 ms, playing a reel by
  its own clock, showed nothing while the requests kept coming. Android's
  decoder holds a few frames, and a phone decoding a wide rung in software is
  slower than the frame rate: on an Honor X6c the picture held for a third to
  half a second, then jumped ahead. A frame asked for by an earlier request
  than the latest, and a later one than the frame on show, is now shown as it
  lands, in the order asked; one asked for before the frame on show never is,
  and the frames a GOP walk passes through still aren't. A decoder that falls
  behind is fed as it catches up, a chunk or two at a time, so it skips on to
  the next keyframe as soon as the request is in a later GOP rather than
  decode the rest of one it can no longer show in time, without a reset. And
  the deferred drain waits for the feeding to stop: armed once by a burst of
  requests, it flushed a decoder with frames still on their way every 50 ms
  or so, and each flush sent the next request back to its keyframe. Measured
  in headless Chrome, a 2736×1560 H.264 reel played at 30 fps through a
  decoder modeled at 50 fps with its frames 100 ms late showed 1 frame in
  11 s, and shows every frame, 3 behind; one modeled at 22 fps showed none,
  and shows 21 a second. `FakeVideoDecoder` in `scrubreel/testing` calls
  `ondequeue` after each output.
- **A frame decoded for a reel just disposed is closed.** In worker mode, a
  frame the worker had posted before it read a reel's `dispose` reached the
  page with no reel left to take it, and was dropped unclosed: it pinned its
  decoder buffer until it was collected, and Chrome logged that a `VideoFrame`
  was garbage collected without being closed. A page that disposes reels as
  they play, one for each project a visitor opens, logged it every few clicks.
  The session closes such a frame as it arrives.
- **A session starts where reading `caches` throws.** Firefox throws a
  `SecurityError` for `caches` on some insecure origins and in some private
  windows, and `cacheApiStore()` read it bare, so `createSession()`, and the
  default session with it, threw at construction. `cacheApiStore()` returns
  null there now, and the session keeps no store.
- **A failing prefetch no longer holds up the reels behind it.** `ReelPool`
  retried a failed prefetch on every `update`, so a 404 held the one prefetch
  slot every frame and the reels behind it were never fetched ahead. It now
  waits 2 s before trying again, twice as long after each further failure up
  to a minute, and lets the next reel go meanwhile. The first failure for a
  URL is logged, once, as `W15`.
- **A reel waiting for a slot takes it as soon as `ReelPool.remove()` frees
  one.** It waited until its own distance had moved a `step`.
- **`ReelPool` prefetches again after the session loses its worker.** A
  prefetch it had marked done lived in the worker's cache, which died with the
  worker, so its reels opened on the main thread with nothing fetched ahead.
  Reels without a decoder are prefetched again; live ones re-bind by
  themselves, as before.
- **A request for the frame on show cancels the one still pending.** With
  frame 3 on show, `setFrame(45)` and then `setFrame(3)` before 45 had
  decoded left 45 to arrive and stay, with `requestedFrame` 3 and `settled`
  false until the next request. The decode still in flight is now dropped.
- **A reel opened twice at once no longer downloads what the store holds.**
  The first `open` or `prefetch` of a URL read the persistent store, and a
  second one made while that read was under way went straight to the
  network. In worker mode its `create` or `prefetch` reached the worker before
  the stored file's `mount`, and the mount kept the download it found. Every
  caller now waits for the one read, and its mount.
- **A parse-time handoff downloads once when its reel is opened and
  prefetched at once.** The first call took the handoff, and while it waited
  for the adoption code and the worker, the second asked the worker for the
  URL itself: the file came down twice, the handoff's copy for nothing. An
  `open` or `prefetch` made while an adoption of its URL is under way,
  `adoptHandoff`'s included, now waits for it.
- **The persistent store is read again after `evict()` and after a lost
  worker.** It was read once per URL per session, so after `evict(url)`, or
  once a dying worker took its bytes with it, the next open downloaded the
  file though the store held it. And a `prefetch` the lost worker had been
  running, retried on the main thread, was never written to the store. Both
  read and write it now as a first open does.
- **On a phone, `scrubreelHandoffPlugin` started the wrong download.** It put
  the handoff first in the `<head>`, above the viewport `<meta>`, where a phone
  still reports a desktop width (980 px in Chrome): the handoff picked a
  landscape rung, the page opened the portrait one, and both downloaded. The
  plugin now puts it right after the viewport `<meta>`.
- **`scrubreel check` says which span a wrong `206` came back with.** A
  bounded range answered with another span read `bounded range: 206, seeks
  will fall back`; it now reads `206 but the wrong span (asked 0-0, got
  0-880244/880245)`, as the suffix verdict does, and a host that ignores Range
  reads `Range ignored`. A missing or empty `Content-Type` is called out
  (`vite dev` sends one for a `.reel`), and printed as `-`.
- **`scrubreel/vue`'s types are the same from one build to the next.** Seven
  of `ScrubReel`'s props declared `default: undefined`, which changes nothing
  at runtime but put each into the component's declared defaults, a type
  whose keys came out in a different order from one build to the next. They
  declare no default now, so inside the component they are typed as possibly
  `undefined`, which they are. Nothing changes for a template that uses it.
- **In Chrome, a reel on a host that lets it be cached waited for the whole
  file before its first frame.** Chrome's HTTP cache holds a Range request
  for a URL whose plain GET is still streaming, for up to 20 seconds, whenever
  the response can be cached or revalidated: `max-age` or `immutable`, which
  is what `docs/hosting.md` asks for, or any ETag or Last-Modified. The header
  then arrived with the last byte of the body, as a correct `206` from the
  cache, and nothing warned. The header's request, its follow-up for a header
  longer than the tail, and the handoff's tail now carry `cache: 'no-store'`,
  so they go to the network at once. The body, and the ranges a seek asks for,
  are cached as before. Against a host pacing a 1.97 MB reel at 300 KB/s with
  an immutable year, the first frame went from 6.5 s, with all of the file
  delivered, to 0.3 s and 4%. A hand-written handoff script needs the same
  option on its `tail`: `docs/handoff.md`. A `fetch` passed to
  `createSession` now receives it in `init`.
- **The color range no longer depends on the ffmpeg version.** `--range auto`
  read `fullRange` back from the encoded output, trusting ffmpeg to carry a
  full-range master through the scale filter as it is; 6.1 (Ubuntu 24.04's)
  squeezes it to limited range and drops the flag where 7.1 onward passes
  both through, so the same master made a different reel per version. The
  encoder now reads the master's `color_range` once, before encoding, and pins
  it at both ends of every encode, `in_range`/`out_range` on the scale and
  `-color_range` on the encoder, intermediates included, then writes what it
  pinned. The matte of a stacked alpha reel is fitted to that range
  explicitly, as the full-range gray it is. `encodeArgs` and
  `stackedAlphaFilter` take the pinned `ColorRange` rather than a mode, and
  `resolveRange` (with its pure half, `pinnedRange`) produces it.
- **An evicted reel stops downloading.** `dispose({ evictCache: true })` and
  `session().evict(url)` dropped the source from the cache and left its
  download running to the end of the file: bandwidth spent on bytes that had
  just been thrown away, and a connection held for as long as that took. Over
  HTTP/1.1 a browser has six per origin, so half a dozen evicted reels on a
  slow link left the next reel's header request queued behind them, and that
  reel loaded whole, front to back, with no early header and nothing for the
  landing seek to re-aim. The download is now aborted on eviction, unless a
  live decoder is still reading that source, in which case it runs for exactly
  as long as one is (`ReelSource.hold`). An evicted source that fails
  afterwards no longer takes the entry opened in its place out of the cache
  with it.
- **The wrappers wait for the pick.** Handed the page's `reels`, the React,
  Vue and Svelte wrappers and `<scrub-reel>` attached straight to the pool
  inside it, and the pool holds a reel only once its pick has landed. So
  `<ScrubReel reels={reels} />` rendered right after `new Scrubreel`, as the
  README shows it, threw `no reel "hero" in the pool` on a first visit, while
  the ladder was still on its way. A reel with no rung this browser decodes
  threw too, where it should have kept its poster. The frames and the progress
  now go through the `Scrubreel`, which holds both until there is a decoder,
  and the pool is read only for its events and its live handle. A progress set
  before the pick lands is where the reel opens, and `<scrub-reel>` keeps a
  progress set while its reel holds no decoder rather than dropping it.
- **The `scrubreel` command runs when installed with npm.** The CLI decided
  whether it had been run directly by comparing its own URL with
  `process.argv[1]`, and the two differ when the script is reached through a
  symlink, which is how npm links a bin. Installed with npm, `npx scrubreel …`
  printed nothing and exited 0. pnpm's bin is a shim that names the real
  file, so it worked there. It compares real paths now (`invokedAs`).
- **`--no-align-keyframes` does what it says.** The flag was declared under
  that name, and Node's parser files a `--no-` flag under the name without
  it, so it was read as never given and keyframes stayed forced at every
  marker. The library option `alignKeyframes: false` always worked.
- A `--gop` value that is not a number is reported as `--gop`; it said
  `--width`.
- `--verbose` is out of the help text: it was accepted and did nothing, and
  still is.
- The help text and `docs/encoder.md` said a `--config` file's keys mirror
  the flags. They are `encodeLadder`'s option names (`widths`, `gops`,
  `tmpDir`), and both say so now.

### Added

- **The encoder warns about rungs no browser picks.** A rung at least as large
  as the H.264 rung of the same size is never downloaded: a browser that
  decodes H.265 or AV1 decodes H.264 too, and the picker takes the smaller
  file. `encode` and `manifest` now say so, with the bytes it costs and the
  `--codecs` list that leaves the codec out, or the file to delete when it
  loses at some sizes only.
- **A reel that downloads whole says why.** When the host's answer to the
  header's Range request can't be used (a status other than 206, the wrong
  span, no readable `Content-Range`, a request that fails, a `Content-Length`
  that disagrees with the file's size), the reel loads whole before its first
  frame, as it always has, and until now silently. The session's logger now
  gets one warning per host with the reason and a pointer to
  `scrubreel check`. A body that lands before the header's answer does is not
  reported: nothing was waited for. A download that dies after the header
  arrived, which leaves the reel `ready` and stuck short of its last frames,
  warns as well.
- **`logger` covers the decode worker.** The worker logged to its own console
  whatever the session was given, so `logger: null` did not silence a decoder
  error there and a custom logger never heard one. The worker now posts what
  it logs to the session, which hands it to its logger.
- **`Scrubreel` says when a reel will not open.** A manifest that fails to
  load, or an id it doesn't hold, rejects `ready` as before and is now logged
  as an error too, since nothing has to await `ready`. A reel's own `wrapper`
  or `section` selector that matches nothing warns, as the page-level
  `wrapper` already did.
- **A guide for coding agents ships in the package**: `skills/scrubreel/`
  (an Agent Skill: the encode, page and host steps in order, the failures
  that are silent, what to verify), with `docs/encoder.md`, `docs/hosting.md`
  and `docs/handoff.md`, which the README points to. `test/docs` holds the
  guide to the code.
- **The guide has house rules**, `skills/scrubreel/references/taste.md`: how
  the docs sites pace, frame and describe a reel, and why. How far a reel
  scrolls by what it's for, a film cut in parts, smoothing, the portrait
  crop, words for a reel, several reels, a loop, and reduced motion.
- **Lines for a project's own `AGENTS.md`**,
  `skills/scrubreel/assets/agents-snippet.md`, between markers a later
  version can replace: read the guide before touching a reel, take a reel's
  run, smoothing and framing from the house rules, and check the host. The
  README shows them word for word.

### Changed

- **`@internal` members are out of the published types** (`stripInternal`).
  `ReelSession.cache` stays in them: `mountReel` from `scrubreel/testing`
  takes it.
- **Comments in `src/` state each public symbol's contract and nothing else.**
  The reasoning they carried is in `docs/internals.md`. Several docs that
  contradicted the code were corrected on the way (`WebGLSink.lost`,
  `ReelSupport.preferSoftware`, `MuxOptions.output`, `pickPoster`, the
  wrappers' `url` and `reelId`).
- **The package's home is `webflow/wf-scrubreel`.** `repository` names it, with
  `homepage` (the docs site) and `bugs` beside it, and the README installs
  from its tags. `joshkirk/scrubreel`'s tags carry no guide, and four of
  them outrank 0.1.1.

## [0.1.1] - 2026-09-05

### Removed

- **Clock-driven playback.** `reel.play()`, `reel.stop()`, `reel.playing`, the
  `playing` event, `PlayOptions`, `Playback`, and `bindPlayButton` from
  `scrubreel/a11y` are gone. A reel is scrubbed, not played: a page that wants
  an intro or an idle loop owns that timer and calls `setFrame` from it, which
  is the same request path a scroll uses, in a dozen lines it can shape itself.
  Markers, cues, `prefersReducedMotion` and the rest of `scrubreel/a11y` are
  unchanged.

### Changed

- **Scroll progress is smoothed by default.** `bindScroll` and
  `scrollTriggerVars` now ease the progress the reel is asked for toward the
  scroll position over `DEFAULT_SMOOTH` (0.35s) rather than passing it through
  raw, so a fast scroll or a handover from `play()` reads as motion rather
  than a cut. Pass `smooth: false` for the previous behavior, or a number of
  seconds to retune it. Visitors with `prefers-reduced-motion: reduce` get raw
  progress, as do environments with no animation frames.
- `scrollTriggerVars` returns an `onKill` alongside `onUpdate` and
  `onRefresh`, so spreading it into `ScrollTrigger.create` also cleans up.
- **The pool's idle release is per reel and quicker.** A live reel starts its
  countdown the moment it leaves the screen, rather than once the whole scroll
  has come to rest, and `idleReleaseMs` defaults to 4000 (was 8000). The clock
  restarts while the visitor heads back toward the reel, so a slow approach
  keeps it warm, and a released reel re-arms once approached again rather than
  on the first movement. `pool.update`'s `moving` hint is no longer needed and
  is ignored. `hiddenReleaseMs` still defaults to `idleReleaseMs`, so it is
  4000 too.

### Added

- `smoothProgress(apply, options)` from `scrubreel/scroll`: the easing above as
  a standalone driver, for a framework binding or a custom renderer that owns
  its own progress state.
- `attachKeyboard({ page: false, ends: false })` leaves Page Up/Down and
  Home/End alone for pages that already bind them. Both default to on.
- **`ReelPool` is renderer-agnostic.** `pool.attach(id, onFrame)` points a
  reel's frames at a consumer that arrives after the pool was built, and
  returns a detach; a live reel repaints into it at once, so a component
  mounting over a running reel is never blank. `PoolReel.onFrame` is now
  optional, since a pool can be built with no consumers at all.
- `pool.target(id)` is a `setProgress`-shaped handle for the scroll adapters:
  `bindScroll(pool.target('solar'), section)`. `bindScroll` and
  `scrollTriggerVars` take any `ProgressTarget` now, not only a `Reel`.
- The React, Vue and Svelte wrappers take a pool: pass `pool` and `reelId` in
  place of `url` and the decoder moves out to the pool, with the component
  keeping the canvas and the props. A page with more reels than decoders to
  spare no longer has to choose between a framework and a budget.
- `<scrub-reel>` takes one too: set `.pool` and the `reel` attribute names the
  entry in it rather than a reel in a manifest. Setting `.pool` on a connected
  element starts it over on the new footing.
- `pool.diagnostics[id].idleIn` is milliseconds until that reel's decoder is
  let go for a long rest, or null when nothing is counting.
- `scrubreelRangePlugin({ throttleHeader })` paces the dev server's bytes from
  a request header rather than a query parameter, for a demo that must throttle
  without moving the URL: the URL is the cache key, so a query parameter makes
  the slow load a different entry from the fast one.

## [0.4.1] - 2026-09-04

- `examples/demos`: a multi-page demo site covering every feature and entry,
  replacing the single GSAP example.
- `scrubreelHandoffPlugin({ include })` chooses which HTML entries get the
  handoff; `scrubreelRangePlugin({ throttleParam })` paces a request from its
  query string, for demos.

## [0.4.0] - 2026-09-04

- The scroll adapters, the accessibility helpers and the WebGL sink move out
  of the root into `scrubreel/scroll`, `scrubreel/a11y` and `scrubreel/webgl`,
  so nothing optional rides along with the core.
- `scrubreel/vue`: `useReel` composable and `ScrubReel` component.
- Removed: the Framer Motion adapter (`bindMotionValue`).

## [0.3.0] - 2026-09-04

- Markers: `--marker [id:]name=start[-end]` names frames and ranges, forces a
  keyframe at each start, and lands in the header, the manifest and
  `reel.markers` / `frameOf` / `markerAt`.
- Cues: `reel.cue(at, fn)` on crossing a frame or marker, `reel.cueRange` on
  entering and leaving a range.
- Playback: `reel.play({ from, to, fps, loop, ease })` drives the reel on a
  clock through the same request path; any manual request stops it.
- Alpha reels: `--alpha` stacks color over matte with PNG posters; the header
  records `alpha: 'stacked'`; `createWebGLSink({ stacked })` renders real
  transparency; `reel.alpha`, `width`, `height` describe the visible picture.
- Persistence: `persist: true | { store }` keeps complete reels across visits
  in the Cache API (or any `ReelStore`), mounted before any fetch.
- Accessibility: `attachKeyboard` (slider role, arrows, pages, Home/End,
  marker jumps), `prefersReducedMotion`, `onReducedMotionChange`,
  `bindPlayButton`.
- Adapters: `bindScroll` / `sectionProgress`, `scrollTriggerVars`,
  `bindMotionValue`, `scrubreel/element` (`<scrub-reel>`), `scrubreel/react`
  (`useReel`, `ScrubReel`), `scrubreel/svelte` (`use:scrubReel`).

## [0.2.0] - 2026-09-04

- `ReelPool`: several reels on one decoder budget, arming and releasing from
  caller-measured distances with hysteresis, remembered progress, nearest-first
  prefetch, idle and background releases, `prime` for the boot reel.
- `mountReelBytes(url, bytes)` / `ReelSession.mountBytes`: register a file
  already in hand as a complete source; opens in the same tick find it.
- `scrubreel/handoff`: the parse-time handoff as an inlineable 3.5 KB IIFE
  built from the runtime's own probe and picker, plus
  `scrubreelHandoffPlugin` for Vite. The hand-mirrored picker example is gone.

## [0.1.0] - 2026-09-04

The first release, as a package of its own.

- `.af` files become `.reel`; the container bytes are unchanged, so files
  interoperate with activeframe in both directions.
- Public API renamed and generalised: `openReel` (synchronous), `ReelSession`,
  `probeReelSupport`, `pickVariant`/`pickPoster` with explicit inputs,
  `createCanvasSink`, `/format`, `/plan`, `/testing`, `/vite`, `/encoder`.
- The encoder records `fullRange` in the file header from ffprobe's
  `color_range`; the ladder script is now a Node CLI (`scrubreel encode`).
- A worker that fails to load falls back to main-thread decode immediately
  instead of after the hello timeout.
