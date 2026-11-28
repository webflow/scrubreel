/**
 * The seek state machine, against a scripted decoder. See `FakeVideoDecoder`
 * in ./testing for the three behaviors it models.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ReelDecoder } from './decoder';
import { SourceCache } from './source';
import {
	controlledBody,
	FakeVideoDecoder,
	fakeReel,
	goodTail,
	installFakeWebCodecs,
	rangeServer,
	settle,
	FakeVideoFrame,
	type FakeReel
} from './testing';

let cache: SourceCache;
let restoreWebCodecs: () => void;

let urls = 0;

/** Bring a ReelDecoder up over a fully-loaded fake file. */
async function armed(
	file: FakeReel = fakeReel({ frameCount: 12, gop: 4, frameLen: 100 }),
	options: Partial<ConstructorParameters<typeof ReelDecoder>[1]> = {},
	{ finish = true, hold }: { finish?: boolean; hold?: () => boolean } = {}
) {
	const url = `test://af/frame/${urls++}`;
	const body = controlledBody(file.bytes);
	cache.openWith(url, undefined, body.input, goodTail(file));
	if (finish) body.finish();
	else body.feed(1); // header resolves off the tail either way
	const frames: number[] = [];
	const af = new ReelDecoder(
		url,
		{
			process: (frame) => frames.push(frame.timestamp / 41708),
			...options
		},
		{ cache, hold }
	);
	await af.ready;
	const decoder = FakeVideoDecoder.last;
	return { af, decoder, frames, body, file, url };
}

beforeEach(() => {
	vi.useFakeTimers();
	restoreWebCodecs = installFakeWebCodecs();
	cache = new SourceCache();
});

afterEach(() => {
	vi.useRealTimers();
	restoreWebCodecs();
});

describe('readiness', () => {
	it('resolves once header and decoder are up, before the download completes', async () => {
		const file = fakeReel({ frameCount: 12, gop: 4, frameLen: 100 });
		const { af, decoder } = await armed(file, {}, { finish: false });
		expect(af.frameCount).toBe(12);
		expect(decoder.state).toBe('configured');
		expect(decoder.configures).toBe(1);
		expect(af.diagnostics.totalBytes).toBe(file.bytes.byteLength);
	});

	it('rejects when no decoder config is supported, instead of hanging', async () => {
		FakeVideoDecoder.supported = () => false;
		const file = fakeReel();
		const url = `test://af/frame/${urls++}`;
		const body = controlledBody(file.bytes);
		cache.openWith(url, undefined, body.input, goodTail(file));
		body.finish();
		const af = new ReelDecoder(url, { process: () => {} }, { cache });
		await expect(af.ready).rejects.toThrow(/E5\b/);
		await expect(af.ready).rejects.toMatchObject({
			name: 'ReelError',
			code: 'E5',
			values: [file.header.codec]
		});
		expect(af.state).toBe('failed');
	});
});

