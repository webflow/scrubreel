# Divergences from activeframe

scrubreel's decoder (`src/decoder.ts`, with `src/source.ts` and
`src/container.ts` / `src/format.ts`) is a TypeScript rewrite of
[activetheory/activeframe](https://github.com/activetheory/activeframe)
(MIT, `docs/ActiveFrame.js` @ `main`, read 2026-08-18). The container format
and the core decode strategy are theirs and unchanged: a `.reel` and an `.af`
are the same bytes, and a file interoperates in both directions.

The encoder (`src/encoder/mux.ts`) carries upstream's `af.js` ffmpeg
arguments and mp4box sample extraction.

This file exists so the genuinely-upstreamable fixes can be lifted back out
as a PR. Section letters are stable; the site this was extracted from refers
to them by letter.

---

## A. Correctness bugs, worth upstreaming as-is

**A1. `destroy()` throws unconditionally.** It calls `this.stop()`, which is not defined
anywhere on the class. Any consumer that tears down an instance gets a `TypeError`.

**A2. The buffer cache never serves anyone.** `init()` runs
`cacheActiveFrameList.set(this.file, this.loadBinary(this.file))` unconditionally, so the
entry is overwritten with a fresh fetch every time rather than being read first. Two
instances of the same URL both download it in full; the map only ever holds the most recent
promise. Fix is check-then-set.

**A3. `destroy()` nulls the backing buffer while views into it are still live.**
`this.data = null` runs while every `frame.data` is a `Uint8Array` view onto that
`ArrayBuffer`. Combined with the `cacheActiveFrameList.delete()` on the same line, a
surviving instance sharing that URL is left referencing an evicted entry.

**A4. `_pendingFrame` is never cleared, so a dropped decode wedges that index forever.**
`setFrame()` early-returns when `desideredFrame === this._pendingFrame`. If the
corresponding output is dropped (superseded seek, decoder error, `reset()` mid-flight)
nothing ever clears it, and that frame index can never be requested again. We clear it on
delivery and on decoder error.

**A5. A failed decoder probe hangs the consumer.** `initDecoder()` throws
`new Error('Decoder not supported')` from inside an un-awaited `init()`. The result is an
unhandled rejection, and `this.loading` neither resolves nor rejects, so callers wait forever
instead of falling back. We reject the readiness promise.

**A6. `outputFrame` can leak a `VideoFrame`.** `await this.process(frame)` precedes
`frame.close()` with no `try`/`finally`, so a throwing consumer callback leaks the frame.
Leaked frames pin decoder buffers and stall playback within a few frames.

**A7. `setFrame()` does not guard a torn-down decoder,** so a call after `destroy()`
dereferences null.

**A8. Global side effects.** The module assigns `window.ActiveFrame` (no module export) and
monkey-patches `Promise.create` onto the global `Promise`. Both make it awkward to consume
from a bundler and mutate globals the host page owns.

**A9. A seek can stall forever, because nothing ever flushes the decoder.** This is the
most serious one, and it is invisible until you look for it.

A `VideoDecoder` is under no obligation to emit a frame just because it accepted the chunk
because implementations run a pipeline and output on a delay. During playback that is harmless:
the chunks that follow push the earlier ones out. For frame-accurate scrubbing it is fatal.
A seek that lands exactly on a keyframe feeds **exactly one chunk**, `decodeQueueSize`
drains to zero, and the frame is simply never delivered. Upstream calls `flush()` nowhere,
so that request is lost and the canvas keeps showing whatever it had.

With a GOP of 10 that is every tenth frame, and it is worst precisely where it is most
visible: the last request before the visitor stops scrolling is the one that decides what
they are left looking at. It also hides well, because any _subsequent_ scrub delivers the
stalled frame as a side effect of feeding more chunks, so it reads as "the scrub lags one
step behind" rather than as a stall.

The fix is not simply "call `flush()` after feeding". The spec requires the first chunk
after a flush to be a **keyframe**, so flushing eagerly throws away the stream position
that B1 depends on, and any in-flight delta continuation then throws `DataError`. We
instead arm a short deferred drain (50 ms) after each feed and flush only if the decoder
has genuinely gone idle with a request still outstanding. While a scrub is in motion the
next request arrives first and delivers the frame for free. `#fed` is cleared _before_
awaiting the flush, so a request arriving mid-flush takes the keyframe path rather than
throwing.

Anyone adopting B1 upstream needs A9 with it: they are the same trade, seen from the two
ends of the pipeline.

---

## B. Behavioral improvements, probably worth upstreaming, but a judgement call

**B1. Forward seeks should never reset the decoder.** Upstream resets and reconfigures
whenever `decodeQueueSize > 0` and the seek is not exactly `current + 1`. During fast
forward scrubbing, the common case, this discards in-flight work and re-decodes a whole
GOP on every step. A decoder can always be fed onward, and a keyframe re-syncs it
mid-stream, so a forward seek only ever needs the samples between where it is and where
it is going. We reset only for backward seeks or when the backlog exceeds a cap.

**B2. Track the last sample _fed_, not the last frame _displayed_.** Upstream's `isSequential`
check compares against `this.frame`, which is only assigned when a frame is successfully
delivered. While decodes are in flight those two diverge, so during a burst every request
looks like a fresh seek and takes the slow path. Tracking the decoder's actual stream
position makes the fast path fire when it should.

**B3. Color range should come from the manifest.** `initDecoder()` hard-codes
`fullRange: false`. That is right for upstream's own encoder (which always writes limited
range) but silently crushes blacks and whites for any full-range source. We read
`manifest.fullRange` and default to `false` for backward compatibility. Ideally the encoder
records the source range too.

