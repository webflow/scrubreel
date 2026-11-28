/**
 * Real Chromium, real VideoDecoder, the BUILT package: the worker URL resolves
 * from dist/, frames arrive transferred, and the range plugin answers the
 * suffix request. Runs against the AV1 reel `setup.ts` encoded.
 */

import { describe, expect, inject, it } from 'vitest';
import { createSession, probeReelSupport, Scrubreel, type ReelManifest } from '@webflow/scrubreel';
import { createWebGLSink } from '@webflow/scrubreel/webgl';
import { defineScrubReel, type ScrubReelElement } from '@webflow/scrubreel/element';

const url = inject('scrubreelDemo');
const alphaUrl = inject('scrubreelAlphaDemo');

/** A ladder of one rung, the reel `setup.ts` encoded, for the tests that pick. */
function ladder(file: string): ReelManifest {
	return {
		reels: [
			{
				id: 'demo',
				poster: '/reels/demo-poster.jpg',
				posterEnd: '/reels/demo-poster-end.jpg',
				width: 64,
				height: 36,
				variants: [{ width: 64, height: 36, codec: 'av1', file, bytes: 1 }]
			}
		]
	};
}

async function until(check: () => boolean, ms = 5000): Promise<void> {
	const start = performance.now();
	while (!check()) {
		if (performance.now() - start > ms) throw new Error('timed out');
		await new Promise((resolve) => setTimeout(resolve, 20));
	}
}

describe.skipIf(!url)('decoding in Chromium', () => {
	it('reports AV1 support here', async () => {
		const support = await probeReelSupport({ allowSoftwareAv1: true });
		expect(support.webcodecs).toBe(true);
		expect(support.codecs).toContain('av1');
	});

	for (const mode of ['worker', 'main'] as const) {
		it(`decodes requested frames in ${mode} mode`, async () => {
			const session = createSession({ mode, logger: null, persist: false });
			const frames: Array<[number, number]> = [];
			const reel = session.open(url!, {
				onFrame: (frame, index) => frames.push([index, frame.codedWidth])
			});
			await reel.ready;
			expect(reel.mode).toBe(mode);
			expect(reel.frameCount).toBe(24);
			expect(reel.header?.codec.startsWith('av01')).toBe(true);

			reel.setFrame(0);
			await until(() => reel.shownFrame === 0);
			reel.setFrame(7);
			await until(() => reel.shownFrame === 7);
			reel.setFrame(3);
			await until(() => reel.shownFrame === 3);
			await until(() => reel.settled);
			expect(frames.map(([i]) => i)).toEqual([0, 7, 3]);
			expect(frames.every(([, w]) => w === 64)).toBe(true);

			const diag = await reel.inspect();
			expect(diag.mode).toBe(mode);
			expect(diag.stats.displayed).toBe(3);
			// Frame 0 arrived through the suffix-range path: the file is downloaded
			// progressively, so the source knew its total from the tail.
			expect(diag.totalBytes).toBeGreaterThan(0);
			session.dispose();
			expect(reel.state).toBe('disposed');
		});
	}
});

describe.skipIf(!url)('keepFrames', () => {
	/** Each frame shown, read back through a 2D canvas. */
	function reader() {
		const canvas = new OffscreenCanvas(64, 36);
		const context = canvas.getContext('2d', { willReadFrequently: true })!;
		const pixels = new Map<number, Uint8ClampedArray>();
		return {
			pixels,
			onFrame: (frame: VideoFrame, index: number) => {
				context.drawImage(frame, 0, 0, 64, 36);
				pixels.set(index, context.getImageData(0, 0, 64, 36).data);
			}
		};
	}

	for (const mode of ['worker', 'main'] as const) {
		it(`steps back through a walk's frames without decoding them, in ${mode} mode`, async () => {
			const kept = reader();
			const session = createSession({ mode, logger: null, persist: false, keepFrames: 4 });
			const reel = session.open(url!, { onFrame: kept.onFrame });
			await reel.ready;
			reel.setFrame(7);
			await until(() => reel.shownFrame === 7);
			const walked = (await reel.inspect()).stats.decodes;
			for (const index of [6, 5, 4]) {
				reel.setFrame(index);
				await until(() => reel.shownFrame === index);
			}
			const diag = await reel.inspect();
			expect(diag.mode).toBe(mode);
			expect(diag.stats.decodes).toBe(walked);
			expect(diag.stats.reused).toBe(3);
			expect(diag.kept).toBe(4);

			// A kept frame looks like the same frame decoded afresh.
			const fresh = reader();
			const plain = createSession({ mode, logger: null, persist: false });
			const other = plain.open(url!, { onFrame: fresh.onFrame });
			await other.ready;
			other.setFrame(5);
			await until(() => other.shownFrame === 5);
			const a = kept.pixels.get(5)!;
			const b = fresh.pixels.get(5)!;
			let worst = 0;
			for (let i = 0; i < a.length; i++) worst = Math.max(worst, Math.abs(a[i] - b[i]));
			expect(worst).toBeLessThanOrEqual(2);
			session.dispose();
			plain.dispose();
		});
	}
});

