/**
 * The byte map: which of a file's bytes are down, and where the scrub stands
 * among them. Grey is bytes from the front, red the seek island, the tick the
 * frame asked for. Every figure is a fraction of the file, so a bar of any
 * width draws it.
 */
import type { Reel, ReelDiagnostics, ReelFrameMeta } from '@webflow/scrubreel';

export interface ByteMap {
	/** Bytes from the front. */
	prefix: number;
	/** The seek island's first byte and its last, or null when no seek ran. */
	island: readonly [from: number, to: number] | null;
	/** The frame asked for, or null when none is. */
	tick: number | null;
}

/** A file's frame table and size, from a load that had them, for one that does not yet. */
export interface KnownFile {
	frames: ReelFrameMeta[];
	total: number;
}

/**
 * Read the map off a live reel and its diagnostics: `inspect()` for an exact
 * one, or the handle's own snapshot for the last one the decoder sent.
 */
export function readByteMap(
	reel: Reel,
	d: ReelDiagnostics,
	known: KnownFile | null = null
): ByteMap {
	const total = d.totalBytes ?? known?.total ?? 0;
	const frames = reel.header?.frames ?? known?.frames ?? [];
	const at = (bytes: number) => (total ? bytes / total : 0);
	const endOf = (i: number) => (frames[i] ? frames[i].o + frames[i].l : 0);
	// Until the header is in nothing is decodable, but the body is arriving
	// from byte 0, so the bytes down so far are the bar.
	const prefix = !reel.header
		? d.loadedBytes
		: d.decodableThrough >= 0
			? endOf(d.decodableThrough)
			: 0;
	const from = d.islandFrom >= 0 ? (frames[d.islandFrom]?.o ?? 0) : 0;
	const to = d.islandThrough >= d.islandFrom && d.islandFrom >= 0 ? endOf(d.islandThrough) : 0;
	// The handle knows the request while it is still parked for the decoder.
	const requested = reel.requestedFrame;
	return {
		prefix: at(prefix),
		island: to > from ? [at(from), at(to)] : null,
		tick: requested !== null && frames[requested] ? at(frames[requested].o) : null
	};
}

const drawn = new WeakMap<HTMLElement, string>();

/** Draw a map on a `.bars` box. Written only when it changes, so a bar at rest never repaints. */
export function drawByteMap(bars: HTMLElement, map: ByteMap): void {
	const pct = (n: number) => `${n * 100}%`;
	const html =
		`<div class="prefix" style="left:0;width:${pct(map.prefix)}"></div>` +
		(map.island
			? `<div class="island" style="left:${pct(map.island[0])};width:${pct(map.island[1] - map.island[0])}"></div>`
			: '') +
		(map.tick !== null ? `<div class="req" style="left:${pct(map.tick)}"></div>` : '');
	if (drawn.get(bars) === html) return;
	drawn.set(bars, html);
	bars.innerHTML = html;
}
