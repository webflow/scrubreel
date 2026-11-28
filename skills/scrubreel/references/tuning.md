# Tuning a reel

scrubreel leaves little to taste. What it does leave is here, with what each setting trades; which way the docs sites lean, and why, is in [`taste.md`](taste.md). Change one thing at a time and look at the result on a slow phone as well as a laptop.

## How far the reel scrolls

The section's height, less one screen, is the distance over which the reel plays. A sticky stage 100svh tall in a 300svh section plays the reel over two screens of scrolling.

- Too short and frames are skipped: a request is for one frame, and the frames between two requests are never shown, so a fast scroll over a short section shows a handful of frames. Longer reels want longer sections.
- Too long and the page feels stuck.
- The docs sites give a reel 190svh, and about 65svh more for each second it plays, so every reel moves at one pace ([`taste.md`](taste.md), rule 1). Start there.

`sectionProgress` is 0 when the section's top reaches the top of the viewport and 1 when its bottom reaches the bottom. A section no taller than the screen has no travel: it reads 0, then 1. With a pin (GSAP), make the trigger the pin's whole travel.

## Smoothing

`bindScroll` and `scrollTriggerVars` ease the picture toward the scroll position instead of jumping to it, so a fast scroll reads as motion.

- `smooth` is the seconds it takes to catch up. Default `0.35`.
- `smooth: false` drives raw, one request per scroll event. Use it when another smoother (Lenis, a scroll library's own easing) already eases the scroll.
- Under `prefers-reduced-motion: reduce` the default becomes raw by itself, from the next request after the visitor changes it. A `smooth` you set is kept.
- With GSAP, the trigger's `scrub` does not ease the reel: a numeric `scrub` delays only an animation attached to the trigger. The reel is eased by `smooth`, and the pin by neither.
- `settle` is how near the scroll position the picture comes, as progress, before it lands there and stops asking for frames. Default `0.0001`. A reel shows whole frames, so a quarter of one, `0.25 / (frameCount - 1)` with the `frameCount` of a reel that holds a decoder (`reels.reel()`), lands on the same frame sooner: on a reel of 200 frames, about 0.3 s sooner each time the scroll stops.

## GOP: the cost of scrolling backward

A request finds the nearest keyframe before it and decodes forward. Forward steps are nearly free; a backward step costs up to one GOP of decodes.

- Shorter GOP: snappier backward scrubbing, larger files. Longer: the reverse.
- The defaults pair a shorter GOP with the narrower rungs, since those go to slower devices. Keep that pairing when you pass `--gop`.
- The measurements, and the reason not to go much above 10, are in `node_modules/@webflow/scrubreel/docs/encoder.md` ("GOP is the scrub-latency knob").
- `keepFrames` (`configure({ keepFrames })`, or a reel's own option) keeps the last frames a backward walk decoded, so stepping back through them decodes nothing. Each costs width × height × 4 bytes, 8 MB at 1080p, so keep it at the GOP or less, and off on phones unless you have measured there. Default 0.

## The ladder

`encode` cuts one file per width and codec, and the page takes the smallest file the device can decode at the size it needs.

- `--width` sets the rungs. Add a rung only for a size the layout really shows.
- `--portrait WxH` adds a centered, full-height crop for phones held upright, so a phone decodes the part of the frame it shows instead of the whole landscape frame. Any stage that fills the screen (`object-fit: cover`) wants one: without it, a phone held upright crops the middle of a landscape rung and scales it up to its height, about 3× on a dense screen.
- Don't add a rule preferring one codec. Which is smaller depends on the footage, and the manifest records the measured sizes for exactly that reason.
- After encoding, read the sizes (the encoder prints them, and the manifest records them as `bytes`). A codec larger than H.264 at every width is never picked: a browser that decodes it decodes H.264 too, and the picker takes the smaller file. The encoder warns about it; encode again without it (`--codecs h264,av1` when H.265 lost), or it is deployed for nothing.
- `--crf` is quality: a lower number is a better picture and a larger file. Set it per reel with `--crf id=n`.

## Posters

The poster is what shows before the first frame, and all that shows where nothing can be decoded.

- The encoder writes one from the first frame and one from the last, per size. The `<img>` in the box gets the first-frame one at the picked size and is hidden on the first frame. The last-frame one is `reels.picked().posterEnd`, for a page that opens at the end of a reel.
- A poster written in the HTML (a hero's, so it shows before the bundle runs) is kept as it is: the library sets one only on an `<img>` without a `src`. With a portrait rung, a `<picture>` picks the portrait poster for the screens that get the portrait rung, as the guide's step 3 shows.
- Give the `<img>` the same box and fit as the canvas, as the guide's CSS does, or the swap shows as a jump.
- An alpha reel's posters are PNGs.

## Markers

A marker names a frame or a range: a stop to snap to, a chapter, a cue. The encoder forces a keyframe at each marker's start, so landing on one is a single decode.

- Name the frames a driver stops on. With `import { cue, frameOf } from '@webflow/scrubreel/cues'`, `cue(reels, 'dock', fn)` fires as the picture crosses it, and keeps firing across the decoder being released and re-armed. `frameOf(reel, 'dock')` finds its frame on a reel that holds a decoder (`reels.reel()`).
- A cue at or behind the first frame a re-armed or repainted reel shows fires again, so a handler that must run once keeps its own latch.

## Many reels on a page

Two decoders are held at once, and a reel three seconds out of view hands its decoder back. Those defaults (`maxActive`, `idleReleaseMs`, the reaches) suit a page of one reel and a page of fifty. Leave them unless a measurement says otherwise.

Two session settings go in the one `configure()` call, before anything opens:

- `prefetchPriority: 'low'`: the reels the pool fetches ahead go at low fetch priority, for a page whose reel on screen loads slower while the others download.
- `keepTails: 64`: for a site that swaps pages in place and evicts a page's reels as it leaves (`session().evict(url)`). A reel opened again asks for its header again, a request that skips the HTTP cache, unless the persistent store holds the whole file; this keeps the last 64 reels' headers, a few KB each, so it doesn't. Only for URLs whose bytes never change, which the manifest's `?v=` hashes are.

## Reduced motion

By default a reel still follows the scroll, without easing, and a reel still downloading doesn't play ahead to where the scroll is as bytes land: the frame on show holds, and the picture cuts to the frame asked for once it can. Whether it should hold still on its poster instead is a decision for the page: `prefersReducedMotion()` and `onReducedMotionChange(fn)` in `@webflow/scrubreel/a11y` report the preference.
