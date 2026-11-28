import { describe, expect, it, vi } from 'vitest';
import { startHandoff, startReelHandoff, type HandoffDeps } from './handoff-inline';
import type { ReelManifest } from './manifest';

const manifest: ReelManifest = {
	reels: [
		{
			id: 'hero',
			poster: 'hero-poster.jpg',
			posterEnd: 'hero-poster-end.jpg',
			width: 1800,
			height: 1012,
			variants: [
				{
					width: 1280,
					height: 720,
					codec: 'h265',
					gop: 8,
					file: 'hero-1280-h265.reel?v=1',
					bytes: 100
				},
				{
					width: 1280,
					height: 720,
					codec: 'h264',
					gop: 8,
					file: 'hero-1280-h264.reel?v=2',
					bytes: 200
				},
				{
					width: 960,
					height: 540,
					codec: 'h264',
					gop: 6,
					file: 'hero-960-h264.reel?v=3',
					bytes: 50
				}
			]
		},
		{
			id: 'other',
			poster: 'o.jpg',
			posterEnd: 'o.jpg',
			width: 960,
			height: 540,
			variants: [
				{ width: 960, height: 540, codec: 'h264', gop: 6, file: 'other-960-h264.reel', bytes: 1 }
			]
		}
	]
};

function deps(over: Partial<HandoffDeps> = {}): HandoffDeps & { calls: string[] } {
	const calls: string[] = [];
	return {
		calls,
		fetch: vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			calls.push(`${url}${init?.headers ? ' ' + JSON.stringify(init.headers) : ''}`);
			if (url.endsWith('manifest.json'))
				return new Response(JSON.stringify(manifest), { status: 200 });
			return new Response(new Uint8Array(8), { status: init?.headers ? 206 : 200 });
		}) as unknown as typeof fetch,
		registry: {},
		webcodecs: true,
		reducedMotion: false,
		saveData: false,
		width: 1100,
		height: 800,
		touch: false,
		probe: async () => ({ webcodecs: true, codecs: ['h265', 'h264'], preferSoftware: false }),
		persisted: async () => false,
		...over
	};
}

describe('startHandoff', () => {
	it('probes, picks like the runtime and parks the two fetches', async () => {
		const d = deps();
		const url = await startHandoff({ manifest: '/reels/manifest.json', reel: 'hero' }, d);
		expect(url).toBe('/reels/hero-1280-h265.reel?v=1');
		const entry = d.registry[url!] as {
			url: string;
			body: Promise<Response>;
			tail: Promise<Response>;
			abort: () => void;
		};
		expect(entry.url).toBe(url);
		await expect(entry.body).resolves.toBeInstanceOf(Response);
		await expect(entry.tail).resolves.toBeInstanceOf(Response);
		expect(d.calls).toEqual([
			'/reels/manifest.json',
			'/reels/hero-1280-h265.reel?v=1',
			'/reels/hero-1280-h265.reel?v=1 {"Range":"bytes=-65536"}'
		]);
	});

	it("asks for the tail past the browser's HTTP cache, which would hold it until the body ended", async () => {
		const asked: Array<{ range: string | null; cache: RequestCache | undefined }> = [];
		const fetchFn = ((_input: RequestInfo | URL, init?: RequestInit) => {
			asked.push({
				range: (init?.headers as Record<string, string> | undefined)?.Range ?? null,
				cache: init?.cache
			});
			return Promise.resolve(new Response(new Uint8Array(4)));
		}) as typeof fetch;

		startReelHandoff('/reels/hero.reel', {}, fetchFn);

		expect(asked).toEqual([
			{ range: null, cache: undefined },
			{ range: 'bytes=-65536', cache: 'no-store' }
		]);
	});

	it("asks for a body on the page's own origin with Range: bytes=0-, so it comes uncompressed", () => {
		vi.stubGlobal('location', { href: 'https://site.example/', origin: 'https://site.example' });
		try {
			const ranges: Array<string | null> = [];
			const fetchFn = ((_input: RequestInfo | URL, init?: RequestInit) => {
				ranges.push((init?.headers as Record<string, string> | undefined)?.Range ?? null);
				return Promise.resolve(new Response(new Uint8Array(4)));
			}) as typeof fetch;

			startReelHandoff('/reels/hero.reel', {}, fetchFn);
			startReelHandoff('https://cdn.example/reels/hero.reel', {}, fetchFn);

			// A cross-origin body is asked for plainly: a Range there would need a preflight.
			expect(ranges).toEqual(['bytes=0-', 'bytes=-65536', null, 'bytes=-65536']);
		} finally {
			vi.unstubAllGlobals();
		}
	});

	it('defaults to the first reel and honors codec and target overrides', async () => {
		expect(await startHandoff({ manifest: '/m/manifest.json' }, deps())).toBe(
			'/m/hero-1280-h265.reel?v=1'
		);
		expect(
			await startHandoff(
				{ manifest: '/m/manifest.json', codecs: ['h264'], maxWidth: 960, base: 'https://cdn/x' },
				deps()
			)
		).toBe('https://cdn/x/hero-960-h264.reel?v=3');
		expect(await startHandoff({ manifest: '/m/manifest.json', reel: 'other' }, deps())).toBe(
			'/m/other-960-h264.reel'
		);
	});

	it('does nothing behind the gates, or when nothing decodes, or without a manifest', async () => {
		expect(
			await startHandoff({ manifest: '/m/manifest.json' }, deps({ webcodecs: false }))
		).toBeNull();
		expect(
			await startHandoff({ manifest: '/m/manifest.json' }, deps({ reducedMotion: true }))
		).toBeNull();
		expect(
			await startHandoff({ manifest: '/m/manifest.json' }, deps({ saveData: true }))
		).toBeNull();
		expect(
			await startHandoff(
				{ manifest: '/m/manifest.json', respectSaveData: false },
				deps({ saveData: true })
			)
		).toBe('/m/hero-960-h264.reel?v=3'); // save-data still lowers the target width
		expect(await startHandoff({ manifest: '/m/manifest.json', codecs: [] }, deps())).toBeNull();
		const broken = deps({
			fetch: (async () => new Response(null, { status: 404 })) as unknown as typeof fetch
		});
		expect(await startHandoff({ manifest: '/m/manifest.json' }, broken)).toBeNull();
		expect(await startHandoff({ manifest: '/m/manifest.json', reel: 'nope' }, deps())).toBeNull();
	});
});

describe('startHandoff with a persistent store', () => {
	it('skips the fetch when the store already holds the pick', async () => {
		const d = deps({
			persisted: async (url, name) => name === 'scrubreel' && url.endsWith('h265.reel?v=1')
		});
		const url = await startHandoff(
			{ manifest: '/reels/manifest.json', reel: 'hero', persist: true },
			d
		);
		expect(url).toBe('/reels/hero-1280-h265.reel?v=1');
		expect(d.registry[url!]).toBeUndefined();
		expect(d.calls).toEqual(['/reels/manifest.json']);
		const miss = deps({ persisted: async () => false });
		await startHandoff({ manifest: '/reels/manifest.json', reel: 'hero', persist: 'mine' }, miss);
		expect(miss.calls).toHaveLength(3);
	});
});
