/**
 * The native infinite scroll host's scaffolding: the box runway-scroll puts
 * its empty runway in, the layer pinned in it that carries the page, the cap
 * the lap opens and closes on, a ghost per section standing at the folded
 * coordinate for anything that measures sections (the pool's distances), the
 * probe, and the link to the vanilla page. The host's own `drive` is the
 * runway code a page would write; this is everything around it.
 *
 * A lap of the runway is eight screens of scrolling, always, and the page's
 * lap is however tall its reels make it, so everything here is placed by the
 * loop's progress across the lap rather than by the runway's own pixels.
 */
import type { RunwayScroll } from '@webflow/runway-scroll';
import { ArrowUpRight } from 'lucide';
import { mountProbe } from '@webflow/runway-scroll/probe';
import { icon } from './icons';
import type { ProgressTarget } from '@webflow/scrubreel';
import { buildSlots, openReels, pictureOf, removeSlots, sectionOf, track } from './sections';
import type { Loop, MountRequest, Mounted } from './types';

const VANILLA_URL = '/vanilla/index.html';

export interface LoopDriven {
	engine: RunwayScroll;
	targets: ProgressTarget[];
	/** Runs on the frame the host drew, after its transform. Returns an unsubscribe. */
	onFrame(fn: () => void): () => void;
	stop(): void;
}

export async function mountLoop(
	root: HTMLElement,
	request: MountRequest,
	drive: (loop: Loop) => LoopDriven
): Promise<Mounted> {
	const box = document.createElement('div');
	box.className = 'loop-box';
	const layer = document.createElement('div');
	layer.className = 'loop-layer';
	const paper = document.createElement('div');
	paper.className = 'loop-paper';
	const lap = document.createElement('div');
	lap.className = 'loop-lap';
	paper.append(lap);
	layer.append(paper);
	// What the box scrolls is the runway runway-scroll puts in here itself.
	box.append(layer);
	root.append(box);

	// The cap opens the lap; its copy, after the lap, is the footer, so the
	// lap's end runs into a copy of its start and the seam is a cut.
	const cap = document.createElement('div');
	cap.className = 'loop-cap';
	cap.dataset.label = 'hiya';
	cap.innerHTML = `<svg viewBox="0 0 120 120" aria-hidden="true">
			<circle class="face" cx="60" cy="60" r="50" />
			<circle class="eye" cx="42" cy="48" r="6" />
			<circle class="eye" cx="78" cy="48" r="6" />
			<path class="smile" d="M36 74q24 22 48 0" stroke-width="6" stroke-linecap="round" />
		</svg><p>HIYA BUDDY</p>`;
	lap.append(cap);
	const slots = buildSlots(lap, request);
	const page = await openReels(slots, request);
	const { reels } = page;
	await reels.ready;
	paper.append(cap.cloneNode(true));
	// Pinned by the host's transform, not `sticky`: sticky would measure the runway.
	for (const slot of slots) slot.stage.classList.remove('sticky');

	const driven = drive({
		box,
		paper,
		lap,
		pictures: slots.map((s) => pictureOf(s, reels))
	});

	// A ghost per section on the layer, at the section's nearest copy, so a
	// feature measuring `section.element` reads the loop and sees the next lap coming.
	const ghosts = slots.map((slot) => {
		const ghost = document.createElement('div');
		ghost.className = 'loop-ghost';
		ghost.dataset.reel = slot.id;
		layer.append(ghost);
		return ghost;
	});
	let tops: number[] = [];
	let lapPx = 0;
	const measure = () => {
		const lapRect = lap.getBoundingClientRect();
		if (!(lapRect.height > 0)) return;
		lapPx = lapRect.height;
		tops = slots.map((slot, i) => {
			const r = slot.element.getBoundingClientRect();
			ghosts[i].style.height = `${r.height}px`;
			return r.top - lapRect.top;
		});
	};
	measure();
	const observer = new ResizeObserver(measure);
	observer.observe(lap);
	// On the page's lap, in the page's pixels: the host draws from the loop's
	// progress across it, and a ghost stands where its section is drawn.
	const off = driven.onFrame(() => {
		if (!(lapPx > 0)) return;
		const y = (driven.engine.t / driven.engine.lapVh) * lapPx;
		ghosts.forEach((ghost, i) => {
			let d = tops[i] - y;
			if (d > lapPx / 2) d -= lapPx;
			else if (d < -lapPx / 2) d += lapPx;
			ghost.style.transform = `translateY(${d}px)`;
		});
	});

	const probe = mountProbe(driven.engine, {
		sections: '.loop-lap > .loop-cap, .loop-lap > .tall',
		labelOf: (el) => el.dataset.reel ?? el.dataset.label ?? ''
	});

	const link = document.createElement('a');
	link.className = 'button';
	link.href = VANILLA_URL;
	link.target = '_blank';
	link.rel = 'noopener';
	link.append('Try native infinite scroll with vanilla DOM', icon(ArrowUpRight));
	if (request.hostControls !== false) request.controls?.append(link);

	const sections = slots.map((slot, i) => {
		const section = sectionOf(slot, page);
		section.element = ghosts[i];
		return section;
	});
	const stopTracking = track(sections);
	// A mount that replaces another starts where that one had got to, rather
	// than back on the cap: the box it scrolled went with it.
	if (request.place !== undefined) driven.engine.scrollTo(request.place);
	return {
		sections,
		reels,
		get place() {
			return driven.engine.t;
		},
		dispose() {
			stopTracking();
			off();
			probe.destroy();
			observer.disconnect();
			driven.stop();
			reels.dispose();
			removeSlots(slots);
			box.remove();
			link.remove();
		}
	};
}
