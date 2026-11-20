import type { Scrubreel } from '@webflow/scrubreel';
import { attachKeyboard } from '@webflow/scrubreel/a11y';
import { cue, cueRange, markerAt } from '@webflow/scrubreel/cues';
import { liveHud } from '../shared/hud';
import { REEL_IDS } from '../shared/reels';
import type { Feature } from '../shared/types';

export interface Marked {
	/** The page's reels, which outlive any one decoder. */
	reels: Scrubreel;
	/** Which of them this is. */
	id: string;
	stage: HTMLElement;
	say(text: string): void;
	outline(on: boolean): void;
}

export const markers: Feature<(marked: Marked) => Array<() => void>> = {
	id: 'markers',
	label: 'Markers, cues & keyboard',
	why: 'A frame number is not a thing anyone can name. Markers put names in the file itself, with a keyframe forced at each start, so landing on one is a single decode instead of a walk from the last keyframe. Cues then fire as the picture crosses them, which is how a caption or a sound gets attached to a moment.',
	how: 'Scroll through the four reels, or focus one and use the arrow keys: left and right move a frame, shift with them jumps marker to marker. The caption above the HUD fires on crossing `middle`; entering `outro` outlines the section. Every reel carries the same three names, so the HUD tells you which reel and which marker without either being guessed. A reel you have scrolled well past has handed its decoder back, so its HUD goes quiet until you come near it again.',
	setup({ reels, id, stage, say, outline }) {
		// On the page's reels, not on a decoder handle: a handle is a loan, and
		// these are bound again to whichever one the reel comes back on.
		const offs = [
			cue(reels, id, 'middle', ({ frame, direction }) =>
				say(`crossed "middle" ${direction > 0 ? 'forward' : 'back'} at frame ${frame}`)
			),
			cueRange(reels, id, 'outro', { enter: () => outline(true), exit: () => outline(false) })
		];
		// The slider reads a live reel, so it goes up and comes down with the decoder.
		let detach: (() => void) | null = null;
		const follow = (armed: string) => {
			if (armed !== id) return;
			detach?.();
			const reel = reels.reel(id);
			detach = reel ? attachKeyboard(reel, stage) : null;
		};
		follow(id);
		offs.push(reels.pool.on('arm', follow), reels.pool.on('release', follow), () => detach?.());
		return offs;
	},
	async run(ctx, setup) {
		const mounted = await ctx.mount({ ids: [...REEL_IDS].slice(0, ctx.host.maxSections) });
		ctx.cleanup(mounted.dispose);
		for (const section of mounted.sections) {
			const { stage, hud } = section;
			const caption = document.createElement('div');
			caption.className = 'caption';
			caption.hidden = true;
			hud.before(caption);
			let hide = 0;
			const say = (text: string) => {
				caption.textContent = `${section.id}: ${text}`;
				caption.hidden = false;
				clearTimeout(hide);
				hide = window.setTimeout(() => (caption.hidden = true), 1400);
			};
			const outline = (on: boolean) => {
				stage.style.boxShadow = on ? 'inset 0 0 0 6px var(--primary)' : '';
			};
			for (const stop of setup({ reels: mounted.reels, id: section.id, stage, say, outline })) {
				ctx.cleanup(stop);
			}
			ctx.cleanup(
				liveHud(hud, () => {
					// Read, never held: away from this reel the budget takes its decoder,
					// and the markers are in that decoder's header.
					const reel = section.reel;
					if (!reel) return `reel      ${section.id}\nshown     no decoder here right now`;
					return [
						`reel      ${section.id}`,
						`shown     ${reel.shownFrame ?? '-'}/${reel.frameCount}   marker ${markerAt(reel, reel.shownFrame ?? 0)?.name ?? '-'}`,
						`markers   ${(reel.header?.markers ?? []).map((m) => `${m.name} ${m.start}${m.end === undefined ? '' : `-${m.end}`}`).join('   ')}`,
						`aria      "${stage.getAttribute('aria-valuetext') ?? '-'}"`,
						`keys      ← → a frame    shift ← → a marker    page up/down a tenth    home/end the ends`
					];
				})
			);
		}
	}
};
