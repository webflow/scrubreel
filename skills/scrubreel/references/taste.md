# House rules

How the docs sites use reels, and why. The reasons matter more than the rules: when a page doesn't fit a rule, keep the reason.

[`tuning.md`](tuning.md) says what each setting trades; this says which way the docs sites lean, and what they do around a reel that the library leaves to the page. A rule marked _(proposed)_ isn't written down on the docs sites yet; treat it as a sensible default.

## How far a reel scrolls

A reel's run is its section: a screen for the stage, and the rest to scrub. How long it is follows how long the reel plays: 190svh, and about 65svh more for each second of the reel. `npx scrubreel inspect <file.reel>` prints a reel's frames, their rate and how many seconds they make.

| The reel              | It plays                  | Its run    | On the docs sites                           |
| --------------------- | ------------------------- | ---------- | ------------------------------------------- |
| The film's four parts | 193–257 frames, 3.2–4.3 s | 400–470svh | scrubreel's Pool, runway-scroll's Reel demo |
| The phone             | 560 frames, 9.3 s         | 800svh     | scrubreel's Alpha                           |
| The whole film        | 880 frames, 14.7 s        | 1149svh    | scrubreel's home page, Scrub and Markers    |

1. **Give a reel a run as long as it plays.** Work the run out from the reel's length, not from what the reel is for. Every reel then moves at one pace under the scroll: a short one gets the scroll it needs to pay off, and a long one isn't hurried through. The docs sites found the pace by eye, with the film's first part at 400svh and the phone at 800svh. Every reel their pages scroll takes it, 1.09svh for each frame of their 60 fps reels, pjax-max's transition pages and runway-scroll's looping pages included. What a shorter or a longer run costs is in [`tuning.md`](tuning.md).
2. **A film in parts runs on.** Cut it so each part starts on the frame the one before ends on. Then the picture as one reel lets go is the picture as the next one sticks, scrolled across forward or back, and the parts read as one film. The docs sites cut their film's four parts that way, each at the stillest frame near where it was wanted.

## Smoothing

3. **Leave `smooth` unset.** Unset, the picture takes 0.35 s to catch up with the scroll, and catches up at once for a reader who asked for reduced motion; a value you pass holds for that reader too. The docs sites pass one only when the reader has chosen one in the header's settings, and none while the reader asks for reduced motion. Where something else already eases the scroll, turn smoothing off instead ([`tuning.md`](tuning.md)).
4. **Ease only while the reel is on screen.** A driver of your own, built on `smoothProgress` from `@webflow/scrubreel/scroll`, calls `to()` while the reel's run is on screen, and `set()` while it's off and on a first paint or a re-measure. A reel scrolled past then lands where the scroll left it in one request, and asks for no animation frames to get there.

## Framing

5. **Keep the subject inside the portrait crop.** The picker asks for the portrait rung, a centered, full-height crop (`--portrait`), on a touch screen held upright and under 700 px wide, and for a landscape rung everywhere else. The docs sites cut theirs 3:4 from an 1800×1012 frame (`--portrait 760x1012`), so what matters stays between x 520 and 1280, and a logo stays whole and upright there. Where the subject can't stay inside, make a portrait master of its own rather than crop: the docs sites' phone, lying on its side, is wider than the crop, so they draw it a second time for that shape.
6. **Open on a still frame.** The poster is the reel's first frame, and it's all that shows until the first frame is decoded, and wherever nothing decodes: a picture caught mid-movement reads as a fault there. A film cut as in rule 2 gives each later part a still first frame. _(proposed)_

## Words and pictures

7. **Say what a reel shows before it plays.** On every docs page with a reel, the words about it come first ("The reel below plays as you scroll, forward and back"), then its run. Anything on the page that changes with the picture, such as a caption or a pressed button, changes at markers (`cueRange` from `@webflow/scrubreel/cues`), as the Markers demo's buttons do. Markers travel in the reel's own header, so they move with a re-cut; a progress written into the page doesn't.
8. **Name markers for people.** The keyboard slider (`attachKeyboard` from `@webflow/scrubreel/a11y`) reads out the marker the frame is in with a percentage, such as `dock, 60%`, so a marker's name is what a screen reader hears.
9. **Describe the reel in words.** Give the reel's frame `role="img"` and an `aria-label` that tells the film from start to finish, and leave the poster's `alt` empty, since the frame speaks for both. Every reel on the docs sites' pages has that. A reader who can't see the picture gets what the scroll would have shown, not only its first frame.

## Several reels

10. **Measure once, and hand the distances over.** A page that already measures its layout, as every docs page does in one pass on load and on resize, makes its reels with `measure: false` and calls `update(distances)` from its scroll handler, each reel's distance from the screen worked out from that measure. Left to itself, the library reads every reel's box on every animation frame. The decoder budget itself is left as it comes on every docs page, Pool's four reels included.
11. **In a loop, a reel is where its nearest copy is.** On a page that comes round, work out each reel's progress and its distance from the screen at its nearest copy of the lap, a lap either way. Near the end of the lap, the first reel is then the one coming: it holds a decoder and sits on its first frame before the lap brings it round.

## Not a clock

12. **A reel is scrubbed, not played.** Don't run one on a timer to fill a stage; an intro or an idle loop is the page's own timer, calling `reels.setProgress()`. To take the reader to a stop, scroll the page to where the reel shows it, as the Markers demo's buttons do: a frame set by hand lasts only until the next scroll puts the picture back where the scroll says.

## Reduced motion

13. **Under reduced motion, a reel still follows the scroll, raw.** It moves only as far and as fast as the reader's own hand, so the docs sites keep their reels when they drop their page transitions and entrances, and leave `smooth` unset so the easing goes too (rule 3). A reel still downloading holds its frame rather than playing ahead as bytes land, so nothing else moves it either. Whether a page holds still on its poster instead is the page's call: `prefersReducedMotion()` from `@webflow/scrubreel/a11y` says what the reader asked for.

## Where these come from

- The docs sites' reel styles, which make each reel's run from how many frames it has, and the two runs they found the pace by: the table, and 1.
- The docs sites' notes on the brand film, and where its parts are cut: 2.
- The docs sites' reel player (`Reels.js`) and the reader's settings it reads (`store.js`): 3, 4, 10, 11, 13.
- The docs sites' router setup and scroll engine (`docs.js`, `ScrollBasedAnims.js`), which drop page transitions and entrances under reduced motion and keep the reels: 13.
- This package's picker (`suggestTarget`), the docs sites' reels and the renderer that cuts them, and the Alpha demo's notes on its portrait rung: 5.
- The docs sites' pages with reels, and their reels' markup: 7, 9.
- The Markers demo: 7, 12.
- The scrubreel site's Accessibility page: 8, 12, 13.
- The Pool and Loop demos: 10, 11.
- Proposed here: 6.
