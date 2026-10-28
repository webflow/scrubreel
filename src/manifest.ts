import type { ReelMarker } from './container';
import { fail } from './log';

export type ReelCodec = 'av1' | 'h265' | 'h264';
export type ReelOrientation = 'landscape' | 'portrait';

/** One encoded rung of a reel. */
export interface ReelVariant {
	width: number;
	/**
	 * May be absent, which reads as landscape. A rung taller than wide reads as a portrait cut. A
	 * stacked alpha rung's height is the stacked frame's, twice the picture's, so nearly every one
	 * reads as portrait.
	 */
	height?: number;
	codec: ReelCodec;
	/** Keyframe interval this rung was encoded with, in frames. */
	gop?: number;
	/** Relative to the manifest's base. Carries a `?v=` content hash unless the encode left it off. */
	file: string;
	bytes: number;
	/** Stacked color-over-matte frames; needs an alpha-aware sink. */
	alpha?: 'stacked';
}

/** One poster pair at one size. */
export interface PosterVariant {
	width: number;
	height: number;
	poster: string;
	posterEnd: string;
}

/** One reel's entry in the manifest. */
export interface ReelSpec {
	id: string;
	/**
	 * First frame, as an image file relative to the manifest's base. The stand-in while the reel
	 * downloads, entering from its start.
	 */
	poster: string;
	/** Last frame: the stand-in when a reel is entered from its end (scrolling up). */
	posterEnd: string;
	/** `width` and `height`: the pixel size of the top-level poster pair. */
	width: number;
	height: number;
	variants: ReelVariant[];
	/** Poster pairs per size. May be absent: the top-level pair then stands for every size. */
	posters?: PosterVariant[];
	/** The reel's named stops, from its files' headers. */
	markers?: ReelMarker[];
	/** The reel has stacked color-over-matte rungs. The encoder's ladders are all one kind. */
	alpha?: 'stacked';
}

/** `manifest.json`, as `scrubreel encode` writes it: one entry per reel. */
export interface ReelManifest {
	reels: ReelSpec[];
}

export interface PickOptions {
	/** Codecs this device decodes, from `probeReelSupport`, or pinned. */
	codecs: ReelCodec[];
	/**
	 * The viewport width, in CSS pixels. The narrowest rung wider than it is taken: a 960 px
	 * viewport gets the 1280 rung. Past the widest rung, the widest. `suggestTarget` supplies it.
	 */
	width?: number;
	/**
	 * The widest rung to download, whatever `width` asks: the ladder's largest
	 * at or under this, else its smallest. Without either, the widest rung.
	 */
	maxWidth?: number;
	/**
	 * Which rungs to pick from: portrait (taller than wide) or landscape. When no decodable rung
	 * has that orientation, every decodable rung is picked from. Default landscape.
	 */
	orientation?: ReelOrientation;
}

const isPortrait = (v: { width: number; height?: number }) =>
	v.height !== undefined && v.height > v.width;

function rungFor(widths: number[], options: { width?: number; maxWidth?: number }): number {
	const cap = options.maxWidth;
	const under = cap === undefined ? widths : widths.filter((w) => w <= cap);
	const ladder = under.length ? under : widths.slice(0, 1);
	const beat = options.width;
	if (beat !== undefined) {
		const above = ladder.find((w) => w > beat);
		if (above !== undefined) return above;
	}
	return ladder[ladder.length - 1];
}

/**
 * Choose the rung to download, or null when no rung's codec is in `codecs`. Orientation first:
 * the decodable rungs of the asked orientation, or every decodable rung when there are none. Then
 * width, by `width` and `maxWidth`; a portrait rung's width is its narrow side. Then bytes: the
 * smallest decodable file at that width, whichever its codec.
 */
