import { beforeEach, describe, expect, it } from 'vitest';
import { arrivalTimes, planKey, planReels, type ReelPlanEntry, type ReelPlanOptions } from './plan';

// Distances in "vh"; the numbers a real page ran with: 260 ahead to arm (most
// of a 300 vh section), 480 to release, a touch budget of two.
const OPTS: ReelPlanOptions = {
	armReach: 260,
	releaseReach: 480,
	maxActive: 2,
	evictMargin: 60,
	step: 20
};

/** Six reels on a 1600 vh loop: [id, start, end). */
const LOOP = 1600;
const SPANS: Array<[string, number, number]> = [
	['a', 0, 200],
	['b', 200, 500],
	['c', 500, 800],
	['d', 800, 1100],
	['e', 1100, 1400],
	['f', 1400, 1600]
];

/** Modular distance from `t` to a span: 0 inside, else to the nearer edge either way round. */
function distanceTo(start: number, end: number, t: number): number {
	const m = ((t % LOOP) + LOOP) % LOOP;
	if (m >= start && m < end) return 0;
	const around = (a: number, b: number) => {
		const d = Math.abs(a - b);
		return Math.min(d, LOOP - d);
	};
	return Math.min(around(m, start), around(m, end));
}

const positionOf = (id: string, into = 0) => SPANS.find((s) => s[0] === id)![1] + into;

const layout = (t: number, active: string[] = []): ReelPlanEntry[] =>
	SPANS.map(([id, start, end]) => ({
		id,
		distance: distanceTo(start, end, t),
		active: active.includes(id)
	}));

/** Run the planner repeatedly, applying its own output, until it stops changing. */
function settle(t: number, active: string[], rounds = 8): string[] {
	let current = [...active];
	for (let i = 0; i < rounds; i++) {
		const plan = planReels(layout(t, current), OPTS);
		if (!plan.arm.length && !plan.release.length) return current;
		current = current.filter((id) => !plan.release.includes(id)).concat(plan.arm);
	}
	return current;
}

describe('planReels', () => {
	it('arms the reel on screen', () => {
		expect(planReels(layout(positionOf('b', 100)), OPTS).arm).toContain('b');
	});

	it('never exceeds the decoder budget', () => {
		// Hardware decoder handles are exhaustible and fail silently, so this is a
		// hard ceiling rather than a hint.
		for (let t = 0; t < LOOP; t += 37) {
			expect(settle(t, []).length).toBeLessThanOrEqual(OPTS.maxActive);
		}
	});

	it('leaves a reel inside the hysteresis gap alone', () => {
		// A reel 350 away sits between armReach and releaseReach: too far to arm,
		// too near to release. With a single shared threshold this is the distance
		// that arms and releases on alternate frames forever. Budget pressure is
		// removed on purpose: losing a slot to a nearer reel is eviction, not the
		// release band.
		const roomy = { ...OPTS, maxActive: 8 };
		const entries = (active: boolean) => [
			{ id: 'near', distance: 0, active: true },
			{ id: 'gap', distance: 350, active }
		];
		expect(planReels(entries(false), roomy).arm).not.toContain('gap');
		expect(planReels(entries(true), roomy).release).not.toContain('gap');
	});

	it('releases only once genuinely far away', () => {
		const roomy = { ...OPTS, maxActive: 8 };
		const at = (distance: number) => [
			{ id: 'near', distance: 0, active: true },
			{ id: 'far', distance, active: true }
		];
		expect(planReels(at(300), roomy).release).not.toContain('far');
		expect(planReels(at(500), roomy).release).toContain('far');
	});

	it('lets a nearer reel evict one beyond the margin even inside the release band', () => {
		// Deep in c with a (450 behind) and c live on a budget of two, b and d are
		// 150 away: the farther of the live pair goes.
		const plan = planReels(layout(positionOf('c', 150), ['a', 'c']), OPTS);
		expect(plan.release).toContain('a');
		expect(plan.release).not.toContain('c');
	});

	it('evicts the farthest reel when the budget is full', () => {
		// Deep in d with a and b live: a is farthest.
		const plan = planReels(layout(positionOf('d', 150), ['a', 'b']), OPTS);
		expect(plan.release).toContain('a');
		expect(plan.arm).toContain('d');
	});

	it('never evicts a reel that is closer than the candidate', () => {
		// Otherwise two reels at similar distance take turns evicting each other
		// and neither ever finishes loading. Deep in c with c and d live: b, behind,
		// is exactly as near as d, so it may not take d's slot.
		const plan = planReels(layout(positionOf('c', 150), ['c', 'd']), OPTS);
		for (const id of plan.release) {
			expect(['c', 'd']).not.toContain(id);
		}
	});

	it('is stable: a settled set produces no further work', () => {
		const probes = [
			0,
			100,
			positionOf('b', 150),
			positionOf('c', -10),
			positionOf('e', 100),
			LOOP - 10
		];
		for (const t of probes) {
			const settled = settle(t, []);
			const plan = planReels(layout(t, settled), OPTS);
			expect(plan.arm).toEqual([]);
			expect(plan.release).toEqual([]);
		}
	});

	it('does not thrash when scrubbing back and forth across a boundary', () => {
		// The failure this guards against is a decoder being torn down and rebuilt
		// every frame while the visitor wiggles the wheel on a reel edge.
		const edge = positionOf('c');
		let active = settle(edge, []);
		let churn = 0;
		for (let i = 0; i < 40; i++) {
			const t = edge + (i % 2 === 0 ? 6 : -6);
			const plan = planReels(layout(t, active), OPTS);
			churn += plan.arm.length + plan.release.length;
			active = active.filter((id) => !plan.release.includes(id)).concat(plan.arm);
		}
		expect(churn).toBe(0);
	});

	it('holds both reels of a boundary live', () => {
		const settled = settle(positionOf('c'), []);
		expect(settled).toContain('b');
		expect(settled).toContain('c');
	});

	it('measures across the loop seam', () => {
		// Just into a, f ended moments ago round the seam.
		const entries = layout(10);
		expect(entries.find((e) => e.id === 'f')!.distance).toBe(10);
	});
});

