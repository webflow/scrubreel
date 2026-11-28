/**
 * The session and the handle: mode decision, fallback, failover, parked
 * requests and handoff adoption, against a scripted Worker and the WebCodecs
 * fakes. The decoder's own behavior is covered in decoder.test.ts.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { configure, createSession, memoryStore, openReel, session, shutdown } from './index';
import type { FromWorker, ToWorker } from './protocol';
import { ReelError } from './log';
import { ReelSession, WorkerLostError } from './session';
import {
	fakeReel,
	FakeVideoDecoder,
	FakeVideoFrame,
	installFakeWebCodecs,
	mountReel,
	rangeServer,
	settle,
	FAKE_FRAME_US,
	type FakeReel
} from './testing';

type Hello = 'auto' | 'never' | 'error';

/** A Worker double: records what was posted, answers hello on `init` per its script. */
class FakeWorker {
	static all: FakeWorker[] = [];
	static hello: Hello = 'auto';
	onmessage: ((event: MessageEvent<FromWorker>) => void) | null = null;
	onerror: ((event: ErrorEvent) => void) | null = null;
	onmessageerror: (() => void) | null = null;
	posted: Array<{ msg: ToWorker; transfer: Transferable[] }> = [];
	terminated = false;

	constructor(public readonly url: string | URL) {
		FakeWorker.all.push(this);
	}

	postMessage(msg: ToWorker, transfer: Transferable[] = []): void {
		this.posted.push({ msg, transfer });
		if (msg.t === 'init') {
			const mode = FakeWorker.hello;
			queueMicrotask(() => {
				if (mode === 'auto') this.emit({ t: 'hello', webcodecs: true });
				else if (mode === 'error') this.error('script failed to load');
			});
		}
	}

	terminate(): void {
		this.terminated = true;
	}

	emit(msg: FromWorker): void {
		this.onmessage?.({ data: msg } as MessageEvent<FromWorker>);
	}

	error(message: string): void {
		this.onerror?.({ message } as ErrorEvent);
	}

	get last(): ToWorker | undefined {
		return this.posted[this.posted.length - 1]?.msg;
	}

	find<T extends ToWorker['t']>(t: T): Extract<ToWorker, { t: T }>[] {
		return this.posted.map((p) => p.msg).filter((m): m is Extract<ToWorker, { t: T }> => m.t === t);
	}
}

const g = globalThis as Record<string, unknown>;
let restore: () => void;
let realWorker: unknown;
let urls = 0;
const nextUrl = () => `test://reel/${urls++}.reel`;

beforeEach(() => {
	restore = installFakeWebCodecs();
	realWorker = g.Worker;
	g.Worker = FakeWorker;
	FakeWorker.all = [];
	FakeWorker.hello = 'auto';
});

afterEach(() => {
	g.Worker = realWorker;
	restore();
	vi.useRealTimers();
	shutdown();
});

const worker = () => FakeWorker.all[FakeWorker.all.length - 1];

/** Wait, a macrotask at a time, until `done()` holds: dynamic imports resolve between tasks. */
async function until(done: () => boolean, tries = 50): Promise<void> {
	for (let i = 0; i < tries && !done(); i++) {
		await new Promise((resolve) => setTimeout(resolve, 0));
	}
}

function mainSession(file?: FakeReel, url = nextUrl()) {
	const s = createSession({ mode: 'main', logger: null });
	if (file) mountReel(s, url, file);
	return { s, url };
}

