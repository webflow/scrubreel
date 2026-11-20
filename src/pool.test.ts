import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSession } from './index';
import { arrivalTimes } from './plan';
import { ReelPool, type PoolReel, type VisibilitySource } from './pool';
import type { ReelSession } from './session';
import { fakeReel, installFakeWebCodecs, mountReel, settle } from './testing';

const OPTS = { armReach: 260, releaseReach: 480, maxActive: 2, evictMargin: 60, step: 20 };

let restore: () => void;
let clock: number;
let session: ReelSession;
let fetchFn: ReturnType<typeof vi.fn>;

class FakeVisibility implements VisibilitySource {
	hidden = false;
	#listeners = new Set<() => void>();
	addEventListener(_type: 'visibilitychange', fn: () => void) {
		this.#listeners.add(fn);
	}
	removeEventListener(_type: 'visibilitychange', fn: () => void) {
		this.#listeners.delete(fn);
	}
	set(hidden: boolean) {
		this.hidden = hidden;
		for (const fn of this.#listeners) fn();
	}
}

beforeEach(() => {
	restore = installFakeWebCodecs();
	clock = 0;
	fetchFn = vi.fn(() => new Promise<Response>(() => {})); // never answers: an in-flight download
	session = createSession({
		mode: 'main',
		logger: null,
		fetch: fetchFn as unknown as typeof fetch
	});
});

afterEach(() => {
	session.dispose();
	restore();
});

const frames = new Map<string, number[]>();

/** Reels a..f with mounted bytes (so arming needs no network) unless listed in `unmounted`. */
function specs(ids: string[], unmounted: string[] = []): PoolReel[] {
	frames.clear();
	return ids.map((id) => {
		const url = `test://pool/${id}.reel`;
		if (!unmounted.includes(id)) mountReel(session, url, fakeReel({ frameCount: 12, gop: 4 }));
		frames.set(id, []);
		return { id, url, onFrame: (_f, i) => frames.get(id)!.push(i) };
	});
}

function pool(reels: PoolReel[], extra: Partial<ConstructorParameters<typeof ReelPool>[1]> = {}) {
	return new ReelPool(reels, { ...OPTS, session, now: () => clock, visibility: null, ...extra });
}

async function tick(p: ReelPool, distances: Record<string, number>) {
	p.update(distances);
	await settle(20);
}

/**
 * A session double for the prefetcher: `answer` settles each prefetch (null: it succeeds), the
 * logger keeps what it hears, `lose()` fires `worker-lost`, and an armed reel stays opening.
 */
function sessionDouble(answer: (url: string) => Promise<void> | null) {
	const prefetched: string[] = [];
	const heard: string[] = [];
	const lost = new Set<(reason: string) => void>();
	const double = {
		logger: {
			warn: (code: string, ...values: unknown[]) => heard.push([code, ...values].join(' '))
		},
		isCached: () => false,
		prefetch(url: string) {
			prefetched.push(url);
			return answer(url) ?? Promise.resolve();
		},
		open: () => ({ ready: new Promise(() => {}), dispose() {}, setProgress() {} }),
		on(event: string, fn: (reason: string) => void) {
			if (event !== 'worker-lost') return () => {};
			lost.add(fn);
			return () => lost.delete(fn);
		}
	};
	return {
		session: double as unknown as ReelSession,
		prefetched,
		heard,
		lose: () => {
			for (const fn of [...lost]) fn('gone');
		},
		get listening() {
			return lost.size;
		}
	};
}

/** Reels for the session double: nothing mounted, no consumer. */
const doubled = (ids: string[]): PoolReel[] =>
	ids.map((id) => ({ id, url: `test://pool/${id}.reel` }));

describe('ReelPool', () => {
	it('is a working pool with no options: reaches cut from the screen, in pixels', async () => {
		// No window here, so the screen is the 800 px stand-in: arm within one
		// screen, release past two.
		const p = new ReelPool(specs(['a']), { session, now: () => clock, visibility: null });
		await tick(p, { a: 1700 });
		expect(p.state('a')).toBe('idle');
		await tick(p, { a: 700 });
		expect(p.state('a')).toBe('ready');
		await tick(p, { a: 1500 });
		expect(p.state('a')).toBe('ready');
		await tick(p, { a: 1700 });
		expect(p.state('a')).toBe('idle');
		p.dispose();
	});

	it('refuses a releaseReach that does not exceed armReach', () => {
		// The arm/release gap is what stops a reel parked on the threshold from
		// arming and releasing on alternate frames.
		expect(() => pool(specs(['a']), { armReach: 100, releaseReach: 100 })).toThrow(/E20 100 100\b/);
		expect(() => pool(specs(['a']), { armReach: 480, releaseReach: 260 })).toThrow(/E20\b/);
		expect(() => pool(specs(['a']), { armReach: 260, releaseReach: Number.NaN })).toThrow(/E20\b/);
		expect(() => pool(specs(['a']))).not.toThrow();
	});

	it('refuses an evictMargin the arm and release bands leave no room for', () => {
		// A candidate arrives at armReach and the reel it would displace sits at
		// most at releaseReach, so a margin at or above the span between them can
		// never be cleared.
		expect(() =>
			pool(specs(['a']), { armReach: 100, releaseReach: 300, evictMargin: 200 })
		).toThrow(/E21 200 200\b/);
		expect(() =>
			pool(specs(['a']), { armReach: 100, releaseReach: 300, evictMargin: 500 })
		).toThrow(/E21\b/);
		expect(() =>
			pool(specs(['a']), { armReach: 100, releaseReach: 300, evictMargin: Number.NaN })
		).toThrow(/E21\b/);
		// Right up to the span is fine, and so is no margin at all.
		expect(() =>
			pool(specs(['a']), { armReach: 100, releaseReach: 300, evictMargin: 199 })
		).not.toThrow();
		expect(() =>
			pool(specs(['a']), { armReach: 100, releaseReach: 300, evictMargin: 0 })
		).not.toThrow();
	});

	it('takes arrival times as distances, so the same gap arms at speed and not at rest', async () => {
		// Reaches in milliseconds now: arm anything a quarter second out.
		const reaches = { armReach: 250, releaseReach: 900, evictMargin: 100, step: 20 };
		const p = pool(specs(['a']), reaches);

		// Creeping in at the floor speed: 600 units out reads as 1500 ms, which is
		// past the release reach, let alone the arm reach.
		const creep = arrivalTimes({ floor: 400, smooth: 0, now: () => clock });
		creep.of({ a: 620 });
		clock += 50;
		p.update(creep.of({ a: 600 })); // 20 units in 50 ms is the floor exactly
		await settle(20);
		expect(p.state('a')).toBe('idle');

		// The same 600 units, closing ten times faster: 150 ms out, so it arms.
		const fling = arrivalTimes({ floor: 400, smooth: 0, now: () => clock });
		fling.of({ a: 800 });
		clock += 50;
		p.update(fling.of({ a: 600 })); // 200 units in 50 ms is 4000/s
		await settle(20);
		expect(p.state('a')).toBe('ready');
	});

	it('arms within reach on a budget, applies remembered progress, and releases beyond the reach', async () => {
		const p = pool(specs(['a', 'b', 'c']));
		const events: string[] = [];
		p.on('arm', (id) => events.push(`arm:${id}`));
		p.on('ready', (id) => events.push(`ready:${id}`));
		p.on('release', (id) => events.push(`release:${id}`));
		p.setProgress('a', 0.5);

		await tick(p, { a: 0, b: 100, c: 200 });
		expect(p.state('a')).toBe('ready');
		expect(p.state('b')).toBe('ready');
		expect(p.state('c')).toBe('idle'); // budget of two
		expect(frames.get('a')).toEqual([6]); // parked on the remembered progress
		expect(p.settled('a')).toBe(true);
		expect(p.shownProgress('a')).toBeCloseTo(6 / 11);
		expect(events).toEqual(['arm:a', 'arm:b', 'ready:a', 'ready:b']);

		// Scrolled far past: released, pixels untouched, progress remembered.
		p.setProgress('a', 1);
		await tick(p, { a: 900, b: 700, c: 0 });
		expect(p.state('a')).toBe('idle');
		expect(p.reel('a')).toBeNull();
		expect(p.state('c')).toBe('ready');
		expect(p.progressOf('a')).toBe(1);
		expect(events.filter((e) => e.startsWith('release'))).toEqual(['release:a', 'release:b']);
		p.dispose();
	});

	it('a failed reel stays failed and never takes a slot again', async () => {
		const p = pool(specs(['a', 'b'], ['b']));
		const failures: string[] = [];
		p.on('fail', (id, error) => failures.push(`${id}:${error.message}`));
		// b's URL is unmounted; its fetch never answers, so fail it by hand via a
		// 500 from a fresh session fetch: simplest is a session whose fetch rejects.
		p.dispose();

		const rejecting = createSession({
			mode: 'main',
			logger: null,
			fetch: (async () => new Response(null, { status: 500 })) as unknown as typeof fetch
		});
		const q = new ReelPool(specs(['a', 'b'], ['b']), {
			...OPTS,
			session: rejecting,
			now: () => clock,
			visibility: null
		});
		q.on('fail', (id, error) => failures.push(`${id}:${error.message}`));
		mountReel(rejecting, 'test://pool/a.reel', fakeReel());
		await tick(q, { a: 0, b: 10 });
		for (let i = 0; i < 20 && q.state('b') !== 'failed'; i++) await settle(10);
		expect(q.state('b')).toBe('failed');
		expect(failures[0]).toMatch(/^b:/);
		await tick(q, { a: 0, b: 0 });
		expect(q.state('b')).toBe('failed');
		expect(q.reel('b')).toBeNull();
		q.dispose();
		rejecting.dispose();
	});

	it('releases an out-of-view decoder once the countdown runs out, and re-arms when approached', async () => {
		const p = pool(specs(['a', 'b']), { idleReleaseMs: 4000 });
		await tick(p, { a: 0, b: 100 });
		expect(p.state('b')).toBe('ready');

		clock = 1000;
		await tick(p, { a: 0, b: 100 });
		expect(p.state('b')).toBe('ready');
		clock = 4000;
		await tick(p, { a: 0, b: 100 });
		expect(p.state('a')).toBe('ready'); // on screen: never idle-released
		expect(p.state('b')).toBe('idle');
		// Still out of view and no closer: the planner must not re-arm b on distance alone.
		clock = 4100;
		await tick(p, { a: 0, b: 100 });
		expect(p.state('b')).toBe('idle');
		// Nor when the visitor scrolls away from it.
		clock = 4200;
		await tick(p, { a: 0, b: 140 });
		expect(p.state('b')).toBe('idle');

		// Heading back toward it: a fresh decoder.
		clock = 4300;
		await tick(p, { a: 0, b: 120 });
		expect(p.state('b')).toBe('ready');
		p.dispose();
	});

	it('counts down from the moment a reel leaves view, and restarts while it is approached', async () => {
		const p = pool(specs(['a', 'b']), { idleReleaseMs: 4000 });
		await tick(p, { a: 0, b: 0 });
		const at = (id: string) =>
			(p.diagnostics[id] as { idleIn: number | null; state: string }).idleIn;

		// Both on screen: nothing is counting.
		expect(at('a')).toBe(null);
		expect(at('b')).toBe(null);

		// b scrolls off: its clock starts on that frame, moving or not.
		clock = 1000;
		await tick(p, { a: 0, b: 100 });
		expect(at('b')).toBe(4000);
		expect(at('a')).toBe(null);

		clock = 2000;
		await tick(p, { a: 0, b: 150 }); // farther still: the clock keeps running
		expect(at('b')).toBe(3000);

		// Coming back toward it restarts the clock; the next still frame starts it over.
		clock = 3000;
		await tick(p, { a: 0, b: 120 });
		expect(at('b')).toBe(null);
		clock = 3500;
		await tick(p, { a: 0, b: 120 });
		expect(at('b')).toBe(4000);

		clock = 7500;
		await tick(p, { a: 0, b: 120 });
		expect(p.state('b')).toBe('idle');
		expect(at('b')).toBe(null); // released: nothing left to count down to
		p.dispose();
	});

	it('keeps a reel warm through a slow approach, and starts its clock when armed ahead of view', async () => {
		const p = pool(specs(['a', 'b']), { idleReleaseMs: 4000 });
		await tick(p, { a: 0, b: 200 });
		expect(p.state('b')).toBe('ready');
		const at = (id: string) =>
			(p.diagnostics[id] as { idleIn: number | null; state: string }).idleIn;
		expect(at('b')).toBe(4000); // armed out of view: counting from the arm

		// Ten seconds of creeping closer, well past the countdown: never released.
		const before = p.reel('b');
		for (let i = 1; i <= 10; i++) {
			clock = i * 1000;
			await tick(p, { a: 0, b: 200 - i * 10 });
			expect(p.state('b')).toBe('ready');
		}
		expect(p.reel('b')).toBe(before);
		p.dispose();
	});

	it('sends frames wherever attach points them, and repaints a live reel into a late consumer', async () => {
		const p = pool(specs(['a']));
		await tick(p, { a: 0 });
		p.setProgress('a', 0.5);
		await settle(20);
		expect(frames.get('a')!.length).toBeGreaterThan(0);

		// A component mounting over a running reel gets a frame at once.
		const late: number[] = [];
		const attached = p.attach('a', (_f, i) => late.push(i));
		await settle(20);
		expect(late.length).toBeGreaterThan(0);

		const spec = frames.get('a')!.length;
		p.setProgress('a', 0.9);
		await settle(20);
		expect(late.length).toBeGreaterThan(1);
		expect(frames.get('a')!.length).toBe(spec); // the original consumer is off

		// Detaching puts the spec's own consumer back.
		attached.dispose();
		p.setProgress('a', 0.2);
		await settle(20);
		expect(frames.get('a')!.length).toBeGreaterThan(spec);
		p.dispose();
	});

	it('takes a reel with no consumer at all until one attaches', async () => {
		const p = pool([{ id: 'a', url: 'test://pool/late.reel' }], {});
		mountReel(session, 'test://pool/late.reel', fakeReel({ frameCount: 12, gop: 4 }));
		await tick(p, { a: 0 });
		expect(p.state('a')).toBe('ready');

		const seen: number[] = [];
		p.attach('a', (_f, i) => seen.push(i));
		p.setProgress('a', 0.75);
		await settle(20);
		expect(seen.length).toBeGreaterThan(0);
		p.dispose();
	});

	it('hands the scroll adapters a target that survives a release', async () => {
		const p = pool(specs(['a', 'b']), { idleReleaseMs: 4000 });
		await tick(p, { a: 0, b: 100 });
		const b = p.target('b');
		b.setProgress(0.4);
		expect(p.progressOf('b')).toBe(0.4);

		clock = 4500;
		await tick(p, { a: 0, b: 100 });
		expect(p.state('b')).toBe('idle');
		// Nothing to set it on, but the pool still remembers where the scroll is.
		b.setProgress(0.75);
		expect(p.progressOf('b')).toBe(0.75);

		clock = 4600;
		await tick(p, { a: 0, b: 90 }); // approached: re-armed
		expect(p.state('b')).toBe('ready');
		// 12 frames: 0.75 is frame 8, and the re-armed decoder went straight there.
		expect(p.reel('b')!.requestedFrame).toBe(8);
		p.dispose();
	});

	it('treats every decoder as gone after a long spell in the background', async () => {
		const visibility = new FakeVisibility();
		const p = pool(specs(['a', 'b']), { hiddenReleaseMs: 8000, visibility });
		await tick(p, { a: 0, b: 50 });
		const before = p.reel('a');
		visibility.set(true);
		clock = 20_000;
		visibility.set(false);
		expect(p.state('a')).toBe('idle');
		expect(p.state('b')).toBe('idle');
		await tick(p, { a: 0, b: 50 });
		expect(p.state('a')).toBe('ready');
		expect(p.reel('a')).not.toBe(before); // a fresh decoder, not the reclaimed one
		p.dispose();
	});

	it('prefetches the nearest un-fetched reel first, one at a time, within reach', async () => {
		const p = pool(specs(['a', 'b', 'c', 'd'], ['b', 'c', 'd']), { prefetchReach: 600 });
		// a is live; b, c, d are outside armReach and need their bytes.
		await tick(p, { a: 0, b: 400, c: 300, d: 900 });
		expect(fetchFn).toHaveBeenCalledTimes(2); // body + tail of one file
		expect(String(fetchFn.mock.calls[0][0])).toBe('test://pool/c.reel');
		await tick(p, { a: 0, b: 400, c: 300, d: 900 });
		expect(fetchFn).toHaveBeenCalledTimes(2); // still one in flight
		p.dispose();
	});

	it('backs a failing prefetch off, giving the next reel the slot, and warns once', async () => {
		const d = sessionDouble((url) =>
			url.includes('/a.') ? Promise.reject(new Error('404')) : null
		);
		const p = pool(doubled(['a', 'b']), { session: d.session });
		const at = async (time: number) => {
			clock = time;
			await tick(p, { a: 300, b: 400 });
		};
		const tries = () => d.prefetched.filter((url) => url.includes('/a.')).length;

		await at(0); // a fails
		await at(0); // a waits, so b is asked for
		expect(d.prefetched).toEqual(['test://pool/a.reel', 'test://pool/b.reel']);
		// Two seconds, then doubling to a minute.
		let due = 0;
		for (const wait of [2000, 4000, 8000, 16000, 32000, 60000, 60000]) {
			const before = tries();
			await at(due + wait - 1);
			expect(tries()).toBe(before);
			await at(due + wait);
			expect(tries()).toBe(before + 1);
			due += wait;
		}
		expect(d.heard).toEqual(['W15 test://pool/a.reel 404']);

		// A lost worker starts the count over: a is asked for again at once.
		d.lose();
		const before = tries();
		await at(due + 1);
		expect(tries()).toBe(before + 1);
		expect(d.heard).toHaveLength(1);
		p.dispose();
	});

	it('re-plans when a reel is removed, so the one waiting takes its slot at once', async () => {
		const p = pool(specs(['a', 'b']), { maxActive: 1 });
		await tick(p, { a: 0, b: 100 });
		expect(p.state('a')).toBe('ready');
		expect(p.state('b')).toBe('idle');
		p.remove('a');
		await tick(p, { b: 100 });
		expect(p.state('b')).toBe('ready');
		p.dispose();
	});

	it('prefetches again what a lost worker held, but not a reel holding a decoder', async () => {
		const d = sessionDouble(() => null);
		const p = pool(doubled(['a', 'b', 'c']), { session: d.session });
		const distances = { a: 300, b: 400, c: 0 };
		for (let i = 0; i < 3; i++) await tick(p, distances);
		expect(p.state('c')).toBe('opening');
		expect(d.prefetched).toEqual(['test://pool/a.reel', 'test://pool/b.reel']);

		d.lose();
		for (let i = 0; i < 3; i++) await tick(p, distances);
		expect(d.prefetched).toEqual([
			'test://pool/a.reel',
			'test://pool/b.reel',
			'test://pool/a.reel',
			'test://pool/b.reel'
		]);
		p.dispose();
		expect(d.listening).toBe(0);
	});

	it('prime opens outside the budget and resolves on the first frame; pause holds the planner', async () => {
		const p = pool(specs(['a', 'b', 'c']), { paused: true });
		await tick(p, { a: 0, b: 0, c: 0 });
		expect(p.state('a')).toBe('idle'); // paused: nothing armed
		p.setProgress('c', 1);
		await p.prime('c');
		expect(p.state('c')).toBe('ready');
		expect(frames.get('c')).toEqual([11]);
		p.resume();
		await tick(p, { a: 0, b: 0, c: 0 });
		// c already holds one of the two slots; the planner fills the other.
		expect([p.state('a'), p.state('b')].filter((s) => s === 'ready')).toHaveLength(1);
		p.repaint();
		expect(frames.get('c')).toEqual([11, 11]);
		p.dispose();
	});
});
