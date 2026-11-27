import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseContentRange, parseContentRangeTotal, sameOrigin } from './http';
import {
	ByteRanges,
	SEEK_MIN_GAIN,
	SourceCache,
	rangeFrom,
	responseTail,
	type ReelTail
} from './source';
import { controlledBody, fakeReel, goodTail, ignoredTail, rangeServer, settle } from './testing';

let cache: SourceCache;
beforeEach(() => {
	cache = new SourceCache();
});

let n = 0;
const url = () => `test://af/${n++}`;

describe('SourceCache: progressive', () => {
	it('resolves the header from the range tail while the body still streams', async () => {
		const file = fakeReel({ frameCount: 10, frameLen: 100 });
		const body = controlledBody(file.bytes);
		const source = cache.openWith(url(), undefined, body.input, goodTail(file));

		body.feed(250); // frames 0 and 1 fully down, frame 2 partial
		const header = await source.header;
		expect(header.header.totalFrames).toBe(10);
		expect(header.sampleBytes).toBe(file.sampleBytes);
		expect(header.buffer.byteLength).toBe(file.bytes.byteLength);
		expect(source.completed).toBe(false);
		expect(source.validBytes).toBe(250);

		// The buffer really holds the early bytes at their final offsets.
		expect(new Uint8Array(header.buffer)[0]).toBe(1);
		expect(new Uint8Array(header.buffer)[150]).toBe(2);

		body.finish();
		await source.complete;
		expect(source.completed).toBe(true);
		expect(source.validBytes).toBe(file.sampleBytes);
		expect(new Uint8Array(header.buffer)).toEqual(file.bytes);
	});

	it('advances the watermark and notifies as bytes land', async () => {
		const file = fakeReel({ frameCount: 10, frameLen: 100 });
		const body = controlledBody(file.bytes);
		const source = cache.openWith(url(), undefined, body.input, goodTail(file));
		await settle();

		const seen: number[] = [];
		source.onAdvance(() => seen.push(source.validBytes));
		body.feed(100);
		await settle();
		body.feed(350);
		await settle();
		expect(seen).toEqual([100, 450]);

		body.finish();
		await source.complete;
		// The watermark never counts manifest bytes as samples.
		expect(source.validBytes).toBe(file.sampleBytes);
	});

	it('reports progress toward frame 0 once the manifest is known', async () => {
		const file = fakeReel({ frameCount: 10, frameLen: 100 });
		const body = controlledBody(file.bytes);
		const reports: Array<[number, number]> = [];
		cache.openWith(
			url(),
			{ onProgress: (loaded, total) => reports.push([loaded, total]) },
			body.input,
			goodTail(file)
		);
		await settle();
		body.feed(50);
		await settle();
		body.feed(50);
		await settle();
		const last = reports[reports.length - 1];
		// frames[0] spans bytes 0..100: the reveal gate, not the whole file.
		expect(last).toEqual([100, 100]);
	});

	it('recovers a manifest longer than the tail slice through the follow-up range', async () => {
		const file = fakeReel({ frameCount: 24, frameLen: 100 });
		// A tail of 16 bytes holds the trailer but not the JSON.
		const shortTail: Promise<ReelTail> = Promise.resolve({
			status: 206,
			total: file.bytes.byteLength,
			bytes: file.bytes.subarray(file.bytes.byteLength - 16)
		});
		const followUp = vi.fn(async (start: number) => file.bytes.subarray(start));
		const body = controlledBody(file.bytes);
		const source = cache.openWith(url(), undefined, body.input, shortTail, followUp);
		body.feed(100);
		const header = await source.header;
		expect(header.header.totalFrames).toBe(24);
		expect(followUp).toHaveBeenCalledWith(file.sampleBytes);
		body.finish();
		await source.complete;
	});

	it('rejects a body that overruns or undershoots the declared size', async () => {
		const file = fakeReel({ frameCount: 4, frameLen: 50 });
		const short = controlledBody(file.bytes.subarray(0, file.bytes.byteLength - 10), {
			contentLength: file.bytes.byteLength
		});
		const source = cache.openWith(url(), undefined, short.input, goodTail(file));
		short.feed(100);
		await source.header;
		short.finish();
		await expect(source.complete).rejects.toThrow(/E30/);
	});

	it('rejects a body longer than the tail declared the file to be', async () => {
		const file = fakeReel({ frameCount: 4, frameLen: 50 });
		const padded = new Uint8Array(file.bytes.byteLength + 64);
		padded.set(file.bytes);
		// contentLength null keeps the progressive path, since a transfer encoding is
		// exactly how a body and its declared size come to disagree.
		const long = controlledBody(padded, { contentLength: null });
		const source = cache.openWith(url(), undefined, long.input, goodTail(file));
		long.feed(100);
		await source.header;
		long.finish();
		await expect(source.complete).rejects.toThrow(/E28/);
	});
});

