import { StrictMode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { Reel } from '@webflow/scrubreel';
import { buildSlots, openReels, removeSlots, sectionOf, track } from '../shared/sections';
import type { Host, Mounted, Section } from '../shared/types';
import { Scrubbed } from './ReactReel';

/** Mounts `Scrubbed` per slot; a pooled section resolves at once, an opened one on its reel's ready. */
export const mount: Host['mount'] = async (root, request): Promise<Mounted> => {
	const slots = buildSlots(root, request);
	const page = await openReels(slots, request);
	const { reels } = page;
	await reels.ready;
	const roots: Root[] = [];
	const sections = await Promise.all(
		slots.map(
			(slot) =>
				new Promise<Section>((resolve) => {
					slot.canvas.remove();
					const holder = document.createElement('div');
					holder.className = 'framework';
					slot.stage.prepend(holder);
					const reactRoot = createRoot(holder);
					roots.push(reactRoot);
					const section = sectionOf(slot, page);
					reactRoot.render(
						<StrictMode>
							<Scrubbed id={slot.id} reels={reels} section={slot.element} />
						</StrictMode>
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
			for (const r of roots) r.unmount();
			reels.dispose();
			removeSlots(slots);
		}
	};
};
