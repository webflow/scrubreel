# The encoder

```
scrubreel encode <id>=<source>[:reverse] [...] --out <dir> [options]
scrubreel manifest <dir>
scrubreel mux <input> <output.reel> [--width] [--codec] [--gop] [--crf] [--range] [--roi]
scrubreel inspect <file.reel> [--json] [--frames]
scrubreel check <url>
```

Needs `ffmpeg` and `ffprobe` (`FFMPEG_PATH`/`FFPROBE_PATH`, the optional
`ffmpeg-static`/`ffprobe-static` packages, or PATH) with `libx264`, and
`libx265` / `libsvtav1` for the h265 / av1 rungs. A codec whose encoder is
missing is skipped with a warning.

`encode` and `mux` also need the `mp4box` package, installed next to
scrubreel (`npm i -D mp4box`). Without it they stop before running ffmpeg and
say so. `manifest`, `inspect` and `check` run without it.

## The ladder

`encode` produces, per reel, one `.reel` per (width × codec), a poster of the
first frame and one of the last, and `manifest.json` with measured byte
counts. Nothing about the ladder is hard-coded in the client: add or drop a
rung and the picker follows.

```bash
scrubreel encode hero=master.mp4 footer=master.mp4:reverse \
  --out public/reels --width 1800 --width 1280 --width 960 --gop 10 --gop 8 --gop 6 --crf 26 --crf footer=28
```

- `:reverse` encodes the source played backwards, so a closing reel ends on
  exactly the opening reel's first frame: a loop seam that is a cut nobody
  can see.
- `--gop` is paired positionally with `--width`; the last value repeats.
  Narrow rungs are served to slower devices, so they get a shorter GOP.
- `--crf id=n` overrides the CRF for one reel; busy aerial footage compresses
  worse than clean CG.
- `--portrait 540x960` adds a portrait rung per codec: a **centered, full-height
  crop** at source resolution, scaled afterwards. A phone cover-fits a 16:9
  frame to a narrow strip and throws most of the decoded pixels away; a
  portrait cut with the same pixel count costs the same bytes and delivers
  about 1.8× the visible resolution. `--portrait-only` adds it to a ladder
  that already ships.
- `--range auto` (default) reads each master's `color_range` once (unflagged
  counts as limited) and pins it on every encode of that reel, intermediates
  included: the scale filter's `in_range`/`out_range`, the encoder's
  `-color_range` and the header's `fullRange` all say the same thing whichever
  ffmpeg runs, so a full-range master is not rendered with crushed blacks.
  `tv`/`pc` override what the master says. Nothing is read back from the
  encode: an unpinned scale squeezes a full-range source to limited range and
  drops its flag on ffmpeg 6.1 and passes both through from 7.1 on, so what
  came out used to depend on the version.
- `--marker [id:]name=start[-end]` names a frame or range: a stop a driver
  snaps to, a chapter, a cue point. A keyframe is forced at each start
  (`--no-align-keyframes` turns that off), so landing there is one decode; x264
  restarts its GOP cadence from a forced key. Markers land in every rung's
  header and in the manifest's reel entry.
- `--alpha` takes sources with an alpha channel (ProRes 4444, a PNG sequence,
  VP9 with alpha) and encodes each frame as the color image stacked over its
  matte, rendered as luma, so one ordinary opaque stream carries both; frames
  are twice the source height and the header says `alpha: 'stacked'`. Posters
  become PNGs. Intermediates (reverse, portrait) go through ProRes 4444 to
  keep the matte. Nothing on the page changes: the canvas sink reads `alpha`
  from the header and draws a stacked reel through WebGL.
- `--roi x,y,w,h,q` gives part of the frame more bits, or fewer, on every h264
  and h265 rung: a label, a face, type that has to stay sharp. `x`, `y`, `w`
  and `h` are fractions of the frame (0 to 1), so one region fits every
  width. `q` is the quantizer offset, from -1 (the most quality) to 1 (the
  least). It runs as ffmpeg's `addroi` filter after the scale; repeat the flag
  for more regions. The portrait rung gets each region where the centered crop
  puts it, and none that the crop leaves out. A stacked alpha frame gets it on
  the color and on the matte. SVT-AV1 ignores regions, so the av1 rungs are
  encoded without them, and the run says so.
- `--dry-run` prints every ffmpeg command line and encodes nothing, so diff it
  against another pipeline before trusting a migration.
- `--config reels.json` takes `encodeLadder`'s options as JSON, under their
  own names (`widths`, `gops`, `tmpDir`), not the flags', with
  `reels: [{ id, source, reverse, crf }]`; flags win.

The library form is `encodeLadder(options)` from `@webflow/scrubreel/encoder`; the
example app's `scripts/generate.mjs` uses it.