describe('SourceCache: fallback', () => {
	it('a server that ignores Range degrades to the whole-file path', async () => {
		const file = fakeReel({ frameCount: 6 });
		const body = controlledBody(file.bytes);
		const source = cache.openWith(url(), undefined, body.input, ignoredTail());
		body.feed(200);
		await settle();

		let headerSettled = false;
		void source.header.then(() => {
			headerSettled = true;
		});
		await settle();
		expect(headerSettled).toBe(false);

		body.finish();
		const header = await source.header;
		await source.complete;
		expect(header.header.totalFrames).toBe(6);
		expect(source.validBytes).toBe(file.sampleBytes);
		expect(new Uint8Array(header.buffer)).toEqual(file.bytes);
	});

	it('no tail at all behaves the same', async () => {
		const file = fakeReel({ frameCount: 6 });
		const body = controlledBody(file.bytes);
		const source = cache.openWith(url(), undefined, body.input, null);
		body.finish();
		const header = await source.header;
		expect(header.header.totalFrames).toBe(6);
	});

	it('disagreeing sizes (transfer encoding) refuse the progressive buffer', async () => {
		const file = fakeReel({ frameCount: 6 });
		// Content-Length lies relative to the tail's total.
		const body = controlledBody(file.bytes, { contentLength: file.bytes.byteLength - 7 });
		const source = cache.openWith(url(), undefined, body.input, goodTail(file));
		body.feed(100);
		await settle();
		let headerSettled = false;
		void source.header.then(() => {
			headerSettled = true;
		});
		await settle();
		expect(headerSettled).toBe(false);
		body.finish();
		await source.complete;
		expect((await source.header).header.totalFrames).toBe(6);
	});

	it('says why, once per host, when the host is the reason', async () => {
		const warned: string[] = [];
		const logged = new SourceCache({ logger: { warn: (...said) => warned.push(said.join(' ')) } });
		const file = fakeReel({ frameCount: 6 });

		for (const name of ['a', 'b']) {
			const body = controlledBody(file.bytes);
			const source = logged.openWith(
				`https://media.example/${name}.reel`,
				undefined,
				body.input,
				ignoredTail()
			);
			body.feed(200);
			await settle();
			body.finish();
			await source.complete;
		}

		expect(warned).toEqual(['W4 https://media.example/a.reel R3 200']);
	});

	it('names the wrong span, and the compression that disagreeing sizes mean', async () => {
		const warned: string[] = [];
		const logged = new SourceCache({ logger: { warn: (...said) => warned.push(said.join(' ')) } });
		const file = fakeReel({ frameCount: 6 });
		const size = file.bytes.byteLength;

		const head = controlledBody(file.bytes);
		const wrong = responseTail(
			new Response(new Uint8Array(file.bytes.subarray(0, 64)), {
				status: 206,
				headers: { 'content-range': `bytes 0-63/${size}` }
			}),
			64
		);
		const first = logged.openWith('https://one.example/a.reel', undefined, head.input, wrong);
		head.feed(100);
		await settle();
		head.finish();
		await first.complete;

		const squeezed = controlledBody(file.bytes, { contentLength: size - 7 });
		const second = logged.openWith(
			'https://two.example/a.reel',
			undefined,
			squeezed.input,
			goodTail(file)
		);
		squeezed.feed(100);
		await settle();
		squeezed.finish();
		await second.complete;

		expect(warned).toEqual([
			`W4 https://one.example/a.reel R9 64 bytes 0-63/${size}`,
			`W4 https://two.example/a.reel R6 ${size - 7} ${size}`
		]);
	});

	it('blames the host for its own download, and names the handoff for an adopted one', async () => {
		const warned: string[] = [];
		const logged = new SourceCache({ logger: { warn: (...said) => warned.push(said.join(' ')) } });
		const file = fakeReel({ frameCount: 6 });
		// A host that ignores Range: the whole file, with a 200, whatever was asked.
		const whole = (async () =>
			new Response(new Uint8Array(file.bytes), { status: 200 })) as unknown as typeof fetch;

		await logged.open('https://own.example/a.reel', undefined, whole).complete;

		const body = controlledBody(file.bytes);
		const adopted = logged.openWith(
			'https://handoff.example/a.reel',
			undefined,
			body.input,
			ignoredTail()
		);
		body.feed(200);
		await settle();
		body.finish();
		await adopted.complete;

		expect(warned).toEqual([
			expect.stringMatching(/^W3 https:\/\/own\.example\/a\.reel R/),
			expect.stringMatching(/^W4 https:\/\/handoff\.example\/a\.reel R/)
		]);
	});

	it('warns when a download dies after its header arrived, but not when it was aborted', async () => {
		const warned: string[] = [];
		const logged = new SourceCache({ logger: { warn: (...said) => warned.push(said.join(' ')) } });
		const file = fakeReel({ frameCount: 6 });

		const dropped = controlledBody(file.bytes);
		const first = logged.openWith(
			'https://media.example/dropped.reel',
			undefined,
			dropped.input,
			goodTail(file)
		);
		dropped.feed(200);
		await first.header;
		dropped.fail(new Error('connection reset'));
		await expect(first.complete).rejects.toThrow(/connection reset/);

		const stopped = controlledBody(file.bytes);
		const second = logged.openWith(
			'https://media.example/stopped.reel',
			undefined,
			stopped.input,
			goodTail(file)
		);
		stopped.feed(200);
		await second.header;
		stopped.fail(new DOMException('evicted', 'AbortError'));
		await expect(second.complete).rejects.toThrow(/evicted/);

		expect(warned).toEqual(['W5 https://media.example/dropped.reel connection reset']);
	});

	it('stays quiet for a mounted file, a missing tail, and a body that lands before the tail answers', async () => {
		const warned: string[] = [];
		const logged = new SourceCache({ logger: { warn: (...said) => warned.push(said.join(' ')) } });
		const file = fakeReel({ frameCount: 6 });

		await logged.mount('https://media.example/mounted.reel', file.bytes).complete;

		const untailed = controlledBody(file.bytes);
		const one = logged.openWith(
			'https://media.example/untailed.reel',
			undefined,
			untailed.input,
			null
		);
		untailed.finish();
		await one.complete;

		// The whole body is in before the tail has answered: nothing was waited for.
		const quick = controlledBody(file.bytes);
		const two = logged.openWith(
			'https://media.example/quick.reel',
			undefined,
			quick.input,
			new Promise<ReelTail>(() => {})
		);
		quick.finish();
		await two.complete;

		expect(warned).toEqual([]);
	});

	it('a body with no content length still lands (grown buffer)', async () => {
		const file = fakeReel({ frameCount: 6 });
		const body = controlledBody(file.bytes, { contentLength: null });
		const source = cache.openWith(url(), undefined, body.input, ignoredTail());
		body.feed(70000);
		body.finish();
		const header = await source.header;
		expect(new Uint8Array(header.buffer)).toEqual(file.bytes);
	});
});

