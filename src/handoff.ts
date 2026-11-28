/**
 * A parse-time handoff: a reel's body and header-tail fetches, started by an inline script before
 * the bundle is requested and parked under `window.__scrubreel.handoffs[url]`. A session adopts
 * the one whose `url` is byte-identical to the reel it opens, query string included. Any object of
 * this shape is adoptable, from any registry. An adopted download is never re-aimed at a frame
 * deep in the reel, so hand off only a reel entered at frame 0. See `docs/handoff.md`.
 */
export interface ReelHandoff {
	url: string;
	/**
	 * `fetch(url)`, or on the page's own origin `fetch(url, { headers: { Range: 'bytes=0-' } })`,
	 * which a host that compresses plain answers sends uncompressed.
	 */
	body: Promise<Response>;
	/**
	 * `fetch(url, { headers: { Range: 'bytes=-65536' }, cache: 'no-store' })`. The suffix length
	 * must equal the session's `tailBytes`. Without `cache: 'no-store'` Chrome holds this request
	 * until `body` has finished, wherever the host lets the file be cached.
	 */
	tail: Promise<Response>;
	/** Aborts both fetches. Called when the handoff is discarded. */
	abort?: () => void;
}

/** The global the handoff script writes to: `window.__scrubreel.handoffs` is the registry. */
export const HANDOFF_GLOBAL = '__scrubreel';

/** The default registry, `window.__scrubreel.handoffs`, or null when the page has none. */
export function handoffRegistry(): Record<string, unknown> | null {
	if (typeof globalThis === 'undefined') return null;
	const root = (globalThis as Record<string, unknown>)[HANDOFF_GLOBAL];
	if (!root || typeof root !== 'object') return null;
	const handoffs = (root as Record<string, unknown>).handoffs;
	return handoffs && typeof handoffs === 'object' ? (handoffs as Record<string, unknown>) : null;
}

/**
 * Pop the handoff parked under `url`, or undefined when there is none. Whoever takes it owns it:
 * adopt it or discard it.
 */
export function takeHandoff(url: string, registry = handoffRegistry()): unknown {
	if (!registry) return undefined;
	const raw = registry[url];
	delete registry[url];
	return raw;
}

/** Pop every parked handoff. */
export function takeHandoffs(registry = handoffRegistry()): unknown[] {
	if (!registry) return [];
	const all = Object.keys(registry).map((url) => takeHandoff(url, registry));
	return all.filter((raw) => raw !== undefined);
}

export function validateHandoff(raw: unknown): ReelHandoff | null {
	if (!raw || typeof raw !== 'object') return null;
	const candidate = raw as Record<string, unknown>;
	const thenable = (v: unknown): v is Promise<Response> =>
		!!v && typeof (v as Promise<unknown>).then === 'function';
	if (typeof candidate.url !== 'string') return null;
	if (!thenable(candidate.body) || !thenable(candidate.tail)) return null;
	return {
		url: candidate.url,
		body: Promise.resolve(candidate.body),
		tail: Promise.resolve(candidate.tail),
		abort: typeof candidate.abort === 'function' ? (candidate.abort as () => void) : undefined
	};
}

/** Cancel a handoff that will not be adopted, so its fetches stop downloading. */
export function discardHandoff(raw: unknown): void {
	const handoff = validateHandoff(raw);
	if (!handoff) return;
	try {
		handoff.abort?.();
	} catch {
		/* an already-settled controller is fine */
	}
	handoff.body.then((r) => r.body?.cancel()).catch(() => {});
	handoff.tail.then((r) => r.body?.cancel()).catch(() => {});
}

/**
 * Cancel every parked handoff. Call it on the paths where no reel will open: no codec, reduced
 * motion, save-data.
 */
export function discardHandoffs(registry = handoffRegistry()): void {
	for (const raw of takeHandoffs(registry)) discardHandoff(raw);
}
