import {
	loadManifest,
	pickPoster,
	pickVariant,
	resolveReelUrl,
	suggestTarget,
	type PickOptions,
	type ReelManifest,
	type ReelOrientation,
	type ReelSpec,
	type ReelVariant
} from './manifest';
import { fail } from './log';
import { probeReelSupport, type ReelSupport } from './support';

export interface PickReelOptions extends Partial<PickOptions> {
	/**
	 * Where the reel files live. Default: a URL manifest's directory. Give an absolute or
	 * root-relative one for a manifest object, a relative manifest URL, or a manifest at the site
	 * root: a relative reel URL does not resolve against the page in worker mode.
	 */
	base?: string;
	/** For the manifest. Default `fetch`. */
	fetch?: typeof fetch;
	/** Aborts the manifest's load, for every caller sharing it. */
	signal?: AbortSignal;
}

export interface PickedReel {
	id: string;
	spec: ReelSpec;
	/** The rung to open, or null when nothing here decodes: keep the poster up. */
	variant: ReelVariant | null;
	/** The rung's URL, query string and all, or null with `variant`. */
	url: string | null;
	/** The first and last frames, resolved: the stand-ins while the reel loads, or for good. */
	poster: string;
	posterEnd: string;
	/** The width and orientation the pick was made for. */
	target: { width: number; orientation: ReelOrientation };
	support: ReelSupport;
	manifest: ReelManifest;
}

let probed: Promise<ReelSupport> | null = null;
const manifests = new Map<string, Promise<ReelManifest>>();

function support(): Promise<ReelSupport> {
	return (probed ??= probeReelSupport());
}

function manifestAt(url: string, options: PickReelOptions): Promise<ReelManifest> {
	let loading = manifests.get(url);
	if (!loading) {
		loading = loadManifest(url, { fetch: options.fetch, signal: options.signal });
		manifests.set(url, loading);
		loading.catch(() => manifests.delete(url));
	}
	return loading;
}

function viewportTarget(): { width: number; orientation: ReelOrientation } {
	if (typeof window === 'undefined') return { width: 1280, orientation: 'landscape' };
	const conn = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection;
	return suggestTarget({
		width: innerWidth,
		height: innerHeight,
		touch: typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches,
		saveData: conn?.saveData === true
	});
}

/**
 * One call from a manifest to a reel: probes what this browser decodes, loads `manifest` (a URL
 * or a loaded manifest), picks the rung for this viewport and resolves its URL and posters. `id`
 * defaults to the manifest's first reel. Rejects for an unknown `id` and for a manifest that fails
 * to load. `url` and `variant` are null when nothing here decodes. `options` override what is read
 * from the page: `codecs`, `width`, `maxWidth`, `orientation`. Without a `window` the target is
 * 1280 wide, landscape.
 *
 * The probe runs once per page. A manifest URL is fetched once per page, and again after a failed
 * load. Its directory is the default `base`, unless that is the site root, which counts as none. A
 * manifest object is never fetched, and its paths stay relative unless `base` says otherwise.
 */
export async function pickReel(
	manifest: string | ReelManifest,
	id?: string,
	options: PickReelOptions = {}
): Promise<PickedReel> {
	const [known, loaded] = await Promise.all([
		support(),
		typeof manifest === 'string' ? manifestAt(manifest, options) : manifest
	]);
	const spec = id === undefined ? loaded.reels[0] : loaded.reels.find((r) => r.id === id);
	if (!spec) {
		throw fail('E19', id ?? '', typeof manifest === 'string' ? manifest : '');
	}
	const base = options.base ?? (typeof manifest === 'string' ? manifest.replace(/[^/]*$/, '') : '');
	const suggested = viewportTarget();
	const target = {
		width: options.width ?? suggested.width,
		orientation: options.orientation ?? suggested.orientation
	};
	const want: PickOptions = { codecs: options.codecs ?? known.codecs, ...target };
	if (options.maxWidth !== undefined) want.maxWidth = options.maxWidth;
	const variant = pickVariant(spec.variants, want);
	const posters = pickPoster(spec, { variant, ...want });
	return {
		id: spec.id,
		spec,
		variant,
		url: variant ? resolveReelUrl(base, variant.file) : null,
		poster: resolveReelUrl(base, posters.poster),
		posterEnd: resolveReelUrl(base, posters.posterEnd),
		target,
		support: known,
		manifest: loaded
	};
}
