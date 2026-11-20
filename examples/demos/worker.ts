/**
 * The deployment's one piece of server: Range, for the reels.
 *
 * Workers Static Assets answers a Range request with a 200 and the whole file.
 * The library takes that in its stride, by loading the reel whole, but it is
 * the end of everything the Smart seek page is there to show: no early header,
 * so no frame 0 a few hundred kilobytes in, and no download to re-aim at the
 * frame a visitor lands on. So the reels, and only the reels, come through
 * here: the asset is read from the binding and the span that was asked for is
 * cut out of it and answered as the 206 it should have been. Every other
 * request never reaches this file; see `run_worker_first` in wrangler.jsonc.
 *
 * It also paces the bytes the way `@webflow/scrubreel/vite` does for `vite dev`, from
 * the same `?throttle=` parameter and `x-scrubreel-throttle` header, in kB/s,
 * so the network picker and the persistent cache's slow first visit mean on
 * the deployed site what they mean on a laptop.
 *
 * Written against the web's own types, so the demos' tsconfig checks it
 * without the Workers ones: the two globals it needs from the runtime are
 * declared here.
 */
interface Env {
	ASSETS: { fetch(request: Request): Promise<Response> };
}

/** The Workers runtime's way to send a stream with a Content-Length. */
declare class FixedLengthStream extends TransformStream<Uint8Array, Uint8Array> {
	constructor(length: number);
}

const THROTTLE_PARAM = 'throttle';
const THROTTLE_HEADER = 'x-scrubreel-throttle';

type Span = { start: number; end: number } | 'unsatisfiable' | null;

/** A Range header against a file size: the inclusive span, unsatisfiable, or null for none. */
function parseRange(header: string | null, size: number): Span {
	const match = /^bytes=(\d*)-(\d*)$/.exec(header ?? '');
	if (!match || (match[1] === '' && match[2] === '')) return null;
	let start: number;
	let end = size - 1;
	if (match[1] === '') {
		start = Math.max(0, size - Number(match[2]));
	} else {
		start = Number(match[1]);
		if (match[2] !== '') end = Math.min(Number(match[2]), size - 1);
	}
	if (start >= size || start > end) return 'unsatisfiable';
	return { start, end };
}

/** The kB/s a request asked to be paced at, or 0 for full speed. */
function throttleOf(request: Request, url: URL): number {
	for (const raw of [request.headers.get(THROTTLE_HEADER), url.searchParams.get(THROTTLE_PARAM)]) {
		const kbps = Number(raw);
		if (Number.isFinite(kbps) && kbps > 0) return kbps;
	}
	return 0;
}

/** As much of the encoder's manifest as is read here. */
interface Ladder {
	reels: Array<{ variants: Array<{ file: string; bytes: number }> }>;
}

/**
 * How long each reel is, by file name, a directory at a time. The binding's
 * answer carries no Content-Length and a span cannot be cut from a file of
 * unknown size, but the encoder measured every file it wrote and said so in
 * the manifest beside them. Read once for the life of the isolate, which a new
 * deployment replaces along with the files.
 */
