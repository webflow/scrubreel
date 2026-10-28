import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
	buildManifest,
	cachebust,
	imageSize,
	jpegSize,
	neverPicked,
	POSTER_NAME,
	readReelHeader,
	REEL_NAME,
	writeManifest
} from '../../src/encoder/manifest';
import { fakeReel } from '../../src/fake-reel';

/** A JPEG start with an SOF0 marker declaring `width` × `height`; enough for the size parser. */
function fakeJpeg(width: number, height: number): Uint8Array {
	return new Uint8Array([
		0xff,
		0xd8,
		0xff,
		0xe0,
		0x00,
		0x04,
		0x00,
		0x00, // an APP0 segment to skip
		0xff,
		0xc0,
		0x00,
		0x11,
		0x08,
		height >> 8,
		height & 0xff,
		width >> 8,
		width & 0xff,
		0x03,
		0x01,
		0x22,
		0x00,
		0x02,
		0x11,
		0x01,
		0x03,
		0x11,
		0x01,
		0xff,
		0xd9
	]);
}

describe('names', () => {
	it('parses reel file names by id, geometry and codec', () => {
		expect(REEL_NAME.exec('hero-1280-h265.reel')?.slice(1)).toEqual([
			'hero',
			'1280',
			'h265',
			'reel'
		]);
		expect(REEL_NAME.exec('hero-540x960-av1.reel')?.slice(1)).toEqual([
			'hero',
			'540x960',
			'av1',
			'reel'
		]);
		expect(REEL_NAME.exec('my_reel-960-h264.af')?.slice(1)).toEqual([
			'my_reel',
			'960',
			'h264',
			'af'
		]);
		expect(REEL_NAME.exec('hero-poster.jpg')).toBeNull();
	});

	it('parses poster names', () => {
		expect(POSTER_NAME.exec('hero-poster.jpg')?.slice(1)).toEqual([
			'hero',
			undefined,
			undefined,
			'jpg'
		]);
		expect(POSTER_NAME.exec('hero-poster-end.jpg')?.slice(1)).toEqual([
			'hero',
			'-end',
			undefined,
			'jpg'
		]);
		expect(POSTER_NAME.exec('hero-poster-960.jpg')?.slice(1)).toEqual([
			'hero',
			undefined,
			'960',
			'jpg'
		]);
		expect(POSTER_NAME.exec('hero-poster-end-540x960.png')?.slice(1)).toEqual([
			'hero',
			'-end',
			'540x960',
			'png'
		]);
	});

	it('reads JPEG dimensions off the SOF marker, and PNG off the IHDR', () => {
		expect(jpegSize(fakeJpeg(1800, 1012))).toEqual({ width: 1800, height: 1012 });
		expect(jpegSize(new Uint8Array([1, 2, 3]))).toBeNull();
		const png = new Uint8Array(24);
		png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
		new DataView(png.buffer).setUint32(16, 540);
		new DataView(png.buffer).setUint32(20, 960);
		expect(imageSize(png)).toEqual({ width: 540, height: 960 });
		expect(imageSize(fakeJpeg(96, 54))).toEqual({ width: 96, height: 54 });
	});
});