describe('main-thread mode', () => {
	it('opens synchronously, decodes, and settles', async () => {
		const file = fakeReel({ frameCount: 12, gop: 4 });
		const { s, url } = mainSession(file);
		const frames: number[] = [];
		const reel = s.open(url, { onFrame: (_frame, index) => frames.push(index) });
		expect(reel.state).toBe('opening');
		expect(reel.mode).toBe('pending');
		await reel.ready;
		expect(reel.state).toBe('ready');
		expect(reel.mode).toBe('main');
		expect(s.mode).toBe('main');
		expect(reel.frameCount).toBe(12);
		expect(reel.fps).toBe(24);
		expect(reel.duration).toBeCloseTo(0.5);
		expect(reel.aspect).toBeCloseTo(64 / 36);
		expect(reel.settled).toBe(true);

		reel.setFrame(3);
		expect(frames).toEqual([3]);
		expect(reel.shownFrame).toBe(3);
		expect(reel.requestedFrame).toBe(3);
		expect(reel.settled).toBe(true);
		await expect(reel.firstFrame).resolves.toBe(3);

		reel.setProgress(1);
		expect(frames).toEqual([3, 11]);
		expect(reel.shownProgress).toBe(1);
		s.dispose();
		expect(reel.state).toBe('disposed');
	});

	it('parks a request made before the decoder is up, and initialProgress', async () => {
		const file = fakeReel({ frameCount: 12, gop: 4 });
		const { s, url } = mainSession(file);
		const frames: number[] = [];
		const reel = s.open(url, { onFrame: (_f, i) => frames.push(i) });
		reel.setProgress(0.5);
		expect(reel.settled).toBe(false);
		await reel.ready;
		await settle();
		expect(frames).toEqual([6]);

		const second = s.open(url, { onFrame: (_f, i) => frames.push(i), initialProgress: 1 });
		await second.ready;
		expect(frames).toEqual([6, 11]);
		s.dispose();
	});

	it('rejects ready and firstFrame when no decoder config is supported', async () => {
		FakeVideoDecoder.supported = () => false;
		const { s, url } = mainSession(fakeReel());
		const reel = s.open(url, { onFrame: () => {} });
		const states: string[] = [];
		reel.on('state', (state) => states.push(state));
		await expect(reel.ready).rejects.toThrow(/E5\b/);
		await expect(reel.firstFrame).rejects.toThrow(/E5\b/);
		expect(reel.state).toBe('failed');
		expect(states).toEqual(['failed']);
		s.dispose();
	});

	it('repaint re-decodes the shown frame after invalidation', async () => {
		const { s, url } = mainSession(fakeReel({ frameCount: 12, gop: 4 }));
		const frames: number[] = [];
		const reel = s.open(url, { onFrame: (_f, i) => frames.push(i) });
		await reel.ready;
		reel.setFrame(5);
		reel.repaint();
		expect(frames).toEqual([5, 5]);
		s.dispose();
	});

	it('dispose rejects an unsettled ready and forgets the reel', async () => {
		const { s, url } = mainSession(fakeReel());
		const reel = s.open(url, { onFrame: () => {} });
		reel.dispose();
		await expect(reel.ready).rejects.toThrow(/E9\b/);
		reel.setFrame(1); // no-op, no throw
		s.dispose();
	});
});

describe('worker handshake', () => {
	it('falls back to main after the hello timeout', async () => {
		vi.useFakeTimers();
		FakeWorker.hello = 'never';
		const s = createSession({ logger: null, helloTimeoutMs: 3000 });
		const warm = s.warm();
		await vi.advanceTimersByTimeAsync(2999);
		expect(s.mode).toBe('undecided');
		await vi.advanceTimersByTimeAsync(2);
		await expect(warm).resolves.toBe('main');
		expect(worker().terminated).toBe(true);
		s.dispose();
	});

	it('falls back at once when the worker script fails to load', async () => {
		vi.useFakeTimers();
		FakeWorker.hello = 'error';
		const s = createSession({ logger: null });
		const warm = s.warm();
		await vi.advanceTimersByTimeAsync(1);
		await expect(warm).resolves.toBe('main');
		s.dispose();
	});

	it('strict worker mode rejects instead of falling back', async () => {
		FakeWorker.hello = 'error';
		const s = createSession({ logger: null, mode: 'worker' });
		const reel = s.open(nextUrl(), { onFrame: () => {} });
		await expect(reel.ready).rejects.toBeInstanceOf(WorkerLostError);
		await expect(reel.ready).rejects.toBeInstanceOf(ReelError);
		await expect(reel.ready).rejects.toMatchObject({ code: 'E34' });
		s.dispose();
	});

	it('posts init with the session request options before anything else', async () => {
		const s = createSession({
			logger: null,
			fetchInit: { credentials: 'include' },
			tailBytes: 4096,
			keepTails: 8
		});
		await s.warm();
		expect(worker().posted[0].msg).toEqual({
			t: 'init',
			fetchInit: { credentials: 'include' },
			tailBytes: 4096,
			keepTails: 8
		});
		s.dispose();
	});
});