export function pickVariant(variants: ReelVariant[], options: PickOptions): ReelVariant | null {
	const playable = variants.filter((v) => options.codecs.includes(v.codec));
	if (!playable.length) return null;

	const wantPortrait = options.orientation === 'portrait';
	const oriented = playable.filter((v) => isPortrait(v) === wantPortrait);
	const pool = oriented.length ? oriented : playable;

	const widths = [...new Set(pool.map((v) => v.width))].sort((a, b) => a - b);
	const width = rungFor(widths, options);

	return pool
		.filter((v) => v.width === width)
		.reduce((best, v) => (v.bytes < best.bytes ? v : best));
}

/**
 * Choose the poster pair that stands in for a reel. Orientation first, as in `pickVariant`: the
 * variant's, else `orientation`. Then width: the pair at the variant's width, else the largest at
 * or under it, else the smallest. Without a variant, `width` and `maxWidth` pick as `pickVariant`
 * does. A spec with no `posters` answers with its top-level pair.
 */
export function pickPoster(
	spec: ReelSpec,
	options: {
		variant?: ReelVariant | null;
		width?: number;
		maxWidth?: number;
		orientation?: ReelOrientation;
	} = {}
): PosterVariant {
	const legacy: PosterVariant = {
		width: spec.width,
		height: spec.height,
		poster: spec.poster,
		posterEnd: spec.posterEnd
	};
	const ladder = spec.posters;
	if (!ladder?.length) return legacy;

	const variant = options.variant ?? null;
	const wantPortrait = variant ? isPortrait(variant) : options.orientation === 'portrait';
	const oriented = ladder.filter((p) => isPortrait(p) === wantPortrait);
	const pool = (oriented.length ? oriented : ladder).slice().sort((a, b) => a.width - b.width);

	const targetWidth =
		variant?.width ??
		rungFor(
			[...new Set(pool.map((p) => p.width))],
			options.width === undefined && options.maxWidth === undefined
				? { maxWidth: Infinity }
				: options
		);
	const exact = pool.find((p) => p.width === targetWidth);
	if (exact) return exact;
	return pool.filter((p) => p.width <= targetWidth).pop() ?? pool[0];
}

/** Fetch and parse a `manifest.json`. Rejects when the response is not OK. */
export async function loadManifest(
	url: string,
	options: { signal?: AbortSignal; fetch?: typeof fetch } = {}
): Promise<ReelManifest> {
	const fetchFn = options.fetch ?? fetch;
	const response = await fetchFn(url, { signal: options.signal });
	if (!response.ok) throw fail('E17', response.status, url);
	return (await response.json()) as ReelManifest;
}

/**
 * `${base}/${file}`, trailing slash normalized. An absolute `file` (a scheme or a leading slash)
 * passes through. An empty base, or one of nothing but slashes, returns `file` as it is, still
 * relative, and a relative reel URL is resolved by whatever fetches it: by default the decode
 * worker, against the worker script's URL, not the page. The query string, the `?v=` content
 * hash, is kept: the whole URL is the cache key.
 */
export function resolveReelUrl(base: string, file: string): string {
	if (/^[a-z][a-z0-9+.-]*:/i.test(file) || file.startsWith('/')) return file;
	const trimmed = base.replace(/\/+$/, '');
	return trimmed ? `${trimmed}/${file}` : file;
}

export interface TargetEnv {
	/** Viewport size in CSS pixels. */
	width: number;
	height: number;
	/** A coarse pointer: `matchMedia('(pointer: coarse)').matches`. */
	touch: boolean;
	saveData?: boolean;
}

/**
 * A default `width` and `orientation` for `PickOptions`. `width` is the viewport width, halved on
 * save-data. `orientation` is `'portrait'` only on a touch device that is taller than wide and
 * under 700 px wide.
 */
export function suggestTarget(env: TargetEnv): { width: number; orientation: ReelOrientation } {
	const width = env.saveData ? Math.ceil(env.width / 2) : env.width;
	const orientation =
		env.touch && env.height > env.width && env.width < 700 ? 'portrait' : 'landscape';
	return { width, orientation };
}