describe.skipIf(!url)('WebGL sink', () => {
	it('draws an opaque reel', async () => {
		const canvas = document.createElement('canvas');
		canvas.width = 64;
		canvas.height = 36;
		const sink = createWebGLSink(canvas, { fit: 'fill', context: { preserveDrawingBuffer: true } });
		const session = createSession({ mode: 'main', logger: null, persist: false });
		const reel = session.open(url!, { onFrame: sink.onFrame });
		await reel.ready;
		reel.setFrame(5);
		await until(() => reel.shownFrame === 5);
		const px = new Uint8Array(4);
		sink.gl.readPixels(32, 18, 1, 1, sink.gl.RGBA, sink.gl.UNSIGNED_BYTE, px);
		expect(px[3]).toBe(255);
		expect(px[0] + px[1] + px[2]).toBeGreaterThan(0);
		session.dispose();
		sink.dispose();
	});

	it.skipIf(!alphaUrl)('turns a stacked matte into transparency', async () => {
		const canvas = document.createElement('canvas');
		canvas.width = 64;
		canvas.height = 36;
		const sink = createWebGLSink(canvas, {
			fit: 'fill',
			stacked: true,
			background: [0, 0, 1, 1],
			context: { preserveDrawingBuffer: true }
		});
		const session = createSession({ mode: 'main', logger: null, persist: false });
		const reel = session.open(alphaUrl!, { onFrame: sink.onFrame });
		await reel.ready;
		expect(reel.alpha).toBe(true);
		expect([reel.width, reel.height]).toEqual([64, 36]);
		reel.setFrame(0);
		await until(() => reel.shownFrame === 0);
		const gl = sink.gl;
		const left = new Uint8Array(4);
		const right = new Uint8Array(4);
		gl.readPixels(1, 18, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, left);
		gl.readPixels(62, 18, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, right);
		// Transparent on the left: the blue background shows through; opaque white on the right.
		expect(left[2]).toBeGreaterThan(200);
		expect(left[0]).toBeLessThan(60);
		expect(right[0]).toBeGreaterThan(180);
		expect(right[1]).toBeGreaterThan(180);
		session.dispose();
		sink.dispose();
	});
});

describe.skipIf(!url)('<scrub-reel>', () => {
	it('registers, opens its src and follows progress', async () => {
		defineScrubReel();
		const el = document.createElement('scrub-reel');
		el.setAttribute('src', url!);
		el.style.width = '64px';
		el.style.height = '36px';
		const ready = new Promise<void>((resolve) =>
			el.addEventListener('reel-ready', () => resolve(), { once: true })
		);
		document.body.appendChild(el);
		await ready;
		const reel = (el as unknown as { reel: { shownFrame: number | null; frameCount: number } })
			.reel;
		el.setAttribute('progress', '1');
		await until(() => reel.shownFrame === reel.frameCount - 1);
		expect(el.getAttribute('role')).toBe('slider');
		el.remove();
	});

	it("draws from the page's reels, handed over before the pick has landed", async () => {
		defineScrubReel();
		const el = document.createElement('scrub-reel') as ScrubReelElement;
		el.style.width = '64px';
		el.style.height = '36px';
		document.body.appendChild(el);
		const reels = new Scrubreel({
			reels: [{ id: 'demo', section: el }],
			manifest: ladder(url!),
			pick: { codecs: ['av1'] },
			logger: null
		});
		// At once, as a page does: the pool holds no reel until the pick lands.
		el.reels = reels;
		el.setAttribute('progress', '1');
		await until(() => el.reel?.shownFrame != null && el.reel.shownFrame === el.reel.frameCount - 1);
		el.remove();
		reels.dispose();
	});

	it('keeps its footing on a reel with no rung this browser decodes', async () => {
		defineScrubReel();
		const failures: unknown[] = [];
		const onRejection = (event: PromiseRejectionEvent) => failures.push(event.reason);
		addEventListener('unhandledrejection', onRejection);
		const el = document.createElement('scrub-reel') as ScrubReelElement;
		document.body.appendChild(el);
		const reels = new Scrubreel({
			reels: [{ id: 'demo', section: el }],
			manifest: ladder(url!),
			pick: { codecs: [] },
			logger: null
		});
		el.reels = reels;
		el.setAttribute('progress', '0.5');
		await reels.ready;
		await new Promise((resolve) => setTimeout(resolve, 100));
		removeEventListener('unhandledrejection', onRejection);

		expect(failures).toEqual([]);
		expect(reels.picked()?.variant).toBeNull();
		expect(el.reel).toBeNull();
		el.remove();
		reels.dispose();
	});
});
