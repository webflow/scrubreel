import { describe, expect, it, vi } from 'vitest';
import type { ReelManifest } from './manifest';
import { pickReel } from './pick';

const manifest: ReelManifest = {
	reels: [
		{
			id: 'hero',
			poster: 'hero-poster.jpg?v=a',
			posterEnd: 'hero-poster-end.jpg?v=b',
			width: 1800,
			height: 1012,
			variants: [
				{ width: 1800, height: 1012, codec: 'h264', file: 'hero-1800-h264.reel?v=1', bytes: 5e6 },
				{ width: 1280, height: 720, codec: 'h264', file: 'hero-1280-h264.reel?v=2', bytes: 3e6 },
				{ width: 1280, height: 720, codec: 'h265', file: 'hero-1280-h265.reel?v=3', bytes: 2e6 },
				{ width: 640, height: 360, codec: 'h264', file: 'hero-640-h264.reel?v=4', bytes: 1e6 }
			]
		},
		{
			id: 'second',
			poster: 'second-poster.jpg',
			posterEnd: 'second-poster-end.jpg',
			width: 1800,
			height: 1012,
			variants: []
		}
	]
};

function fetcher() {
	return vi.fn(async (input: RequestInfo | URL) =>
		String(input).endsWith('manifest.json')
			? new Response(JSON.stringify(manifest), { status: 200 })
			: new Response(null, { status: 404 })
	) as unknown as typeof fetch;
}

describe('pickReel', () => {
	it('resolves the rung and the posters against the manifest directory', async () => {
		const picked = await pickReel('/media/reels/manifest.json', 'hero', {
			codecs: ['h265', 'h264'],
			width: 1000,
			fetch: fetcher()
		});
		expect(picked.url).toBe('/media/reels/hero-1280-h265.reel?v=3');
		expect(picked.variant?.width).toBe(1280);
		expect(picked.poster).toBe('/media/reels/hero-poster.jpg?v=a');
		expect(picked.posterEnd).toBe('/media/reels/hero-poster-end.jpg?v=b');
		expect(picked.target).toEqual({ width: 1000, orientation: 'landscape' });
		expect(picked.spec.id).toBe('hero');
		expect(picked.manifest).toEqual(manifest);
	});

	it('fetches a manifest once, and the first reel stands in for a missing id', async () => {
		const fetch = fetcher();
		const first = await pickReel('/once/manifest.json', undefined, { codecs: ['h264'], fetch });
		const again = await pickReel('/once/manifest.json', 'hero', {
			codecs: ['h264'],
			maxWidth: 640,
			fetch
		});
		expect(first.id).toBe('hero');
		expect(again.url).toBe('/once/hero-640-h264.reel?v=4');
		expect(fetch).toHaveBeenCalledTimes(1);
	});

	it('takes a loaded manifest and a base of its own', async () => {
		const picked = await pickReel(manifest, 'hero', {
			codecs: ['h264'],
			width: 1300,
			base: 'https://cdn.example/reels'
		});
		expect(picked.url).toBe('https://cdn.example/reels/hero-1800-h264.reel?v=1');
	});

	it('answers a poster and no url where nothing decodes, and throws for an unknown reel', async () => {
		const nothing = await pickReel(manifest, 'hero', { codecs: [], base: '/r' });
		expect(nothing.url).toBeNull();
		expect(nothing.variant).toBeNull();
		expect(nothing.poster).toBe('/r/hero-poster.jpg?v=a');
		await expect(pickReel(manifest, 'nope', { codecs: ['h264'] })).rejects.toThrow(/E19 nope/);
	});

	it('does not remember a manifest that failed to load', async () => {
		let calls = 0;
		const flaky = (async () => {
			calls++;
			return calls === 1
				? new Response(null, { status: 500 })
				: new Response(JSON.stringify(manifest), { status: 200 });
		}) as unknown as typeof fetch;
		await expect(pickReel('/flaky/manifest.json', 'hero', { fetch: flaky })).rejects.toThrow(/500/);
		const picked = await pickReel('/flaky/manifest.json', 'hero', {
			codecs: ['h264'],
			fetch: flaky
		});
		expect(picked.url).toBe('/flaky/hero-1800-h264.reel?v=1');
		expect(calls).toBe(2);
	});
});
