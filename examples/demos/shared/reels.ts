export const MANIFEST = '/reels/manifest.json';

/**
 * The box a reel is drawn into: what a page hands `Scrubreel` as its
 * `wrapper`. An id rather than a class, because that is one lookup and cannot
 * quietly collect a second element that happens to share a class name. A page
 * holding one reel needs no more than `#reel-wrapper`; a page holding several
 * says which box is whose.
 */
export const wrapperId = (id: string, alone: boolean) =>
	alone ? 'reel-wrapper' : `reel-wrapper-${id}`;

/**
 * The scrolled element the decoder budget measures from. `Scrubreel` takes the
 * reel's own box for that by default, so only a host that draws its own pixels,
 * and is therefore handed no box, has to name one.
 */
export const sectionId = (id: string, alone: boolean) =>
	alone ? 'reel-section' : `reel-section-${id}`;
/** The alpha ladder: one product reel, stacked color over matte. */
export const PRODUCT_MANIFEST = '/reels-product/manifest.json';

/** The four environment reels, in the order the pages lay them out. */
export const REEL_IDS = ['solar', 'rail', 'oil', 'urban'] as const;

/** The one a single-reel page opens. */
export const FIRST_REEL = REEL_IDS[0];

/**
 * A section: poster, canvas, progress bar and a HUD. The HUD stands in a
 * `.foot`, the one child in flow, pinned to the bottom-left of the screen for
 * the section's stay; anything a feature wants beside it, a marker's caption,
 * goes in the same foot and rides with it.
 */
export function reelSection(section: HTMLElement) {
	section.classList.add('reel');
	if (!section.querySelector('canvas')) {
		section.innerHTML = `<img class="poster" alt="" hidden><canvas></canvas><div class="bar"></div><div class="foot"><div class="hud">loading…</div></div>`;
	}
	return {
		section,
		poster: section.querySelector<HTMLImageElement>('img.poster')!,
		canvas: section.querySelector('canvas')!,
		bar: section.querySelector<HTMLElement>('.bar')!,
		hud: section.querySelector<HTMLElement>('.hud')!
	};
}
