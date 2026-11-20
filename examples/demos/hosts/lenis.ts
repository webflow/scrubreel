import Lenis from 'lenis';
import { bindScroll } from '@webflow/scrubreel/scroll';
import { mountWith } from '../shared/sections';
import type { Driven, Host, Picture } from '../shared/types';

export function start(): () => void {
	const lenis = new Lenis({ autoRaf: true });
	return () => lenis.destroy();
}

export function drive({ id, section, reels }: Picture): Driven {
	const unbind = bindScroll(reels.target(id), section);
	return {
		stop() {
			unbind();
		}
	};
}

export const lenisHost: Host = {
	id: 'lenis',
	label: 'Lenis',
	files: ['lenis.ts'],
	draws: 'wrapper',
	note: 'Lenis smooths the window and moves the real scroll offset, so bindScroll follows it unchanged.',
	maxSections: 8,
	async mount(root, request) {
		const stop = start();
		const mounted = await mountWith(root, request, drive);
		return {
			sections: mounted.sections,
			reels: mounted.reels,
			dispose() {
				stop();
				mounted.dispose();
			}
		};
	}
};