/** A worker-mode session with one reel opened and brought to ready. */
async function workerReel(file = fakeReel({ frameCount: 12, gop: 4 })) {
	const s = createSession({ logger: null });
	const url = nextUrl();
	const frames: number[] = [];
	const reel = s.open(url, { onFrame: (_f, i) => frames.push(i) });
	await settle(20);
	const w = worker();
	const create = w.find('create')[0];
	expect(create).toBeDefined();
	w.emit({ t: 'ready', id: create.id, header: file.header });
	await reel.ready;
	return { s, url, reel, frames, w, id: create.id, file };
}

describe('worker mode', () => {
	it("rejects ready with the worker's ReelError, code and values kept", async () => {
		const s = createSession({ logger: null });
		const reel = s.open(nextUrl(), { onFrame: () => {} });
		await settle(20);
		const w = worker();
		const { id } = w.find('create')[0];
		const sent = new ReelError('E5', ['avc1.42c033']);
		w.emit({ t: 'ready-error', id, message: sent.message, code: 'E5', values: ['avc1.42c033'] });
		const error = await reel.ready.catch((e: unknown) => e);
		expect(error).toBeInstanceOf(ReelError);
		expect(error).toMatchObject({ code: 'E5', values: ['avc1.42c033'], message: sent.message });
		expect(reel.state).toBe('failed');
		s.dispose();
	});

	it('rejects ready with a plain Error for an error the library did not raise', async () => {
		const s = createSession({ logger: null });
		const reel = s.open(nextUrl(), { onFrame: () => {} });
		await settle(20);
		const w = worker();
		w.emit({ t: 'ready-error', id: w.find('create')[0].id, message: 'Failed to fetch' });
		const error = await reel.ready.catch((e: unknown) => e);
		expect(error).not.toBeInstanceOf(ReelError);
		expect((error as Error).message).toBe('Failed to fetch');
		s.dispose();
	});

	it('drives the remote and consumes transferred frames', async () => {
		const { s, reel, frames, w, id } = await workerReel();
		expect(reel.mode).toBe('worker');
		expect(s.mode).toBe('worker');
		expect(reel.frameCount).toBe(12);

		reel.setFrame(2);
		expect(w.find('set-frame')).toEqual([{ t: 'set-frame', id, index: 2 }]);
		reel.setFrame(2.2); // deduped
		expect(w.find('set-frame')).toHaveLength(1);
		expect(reel.settled).toBe(false);

		const frame = new FakeVideoFrame(2 * FAKE_FRAME_US);
		w.emit({
			t: 'frame',
			id,
			index: 2,
			frame: frame as unknown as VideoFrame,
			stats: { configures: 1, decodes: 3, dropped: 0, displayed: 1, reused: 0 }
		});
		expect(frames).toEqual([2]);
		expect(frame.closed).toBe(true);
		expect(reel.shownFrame).toBe(2);
		expect(reel.settled).toBe(true);
		await expect(reel.firstFrame).resolves.toBe(2);

		const inspect = reel.inspect();
		const diag = w.find('diag')[0];
		expect(diag).toBeDefined();
		w.emit({ t: 'diag', id, diagnostics: { ...reel.diagnostics, fed: 2 } });
		await expect(inspect).resolves.toMatchObject({ mode: 'worker', fed: 2 });

		reel.dispose();
		expect(w.find('dispose')).toEqual([{ t: 'dispose', id, evictCache: false }]);
		s.dispose();
		expect(w.terminated).toBe(true);
	});

	it('closes a frame the worker posted before it saw the reel disposed', async () => {
		const { s, reel, frames, w, id } = await workerReel();
		reel.setFrame(2);
		reel.dispose();

		// Decoded and posted before the worker read the dispose: no reel is left to take it.
		const frame = new FakeVideoFrame(2 * FAKE_FRAME_US);
		w.emit({
			t: 'frame',
			id,
			index: 2,
			frame: frame as unknown as VideoFrame,
			stats: { configures: 1, decodes: 3, dropped: 0, displayed: 1, reused: 0 }
		});
		expect(frame.closed).toBe(true);
		expect(frames).toEqual([]);
		s.dispose();
	});

	it('fails over to the main thread when the worker dies, re-issuing the last request', async () => {
		const { s, url, reel, frames, w, file } = await workerReel();
		// The bytes the main-thread decoder will need once it takes over.
		mountReel(s, url, file);
		const lost: string[] = [];
		s.on('worker-lost', (reason) => lost.push(reason));
		reel.setFrame(7);

		w.error('gpu process crashed');
		expect(lost).toEqual(['gpu process crashed']);
		expect(s.mode).toBe('main');
		expect(w.terminated).toBe(true);

		for (let i = 0; i < 50 && !(reel.mode === 'main' && reel.state === 'ready'); i++) {
			await settle();
		}
		expect(reel.mode).toBe('main');
		expect(reel.state).toBe('ready');
		// The request the worker never answered is re-issued on the new decoder.
		expect(frames).toEqual([7]);
		expect(reel.settled).toBe(true);

		// And a prefetch that was in flight retries on the main thread.
		s.dispose();
	});

	it('a reel that failed to come up because the worker died also fails over', async () => {
		const s = createSession({ logger: null });
		const url = nextUrl();
		const file = fakeReel();
		mountReel(s, url, file);
		const reel = s.open(url, { onFrame: () => {} });
		await settle(20);
		worker().error('boom');
		await reel.ready;
		expect(reel.mode).toBe('main');
		s.dispose();
	});

	it('prefetch runs in the worker and reports completion', async () => {
		const s = createSession({ logger: null });
		const url = nextUrl();
		const progress: Array<[number, number]> = [];
		const done = s.prefetch(url, { onProgress: (l, t) => progress.push([l, t]) });
		await settle(20);
		const w = worker();
		const req = w.find('prefetch')[0];
		expect(req).toMatchObject({ url, wantProgress: true, priority: undefined });
		w.emit({ t: 'progress', req: req.req, loaded: 10, total: 100 });
		w.emit({ t: 'prefetch-done', req: req.req });
		w.emit({ t: 'cached', url });
		await done;
		expect(progress).toEqual([[10, 100]]);
		expect(s.isCached(url)).toBe(true);
		s.evict(url);
		expect(s.isCached(url)).toBe(false);
		expect(w.find('evict')).toEqual([{ t: 'evict', url }]);
		s.dispose();
	});

	it('prefetch asks at the session prefetchPriority', async () => {
		const s = createSession({ logger: null, prefetchPriority: 'low' });
		const url = nextUrl();
		const done = s.prefetch(url);
		await settle(20);
		const w = worker();
		const req = w.find('prefetch')[0];
		expect(req).toMatchObject({ url, priority: 'low' });
		w.emit({ t: 'prefetch-done', req: req.req });
		await done;
		s.dispose();
	});

	it("hands what the worker logs to the session's logger, at its level", async () => {
		const heard: string[] = [];
		const s = createSession({
			logger: {
				warn: (code, ...values) => heard.push(`warn ${code} ${values.join(' ')}`),
				error: (code, ...values) => heard.push(`error ${code} ${values.join(' ')}`)
			}
		});
		await s.warm();
		worker().emit({ t: 'log', level: 'warn', code: 'W3', values: ['a.reel', 'R1'] });
		worker().emit({ t: 'log', level: 'error', code: 'W14', values: ['a.reel', 'gone'] });
		expect(heard).toEqual(['warn W3 a.reel R1', 'error W14 a.reel gone']);
		s.dispose();
	});
});