**B4. Download progress.** There is no way to observe loading, which makes a real progress
UI impossible, which matters because the whole file must land before frame 0 (no range requests
yet). We stream the body and report bytes, into one buffer sized from `content-length`,
written in place (grown only if the body overruns the header), rather than a chunk list and
a second full-size copy.

**B5. Backward seeks should resync, not reset: measured, and now the default.** Upstream
resets and reconfigures whenever the queue is non-empty; B1 fixed that for forward seeks,
but during a sustained _backward_ scrub the queue is rarely empty, so every rendered frame
risks a `reset()` + `configure()`, which on hardware decoders is a media-service round trip, not a
call. We carry both rules behind `ReelOptions.backwardSeek` (`'reset'`, upstream's,
and `'resync'`: feed the key..target range on top of the queue. A keyframe re-syncs the
stream wherever it is, and the superseded outputs are dropped by the pending-index check
(those asked for since the frame on show are delivered since, B6),
resetting only past `MAX_QUEUE`), switchable live, with `diagnostics.stats` counting
configures, decodes fed and outputs dropped.

Measured 2026-08-28 (M3 Pro hardware decoders, production build, real scroll engine,
260-loop-vh backward sweeps, every run landing frame-exact):

| codec | sweep        | reset: reconfigures   | resync: reconfigures | displayed/s reset → resync |
| ----- | ------------ | --------------------- | -------------------- | -------------------------- |
| av1   | 5s / 2s      | 0 / 0                 | 0 / 0                | tie (24–74)                |
| av1   | 1.2s (fling) | 4 (solar) / 12 (rail) | 0 / 0                | 105.8→105.0 / 96.7→97.5    |
| h265  | 1.2s (fling) | 1 / 1                 | 0 / 0                | 115.8→116.7 / 110→110.8    |
| h264  | 1.2s (fling) | 1 / 2                 | 0 / 0                | 118.3→115.8 / 105→110.8    |

At scrub speeds the modes tie (the decoder drains between distinct frame requests). At
fling speed `resync` delivers the same frame rate with **zero** mid-scrub reconfigures,
and it never mis-landed or threw. `'resync'` ships as the default; the caveat is that
every datapoint above is one machine's hardware decoders. Software decoders (where the
queue survives longer, multiplying `reset`'s reconfigures) should only widen the gap, but
were not measured. This is the upstreamable change, together with A9.

**B6. A frame that lands late is still shown, and a decoder that is behind is paced.**
Upstream delivers an output only if it answers the latest request, and so did we. That
holds while the decoder answers before the next request comes. One that answers later
(Android's MediaCodec holds a few frames; a phone decoding a wide rung in software is
slower than the frame rate) has every output overtaken by the next request, and a reel
asked for a frame every 33 ms, as a page playing it by its own clock asks, showed nothing
while the requests kept coming. A9's drain made it worse: armed once by a burst of feeds
rather than by the last of them, it flushed a decoder whose queue had drained but whose
frames were still on their way every 50 ms or so, and each flush sent the next request
back to its keyframe. Three changes, together:

- `#onFrame` delivers a frame asked for by an earlier request than the pending one but a
  later one than the frame on show, as it lands. Ordered by request, not by frame index, so
  a reel played round its loop (134, then 0) keeps showing, and a frame asked for before the
  one on show never is. Frames a GOP walk passes through were never asked for and are still
  dropped.