describe('seeking', () => {
	it('first request decodes from the nearest key at or before the target', async () => {
		const { af, decoder, frames } = await armed();
		af.setFrame(5); // keys at 0,4,8
		expect(decoder.fed.map((f) => f.timestamp / 41708)).toEqual([4, 5]);
		expect(decoder.fed[0].type).toBe('key');
		expect(frames).toEqual([5]);
		expect(af.shownFrame).toBe(5);
	});

	it('forward continuation feeds only the gap, never a reset', async () => {
		const { af, decoder, frames } = await armed();
		af.setFrame(5);
		af.setFrame(6); // fed 4,5 → continue with 6 alone
		af.setFrame(10); // key 8 ahead of fed → jump to 8,9,10
		expect(decoder.fed.map((f) => f.timestamp / 41708)).toEqual([4, 5, 6, 8, 9, 10]);
		expect(decoder.configures).toBe(1);
		expect(decoder.resets).toBe(0);
		expect(frames).toEqual([5, 6, 10]);
	});

	it('repeat and in-flight requests are deduped', async () => {
		const { af, decoder } = await armed();
		af.setFrame(5);
		const fed = decoder.fed.length;
		af.setFrame(5);
		af.setFrame(5.2); // rounds to the same index
		expect(decoder.fed.length).toBe(fed);
	});

	it('backward seek under reset abandons the queue and reconfigures', async () => {
		FakeVideoDecoder.mode = 'queue';
		const { af, decoder, frames } = await armed(undefined, { backwardSeek: 'reset' });
		af.setFrame(5);
		expect(decoder.decodeQueueSize).toBe(2);
		af.setFrame(2);
		expect(decoder.resets).toBe(1);
		expect(decoder.configures).toBe(2);
		expect(decoder.fed.map((f) => f.timestamp / 41708)).toEqual([4, 5, 0, 1, 2]);
		decoder.deliver();
		expect(frames).toEqual([2]);
		expect(af.diagnostics.stats.dropped).toBe(2); // 0 and 1; 4/5 died in the reset
	});

	it('backward seek under resync feeds the key range on top of the queue', async () => {
		FakeVideoDecoder.mode = 'queue';
		const { af, decoder, frames } = await armed(undefined, { backwardSeek: 'resync' });
		af.setFrame(5);
		af.setFrame(2);
		expect(decoder.resets).toBe(0);
		expect(decoder.configures).toBe(1);
		expect(decoder.fed.map((f) => f.timestamp / 41708)).toEqual([4, 5, 0, 1, 2]);
		decoder.deliver();
		// 5, asked for first, lands with nothing on show and is shown on the way to 2. The frames
		// the two walks pass through (4, then 0 and 1) are dropped.
		expect(frames).toEqual([5, 2]);
		expect(af.diagnostics.stats.dropped).toBe(3);
	});

	it('a target overtaken by a newer request is shown as it lands, on the way to the newer one', async () => {
		FakeVideoDecoder.mode = 'queue';
		const { af, decoder, frames } = await armed();
		af.setFrame(5); // feeds 4,5
		af.setFrame(9); // two chunks queued already: 9 waits for the decoder
		expect(decoder.fed.map((f) => f.timestamp / 41708)).toEqual([4, 5]);
		decoder.deliver(2); // 4 passed through and dropped; 5 asked for, and on the way to 9
		expect(frames).toEqual([5]);
		expect(decoder.fed.map((f) => f.timestamp / 41708)).toEqual([4, 5, 8, 9]);
		decoder.deliver(); // 8 passed through, 9 lands
		expect(frames).toEqual([5, 9]);
		expect(af.diagnostics.stats.dropped).toBe(2);
	});

	it('a decoder behind the requests shows each frame asked for as it lands', async () => {
		FakeVideoDecoder.mode = 'queue';
		const { af, decoder, frames } = await armed();
		// Played: each frame asked for in turn, faster than the decoder answers.
		for (const index of [0, 1, 2, 3]) af.setFrame(index);
		expect(frames).toEqual([]);
		decoder.deliver();
		expect(frames).toEqual([0, 1, 2, 3]);
		expect(af.diagnostics.stats.dropped).toBe(0);
		expect(decoder.resets).toBe(0);
	});

	it('falling behind, it skips on to the next keyframe rather than decode the rest of a GOP', async () => {
		FakeVideoDecoder.mode = 'queue';
		const { af, decoder, frames } = await armed(); // keys at 0,4,8
		for (const index of [0, 1, 2, 3, 4, 5]) af.setFrame(index);
		// It took 0 and 1; the rest waited for it to catch up.
		expect(decoder.fed.map((f) => f.timestamp / 41708)).toEqual([0, 1]);
		decoder.deliver();
		// Caught up, it went on from 4, the keyframe of the frame asked for last: 2 and 3 were never decoded.
		expect(decoder.fed.map((f) => f.timestamp / 41708)).toEqual([0, 1, 4, 5]);
		expect(frames).toEqual([0, 1, 4, 5]);
		expect(decoder.resets).toBe(0);
		expect(decoder.configures).toBe(1);
	});

	it('turned back while behind, it shows what it was asked for in the order asked', async () => {
		FakeVideoDecoder.mode = 'queue';
		const { af, decoder, frames } = await armed();
		af.setFrame(4);
		decoder.deliver();
		expect(frames).toEqual([4]);
		for (const index of [5, 6, 7]) af.setFrame(index); // 5 and 6 fed, 7 waits
		af.setFrame(3); // back: the key range on top, and 7 is never fed
		expect(decoder.fed.map((f) => f.timestamp / 41708)).toEqual([4, 5, 6, 0, 1, 2, 3]);
		decoder.deliver();
		expect(frames).toEqual([4, 5, 6, 3]);
	});

	it('played round a loop, it shows the frames after the wrap as they land', async () => {
		FakeVideoDecoder.mode = 'queue';
		const { af, decoder, frames } = await armed(); // 12 frames, keys at 0,4,8
		af.setFrame(9);
		decoder.deliver();
		for (const index of [10, 11, 0, 1, 2]) af.setFrame(index);
		decoder.deliver();
		expect(frames).toEqual([9, 10, 11, 0, 1, 2]);
	});

	it('never shows a frame asked for before the one on show', async () => {
		FakeVideoDecoder.mode = 'queue';
		const { af, decoder, frames } = await armed(); // keys at 0,4,8
		af.setFrame(9); // feeds 8,9
		af.setFrame(5); // back: 4,5 on top
		af.setFrame(10); // on again: waits, then 8,9,10 from the key
		decoder.deliver();
		// 9 comes round a second time on the way to 10, but it was asked for before 5: dropped.
		expect(decoder.fed.map((f) => f.timestamp / 41708)).toEqual([8, 9, 4, 5, 8, 9, 10]);
		expect(frames).toEqual([9, 5, 10]);
	});

	it('a request for the frame on show cancels the one still pending', async () => {
		FakeVideoDecoder.mode = 'queue';
		const { af, decoder, frames } = await armed();
		af.setFrame(3);
		decoder.deliver();
		expect(frames).toEqual([3]);
		af.setFrame(9); // key 8: feeds 8,9 on top
		af.setFrame(3); // back before 9 lands
		expect(af.diagnostics.pending).toBe(null);
		decoder.deliver();
		expect(frames).toEqual([3]);
		expect(af.shownFrame).toBe(3);
		expect(af.requestedFrame).toBe(3);
		// A request for the pending frame still leaves its decode alone.
		af.setFrame(5);
		const fed = decoder.fed.length;
		af.setFrame(5);
		expect(decoder.fed.length).toBe(fed);
		decoder.deliver();
		expect(frames).toEqual([3, 5]);
	});
});

