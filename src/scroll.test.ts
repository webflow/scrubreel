import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createSession } from './index';
import {
	DEFAULT_SETTLE,
	DEFAULT_SMOOTH,
	scrollTriggerVars,
	sectionProgress,
	smoothProgress
} from './scroll';
import type { ReelSession } from './session';
import { fakeReel, installFakeWebCodecs, mountReel } from './testing';

const element = (top: number, height: number) =>
	({ getBoundingClientRect: () => ({ top, height }) }) as unknown as Element;

/**
 * Animation frames on a clock the test advances. Node has no rAF, which is
 * the branch `smoothProgress` treats as "nothing to ease across", so the
 * smoothed path only exists once one is installed.
 */
function installFakeFrames() {
	const globals = globalThis as Record<string, unknown>;
	const before = {
		raf: globals.requestAnimationFrame,
		cancel: globals.cancelAnimationFrame,
		performance: globals.performance
	};
	let now = 0;
	let next = 1;
	const pending = new Map<number, (t: number) => void>();
	globals.requestAnimationFrame = (fn: (t: number) => void) => {
		const id = next++;
		pending.set(id, fn);
		return id;
	};
	globals.cancelAnimationFrame = (id: number) => void pending.delete(id);
	globals.performance = { now: () => now } as Performance;
	return {
		/** Run one frame, `ms` after the last. */
		advance(ms: number) {
			now += ms;
			const due = [...pending.values()];
			pending.clear();
			for (const fn of due) fn(now);
		},
		get scheduled() {
			return pending.size;
		},
		restore() {
			globals.requestAnimationFrame = before.raf;
			globals.cancelAnimationFrame = before.cancel;
			globals.performance = before.performance;
		}
	};
}

describe('sectionProgress', () => {
	it('is 0 at the top of the travel, 1 at the bottom, clamped outside', () => {
		const opts = { viewportHeight: 800 };
		expect(sectionProgress(element(200, 3200), opts)).toBe(0);
		expect(sectionProgress(element(0, 3200), opts)).toBe(0);
		expect(sectionProgress(element(-1200, 3200), opts)).toBeCloseTo(0.5);
		expect(sectionProgress(element(-2400, 3200), opts)).toBe(1);
		expect(sectionProgress(element(-3000, 3200), opts)).toBe(1);
	});

	it('treats an element shorter than the viewport as a switch', () => {
		const opts = { viewportHeight: 800 };
		expect(sectionProgress(element(10, 400), opts)).toBe(0);
		expect(sectionProgress(element(0, 400), opts)).toBe(1);
	});
});

describe('driver bindings', () => {
	let restore: () => void;
	let session: ReelSession;
	beforeEach(() => {
		restore = installFakeWebCodecs();
		session = createSession({ mode: 'main', logger: null });
	});
	afterEach(() => {
		session.dispose();
		restore();
	});

	it('scrollTriggerVars routes progress into the reel', async () => {
		const url = 'test://scroll/a.reel';
		mountReel(session, url, fakeReel({ frameCount: 11 }));
		const frames: number[] = [];
		const reel = session.open(url, { onFrame: (_f, i) => frames.push(i) });
		await reel.ready;
		const vars = scrollTriggerVars(reel, { smooth: false });
		vars.onUpdate({ progress: 0.5 });
		vars.onRefresh({ progress: 1 });
		expect(frames).toEqual([5, 10]);
	});

	it('scrollTriggerVars eases onUpdate and lands onRefresh', async () => {
		const frames = installFakeFrames();
		try {
			const url = 'test://scroll/b.reel';
			mountReel(session, url, fakeReel({ frameCount: 101 }));
			const shown: number[] = [];
			const reel = session.open(url, { onFrame: (_f, i) => shown.push(i) });
			await reel.ready;
			const vars = scrollTriggerVars(reel);
			vars.onUpdate({ progress: 1 });
			// Nothing lands until a frame runs, and then it is short of the target.
			expect(shown).toEqual([]);
			frames.advance(100);
			expect(shown.at(-1)).toBeGreaterThan(0);
			expect(shown.at(-1)).toBeLessThan(100);
			// A refresh is a layout change, so it arrives outright.
			vars.onRefresh({ progress: 0 });
			expect(shown.at(-1)).toBe(0);
			expect(frames.scheduled).toBe(0);
		} finally {
			frames.restore();
		}
	});
});

/** A reduced-motion preference the test sets, as `matchMedia` reports it. */
function installMotionQuery(reduce: boolean) {
	const globals = globalThis as Record<string, unknown>;
	const before = globals.matchMedia;
	const query = { matches: reduce };
	globals.matchMedia = (media: string) => {
		expect(media).toBe('(prefers-reduced-motion: reduce)');
		return query;
	};
	return {
		set(on: boolean) {
			query.matches = on;
		},
		restore() {
			if (before === undefined) delete globals.matchMedia;
			else globals.matchMedia = before;
		}
	};
}

