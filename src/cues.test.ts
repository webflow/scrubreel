/**
 * `@webflow/scrubreel/cues`: marker lookups and cues on a reel, and cues on a `Scrubreel` that outlive its
 * decoders, on a main-thread session over mounted fake reels.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cue, cueRange, frameOf, marker, markerAt } from './cues';
import { createSession } from './index';
import { Scrubreel, type ScrubreelOptions } from './scrubreel';
import type { ReelSession } from './session';
import { fakeReel, installFakeWebCodecs, mountReel, settle } from './testing';

/** Distances for the budgeted test. The defaults are cut from a screen there is none of here. */
const REACH = { armReach: 260, releaseReach: 480, evictMargin: 60, step: 20 };

const MARKERS = [
	{ name: 'open', start: 4, end: 7 },
	{ name: 'dock', start: 9 }
];

let restore: () => void;
let session: ReelSession;
let made: Scrubreel[];
let urls = 0;

beforeEach(() => {
	restore = installFakeWebCodecs();
	made = [];
	session = createSession({ mode: 'main', logger: null });
});

afterEach(() => {
	for (const one of made) one.dispose();
	session.dispose();
	restore();
});

async function opened() {
	const url = `test://cues/${urls++}.reel`;
	const frames: number[] = [];
	mountReel(session, url, fakeReel({ frameCount: 12, gop: 4, markers: MARKERS }));
	const reel = session.open(url, { onFrame: (_f, i) => frames.push(i) });
	await reel.ready;
	return { reel, frames };
}

/** A reel whose bytes are already in the cache, so arming needs no network. */
function mounted(id: string): string {
	const url = `test://cues/${id}-${urls++}.reel`;
	mountReel(
		session,
		url,
		fakeReel({ frameCount: 12, gop: 4, markers: [{ name: 'middle', start: 6 }] })
	);
	return url;
}

/** Every Scrubreel a test makes is disposed with it, whatever the test does next. */
function scrubreel(options: ScrubreelOptions): Scrubreel {
	const one = new Scrubreel({ session, visibility: null, logger: null, ...options });
	made.push(one);
	return one;
}

describe('marker lookups', () => {
	it('read the header markers and resolve names to frames', async () => {
		const { reel, frames } = await opened();
		expect(reel.header?.markers).toEqual(MARKERS);
		expect(marker(reel, 'dock')).toEqual({ name: 'dock', start: 9 });
		expect(marker(reel, 'nope')).toBeNull();
		expect(frameOf(reel, 'open')).toBe(4);
		expect(frameOf(reel, 6)).toBe(6);
		expect(() => frameOf(reel, 'nope')).toThrow(/E10 nope/);
		expect(markerAt(reel, 5)?.name).toBe('open');
		expect(markerAt(reel, 8)?.name).toBe('open'); // nearest before
		expect(markerAt(reel, 11)?.name).toBe('dock');
		expect(markerAt(reel, 2)).toBeNull();
		reel.setFrame(frameOf(reel, 'dock'));
		expect(frames).toEqual([9]);
	});
});

describe('cues on a reel', () => {
	it('a point cue fires on landing and on crossing, in either direction', async () => {
		const { reel } = await opened();
		const hits: string[] = [];
		const off = cue(reel, 6, (e) => hits.push(`${e.frame}:${e.direction}`));
		reel.setFrame(2);
		reel.setFrame(6); // landed on it
		reel.setFrame(11); // stayed past it: no event
		reel.setFrame(3); // crossed back
		reel.setFrame(10); // crossed forward without landing
		expect(hits).toEqual(['6:1', '3:-1', '10:1']);
		off();
		reel.setFrame(0);
		expect(hits).toHaveLength(3);
	});

	it('a marker cue takes the marker start; a range cue enters and exits', async () => {
		const { reel } = await opened();
		const log: string[] = [];
		cue(reel, 'dock', (e) => log.push(`dock@${e.frame}`));
		cueRange(reel, 'open', {
			enter: (e) => log.push(`in@${e.frame}`),
			exit: (e) => log.push(`out@${e.frame}`)
		});
		cueRange(reel, { start: 10, end: 11 }, { enter: () => log.push('tail') });
		reel.setFrame(0);
		reel.setFrame(5); // into open
		reel.setFrame(6); // still inside: nothing
		reel.setFrame(8); // out of open
		reel.setFrame(11); // crossed dock, into the tail range
		reel.setFrame(3); // back across dock, out of the tail range (no exit handler), not into open (3 < 4)
		expect(log).toEqual(['in@5', 'out@8', 'dock@11', 'tail', 'dock@3']);
	});

	it('a range bound while the shown frame is inside starts inside', async () => {
		const { reel } = await opened();
		reel.setFrame(5);
		const log: string[] = [];
		cueRange(reel, 'open', {
			enter: () => log.push('in'),
			exit: () => log.push('out')
		});
		reel.setFrame(6);
		reel.setFrame(8);
		expect(log).toEqual(['out']);
	});

	it('an unknown marker cue is inert rather than fatal', async () => {
		const { reel } = await opened();
		const fn = vi.fn();
		cue(reel, 'nope', fn);
		cueRange(reel, 'nope', { enter: fn });
		reel.setFrame(5);
		reel.setFrame(9);
		expect(fn).not.toHaveBeenCalled();
	});
});

describe('cues on a Scrubreel', () => {
	it('re-registers a cue on the reel that carried it, across a release', async () => {
		const crossed: number[] = [];
		const reels = scrubreel({
			reels: [
				{ id: 'a', url: mounted('a'), onFrame: () => {} },
				{ id: 'b', url: mounted('b'), onFrame: () => {} }
			],
			maxActive: 1,
			...REACH
		});
		// The event reports the frame now shown, not the marker's own.
		cue(reels, 'a', 'middle', ({ direction }) => crossed.push(direction));

		reels.update({ a: 0, b: 900 });
		reels.setProgress('a', 1);
		await settle(20);
		expect(crossed).toEqual([1]);

		// Away, so "a" loses its decoder and the registration with it.
		reels.update({ a: 900, b: 0 });
		await settle(20);
		expect(reels.reel('a')).toBeNull();

		// Back again on a fresh decoder, re-armed on the frame the scroll left it
		// at. Its first frame is past the marker, so it counts as a forward
		// crossing exactly as the first arm did, and the cue is live from there:
		// scrubbed back, then forward again.
		reels.update({ a: 0, b: 900 });
		await settle(20);
		expect(crossed).toEqual([1, 1]);
		reels.setProgress('a', 0);
		await settle(20);
		reels.setProgress('a', 1);
		await settle(20);
		expect(crossed).toEqual([1, 1, -1, 1]);
	});

	it('stops re-registering a cue once it is dropped', async () => {
		const crossed: number[] = [];
		const reels = scrubreel({ reels: { url: mounted('solo'), onFrame: () => {} } });
		const off = cue(reels, 'middle', ({ direction }) => crossed.push(direction));
		reels.setProgress(1);
		await settle(20);
		expect(crossed).toEqual([1]);

		off();
		reels.setProgress(0);
		await settle(20);
		reels.setProgress(1);
		await settle(20);
		expect(crossed).toEqual([1]);
	});

	it('needs an id among several reels, and one it holds', () => {
		const reels = scrubreel({
			reels: [
				{ id: 'a', url: mounted('a'), onFrame: () => {} },
				{ id: 'b', url: mounted('b'), onFrame: () => {} }
			]
		});
		expect(() => cue(reels, 'middle', () => {})).toThrow(/E15 a,b/);
		expect(() => cueRange(reels, 'zzz', 'middle', {})).toThrow(/E16 zzz/);
	});
});
