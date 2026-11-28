# Internals

Why the code is the way it is, file by file. Comments in `src/` state each public symbol's contract and nothing else (`AGENTS.md` has the rule), so the reasoning that used to sit beside the code is here.

Each bullet is one comment that was removed, condensed, under the name it was on. Text in [brackets] was added in the condensing and is not the comment's.

Two things are not repeated here: what changed and when (`CHANGELOG.md`), and how this differs from activeframe (`docs/upstream.md`). Where a removed comment only said one of those, its file's section ends with a pointer instead.

When you remove a comment that explains why, put the why here.

## src/scrubreel.ts

- `Scrubreel` constructor, the guards (duplicate ids, a reel with no `url` and no manifest, the
  wrapper count): checked before anything is built, so a rejected constructor leaves no canvas,
  no sink and no observer behind.
- `Scrubreel` constructor, `const ladder = manifest as string | ReelManifest`: proven by the
  guard above it. Every reel without a url of its own has a ladder.
- `Scrubreel` constructor, the warning for a `wrapper` selector that matched nothing: a typo, and
  otherwise a silent one, since every reel draws nowhere and the page looks like it simply never
  loaded. A warning rather than the throw the count check makes, because a renderer taking the
  frames itself passes no wrapper at all and is right to.
- `Scrubreel` constructor, `Entry.box` (`toElements(input.wrapper)[0] ?? boxes[index] ?? null`):
  proven by the count guard. `boxes` is either empty or one per reel, so the index is the pairing
  and there is no single-reel case to special-case.
- `Scrubreel` constructor, the `arm` listener: the poster is hidden on the handle's own `shown`
  event rather than in the frame consumer, so a poster still lifts for a renderer that arrived
  through `attach`. It writes `hidden` only while the poster shows: in Chrome a write of the
  same value still restyles the `<img>`, which would be once for every frame of a scrub. The
  listener stays until release, so a poster something else put back up is lifted again by the
  next frame.
- `Scrubreel` constructor, a reel given a `url`: it needs no manifest and no probe, so it is in
  the pool before the constructor returns.
- `Scrubreel` constructor, the `pickReel(...).then`: `entry.picked` is recorded before the
  disposal check, so that `ready` resolving always means every reel can say what it picked,
  whatever became of the decoders afterward.
