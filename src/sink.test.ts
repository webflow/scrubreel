import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { ReelHeader } from './container';
import { createCanvasSink, fitRect, loadWebGLSink } from './sink';

describe('fitRect', () => {
	it('cover crops the source to the destination aspect', () => {
		// 16:9 frame into a portrait 9:16 box: keep full height, crop the sides.
		const r = fitRect('cover', 1920, 1080, 900, 1600);
		expect(r.sh).toBeCloseTo(1080);
		expect(r.sw).toBeCloseTo(607.5);
		expect(r.sx).toBeCloseTo((1920 - 607.5) / 2);
		expect(r.sy).toBe(0);
		expect([r.dx, r.dy, r.dw, r.dh]).toEqual([0, 0, 900, 1600]);
		// align 0 pins the crop to the left edge.
		expect(fitRect('cover', 1920, 1080, 900, 1600, [0, 0.5]).sx).toBe(0);
	});

	it('contain letterboxes the destination', () => {
		const r = fitRect('contain', 1920, 1080, 1000, 1000);
		expect([r.sx, r.sy, r.sw, r.sh]).toEqual([0, 0, 1920, 1080]);
		expect(r.dw).toBeCloseTo(1000);
		expect(r.dh).toBeCloseTo(562.5);
		expect(r.dy).toBeCloseTo((1000 - 562.5) / 2);
	});

	it('fill stretches, and degenerate sizes do not divide by zero', () => {
		expect(fitRect('fill', 100, 50, 30, 30)).toEqual({
			sx: 0,
			sy: 0,
			sw: 100,
			sh: 50,
			dx: 0,
			dy: 0,
			dw: 30,
			dh: 30
		});
		expect(fitRect('cover', 0, 0, 30, 30).dw).toBe(30);
	});
});

interface Call {
	name: string;
	args: unknown[];
}

function fakeCanvas(width: number, height: number) {
	const calls: Call[] = [];
	const ctx = {
		fillStyle: '',
		drawImage: (...args: unknown[]) => calls.push({ name: 'drawImage', args }),
		clearRect: (...args: unknown[]) => calls.push({ name: 'clearRect', args }),
		fillRect: (...args: unknown[]) => calls.push({ name: 'fillRect', args })
	};
	const canvas = {
		width,
		height,
		// A 2D context and nothing else: a stacked reel's WebGL is unavailable here.
		getContext: (kind: string) => (kind === '2d' ? ctx : null)
	};
	return { canvas: canvas as unknown as HTMLCanvasElement, calls };
}

const frame = (w: number, h: number) =>
	({ displayWidth: w, displayHeight: h, closed: false, close() {} }) as unknown as VideoFrame;

describe('createCanvasSink', () => {
	// Once the WebGL path has loaded, a stacked reel's first frame is drawn at once.
	beforeAll(async () => {
		await loadWebGLSink();
	});

	it('holds the latest stacked frame while the WebGL path loads, then draws it', async () => {
		vi.resetModules();
		const copied: unknown[] = [];
		class Scratch {
			constructor(
				public width: number,
				public height: number
			) {}
			getContext() {
				return { drawImage: (image: unknown) => copied.push(image) };
			}
		}
		vi.stubGlobal('OffscreenCanvas', Scratch);
		try {
			const { createCanvasSink: fresh } = await import('./sink');
			const { canvas, calls } = fakeCanvas(600, 300);
			const sink = fresh(canvas, { dpr: 1, fit: 'fill', stacked: true });
			const first = frame(600, 600);
			const second = frame(600, 600);
			sink.onFrame(first, 0);
			sink.onFrame(second, 1);
			expect(calls).toHaveLength(0);
			expect(copied).toEqual([first, second]);
			// No WebGL on this canvas: the held copy is drawn through the 2D path, color half.
			await vi.waitFor(() => expect(calls).toHaveLength(1));
			const [image, sx, sy, sw, sh] = calls[0].args as number[];
			expect(image).toBeInstanceOf(Scratch);
			expect([sx, sy, sw, sh]).toEqual([0, 0, 600, 300]);
		} finally {
			vi.unstubAllGlobals();
		}
	});

	it('draws one cover crop per frame and never closes the frame itself', () => {
		const { canvas, calls } = fakeCanvas(300, 300);
		const sink = createCanvasSink(canvas, { dpr: 1 });
		const f = frame(600, 300);
		sink.onFrame(f, 0);
		expect(calls).toHaveLength(1);
		const [img, sx, sy, sw, sh, dx, dy, dw, dh] = calls[0].args as number[];
		expect(img).toBe(f);
		expect([sx, sy, sw, sh]).toEqual([150, 0, 300, 300]);
		expect([dx, dy, dw, dh]).toEqual([0, 0, 300, 300]);
		expect((f as unknown as { closed: boolean }).closed).toBe(false);
	});

	it('draws only the color half of a stacked frame', () => {
		const { canvas, calls } = fakeCanvas(600, 300);
		createCanvasSink(canvas, { dpr: 1, fit: 'fill', stacked: true }).onFrame(frame(600, 600));
		const [, sx, sy, sw, sh] = calls[0].args as number[];
		expect([sx, sy, sw, sh]).toEqual([0, 0, 600, 300]);
	});

	it('reads the layout from the header the reel hands it, and contains a cutout', () => {
		// Without WebGL the color half is drawn opaque, but the reading is the
		// header's: nobody told this sink the frames were stacked.
		const { canvas, calls } = fakeCanvas(600, 600);
		const stacked = { alpha: 'stacked' as const } as unknown as ReelHeader;
		createCanvasSink(canvas, { dpr: 1 }).onFrame(frame(600, 600), 0, stacked);
		expect(calls.map((c) => c.name)).toEqual(['clearRect', 'drawImage']);
		const [, sx, sy, sw, sh, , dy, dw, dh] = calls[1].args as number[];
		expect([sx, sy, sw, sh]).toEqual([0, 0, 600, 300]);
		expect([dw, dh, dy]).toEqual([600, 300, 150]);
		// An opaque reel's header changes nothing: one cover draw, no clear.
		calls.length = 0;
		const opaque = {} as unknown as ReelHeader;
		createCanvasSink(canvas, { dpr: 1 }).onFrame(frame(600, 600), 0, opaque);
		expect(calls.map((c) => c.name)).toEqual(['drawImage']);
	});

	it('contain clears (or paints) the box before drawing', () => {
		const { canvas, calls } = fakeCanvas(300, 300);
		createCanvasSink(canvas, { dpr: 1, fit: 'contain' }).onFrame(frame(600, 300));
		expect(calls.map((c) => c.name)).toEqual(['clearRect', 'drawImage']);
		calls.length = 0;
		createCanvasSink(canvas, { dpr: 1, fit: 'contain', background: '#000' }).onFrame(
			frame(600, 300)
		);
		expect(calls.map((c) => c.name)).toEqual(['fillRect', 'drawImage']);
	});

	it('resize reports a changed backing store and dispose stops drawing', () => {
		const { canvas, calls } = fakeCanvas(300, 300);
		const sink = createCanvasSink(canvas, { dpr: 2 });
		expect(sink.resize(150, 150)).toBe(false); // 150 css × 2 = the 300 already there
		expect(sink.resize(200, 100)).toBe(true);
		expect([canvas.width, canvas.height]).toEqual([400, 200]);
		sink.dispose();
		sink.onFrame(frame(10, 10));
		expect(calls).toHaveLength(0);
	});
});
