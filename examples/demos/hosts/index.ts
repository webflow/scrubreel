import type { Host } from '../shared/types';
import { elementHost } from './element';
import { gsapHost } from './gsap';
import { lenisHost } from './lenis';

/**
 * The framework hosts, three.js and the loop carry their whole libraries, so
 * they are imported when picked rather than on load: opening the GSAP demo
 * should not download React, Vue, Svelte, three.js and runway.
 */
const lazy = (meta: Omit<Host, 'mount'>, load: () => Promise<Host['mount']>): Host => ({
	...meta,
	mount: async (root, request) => (await load())(root, request)
});

/** First is the default. */
export const HOSTS: Host[] = [
	gsapHost,
	lenisHost,
	lazy(
		{
			id: 'react',
			draws: 'own',
			label: 'React',
			files: ['ReactReel.tsx'],
			note: '<ScrubReel> from @webflow/scrubreel/react owns the canvas and the decoder; the component feeds it a progress prop.',
			maxSections: 4
		},
		() => import('./react').then((m) => m.mount)
	),
	lazy(
		{
			id: 'vue',
			draws: 'own',
			label: 'Vue',
			files: ['VueReel.vue'],
			note: 'A single-file component: <ScrubReel> from @webflow/scrubreel/vue owns the canvas, with a progress ref bound to it.',
			maxSections: 4
		},
		() => import('./vue').then((m) => m.mount)
	),
	lazy(
		{
			id: 'svelte',
			draws: 'own',
			label: 'Svelte',
			files: ['SvelteReel.svelte'],
			note: 'The use:scrubReel action on a plain canvas, following a $state progress.',
			maxSections: 4
		},
		() => import('./svelte').then((m) => m.mount)
	),
	lazy(
		{
			id: 'loop',
			draws: 'wrapper',
			label: 'Native infinite scroll',
			files: ['loop.ts'],
			note: 'The reels loop, from runway-scroll, a separate library: a box scrolls an empty runway four laps long, every offset is folded onto one lap, and the page is drawn there. The Fold and Runway panel in the box is @webflow/runway-scroll/probe.',
			maxSections: 4
		},
		() => import('./loop').then((m) => m.mount)
	),
	lazy(
		{
			id: 'three',
			draws: 'own',
			label: 'three.js',
			files: ['three.ts'],
			note: 'Frames are uploaded to a VideoFrameTexture in onFrame. No sink: the consumer owns the GPU path.',
			maxSections: 4
		},
		() => import('./three').then((m) => m.mount)
	),
	elementHost
];

/** Other ids a link may carry for a host. */
const ALIASES: Record<string, string> = { scroll: 'lenis' };

export const hostById = (id: string): Host => {
	const want = ALIASES[id] ?? id;
	return HOSTS.find((h) => h.id === want) ?? HOSTS[0];
};

/** A host's sources, by file, for the code panels; read when it is shown, not before. */
const sources = import.meta.glob<string>(['./*.ts', './*.tsx', './*.vue', './*.svelte'], {
	query: '?raw',
	import: 'default'
});

export function hostSources(host: Host): Promise<Array<[file: string, source: string]>> {
	return Promise.all(host.files.map((file) => hostSource(file)));
}

async function hostSource(file: string): Promise<[file: string, source: string]> {
	const load = sources[`./${file}`];
	if (!load) throw new Error(`scrubreel demo: no source for hosts/${file}`);
	return [file, await load()];
}