describe('keepFrames', () => {
	/** A decoder that keeps `keepFrames` frames, with a copier and a logger the test can read. */
	async function keeping(keepFrames: number, copy?: (frame: VideoFrame) => VideoFrame) {
		const file = fakeReel({ frameCount: 12, gop: 4, frameLen: 100 });
		const url = `test://af/frame/${urls++}`;
		const body = controlledBody(file.bytes);
		cache.openWith(url, undefined, body.input, goodTail(file));
		body.finish();
		const frames: number[] = [];
		const copies: FakeVideoFrame[] = [];
		const warned: unknown[][] = [];
		const af = new ReelDecoder(
			url,
			{ process: (frame) => frames.push(frame.timestamp / 41708), keepFrames },
			{
				cache,
				logger: { warn: (...said) => warned.push(said) },
				copy:
					copy ??
					((frame) => {
						const one = new FakeVideoFrame(frame.timestamp);
						copies.push(one);
						return one as unknown as VideoFrame;
					})
			}
		);
		await af.ready;
		return { af, decoder: FakeVideoDecoder.last, frames, copies, warned, url };
	}
	const fed = (decoder: FakeVideoDecoder) => decoder.fed.map((f) => f.timestamp / 41708);

	it('steps back through the frames a walk decoded without decoding them again', async () => {
		const { af, decoder, frames } = await keeping(4); // keys at 0, 4, 8
		af.setFrame(7);
		expect(fed(decoder)).toEqual([4, 5, 6, 7]);
		for (const index of [6, 5, 4]) af.setFrame(index);
		expect(frames).toEqual([7, 6, 5, 4]);
		expect(fed(decoder)).toEqual([4, 5, 6, 7]);
		expect(af.diagnostics.stats.reused).toBe(3);
		// And forward again over what is kept: still nothing to decode.
		af.setFrame(6);
		expect(frames.at(-1)).toBe(6);
		expect(fed(decoder)).toEqual([4, 5, 6, 7]);
		expect(af.diagnostics.kept).toBe(4);
	});

	it('keeps at most keepFrames, the ones nearest the latest request', async () => {
		const { af, decoder, copies } = await keeping(2);
		af.setFrame(7);
		// Only the last two frames of the walk are copied: 6 and 7.
		expect(copies).toHaveLength(2);
		af.setFrame(6);
		af.setFrame(3);
		expect(fed(decoder)).toEqual([4, 5, 6, 7, 0, 1, 2, 3]);
		expect(af.diagnostics.kept).toBe(2);
		// 6 and 7 gave way to 2 and 3, and were closed.
		expect(copies.filter((c) => c.closed)).toHaveLength(2);
		af.setFrame(2);
		expect(af.diagnostics.stats.reused).toBe(2);
	});

	it('waits for a frame the walk still owes, instead of walking to it again', async () => {
		FakeVideoDecoder.mode = 'queue';
		const { af, decoder, frames } = await keeping(4);
		af.setFrame(7);
		af.setFrame(6); // 6 is queued behind 4 and 5 already
		expect(fed(decoder)).toEqual([4, 5, 6, 7]);
		decoder.deliver();
		// 6 lands and is shown; 7, asked for before it, is not, but it is kept.
		expect(frames).toEqual([6]);
		af.setFrame(7);
		expect(frames).toEqual([6, 7]);
		expect(fed(decoder)).toEqual([4, 5, 6, 7]);
	});

	it('feeds as before when it keeps nothing, and copies nothing', async () => {
		FakeVideoDecoder.mode = 'queue';
		const copy = vi.fn();
		const { af, decoder } = await keeping(0, copy);
		af.setFrame(7);
		af.setFrame(6);
		expect(fed(decoder)).toEqual([4, 5, 6, 7, 4, 5, 6]);
		decoder.deliver();
		expect(copy).not.toHaveBeenCalled();
		expect(af.diagnostics).toMatchObject({ keepFrames: 0, kept: 0 });
	});

	it('turns keeping off when a frame cannot be copied, and says so once', async () => {
		const { af, decoder, frames, warned, url } = await keeping(4, () => {
			throw new Error('no OffscreenCanvas');
		});
		af.setFrame(7);
		af.setFrame(6);
		expect(frames).toEqual([7, 6]);
		expect(fed(decoder)).toEqual([4, 5, 6, 7, 4, 5, 6]);
		expect(warned).toHaveLength(1);
		expect(warned[0].slice(0, 2)).toEqual(['W18', url]);
		expect(af.diagnostics.keepFrames).toBe(0);
	});

	it('closes every kept copy on dispose', async () => {
		const { af, copies } = await keeping(4);
		af.setFrame(7);
		expect(copies).toHaveLength(4);
		af.dispose();
		expect(copies.every((c) => c.closed)).toBe(true);
	});
});