// Chrome's HTTP cache lets one request at a time write an entry. A Range
// request for a URL whose plain GET is still streaming waits for it, for up
// to 20 s, wherever the response can be cached: the header would arrive with
// the last byte of the body.
describe("SourceCache: the browser's HTTP cache", () => {
	const asking = (server: ReturnType<typeof rangeServer>) => {
		const asked: Array<{ range: string | null; cache: RequestCache | undefined }> = [];
		const fetchFn = ((input: RequestInfo | URL, init?: RequestInit) => {
			asked.push({
				range: (init?.headers as Record<string, string> | undefined)?.Range ?? null,
				cache: init?.cache
			});
			return server.fetchFn(input, init);
		}) as typeof fetch;
		return { asked, fetchFn };
	};

	it('asks for the header past the cache, and for the body and a seek through it', async () => {
		const file = bigAf();
		const server = rangeServer(file);
		const { asked, fetchFn } = asking(server);
		const source = cache.open(url(), undefined, fetchFn);

		expect(asked).toEqual([
			{ range: null, cache: undefined },
			{ range: 'bytes=-65536', cache: 'no-store' }
		]);

		server.find('bytes=-65536')!.finish();
		server.requests.find((r) => r.range === null)!.feed(20 * 1024);
		await settle(20);

		// A seek's range starts once the body has been let go, so nothing holds it,
		// and it is worth keeping for the next visit.
		const key = file.header.frames[150];
		source.seek(key.o);
		await settle(20);
		expect(asked.at(-1)).toEqual({ range: `bytes=${key.o}-`, cache: undefined });
	});

	it("asks for the rest of a header the tail didn't hold the same way", async () => {
		const file = fakeReel({ frameCount: 10, frameLen: 100 });
		const server = rangeServer(file, { auto: true });
		const { asked, fetchFn } = asking(server);

		await rangeFrom('test://af/follow-up', 40, fetchFn);

		expect(asked).toEqual([{ range: 'bytes=40-', cache: 'no-store' }]);
	});
});