/** A handoff over a fake file: the body and a correct suffix tail. */
function handoffFor(file: FakeReel, url: string, { tailOk = true, tailHead = false } = {}) {
	const size = file.bytes.byteLength;
	const take = Math.min(65536, size);
	if (tailHead) {
		// sirv's answer to bytes=-65536: the first 65536 bytes, as a 206.
		const head = Promise.resolve(
			new Response(new Uint8Array(file.bytes.subarray(0, take)), {
				status: 206,
				headers: { 'content-range': `bytes 0-${take - 1}/${size}` }
			})
		);
		const body = Promise.resolve(new Response(new Uint8Array(file.bytes), { status: 200 }));
		return { handoff: { url, body, tail: head, abort: () => {} }, aborted: false };
	}
	const body = Promise.resolve(
		new Response(new Uint8Array(file.bytes), {
			status: 200,
			headers: { 'content-length': String(size) }
		})
	);
	const tail = Promise.resolve(
		tailOk
			? new Response(new Uint8Array(file.bytes.subarray(size - take)), {
					status: 206,
					headers: { 'content-range': `bytes ${size - take}-${size - 1}/${size}` }
				})
			: new Response(new Uint8Array(file.bytes), { status: 200 })
	);
	let aborted = false;
	return {
		handoff: { url, body, tail, abort: () => (aborted = true) },
		get aborted() {
			return aborted;
		}
	};
}

