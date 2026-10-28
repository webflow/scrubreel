import { markerRange, type ReelMarker } from './container';
import type { Reel } from './handle';
import { fail } from './log';

/** A frame or a marker name. */
export type FrameTarget = number | string;

/** The marker named `name` in the reel's header, or null: always null before `ready`. */
export function marker(reel: Reel, name: string): ReelMarker | null {
	return reel.header?.markers?.find((m) => m.name === name) ?? null;
}

/**
 * A frame index from a frame or a marker name (its start). Throws on an unknown marker, which
 * before `ready` is every marker.
 */
export function frameOf(reel: Reel, target: FrameTarget): number {
	if (typeof target === 'number') return target;
	const found = marker(reel, target);
	if (!found) throw fail('E10', target, reel.url);
	return markerRange(found)[0];
}

/** The marker whose range holds `frame`, else the nearest one before it, else null. */
export function markerAt(reel: Reel, frame: number): ReelMarker | null {
	let best: ReelMarker | null = null;
	for (const m of reel.header?.markers ?? []) {
		const [start, end] = markerRange(m);
		if (frame >= start && frame <= end) return m;
		if (start <= frame && (!best || start > markerRange(best)[0])) best = m;
	}
	return best;
}
