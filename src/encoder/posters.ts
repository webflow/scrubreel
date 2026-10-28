import { join } from 'node:path';
import { scaleRange, type ColorRange } from './mux';
import type { Runner } from './runner';

export type PosterFormat = 'jpg' | 'png';

export interface PosterJob {
	/** The (possibly reversed) source every rung encodes from. */
	input: string;
	id: string;
	outDir: string;
	/** Ladder widths, widest first. The first one's posters carry no width in their names. */
	widths: number[];
	portrait?: { width: number; height: number };
	/** ffmpeg `-q:v` for JPEG. Default 5. */
	quality?: number;
	/** PNG keeps the source's alpha; JPEG (default) does not. */
	format?: PosterFormat;
	/** Index of the last frame: `countFrames(input) - 1`. */
	lastFrame: number;
}

/** `<id>-poster[-end][-<geometry>].<format>`, `geometry` being `W` or `WxH`. Default 'jpg'. */
export function posterName(
	id: string,
	side: 'start' | 'end',
	geometry?: string,
	format: PosterFormat = 'jpg'
): string {
	const end = side === 'end' ? '-end' : '';
	return geometry ? `${id}-poster${end}-${geometry}.${format}` : `${id}-poster${end}.${format}`;
}

/**
 * The ffmpeg filter for a portrait cut: a centered full-height crop, scaled to `width`×`height`.
 * Given a `range`, the scale pins it.
 */
export function portraitFilter(width: number, height: number, range?: ColorRange): string {
	const scale = range
		? `scale=${width}:${height}:${scaleRange(range)}`
		: `scale=${width}:${height}`;
	return `crop='min(iw,ih*${width}/${height})':ih,${scale}`;
}

export function posterArgs(
	input: string,
	output: string,
	filter: string,
	side: 'start' | 'end',
	lastFrame: number,
	quality: number
): string[] {
	const vf = side === 'end' ? `select='eq(n\\,${lastFrame})',${filter}` : filter;
	const timing = side === 'end' ? ['-fps_mode', 'vfr'] : [];
	const encoding = output.endsWith('.png') ? ['-pix_fmt', 'rgba'] : ['-q:v', String(quality)];
	return ['-i', input, '-vf', vf, ...timing, '-frames:v', '1', ...encoding, output];
}

/** Render a reel's first and last frame as posters at every size asked for. Returns the paths. */
export async function renderPosters(runner: Runner, job: PosterJob): Promise<string[]> {
	const quality = job.quality ?? 5;
	const format = job.format ?? 'jpg';
	const written: string[] = [];
	const widest = job.widths[0];
	for (const width of job.widths) {
		const geometry = width === widest ? undefined : String(width);
		const filter = `scale='min(${width},iw)':-2`;
		for (const side of ['start', 'end'] as const) {
			const out = join(job.outDir, posterName(job.id, side, geometry, format));
			await runner.ffmpeg(posterArgs(job.input, out, filter, side, job.lastFrame, quality));
			written.push(out);
		}
	}
	if (job.portrait) {
		const { width, height } = job.portrait;
		const filter = portraitFilter(width, height);
		for (const side of ['start', 'end'] as const) {
			const out = join(job.outDir, posterName(job.id, side, `${width}x${height}`, format));
			await runner.ffmpeg(posterArgs(job.input, out, filter, side, job.lastFrame, quality));
			written.push(out);
		}
	}
	return written;
}
