import type { Reel } from '@webflow/scrubreel';
import { mount as mountSvelte, unmount } from 'svelte';
import { buildSlots, openReels, removeSlots, sectionOf, track } from '../shared/sections';
import type { Host, Mounted, Section } from '../shared/types';
import SvelteReel from './SvelteReel.svelte';

/** Mounts `SvelteReel` per slot; a pooled section resolves at once, an opened one on its reel's ready. */
export const mount: Host['mount'] = async (root, request): Promise<Mounted> => {
	const slots = buildSlots(root, request);
	const page = await openReels(slots, request);
	const { reels } = page;
	await reels.ready;
	const apps: unknown[] = [];
	const sections = await Promise.all(
		slots.map(
			(slot) =>
				new Promise<Section>((resolve) => {
					slot.canvas.remove();
					const holder = document.createElement('div');
					holder.className = 'framework';
					slot.stage.prepend(holder);
					const section = sectionOf(slot, page);
					apps.push(
						mountSvelte(SvelteReel, {
							target: holder,
							props: { id: slot.id, reels, section: slot.element }
						})
					);
					queueMicrotask(() => resolve(section));
				})
		)
	);
	const stop = track(sections);
	return {
		sections,
		reels,
		dispose() {
			stop();
			for (const app of apps) void unmount(app as never);
			reels.dispose();
			removeSlots(slots);
		}
	};
};