describe('buildManifest', () => {
	let dir: string;
	beforeEach(async () => {
		dir = await mkdtemp(join(tmpdir(), 'scrubreel-manifest-'));
	});
	afterEach(async () => {
		await rm(dir, { recursive: true, force: true });
	});

	it('discovers reels from posters, variants from names, and measures the files', async () => {
		const wide = fakeReel({
			frameCount: 20,
			gop: 10,
			width: 1800,
			height: 1012,
			markers: [{ name: 'open', start: 10, end: 15 }]
		});
		const narrow = fakeReel({ frameCount: 20, gop: 6, width: 960, height: 540 });
		const portrait = fakeReel({ frameCount: 20, gop: 6, width: 540, height: 960 });
		await writeFile(join(dir, 'hero-1800-h264.reel'), wide.bytes);
		await writeFile(join(dir, 'hero-960-h264.reel'), narrow.bytes);
		await writeFile(join(dir, 'hero-540x960-h264.reel'), portrait.bytes);
		await writeFile(join(dir, 'hero-poster.jpg'), fakeJpeg(1800, 1012));
		await writeFile(join(dir, 'hero-poster-end.jpg'), fakeJpeg(1800, 1012));
		await writeFile(join(dir, 'hero-poster-960.jpg'), fakeJpeg(960, 540));
		await writeFile(join(dir, 'hero-poster-end-960.jpg'), fakeJpeg(960, 540));
		// A second reel whose id is a prefix of the first must not cross-match.
		await writeFile(join(dir, 'he-960-h264.reel'), narrow.bytes);
		await writeFile(join(dir, 'he-poster.jpg'), fakeJpeg(960, 540));
		await writeFile(join(dir, 'he-poster-end.jpg'), fakeJpeg(960, 540));

		const manifest = await buildManifest(dir);
		expect(manifest.reels.map((r) => r.id)).toEqual(['he', 'hero']);
		const hero = manifest.reels[1];
		expect(hero.width).toBe(1800);
		expect(hero.height).toBe(1012);
		expect(hero.posters).toHaveLength(2);
		expect(hero.posters![1]).toMatchObject({ width: 960, height: 540 });
		expect(hero.variants.map((v) => v.file.split('?')[0]).sort()).toEqual([
			'hero-1800-h264.reel',
			'hero-540x960-h264.reel',
			'hero-960-h264.reel'
		]);
		expect(hero.markers).toEqual([{ name: 'open', start: 10, end: 15 }]);
		expect(hero.alpha).toBeUndefined();
		const v1800 = hero.variants.find((v) => v.width === 1800)!;
		expect(v1800.height).toBe(1012);
		expect(v1800.gop).toBe(10);
		expect(v1800.codec).toBe('h264');
		expect(v1800.bytes).toBe((await stat(join(dir, 'hero-1800-h264.reel'))).size);
		const hash = createHash('sha256').update(wide.bytes).digest('hex').slice(0, 8);
		expect(v1800.file).toBe(`hero-1800-h264.reel?v=${hash}`);
		expect(hero.poster).toMatch(/^hero-poster\.jpg\?v=[0-9a-f]{8}$/);

		const he = manifest.reels[0];
		expect(he.variants).toHaveLength(1);

		// Rebuilding from disk reproduces the written file exactly.
		const path = await writeManifest(dir, manifest);
		const again = await buildManifest(dir);
		expect(JSON.parse(await readFile(path, 'utf8'))).toEqual(again);
	});

	it('can leave the content hash off, and warns about legacy .af files', async () => {
		const file = fakeReel({ frameCount: 8, width: 960, height: 540 });
		await writeFile(join(dir, 'x-960-h264.af'), file.bytes);
		await writeFile(join(dir, 'x-poster.jpg'), fakeJpeg(960, 540));
		await writeFile(join(dir, 'x-poster-end.jpg'), fakeJpeg(960, 540));
		const warnings: string[] = [];
		const manifest = await buildManifest(dir, {
			cachebust: false,
			log: { info: () => {}, warn: (m) => warnings.push(m) }
		});
		expect(manifest.reels[0].variants[0].file).toBe('x-960-h264.af');
		expect(manifest.reels[0].poster).toBe('x-poster.jpg');
		expect(warnings.join('\n')).toMatch(/legacy \.af/);
	});

	it('warns about rungs no browser picks: larger than H.264 at the same size', async () => {
		const reel = (frameLen: number, width: number, height: number, codec?: string) =>
			fakeReel({ frameCount: 8, frameLen, width, height, ...(codec ? { codec } : {}) }).bytes;
		const hevc = 'hvc1.1.6.L93.B0';
		const av1 = 'av01.0.05M.08';
		// h265 loses at both sizes; av1 wins at 1280 and loses at 960.
		await writeFile(join(dir, 'x-1280-h264.reel'), reel(1000, 1280, 720));
		await writeFile(join(dir, 'x-1280-h265.reel'), reel(1500, 1280, 720, hevc));
		await writeFile(join(dir, 'x-1280-av1.reel'), reel(600, 1280, 720, av1));
		await writeFile(join(dir, 'x-960-h264.reel'), reel(500, 960, 540));
		await writeFile(join(dir, 'x-960-h265.reel'), reel(700, 960, 540, hevc));
		await writeFile(join(dir, 'x-960-av1.reel'), reel(800, 960, 540, av1));
		await writeFile(join(dir, 'x-poster.jpg'), fakeJpeg(1280, 720));
		await writeFile(join(dir, 'x-poster-end.jpg'), fakeJpeg(1280, 720));
		const warnings: string[] = [];
		const manifest = await buildManifest(dir, {
			log: { info: () => {}, warn: (m) => warnings.push(m) }
		});

		expect(
			neverPicked(manifest.reels[0].variants)
				.map((v) => v.file.split('?')[0])
				.sort()
		).toEqual(['x-1280-h265.reel', 'x-960-av1.reel', 'x-960-h265.reel']);
		const said = warnings.filter((w) => w.includes('no browser picks'));
		expect(said).toHaveLength(2);
		expect(said[0]).toMatch(
			/^x: h265 is larger than h264 at every size, so no browser picks it \(\d+ KB of \d+ KB\)\. Encode again with --codecs h264,av1$/
		);
		expect(said[1]).toMatch(
			/^x-960-av1\.reel is larger than the h264 rung of its size, so no browser picks it .*Delete it and run scrubreel manifest /
		);
	});

	it('stays quiet when every rung can be picked', async () => {
		await writeFile(
			join(dir, 'y-960-h264.reel'),
			fakeReel({ frameCount: 8, frameLen: 500, width: 960, height: 540 }).bytes
		);
		await writeFile(
			join(dir, 'y-960-av1.reel'),
			fakeReel({ frameCount: 8, frameLen: 300, width: 960, height: 540, codec: 'av01.0.05M.08' })
				.bytes
		);
		await writeFile(join(dir, 'y-poster.jpg'), fakeJpeg(960, 540));
		await writeFile(join(dir, 'y-poster-end.jpg'), fakeJpeg(960, 540));
		const warnings: string[] = [];
		await buildManifest(dir, { log: { info: () => {}, warn: (m) => warnings.push(m) } });
		expect(warnings).toEqual([]);
	});

	it('carries alpha and PNG posters through', async () => {
		const file = fakeReel({ frameCount: 8, width: 960, height: 1080, alpha: 'stacked' });
		await writeFile(join(dir, 'cut-960-h264.reel'), file.bytes);
		const png = new Uint8Array(24);
		png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
		new DataView(png.buffer).setUint32(16, 960);
		new DataView(png.buffer).setUint32(20, 540);
		await writeFile(join(dir, 'cut-poster.png'), png);
		await writeFile(join(dir, 'cut-poster-end.png'), png);
		const manifest = await buildManifest(dir, { cachebust: false });
		const cut = manifest.reels.find((r) => r.id === 'cut')!;
		expect(cut.alpha).toBe('stacked');
		expect(cut.variants[0].alpha).toBe('stacked');
		expect(cut.poster).toBe('cut-poster.png');
		expect(cut.width).toBe(960);
	});

	it('reads a header longer than the tail slice', async () => {
		const big = fakeReel({ frameCount: 2000, frameLen: 10 });
		const path = join(dir, 'big-64-h264.reel');
		await writeFile(path, big.bytes);
		const header = await readReelHeader(path);
		expect(header.totalFrames).toBe(2000);
		expect(await cachebust(path)).toMatch(/^big-64-h264\.reel\?v=[0-9a-f]{8}$/);
		expect(await cachebust(join(dir, 'missing.reel'))).toBe('missing.reel');
	});
});