describe('SourceCache: hosts that compress, and hosts that misparse the suffix form', () => {
	const page = 'https://site.example/index.html';
	beforeEach(() => {
		vi.stubGlobal('location', { href: page, origin: 'https://site.example' });
	});
	afterEach(() => {
		vi.unstubAllGlobals();
	});

	/** What each request carried, then the answer `serve` gives it. */
	const recording = (serve: (range: string | null, init?: RequestInit) => Promise<Response>) => {
		const asked: Array<string | null> = [];
		const fetchFn = ((_input: RequestInfo | URL, init?: RequestInit) => {
			const range = (init?.headers as Record<string, string> | undefined)?.Range ?? null;
			asked.push(range);
			return serve(range, init);
		}) as typeof fetch;
		return { asked, fetchFn };
	};

	it('asks for a same-origin body with Range: bytes=0-, and a cross-origin one without', async () => {
		expect(sameOrigin('/reels/a.reel')).toBe(true);
		expect(sameOrigin('https://site.example/reels/a.reel')).toBe(true);
		expect(sameOrigin('https://cdn.example/reels/a.reel')).toBe(false);

		const file = fakeReel({ frameCount: 10, frameLen: 100 });
		const own = rangeServer(file, { auto: true });
		const { asked: ownAsked, fetchFn: ownFetch } = recording((_r, init) => own.fetchFn('', init));
		await cache.open('https://site.example/reels/a.reel', undefined, ownFetch).complete;
		expect(ownAsked.slice(0, 2)).toEqual(['bytes=0-', 'bytes=-65536']);

		const cdn = rangeServer(file, { auto: true });
		const { asked: cdnAsked, fetchFn: cdnFetch } = recording((_r, init) => cdn.fetchFn('', init));
		await cache.open('https://cdn.example/reels/a.reel', undefined, cdnFetch).complete;
		expect(cdnAsked.slice(0, 2)).toEqual([null, 'bytes=-65536']);
	});

	it('loads in pieces from a same-origin host that compresses unranged answers', async () => {
		const warned: string[] = [];
		const logged = new SourceCache({ logger: { warn: (...said) => warned.push(said.join(' ')) } });
		const file = bigAf();
		const server = rangeServer(file);
		// GitHub Pages: an unranged GET of octet-stream comes back gzipped, so its Content-Length
		// is the compressed size. A ranged one comes back as it is.
		const { fetchFn } = recording(async (range, init) => {
			const response = await server.fetchFn('', init);
			if (range !== null) return response;
			const headers = new Headers(response.headers);
			headers.set('content-length', String(Math.floor(file.bytes.byteLength / 3)));
			return new Response(response.body, { status: 200, headers });
		});
		const source = logged.open('https://site.example/reels/big.reel', undefined, fetchFn);

		server.find('bytes=-65536')!.finish();
		server.find('bytes=0-')!.feed(20 * 1024);
		const header = await source.header;
		expect(source.completed).toBe(false);
		expect(header.header.totalFrames).toBe(200);

		server.find('bytes=0-')!.finish();
		await source.complete;
		expectSameBytes(new Uint8Array(header.buffer), file.bytes);
		expect(warned).toEqual([]);
	});

	it('takes a 206 body that stops short of the end, and fetches the rest', async () => {
		const file = fakeReel({ frameCount: 40, gop: 10, frameLen: 2048 });
		const size = file.bytes.byteLength;
		const server = rangeServer(file, { auto: true });
		// A host that caps an open-ended range: bytes=0- gets the first 16 KB, as a 206.
		const { asked, fetchFn } = recording(async (range, init) => {
			if (range !== 'bytes=0-') return server.fetchFn('', init);
			const cut = 16 * 1024;
			return new Response(new Uint8Array(file.bytes.subarray(0, cut)), {
				status: 206,
				headers: { 'content-range': `bytes 0-${cut - 1}/${size}`, 'content-length': String(cut) }
			});
		});
		const source = cache.open('https://site.example/reels/capped.reel', undefined, fetchFn);
		// The capped body lands whole before the tail has answered, and the rest comes by range.
		await source.complete;
		const { buffer } = await source.header;
		expectSameBytes(new Uint8Array(buffer), file.bytes);
		expect(asked).toContain(`bytes=${16 * 1024}-`);
	});

	it('asks again from the explicit offset when the suffix form is answered with the head', async () => {
		const warned: string[] = [];
		const logged = new SourceCache({ logger: { warn: (...said) => warned.push(said.join(' ')) } });
		const file = bigAf();
		const size = file.bytes.byteLength;
		const server = rangeServer(file, { auto: true });
		// sirv, behind `vite preview`: bytes=-65536 reads as bytes=0-65536.
		const misparse = (range: string | null, init?: RequestInit) =>
			range === 'bytes=-65536'
				? Promise.resolve(
						new Response(new Uint8Array(file.bytes.subarray(0, 65537)), {
							status: 206,
							headers: { 'content-range': `bytes 0-65536/${size}` }
						})
					)
				: server.fetchFn('', init);
		const one = recording(misparse);
		const source = logged.open('https://site.example/reels/one.reel', undefined, one.fetchFn);
		const header = await source.header;
		expect(header.header.totalFrames).toBe(200);
		await source.complete;
		expect(one.asked).toContain(`bytes=${size - 65536}-`);

		const two = recording(misparse);
		await logged.open('https://site.example/reels/two.reel', undefined, two.fetchFn).complete;

		// Once per host, with the span the host gave; a host that answers well says nothing.
		expect(warned).toEqual([
			`W17 https://site.example/reels/one.reel R9 65536 bytes 0-65536/${size}`
		]);
		const good = rangeServer(file, { auto: true });
		await logged.open('https://other.example/reels/good.reel', undefined, good.fetchFn).complete;
		expect(warned).toHaveLength(1);
	});

	it('falls back whole, as before, when the second ask is misanswered too', async () => {
		const warned: string[] = [];
		const logged = new SourceCache({
			tailBytes: 64,
			logger: { warn: (...said) => warned.push(said.join(' ')) }
		});
		const file = fakeReel({ frameCount: 6, frameLen: 100 });
		const size = file.bytes.byteLength;
		const body = controlledBody(file.bytes);
		// Every range but the body's is answered with the head of the file.
		const { asked, fetchFn } = recording(async (range) =>
			range === 'bytes=0-'
				? new Response(
						new ReadableStream({
							async start(controller) {
								for await (const chunk of (await body.input).chunks) controller.enqueue(chunk);
								controller.close();
							}
						}),
						{ status: 206, headers: { 'content-range': `bytes 0-${size - 1}/${size}` } }
					)
				: new Response(new Uint8Array(file.bytes.subarray(0, 64)), {
						status: 206,
						headers: { 'content-range': `bytes 0-63/${size}` }
					})
		);
		const source = logged.open('https://site.example/reels/bad.reel', undefined, fetchFn);
		body.feed(100);
		await settle(40);
		expect(asked).toEqual(['bytes=0-', 'bytes=-64', `bytes=${size - 64}-`]);
		body.finish();
		await source.complete;
		expect(warned).toEqual([`W3 https://site.example/reels/bad.reel R9 64 bytes 0-63/${size}`]);
	});
});

