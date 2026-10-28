import { markerRange } from './container';
import type { Reel } from './handle';
import { fail } from './log';
import { frameOf, marker, type FrameTarget } from './markers';
import type { Scrubreel } from './scrubreel';

export { frameOf, marker, markerAt } from './markers';
export type { FrameTarget } from './markers';

export interface CueEvent {
	/** The frame now shown. */
	frame: number;
	/** Which way the picture moved to get here. */
	direction: 1 | -1;
}

export interface CueRangeHandlers {
	enter?: (event: CueEvent) => void;
	exit?: (event: CueEvent) => void;
}

/** A marker name, which is its own range, or two frames or marker names. */
export type CueRange = string | { start: FrameTarget; end: FrameTarget };

type Bind = (reel: Reel) => () => void;

const eventOf = (frame: number, previous: number | null): CueEvent => ({
	frame,
	direction: previous !== null && frame < previous ? -1 : 1
});

function bindCue(at: FrameTarget, fn: (event: CueEvent) => void): Bind {
	return (reel) =>
		reel.on('shown', (shown, previous) => {
			let target: number;
			try {
				target = frameOf(reel, at);
			} catch {
				return;
			}
			const wasBefore = previous === null ? shown !== target : previous < target;
			const isBefore = shown < target;
			if (wasBefore !== isBefore || (previous === null && shown === target)) {
				fn(eventOf(shown, previous));
			}
		});
}

function bindRange(range: CueRange, handlers: CueRangeHandlers): Bind {
	return (reel) => {
		const bounds = (): [number, number] | null => {
			try {
				if (typeof range === 'string') {
					const found = marker(reel, range);
					return found ? markerRange(found) : null;
				}
				const a = frameOf(reel, range.start);
				const b = frameOf(reel, range.end);
				return a <= b ? [a, b] : [b, a];
			} catch {
				return null;
			}
		};
		const holds = (frame: number) => {
			const span = bounds();
			return span !== null && frame >= span[0] && frame <= span[1];
		};
		let inside = reel.shownFrame !== null && holds(reel.shownFrame);
		return reel.on('shown', (shown, previous) => {
			if (!bounds()) return;
			const now = holds(shown);
			if (now && !inside) handlers.enter?.(eventOf(shown, previous));
			else if (!now && inside) handlers.exit?.(eventOf(shown, previous));
			inside = now;
		});
	};
}

function attach(target: Reel | Scrubreel, id: string | undefined, bind: Bind): () => void {
	if (!('pool' in target)) return bind(target);
	const reels = target;
	const ids = reels.ids;
	const key = id ?? (ids.length === 1 ? ids[0] : undefined);
	if (key === undefined) {
		throw fail('E15', ids.join(','));
	}
	if (!ids.includes(key)) throw fail('E16', key);
	let off: (() => void) | null = null;
	const follow = (reel: Reel | null) => {
		off?.();
		off = reel ? bind(reel) : null;
	};
	follow(reels.reel(key));
	const offArm = reels.pool.on('arm', (armed, reel) => {
		if (armed === key) follow(reel);
	});
	const offRelease = reels.pool.on('release', (released) => {
		if (released === key) follow(null);
	});
	return () => {
		offArm();
		offRelease();
		follow(null);
	};
}

/**
 * Fire `fn` when the shown frame moves from before `at` to `at` or past it, or back from there to
 * before it. The first frame shown counts as arriving from before the start, and so does the first
 * after `invalidate()`, `repaint()` or a worker failover, so a cue at or behind that frame fires
 * again. A marker name the reel does not have never fires. Returns an unsubscribe.
 *
 * On a `Scrubreel`, the cue outlives the decoder: it is bound again whenever the reel is re-armed,
 * whose first frame is a crossing like any other. A handler that must not repeat should carry its
 * own latch. `id` may be omitted while the `Scrubreel` holds one reel.
 */
export function cue(target: Reel, at: FrameTarget, fn: (event: CueEvent) => void): () => void;
export function cue(target: Scrubreel, at: FrameTarget, fn: (event: CueEvent) => void): () => void;
export function cue(
	target: Scrubreel,
	id: string,
	at: FrameTarget,
	fn: (event: CueEvent) => void
): () => void;
export function cue(target: Reel | Scrubreel, ...args: unknown[]): () => void {
	const [id, at, fn] = args.length === 3 ? args : [undefined, ...args];
	return attach(
		target,
		id as string | undefined,
		bindCue(at as FrameTarget, fn as (event: CueEvent) => void)
	);
}

/**
 * `enter` when the shown frame moves into `range`, `exit` when it leaves. A marker name is its
 * range. Bound while the shown frame is already inside, it starts inside and `enter` does not fire.
 * Returns an unsubscribe.
 *
 * On a `Scrubreel` it outlives the decoder, as `cue` does, but not as a pair: a re-armed reel
 * starts outside every range, so `enter` fires again if its first frame is inside, and a range
 * left while the reel had no decoder gets no `exit`.
 */
export function cueRange(target: Reel, range: CueRange, handlers: CueRangeHandlers): () => void;
export function cueRange(
	target: Scrubreel,
	range: CueRange,
	handlers: CueRangeHandlers
): () => void;
export function cueRange(
	target: Scrubreel,
	id: string,
	range: CueRange,
	handlers: CueRangeHandlers
): () => void;
export function cueRange(target: Reel | Scrubreel, ...args: unknown[]): () => void {
	const [id, range, handlers] = args.length === 3 ? args : [undefined, ...args];
	return attach(
		target,
		id as string | undefined,
		bindRange(range as CueRange, handlers as CueRangeHandlers)
	);
}