describe('planKey', () => {
	it('is the same inside one step and different across the arm and release thresholds', () => {
		expect(planKey(12, false, true, OPTS)).toBe(planKey(17, false, true, OPTS));
		expect(planKey(12, false, true, OPTS)).not.toBe(planKey(22, false, true, OPTS));
		expect(planKey(OPTS.armReach - 1, false, true, OPTS)).not.toBe(
			planKey(OPTS.armReach, false, true, OPTS)
		);
		expect(planKey(OPTS.releaseReach, true, true, OPTS)).not.toBe(
			planKey(OPTS.releaseReach + 1, true, true, OPTS)
		);
	});

	it('ignores distance beyond the release reach, where only active matters', () => {
		expect(planKey(500, true, true, OPTS)).toBe(planKey(900, true, true, OPTS));
		expect(planKey(500, true, true, OPTS)).not.toBe(planKey(500, false, true, OPTS));
	});

	it('folds every ineligible reel to one key', () => {
		expect(planKey(0, false, false, OPTS)).toBe(planKey(700, true, false, OPTS));
		expect(planKey(0, false, false, OPTS)).not.toBe(planKey(0, false, true, OPTS));
	});

	it('gating the planner on key changes lands every decision within one step of running it every frame', () => {
		// Two laps in half-vh steps, two planners side by side: A runs every step,
		// B only when one of its reels' keys changed. B may run late by at most one
		// step of scroll, never exceeds the budget, issues the same arms, and ends
		// on the same set, while running a fraction as often.
		const activeA = new Set<string>();
		const activeB = new Set<string>();
		const keys = new Map<string, number>();
		const armsA = new Map<string, number[]>();
		const armsB = new Map<string, number[]>();
		const record = (into: Map<string, number[]>, id: string, t: number) => {
			const list = into.get(id) ?? [];
			list.push(t);
			into.set(id, list);
		};
		let steps = 0;
		let runsB = 0;
		for (let t = 0; t <= 2 * LOOP; t += 0.5) {
			steps++;
			const planA = planReels(layout(t, [...activeA]), OPTS);
			for (const id of planA.release) activeA.delete(id);
			for (const id of planA.arm) {
				activeA.add(id);
				record(armsA, id, t);
			}

			const entries = layout(t, [...activeB]);
			let changed = false;
			for (const entry of entries) {
				const key = planKey(entry.distance, entry.active, true, OPTS);
				if (keys.get(entry.id) !== key) {
					keys.set(entry.id, key);
					changed = true;
				}
			}
			if (changed) {
				runsB++;
				const planB = planReels(entries, OPTS);
				for (const id of planB.release) activeB.delete(id);
				for (const id of planB.arm) {
					activeB.add(id);
					record(armsB, id, t);
				}
			}
			expect(activeB.size).toBeLessThanOrEqual(OPTS.maxActive);
		}

		expect([...armsB.keys()].sort()).toEqual([...armsA.keys()].sort());
		for (const [id, timesA] of armsA) {
			const timesB = armsB.get(id) ?? [];
			expect(timesB.length).toBe(timesA.length);
			timesA.forEach((tA, i) => {
				expect(timesB[i]).toBeGreaterThanOrEqual(tA);
				expect(timesB[i] - tA).toBeLessThanOrEqual(OPTS.step);
			});
		}
		expect([...activeB].sort()).toEqual([...activeA].sort());
		// The point of the gate: the planner ran on a small fraction of the steps.
		expect(runsB).toBeLessThan(steps / 10);
		expect(runsB).toBeGreaterThan(0);
	});
});