describe('smoothProgress', () => {
	it('drives raw while the visitor asks for reduced motion, and eases once they stop', () => {
		const frames = installFakeFrames();
		const motion = installMotionQuery(true);
		try {
			const seen: number[] = [];
			const smoother = smoothProgress((p) => seen.push(p));
			smoother.to(0.5);
			expect(seen).toEqual([0.5]);
			expect(frames.scheduled).toBe(0);

			motion.set(false);
			smoother.to(1);
			expect(frames.scheduled).toBe(1);
			frames.advance(16);
			expect(smoother.progress).toBeGreaterThan(0.5);
			expect(smoother.progress).toBeLessThan(1);
		} finally {
			motion.restore();
			frames.restore();
		}
	});

	it('lands at once when reduced motion is asked for mid-ease', () => {
		const frames = installFakeFrames();
		const motion = installMotionQuery(false);
		try {
			const seen: number[] = [];
			const smoother = smoothProgress((p) => seen.push(p));
			smoother.to(1);
			frames.advance(16);
			expect(frames.scheduled).toBe(1);

			motion.set(true);
			smoother.to(0.8);
			expect(seen.at(-1)).toBe(0.8);
			expect(smoother.progress).toBe(0.8);
			expect(frames.scheduled).toBe(0);
		} finally {
			motion.restore();
			frames.restore();
		}
	});

	it('keeps a smooth it was given, whatever the visitor asks for', () => {
		const frames = installFakeFrames();
		const motion = installMotionQuery(true);
		try {
			const smoother = smoothProgress(() => {}, { smooth: 0.5 });
			smoother.to(1);
			expect(frames.scheduled).toBe(1);
		} finally {
			motion.restore();
			frames.restore();
		}
	});

	it('closes most of the gap within the smooth window, then settles exactly', () => {
		const frames = installFakeFrames();
		try {
			const seen: number[] = [];
			const smoother = smoothProgress((p) => seen.push(p));
			smoother.to(1);
			// Two thirds of the way through the window it is still short.
			frames.advance((DEFAULT_SMOOTH * 1000) / 3);
			expect(smoother.progress).toBeGreaterThan(0.5);
			expect(smoother.progress).toBeLessThan(1);
			// Well past it, the remainder is under a frame and it snaps.
			for (let i = 0; i < 20; i++) frames.advance((DEFAULT_SMOOTH * 1000) / 3);
			expect(smoother.progress).toBe(1);
			expect(frames.scheduled).toBe(0);
			expect(seen.at(-1)).toBe(1);
		} finally {
			frames.restore();
		}
	});

	it('lands within the settle it is given, on the same frame, in fewer frames', () => {
		const frames = installFakeFrames();
		try {
			const run = (settle?: number) => {
				const seen: number[] = [];
				const smoother = smoothProgress((p) => seen.push(p), { settle });
				smoother.to(1);
				let ticks = 0;
				for (; frames.scheduled && ticks < 1000; ticks++) frames.advance(16);
				return { ticks, last: seen.at(-1), progress: smoother.progress };
			};
			const fine = run();
			// A quarter of a frame of a 101-frame reel.
			const coarse = run(0.25 / 100);
			expect(fine).toMatchObject({ last: 1, progress: 1 });
			expect(coarse).toMatchObject({ last: 1, progress: 1 });
			expect(coarse.ticks).toBeLessThan(fine.ticks - 20);
			// Not a positive number: the default.
			expect(run(0).ticks).toBe(fine.ticks);
			expect(run(Number.NaN).ticks).toBe(fine.ticks);
		} finally {
			frames.restore();
		}
	});

	it('lands a request nearer than its settle on the next frame', () => {
		const frames = installFakeFrames();
		try {
			const seen: number[] = [];
			const smoother = smoothProgress((p) => seen.push(p), { settle: 0.01 });
			smoother.set(0.5);
			// Under the default settle, as without one: nothing to do.
			smoother.to(0.5 + DEFAULT_SETTLE / 2);
			expect(frames.scheduled).toBe(0);
			smoother.to(0.505);
			expect(frames.scheduled).toBe(1);
			frames.advance(16);
			expect(seen).toEqual([0.5, 0.505]);
			expect(frames.scheduled).toBe(0);

			// A finer settle than the default eases what the default would leave.
			const finer = smoothProgress(() => {}, { settle: DEFAULT_SETTLE / 100 });
			finer.set(0.5);
			finer.to(0.5 + DEFAULT_SETTLE / 2);
			expect(frames.scheduled).toBe(1);
		} finally {
			frames.restore();
		}
	});

	it('makes no calls once settled, so playback started elsewhere survives a scroll event', () => {
		const frames = installFakeFrames();
		try {
			let calls = 0;
			const smoother = smoothProgress(() => calls++);
			smoother.set(0.4);
			expect(calls).toBe(1);
			smoother.to(0.4);
			frames.advance(16);
			expect(calls).toBe(1);
			expect(frames.scheduled).toBe(0);
		} finally {
			frames.restore();
		}
	});

	it('drives raw when smoothing is off', () => {
		const frames = installFakeFrames();
		try {
			const seen: number[] = [];
			const smoother = smoothProgress((p) => seen.push(p), { smooth: false });
			smoother.to(0.25);
			smoother.to(0.75);
			expect(seen).toEqual([0.25, 0.75]);
			expect(frames.scheduled).toBe(0);
		} finally {
			frames.restore();
		}
	});

	it('drives raw with no animation frames to ease across', () => {
		const seen: number[] = [];
		const smoother = smoothProgress((p) => seen.push(p));
		smoother.to(0.5);
		expect(seen).toEqual([0.5]);
	});

	it('stop cancels a run in flight', () => {
		const frames = installFakeFrames();
		try {
			const smoother = smoothProgress(() => {});
			smoother.to(1);
			expect(frames.scheduled).toBe(1);
			smoother.stop();
			expect(frames.scheduled).toBe(0);
		} finally {
			frames.restore();
		}
	});
});