const ladders = new Map<string, Promise<Map<string, number>>>();
function sizesIn(dir: string, origin: string, env: Env): Promise<Map<string, number>> {
	let sizes = ladders.get(dir);
	if (!sizes) {
		sizes = env.ASSETS.fetch(new Request(`${origin}${dir}manifest.json`))
			.then((response) => (response.ok ? (response.json() as Promise<Ladder>) : { reels: [] }))
			.then(
				(ladder) =>
					new Map(
						ladder.reels.flatMap((reel) =>
							reel.variants.map((rung) => [rung.file.split('?')[0], rung.bytes] as const)
						)
					)
			);
		// A read that failed is tried again by whoever asks next.
		sizes.catch(() => ladders.delete(dir));
		ladders.set(dir, sizes);
	}
	return sizes;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * `length` bytes of `body` from `skip` on, paced to `kbps` when there is one.
 * The bytes ahead of the span are read and dropped, which is the price of a
 * binding that only serves from the front; they never leave the data centre.
 */
function cut(
	body: ReadableStream<Uint8Array>,
	skip: number,
	length: number,
	kbps: number
): ReadableStream<Uint8Array> {
	const reader = body.getReader();
	let toSkip = skip;
	let left = length;
	let carry: Uint8Array | null = null;
	// A twentieth of a second's bytes to a piece, so a slow load arrives as a
	// trickle rather than as a megabyte every five seconds.
	const piece = kbps ? Math.max(1024, Math.round((kbps * 1024) / 20)) : Infinity;
	const started = Date.now();
	let sent = 0;
	return new ReadableStream<Uint8Array>({
		async pull(controller) {
			while (left > 0) {
				if (!carry) {
					const { done, value } = await reader.read();
					if (done) break;
					const drop = Math.min(toSkip, value.byteLength);
					toSkip -= drop;
					if (drop === value.byteLength) continue;
					carry = drop ? value.subarray(drop) : value;
				}
				const take = Math.min(carry.byteLength, left, piece);
				const out = carry.subarray(0, take);
				carry = take < carry.byteLength ? carry.subarray(take) : null;
				left -= take;
				if (kbps) {
					const due = started + (sent / (kbps * 1024)) * 1000;
					const wait = due - Date.now();
					if (wait > 0) await sleep(wait);
					sent += take;
				}
				controller.enqueue(out);
				return;
			}
			controller.close();
			void reader.cancel().catch(() => {});
		},
		cancel(reason) {
			return reader.cancel(reason);
		}
	});
}

export default {
	async fetch(request: Request, env: Env): Promise<Response> {
		const url = new URL(request.url);
		if (request.method !== 'GET' || !url.pathname.endsWith('.reel')) {
			return env.ASSETS.fetch(request);
		}

		// A reel the manifest does not know is served the way it always was: whole.
		const slash = url.pathname.lastIndexOf('/') + 1;
		const sizes = await sizesIn(url.pathname.slice(0, slash), url.origin, env).catch(() => null);
		const size = sizes?.get(decodeURIComponent(url.pathname.slice(slash)));
		if (!size) return env.ASSETS.fetch(request);

		// Asked for plainly: a conditional request would come back a 304 with no
		// body to cut from, and the Range is this file's to answer.
		const asset = await env.ASSETS.fetch(new Request(url, { method: 'GET' }));
		if (asset.status !== 200 || !asset.body) return asset;

		const range = parseRange(request.headers.get('range'), size);
		if (range === 'unsatisfiable') {
			void asset.body.cancel().catch(() => {});
			return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } });
		}
		const start = range ? range.start : 0;
		const end = range ? range.end : size - 1;
		const length = end - start + 1;
		const kbps = throttleOf(request, url);

		const headers = new Headers({
			'Accept-Ranges': 'bytes',
			// No registered type, and octet-stream is what keeps a CDN from
			// compressing it, which is what breaks the progressive path.
			'Content-Type': 'application/octet-stream',
			// A run the Smart seek page made up, or a load slowed on purpose, is
			// nothing a visitor's disk cache should keep a year of.
			'Cache-Control':
				kbps || url.searchParams.has('run')
					? 'no-store'
					: (asset.headers.get('cache-control') ?? 'no-cache')
		});
		const etag = asset.headers.get('etag');
		if (etag) headers.set('ETag', etag);
		if (range) headers.set('Content-Range', `bytes ${start}-${end}/${size}`);

		// Untouched when it can be: the whole file at full speed is the binding's own body.
		const whole = !range && !kbps;
		const fixed = new FixedLengthStream(length);
		void (whole ? asset.body : cut(asset.body, start, length, kbps))
			.pipeTo(fixed.writable)
			.catch(() => {});
		return new Response(fixed.readable, { status: range ? 206 : 200, headers });
	}
};