describe('reduced motion', () => {
	/** A reduced-motion preference the test flips, as `matchMedia` reports it and announces it. */
	function installMotionQuery(reduce: boolean) {
		const before = g.matchMedia;
		const listeners = new Set<(event: { matches: boolean }) => void>();
		const query = {
			matches: reduce,
			addEventListener: (_: string, fn: (event: { matches: boolean }) => void) => listeners.add(fn),
			removeEventListener: (_: string, fn: (event: { matches: boolean }) => void) =>
				listeners.delete(fn)
		};
		g.matchMedia = () => query;
		return {
			set(on: boolean) {
				query.matches = on;
				for (const fn of [...listeners]) fn({ matches: on });
			},
			get listening() {
				return listeners.size;
			},
			restore() {
				if (before === undefined) delete g.matchMedia;
				else g.matchMedia = before;
			}
		};
	}

	it('tells the worker to hold as it starts, and again whenever the visitor changes it', async () => {
		const motion = installMotionQuery(true);
		try {
			const s = createSession({ logger: null });
			await s.warm();
			const w = worker();
			expect(w.find('hold')).toEqual([{ t: 'hold', on: true }]);

			motion.set(false);
			expect(w.find('hold')).toEqual([
				{ t: 'hold', on: true },
				{ t: 'hold', on: false }
			]);

			s.dispose();
			expect(motion.listening).toBe(0);
		} finally {
			motion.restore();
		}
	});
});

