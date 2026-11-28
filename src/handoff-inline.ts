import {
	pickVariant,
	resolveReelUrl,
	suggestTarget,
	type ReelCodec,
	type ReelManifest,
	type ReelOrientation
} from './manifest';
import { probeReelSupport, type ReelSupport } from './support';

export type { HandoffStartOptions } from './handoff-options';
import type { HandoffStartOptions } from './handoff-options';

/** The page globals the handoff reads, injectable for tests. */
export interface HandoffDeps {
	fetch: typeof fetch;
	registry: Record<string, unknown>;
	webcodecs: boolean;
	reducedMotion: boolean;
	saveData: boolean;
	width: number;
	height: number;
	touch: boolean;
	probe: (options: { timeoutMs?: number }) => Promise<ReelSupport>;
	/** Whether a persistent store under `name` already holds `url`. */
	persisted: (url: string, name: string) => Promise<boolean>;
}

export function pageDeps(): HandoffDeps {
	const w = globalThis as unknown as Window & typeof globalThis;
	const root = ((w as unknown as Record<string, unknown>).__scrubreel ??= { handoffs: {} }) as {
		handoffs?: Record<string, unknown>;
	};
	root.handoffs ??= {};
	const conn = (
		navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }
	).connection;
	return {
		fetch: (input, init) => fetch(input, init),
		registry: root.handoffs,
		webcodecs: typeof VideoDecoder !== 'undefined',
		reducedMotion:
			typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches,
		saveData:
			!!conn &&
			(conn.saveData === true || conn.effectiveType === 'slow-2g' || conn.effectiveType === '2g'),
		width: w.innerWidth,
		height: w.innerHeight,
		touch: typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches,
		probe: (options) => probeReelSupport(options),
		persisted: async (url, name) => {
			try {
				return typeof caches !== 'undefined' && !!(await (await caches.open(name)).match(url));
			} catch {
				return false;
			}
		}
	};
}

/**
 * Start `url`'s two fetches, the body and a suffix Range request for its last `tailBytes` bytes,
 * and park them in `registry` under `url`. Returns the entry. `tailBytes` must equal the session's.
 * On the page's own origin the body is asked for with `Range: bytes=0-`, so it comes uncompressed.
 */
export function startReelHandoff(
	url: string,
	registry: Record<string, unknown>,
	fetchFn: typeof fetch,
	tailBytes = 65536
): { url: string; body: Promise<Response>; tail: Promise<Response>; abort: () => void } {
	const controller = new AbortController();
	let own = false;
	try {
		own = new URL(url, location.href).origin === location.origin;
	} catch {
		/* no page to be on the origin of */
	}
	const body = fetchFn(url, {
		signal: controller.signal,
		priority: 'high',
		...(own ? { headers: { Range: 'bytes=0-' } } : {})
	} as RequestInit);
	const tail = fetchFn(url, {
		signal: controller.signal,
		headers: { Range: `bytes=-${tailBytes}` },
		cache: 'no-store'
	} as RequestInit);
	body.catch(() => {});
	tail.catch(() => {});
	const entry = { url, body, tail, abort: () => controller.abort() };
	registry[url] = entry;
	return entry;
}

/**
 * The parse-time handoff, as `scrubreelHandoff.start(options)` runs it from the inlined
 * `dist/handoff.js`. Probes, picks the rung as `pickReel` does (except that it also halves the
 * target width on a `2g` connection), and parks the reel's two fetches for the session to adopt
 * when that URL is opened. Resolves with the picked URL. Resolves with
 * null when it picks none: no WebCodecs, a respected reduced-motion or save-data preference, an
 * unreadable manifest, an unknown reel, or no decodable rung. A file the persistent store already
 * holds starts no fetch and still resolves with its URL. Never rejects in a browser.
 */
export async function startHandoff(
	options: HandoffStartOptions,
	deps: HandoffDeps = pageDeps()
): Promise<string | null> {
	try {
		if (!deps.webcodecs) return null;
		if ((options.respectReducedMotion ?? true) && deps.reducedMotion) return null;
		const saveData = deps.saveData;
		if ((options.respectSaveData ?? true) && saveData) return null;

		const [manifest, codecs] = await Promise.all([
			deps.fetch(options.manifest).then((r) => {
				if (!r.ok) throw new Error(String(r.status));
				return r.json() as Promise<ReelManifest>;
			}),
			options.codecs ?? deps.probe({ timeoutMs: options.timeoutMs }).then((s) => s.codecs)
		]);
		const spec = options.reel
			? manifest.reels.find((r) => r.id === options.reel)
			: manifest.reels[0];
		if (!spec) return null;

		const env = options.env ?? {};
		const suggested = suggestTarget({
			width: env.width ?? deps.width,
			height: env.height ?? deps.height,
			touch: env.touch ?? deps.touch,
			saveData: env.saveData ?? saveData
		});
		const variant = pickVariant(spec.variants, {
			codecs,
			width: suggested.width,
			maxWidth: options.maxWidth,
			orientation: options.orientation ?? suggested.orientation
		});
		if (!variant) return null;

		const base = options.base ?? options.manifest.replace(/[^/]*$/, '');
		const url = resolveReelUrl(base, variant.file);
		const persist = options.persist ?? true;
		if (persist && (await deps.persisted(url, persist === true ? 'scrubreel' : persist))) {
			return url;
		}
		startReelHandoff(url, deps.registry, deps.fetch, options.tailBytes);
		return url;
	} catch {
		return null;
	}
}
