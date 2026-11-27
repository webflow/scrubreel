# Messages

Every warning the library logs and every error it throws starts with a code.
A console line reads `[scrubreel] W3 <values> https://skyline.webflow.io/scrubreel/messages#w3`.
A thrown error's message reads `scrubreel E5 <values> https://skyline.webflow.io/scrubreel/messages#e5`.
The values locate the problem: a URL, a status, a selector. A custom `logger`
gets the code first, then the values. An error is a `ReelError`, whose `code`
and `values` hold the same code and values as text, also when it comes from
the decode worker: test `error.code === 'E5'` rather than read the message.

A code keeps its meaning across releases. A retired code is not reused.

## Warnings

Logged through the session's `logger`, or the `Scrubreel`'s own. None of them
stops a reel that can still play.

### W1

`W1 <reason>`. The decode worker is unavailable, so the session decodes on the
main thread. The reason is `R10`, `R11`, or the error the `Worker` constructor
threw. Serve `worker.js` beside the library, or pass `configure({ worker })` as
README "The worker and your bundler" shows. CSP must allow `worker-src 'self'`.
Under `mode: 'worker'` the session rejects with `E34` instead.

### W2

`W2 <reason>`. The decode worker died after it started. The session decodes on
the main thread from then on: open reels re-bind by themselves and download
their bytes again. The reason is the worker's own error message, `R12` or
`R13`. Look for an exception in `worker.js` in the browser's devtools.

### W3

`W3 <url> <reason>`. The reel downloads whole before its first frame, because
the host did not answer the header's suffix Range request usably. It still
plays once the file has landed. The reason (`R1` to `R9`) says what the host got
wrong. Run `npx scrubreel check <url>`, and see `docs/hosting.md` for what the
host has to change. Logged once per host.

### W4

`W4 <url> <reason>`. As `W3`, for a download adopted from a parse-time handoff.
A handoff has to ask for the session's `tailBytes` (default 65536). If it does,
the host is the reason, as in `W3`.

### W5

`W5 <url> <error>`. The download stopped after the header arrived. The reel
keeps what has landed, and frames past it do not show. A dropped connection is
the usual cause. Reload to retry.

### W6

`W6 <url> <error>`. The reel could not open, and its state is `'failed'`. The
error says why: often `E5`, `E27` or `E1`. Keep the poster up.

### W7

`W7 <url> <error>`. The `VideoDecoder` rejected a chunk, and the decoder starts
again from the next keyframe. If it repeats, the file is damaged: encode it
again.

### W8

`W8 <selector>`. The page's `wrapper` selector matched no elements, so no reel
has a box to draw in. Fix the selector, or give each reel its own `wrapper`.

### W9

`W9 <selector> <id>`. A reel's own `wrapper` selector matched no elements, so
the reel keeps the box the page's `wrapper` gives it.

### W10

`W10 <selector> <id>`. A reel's own `wrapper` selector matched no elements, and
the page gives it no box either, so the reel draws nowhere.

### W11

`W11 <selector> <id>`. A reel's `section` selector matched no elements, so
nothing says where the reel is on the page. It measures from its box, or reads
0 without one.

### W12

`W12 <ids> <budget>`. More reels than `maxActive` have neither a box nor a
`section`. Each of them measures 0, so only `<budget>` of them will ever open.
Give each one a `section`.

### W13

`W13 <error>`, logged as an error. A reel could not be picked from the
manifest, so it will not open, and `ready` rejects with the same error (often
`E17` or `E19`). Its poster stays.

### W14

`W14 <url> <error>`, logged as an error. The `VideoDecoder` reported an error.
The decoder opens again on the next request, up to three times in a row
(`E6`).

### W15

`W15 <url> <error>`. A `ReelPool` could not download a reel ahead of time. It
tries again after 2 s, then after twice as long each time, up to a minute, and
downloads the reels behind it meanwhile. The reel still opens when it is
approached, so a file that is missing or refused fails there too (`W6`).
Check the URL and, for another origin, its CORS. Logged once per URL.

### W16

`W16 <id> <url> <codec>`. The decoder refused the picked rung's own
configuration (`E5`), although the codec probe said this browser decodes
`<codec>`. The usual cause is a level or a size past what the decoder
supports. `Scrubreel` and `<scrub-reel>` pick the reel again without that
codec. If no rung is left, the reel does not open and its poster stays.

### W17

`W17 <url> <reason>`. The host answered the header's suffix Range request with
another span, so the header was asked for again from the explicit offset that
the answer's size gives. The reel still loads progressively, at one more
request per reel. The reason is `R9`, with the span the host sent. `vite dev`
and `vite preview` do this without `scrubreelRangePlugin()`. Logged once per
host.

### W18

`W18 <url> <error>`. `keepFrames` is set, but this browser could not copy a
decoded frame, so the reel keeps none and decodes every backward step. A copy
needs `OffscreenCanvas` with a 2D context, and a `VideoFrame` made from it.

## Info

Logged only to a `logger` that has `info`.

### I1

`I1 <handoff url> <expected url>`. A parse-time handoff was discarded, because
its URL is not the URL that was opened. The two must match byte for byte, query
string included (`docs/handoff.md`).

### I2

`I2 <url>`. A parse-time handoff was adopted as the download of `<url>`.

## Errors

Thrown, or carried by a rejected promise.

### E1

