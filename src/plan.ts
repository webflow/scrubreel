import { fail } from './log';

export interface ReelPlanEntry {
	id: string;
	/** Distance from the scroll position to the reel. 0 inside it. */
	distance: number;
	/** Whether it currently holds a decoder. */
	active: boolean;
}

export interface ReelPlanOptions {
	/** Arm once within this distance. `ReelPool` default: one screen height, in pixels. */
	armReach: number;
	/**
	 * A live reel beyond this is released. Nearer, it keeps its decoder unless a closer reel evicts
	 * it (`evictMargin`). Must exceed `armReach`. `ReelPool` default: twice it. In a `ReelPool`
	 * with `evictMargin` left unset, it must exceed 1.9 × `armReach`.
	 */
	releaseReach: number;
	/** The most decoders the planner arms at once. `ReelPool` default: 2. */
	maxActive: number;
	/**
	 * How much closer a candidate must be, in the distances' unit, before it may evict a live reel.
	 * Must be under `releaseReach - armReach`, which `ReelPool` checks. `ReelPool` default: 0.9 of
	 * `armReach`.
	 */
	evictMargin: number;
	/**
	 * Coarseness of the distance `planKey` compares, in the distances' unit. Must be positive, and
	 * well under `evictMargin`. `ReelPool` default: 0.04 of `armReach`.
	 */
	step: number;
}

/** What `planReels` decides: the ids to arm and the ids to release. */
export interface ReelPlan {
	arm: string[];
	release: string[];
}

/**
 * Everything `planReels` can react to for one reel, folded to one integer. A frame whose keys all
 * match the previous frame's cannot change the plan (up to the `step` quantisation), so `planReels`
 * need not run. `eligible`: false for a reel left out of the entries, as a failed one is.
 */
export function planKey(
	distance: number,
	active: boolean,
	eligible: boolean,
	options: ReelPlanOptions
): number {
	if (!eligible) return -1;
	const band = distance < options.armReach ? 0 : distance > options.releaseReach ? 2 : 1;
	const quantum = band === 2 ? 0 : Math.floor(distance / options.step);
	return (active ? 1 : 0) | (band << 1) | (quantum << 3);
}

/**
 * Decide which reels should hold a decoder, given how far each is from the visitor. Pure and
 * unit-free: `distance` is whatever monotone measure the caller has (px, vh, sections, seconds to
 * the reel), and every threshold is in the same unit.
 */
export function planReels(entries: ReelPlanEntry[], options: ReelPlanOptions): ReelPlan {
	const { armReach, releaseReach, maxActive, evictMargin } = options;

	const release = new Set(
		entries.filter((e) => e.active && e.distance > releaseReach).map((e) => e.id)
	);

	const live = entries.filter((e) => e.active && !release.has(e.id));
	const arm: string[] = [];

	const candidates = entries
		.filter((e) => !e.active && e.distance < armReach)
		.sort((a, b) => a.distance - b.distance);

	for (const candidate of candidates) {
		if (live.length >= maxActive) {
			const farthest = [...live].sort((a, b) => b.distance - a.distance)[0];
			if (!farthest || farthest.distance <= candidate.distance + evictMargin) break;
			release.add(farthest.id);
			live.splice(live.indexOf(farthest), 1);
		}
		arm.push(candidate.id);
		live.push(candidate);
	}

	return { arm, release: [...release] };
}

/** The default `ArrivalOptions.smooth`, in seconds. */
export const DEFAULT_ARRIVAL_SMOOTH = 0.15;

const MAX_STEP = 0.1;

export interface ArrivalOptions {
	/**
	 * The slowest closing speed the estimate will assume, in whatever unit the gaps are measured
	 * in, per second. Must be positive. A standstill reads as this speed. Pick roughly the slowest
	 * scroll you want to plan for, say a leisurely read.
	 */
	floor: number;
	/**
	 * Seconds of smoothing on the speed estimate. Default `DEFAULT_ARRIVAL_SMOOTH`; 0 uses the raw
	 * frame-to-frame speed.
	 */
	smooth?: number;
	/** Clock in ms, for tests. Default `performance.now`. */
	now?: () => number;
}

export interface Arrivals {
	/**
	 * This frame's gaps as milliseconds until the visitor arrives, ready for `ReelPool.update`.
	 * Call it once per frame, with every reel: one left out is forgotten. A gap of 0 stays 0, and
	 * one that is not a finite number stays `Infinity`.
	 */
	of(gaps: Record<string, number>): Record<string, number>;
	/**
	 * Forget the speeds and the previous frame's gaps. For a jump the estimate would otherwise read
	 * as a fling: an anchor link, a restored scroll position, a re-layout that moves every reel.
	 */
	reset(): void;
}

/**
 * Distances measured in time rather than in space. Hand this the gaps you already measure and it
 * divides each by the speed that gap is closing at, floored so a standstill still behaves. Speed is
 * read per reel, from its own gap. A reel the visitor is moving away from reads as the floor speed,
 * once the smoothing has caught up with the turn. Throws unless `floor` is a positive number.
 *
 * ```ts
 * const arrival = arrivalTimes({ floor: 400 }); // px/s: a slow read
 * // every frame, with the gaps you were passing before:
 * pool.update(arrival.of({ hero: 0, solar: 180, rail: 520 }));
 * ```
 *
 * The pool's reaches are then in milliseconds: `armReach: 250` is "arm anything I will reach within
 * a quarter second", and `step` and `evictMargin` follow the same unit.
 */
export function arrivalTimes(options: ArrivalOptions): Arrivals {
	const { floor } = options;
	if (!(floor > 0)) {
		throw fail('E11', floor);
	}
	const tau = options.smooth ?? DEFAULT_ARRIVAL_SMOOTH;
	const clock = options.now ?? (() => performance.now());

	let last: number | null = null;
	const previous = new Map<string, number>();
	const speed = new Map<string, number>();

	return {
		of(gaps: Record<string, number>): Record<string, number> {
			const t = clock();
			const elapsed = last === null ? 0 : (t - last) / 1000;
			last = t;
			const travelled = elapsed > 0 && elapsed <= MAX_STEP;
			const alpha = tau > 0 ? 1 - Math.exp(-elapsed / tau) : 1;

			const out: Record<string, number> = {};
			const seen = new Set<string>();
			for (const id of Object.keys(gaps)) {
				seen.add(id);
				const raw = gaps[id];
				const gap = Number.isFinite(raw) ? Math.max(0, raw) : Infinity;
				const before = previous.get(id);
				previous.set(id, gap);

				let closing = speed.get(id) ?? 0;
				if (travelled && before !== undefined && Number.isFinite(before) && gap !== Infinity) {
					const instant = (before - gap) / elapsed;
					closing += (instant - closing) * alpha;
					speed.set(id, closing);
				}

				out[id] = gap === Infinity ? Infinity : (gap / Math.max(closing, floor)) * 1000;
			}
			for (const id of previous.keys()) if (!seen.has(id)) previous.delete(id);
			for (const id of speed.keys()) if (!seen.has(id)) speed.delete(id);
			return out;
		},

		reset(): void {
			last = null;
			previous.clear();
			speed.clear();
		}
	};
}