describe('arrivalTimes', () => {
	let clock: number;
	const at = (floor: number, smooth = 0) => arrivalTimes({ floor, smooth, now: () => clock });
	/** Advance `ms` and report the gaps for that frame. */
	const frame = (a: ReturnType<typeof at>, ms: number, gaps: Record<string, number>) => {
		clock += ms;
		return a.of(gaps);
	};

	beforeEach(() => {
		clock = 0;
	});

	it('reads a standstill as the floor, so the reaches keep working when nothing moves', () => {
		const a = at(400);
		// First frame has nothing to derive a speed from, and neither does a
		// frame that repeats the same gaps.
		expect(a.of({ hero: 0, solar: 200, rail: 800 })).toEqual({
			hero: 0,
			solar: 500,
			rail: 2000
		});
		expect(frame(a, 16, { hero: 0, solar: 200, rail: 800 })).toEqual({
			hero: 0,
			solar: 500,
			rail: 2000
		});
	});

	it('divides by the speed the gap is actually closing at', () => {
		const a = at(400);
		a.of({ solar: 1000 });
		// 100 units in 50 ms is 2000/s, five times the floor: 900 units away is
		// 450 ms out rather than the 2250 ms the gap alone would say.
		expect(frame(a, 50, { solar: 900 }).solar).toBeCloseTo(450, 6);
		expect(frame(a, 50, { solar: 800 }).solar).toBeCloseTo(400, 6);
	});

	it('reads a reel being left behind as no faster than the floor', () => {
		const a = at(400);
		a.of({ solar: 200 });
		// Receding at 2000/s. The gap grew, so the arrival grew with it, but the
		// negative speed is floored rather than used.
		expect(frame(a, 50, { solar: 300 }).solar).toBeCloseTo(750, 6);
		expect(frame(a, 50, { solar: 400 }).solar).toBeCloseTo(1000, 6);
	});

	it('smooths the speed by default, so one noisy frame does not decide a plan', () => {
		const raw = at(400);
		const smoothed = arrivalTimes({ floor: 400, now: () => clock });
		raw.of({ solar: 1000 });
		smoothed.of({ solar: 1000 });
		clock += 16;
		const jolt = { solar: 900 };
		// Same frame, same jolt: the smoothed estimate has barely moved off the
		// floor while the raw one has taken the whole 6250/s at face value.
		expect(raw.of(jolt).solar).toBeCloseTo(144, 0);
		expect(smoothed.of(jolt).solar).toBeGreaterThan(1000);
		// It converges on the raw answer if the speed holds.
		let last = Infinity;
		for (let gap = 800; gap > 200; gap -= 100) {
			clock += 16;
			last = smoothed.of({ solar: gap }).solar;
		}
		expect(last).toBeLessThan(100);
	});

	it('reads no speed across a stall, so waking to a jump is not a fling', () => {
		const a = at(400);
		a.of({ solar: 1000 });
		// 400 ms later the tab is back and the reel is 900 units nearer. That is
		// not travel anyone made, so it reports on the gap alone.
		expect(frame(a, 400, { solar: 100 }).solar).toBeCloseTo(250, 6);
	});

	it('keeps 0 at 0 and anything unmeasurable at Infinity', () => {
		const a = at(400);
		expect(a.of({ hero: 0, gone: Number.NaN, far: Infinity, back: -50 })).toEqual({
			hero: 0,
			gone: Infinity,
			far: Infinity,
			back: 0
		});
	});

	it('forgets on reset, and forgets a reel that stops being reported', () => {
		const a = at(400);
		a.of({ solar: 1000 });
		expect(frame(a, 50, { solar: 900 }).solar).toBeCloseTo(450, 6);

		a.reset();
		// Nothing to measure against again: back to the floor.
		expect(frame(a, 50, { solar: 800 }).solar).toBeCloseTo(2000, 6);

		frame(a, 50, { solar: 700 });
		frame(a, 50, {}); // dropped from the pool
		expect(frame(a, 50, { solar: 600 }).solar).toBeCloseTo(1500, 6);
	});

	it('refuses a floor that is not a positive speed', () => {
		expect(() => arrivalTimes({ floor: 0 })).toThrow(/E11\b/);
		expect(() => arrivalTimes({ floor: -1 })).toThrow(/E11\b/);
		expect(() => arrivalTimes({ floor: Number.NaN })).toThrow(/E11\b/);
	});
});