describe('SourceCache: keepTails', () => {
	const tailsAsked = (server: ReturnType<typeof rangeServer>) =>
		server.ranges.filter((range) => range !== null && range.startsWith('bytes=-')).length;

	it('opens a URL again after evict() without asking for its tail', async () => {
		const file = fakeReel({ frameCount: 10, frameLen: 100 });
		const server = rangeServer(file, { auto: true });
		const kept = new SourceCache({ fetch: server.fetchFn, keepTails: 4 });
		const u = url();
		await kept.open(u).complete;
		expect(tailsAsked(server)).toBe(1);
		kept.evict(u);
		const again = kept.open(u);
		const header = await again.header;
		expect(header.header.totalFrames).toBe(10);
		await again.complete;
		expect(tailsAsked(server)).toBe(1);
	});

	it('asks again without it, and past its limit', async () => {
		const file = fakeReel({ frameCount: 10, frameLen: 100 });
		const server = rangeServer(file, { auto: true });
		const none = new SourceCache({ fetch: server.fetchFn });
		const u = url();
		await none.open(u).complete;
		none.evict(u);
		await none.open(u).complete;
		expect(tailsAsked(server)).toBe(2);

		const one = new SourceCache({ fetch: server.fetchFn, keepTails: 1 });
		const a = url();
		const b = url();
		await one.open(a).complete;
		await one.open(b).complete;
		one.evict(a);
		one.evict(b);
		await one.open(a).complete;
		expect(tailsAsked(server)).toBe(5);
	});

	it('asks with the priority it is given', async () => {
		const file = fakeReel({ frameCount: 10, frameLen: 100 });
		const server = rangeServer(file, { auto: true });
		const seen: Array<string | undefined> = [];
		const fetchFn: typeof fetch = (input, init) => {
			seen.push((init as { priority?: string } | undefined)?.priority);
			return server.fetchFn(input, init);
		};
		await new SourceCache({ fetch: fetchFn }).open(url(), { priority: 'low' }).complete;
		expect(seen).toEqual(['low', 'low']);
	});
});

