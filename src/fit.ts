export type CanvasFit = 'cover' | 'contain' | 'fill';

export function sizeCanvas(
	canvas: HTMLCanvasElement | OffscreenCanvas,
	dpr: number,
	width?: number,
	height?: number
): boolean {
	let w = width;
	let h = height;
	if (w === undefined || h === undefined) {
		if (typeof HTMLCanvasElement === 'undefined' || !(canvas instanceof HTMLCanvasElement)) {
			return false;
		}
		w = canvas.clientWidth;
		h = canvas.clientHeight;
		if (!(w > 0 && h > 0)) return false;
	}
	const bw = Math.max(1, Math.round(w * dpr));
	const bh = Math.max(1, Math.round(h * dpr));
	if (canvas.width === bw && canvas.height === bh) return false;
	canvas.width = bw;
	canvas.height = bh;
	return true;
}

/** The source (`s*`) and destination (`d*`) rectangles of a nine-argument `drawImage`. */
export interface FitRect {
	sx: number;
	sy: number;
	sw: number;
	sh: number;
	dx: number;
	dy: number;
	dw: number;
	dh: number;
}

/**
 * Where a `srcW` × `srcH` frame lands in a `dstW` × `dstH` box under `fit`. `align` is the focal
 * point `[x, y]` for cover crops and contain placement, 0..1 each. Default center.
 */
export function fitRect(
	fit: CanvasFit,
	srcW: number,
	srcH: number,
	dstW: number,
	dstH: number,
	align: [number, number] = [0.5, 0.5]
): FitRect {
	if (fit === 'fill' || srcW <= 0 || srcH <= 0 || dstW <= 0 || dstH <= 0) {
		return { sx: 0, sy: 0, sw: srcW, sh: srcH, dx: 0, dy: 0, dw: dstW, dh: dstH };
	}
	if (fit === 'cover') {
		const scale = Math.max(dstW / srcW, dstH / srcH);
		const sw = dstW / scale;
		const sh = dstH / scale;
		return {
			sx: (srcW - sw) * align[0],
			sy: (srcH - sh) * align[1],
			sw,
			sh,
			dx: 0,
			dy: 0,
			dw: dstW,
			dh: dstH
		};
	}
	const scale = Math.min(dstW / srcW, dstH / srcH);
	const dw = srcW * scale;
	const dh = srcH * scale;
	return {
		sx: 0,
		sy: 0,
		sw: srcW,
		sh: srcH,
		dx: (dstW - dw) * align[0],
		dy: (dstH - dh) * align[1],
		dw,
		dh
	};
}