describe('the deferred drain (A9)', () => {
	it('flushes a frame the decoder holds once it has gone idle', async () => {
		FakeVideoDecoder.mode = 'hold';
		const { af, decoder, frames } = await armed();
		af.setFrame(4); // exactly a key: one chunk fed, nothing emitted
		expect(frames).toEqual([]);
		await vi.advanceTimersByTimeAsync(60);
		expect(decoder.flushes).toBe(1);
		expect(frames).toEqual([4]);
		expect(af.shownFrame).toBe(4);
	});

	it('leaves the stream position alone while the queue is still busy', async () => {
		FakeVideoDecoder.mode = 'queue';
		const { af, decoder, frames } = await armed();
		af.setFrame(5);
		await vi.advanceTimersByTimeAsync(60);
		expect(decoder.flushes).toBe(0); // queue non-empty: rescheduled, not flushed
		decoder.deliver();
		expect(frames).toEqual([5]);
		await vi.advanceTimersByTimeAsync(120);
		expect(decoder.flushes).toBe(0); // nothing pending once delivered
	});

	it('waits for the feeding to stop, so a reel played frame by frame keeps its stream position', async () => {
		FakeVideoDecoder.mode = 'hold';
		const { af, decoder } = await armed();
		af.setFrame(0);
		await vi.advanceTimersByTimeAsync(30);
		af.setFrame(1);
		await vi.advanceTimersByTimeAsync(30);
		af.setFrame(2);
		await vi.advanceTimersByTimeAsync(30);
		expect(decoder.flushes).toBe(0); // 90 ms in, but fed 30 ms ago
		expect(decoder.fed.map((f) => f.timestamp / 41708)).toEqual([0, 1, 2]);
		await vi.advanceTimersByTimeAsync(30);
		expect(decoder.flushes).toBe(1);
		expect(af.shownFrame).toBe(2);
	});

	it('a flush clears the fed position so the next request takes the key path', async () => {
		FakeVideoDecoder.mode = 'hold';
		const { af, decoder } = await armed();
		af.setFrame(4);
		await vi.advanceTimersByTimeAsync(60);
		af.setFrame(5); // after a flush this must start at key 4, not continue at 5
		expect(decoder.fed.map((f) => f.timestamp / 41708)).toEqual([4, 4, 5]);
	});
});

