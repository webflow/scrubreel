import { RunwayScroll } from '@webflow/runway-scroll';
import { mountLoop, type LoopDriven } from '../shared/loop';
import type { Host, Loop } from '../shared/types';

export function drive({ box, paper, lap, pictures }: Loop): LoopDriven {
	const drawn = pictures.map(({ id, reels }) => reels.target(id));
	let screen = 0;
	let lapPx = 0;
	let windows: Array<{ top: number; height: number }> = [];
	const measure = () => {
		screen = box.clientHeight;
		const lapRect = lap.getBoundingClientRect();
		if (!(screen > 0 && lapRect.height > 0)) return;
		lapPx = lapRect.height;
		box.style.setProperty('--screen', `${screen}px`);
		windows = pictures.map(({ section }) => {
			const r = section.getBoundingClientRect();
			return { top: r.top - lapRect.top, height: r.height };
		});
	};
	measure();
	const observer = new ResizeObserver(measure);
	observer.observe(lap);
	observer.observe(box);

	// Anything else that wants the frame the page was drawn on, in the same
	// tick and after the transform: the engine itself takes one callback.
	const watchers = new Set<() => void>();

	// The runway is eight screens of scrolling to a lap, and the page's lap is
	// however tall its reels make it, so the paper is moved by the loop's
	// progress across the lap rather than by the runway's own pixels.
	const engine = new RunwayScroll({
		scroller: box,
		frame: ({ t }) => {
			if (!(lapPx > 0)) return;
			const y = (t / engine.lapVh) * lapPx;
			paper.style.transform = `translate3d(0, ${-y}px, 0)`;
			windows.forEach((w, k) => {
				const travel = Math.max(0, w.height - screen);
				const pin = Math.min(travel, Math.max(0, y - w.top));
				pictures[k].stage.style.transform = `translate3d(0, ${pin}px, 0)`;
				const progress =
					travel > 0 ? Math.min(1, Math.max(0, (y - w.top) / travel)) : y >= w.top ? 1 : 0;
				drawn[k].setProgress(progress);
			});
			for (const fn of watchers) fn();
		}
	});
	return {
		engine,
		targets: drawn,
		onFrame(fn) {
			watchers.add(fn);
			return () => watchers.delete(fn);
		},
		stop() {
			engine.destroy();
			observer.disconnect();
		}
	};
}

export const mount: Host['mount'] = (root, request) => mountLoop(root, request, drive);