- `Entry` (the per-reel record): `made` is the canvas this made, and must therefore take away
  again; `sink` is the sink this made, and must therefore dispose. `base` is where frames go when
  nothing is attached (the sink, or the input's own consumer); `attached` is what `attach` last
  pointed the frames at, held until the reel is in the pool. `bound` holds the live cue
  registrations, dropped on release and made again on the next arm; `watching` is everything else
  this watches a live reel for, on the same release-and-rebind clock.
- `ready`: rejects when a manifest or an id cannot be found, which is a mistake in the page
  rather than a browser that cannot decode. A reel with no decodable rung resolves like any other
  and simply never opens.
- `#add`: distances are synced now rather than on the next animation frame, so a reel that is in
  range holds a handle the moment its pick lands. A caller that awaited `ready` finds a reel
  rather than a null and a frame to wait.
- `#bind`: a cue that cannot be bound (an unknown marker name, most likely) is logged rather than
  thrown. Worth saying, but not worth tearing down an arm the planner has already committed to.
- `cue`: a re-armed reel firing a cue that lies behind its first frame is deliberate. It is what
  a fresh `openReel` opened past the same marker does.
- `update`: the first call turns the built-in measurement off for good, because two things
  writing distances would fight every frame.
- `#repick` (`W16`): a decoder that refuses the picked rung's config (`E5`) after the probe passed. The probe asks about one codec string per codec (`CODEC_PROBES`), and a rung's own string can declare a level, a size or a profile the decoder lacks. The pool marks the reel failed (`fail`); the reel is removed and added again from a pick without that codec. `refused` keeps every codec refused so far, so a second refusal moves on rather than back. Only `E5`: another failure would repeat on another rung.

## src/pool.ts

- `ReelPool`, the idle release (`idleReleaseMs`) and the background release (`hiddenReleaseMs`):
  these are the two releases that keep iOS happy. On iOS a hardware session left idle is what the
  OS reclaims under pressure, and a fresh configure when the reel is next approached beats a
  stale session woken mid-band. After either release, decoders are re-created rather than woken.
- `ReelPool` constructor, the reach checks: written `!(releaseReach > armReach)` and
  `!(evictMargin < releaseReach - armReach)` rather than `<=` and `>=`, so a NaN reach is caught
  too.
- `update`: cheap enough to call every frame because it acts only when a reel crosses a band (its
  `planKey` changes) or its idle countdown runs out.
- `update`, `Entry.awaySince`: when the reel was last seen live and out of view without the
  visitor closing in on it; null while on screen, approached, or without a decoder.
- `update`, `Entry.idleHold`: the idle release's other half. A released reel is withheld from the
  planner, or the next pass would re-arm it on distance alone, until the visitor approaches it
  again. That changes the plan key and re-arms it: a fresh configure, not a stale session woken.
- `settled`: true for a reel without a decoder because it is as settled as it will get. Whatever
  stands in for it is not about to change.
- `prime`: resolves on failure as well as on the first frame, so a boot never waits on a reel
  that is not coming.
- `#arm`, the `state !== 'idle'` guard: a failed reel stays failed. Retrying every frame the
  planner asks would spam the decoder probe for a file that is not going to start working.
- `#arm`, `onFrame: (frame, index, header) => entry.sink?.(frame, index, header)`: not
  `entry.sink` directly. A consumer that arrives later, or replaces this one, must reach a
  decoder that is already running.
- `#arm`, `initialProgress: entry.progress`: the last requested progress is applied on arm, so a
  reel is parked on the frame it will be seen at.
- `#arm`, `entry.awaySince = entry.distance > 0 ? this.#now() : null`: for a reel armed ahead of
  the visitor the idle clock runs from now, not from the next tick.
- `#arm`, `entry.prefetch = 'done'`: opening downloads the file, so there is nothing for the
  prefetcher to do.
- `remove`: marks the plan dirty. No other reel's `planKey` changes when one leaves, so without
  it a reel waiting for the freed slot would stay idle until its own distance moved a `step`.
- `#prefetchNext`: a failed prefetch goes back to `idle`, so a later pass may retry once the
  network recovers, but not before its back-off has run out (`RETRY_FIRST_MS`, doubling to
  `RETRY_MAX_MS`, on the pool's `now`). Retried on every `update`, a 404 would hold the one
  prefetch slot every frame and the reels behind it would never be asked for; a reel still waiting
  is skipped, so the next nearest gets the slot. `W15` says so once per URL, not once per try.
- `#onWorkerLost`: a prefetch marked `done` put its bytes in the worker's cache, which died with
  the worker, so a reel without a decoder goes back to `idle` and is fetched again on the main
  thread. A reel holding one is left alone: its handle re-binds itself (`ReelHandle.workerLost`)
  and downloads what it needs. Back-offs start over too, since the next try takes another path.
- `#onVisibility`: the hidden time is read on return rather than timed while away. Timers are
  throttled or suspended in the background, but the clock still tells the truth.

## src/plan.ts

- `ReelPlanOptions.evictMargin`: hysteresis for the eviction rule, needed for the same reason the
  arm/release gap is. "Never evict something closer" stops two reels swapping within a single
  pass, but not over successive frames: with three reels inside `armReach` and a budget of two,
  nudging the wheel back and forth across a boundary flips which runner-up holds the last slot
  every frame, tearing down and rebuilding a decoder each time.
- `ReelPlanOptions.step`: inside the arm/release bands the answer depends on continuous distances
  (eviction is "farther by `evictMargin`"), so a band-only gate in `planKey` is not enough.
- `planKey`, `quantum = band === 2 ? 0 : …`: beyond the release reach only `active` matters,
  since the reel is released or ignored, so the distance is left out of the key there.
- `MAX_STEP` (0.1 s): a frame this long is a stall or a jump, not travel, and no speed is read
  from it. Same threshold `scroll.ts` refuses to ease across.
- `arrivalTimes`, `travelled` in `of`: a second call within the same frame must not read as a
  dead stop, and a frame either side of a stall must not read as a fling.
- `arrivalTimes`: speed is read per reel from its own gap shrinking, so nothing there needs to
  know the scroll position, the layout, or which way is forward.
- `arrivalTimes`, `Math.max(closing, floor)`: a reel the visitor is moving away from reads as no
  faster than the floor rather than as farther off, so it leaves the bands on the honest gap and
  the idle release keeps its grace period.
- `ArrivalOptions.smooth`: per-frame gap deltas are noisy at sub-pixel scale and under momentum
  easing, and an unsmoothed estimate turns that noise into arm and release decisions.

## src/default-session.ts

- `configure`: once the default session has been used it throws, rather than being silently
  ignored.

## src/index.ts

- The re-exports from `./plan`: only `arrivalTimes` and its types come through the root (the
  pool's distances, measured in time rather than in space). The rest of the planner stays behind
  `@webflow/scrubreel/plan`.

## src/session.ts

- Module header: `open` hands back a `Reel` at once; the session decides between a main-thread `ReelDecoder` and a `RemoteReel` speaking to the decode worker (`worker.ts`) behind it. Worker mode is probed once with a hello handshake.
- `isAndroid`: Android hardware decoders handle random access poorly; the probe says the same. [`probeReelSupport` applies the same user-agent test for `preferSoftware` in `src/support.ts`. Keep the two in step.]
- `WorkerHandle.cached`: URLs whose bytes the worker reports fully resident. [It is what `isCached` reads in worker mode.]
- `ReelSession.#mounting`: mounts still routing to a cache; opens and prefetches wait for them so the bytes are found.
- `ReelSession.#restoring`, `#persisted`: each URL's read of the store, as the promise every caller shares, and the URLs already written to it.
- `ReelSession.#restore`: mounts `url` from the persistent store. One read per URL, and every `open` and `prefetch` of it waits for the whole of it, the mount included: a caller that went on while the store was still answering would reach the network (in worker mode, post its `create` or `prefetch`) before the `mount`, and `SourceCache.mount` keeps the entry already there, so the file would download though the store holds it. `evict(url)` drops the URL's read, and `#workerFailed` drops them all, since the bytes they mounted are gone: the next caller reads the store again.
- `ReelSession.#persistWhenComplete`, `#persistFromWorker`: main mode writes the file to the store once its download completes; worker mode asks the worker for a copy of the completed file and writes that.
- `ReelSession.prefetch`: in worker mode the fetch runs in the worker, because its decoders need the bytes there. The retry on the main thread after a lost worker reads the store first and writes the completed download to it, as the main-thread path does. `prefetchPriority` goes with every path, the `prefetch` message, the main-thread `open` and the retry; left unset it stays `undefined` rather than `'auto'`, so the requests carry no `priority` at all and are the ones they were before the option.
- `Resolved.keepTails`: reaches both caches, the worker's through the `init` message and the main thread's through `#cacheFrom`, so a reel that fails over to the main thread keeps the headers the main-thread cache has seen (not the worker's: they went with it).
- `ReelSession.#cache`, `#mainCache`: the main-thread byte cache is built on the first main-thread need, after `main-thread.ts` has loaded. Until then `isCached`, `evict`, `dispose` and `#persistWhenComplete` treat it as empty, which it is.
- `ReelSession.mainThreadCache`: `@webflow/scrubreel/testing` imports the main-thread module statically and hands it over, so a test mounts a file synchronously, without marking the session used or settling its mode.
- `ReelSession.#adoptParked`: only the registry lookup is static. A parked value goes to `adopt.ts`, which discards it when the bytes are already here (mounted, persisted), since the parse-time fetch is then surplus. That check runs after the import resolves, and can only see more bytes than it would have before.
- `ReelSession.#adopting`: an adoption under way, from `#adoptParked` or `adoptHandoff`, until its source exists: `pump-open` posted to the worker, or `openWith` on the main-thread cache. Taking the handoff is synchronous but the rest waits on the `adopt.ts` import and the worker, so a second `open` or `prefetch` of the URL that did not wait for it would post its own `create` or `prefetch` first, and the worker's `openWith` would then keep that source: two downloads of one file.
- `ReelSession.#ensureWorker`, `worker.onerror`: a script that fails to load or throws on evaluation fires `error` before any hello: fall back at once rather than waiting out the timeout.
- `ReelSession.#ensureWorker`, the hello timeout: a worker that never says hello (blocked module, CSP, broken bundle) must not hold the boot: fall back to the main thread.
- `ReelSession.#dispatch`, `frame`: a remote leaves `remotes` the moment it is disposed, but the worker may already have posted frames for it, decoded before it read the `dispose`. They arrive with no remote to take them and are closed here. [Dropped, each pins its decoder buffer until it is collected, and Chrome logs that it was garbage collected without being closed.]
- `ReelSession.#workerFailed`: the worker is gone. Every live remote and pending prefetch is failed with `WorkerLostError`, every future backend runs on the main thread, and every open handle re-binds itself down that path.
- `adopt.ts`, `pump`: streams the adopted responses into the worker: the body as transferred chunks as they arrive off the network, the tail as one buffer.
- `adopt.ts`, `pump`, the tail check: range unsupported (the "tail" is the whole file coming again) or a server that misparses the suffix form and answers with the head: cancel rather than read a duplicate, report unusable. [The same verification `responseTail` makes on the main-thread path, repeated here because this side reads the tail `Response`.]
- `RemoteReel`: the worker-backed twin of `ReelDecoder`: same surface, decodes remotely, receives transferred VideoFrames. `diagnostics` is the last snapshot the worker sent (piggybacked on every delivered frame; `inspect()` for an exact one): queue/pending can lag between frames, the counters cannot. [Only `stats` and `displayed` ride on a `frame` message. The other fields change only when a `diag` reply replaces the snapshot.]
- `RemoteReel.receive`, `frame`: same contract as the main-thread path: `process` consumes synchronously, we close: a held VideoFrame pins GPU buffers.
- `RemoteReel.setFrame`: repeat requests are suppressed here so a parked reel costs no message per tick; every real decision stays in the worker's own `setFrame`.
- `RemoteReel.#post`: posts only while this remote's worker is the live one.

## src/main-thread.ts, src/adopt.ts

- Both load with `import()`. `main-thread.ts` is the decoder and byte source a session needs only when it decodes on the main thread: `mode: 'main'`, a worker that failed to start or died, `forceMain`, or a main-thread `prefetch`, `mountBytes` or adoption. In worker mode a page never fetches it, so the decoder ships once, in the worker, instead of twice. `adopt.ts` is handoff adoption, which most pages never need. Together they were about 7 KB gzip of every page.

## src/handle.ts

- Module header: underneath is a `ReelDecoder` on the main thread or its worker remote, bound once the session has decided its mode. Until then, and until that backend is `ready`, requests are parked and issued the moment they can be. Consumers see one object with one lifecycle.
- `ReelHandle` constructor: nobody is obliged to await either [`ready` or `firstFrame`]; a rejection must not surface as unhandled.
- `ReelHandle.#bind`: the worker died before this reel came up: the session's failover (`workerLost`) re-binds it; nothing to report here. [Why a `WorkerLostError` from `backend.ready` is swallowed.]
- `ReelHandle.#decoderOptions`: frames come only from a ready backend, whose header is known by then. [Why `this.header!` is safe in `process`.]
- `ReelHandle.workerLost`: the consumer's pixels are untouched meanwhile (the bytes re-download, since the worker's cache died with it).
- `ReelHandle.#evaluateCues`: crossed when the picture changed sides of `at`; landing exactly on it counts.
- `schedule`: one frame later: rAF where there is one, a 16 ms timer where there is not (tests, workers). [Unreferenced, as are `clampFrame` and `clock` beside it.]

## src/cues.ts, src/markers.ts

- Cues and marker lookups moved off `Reel` and `Scrubreel` into an opt-in entry, so a page without cues ships none of them. `Reel.on('shown')` passes the frame shown before, null after a reset (`invalidate`, `repaint`, a failover), which is exactly what the handle's own cues used to read. A `Scrubreel` target binds on the pool's `arm` and unbinds on `release`, as `Scrubreel` once did itself. `a11y.ts` reads markers through `markers.ts`, so the keyboard does not pull cues in.

## src/handoff.ts

- [Nothing removed that `docs/handoff.md` does not say.]

## src/handoff-inline.ts

- `startReelHandoff`: no unhandled rejections offline; the session reads the failure when it adopts. [Why `body` and `tail` each get an empty `catch`.]

## src/handoff-options.ts

- File header: DOM-free on purpose: the Vite plugin (Node) shares these options with the inlineable script. [The file is in `tsconfig.node.json`'s `include`.]

## src/handoff-entry.ts

- File header: the IIFE entry, built as `dist/handoff.js`. [The usage line moved to `src/handoff-entry.d.ts`, which the build copies to `dist/handoff.d.ts`.]

## src/handoff-entry.d.ts

- [Nothing removed.]

## src/manifest.ts

- Module header: picking is by explicit inputs (which codecs decode here, how wide a rung to download, which orientation) so the policy behind them stays the consumer's.
- `ReelVariant.height`: present on every rung the encoder writes; optional because older ladders carried width only.
- `isPortrait`: a rung taller than wide; height-less rungs predate the ladder and are landscape.
- `PosterVariant`: the ladder mirrors the reel rungs' shapes.
- `ReelSpec.posters`: the top-level pair stays authoritative when this is absent, so an older ladder still works.
- `rungFor`: which of a ladder's widths (ascending, no repeats) a pick lands on: the narrowest above `width`, among those the cap admits, else the widest the cap admits. A cap under the whole ladder admits its narrowest rung: the ladder may not reach a tiny target, and the smallest rung beats nothing.
- `pickVariant`, orientation first: a cover-fit of a 16:9 frame on a phone keeps a narrow strip, so the portrait rung is far more delivered resolution for the same bytes.
- `pickVariant`, then bytes: the encoder forces no B-frames, one reference and a strict GOP for frame-accurate random access, which strips out most of what a newer codec is better at, so which codec wins depends on the master, and the ladder records measured byte counts and the pick reads them rather than preferring a codec. [Also in `docs/encoder.md`.]
- `pickPoster`: matched to the chosen variant's orientation so the poster substitutes for the variant's own frames under the same fit; a shape mismatch reads as a composition jump the moment the first decoded frame replaces it.
- `suggestTarget`: a reasonable default, not a rule. Tablets stay landscape, because on a 3:4 screen a cover-fitted landscape rung already delivers the same effective resolution and a 9:16 cut would give up a quarter of the vertical framing for nothing.

## src/pick.ts

- Module header: `<scrub-reel>` and the parse-time handoff pick the same way, so the three cannot disagree.

## src/support.ts

- Module header: every probe is injectable for tests, and every answer is bounded by a timeout so an unanswered media service never holds a page closed.
- `ProbeOptions.timeoutMs`, `detect`: every probe string is asked at once, since each is a round trip to the media service, and an unanswered probe must not hold the boot.
- `ReelSupport.webcodecs`: Firefox Android still answers false.
- `CODEC_PROBES`: representative probe strings; they only ask "can you decode this family at all".
- `detect`: a rejecting probe (malformed string) simply counts as unsupported.

## src/source.ts

### Seeking and residency

- `ReelSource` (module header): samples are laid down in playback order, so entering a reel anywhere but its start means the bytes being asked for are the last to arrive. `seek` answers that: the download is re-aimed at the visitor's own GOP and the file becomes resident in two places at once. Callers must ask `covers` instead of comparing against a watermark.
- `ByteRanges`: the resident byte intervals of a partially-downloaded file: sorted, disjoint, half-open; `add` coalesces adjacent intervals. A single `validBytes` prefix is enough only while bytes arrive in order. Landing deep in a reel fetches the visitor's own GOP first, so the file is resident in two places at once until the gap between them is filled, and everything that would compare against a watermark asks this instead. An array rather than anything cleverer: it holds at most three intervals in practice and is walked far more often than it is mutated.
- `ByteRanges.covers`: an empty span is always covered.
- `ByteRanges.endFrom`, `ReelSource.residentEndFrom`: the end of the resident interval containing `byte`, or `byte` itself when it is not resident. This is the seek island's watermark, what a decoder reading from a seek can currently reach: the counterpart of `validBytes` for bytes that did not arrive from the front.
- `ReelSource.validBytes`: bytes of the sample region present contiguously from zero (`ByteRanges.prefixEnd`, the classic watermark). Monotonic. Still what the boot meter and the whole-file fallback read. It is no longer the whole story once a seek has run: see `#ranges` and `covers`.
- `SEEK_MIN_GAIN`: how far ahead of the download a frame must be before seeking to it is worth a new connection. Below this the streaming body reaches it sooner than a fresh request could, and abandoning the connection would cost more than it saves: one round trip plus the bytes already in flight.
- `ReelSource.seek`: points the download at `byteStart`, the frame the visitor has landed on, rather than the frame the file happens to begin with. Without it, `ReelDecoder` shows the furthest frame it can and re-issues as the watermark moves, which reads as the footage playing itself, quickly and choppily, up to where the visitor already is. Seeking turns that into one range request for their own GOP.
- `ReelSource.seek`, `#seeked`: once per source, deliberately. The problem this solves is arriving, which happens once; after that the visitor is driving, and a request past the watermark is answered by the clamp on purpose. Re-aiming on every scrub would abandon a connection per frame and make the file arrive later by every measure.
- `ReelSource.seek`: ignored unless it would actually help: no streamer (a pumped source), the bytes already here, or a target the streaming body will reach within `SEEK_MIN_GAIN`.
- `ReelSource.seekStart`: where a seek aimed this download, or null. Bytes from here form an island separate from the prefix until the gap between them is filled. Read rather than remembered by the decoders, so a reel re-armed while the download is still in flight sees the island the previous decoder asked for instead of falling back to the prefix and replaying the catch-up this whole mechanism exists to remove.
- `ReelSource.onAdvance`, `#advance`: listeners fire on ANY change in residency, not only when the prefix moves: bytes that arrive on a seek land ahead of `validBytes` and would otherwise be invisible to the decoder waiting on exactly them. [The removed doc on `onAdvance` still said "called whenever `validBytes` advances".]
- `RangeStream`: opens a byte range as a stream, which is the seek path. `end` is inclusive, or null for "to the end of the file". Answers null when the server will not serve the range, which must never be fatal: the caller falls back to filling the gap in order instead.
- `ReelSource.attachStreams`: gives a self-fetching source a streaming range fetcher (the seek path), a whole-file restream (the last resort) and, with `abort`, the means to stop it. Pumped sources get none of them, so `seek` and `abandon` are no-ops on them.

### The download loop (`ReelSource.#run`, `#pump`, `#nextFill`)

- `#run`, `tailVerdict`: the tail's verdict is a header and an authoritative file size, or null for "no early header" (range unsupported, no total, parse trouble).
- `#run`, `followUpRange` (`RangeFetch`): fetches `bytes=start-` of the file, the recovery path for an oversize header: one longer than the tail slice is fetched from its exact start.
- `#run`, `early`: phase 1 accumulates until the tail settles (or the body outruns it). The tail is one small request, so this list holds at most a round trip's worth of chunks.
- `#run`, `progressive`: progressive requires a trusted exact size: the tail's total, agreeing with the body's own Content-Length when one is declared. Disagreement means a transfer encoding is rewriting the byte stream, the one case where writing into a final-size buffer would corrupt silently. Otherwise (also a server that ignores Range, or reports no usable size) the header resolves at completion, parsed from the full buffer.
- `#run`, the fill loop: the download is a sequence of fills rather than one pass: the body from where it has got to, then whatever is still missing, in order, with one exception. A `seek` preempts the fill in flight and aims the next one at the visitor's own frame, so landing deep in a reel costs a GOP instead of every byte before it. Everything the seek skipped is still owed, and comes back round as an ordinary gap once the seek's stream reaches the end of the file.
- `#run`, `inFlight`: the first fill is the body already in flight; `pendingChunk` holds a read issued for it, which must be handed on rather than re-issued.
- `#run`, `closeIterator(stream)`: cancels anything abandoned mid-flight; a stream that ended on its own is already closed and `return()` on it is a no-op.
- `#run`, the "stalled filling" throw: a fill that delivered nothing and was not interrupted cannot be usefully retried. Without this the loop would ask for the same gap forever against a server that will not serve it.
- `#run`, `fill.optional`: a seek is an optimization and must never be the reason a reel fails: drop it and let the next turn ask for the ordinary gap.
- `#run`, `#askAgain`: the second ask for a tail the host answered with another span (`R9`): sirv's answer to `bytes=-N`, which `vite dev` and `vite preview` serve with. The answer's Content-Range still gives the size, so the tail's explicit offset is known, and `followUpRange` asks for it. It runs inside the tail's own async step, so a host that answers well pays no extra promise turn. One more `.then` in the tail chain put the header behind the body in tests that count microtask turns (`settle`), and in a browser that is the same race. A second ask that fails too leaves the `R9` for `W3`.
- `#run`, `short`: a `206` body that ends before the file does (a host that caps an open-ended range) is not the whole file. Wait for the tail's verdict and fill the rest by range, rather than look for a header in a buffer that does not hold one. `ReelBody.total`, the Content-Range total of a `206` from byte 0, also stands in for the Content-Length the cap made short.
- `#run`, `#restream`: a range refused for a span actually owed. The body was let go for a seek that has come to nothing, so fall all the way back to the plain whole-file download, once, and from byte 0, because a host that will not serve this range will not serve a smarter one. Re-writing bytes already resident is free; they are the same bytes.
- `#run`, whole-file path, `buffer`: the trailer is read from the end of the buffer, so its length must be exact [hence the `slice` when the allocation is larger than the body].
- `#run`, whole-file path, `#ranges.add(0, written)`: nothing partial ever escapes this path, since the whole file is here before the header is published, so residency is the whole file at once.
- `#pump`: writes one stream into the buffer from `at`, stopping at `limit`, and returns why it stopped: the stream ended, it filled its span, or a seek came in. The seek is raced against the pending read rather than checked between chunks. On the slow connection where seeking matters most, the next chunk may be a long way off, and waiting for it to arrive before noticing would spend the entire saving. `#seekNotice` resolves when `seek` is called, so a stalled read cannot delay it.
- `#pump`, `exact`: true when `limit` is the file's own end, so overrunning it is an error. A bounded fill that is served more than it asked for keeps what it asked for. A stream running to the end of the file is different: more bytes than the tail declared means a transfer encoding is rewriting the stream, which is the one case where writing into a final-size buffer corrupts silently rather than failing.
- `#pump`, `leave`: abandoning a stream leaves its outstanding read floating, and cancelling the reader underneath it is exactly what makes that read reject. Marked handled at every exit so it cannot surface as an unhandled rejection.
- `#nextFill`: what to download next is the pending seek if there is one, else the first hole in the file; null once nothing is missing. A seek's span stops where the next resident island begins, so the stream it opens is never asked for bytes that are already here.
- `closeIterator`: `responseBody`'s iterator cancels the underlying reader here, which is what actually frees the connection a seek is replacing. Cancelling with a read outstanding is ordinary, not an error.

### Header, progress, promises

- `SourceHeader.buffer`: the file's backing buffer. In progressive mode it is still being filled, and only bytes below `validBytes` are meaningful, but its identity is final, so views sliced from it stay valid for the life of the source. [Written before `seek`: a seek island's bytes are meaningful too, so ask `covers`.]
- `ReelSource.#publishHeader`, `SourceHeader.sampleBytes`: `sampleBytes` is where the sample region ends and the header begins. In progressive mode the trailer bytes are not down yet, so it is derived from the header itself instead: the region ends where the last sample ends.
- `SourceHooks.onProgress`, `ReelSource.#notifyProgress`: progress toward the file being usable, not merely downloaded. Once the header is known it reports bytes toward frame 0 being decodable, the gate a loading meter should actually wait on; before that, and always on the non-progressive fallback, it reports whole-file bytes.
- `ReelSource` constructor, `header.catch` and `complete.catch`: failures must not leave unhandled rejections behind a caller that only awaits one of the two promises, or none, as the prefetch path does.

### Responses

- `responseBody`: no streamable body (some proxies, very old engines) is delivered as one chunk.
- `responseTail`: a 200 means the server ignored the Range header and is sending the whole file: cancel it immediately rather than read a duplicate download, and report unusable. A 206's span must start exactly at `total - suffixBytes`, 0 for a file smaller than the suffix. A 206 with the wrong span still reports its total: the second ask starts from it.
- `rangeStreamFrom`: the seek and gap-fill counterpart of `rangeFrom`, which buffers its whole answer. Verified the same way: a server that answers with the wrong span, or ignores the range and sends the whole file, gets null rather than having its bytes written at an offset they do not belong at.
- `ReelBody`, `ReelTail` [internal, but they appear in `@webflow/scrubreel/testing` signatures]: `ReelBody.contentLength` is from the Content-Length header, null when unknown (chunked, proxies). `ReelTail.total` is the total size of the file per Content-Range, null when not stated. `ReelTail.bytes` is the file's last `bytes.length` bytes, or null when unusable.

### `SourceCache`

- `SourceCache`: one cache per session on the main thread, one inside the decode worker; the class runs unchanged in both.
- `SourceCacheOptions.fetch`: defaults to the global fetch, looked up per call [the constructor wraps it rather than capturing the reference].
- `SourceCache` constructor, `#fetch`: every request this cache makes carries the session's credentials and headers; the Range header the caller adds wins on a clash.
- `SourceCache.fetch`: the cache's fetch, with `fetchInit` applied, for follow-up ranges outside `open`.
- `SourceCache.open`: extra callers subscribe their progress hook rather than re-downloading. `fetchFn` overrides the cache's fetch for this one source (tests).
- `SourceCache.open`, `controller`: the download's own signal, which the opener's trips too: it is how an evicted source that nobody is reading gets stopped.
- `SourceCache.open`, `attachStreams`: this source owns its download, so it can abandon and re-aim it, which is exactly what the seek path needs. Pumped sources cannot.
- `SourceCache.openWith`: a source fed from elsewhere: an adopted parse-time handoff, or the worker's pumped stream. `tail` null means the header can only come from the completed body. Deliberately gets no range streamer, so `seek` is a no-op here: the body is being pushed in from a stream this cache cannot reach, and abandoning it would leave the far side pushing into a queue nobody drains. Hand off only reels entered at frame 0; everything else comes through `open`.
- `SourceCache.mount`: a URL already cached is left alone [so `ReelSession.mountBytes` on a URL the cache already holds, even half downloaded, drops the bytes it was given].
- `SourceCache.#tails`, `#keepTail` (`keepTails`): the tail is the one request that skips the HTTP cache (below), so it is the one a URL opened again after `evict()` would otherwise send to the network; the body's plain GET is served from the HTTP cache. A `Map` in insertion order, each use moved to the end, so the first key is the least recently used and goes first past the limit. Only a `206` with a known total is kept, and only from the header's start (`parseTrailer`): a few KB instead of the 64 KB asked for. A header longer than the tail needs a follow-up range, which a kept tail can't make, so it isn't kept. `evict` and `clear` leave the tails: outliving the bytes is their purpose. Safe only because the bytes behind a URL never change; a kept header over new bytes would index the wrong frames.
- `SourceHooks.priority`: the body and the tail. A seek's ranges, and the whole-file restream a failed seek falls back to, go at the browser's default: a seek is asked for by a reel being shown.

- `SourceCache.open` (the tail) and `rangeFrom`, `cache: 'no-store'`: Chrome's HTTP cache lets one request at a time write an entry, and a Range request for a URL whose plain GET is still streaming waits for it, for up to 20 s, wherever the response can be cached or revalidated (`max-age`, `immutable`, or any ETag or Last-Modified). The page then gets a correct `206` from the cache at the moment the body ends, so the header arrives with the last byte and nothing looks wrong. `no-store` on the request sends it to the network at once and leaves the body's entry alone. The handoff's tail (`startReelHandoff`) is the same request and takes the same option. `rangeStreamFrom` does not: the body has been let go before a seek's range starts, so nothing holds it, and its bytes are worth keeping in the HTTP cache. Measured in Chrome 154; `cache: 'no-cache'` and `'reload'` on the Range, `no-store` on the body, and asking for the tail first each either fail or cost the body its cache entry.

### Not carried over

- Already in `docs/upstream.md`: the header-at-the-end container and the tail Range request (D1), the head-of-file answer to a suffix range that `responseTail` rejects (D1), the single allocation of the whole-file path (B4), sources kept past decoder disposal (D).
- Already in `CHANGELOG.md` ("An evicted reel stops downloading"): `ReelSource.abandon`, `hold`, `SourceCache.#forget`.
- Narration that restated a name: `ReelSource.header`, `complete`, `loaded`, `totalBytes`, `completed`, `parsedHeader`, `covers`, the labels on its private fields, `ByteRanges.add`, `firstGap`, `nextStartAfter`, `total`, `bytesBody`, `SourceCacheOptions.fetchInit` and `tailBytes`, `SourceCache.isComplete`, `evict`, `clear`.
- The docblock above `rangeFrom`: a copy of `responseTail`'s, describing the wrong function.

## src/protocol.ts

- `ToWorker`, `mount`: a whole file already in hand, transferred, registered as a complete source.
- `ToWorker`, `read`: a copy of a complete file's bytes, for the session's persistent store [answered by `FromWorker`'s `bytes`, with a null `buffer` when the file is not complete].

Not carried over, already in `docs/upstream.md` D2: the worker runs the same decoder class and the messages are a thin RPC skin over it; frames cross as transferred `VideoFrame`s (ownership moves, nothing is copied); the `pump-*` messages feed the worker's source from the adopted parse-time fetch as transferred chunks.

## src/persist.ts

Nothing to carry over. The module header's content moved onto `ReelStore`, and the notes inside the empty `catch` blocks are untouched.

- `cacheApiStore`, the `try` around `typeof caches`: `caches` is a getter on the global, and Firefox's throws a `SecurityError` on some insecure origins and in some private windows, where `typeof` would otherwise throw out of the session's constructor.

## src/http.ts

- `sameOrigin`, `bodyInit`: a body on the page's own origin is asked for with `Range: bytes=0-`. A browser asks for a ranged answer uncompressed: Chromium 152 sent `Accept-Encoding: gzip, deflate, br, zstd` without the header and `identity` with it. So a host that compresses plain answers (GitHub Pages, for octet-stream) sends a body whose Content-Length is the file's size, and the progressive path holds. Same origin only: Chromium sends no preflight for a cross-origin `bytes=0-`, a simple range, but Safari and Firefox were not checked, and a failed preflight would turn a whole-file fallback into a reel that does not open. A `blob:` worker resolves no relative URL and a `file:` page has a `null` origin, so both ask plainly.
- `bodyInit`, and `startReelHandoff`'s own copy: the handoff's body is the same request, but the handoff is inlined into every page, so it carries a shorter check of its own. Importing `http.ts` added 211 bytes and the copy adds 109, which keeps it under the 4 KB the README gives.

## src/log.ts

- Codes: every runtime message is a code plus the values that locate the problem, and `docs/messages.md` holds the prose. The prose cost about 1.2 KB gzip across the main bundle and the worker. `consoleLogger` appends the link, so the base URL ships once. The Node encoder keeps its prose: it never reaches a page.
- `ReelError`, `toWire`, `fromWire`: an error crosses the worker as its message, code and values, and is built again as a `ReelError` on the main thread, so `instanceof` and `code` work in both modes. An error the library did not raise (a fetch `TypeError`) crosses as its message alone and stays a plain `Error`. `values` are the text `message` joins, so a rebuilt error's message matches the worker's. `WireError` is `@internal`, so `stripInternal` drops it from `log.d.ts`; `protocol.ts` declares its own, because importing it there broke the build of `protocol.d.ts`.
- `WorkerLostError` (`session.ts`) is a `ReelError` with code `E34` and the reason as its one value, so a page tests one class.

## src/decoder.ts

- `ReelDecoder` (file header): runs unchanged on the main thread and inside the decode worker; `ReelSession` wraps it in the public `Reel` handle.
- Seek island (file header; `#decodableThrough`, `#islandFrom`, `#islandThrough`, `#islandByte`): a request that lands deep in a reel is not answered by clamping. Clamping there walks the reel forward on screen, frame by frame, up to where the visitor already is, so the first such request re-aims the download at that frame's own GOP (`ReelSource.seek`) and holds the picture until it arrives. The file is then resident in two places, and the class tracks a watermark for each. `#decodableThrough` is the prefix: the highest frame decodable from the bytes that arrived in order from the front of the file. The island is the same watermark for bytes that arrived out of order: `#islandFrom` is the keyframe it begins at, `#islandThrough` the highest frame decodable within it, `#islandByte` that keyframe's offset. -1 / null while no seek has happened.
- `DecoderOptions.process`: carries the `ReelOptions.onFrame` contract. It must consume the frame synchronously: the frame is closed as soon as it returns, because holding `VideoFrame`s pins scarce GPU-side buffers and stalls the decoder within a few frames.
- `MAX_QUEUE`: abandon queued work past this backlog rather than let latency compound.
- `MAX_REOPENS`: how many times a decoder that closed under us is stood back up without ever delivering a frame in between. Three is a recovery, not a retry loop: the counter is cleared by the first frame out of a fresh decoder, so a reel that keeps working after a reclaim can be recovered any number of times over a lap.
- `DRAIN_DELAY_MS`: long enough that an in-motion scrub is never interrupted (the next request lands first), short enough to be imperceptible on the settling frame. Counted from the last chunk fed: `#scheduleDrain` re-arms the timer on every feed.
- `#flushing`, `#drainTimer`: at most one `flush()` is ever in flight, and at most one drain timer is ever armed.
- `PACE`: how many chunks may wait in the decoder's queue before a forward request waits for it instead. Two keeps one decoding and the next ready, so the decoder never idles for want of input.
- `#asked`, `#asks`, `#shownAsk`: each requested frame with the number of its request, and the number of the request whose frame is on show. What `#onFrame` delivers besides the pending frame (`#wanted`).
- `#init`: the sample views are pre-sliced once; doing it per decode allocates on every scrub step. Views into a still-filling buffer are safe, since only samples below the watermark are ever handed to the decoder.
- `#initDecoder`: the config candidates are probed all at once, since each is a round trip to the media service, and the best supported one by candidate order wins.
- `#reopen`: any fatal error closes a `VideoDecoder`, and the ones that matter here are not ours. On iOS the hardware decode sessions are shared with WebGL in one process, and a session left idle is what the OS reclaims under pressure; a page the visitor has left for a few minutes is the clearest case. Treating that as terminal freezes the reel on whatever frame it had reached, for as long as it stays the reel on screen, while everything else on the page keeps answering the scroll. The stream position went with the old decoder, so `#fed` is cleared and the caller re-syncs from a keyframe; `#displayed` is kept, because the texture still holds that frame and a request for it is still answered. Bounded by `MAX_REOPENS` consecutive attempts that never delivered a frame: a decoder that closes again the moment it is configured is one the device cannot give us, and retrying it once per requested frame would spend configures on a reel that is not coming back.
- `#onFrame`: resets `#reopens` on delivery. A decoder that has delivered is a working decoder; whatever it took to get here, the next reclaim gets the full budget again. Every output, delivered or dropped, is also a chance to feed a decoder that was behind (`#paced`): `dequeue` is the event for it, and an output is the fallback where it doesn't fire.
- `#wanted`: the pending frame, or a frame asked for by an earlier request than the pending one but a later one than the frame on show. A decoder whose outputs come later than the next request (Android's MediaCodec holds a few frames; a phone decodes a wide rung in software slower than the frame rate) would otherwise have every output overtaken before it lands: requests every 33 ms against outputs 100 ms late show nothing at all while they keep coming. By request number, not frame index: a reel played round its loop asks for 134 and then 0, and a reel scrubbed back and forth asks for frames on both sides of the one on show, and neither is a direction a frame index can tell from a turn. A frame asked for twice keeps its later number. Frames a GOP walk passes through are never asked for, so fast scrubbing still skips them.
- `#prune`: forgets the requests at or before the one on show, which `#wanted` would refuse anyway, so the map holds only the frames still to come. `#settle` empties it with the pending frame.
- `#adoptIsland`: picks up the source's seek island, whoever aimed it. Cheap and idempotent: it does nothing at all until a seek has happened, and the frame lookup runs once because the island's start never moves.
- `#reachable`: two watermarks, because after a seek the file is resident in two places. The island wins where it applies, since it is where the visitor is looking, and the prefix takes over again once the download has filled the gap and overtaken it.
- `#requestSeek`: only ever for a frame that cannot be decoded yet, and only for its keyframe. Decoding `target` needs the whole GOP in front of it, so the keyframe's offset is the first byte that is any use. The source decides whether it is worth doing and ignores the request when it is not (`ReelSource.seek`).
- `setFrame` (closed decoder): a decoder found `closed` was closed under us rather than by us. Stand a fresh one up (`#reopen`) and carry on with the request; the reel is only finished when the device stops giving us decoders at all.
- `setFrame` (seek request): calling `#requestSeek` whenever `effective !== target` is not merely stand-in behavior. A target the bytes cannot reach is what tells the source it is downloading the wrong end of the file.
- `setFrame` (the hold, `target >= #islandFrom && effective < #islandFrom`): aiming at the island while the best the prefix can offer is somewhere else entirely, hold what is on screen rather than show it. Those frames are the head of the reel and the target is deep inside it, so stepping through them as bytes land IS the catch-up the seek exists to remove. Bounded by one range request: the moment the island delivers, `effective` reaches it. Only ever while a seek is outstanding; ordinary scrubbing past the watermark still shows the clamped frame, where the motion answers the visitor's input. Unless the decoder is held (below), this is the one case where a `#deferred` request holds the picture instead of showing the furthest decodable frame.
- `setFrame` (held, `DecoderDeps.hold`): with a frame on show, a request past the watermark keeps it rather than showing the clamped frame, and `#onBytesAdvanced` re-issues the request until the target itself decodes: a cut, not a catch-up. The session holds while the visitor asks for reduced motion (`prefersReducedMotion()` for a main-thread decoder; the worker is told once it has said hello, and on every `change`), because the catch-up goes on after their input has stopped: the footage moving on its own. A scrub within what has downloaded is theirs, and shows as ever.
- `setFrame` (a request for the frame on show): clears `#pending` rather than returning with it set. The decode still in flight would otherwise be delivered over the frame asked for and stay, the reel unsettled until the next request; with nothing pending, `#onFrame` drops it as superseded. A request for the pending frame itself returns with that decode left alone.
- `#feed` (forward path, `#resident`): the forward continuation is guarded on the bytes actually being here, which is not implied by `effective` being decodable. After a seek the decoder can be fed up in the prefix and the target down in the island, with a hole between them that would be fed to the decoder as zeroes. Falling through re-syncs from the island's own keyframe.
- `#feed` (forward path, paced): it fills the decoder's queue up to `PACE` chunks toward the target and no further; `#behind` marks a target still ahead, and `#paced` feeds on as the queue drains. Fed the whole range at once, a decoder slower than the requests is committed to every frame of it before it can see that the target has moved into a later GOP, and the frames it shows fall further behind with every GOP. Fed as it drains, it skips to the later keyframe the moment it takes its next chunk, without the `reset()` and `configure()` a skip would otherwise need, and lags the requests by at most what one GOP costs it. A decoder that keeps up never fills the queue, and is fed as before. The loop feeds again at once where the queue drained while it fed, as a decoder that outputs from within `decode()` does.
- `#drainIfStalled`: with the queue still chewing through a range it re-arms rather than flushing, giving it another beat rather than throwing away the stream position for work that is about to land. The flush's rejection is swallowed on purpose: `reset()` rejects an outstanding flush, which is the ordinary cost of abandoning a seek mid-flight, not an error. It never flushes while a target is still to be fed (`#behind`): it feeds it, or waits. A flush mid-playback cost more than the frame it delivered: a decoder whose queue had drained but whose last frame was still on its way (any that answers late) was flushed every 50 ms or so, and each flush sent the next request back to its keyframe, a walk of up to a GOP.
- `#decodeRange`: the `catch` is chiefly for the "key frame is required" `DataError`, if the stream position is ever out of step with what the decoder will accept. Recoverable, and it must not propagate: this runs inside the render loop.
- `diagnostics`: exists because seek stalls are otherwise invisible, since a stalled seek and a satisfied one look identical from outside.
- `keepFrames`, `#kept`, `canvasCopier`: a decoder's `VideoFrame` pins one of its few output buffers (`DecoderOptions.process`), so what is kept is a copy: the frame drawn into one reused `OffscreenCanvas`, and a `VideoFrame` made from the canvas. The draw is synchronous, so the decoder's frame is let go at once. A canvas-backed `VideoFrame` is transferable and draws like any other, so the worker posts it and the sink cannot tell. Not `createImageBitmap`: it is asynchronous, so the decoder's frame would stay open until each copy landed, and a walk lands a GOP of them together.
- `#feed`, the keep marks: only the last `keepFrames` frames of a walk are marked, the target among them. A walk outputs from its keyframe up, so earlier copies would be evicted by later ones before a step could reach them. A forward continuation marks nothing: a forward step already costs about one decode.
- `#landed`: the copy farthest from the latest request is evicted, so the frames a backward step reaches first stay.
- `#owed`, the wait in `setFrame`: a request for a frame already fed, and not yet output, waits for it rather than walking to it again. Under `'resync'` that walk is fed on top of the queue, and its outputs are dropped behind the first walk's. Recorded before `decode()`, since a decoder may output from within it, and cleared by every `reset()`, reopen and decoder error, which lose the outputs. Only while `keepFrames` is set, so the default path stays the one B5 measured.
- `#showKept`: a kept frame answers at once, under a request number of its own, so whatever is still in flight for earlier requests is dropped as overtaken.
- `W18`: a copy that throws (no `OffscreenCanvas`, no 2D context) turns keeping off for the reel, with one warning, and the reel decodes as one that keeps nothing.
- `dispose`: lets go of the source before evicting. An evicted source stops downloading once nobody is reading it, and this decoder no longer is.
- Not repeated here because docs/upstream.md already has it: the deferred drain and why `flush()` cannot be eager (`#scheduleDrain`, `#drainIfStalled` clearing `#fed` before the flush: A9); forward seeks never resetting and tracking the last sample fed rather than displayed (`setFrame`: B1, B2); the backward-seek measurements (`BackwardSeek`: B5); delivering a frame that lands late, pacing a decoder that is behind and the drain timed from the last feed (B6); clearing `#pending` on a decoder error (A4); rejecting `ready` on a failed probe (A5); closing the frame even when `process` throws (A6); `dispose` against upstream's `destroy()` and keeping the buffer cached (A1, A3, D); clamping past the watermark and `#deferred` (D1).

## src/container.ts

- File header: DOM-free on purpose. The Node encoder and the browser decoder share it, and the encoder's `.d.ts` must not reference WebCodecs types. Anything that needs `VideoDecoderConfig` lives in `format.ts`.
- `REEL_TAIL_BYTES`: a header is ~50 bytes of JSON per frame plus the trailer, so 64 KB covers a thousand-frame reel with margin.
- `maxDecodableFrame`: samples are laid down in index order, so the walk is monotonic and amortises to one pass over the file however often the watermark advances.

## src/format.ts

- File header: the `.reel` container plus the WebCodecs half, that is, decoder configs and the watermark arithmetic the progressive path runs on. Pure: nothing in here may touch fetch, `VideoDecoder`, or the DOM.
- Not repeated here because docs/upstream.md already has it: why AV1 configs carry no `description` (`decoderConfigCandidates`: C4) and why the color range comes from the header (B3).

## src/worker.ts

- File header: the worker exists so the GOP catch-up bursts a fast scrub feeds the decoder (up to a whole GOP of `decode()` enqueues per step) stop contending with the render loop, and so that on the software-decode path the decode itself leaves the UI thread entirely.
- File header: the byte cache lives in the worker too, so a released reel's bytes stay resident for re-opening exactly as they would on the main thread.
- File header: built self-contained (no imports at runtime), so it loads from any URL the session is pointed at.
- `cache`: the `SourceCache` made at module load is replaced by `init`, which the session posts before anything else.
- `chunkQueue`: a single-consumer push queue exposed as the source's chunk iterable.
- `create` (`state` listener): `ready` and `ready-error` carry the other transitions; only a later failure (a decoder reclaimed past recovery) needs its own message.
- `openPump`: the header-longer-than-tail recovery can fetch from the worker, since the worker has the URL even though the main download is being pumped.
- Not repeated here because docs/upstream.md already has it: the worker runs the same `ReelDecoder` and is only the RPC skin, and frames go back transferred, so the decoder's own `close()` afterwards is a spec'd no-op (`create`: D2).

## src/internal/pooled.ts

- File header: type-only imports on purpose. Nothing here constructs a `ReelPool` or a `Scrubreel`, so a page that only ever imports `@webflow/scrubreel/react` does not pull the picker in with it.
- Not repeated here because CHANGELOG.md already has it: why `poolFrom` sends the frames and the progress through the `Scrubreel` wherever there is one and reads the pool only for its events and its live handle ("The wrappers wait for the pick").

## src/internal/timeout.ts

- `withTimeout`: used to make boot unblockable. Every await on the startup path (a codec probe, a dynamic chunk fetch) is something that can stall indefinitely on a throttled or backgrounded page, and none of them are worth trapping the visitor behind a loading cover.

## src/scroll.ts

- Module header: thin adapters between scroll drivers and a reel. None of them own the scroll; each turns a position it is given into `setProgress`.
- `DEFAULT_SETTLE` (`1e-4`): below this the gap is under a frame of any realistic reel, so close it. The smoother knows no reel, so the default is a tenth of a frame of a 1,000-frame one, and a shorter reel goes on asking for frames that show nothing new; a caller that knows the frame count passes a coarser `settle`.
- `smoothProgress`, `still`: a request nearer the picture than `DEFAULT_SETTLE`, or than a finer `settle`, starts nothing, so a scroll event that moves the reel by nothing visible leaves playback started elsewhere alone. One between that and a coarser `settle` takes one frame, which lands it: the picture still ends on the frame asked for.
- `MAX_STEP` (`0.1` s): a frame after a background tab wakes is not worth easing across. [`tick` caps the elapsed time it eases over at this.]
- `smoothProgress`, `tau`: most of the gap closes in `seconds`; a third of it is the time constant.
- `smoothProgress`, `animated`: without animation frames (a server render, a node test) there is nothing to ease across, so every request lands at once.
- `smoothProgress`, `tick`: the loop runs only while there is a gap to close, so a settled smoother makes no calls at all and a reel driven from elsewhere is left alone.
- `bindScroll`, `relayout`: a layout change is not motion: land on the new position rather than ease to it. [Same reason `scrollTriggerVars` maps `onRefresh` to `smoother.set`.]

## src/a11y.ts

- `attachKeyboard`: every key group is on by default because that is what the slider role promises. `page: false` and `ends: false` exist for a surrounding page that already owns those keys.

## src/sink.ts

- `createCanvasSink` (module header): synchronous by construction, one draw per frame with nothing retained, so it satisfies the `onFrame` contract directly.
- `createCanvasSink`, `open`: the canvas's context is taken on the first frame, from the reel's header, which every reel hands its consumer along with the frame. So a page draws every reel the same way and never says which kind it has. [This is why the context is not taken at creation.]
- `createCanvasSink`, `open`: a stacked alpha reel (`header.alpha`: color over its matte in one opaque frame) gets WebGL, where a shader turns the matte into transparency, which a 2D canvas cannot do.
- `createCanvasSink`: `ImageBitmapRenderingContext` is deliberately not offered: reaching it means `createImageBitmap(frame)`, which is asynchronous and would hold the frame across an await.
- `createCanvasSink`, `ctx` and `webgl`: taken on the first frame: a 2D context, or the WebGL sink standing in for this one.
- `loadWebGLSink`, `hold`: the WebGL path loads on the first stacked header (1.5 KB gzip an opaque reel never needs). A `VideoFrame` cannot be kept, since it pins a decoder buffer, so a stacked frame that arrives first is copied into a scratch canvas and the latest copy is drawn once WebGL is up. `Scrubreel` and `<scrub-reel>` start the load as soon as the pick says the rung is stacked, so a manifest page has it before the first frame.
- `createCanvasSink`, `onFrame`, `srcH`: a stacked frame's picture is its top half; the source rect stays inside it.
- `CanvasSinkOptions.fit`, `WebGLSinkOptions.fit`: 'contain' is the default for a stacked alpha reel because its cutout is the picture.

## src/fit.ts

- `fitRect`: pure, and shared by the canvas and WebGL sinks.

## src/webgl.ts

- `createWebGLSink` (module header): one `texImage2D(frame)` per frame, a quad, and a fragment shader that turns a stacked color-over-matte frame into a transparent picture, which a 2D canvas cannot do. Premultiplied output, blended over `background` (or the page, when the canvas is transparent).
- `createWebGLSink`: synchronous, like every sink: the frame is uploaded inside `onFrame` and never retained.
- `createWebGLSink`, `onFrame`, `stacked` and `fit`: the layout is the reel's to say, frame by frame: a sink can outlive the reel it was made for and be handed another. [So they are resolved per frame, not once at creation.]
- `createWebGLSink`, `onFrame`, second `gl.viewport`: GL's origin is bottom-left; the fit rect's is top-left.

## src/element.ts

- `#start`, `#refused` (`W16`): the element's own pick does what `Scrubreel.#repick` does. The refused codecs are kept per manifest, reel and base, and forgotten when one of those attributes changes.
- `ScrubReelElement.pool` (module header): the element keeps its canvas while the pool owns the decoder, picking nothing itself. That is how a page of elements shares a decoder budget.
- `ScrubReelElement.reels`: the same footing as `pool`, a layer up.
- `#pooled`: set while a pool owns the decoder: `#reel` is then read, never disposed.
- `#footing`: where the decoder comes from when the element does not open one: `reels`, or `pool`.
- `#apply`: progress goes through `reels` or the pool when the element has one, which remembers it while the reel holds no decoder.
- `#start`: the sink reads the reel's header for the frames' layout: an alpha reel is drawn through WebGL without anything here saying so.
- `#startPooled`: the pooled half: no probe, no pick, no open. The element makes its sink and hands it over, then follows the handle as the pool arms and releases it. The keyboard rides the same events, since it needs a live reel to scrub.

## src/react.ts

- Module header: `react` is an optional peer; this entry is the only one that imports it.
- `UseReelOptions.pool`: a page with more reels than decoders to spare wants one pool over all of them, so components mount and unmount without opening anything, and the pool arms whichever reels the visitor is near.
- `UseReelOptions.reels`: supplies `pool`, which is why the two are not passed together.
- `useReel`, pooled branch of the effect: the decoder comes and goes under us, so the handle is read from the pool on every lifecycle event rather than held across the effect.
- `useReel`, effect dependencies: options that change the decoder re-open it; the frame consumer does not. [Hence the partial list and the `eslint-disable-line`.]
- `useReel`, `setProgress`: pooled progress is remembered while the reel holds no decoder, so it re-arms on the frame the scroll left it at.

## src/vue.ts

- Module header: `vue` is an optional peer; this entry is the only one that imports it.
- `UseReelOptions.pool`, `UseReelOptions.reels`: as in `src/react.ts`.
- `useReel`, `pooled`: set while a pool owns the decoder: `reel` is then read, never disposed.
- `useReel`, pooled branch of `open`: the decoder comes and goes under us, so the handle is read from the pool on every lifecycle event rather than held across the mount.
- `useReel`, `watch`: options that change the decoder re-open it, and so does the canvas arriving (a ref inside a `v-if`). Post-flush, so the DOM holds the canvas by then.
- `useReel`, `setProgress`: pooled progress is remembered while the reel holds no decoder, so it re-arms on the frame the scroll left it at.
- `ScrubReel`, prop `reelId`: named apart from the DOM `id`, which still falls through.
- `ScrubReel`, props: only `url` declares a default. Vue's declared defaults are a mapped type over the props that have one, and its keys print in the order TypeScript created their literal types, which follows the order the declaration build reaches the modules, and that varies. With eight defaulted props, `dist/vue.d.ts` came out in a different order from build to build, and library-docs' `sync:check` saw a change where there was none. A prop that needs no default declares none.

## src/svelte.ts

- Module header: nothing here imports svelte; the action is a plain function, and Svelte 5 attachments can wrap it the same way.
- `ScrubReelParams.pool`, `ScrubReelParams.reels`: as in `src/react.ts` ("nodes come and go without opening anything").
- `scrubReel`, `pooled`: set while a pool owns the decoder: `reel` is then read, never disposed.
- `scrubReel`, pooled branch of `open`: the decoder comes and goes under us, so the handle is read from the pool on every lifecycle event rather than held across the mount.
- `scrubReel`, `update`: pooled progress is remembered while the reel holds no decoder, so it re-arms on the frame the scroll left it at.

## src/vite.ts

- `RangePluginOptions.throttleHeader`: set through `fetchInit.headers`, which crosses the worker boundary. [A custom `fetch` function would not.]
- `rangeMiddleware`, `file`: the full URL path under each dir, the way a `public/` directory maps; `prefix` only decides which requests this middleware answers.
- `rangeMiddleware`, paced piping (`perTick`, `maybeResume`): one budget of bytes per 50 ms tick. Resume only when BOTH the socket has drained and the throttle window is open. A bare drain listener would sail straight through the pause.
- `rangeMiddleware`, throttling in general: there to watch the progressive boot and the scrub-ahead catch-up actually happen.
- `handoffSource`: `dist/handoff.js` sits next to this module in a build, or one level up from `src/` in development. [Hence the two candidates.]

## src/testing.ts

- Module header: nothing at runtime references this module.
- `rangeServer`: `SourceCache.open` drives its own fetches, which is the only path that can seek (`openWith` deliberately cannot), so exercising the seek means standing up a real fetch double rather than pushing bytes in. Holding every response lets a test watch the two-island state that exists between a seek landing and the gap behind it being filled.
- `rangeServer`, `abort`: what fetch does with a signal: the body errors and the connection goes.
- `FakeVideoDecoder`: models the three behaviors a real decoder exhibits and the decoder has to survive: instant output (`auto`), output held in the pipeline until a flush (`hold`), and output on explicit delivery with a visible queue (`queue`, for backlog and reset semantics). [`hold` is the stall docs/upstream.md catalogs as A9.]
- `fakeReel`: each sample is filled with its own index, so a test can check what landed where.
- `FakeReelSpec.frameLen`: the removed doc added "Keys can be made larger to taste". [`fakeReel` gives every sample the same `frameLen` and has no option for larger keys, so the sentence was dropped rather than kept.]

## src/encoder/codecs.ts

- `CODEC_ARGS.h264`, `CODEC_ARGS.h265`: no `-level:v`. x264 and x265 pick the lowest level the rung fits (4.0 for 1920×1080 at 30 fps, 4.2 for x264 at 1344×1632), and the codec string, read from the avcC or hvcC box, declares it. [activeframe forced 5.1 (docs/upstream.md C5). A decoder capped at 4.1 refuses a config that declares 5.1, even at 1080p, while `CODEC_PROBES` asks about 4.0 and passes, so such a reel was picked and then failed with `E5`.]
- `CODEC_ARGS.av1` (the `-svtav1-params` string): `fast-decode` bounds decoder-side cost, `scd=0` keeps the GOP strict (ffmpeg's `-g` maps to keyint), `tune=0` is subjective quality. [`pred-struct=1` is in `docs/upstream.md` C4. `enable-overlays=0` had no comment.]

## src/encoder/ffmpeg.ts

- `optionalPackage`: the specifier is a variable (`import(name)`) on purpose. A variable specifier keeps TypeScript from wanting the package's types and the bundler from resolving a package that need not be installed. [So do not inline `'ffmpeg-static'` / `'ffprobe-static'` as literals.]

## src/encoder/mux.ts

- `mp4ToReel` (module header): it is pure (no ffmpeg, no fs) so the container step is testable on a committed fixture without an encoder on the machine. [The fixture is `test/fixtures/tiny-h264.mp4`. `muxReel` is the half that needs ffmpeg.]
- `mp4ToReel`, `description`: the first 8 bytes of the configuration box as mp4box writes it are the MP4 box header (4 size + 4 type); the decoder wants only the payload. [Hence `new Uint8Array(stream.buffer, 8)`.]
- `RegionOfInterest`, `roiFilters`: fractions, written as `iw*` and `ih*` expressions, so one region fits every rung at its own size. A stacked frame gets each region twice, halved, on the color and on the matte. AV1 gets none: SVT-AV1 4.2 under ffmpeg 9.0.2 wrote the same bytes with `addroi` as without, on a 640×360 noise clip at `qoffset=-1` over half the frame, where x264 grew 5.6× and x265 3.6×. x264 applies a region through adaptive quantization, which `-tune fastdecode` leaves on.
- `stackedAlphaFilter`: each branch's scale is also its conversion to yuv420p, so the pinned range governs it: the color keeps its values, and the matte, which `alphaextract` hands over as full-range gray, is fitted to the stream's range. [Hence `in_range=pc` on the matte branch whatever the reel's range, and `format=yuv420p` after the scale, never ahead of it.]

## src/encoder/encode.ts

- `encodeLadder`, reversed sources: rendered to a near-lossless intermediate once, so every rung encodes from the same frames. The scale in that filter (`reverse,scale=…`), at the source's own size, is where the pinned range takes hold of the conversion. [It resizes nothing and is not a leftover.]
- `encodeLadder`, order of work: posters first: they are tiny and the client needs them before any reel lands. Then width-major, codec, then reel: the widest h264 set lands first, so development can start against real reels while the rest of the ladder grinds on.
- `encodeLadder`, `probeTarget`: a dry run has no intermediate to probe; the source has the same frame count.
- `encodeLadder`, the portrait rung: a centered full-height crop rendered once to a near-lossless intermediate, so the mux step encodes it exactly as it does any master, since its scale pass finds the frame already at width.
- `portraitRegions`: the crop keeps `min(1, (H / W) × (pw / ph))` of the source's width, centered, so a region's x and width move into the crop's own fractions, clipped to it, and its y and height do not change. The source's size is probed for it, once per reel, and only when there are regions.

## src/encoder/posters.ts

- module header: poster pairs are the first frame (the stand-in while a reel downloads, entered from its start) and the last (entered from its end, scrolling up). One pair per rung shape, so a phone never decodes a master-width JPEG.
- `portraitFilter`: the centered full-height crop a portrait rung is cut with; posters use the same one. Given a `range`, the scale pins it, as an intermediate's must. [`renderPosters` passes no range; only the portrait intermediate in `encodeLadder` does.]
- `posterArgs`: the last frame is selected by index (`select='eq(n\,lastFrame)'`), so it is the same frame the reel's last index decodes.

## src/encoder/manifest.ts

- `cachebust`: the result is a file's URL as the client should ask for it: its name plus a short content hash, which is what lets a host mark the files immutable for a year. The hash rides in the QUERY, not the file name, so names on disk stay canonical and a re-encode overwrites its file instead of leaving a second copy behind.

## src/encoder/check.ts

- `checkRange`: two GETs, since HEAD lies about ranges on many servers. [`docs/hosting.md` says the same of `curl -I`.]
- `probe`: headers are all that matters; do not read megabytes. [Why the response body is cancelled unread.]
- `checkRange`, `reask`: a third GET, only when the suffix answer is a `206` with a size and the wrong span. It asks what the player asks next (`ReelSource.#askAgain`), so the verdict can say whether that host still loads in pieces.

## Since the comments were cut

Reasoning for code written after that, which never had a comment.

- `ReelHeader` (`src/container.ts`): its field names are the container's own, shared with activeframe's `.af`, and cannot change. [Cut from the public doc as a rule for maintainers.]
- `FromWorker`'s `log` and the worker's logger (`src/worker.ts`): everything the worker logs, its decoders included, is posted to the session, whose `logger` decides. The code travels as it is, and the values as text, because an `Error` does not survive every structured clone with its message intact. A logger that printed in the worker would ignore `logger: null` and could not reach a custom logger at all.
- `SourceCache.#failed`: a download that dies after the header was published leaves the reel `ready` with fewer bytes than it needs and nothing else to say so, hence the warning. An abort is not reported: eviction and a caller's own signal both look like that.

- `invokedAs` (`src/encoder/cli.ts`): compares real paths, because npm links a package's bin as a symlink and `process.argv[1]` is then the link while `import.meta.url` is the file. Compared as written, the installed command ran nothing and exited 0. pnpm's shim names the real file, which is why it went unnoticed.
- The whole-file warning (`ReelSource.#run`, `SourceCache.#fellBack`): the fallback is correct behavior, so it is a warning and never an error, and it names the reason because the fix differs with it (a plugin in Vite, CORS on a bucket, compression on a CDN). One per origin: a page of ten reels on one bad host has one problem. A body that finishes before the tail answers is not reported, because nothing was waited for; the cost of that silence is that a browser answering the tail from its own cache after the body lands (Chrome does, on a host that misparses the suffix form) looks the same and is not caught here. `scrubreel check` catches it.
- `Scrubreel`'s `ready` failure is logged as well as rejected: the README says nothing has to await `ready`, so a rejection alone is seen by nobody, and the page shows an empty box.