describe('events and bookkeeping', () => {
	it('reports the requested frame, and fires shown after the frame is closed', async () => {
		const { af, frames } = await armed();
		const shown: number[] = [];
		let closedWhenShown: boolean | null = null;
		const seen: FakeVideoFrame[] = [];
		af.on('shown', (index) => {
			shown.push(index);
			closedWhenShown = seen[seen.length - 1]?.closed ?? null;
		});
		af.setFrame(5.4);
		expect(af.requestedFrame).toBe(5);
		expect(frames).toEqual([5]);
		expect(shown).toEqual([5]);
		expect(closedWhenShown).not.toBe(false);
		af.setFrame(99);
		expect(af.requestedFrame).toBe(11); // clamped to the grid
	});

	it('walks ready → disposed through the state event', async () => {
		const { af } = await armed();
		const states: string[] = [];
		af.on('state', (state) => states.push(state));
		expect(af.state).toBe('ready');
		af.dispose();
		expect(states).toEqual(['disposed']);
		expect(af.state).toBe('disposed');
	});
});

describe('progressive catch-up', () => {
	it('clamps a request past the watermark and catches up as bytes land', async () => {
		const file = fakeReel({ frameCount: 12, gop: 4, frameLen: 100 });
		const { af, body, frames } = await armed(file, {}, { finish: false });
		body.feed(600); // frames 0..5 down (frame 0 partial from armed's 1 byte + 599)
		await settle();
		expect(af.diagnostics.decodableThrough).toBe(5);

		af.setFrame(10);
		expect(frames).toEqual([5]); // the furthest decodable frame stands in
		expect(af.diagnostics.deferred).toBe(10);

		body.finish();
		await settle();
		expect(frames).toEqual([5, 10]); // re-issued by the watermark, no new request
		expect(af.shownFrame).toBe(10);
		expect(af.diagnostics.deferred).toBeNull();
	});

	it('unheld, it shows each frame it can as bytes land: the footage moving on its own', async () => {
		const file = fakeReel({ frameCount: 12, gop: 4, frameLen: 100 });
		const { af, body, frames } = await armed(file, {}, { finish: false });
		body.feed(600); // frames 0..5 down
		await settle();

		af.setFrame(10);
		body.feed(300); // through frame 8
		await settle();
		expect(frames).toEqual([5, 8]);

		body.finish();
		await settle();
		expect(frames).toEqual([5, 8, 10]);
	});

	it('held, it keeps the frame on show and cuts to the one asked for once it can', async () => {
		const file = fakeReel({ frameCount: 12, gop: 4, frameLen: 100 });
		let hold = true;
		const { af, body, frames } = await armed(file, {}, { finish: false, hold: () => hold });
		body.feed(600); // frames 0..5 down
		await settle();

		af.setFrame(10);
		expect(frames).toEqual([5]); // nothing on show yet: the furthest it can stands in
		body.feed(300); // through frame 8
		await settle();
		expect(frames).toEqual([5]); // held there, not walked through 6..8
		expect(af.diagnostics.deferred).toBe(10);

		// Scrubbing within what's down is the visitor's own: it shows.
		af.setFrame(3);
		expect(frames).toEqual([5, 3]);

		af.setFrame(11);
		body.feed(100); // through frame 9
		await settle();
		expect(frames).toEqual([5, 3]);

		// No longer held: the next bytes to land show the furthest it can again.
		hold = false;
		body.feed(100); // through frame 10
		await settle();
		expect(frames).toEqual([5, 3, 10]);

		hold = true;
		body.finish();
		await settle();
		expect(frames).toEqual([5, 3, 10, 11]); // a cut to the frame asked for
		expect(af.diagnostics.deferred).toBeNull();
	});

	it('with nothing decodable it defers without touching the decoder', async () => {
		const file = fakeReel({ frameCount: 12, gop: 4, frameLen: 100 });
		const { af, body, decoder, frames } = await armed(file, {}, { finish: false });
		expect(af.diagnostics.decodableThrough).toBe(-1);
		af.setFrame(3);
		expect(decoder.fed).toEqual([]);
		body.finish();
		await settle();
		expect(frames).toEqual([3]);
	});
});