- A forward request fills the decoder's queue only up to `PACE` chunks and feeds on as it
  drains (`dequeue`). A decoder that is behind then skips to the next keyframe as soon as
  the target is in a later GOP, without a reset, rather than decode the rest of a GOP it can
  no longer show in time. Forward requests still never reset (B1).
- The drain is re-armed by every feed, so it flushes only once the decoder has gone unfed
  for 50 ms, as A9 meant, and never while a target is still waiting to be fed.

Measured 2026-11-25 in headless Chrome on an M-series Mac: a page playing a 2736×1560 H.264
reel (GOP 30) round its loop by its own clock at 30 fps for 11 s, as an Android phone
(`prefer-software`), with the worker's `VideoDecoder` wrapped to model a slower one. Frames
shown, and chunks decoded, before → after:

| decoder model                        | frames shown      | chunks decoded |
| ------------------------------------ | ----------------- | -------------- |
| 50 fps, frames out 100 ms late       | 1 → 325, 3 behind | 498 → 359      |
| 50 fps, a frame out 3 chunks later   | 6 → 326, 3 behind | 588 → 330      |
| 22 fps, slower than the reel         | 1 → 228, 20.9 a s | → 232          |
| the Mac's own software decoder       | 325 → 329         | 356 → 330      |
| the Mac's hardware decoder (desktop) | 328 → 329         | 377 → 330      |

The 22 fps decoder now lags 3 frames after each keyframe and 12 before the next, then skips
the rest of that GOP; at 14 fps, 9 and 25. The "before" decodes of the last two rows are
the drain's flushes: a walk back from the keyframe each time. A phone (an Honor X6c, in
Chrome) showed the first two rows' symptom: its picture held a third to half a second, then
jumped ahead.

**B7. A backward step onto a frame the decoder has already made (opt-in, 2026-11-27).**
Upstream decodes from the keyframe for every backward step and drops the frames the walk
passes through, so stepping back through one GOP decodes it over and over.
`ReelOptions.keepFrames` keeps a copy of the last frames of each walk, the target among
them: each drawn into an `OffscreenCanvas` and made a `VideoFrame` again, because the
decoder's own frame pins one of its few output buffers. A step onto a kept frame decodes
nothing. A request for a frame already fed and not yet output waits for it rather than
feeding the walk again, which `'resync'` would. Off by default: each copy costs width ×
height × 4 bytes, and it was measured only in Chromium (dav1d AV1, worker and main): three
steps back through a walk decoded nothing, and a kept frame matched a fresh decode within 2
levels a channel. Upstreamable as an option; the default needs phone measurements first.

---

## C. Encoder (`src/encoder/mux.ts`)

**C1. `ffmpeg-static` is a hard `require`.** We resolve `FFMPEG_PATH`, then `ffmpeg-static`,
then `ffmpeg` on `PATH`, to avoid pulling an ~80 MB binary onto a machine that already has
one. Upstreamable as a soft dependency.

**C2. Applied:** sample accumulation was quadratic:
`databuf = Buffer.concat([databuf, chunkData])` reallocated the entire buffer once per
frame. Fine for the 185-frame sample, gigabytes of memcpy for a 300-frame 1800w master.
Samples are now collected into an array and concatenated once at the end.

**C3. Applied:** the manifest recorded `gop` as a string, because it came straight from
`process.argv` without coercion. Now `Number(gop)`.

**C4. AV1 (2026-08-28).** A third codec arm, `type === 'av1'`, via SVT-AV1. The container
needs nothing new, since upstream's own extractor already read `av1C`, but three things do:
the generic x26x flags are invalid for `libsvtav1` (its `-preset` is 0..13, its `-tune` an
enum), so each codec now carries its own argument list; the low-delay prediction structure
(`pred-struct=1`) is the AV1 spelling of `-bf 0`, guaranteeing one decoded frame per mp4
sample with no hidden alt-refs; and on the _decode_ side the WebCodecs AV1 registration
takes **no `description`**, so the reader must omit the recorded av1C box for `av01.*`
codec strings (`decoderConfigCandidates`). SVT's CRF scale is also not x264's:
the ladder encoder applies `AV1_CRF_OFFSET` (default +14, calibrated by SSIM against
the shipping rungs on both content extremes) so the byte bake-off can never pick a
worse-looking file. Serving is gated on hardware decode (`support.ts`:
`mediaCapabilities.decodingInfo(...).powerEfficient`, and never on Android, which runs
prefer-software). A `VideoDecoder` happily answers "supported" from dav1d, and software
AV1 at scrub cadence is the exact trade this pipeline exists to avoid. Measured on this
library: AV1 wins most rungs by 10–28% (solar-1800: 8.5 → 6.15 MB) and correctly loses a
few (hero-1800 stays h265).