`E1 [<url>]`. The file's trailer is corrupt: its last four bytes do not point
at a header inside the file. The file is cut short or is not a `.reel`. Check it
with `scrubreel inspect`.

### E2

`E2 <index>`. `sampleView` was asked for a frame the header does not have. A
`RangeError`.

### E3

`E3`. `configure()` ran after the default session was used. Call it first, or
call `shutdown()` before it.

### E4

`E4`. The session is disposed. `open`, `prefetch`, `mountBytes` and
`adoptHandoff` fail after `dispose()`.

### E5

`E5 <codec>`. No decoder configuration for the reel's codec is supported here.
The reel fails and its poster stays. Open a rung this browser decodes, as
`pickReel` does, or encode an h264 rung. `Scrubreel` and `<scrub-reel>` pick
again without that codec (`W16`). After `openReel`, the `ReelError` names the
codec in `values[0]`.

### E6

`E6 <url>`. The browser closed the decoder three times in a row, as iOS does to
idle decoders, so the reel fails.

### E7

`E7`. A decoder was configured before its header was read. This is a library
bug: report it.

### E8

`E8 [<url>]`. The decoder failed without an error of its own.

### E9

`E9 <url>`. The reel was disposed before it was ready or had shown a frame.
`ready` and `firstFrame` reject with it.

### E10

`E10 <name> <url>`. `frameOf` was given a marker name the reel's header does
not have. Before `ready`, every name is unknown.

### E11

`E11 <floor>`. `arrivalTimes` needs `floor` to be a positive speed.

### E12

`E12 <id>`. Two reels given to `Scrubreel` have the same id.

### E13

`E13 <id>`. A reel has no `url`, so `Scrubreel` needs a `manifest` to pick it
from.

### E14

`E14 <boxes> <reels>`. The page's `wrapper` resolved to a number of boxes other
than the number of reels. Give each reel its own `wrapper`, or use a selector
that matches one box per reel, in the reels' order.

### E15

`E15 <ids>`. The call needs a reel id, because this holds several reels.

### E16

`E16 <id>`. No reel with that id is here.

### E17

`E17 <status> <url>`. The manifest request failed with that HTTP status.

### E18

`E18`. The canvas cannot give a 2D context.

### E19

`E19 <id> [<manifest url>]`. The manifest has no reel with that id.

### E20

`E20 <releaseReach> <armReach>`. `releaseReach` must exceed `armReach`.

### E21

`E21 <evictMargin> <room>`. `evictMargin` must be under the room between the
bands, `releaseReach - armReach`, or a reel entering the arm band can never
evict one leaving it.

### E22

`E22 <id>`. The pool already has a reel with that id.

### E23

`E23 <id>`. The pool has no reel with that id.

### E24

`E24`. The canvas cannot give a WebGL context.

### E25

`E25 <log>`. A WebGL shader did not compile. The log is the driver's.

### E26

`E26 <log>`. The WebGL program did not link. The log is the driver's.

### E27

`E27 <status> <url>`. The reel's request failed with that HTTP status.

### E28

`E28 <url>`. The body is longer than the file size the header's Range answer
gave. The bytes behind the URL changed, or the host serves different bytes per
request. Publish new bytes under a new URL.

### E29

`E29 <url>`. The download stopped making progress with bytes still missing.

### E30

`E30 <url> <have>/<size>`. The body ended early, and the host refused a Range
request to finish it.

### E31

`E31 <url>`. The download stopped because its bytes were evicted (`evict()`,
or `dispose({ evictCache: true })`). An `AbortError`.

### E32

`E32`. A parse-time handoff's body was read or locked before the session
adopted it.

### E33

`E33`. `<scrub-reel>` found no rung this browser decodes. Its `reel-error`
event carries it.

### E34

`E34 <reason>`. The decode worker is unavailable or gone: a `WorkerLostError`,
which is a `ReelError` too.
The reason is `E4`, one of `R10` to `R13`, or the worker's own error.

## Reasons

The values that `W1`, `W2`, `W3`, `W4`, `W17` and `E34` carry.

### R1

The suffix Range request was answered `206`, but not with the end of the file.

### R2

The suffix Range request failed outright: status 0, a network or CORS failure.

### R3

`R3 <status>`. The suffix Range request was answered with that status, not
`206`: the host ignores Range.

### R4

The header could not be read from the end of the file, even after a second
Range request for the rest of it.

### R5

The Range request failed. A cross-origin host has to allow the `range` request
header.

### R6

`R6 <content-length> <size>`. The body's Content-Length is not the file's size,
as when a host compresses the file. A body on the page's own origin is asked
for with `Range: bytes=0-`, which the browser asks for uncompressed. So here
the host is on another origin, or it compresses a ranged answer too. Serve
`.reel` files uncompressed.

### R7

`R7 <content-range>`. The Range answer's Content-Range gives no total size.

### R8

The Range answer has no Content-Range the page can read. A cross-origin host
has to expose it (`Access-Control-Expose-Headers: content-range`).

### R9

`R9 <bytes> <content-range>`. The request for the last `<bytes>` bytes was
answered with another span, not the end of the file. The header is asked for
again from the offset the answer's size gives (`W17`). A `W3` or `W4` carries
`R9` only when that second ask fails too.

### R10

This browser has no `Worker`, or no WebCodecs.

### R11

The worker sent no hello within `helloTimeoutMs`.

### R12

The worker raised an error event with no message.

### R13

A message from the worker could not be read.