describe('failure and teardown', () => {
	it('a throwing process callback still closes the frame and clears the gate', async () => {
		FakeVideoDecoder.mode = 'queue';
		const file = fakeReel();
		const url = `test://af/frame/${urls++}`;
		const body = controlledBody(file.bytes);
		cache.openWith(url, undefined, body.input, goodTail(file));
		body.finish();
		const seen: VideoFrame[] = [];
		const af = new ReelDecoder(
			url,
			{
				process: (frame) => {
					seen.push(frame);
					throw new Error('consumer exploded');
				}
			},
			{ cache }
		);
		await af.ready;
		const decoder = FakeVideoDecoder.last;
		af.setFrame(0);
		expect(() => decoder.deliver()).toThrow('consumer exploded');
		expect((seen[0] as unknown as FakeVideoFrame).closed).toBe(true);
		expect(af.diagnostics.pending).toBeNull();
	});

	it('a decoder error clears pending so the index is not wedged forever', async () => {
		FakeVideoDecoder.mode = 'queue';
		const { af, decoder } = await armed();
		af.setFrame(5);
		decoder.fail(new Error('hardware fell over'));
		expect(af.diagnostics.pending).toBeNull();
		expect(af.diagnostics.fed).toBeNull();
	});

	/**
	 * The reclaim, which is not a failure of ours: iOS shares its hardware
	 * decode sessions with WebGL and takes idle ones back under pressure, which a
	 * page left in the background for a few minutes being the plainest case.
	 * Treated as terminal, the reel froze on whatever frame it had reached.
	 */
	it('stands a reclaimed decoder back up rather than freezing the reel', async () => {
		const { af, decoder, frames } = await armed();
		af.setFrame(4);
		expect(frames).toEqual([4]);

		// What the platform does to a session it takes back.
		decoder.close();
		af.setFrame(8);

		const fresh = FakeVideoDecoder.last;
		expect(fresh).not.toBe(decoder);
		expect(fresh.state).toBe('configured');
		// From the key, not continued off the dead decoder's stream position.
		expect(fresh.fed[0].type).toBe('key');
		expect(frames).toEqual([4, 8]);
	});

	it('re-probes nothing to do it: the config the probe chose is kept', async () => {
		const { af, decoder } = await armed();
		FakeVideoDecoder.supported = () => {
			throw new Error('the probe must not run again');
		};
		decoder.close();
		af.setFrame(6);
		expect(af.diagnostics.decoder).toBe('configured');
	});

	it('gives up on a decoder that closes again without ever delivering', async () => {
		// Nothing comes out of a queue-mode decoder until it is asked to
		// deliver, so every reopen below is one that never produced a frame.
		FakeVideoDecoder.mode = 'queue';
		const { af } = await armed();
		// Three reopens; the fourth request must not spend a configure on a
		// decoder the device is plainly not going to give us.
		for (let i = 0; i < 4; i++) {
			FakeVideoDecoder.last.close();
			af.setFrame(i + 1);
		}
		expect(FakeVideoDecoder.all).toHaveLength(1 + 3);
		expect(af.state).toBe('failed');
	});

	it('hands the budget back to a decoder that does deliver', async () => {
		// The reel that keeps working after a reclaim survives any number of
		// them over a lap: the counter is a run of failures, not a total.
		const { af, frames } = await armed();
		for (let i = 0; i < 5; i++) {
			FakeVideoDecoder.last.close();
			af.setFrame(i + 1);
		}
		expect(frames).toEqual([1, 2, 3, 4, 5]);
		expect(FakeVideoDecoder.all).toHaveLength(1 + 5);
	});

	it('invalidate lets the same index decode again after a context restore', async () => {
		const { af, decoder, frames } = await armed();
		af.setFrame(5);
		af.invalidate();
		af.setFrame(5);
		expect(frames).toEqual([5, 5]);
		expect(decoder.fed.length).toBe(4);
	});

	it('dispose closes the decoder, later calls no-op, evictCache drops the source', async () => {
		const { af, decoder, url } = await armed();
		af.dispose();
		expect(decoder.state).toBe('closed');
		af.setFrame(3); // must not throw
		af.dispose(); // double dispose is fine
		expect(cache.get(url)).not.toBeNull(); // bytes retained by default

		const second = await armed();
		second.af.dispose({ evictCache: true });
		expect(cache.get(second.url)).toBeNull();
	});
});