## GOP is the scrub-latency knob

A request scans back to the nearest keyframe and decodes forward, so a
_backward_ step costs up to GOP decodes. Forward stepping is nearly free
regardless of GOP, because the decoder is fed onward rather than reset.
Measured on a 185-frame 960×506 clip, Apple Silicon, hardware decode:

| GOP    | size       | backward step (med / max) | forward step (med) |
| ------ | ---------- | ------------------------- | ------------------ |
| 5      | 3.3 MB     | 1.3 ms / 4.7 ms           | 0.6 ms             |
| **10** | **2.5 MB** | **1.7 ms / 3.7 ms**       | **0.6 ms**         |
| 20     | 2.1 MB     | 2.7 ms / 5.0 ms           | 0.6 ms             |
| 40     | 1.9 MB     | 4.5 ms / 10.8 ms          | 0.5 ms             |

Backward cost scales roughly linearly with GOP; size gains flatten past 20. A
mid-tier Android on software H.264 runs 5–15× slower, which puts anything
above ~10 far over a frame budget on the devices that get the narrow rungs.
Re-measure on real hardware before raising these.

On the page, `keepFrames` takes the cost out of stepping back through a walk
the decoder has already made: it keeps that many of the walk's frames, and a
step onto one of them decodes nothing. It costs memory instead, width ×
height × 4 bytes a frame. The README has it.

## Pick by measured bytes, not by codec

Every codec is tuned for frame-accurate random access first: no B-frames,
one reference, a strict GOP (`-bf 0 -refs 1 -sc_threshold 0 -tune fastdecode`,
and `pred-struct=1` for SVT-AV1, the AV1 spelling of the same thing), which
strips out most of what a newer codec is better at. On one real library h265
won the clean CG reel by 30% and lost the detailed aerial by 27%; AV1 won most
rungs by 10–28% and correctly lost a few. Which codec wins depends on the
master, so the manifest records real byte counts and `pickVariant` downloads
the smallest file the device can decode. Do not add a "prefer h265" rule.

The flip side: a rung at least as large as the H.264 rung of its size is
never downloaded, since a browser that decodes H.265 or AV1 decodes H.264
too. `encode` and `manifest` warn about each one. When a codec loses at every
size, encode again without it (`--codecs h264,av1`); deploying it costs bytes
on the host and nothing else.

Each h264 and h265 rung declares the lowest level its size and frame rate
fit, as x264 and x265 pick it: 4.0 for 1920×1080 at 30 fps (`avc1.42c028`).
A decoder checks the level in the codec string, so a rung that declares more
than it needs is refused by a decoder that could play it. `scrubreel inspect`
shows the codec string.

SVT-AV1's CRF scale is not x264's: `--av1-crf-offset` (default +14) was
calibrated by SSIM so AV1 quality stays at or above the incumbent's on both
content extremes, and the byte bake-off can never pick a worse-looking file.
`probeReelSupport` serves AV1 only to hardware decoders. A `VideoDecoder`
answers "supported" from a software decoder too, and software AV1 at scrub
cadence is exactly the trade this pipeline exists to avoid.

## `manifest.json`

```jsonc
{
	"reels": [
		{
			"id": "hero",
			"poster": "hero-poster.jpg?v=1a2b3c4d",
			"posterEnd": "hero-poster-end.jpg?v=…",
			"width": 1800,
			"height": 1012,
			"posters": [{ "width": 1800, "height": 1012, "poster": "…", "posterEnd": "…" }, { "width": 960, … }],
			"variants": [
				{ "width": 1800, "height": 1012, "codec": "h265", "gop": 10, "file": "hero-1800-h265.reel?v=…", "bytes": 2190000 },
				…
			]
		}
	]
}
```

`scrubreel manifest <dir>` rebuilds it from what is on disk: reels discovered
from `<id>-poster.jpg`, rungs from `<id>-<W|WxH>-<codec>.reel`, every
measurement read from the files themselves (width, height, GOP and color
range from each reel's own header). `--no-cachebust` drops the `?v=` hashes.
Legacy `.af` files are read with a warning; rename them to `.reel`, since the bytes
are identical.

## The container

```
[ raw encoded samples ][ JSON header ][ uint32 LE header offset ]
```

Byte for byte activeframe's `.af`. The header carries `codec`, `fps`,
`totalFrames`, `width`, `height`, `gop`, `type`, a base64 decoder
`description` (avcC / hvcC; unused for AV1) and per frame `{ o, l, t, ty, i }`
(byte offset, length, presentation timestamp in microseconds, unique per
frame; the decoder identifies output by it), `key`/`delta`, index. This
encoder adds `fullRange`. `@webflow/scrubreel/format` reads and writes it;
`scrubreel inspect` prints it.
