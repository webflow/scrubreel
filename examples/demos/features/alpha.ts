import { liveHud } from '../shared/hud';
import { PRODUCT_MANIFEST } from '../shared/reels';
import type { Feature } from '../shared/types';

/** The copy that passes beside the product: a slab line and a sentence, one screen each. */
const STORY: Array<[title: string, body: string]> = [
	[
		'Nothing behind it.',
		'The matte rides inside the file: one opaque frame, colour above, alpha below, unstacked by a shader on the way to the screen. Whatever the page puts here shows through, and the shadow is where it half does.'
	],
	[
		'Pinned while you read.',
		'The picture holds on the left for the length of this section, driven by the scroll like every other reel on this site, while the copy passes on the right. Scroll back and it runs back.'
	],
	[
		'The same code as any reel.',
		'ScrollTrigger, Lenis, React, Vue, Svelte, the element: nothing on the page says this reel has alpha. The file does, in its header, and the sink reads it there.'
	]
];

export const alpha: Feature = {
	id: 'alpha',
	label: 'Alpha',
	why: 'Video has no alpha channel worth relying on across browsers, so the encoder stacks each frame over its own matte: one opaque picture, color on top, matte below, and says so in the header. The sink reads it there: it draws through WebGL and turns the matte back into transparency, with nothing on the page saying which kind of reel this is.',
	how: 'Scroll. The product holds on the left for the length of the section, driven by the scroll like any other reel, while the copy passes on the right. The page shows through wherever the matte is black, and the shadow is where it is grey. The HUD reports the frame size against the picture size, and the two differ by exactly the matte: a 640x1600 frame is a 640x800 picture.',
	blocks: (host) =>
		host === 'three'
			? 'three.js draws through a material of its own, so unstacking the matte would be a shader in that material; the sinks carry it for every other host.'
			: null,
	async run(ctx) {
		const mounted = await ctx.mount({ ids: ['product'], manifest: PRODUCT_MANIFEST });
		ctx.cleanup(mounted.dispose);
		const section = mounted.sections[0];
		const tall = section.stage.parentElement!;
		tall.classList.add('product');

		const story = document.createElement('div');
		story.className = 'story';
		STORY.forEach(([title, body], i) => {
			const block = document.createElement('div');
			block.className = 'story-block';
			const eyebrow = document.createElement('div');
			eyebrow.className = 'eyebrow';
			eyebrow.textContent = `0${i + 1} / 0${STORY.length}`;
			const h2 = document.createElement('h2');
			h2.textContent = title;
			const p = document.createElement('p');
			p.textContent = body;
			block.append(eyebrow, h2, p);
			story.append(block);
		});
		tall.append(story);
		const awake = new IntersectionObserver(
			(entries) => {
				for (const entry of entries) entry.target.classList.toggle('is-live', entry.isIntersecting);
			},
			{ threshold: 0.5 }
		);
		for (const block of story.children) awake.observe(block);
		ctx.cleanup(() => {
			awake.disconnect();
			story.remove();
		});

		ctx.cleanup(
			liveHud(section.hud, () => {
				// Read, never held: the budget arms this reel as the visitor comes to
				// it and takes the decoder back once they are well past.
				const reel = section.reel;
				return [
					`file      ${section.picked.variant?.file.split('?')[0]}   alpha: ${reel?.header?.alpha ?? 'none'}`,
					`frames    ${reel?.header?.width ?? '-'}x${reel?.header?.height ?? '-'}   picture ${reel?.width || '-'}x${reel?.height || '-'}`,
					`shown     ${reel?.shownFrame ?? '-'}/${reel?.frameCount ?? '-'}`
				];
			})
		);
	}
};