describe('handoff', () => {
	it('is pumped into the worker as transferred chunks', async () => {
		const s = createSession({ logger: null, handoffs: 'manual' });
		const url = nextUrl();
		const file = fakeReel({ frameCount: 20, frameLen: 500 });
		const { handoff } = handoffFor(file, url);
		await expect(s.adoptHandoff(handoff, url)).resolves.toBe(true);
		await settle(40);
		const w = worker();
		// The worker's own settings aside (the reduced-motion hold), the pump opens first.
		const kinds = w.posted.map((p) => p.msg.t).filter((t) => t !== 'hold');
		expect(kinds[1]).toBe('pump-open');
		expect(kinds).toContain('pump-tail');
		// The body's messages are ordered among themselves; the tail lands whenever
		// its own read finishes, and the worker's source copes with either order.
		expect(kinds.indexOf('pump-body-meta')).toBeLessThan(kinds.indexOf('pump-chunk'));
		expect(kinds.lastIndexOf('pump-chunk')).toBeLessThan(kinds.indexOf('pump-body-done'));
		const tail = w.find('pump-tail')[0];
		expect(tail.total).toBe(file.bytes.byteLength);
		expect(tail.buffer).not.toBeNull();
		for (const p of w.posted) {
			if (p.msg.t === 'pump-chunk') expect(p.transfer).toEqual([p.msg.buffer]);
		}
		s.dispose();
	});

	it('passes a misparsed tail to the worker with its size and reason, for a second ask', async () => {
		const s = createSession({ logger: null, handoffs: 'manual' });
		const url = nextUrl();
		const file = fakeReel({ frameCount: 20, frameLen: 5000 });
		const size = file.bytes.byteLength;
		const { handoff } = handoffFor(file, url, { tailHead: true });
		await s.adoptHandoff(handoff, url);
		await settle(40);
		expect(worker().find('pump-tail')[0]).toMatchObject({
			status: 206,
			total: size,
			buffer: null,
			why: `R9 65536 bytes 0-65535/${size}`
		});
		s.dispose();
	});

	it('asks again on the main thread for a tail the host answered with the head', async () => {
		const file = fakeReel({ frameCount: 20, frameLen: 5000 });
		const size = file.bytes.byteLength;
		const server = rangeServer(file, { auto: true });
		const asked: Array<string | null> = [];
		const fetchFn = ((input: RequestInfo | URL, init?: RequestInit) => {
			asked.push((init?.headers as Record<string, string> | undefined)?.Range ?? null);
			return server.fetchFn(input, init);
		}) as typeof fetch;
		const warn = vi.fn();
		const s = createSession({
			mode: 'main',
			logger: { warn },
			handoffs: 'manual',
			fetch: fetchFn,
			persist: false
		});
		const url = nextUrl();
		const { handoff } = handoffFor(file, url, { tailHead: true });
		await s.adoptHandoff(handoff, url);
		const reel = s.open(url, { onFrame: () => {} });
		await reel.ready;
		await settle(40);
		expect(asked).toEqual([`bytes=${size - 65536}-`]);
		expect(warn).toHaveBeenCalledWith('W17', url, `R9 65536 bytes 0-65535/${size}`);
		s.dispose();
	});

	it('is adopted directly on the main thread, ahead of a prefetch of the same URL', async () => {
		const fetchFn = vi.fn(async () => new Response(null, { status: 500 }));
		const s = createSession({ mode: 'main', logger: null, handoffs: 'manual', fetch: fetchFn });
		const url = nextUrl();
		const file = fakeReel();
		const { handoff } = handoffFor(file, url);
		await s.adoptHandoff(handoff, url);
		await s.prefetch(url);
		expect(fetchFn).not.toHaveBeenCalled();
		expect(s.isCached(url)).toBe(true);
		s.dispose();
	});

	it('discards a handoff for a different URL', async () => {
		const s = createSession({ mode: 'main', logger: null });
		const file = fakeReel();
		const parked = handoffFor(file, 'test://other.reel');
		await expect(s.adoptHandoff(parked.handoff, nextUrl())).resolves.toBe(false);
		expect(parked.aborted).toBe(true);
		s.dispose();
	});

	it('holds an open and a prefetch racing a parked handoff until its pump has opened', async () => {
		for (const first of ['open', 'prefetch'] as const) {
			const s = createSession({ logger: null });
			const url = nextUrl();
			const { handoff } = handoffFor(fakeReel({ frameCount: 20, frameLen: 500 }), url);
			g.__scrubreel = { handoffs: { [url]: handoff } };
			const call = {
				open: () => s.open(url, { onFrame: () => {} }),
				prefetch: () => s.prefetch(url).catch(() => {})
			};
			call[first]();
			call[first === 'open' ? 'prefetch' : 'open']();
			await until(() => !!worker()?.find('create').length && !!worker().find('prefetch').length);
			// One download: the pump is open in the worker before either asks for the URL.
			const kinds = worker().posted.map((p) => p.msg.t);
			expect(kinds).toContain('pump-open');
			expect(kinds.indexOf('pump-open')).toBeLessThan(kinds.indexOf('create'));
			expect(kinds.indexOf('pump-open')).toBeLessThan(kinds.indexOf('prefetch'));
			delete g.__scrubreel;
			s.dispose();
		}
	});

	it('holds an open of the URL while a manual adoption is still under way', async () => {
		const s = createSession({ logger: null, handoffs: 'manual' });
		const url = nextUrl();
		const { handoff } = handoffFor(fakeReel({ frameCount: 20, frameLen: 500 }), url);
		const adopted = s.adoptHandoff(handoff, url);
		s.open(url, { onFrame: () => {} });
		await adopted;
		await until(() => !!worker()?.find('create').length);
		const kinds = worker().posted.map((p) => p.msg.t);
		expect(kinds.indexOf('pump-open')).toBeGreaterThan(-1);
		expect(kinds.indexOf('pump-open')).toBeLessThan(kinds.indexOf('create'));
		s.dispose();
	});

	it('is taken from the registry automatically by open()', async () => {
		const fetchFn = vi.fn(async () => new Response(null, { status: 500 }));
		const s = createSession({ mode: 'main', logger: null, fetch: fetchFn });
		const url = nextUrl();
		const file = fakeReel();
		const { handoff } = handoffFor(file, url);
		g.__scrubreel = { handoffs: { [url]: handoff } };
		try {
			const reel = s.open(url, { onFrame: () => {} });
			await reel.ready;
			expect(fetchFn).not.toHaveBeenCalled();
			expect(
				(g.__scrubreel as { handoffs: Record<string, unknown> }).handoffs[url]
			).toBeUndefined();
		} finally {
			delete g.__scrubreel;
			s.dispose();
		}
	});
});