describe('SourceCache: cache', () => {
	it('one source per URL; later openers subscribe rather than refetch', async () => {
		const file = fakeReel();
		const body = controlledBody(file.bytes);
		const u = url();
		const first = cache.openWith(u, undefined, body.input, goodTail(file));
		const reports: number[] = [];
		const second = cache.openWith(u, { onProgress: (l) => reports.push(l) }, body.input, null);
		expect(second).toBe(first);
		body.feed(100);
		await settle();
		expect(reports.length).toBeGreaterThan(0);
	});

	it('failure evicts the entry so a retry can refetch', async () => {
		const file = fakeReel();
		const body = controlledBody(file.bytes);
		const u = url();
		const source = cache.openWith(u, undefined, body.input, goodTail(file));
		body.fail(new Error('network down'));
		await expect(source.complete).rejects.toThrow('network down');
		expect(cache.get(u)).toBeNull();
		expect(cache.isComplete(u)).toBe(false);
	});

	it('isComplete answers true only once every byte landed', async () => {
		const file = fakeReel();
		const body = controlledBody(file.bytes);
		const u = url();
		const source = cache.openWith(u, undefined, body.input, goodTail(file));
		body.feed(10);
		await source.header;
		expect(cache.isComplete(u)).toBe(false);
		body.finish();
		await source.complete;
		expect(cache.isComplete(u)).toBe(true);
	});
});

describe('content-range parsing', () => {
	it('reads spans and totals from well-formed ranges', () => {
		expect(parseContentRange('bytes 100-200/4096')).toEqual({ start: 100, end: 200, total: 4096 });
		expect(parseContentRangeTotal('bytes 100-200/4096')).toBe(4096);
	});

	it('rejects unknown totals, star spans and garbage', () => {
		expect(parseContentRange('bytes 100-200/*')?.total ?? null).toBeNull();
		expect(parseContentRange('bytes */4096')).toBeNull();
		expect(parseContentRange(null)).toBeNull();
		expect(parseContentRange('garbage')).toBeNull();
		expect(parseContentRange('bytes 300-200/4096')).toBeNull();
	});
});

describe('responseTail', () => {
	const file = fakeReel({ frameCount: 6, frameLen: 100 });
	const size = file.bytes.byteLength;

	it('accepts a correct suffix answer', async () => {
		const take = Math.min(64, size);
		const response = new Response(new Uint8Array(file.bytes.subarray(size - take)), {
			status: 206,
			headers: { 'content-range': `bytes ${size - take}-${size - 1}/${size}` }
		});
		const tail = await responseTail(response, 64);
		expect(tail.total).toBe(size);
		expect(tail.bytes?.byteLength).toBe(take);
	});

	it('rejects a server that answers the suffix form with the HEAD of the file', async () => {
		// vite's dev middleware answers `bytes=-64` with bytes 0-63. Taken at
		// face value the head would be mistaken for the tail.
		const response = new Response(new Uint8Array(file.bytes.subarray(0, 64)), {
			status: 206,
			headers: { 'content-range': `bytes 0-63/${size}` }
		});
		const tail = await responseTail(response, 64);
		expect(tail.bytes).toBeNull();
		// The size is right even when the span is not: it is where a second ask starts from.
		expect(tail.total).toBe(size);
		expect(tail.why).toBe(`R9 64 bytes 0-63/${size}`);
	});

	it('rejects a 200 (Range ignored) without reading the body', async () => {
		const response = new Response(new Uint8Array(file.bytes), { status: 200 });
		const tail = await responseTail(response, 64);
		expect(tail.status).toBe(200);
		expect(tail.bytes).toBeNull();
	});

	it('accepts a whole tiny file as its own tail', async () => {
		const response = new Response(new Uint8Array(file.bytes), {
			status: 206,
			headers: { 'content-range': `bytes 0-${size - 1}/${size}` }
		});
		const tail = await responseTail(response, 65536);
		expect(tail.total).toBe(size);
		expect(tail.bytes?.byteLength).toBe(size);
	});
});

