import type { ReelHeader } from './container';
import { fitRect, sizeCanvas, type CanvasFit } from './fit';
import { fail } from './log';
import type { WebGLSink } from './webgl';

export { fitRect } from './fit';
export type { CanvasFit, FitRect } from './fit';

export interface CanvasSinkOptions {
	/** Default 'cover'; 'contain' for a stacked alpha reel. */
	fit?: CanvasFit;
	/** Focal point `[x, y]` for cover crops and contain placement, 0..1 each. Default center. */
	align?: [number, number];
	/**
	 * Backing-store scale. Default `devicePixelRatio`. Cap it on dense screens.
	 */
	dpr?: number;
	/** Fill color behind 'contain' letterboxing on the 2D path. Default null: transparent. */
	background?: string | null;
	/** `getContext('2d', { alpha })`. false is faster when the canvas is opaque. Default true. */
	alpha?: boolean;
	/** `getContext('2d', { desynchronized })`. Lower latency on Chrome; can tear. Default false. */
	desynchronized?: boolean;
	/** Whether the frames are stacked color over matte. Default: the header's `alpha`. */
	stacked?: boolean;
}

export interface CanvasSink {
	/**
	 * Pass as `ReelOptions.onFrame`, or forward all three arguments: the sink reads the frames'
	 * layout from `header`.
	 */
	onFrame(frame: VideoFrame, index?: number, header?: ReelHeader | null): void;
	/**
	 * Re-derive the backing store from the canvas's CSS box, or from the given size in CSS pixels.
	 * Returns true when it changed, which clears the canvas, so follow with `reel.repaint()`. An
	 * `OffscreenCanvas` has no CSS box, so pass its size.
	 */
	resize(width?: number, height?: number): boolean;
	clear(): void;
	dispose(): void;
}

type Context2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
type WebGLModule = typeof import('./webgl');
type Scratch = HTMLCanvasElement | OffscreenCanvas;

let webglModule: WebGLModule | null = null;
let webglLoading: Promise<WebGLModule> | null = null;

/** @internal Start loading the WebGL path, for a reel known to be stacked alpha. */
export function loadWebGLSink(): Promise<WebGLModule> {
	return (webglLoading ??= import('./webgl').then((module) => (webglModule = module)));
}

/**
 * A sink that draws decoded frames onto `canvas`: `openReel(url, { onFrame: sink.onFrame })`.
 *
 * It takes the canvas's context on the first frame, choosing by the reel's header. An opaque reel
 * gets a 2D context. A stacked alpha reel gets WebGL, which turns its matte into transparency:
 * that path loads on the first stacked frame, and the latest frame to arrive meanwhile is drawn
 * once it has. Where WebGL is missing, the 2D path draws the color half, opaque. `onFrame` throws
 * when the canvas cannot give a 2D context. For WebGL on every reel, use `createWebGLSink` from
 * `@webflow/scrubreel/webgl`.
 *
 * The backing store is sized once, at creation, from the canvas's CSS box. Call `resize()` when
 * the box changes. Size the canvas with CSS: an unstyled canvas takes its box from its own
 * backing store, so each `resize()` multiplies it by `dpr`.
 */
export function createCanvasSink(
	canvas: HTMLCanvasElement | OffscreenCanvas,
	options: CanvasSinkOptions = {}
): CanvasSink {
	const align = options.align ?? [0.5, 0.5];
	const dpr = options.dpr ?? (typeof devicePixelRatio === 'number' ? devicePixelRatio : 1);
	const background = options.background ?? null;
	let fit: CanvasFit = options.fit ?? 'cover';
	let stacked = options.stacked ?? false;
	let mode: '2d' | 'webgl' | 'loading' | null = null;
	let ctx: Context2D | null = null;
	let webgl: WebGLSink | null = null;
	let scratch: Scratch | null = null;
	let held: { index?: number; header?: ReelHeader | null } = {};
	let disposed = false;

	const resize = (width?: number, height?: number): boolean =>
		!disposed && (webgl ? webgl.resize(width, height) : sizeCanvas(canvas, dpr, width, height));
	resize();

	const open2D = () => {
		mode = '2d';
		ctx = canvas.getContext('2d', {
			alpha: options.alpha ?? true,
			desynchronized: options.desynchronized ?? false
		}) as Context2D | null;
		if (!ctx) throw fail('E18');
	};

	const draw2D = (source: CanvasImageSource, width: number, height: number) => {
		const W = canvas.width;
		const H = canvas.height;
		const r = fitRect(fit, width, stacked ? height / 2 : height, W, H, align);
		if (fit === 'contain') {
			if (background) {
				ctx!.fillStyle = background;
				ctx!.fillRect(0, 0, W, H);
			} else {
				ctx!.clearRect(0, 0, W, H);
			}
		}
		ctx!.drawImage(source, r.sx, r.sy, r.sw, r.sh, r.dx, r.dy, r.dw, r.dh);
	};

	const settle = (module: WebGLModule | null) => {
		if (module) {
			try {
				webgl = module.createWebGLSink(canvas, { fit, align, dpr, stacked: true });
				mode = 'webgl';
				return;
			} catch {
				/* no WebGL here: the color half, opaque, is the best a 2D canvas does */
			}
		}
		open2D();
	};

	const flush = () => {
		const copy = scratch;
		scratch = null;
		if (disposed || !copy) return;
		if (webgl) webgl.onFrame(copy as unknown as VideoFrame, held.index, held.header);
		else draw2D(copy, copy.width, copy.height);
	};

	const open = (header?: ReelHeader | null) => {
		stacked = options.stacked ?? header?.alpha === 'stacked';
		fit = options.fit ?? (stacked ? 'contain' : 'cover');
		if (!stacked) return open2D();
		if (webglModule) return settle(webglModule);
		mode = 'loading';
		loadWebGLSink()
			.then(
				(module) => module,
				() => null
			)
			.then((module) => {
				if (disposed) return;
				settle(module);
				flush();
			})
			.catch(() => {});
	};

	const hold = (frame: VideoFrame, index?: number, header?: ReelHeader | null) => {
		const w = frame.displayWidth;
		const h = frame.displayHeight;
		scratch ??=
			typeof OffscreenCanvas === 'function'
				? new OffscreenCanvas(w, h)
				: typeof document === 'undefined'
					? null
					: document.createElement('canvas');
		if (!scratch) return;
		if (scratch.width !== w) scratch.width = w;
		if (scratch.height !== h) scratch.height = h;
		(scratch.getContext('2d') as Context2D | null)?.drawImage(frame, 0, 0);
		held = { index, header };
	};

	return {
		onFrame(frame, index, header) {
			if (disposed) return;
			if (!mode) open(header);
			if (mode === 'webgl') webgl!.onFrame(frame, index, header);
			else if (mode === 'loading') hold(frame, index, header);
			else draw2D(frame, frame.displayWidth, frame.displayHeight);
		},
		resize,
		clear() {
			if (disposed) return;
			scratch = null;
			if (webgl) webgl.clear();
			else ctx?.clearRect(0, 0, canvas.width, canvas.height);
		},
		dispose() {
			disposed = true;
			scratch = null;
			webgl?.dispose();
			webgl = null;
		}
	};
}