describe('mountBytes', () => {
	it('registers a whole file on the main thread; a later open never fetches', async () => {
		const fetchFn = vi.fn(async () => new Response(null, { status: 500 }));
		const s = createSession({ mode: 'main', logger: null, fetch: fetchFn });
		const url = nextUrl();
		const file = fakeReel({ frameCount: 8 });
		const frames: number[] = [];
		// Not awaited on purpose: an open issued in the same tick must still find the bytes.
		void s.mountBytes(url, file.bytes);
		const reel = s.open(url, { onFrame: (_f, i) => frames.push(i) });
		await reel.ready;
		expect(fetchFn).not.toHaveBeenCalled();
		expect(s.isCached(url)).toBe(true);
		reel.setFrame(3);
		expect(frames).toEqual([3]);
		s.dispose();
	});

	it('transfers the buffer to the worker', async () => {
		const s = createSession({ logger: null });
		const url = nextUrl();
		const file = fakeReel();
		await s.mountBytes(url, file.bytes);
		const w = worker();
		const mount = w.posted.find((p) => p.msg.t === 'mount');
		expect(mount).toBeDefined();
		if (mount?.msg.t !== 'mount') throw new Error('unreachable');
		expect(mount.msg.url).toBe(url);
		expect(mount.msg.buffer.byteLength).toBe(file.bytes.byteLength);
		expect(mount.transfer).toEqual([mount.msg.buffer]);
		expect(s.isCached(url)).toBe(true);
		s.dispose();
	});
});

/** A fetch that serves one fake file with proper body and suffix-range answers. */
function servingFetch(file: FakeReel, calls: string[] = []) {
	const size = file.bytes.byteLength;
	return (async (input: RequestInfo | URL, init?: RequestInit) => {
		calls.push(String(input));
		const range = (init?.headers as Record<string, string> | undefined)?.Range;
		if (range) {
			const take = Math.min(Number(range.replace('bytes=-', '')), size);
			return new Response(new Uint8Array(file.bytes.subarray(size - take)), {
				status: 206,
				headers: { 'content-range': `bytes ${size - take}-${size - 1}/${size}` }
			});
		}
		return new Response(new Uint8Array(file.bytes), {
			status: 200,
			headers: { 'content-length': String(size) }
		});
	}) as unknown as typeof fetch;
}

/** A store holding `file` at `url`, whose reads wait for `release()`, as a slow Cache API does. */
function heldStore(url: string, file: FakeReel) {
	const inner = memoryStore();
	inner.entries.set(url, file.bytes);
	let release!: () => void;
	const gate = new Promise<void>((resolve) => (release = resolve));
	const reads: string[] = [];
	const store = {
		...inner,
		async get(key: string) {
			reads.push(key);
			await gate;
			return inner.get(key);
		}
	};
	return { store, release, reads };
}