/**
 * The landing seek, end to end.
 *
 * These stand up a real fetch double rather than pushing bytes in, because
 * only a source that owns its own download can abandon and re-aim it. See
 * the note on `SourceCache.openWith`. The file is reel-sized for the same reason
 * the source's own suite uses one: seeking is declined for targets the
 * streaming body would reach anyway.
 */
async function landing(file: FakeReel) {
	const url = `test://af/landing/${urls++}`;
	const server = rangeServer(file);
	cache.open(url, undefined, server.fetchFn);
	server.find('bytes=-65536')!.finish();
	const body = server.requests.find((request) => request.range === null)!;
	const frames: number[] = [];
	const af = new ReelDecoder(
		url,
		{ process: (frame) => frames.push(frame.timestamp / 41708) },
		{ cache }
	);
	await af.ready;
	const decoder = FakeVideoDecoder.last;
	return { af, decoder, frames, server, body, url };
}

describe('landing deep in a reel', () => {
	const bigAf = () => fakeReel({ frameCount: 200, gop: 10, frameLen: 8 * 1024 });

	it('fetches the visitor’s own GOP instead of playing the reel up to them', async () => {
		const file = bigAf();
		const { af, frames, server, body } = await landing(file);
		const key = file.header.frames[150];

		af.setFrame(150);
		await settle(30);

		// The download has been re-aimed at the frame being asked for rather than
		// left grinding through the 1.2 MB in front of it.
		const seek = server.find(`bytes=${key.o}-`);
		expect(seek).toBeDefined();

		// And while it is in flight, the head of the reel arriving shows nothing:
		// stepping through those frames as they land is exactly the catch-up
		// being removed. The consumer keeps its poster.
		body.feed(5 * 8 * 1024);
		await settle(30);
		expect(frames).toEqual([]);

		// One GOP is all it takes.
		seek!.feed(10 * 8 * 1024);
		await settle(30);

		// The frame that appears is the one the visitor is standing on. Before
		// this, the reel walked 0, 1, 2 … 150 on screen as bytes arrived.
		expect(frames).toEqual([150]);
		expect(af.shownFrame).toBe(150);
		expect(af.diagnostics.islandFrom).toBe(150);
		expect(af.diagnostics.deferred).toBe(null);
	});

	it('never feeds the decoder across the hole the seek left behind', async () => {
		const file = bigAf();
		const { af, decoder, frames, server, body } = await landing(file);

		// A little of the head arrives first, and is shown, so the decoder has a
		// stream position down at frame 1 when the deep request arrives.
		body.feed(3 * 8 * 1024);
		await settle(30);
		af.setFrame(1);
		await settle(30);
		expect(frames).toEqual([1]);

		af.setFrame(150);
		await settle(30);
		const key = file.header.frames[150];
		server.find(`bytes=${key.o}-`)!.feed(10 * 8 * 1024);
		await settle(30);

		expect(af.shownFrame).toBe(150);

		// The forward-seek path would have fed 2..150 onward from where it was.
		// Frames 3..149 are a hole in the buffer, and feeding them would have
		// handed the decoder zeroes; the guard sends it round the resync path,
		// which starts at the island's own keyframe.
		const fedIndexes = decoder.fed.map((chunk) => chunk.timestamp / 41708);
		expect(fedIndexes.filter((index) => index > 1 && index < 150)).toEqual([]);
		expect(decoder.fed[decoder.fed.length - 1]).toEqual({ type: 'key', timestamp: 150 * 41708 });
	});

	it('leaves an ordinary entry at the start of a reel alone', async () => {
		const file = bigAf();
		const { af, frames, server, body } = await landing(file);

		body.feed(2 * 8 * 1024);
		await settle(30);
		af.setFrame(0);
		await settle(30);

		expect(frames).toEqual([0]);
		// No seek: the bytes were already arriving in the right order.
		expect(af.diagnostics.islandFrom).toBe(-1);
		expect(server.ranges.filter((range) => range && !range.startsWith('bytes=-'))).toEqual([]);
	});
});
