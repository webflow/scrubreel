/**
 * The scaffolding every host shares: one tall scrolled element per reel with a
 * sticky picture inside it, one `Scrubreel` over the lot of them, and the bar
 * that follows whatever the host draws. Hosts differ in who owns the canvas and
 * where progress comes from, not in this.
 */
import { pickReel, Scrubreel, type PickedReel } from '@webflow/scrubreel';
import { MANIFEST, reelSection, sectionId, wrapperId } from './reels';
import type { Drive, Driven, MountRequest, Mounted, Picture, Section } from './types';

export interface Slot {
	id: string;
	/** The tall element a driver measures. */
	element: HTMLElement;
	/** The sticky box the picture fills: the wrapper handed to `Scrubreel`. */
	stage: HTMLElement;
	canvas: HTMLCanvasElement;
	bar: HTMLElement;
	hud: HTMLElement;
}

/** Build the DOM for every reel on the page. Nothing is picked and nothing is opened. */
export function buildSlots(root: HTMLElement, request: MountRequest): Slot[] {
	const preview = request.layout === 'preview';
	// A picture in a box of its own shape rather than the screen's: a preview
	// always, and a scrolled section when the feature sizes it.
	const framed = preview || request.size !== undefined;
	// A page of one names its box `#reel-wrapper` and has nothing to
	// disambiguate; a page of four says which box is whose.
	const alone = request.ids.length === 1;
	return request.ids.map((id) => {
		const element = document.createElement('section');
		element.classList.toggle('tall', !preview);
		element.classList.toggle('framed', framed);
		element.id = sectionId(id, alone);
		element.dataset.reel = id;
		const stage = document.createElement('div');
		stage.className = preview ? 'reel' : 'reel sticky';
		stage.id = wrapperId(id, alone);
		// Sized before it is on the page, so the canvas is made at the size it keeps.
		if (request.size?.width) element.style.maxWidth = `${request.size.width}px`;
		if (request.size?.aspect) stage.style.aspectRatio = String(request.size.aspect);
		element.append(stage);
		root.append(element);
		const { canvas, bar, hud } = reelSection(stage);
		// Nothing writes a HUD on a framed picture by default; a feature that wants one unhides it.
		hud.hidden = framed;
		return { id, element, stage, canvas, bar, hud };
	});
}

/** The page's reels, and what each of them picked. */
export interface PageReels {
	reels: Scrubreel;
	/** The instance's own pick, or the page's where it picked for itself. */
	picked(id: string): PickedReel;
	/**
	 * The URL a reel was opened on, which is the pick's own unless the run
	 * rewrote it. It is the key the byte cache and the persistent store file the
	 * reel under, so a feature that wants either to forget a run has to ask for
	 * this one: the pick's URL names an entry nobody wrote.
	 */
	url(id: string): string | null;
	/** Whether a reel with no rung this browser decodes may stand on its poster, or fails the mount. */
	allowUndecodable: boolean;
}

/**
 * The reels behind the page: the feature's own where its subject is how they
 * are set up, else one over the slots. Every rung, poster and decoder on the
 * page comes from here.
 */
export async function openReels(slots: Slot[], request: MountRequest): Promise<PageReels> {
	const manifest = request.manifest ?? MANIFEST;
	const allowUndecodable = request.allowUndecodable === true;
	// One object a reel: the box it fills travels with it, so a page of four says
	// the same thing a page of one does and nothing is paired by counting.
	//
	// A host that draws for itself gets no box: it takes the frames through
	// `attach` and puts them wherever its renderer wants them. That leaves the
	// decoder budget nothing to measure, so those reels name the scrolled section
	// they stand in instead, which is what `Scrubreel` reads off a box otherwise.
	const inputs = slots.map((slot) =>
		request.draws === 'own'
			? { id: slot.id, section: `#${slot.element.id}` }
			: { id: slot.id, wrapper: slot.stage }
	);

	// A run that has to download the same reel again picks for itself, since the
	// URL it opens is the cache key it is trying to miss. `Scrubreel` is then
	// handed the rungs rather than the ladder, and the picks stay here.
	if (request.urlFor) {
		const own = new Map(
			await Promise.all(
				slots.map(async (s) => [s.id, await pickReel(manifest, s.id, request.pick)] as const)
			)
		);
		const opened = new Map(
			inputs.map((input) => [input.id, request.urlFor!(own.get(input.id)!.url!)] as const)
		);
		const reels = new Scrubreel({
			reels: inputs.map((input) => ({ ...input, url: opened.get(input.id)! }))
		});
		return {
			reels,
			picked: (id) => own.get(id)!,
			url: (id) => opened.get(id) ?? null,
			allowUndecodable
		};
	}

	const reels = new Scrubreel({
		reels: inputs,
		manifest,
		pick: request.pick
	});
	return {
		reels,
		picked(id) {
			const picked = reels.picked(id);
			if (!picked) throw new Error(`scrubreel demo: "${id}" was never picked`);
			return picked;
		},
		url: (id) => reels.picked(id)?.url ?? null,
		allowUndecodable
	};
}

export function pictureOf(slot: Slot, reels: Scrubreel): Picture {
	return { id: slot.id, reels, section: slot.element, stage: slot.stage, canvas: slot.canvas };
}

export function sectionOf(slot: Slot, page: PageReels): Section {
	const picked = page.picked(slot.id);
	// Null where no rung decodes here: the reel is on the page like any other
	// and never opens, so the poster stood up below is all it shows. A mount
	// that did not ask for that case fails instead.
	const url = picked.url ? page.url(slot.id) : null;
	if (!url && !page.allowUndecodable) throw new Error(`no decodable variant for "${slot.id}"`);
	// `Scrubreel` does this for the boxes it was given; a host that draws for
	// itself was given none, so the page stands the poster up for every host.
	const poster = slot.stage.querySelector('img')!;
	if (!poster.getAttribute('src')) poster.src = picked.poster;
	poster.hidden = false;
	return {
		id: slot.id,
		url,
		element: slot.element,
		stage: slot.stage,
		get reel() {
			return page.reels.reel(slot.id);
		},
		picked,
		hud: slot.hud,
		bar: slot.bar,
		poster
	};
}

/** The bar and the poster follow the picture: what is on screen, not what was asked for. */
export function track(sections: Section[]): () => void {
	let frame = requestAnimationFrame(function tick() {
		for (const s of sections) {
			const p = s.reel?.shownProgress ?? null;
			if (p === null) continue;
			s.bar.style.width = `${p * 100}%`;
			s.poster.hidden = true;
		}
		frame = requestAnimationFrame(tick);
	});
	return () => cancelAnimationFrame(frame);
}

/** Mount through a per-picture driver: the shape of every host but the frameworks and the loop. */
export async function mountWith(
	root: HTMLElement,
	request: MountRequest,
	drive: Drive
): Promise<Mounted> {
	const slots = buildSlots(root, request);
	const page = await openReels(slots, request);
	const { reels } = page;
	await reels.ready;
	const drivens = slots.map((slot) => drive(pictureOf(slot, reels)));
	const sections = slots.map((slot) => sectionOf(slot, page));
	const stop = track(sections);
	return {
		sections,
		reels,
		dispose() {
			stop();
			for (const d of drivens) d.stop();
			reels.dispose();
			removeSlots(slots);
		}
	};
}

/**
 * Take a host's slots off the page. A feature that remounts, as the picker and
 * the progressive demo do on every input, would otherwise stack them up.
 */
export function removeSlots(slots: Slot[]): void {
	for (const slot of slots) slot.element.remove();
}