describe('persist', () => {
	it('holds a prefetch racing an open until the store read the open started has mounted', async () => {
		const file = fakeReel({ frameCount: 8 });
		const url = nextUrl();
		const { store, release, reads } = heldStore(url, file);
		const calls: string[] = [];
		const s = createSession({
			mode: 'main',
			logger: null,
			fetch: servingFetch(file, calls),
			persist: { store }
		});
		const reel = s.open(url, { onFrame: () => {} });
		const done = s.prefetch(url);
		await until(() => false, 5); // the store still answering, a caller that did not wait goes on
		release();
		await done;
		await reel.ready;
		expect(calls).toEqual([]);
		expect(reads).toEqual([url]);
		s.dispose();
	});

	it('in worker mode, mounts the stored file before any create or prefetch reaches the worker', async () => {
		const file = fakeReel();
		const url = nextUrl();
		const { store, release } = heldStore(url, file);
		const s = createSession({ logger: null, persist: { store } });
		s.open(url, { onFrame: () => {} });
		s.open(url, { onFrame: () => {} });
		const done = s.prefetch(url).catch(() => {});
		await until(() => false, 5); // the store still answering, a caller that did not wait goes on
		release();
		await until(() => worker()?.find('create').length === 2 && !!worker().find('prefetch').length);
		const kinds = worker()
			.posted.map((p) => p.msg.t)
			.filter((t) => t === 'mount' || t === 'create' || t === 'prefetch');
		expect(kinds).toEqual(['mount', 'create', 'create', 'prefetch']);
		s.dispose();
		await done;
	});

	it('reads the store again for a URL evicted from the live cache', async () => {
		const file = fakeReel({ frameCount: 8 });
		const url = nextUrl();
		const store = memoryStore();
		store.entries.set(url, file.bytes);
		const calls: string[] = [];
		const s = createSession({
			mode: 'main',
			logger: null,
			fetch: servingFetch(file, calls),
			persist: { store }
		});
		await s.prefetch(url);
		expect(s.isCached(url)).toBe(true);
		s.evict(url);
		expect(s.isCached(url)).toBe(false);
		const reel = s.open(url, { onFrame: () => {} });
		await reel.ready;
		expect(s.isCached(url)).toBe(true);
		expect(calls).toEqual([]);
		s.dispose();
	});

	it('reads the store again once the worker is lost, so the re-bound reel never fetches', async () => {
		const file = fakeReel();
		const url = nextUrl();
		const store = memoryStore();
		store.entries.set(url, file.bytes);
		const calls: string[] = [];
		const s = createSession({ logger: null, fetch: servingFetch(file, calls), persist: { store } });
		const reel = s.open(url, { onFrame: () => {} });
		await until(() => !!worker()?.find('create').length);
		const w = worker();
		expect(w.find('mount')).toHaveLength(1);
		w.emit({ t: 'ready', id: w.find('create')[0].id, header: file.header });
		await reel.ready;

		w.error('gpu process crashed');
		await until(() => reel.mode === 'main' && reel.state === 'ready');
		expect(reel.mode).toBe('main');
		expect(reel.state).toBe('ready');
		expect(calls).toEqual([]);
		s.dispose();
	});

	it('writes a prefetch retried on the main thread after a lost worker to the store', async () => {
		const file = fakeReel({ frameCount: 8 });
		const url = nextUrl();
		const store = memoryStore();
		const s = createSession({ logger: null, fetch: servingFetch(file), persist: { store } });
		const done = s.prefetch(url);
		await until(() => !!worker()?.find('prefetch').length);
		worker().error('gpu process crashed');
		await done;
		await until(() => store.entries.has(url));
		expect(store.entries.get(url)).toEqual(file.bytes);
		s.dispose();
	});

	it('writes a completed download to the store and mounts from it next time', async () => {
		const store = memoryStore();
		const file = fakeReel({ frameCount: 8 });
		const url = nextUrl();
		const calls: string[] = [];
		const first = createSession({
			mode: 'main',
			logger: null,
			fetch: servingFetch(file, calls),
			persist: { store }
		});
		const reel = first.open(url, { onFrame: () => {} });
		await reel.ready;
		for (let i = 0; i < 50 && !store.entries.has(url); i++) await settle();
		expect(store.entries.get(url)).toEqual(file.bytes);
		expect(calls.length).toBe(2); // body + tail, once
		first.dispose();

		const failing = vi.fn(async () => new Response(null, { status: 500 }));
		const second = createSession({
			mode: 'main',
			logger: null,
			fetch: failing as unknown as typeof fetch,
			persist: { store }
		});
		const frames: number[] = [];
		const again = second.open(url, { onFrame: (_f, i) => frames.push(i) });
		await again.ready;
		again.setFrame(3);
		expect(frames).toEqual([3]);
		expect(failing).not.toHaveBeenCalled();
		expect(second.store).toBe(store);
		await second.clearPersisted();
		expect(store.entries.size).toBe(0);
		second.dispose();
	});

	it('asks the worker for the bytes of a completed file', async () => {
		const store = memoryStore();
		const s = createSession({ logger: null, persist: { store } });
		const url = nextUrl();
		const file = fakeReel();
		const done = s.prefetch(url);
		await settle(20);
		const w = worker();
		const req = w.find('prefetch')[0];
		w.emit({ t: 'prefetch-done', req: req.req });
		await done;
		w.emit({ t: 'cached', url });
		const read = w.find('read')[0];
		expect(read).toMatchObject({ url });
		const buffer = file.bytes.buffer.slice(0) as ArrayBuffer;
		w.emit({ t: 'bytes', req: read.req, url, buffer });
		await settle();
		expect(store.entries.get(url)).toEqual(new Uint8Array(buffer));
		// Once is enough: a second `cached` for the same URL does not ask again.
		w.emit({ t: 'cached', url });
		expect(w.find('read')).toHaveLength(1);
		s.dispose();
	});
});

describe('the default session', () => {
	it('is configured before first use, and refuses afterwards', async () => {
		configure({ mode: 'main', logger: null });
		expect(session()).toBeInstanceOf(ReelSession);
		const url = nextUrl();
		mountReel(session(), url, fakeReel());
		const reel = openReel(url, { onFrame: () => {} });
		await reel.ready;
		expect(reel.mode).toBe('main');
		expect(() => configure({ mode: 'main' })).toThrow(/E3\b/);
		shutdown();
		expect(reel.state).toBe('disposed');
		expect(() => configure({ mode: 'main', logger: null })).not.toThrow();
	});
});
