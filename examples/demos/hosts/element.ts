import { defineScrubReel, type ScrubReelElement } from '@webflow/scrubreel/element';
import { bindScroll } from '@webflow/scrubreel/scroll';
import { mountWith } from '../shared/sections';
import type { Driven, Host, Picture } from '../shared/types';

defineScrubReel();

export function drive({ id, canvas, section, reels }: Picture): Driven {
	const el = document.createElement('scrub-reel') as ScrubReelElement;
	el.setAttribute('reel', id);
	el.reels = reels;
	canvas.replaceWith(el);
	const unbind = bindScroll({ setProgress: (p) => (el.progress = p) }, section);
	return {
		stop() {
			unbind();
			el.remove();
		}
	};
}

export const elementHost: Host = {
	id: 'element',
	label: '<scrub-reel>',
	files: ['element.ts'],
	draws: 'own',
	note: 'The custom element owns the canvas, the decoder and the sink, picking from the manifest by itself. Progress is an attribute.',
	maxSections: 8,
	mount: (root, request) => mountWith(root, request, drive)
};
