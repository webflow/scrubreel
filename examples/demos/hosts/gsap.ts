import gsap from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
import { scrollTriggerVars } from '@webflow/scrubreel/scroll';
import { mountWith } from '../shared/sections';
import type { Driven, Host, Picture } from '../shared/types';

gsap.registerPlugin(ScrollTrigger); // not shown: GSAP's own setup, not the reel's

export function drive({ id, section, reels }: Picture): Driven {
	const trigger = ScrollTrigger.create({
		trigger: section,
		start: 'top top',
		end: 'bottom bottom',
		scrub: true,
		...scrollTriggerVars(reels.target(id))
	});
	return {
		stop() {
			trigger.kill();
		}
	};
}

export const gsapHost: Host = {
	id: 'gsap',
	label: 'GSAP ScrollTrigger',
	files: ['gsap.ts'],
	draws: 'wrapper',
	note: 'ScrollTrigger reports progress and scrollTriggerVars hands it to the reel.',
	maxSections: 8,
	mount: (root, request) => mountWith(root, request, drive)
};