describe('ByteRanges', () => {
	it('merges overlapping and adjacent spans', () => {
		const ranges = new ByteRanges();
		ranges.add(0, 100);
		ranges.add(200, 300);
		expect(ranges.total).toBe(200);
		expect(ranges.prefixEnd).toBe(100);
		// Adjacent, so the two collapse into one rather than sitting side by side.
		ranges.add(100, 200);
		expect(ranges.total).toBe(300);
		expect(ranges.prefixEnd).toBe(300);
	});

	it('answers coverage, gaps and island ends', () => {
		const ranges = new ByteRanges();
		ranges.add(0, 100);
		ranges.add(400, 900);

		expect(ranges.covers(0, 100)).toBe(true);
		expect(ranges.covers(0, 101)).toBe(false);
		// Spanning the hole is not covered even though both ends are resident.
		expect(ranges.covers(50, 500)).toBe(false);
		expect(ranges.covers(400, 900)).toBe(true);
		// An empty span is trivially satisfied: callers pass from > to freely.
		expect(ranges.covers(500, 500)).toBe(true);

		expect(ranges.firstGap(1000)).toEqual({ start: 100, end: 400 });
		expect(ranges.nextStartAfter(100)).toBe(400);
		expect(ranges.nextStartAfter(400)).toBe(null);

		// The island's watermark: how far a decoder reading from 400 can get.
		expect(ranges.endFrom(400)).toBe(900);
		expect(ranges.endFrom(600)).toBe(900);
		// Not resident answers with the byte itself, which reads as "nothing yet".
		expect(ranges.endFrom(200)).toBe(200);
	});

	it('reports no gap once the file is covered', () => {
		const ranges = new ByteRanges();
		ranges.add(0, 500);
		ranges.add(500, 1000);
		expect(ranges.firstGap(1000)).toBe(null);
		expect(ranges.prefixEnd).toBe(1000);
	});
});

/**
 * A reel-sized fake: seeking is deliberately declined for targets the
 * streaming body would reach anyway (SEEK_MIN_GAIN), so the file has to be
 * big enough for a deep landing to be genuinely far away.
 */
const bigAf = () => fakeReel({ frameCount: 200, gop: 10, frameLen: 8 * 1024 });

/**
 * `toEqual` on a typed array compares it element by element, which for a
 * `bigAf` file is seconds of CPU: enough to time a test out on a busy machine.
 * This checks every byte in one pass, and on a mismatch diffs only the bytes
 * from the first difference.
 */
function expectSameBytes(actual: Uint8Array, expected: Uint8Array): void {
	expect(actual.byteLength).toBe(expected.byteLength);
	const at = actual.findIndex((byte, i) => byte !== expected[i]);
	if (at === -1) return;
	expect(actual.subarray(at, at + 16), `bytes from ${at}`).toEqual(expected.subarray(at, at + 16));
}