**C5. The level is the encoder's (2026-11-27).** Upstream passes `-level:v 5.1` to x264 and
x265, so every reel declares level 5.1 (`avc1.42c033`, `hvc1.1.6.L153`) whatever its size. A
decoder capped at level 4.1, common on phones, refuses that config even for a 1080p reel.
Without the flag each encoder picks the lowest level the stream fits: 4.0 for 1920×1080 at
30 fps (`avc1.42c028`, `hvc1.1.6.L120`), and 4.2 for x264 at 1344×1632. The codec string,
read from the configuration box, follows. Upstreamable as-is.

---

## D. Ours, not upstream's problem

- TypeScript types throughout, split into `format.ts` (pure container/config helpers),
  `source.ts` (bytes), `decoder.ts` (the seek machine), all worker-safe.
- `dispose()` retains the downloaded buffer by default (`evictCache` opts out). Our hero
  decoder is torn down when scrolled past and rebuilt on the way back; that should cost a
  reconfigure, not a re-download.
- `AbortSignal` support on the fetch.
- `prefetch()` resolves once the bytes are fully resident and never leaks a rejection.

**D1. Progressive loading (2026-08-28).** The container keeps its manifest at the END, so a
plain download decodes nothing until the last byte. `ReelSource` removes the wait without
touching the container: a `Range: bytes=-65536` request fetches the manifest tail while the
body streams from byte 0 into a final-size buffer, and a watermark (`validBytes`) advances
as sample bytes land: `ready` resolves at manifest+decoder, `setFrame` clamps a request
past the watermark to the furthest decodable frame and re-issues it as bytes arrive
(`#deferred`). Falls back to exactly the old whole-file behavior on servers without
usable ranges, and _verifies_ range answers (some servers, vite's dev middleware among them, answer
the suffix form with the HEAD of the file; `responseTail`/`rangeFrom` reject any span that
does not start where it must). Measured at 600 KB/s: first hero frame and reveal at
**424 ms vs 3,817 ms** whole-file, and a scrub ahead of the download shows the furthest
loaded frame and walks up to the target as bytes land. Upstreamable in spirit; the
mechanics live above the class upstream ships.

**D2. Worker decode (2026-08-28).** `worker.ts` runs the same `ActiveFrame` class in a
DedicatedWorker: fetch, container parse, byte cache and every `VideoDecoder` off the main
thread; decoded frames return as _transferred_ `VideoFrame`s (ownership moves, nothing is
copied; the worker-side `close()` after transfer is a spec'd no-op). `session.ts` is the
doorway: same `AfHandle` surface either side, a hello handshake gates worker mode, and any
worker failure falls back to main-thread decode (the director releases and re-arms its
reels through `onDecodeWorkerFailure`). The adopted boot fetch is _pumped_ into the worker
as transferred chunks, so the download that started at HTML-parse time feeds the worker's
own source.

**D3. The parse-time boot handoff (2026-08-28).** An inline script in the page mirrors
the capability gates and `pickVariant`, and starts the hero's body + manifest-tail fetches
before the bundle is even requested, parking them on `window.__eclipseHero`. The boot
re-derives the pick from the real modules and adopts the handoff only when the two agree
(drift costs one wasted fetch, never a wrong frame); the global is claimed exactly once,
since its streams can only be read once, and unadoptable handoffs are cancelled.

**D4. Two host faults that no longer cost the progressive path (2026-11-27).** A body on the
page's own origin is asked for with `Range: bytes=0-`. A browser asks for a ranged answer
uncompressed, so a host that compresses plain answers (GitHub Pages, for octet-stream) no
longer makes Content-Length disagree with the tail's size. A suffix request answered with the
head of the file, which D1 rejects, is now asked again from the explicit offset its
Content-Range implies (`W17`), so sirv under `vite dev` and `vite preview` loads in pieces at
one more request per reel. Both are D1's mechanics, above the class upstream ships.

**D5. Errors carry their code (2026-11-27).** Every error the library raises is a
`ReelError` with the message code and values, rebuilt on the main thread when it comes from
the worker. `Scrubreel` and `<scrub-reel>` use it to pick again without a codec whose rung
the decoder refused (`E5`, `W16`).