describe('SourceCache: seeking to where the visitor landed', () => {
	it('abandons the body, fetches the landing GOP, then fills the gap behind it', async () => {
		const file = bigAf();
		const server = rangeServer(file);
		const source = cache.open(url(), undefined, server.fetchFn);

		// The tail settles the manifest; the body has delivered a little.
		server.find(`bytes=-65536`)!.finish();
		const body = server.requests.find((r) => r.range === null)!;
		body.feed(20 * 1024);
		await settle(20);
		expect(source.validBytes).toBe(20 * 1024);

		// Land on frame 150; its keyframe is 150, at byte 150 * 8 KB.
		const key = file.header.frames[150];
		source.seek(key.o);
		await settle(20);

		// The body was let go rather than left racing the seek for bandwidth.
		expect(body.cancelled).toBe(true);
		const seek = server.find(`bytes=${key.o}-`);
		expect(seek).toBeDefined();

		// One GOP of it is enough to decode where the visitor is standing:
		// which is the entire point: 80 KB, not the 1.2 MB in front of it.
		seek!.feed(10 * 8 * 1024);
		await settle(20);
		expect(source.covers(key.o, key.o + 10 * 8 * 1024)).toBe(true);
		// ...and the prefix has NOT moved, so this really did arrive out of order.
		expect(source.validBytes).toBe(20 * 1024);
		expect(source.seekStart).toBe(key.o);

		seek!.finish();
		await settle(20);

		// Everything the seek jumped over is still owed, and is asked for next.
		const gap = server.find(`bytes=${20 * 1024}-${key.o - 1}`);
		expect(gap).toBeDefined();
		gap!.finish();
		await source.complete;

		const header = await source.header;
		expectSameBytes(new Uint8Array(header.buffer), file.bytes);
		expect(source.validBytes).toBe(file.sampleBytes);
	});

	it('declines a seek the streaming body would reach anyway', async () => {
		const file = bigAf();
		const server = rangeServer(file);
		const source = cache.open(url(), undefined, server.fetchFn);
		server.find(`bytes=-65536`)!.finish();
		await settle(20);

		source.seek(SEEK_MIN_GAIN - 1);
		await settle(20);
		expect(source.seekStart).toBe(null);
		expect(server.ranges).not.toContain(`bytes=${SEEK_MIN_GAIN - 1}-`);
	});

	it('seeks once and only once', async () => {
		const file = bigAf();
		const server = rangeServer(file);
		const source = cache.open(url(), undefined, server.fetchFn);
		server.find(`bytes=-65536`)!.finish();
		await settle(20);

		const first = file.header.frames[100].o;
		const second = file.header.frames[150].o;
		source.seek(first);
		await settle(20);
		source.seek(second);
		await settle(20);

		expect(source.seekStart).toBe(first);
		expect(server.ranges).not.toContain(`bytes=${second}-`);
	});

	it('never lets a refused seek fail the reel', async () => {
		const file = bigAf();
		const server = rangeServer(file);
		// A server that serves the tail and the body but refuses every other range.
		const fetchFn = (async (input: unknown, init?: RequestInit) => {
			const range = (init?.headers as Record<string, string> | undefined)?.Range;
			if (range && !range.startsWith('bytes=-')) {
				return new Response(new Uint8Array(file.bytes), {
					status: 200,
					headers: { 'content-length': String(file.bytes.byteLength) }
				});
			}
			return server.fetchFn(input as string, init);
		}) as unknown as typeof fetch;

		const source = cache.open(url(), undefined, fetchFn);
		server.find(`bytes=-65536`)!.finish();
		const body = server.requests.find((r) => r.range === null)!;
		body.feed(20 * 1024);
		await settle(20);

		source.seek(file.header.frames[150].o);
		await settle(20);

		// The seek was refused and so was the gap behind it, so the source falls
		// all the way back to a second plain whole-file download rather than
		// leaving the reel stranded on the bytes it had.
		const plain = server.requests.filter((r) => r.range === null);
		expect(plain).toHaveLength(2);
		expect(plain[0].cancelled).toBe(true);
		plain[1].finish();

		await source.complete;
		const header = await source.header;
		expectSameBytes(new Uint8Array(header.buffer), file.bytes);
	});

	it('stops the download of an evicted source nobody is reading', async () => {
		const file = bigAf();
		const server = rangeServer(file);
		const u = url();
		const source = cache.open(u, undefined, server.fetchFn);
		server.find(`bytes=-65536`)!.finish();
		const body = server.requests.find((r) => r.range === null)!;
		body.feed(20 * 1024);
		await settle(20);

		cache.evict(u);
		await expect(source.complete).rejects.toThrow();
		// The connection is what matters: left open, six of these starve the next
		// reel's header request on an HTTP/1.1 origin.
		expect(body.cancelled).toBe(true);
		expect(cache.get(u)).toBeNull();
	});

	it('keeps an evicted source downloading for the decoder still reading it', async () => {
		const file = bigAf();
		const server = rangeServer(file);
		const u = url();
		const source = cache.open(u, undefined, server.fetchFn);
		const release = source.hold();
		server.find(`bytes=-65536`)!.finish();
		const body = server.requests.find((r) => r.range === null)!;
		body.feed(20 * 1024);
		await settle(20);

		cache.evict(u);
		await settle(20);
		expect(body.cancelled).toBe(false);
		body.feed(20 * 1024);
		await settle(20);
		expect(source.validBytes).toBe(40 * 1024);

		release();
		await expect(source.complete).rejects.toThrow();
		expect(body.cancelled).toBe(true);
	});

	it('leaves the entry opened in its place alone when an evicted source fails', async () => {
		const file = bigAf();
		const server = rangeServer(file);
		const u = url();
		const first = cache.open(u, undefined, server.fetchFn);
		await settle(20);
		cache.evict(u);
		const second = cache.open(u, undefined, server.fetchFn);
		await expect(first.complete).rejects.toThrow();
		expect(cache.get(u)).toBe(second);
	});

	it('lets a completed source be evicted without a fuss', async () => {
		const file = bigAf();
		const server = rangeServer(file, { auto: true });
		const u = url();
		const source = cache.open(u, undefined, server.fetchFn);
		await source.complete;
		cache.evict(u);
		await settle(20);
		expect(source.completed).toBe(true);
	});

	it('is a no-op on a pumped source, which cannot abandon its body', async () => {
		const file = bigAf();
		const body = controlledBody(file.bytes);
		const source = cache.openWith(url(), undefined, body.input, goodTail(file));
		body.feed(1024);
		await settle(20);

		source.seek(file.header.frames[150].o);
		expect(source.seekStart).toBe(null);

		body.finish();
		await source.complete;
	});
});
