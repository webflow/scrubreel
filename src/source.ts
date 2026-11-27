import {
	REEL_TAIL_BYTES,
	REEL_TRAILER_BYTES,
	bytesForFrame,
	parseHeaderFromTail,
	parseTrailer,
	type ReelHeader
} from './container';
import { bodyInit, parseContentRange } from './http';
import { fail, log, message, type ReelLogger } from './log';

/**
 * Request options the session adds to every request it makes for a reel's bytes, in both decode
 * modes. A parse-time handoff's own two requests are made without them.
 */
export interface FetchInit {
	credentials?: 'omit' | 'same-origin' | 'include';
	headers?: Record<string, string>;
}

export interface ReelBody {
	status: number;
	contentLength: number | null;
	/** The file's size per Content-Range, for a `206` that starts at byte 0. */
	total?: number | null;
	chunks: AsyncIterable<Uint8Array>;
}

export interface ReelTail {
	status: number;
	/** The file's size per Content-Range. null when not stated. */
	total: number | null;
	/** The file's last `bytes.length` bytes. null when the answer is unusable. */
	bytes: Uint8Array | null;
	/** Why the answer is unusable, when the host is the reason. */
	why?: string;
}

export type RangeFetch = (start: number) => Promise<Uint8Array | null>;

export type RangeStream = (
	start: number,
	end: number | null,
	signal?: AbortSignal
) => Promise<ReelBody | null>;

export const SEEK_MIN_GAIN = 256 * 1024;

export class ByteRanges {
	#list: { start: number; end: number }[] = [];

	add(start: number, end: number): void {
		if (end <= start) return;
		const list = this.#list;
		let i = 0;
		while (i < list.length && list[i].end < start) i++;
		let lo = start;
		let hi = end;
		let removeFrom = i;
		let removeTo = i;
		while (removeTo < list.length && list[removeTo].start <= hi) {
			lo = Math.min(lo, list[removeTo].start);
			hi = Math.max(hi, list[removeTo].end);
			removeTo++;
		}
		list.splice(removeFrom, removeTo - removeFrom, { start: lo, end: hi });
	}

	covers(start: number, end: number): boolean {
		if (end <= start) return true;
		for (const range of this.#list) {
			if (range.start > start) return false;
			if (range.end >= end) return true;
		}
		return false;
	}

	endFrom(byte: number): number {
		for (const range of this.#list) {
			if (range.start <= byte && byte < range.end) return range.end;
		}
		return byte;
	}

	firstGap(limit: number): { start: number; end: number } | null {
		let at = 0;
		for (const range of this.#list) {
			if (range.start > at) return { start: at, end: Math.min(range.start, limit) };
			at = Math.max(at, range.end);
			if (at >= limit) return null;
		}
		return at < limit ? { start: at, end: limit } : null;
	}

	nextStartAfter(byte: number): number | null {
		for (const range of this.#list) {
			if (range.start > byte) return range.start;
		}
		return null;
	}

	get prefixEnd(): number {
		const first = this.#list[0];
		return first && first.start === 0 ? first.end : 0;
	}

	get total(): number {
		let sum = 0;
		for (const range of this.#list) sum += range.end - range.start;
		return sum;
	}
}

export interface SourceHeader {
	header: ReelHeader;
	buffer: ArrayBuffer;
	sampleBytes: number;
}

export interface SourceHooks {
	onProgress?: (loaded: number, total: number) => void;
	signal?: AbortSignal;
	/** The fetch priority of the requests a fresh source makes. Default: the browser's. */
	priority?: 'high' | 'low' | 'auto';
}

export class ReelSource {
	readonly url: string;
	readonly header: Promise<SourceHeader>;
	readonly complete: Promise<void>;

	validBytes = 0;
	loaded = 0;
	totalBytes: number | null = null;
	completed = false;

	#ranges = new ByteRanges();
	#rangeStream: RangeStream | null = null;
	#seekRequest: number | null = null;
	#seeked = false;
	#seekStart: number | null = null;
	#restream: ((signal?: AbortSignal) => Promise<ReelBody | null>) | null = null;
	#restreamed = false;
	#seekNotice: Promise<'preempt'> | null = null;
	#wakeSeek: (() => void) | null = null;

	#resolveHeader!: (header: SourceHeader) => void;
	#rejectHeader!: (error: unknown) => void;
	#resolveComplete!: () => void;
	#rejectComplete!: (error: unknown) => void;
	#headerSettled = false;

	#header: ReelHeader | null = null;
	#sampleBytes = 0;
	#revealBytes: number | null = null;

	#advanceListeners = new Set<() => void>();
	#progressListeners = new Set<(loaded: number, total: number) => void>();

	#holds = 0;
	#abandoned = false;
	#abort: (() => void) | null = null;

	#onFail: (error: unknown, late: boolean) => void;
	#onFallback: ((why: string) => void) | undefined;
	#tailBytes: number;
	#onReask: ((why: string) => void) | undefined;

	/** @internal Construct through `SourceCache.open` / `openWith`. */
	constructor(
		url: string,
		hooks: SourceHooks | undefined,
		onFail: (error: unknown, late: boolean) => void,
		onFallback?: (why: string) => void,
		tail: { bytes: number; onReask?: (why: string) => void } = { bytes: REEL_TAIL_BYTES }
	) {
		this.url = url;
		this.#onFail = onFail;
		this.#onFallback = onFallback;
		this.#tailBytes = tail.bytes;
		this.#onReask = tail.onReask;
		this.header = new Promise((resolve, reject) => {
			this.#resolveHeader = resolve;
			this.#rejectHeader = reject;
		});
		this.complete = new Promise<void>((resolve, reject) => {
			this.#resolveComplete = resolve;
			this.#rejectComplete = reject;
		});
		this.header.catch(() => {});
		this.complete.catch(() => {});
		if (hooks?.onProgress) this.#progressListeners.add(hooks.onProgress);
	}

	/** @internal Give a self-fetching source the means to re-aim its download and to stop it. */
	attachStreams(
		rangeStream: RangeStream,
		restream: (signal?: AbortSignal) => Promise<ReelBody | null>,
		abort?: () => void
	): void {
		this.#rangeStream = rangeStream;
		this.#restream = restream;
		this.#abort = abort ?? null;
	}

	hold(): () => void {
		this.#holds++;
		let held = true;
		return () => {
			if (!held) return;
			held = false;
			this.#holds--;
			this.#stopIfUnread();
		};
	}

	/** @internal The cache has dropped this source: its download stops once no decoder reads it. */
	abandon(): void {
		this.#abandoned = true;
		this.#stopIfUnread();
	}

	#stopIfUnread(): void {
		if (this.#abandoned && this.#holds === 0 && !this.completed) this.#abort?.();
	}

	subscribe(onProgress?: (loaded: number, total: number) => void): void {
		if (!onProgress) return;
		this.#progressListeners.add(onProgress);
		if (this.loaded > 0) this.#notifyProgress();
	}

	onAdvance(fn: () => void): () => void {
		this.#advanceListeners.add(fn);
		return () => this.#advanceListeners.delete(fn);
	}

	/** @internal Orchestrate the download. Failure evicts the cache entry so a retry refetches. */
	run(
		body: Promise<ReelBody>,
		tail: Promise<ReelTail> | null,
		followUpRange?: RangeFetch,
		signal?: AbortSignal
	): void {
		this.#run(body, tail, followUpRange, signal)
			.then(() => {
				this.completed = true;
				this.#resolveComplete();
			})
			.catch((error) => {
				this.#onFail(error, this.#headerSettled);
				if (!this.#headerSettled) {
					this.#headerSettled = true;
					this.#rejectHeader(error);
				}
				this.#rejectComplete(error);
			});
	}

	async #run(
		bodyPromise: Promise<ReelBody>,
		tailPromise: Promise<ReelTail> | null,
		followUpRange?: RangeFetch,
		signal?: AbortSignal
	): Promise<void> {
		let why: string | null = null;
		const tailVerdict: Promise<{ header: ReelHeader; fileSize: number } | null> = tailPromise
			? tailPromise
					.then(async (answer) => {
						let tail = answer;
						if (tail?.why?.startsWith('R9') && !tail.bytes && followUpRange) {
							tail = (await this.#askAgain(tail, followUpRange)) ?? tail;
						}
						if (!tail || tail.status !== 206 || tail.total === null || !tail.bytes) {
							why = tail ? (tail.why ?? tailFault(tail.status)) : null;
							return null;
						}
						let header = parseHeaderFromTail(tail.bytes, tail.total);
						if (header === null && followUpRange) {
							const offset = parseTrailer(tail.bytes, tail.total);
							const full = offset < 0 ? null : await followUpRange(offset);
							if (full) header = parseHeaderFromTail(full, tail.total);
						}
						if (!header) why = 'R4';
						return header ? { header, fileSize: tail.total } : null;
					})
					.catch(() => {
						if (!signal?.aborted) {
							why = 'R5';
						}
						return null;
					})
			: Promise.resolve(null);

		const input = await bodyPromise;
		if (input.status < 200 || input.status >= 300) {
			throw fail('E27', input.status, this.url);
		}

		const iterator = input.chunks[Symbol.asyncIterator]();
		const nextChunk = () =>
			iterator.next().then(
				(result) => ({ kind: 'chunk' as const, result }),
				(error) => {
					throw error;
				}
			);

		const early: Uint8Array[] = [];
		let earlyBytes = 0;
		let verdict: { header: ReelHeader; fileSize: number } | null = null;
		let bodyDone = false;

		let pendingChunk = nextChunk();
		const pendingVerdict = tailVerdict.then((v) => ({ kind: 'tail' as const, v }));
		let verdictSettled = false;

		for (;;) {
			if (signal?.aborted) throw signalError(signal);
			const winner = await (verdictSettled
				? pendingChunk
				: Promise.race([pendingChunk, pendingVerdict]));
			if (winner.kind === 'tail') {
				verdictSettled = true;
				verdict = winner.v;
				break;
			}
			const { done, value } = winner.result;
			if (done) {
				bodyDone = true;
				break;
			}
			early.push(value);
			earlyBytes += value.byteLength;
			this.loaded = earlyBytes;
			this.#notifyProgress(input.contentLength);
			pendingChunk = nextChunk();
		}

		const short = bodyDone && input.total != null && earlyBytes < input.total;
		if (short && !verdictSettled) {
			verdict = (await pendingVerdict).v;
			verdictSettled = true;
		}
		const progressive =
			verdict !== null &&
			(!bodyDone || short) &&
			(input.contentLength === null ||
				input.contentLength === verdict.fileSize ||
				input.total === verdict.fileSize);

		if (!progressive && !bodyDone) {
			if (verdict) {
				why = `R6 ${input.contentLength} ${verdict.fileSize}`;
			}
			if (why) this.#onFallback?.(why);
		}

		if (progressive && verdict) {
			const { header, fileSize } = verdict;
			this.totalBytes = fileSize;
			const out = new Uint8Array(fileSize);
			let written = 0;
			for (const chunk of early) {
				if (written + chunk.byteLength > fileSize) {
					throw fail('E28', this.url);
				}
				out.set(chunk, written);
				written += chunk.byteLength;
			}
			early.length = 0;
			this.#ranges.add(0, written);
			this.#publishHeader(header, out.buffer, fileSize);
			this.#advance(written > 0);

			let stream: AsyncIterator<Uint8Array> | null = bodyDone ? null : iterator;
			let at = written;
			let limit = fileSize;
			let inFlight: Promise<IteratorResult<Uint8Array>> | null = bodyDone
				? null
				: pendingChunk.then((winner) => winner.result);

			for (;;) {
				if (signal?.aborted) throw signalError(signal);

				if (stream) {
					const before = this.#ranges.total;
					const outcome = await this.#pump(
						out,
						stream,
						at,
						limit,
						limit >= fileSize,
						inFlight,
						signal
					);
					inFlight = null;
					if (outcome !== 'end') await closeIterator(stream);
					stream = null;
					if (
						outcome === 'end' &&
						this.#ranges.total === before &&
						this.#seekRequest === null &&
						this.#ranges.firstGap(fileSize) !== null
					) {
						throw fail('E29', this.url);
					}
				}

				const fill = this.#nextFill(fileSize);
				if (!fill) break;
				const input = await this.#rangeStream?.(
					fill.start,
					fill.limit >= fileSize ? null : fill.limit - 1,
					signal
				);
				if (!input || input.status !== 206) {
					if (fill.optional) continue;
					const whole = this.#restreamed ? null : await this.#restream?.(signal);
					this.#restreamed = true;
					if (!whole || whole.status < 200 || whole.status >= 300) {
						throw fail('E30', this.url, `${this.#ranges.prefixEnd}/${fileSize}`);
					}
					stream = whole.chunks[Symbol.asyncIterator]();
					at = 0;
					limit = fileSize;
					continue;
				}
				stream = input.chunks[Symbol.asyncIterator]();
				at = fill.start;
				limit = fill.limit;
			}
			return;
		}

		let out = new Uint8Array(Math.max(input.contentLength ?? 0, earlyBytes, 64 * 1024));
		let written = 0;
		for (const chunk of early) {
			out.set(chunk, written);
			written += chunk.byteLength;
		}
		early.length = 0;

		while (!bodyDone) {
			if (signal?.aborted) throw signalError(signal);
			const { done, value } = (await pendingChunk).result;
			if (done) break;
			if (written + value.byteLength > out.byteLength) {
				const grown = new Uint8Array(Math.max(out.byteLength * 2, written + value.byteLength));
				grown.set(out.subarray(0, written));
				out = grown;
			}
			out.set(value, written);
			written += value.byteLength;
			this.loaded = written;
			this.#notifyProgress(input.contentLength);
			pendingChunk = nextChunk();
		}

		const buffer = written === out.byteLength ? out.buffer : out.buffer.slice(0, written);
		this.totalBytes = written;
		const header = parseHeaderFromTail(new Uint8Array(buffer), written);
		if (!header) throw fail('E1', this.url);
		this.#publishHeader(header, buffer, written);
		this.#ranges.add(0, written);
		this.#advance(true);
	}

	async #askAgain(tail: ReelTail, followUpRange: RangeFetch): Promise<ReelTail | null> {
		if (tail.total === null) return null;
		const start = Math.max(0, tail.total - this.#tailBytes);
		const bytes = await followUpRange(start);
		if (!bytes || start + bytes.byteLength !== tail.total) return null;
		this.#onReask?.(tail.why!);
		return { status: 206, total: tail.total, bytes };
	}

	async #pump(
		out: Uint8Array,
		iterator: AsyncIterator<Uint8Array>,
		at: number,
		limit: number,
		exact: boolean,
		inFlight: Promise<IteratorResult<Uint8Array>> | null,
		signal?: AbortSignal
	): Promise<'end' | 'limit' | 'preempted'> {
		let written = at;
		let pending = inFlight ?? iterator.next();
		const leave = (why: 'end' | 'limit' | 'preempted') => {
			if (why !== 'end') void pending.catch(() => {});
			return why;
		};
		for (;;) {
			if (signal?.aborted) {
				void pending.catch(() => {});
				throw signalError(signal);
			}
			if (written >= limit) return leave('limit');
			if (this.#seekRequest !== null) return leave('preempted');

			const notice = this.#seeked ? null : this.#seekWait();
			const winner = notice ? await Promise.race([pending, notice]) : await pending;
			if (winner === 'preempt') return leave('preempted');

			const { done, value } = winner as IteratorResult<Uint8Array>;
			if (done) return 'end';
			if (exact && written + value.byteLength > limit) {
				throw fail('E28', this.url);
			}
			const take = Math.min(value.byteLength, limit - written);
			if (take > 0) {
				out.set(take === value.byteLength ? value : value.subarray(0, take), written);
				this.#ranges.add(written, written + take);
				written += take;
				this.#advance(true);
			}
			if (take < value.byteLength) return leave('limit');
			pending = iterator.next();
		}
	}

	#nextFill(fileSize: number): { start: number; limit: number; optional: boolean } | null {
		const seek = this.#seekRequest;
		this.#seekRequest = null;
		this.#seekNotice = null;
		this.#wakeSeek = null;
		if (seek !== null && this.#rangeStream && !this.#ranges.covers(seek, seek + 1)) {
			return { start: seek, limit: this.#ranges.nextStartAfter(seek) ?? fileSize, optional: true };
		}
		const gap = this.#ranges.firstGap(fileSize);
		return gap ? { start: gap.start, limit: gap.end, optional: false } : null;
	}

	#seekWait(): Promise<'preempt'> {
		if (!this.#seekNotice) {
			this.#seekNotice = new Promise<'preempt'>((resolve) => {
				this.#wakeSeek = () => resolve('preempt');
			});
		}
		return this.#seekNotice;
	}

	seek(byteStart: number): void {
		if (this.#seeked || this.completed || !this.#rangeStream) return;
		if (!Number.isFinite(byteStart) || byteStart <= 0) return;
		if (this.totalBytes === null || byteStart >= this.totalBytes) return;
		if (this.#ranges.covers(byteStart, byteStart + 1)) return;
		if (byteStart <= this.#ranges.prefixEnd + SEEK_MIN_GAIN) return;
		this.#seeked = true;
		this.#seekStart = byteStart;
		this.#seekRequest = byteStart;
		this.#wakeSeek?.();
	}

	get seekStart(): number | null {
		return this.#seekStart;
	}

	covers(start: number, end: number): boolean {
		return this.#ranges.covers(start, end);
	}

	residentEndFrom(byte: number): number {
		return this.#ranges.endFrom(byte);
	}

	#publishHeader(header: ReelHeader, buffer: ArrayBuffer, fileSize: number): void {
		if (this.#headerSettled) return;
		this.#headerSettled = true;
		const offset = parseTrailer(
			new Uint8Array(buffer, Math.max(0, fileSize - REEL_TRAILER_BYTES)),
			fileSize
		);
		const last = header.frames[header.frames.length - 1];
		this.#sampleBytes = offset > 0 ? offset : last ? last.o + last.l : 0;
		this.#header = header;
		this.#revealBytes = bytesForFrame(header.frames, 0);
		this.#resolveHeader({ header, buffer, sampleBytes: this.#sampleBytes });
	}

	#advance(changed: boolean): void {
		this.loaded = this.#ranges.total;
		const prefix = this.#ranges.prefixEnd;
		this.validBytes = Math.min(prefix, this.#sampleBytes || prefix);
		this.#notifyProgress();
		if (!changed) return;
		for (const fn of [...this.#advanceListeners]) fn();
	}

	#notifyProgress(fallbackTotal?: number | null): void {
		if (this.#progressListeners.size === 0) return;
		let loaded = this.loaded;
		let total = this.totalBytes ?? fallbackTotal ?? 0;
		if (this.#revealBytes !== null && this.#revealBytes > 0) {
			total = this.#revealBytes;
			loaded = Math.min(this.validBytes, total);
		}
		for (const fn of [...this.#progressListeners]) fn(loaded, total);
	}

	get parsedHeader(): ReelHeader | null {
		return this.#header;
	}

	get sampleBytes(): number {
		return this.#sampleBytes;
	}
}

function signalError(signal: AbortSignal): unknown {
	return signal.reason ?? new DOMException('Aborted', 'AbortError');
}

async function closeIterator(iterator: AsyncIterator<Uint8Array>): Promise<void> {
	try {
		await iterator.return?.();
	} catch {
		/* nothing to do: the stream is being thrown away either way */
	}
}

function hostOf(url: string): string {
	try {
		return new URL(url, (globalThis as { location?: { href: string } }).location?.href).origin;
	} catch {
		return '';
	}
}

export function bytesBody(bytes: Uint8Array): ReelBody {
	return {
		status: 200,
		contentLength: bytes.byteLength,
		chunks: (async function* () {
			yield bytes;
		})()
	};
}

function bodyTotal(status: number, contentRange: string | null): number | null {
	if (status !== 206) return null;
	const range = parseContentRange(contentRange);
	return range && range.start === 0 ? range.total : null;
}

export async function responseBody(response: Response): Promise<ReelBody> {
	const lengthHeader = response.headers.get('content-length');
	const contentLength = lengthHeader ? Number(lengthHeader) || null : null;
	const total = bodyTotal(response.status, response.headers.get('content-range'));
	if (!response.body) {
		return {
			status: response.status,
			contentLength,
			total,
			chunks: (async function* () {
				yield new Uint8Array(await response.arrayBuffer());
			})()
		};
	}
	const reader = response.body.getReader();
	return {
		status: response.status,
		contentLength,
		total,
		chunks: {
			[Symbol.asyncIterator]() {
				return {
					async next(): Promise<IteratorResult<Uint8Array>> {
						const { done, value } = await reader.read();
						return done ? { done: true, value: undefined } : { done: false, value };
					},
					async return(): Promise<IteratorResult<Uint8Array>> {
						await reader.cancel().catch(() => {});
						return { done: true, value: undefined };
					}
				};
			}
		}
	};
}

function tailFault(status: number): string {
	return status === 206 ? 'R1' : status === 0 ? 'R2' : `R3 ${status}`;
}

export async function responseTail(
	response: Response,
	suffixBytes = REEL_TAIL_BYTES
): Promise<ReelTail> {
	const unusable = (why: string): ReelTail => {
		void response.body?.cancel().catch(() => {});
		return { status: response.status, total: null, bytes: null, why };
	};
	if (response.status !== 206) return unusable(tailFault(response.status));
	const contentRange = response.headers.get('content-range');
	const range = parseContentRange(contentRange);
	if (!range || range.total === null) {
		return unusable(contentRange ? `R7 ${contentRange}` : 'R8');
	}
	if (range.start !== Math.max(0, range.total - suffixBytes)) {
		return { ...unusable(`R9 ${suffixBytes} ${contentRange}`), total: range.total };
	}
	const bytes = new Uint8Array(await response.arrayBuffer());
	return { status: response.status, total: range.total, bytes };
}

export async function rangeFrom(
	url: string,
	start: number,
	fetchFn: typeof fetch = fetch,
	signal?: AbortSignal
): Promise<Uint8Array | null> {
	try {
		const response = await fetchFn(url, {
			headers: { Range: `bytes=${start}-` },
			cache: 'no-store',
			signal
		} as RequestInit);
		if (response.status !== 206) {
			void response.body?.cancel().catch(() => {});
			return null;
		}
		const range = parseContentRange(response.headers.get('content-range'));
		if (!range || range.start !== start) {
			void response.body?.cancel().catch(() => {});
			return null;
		}
		return new Uint8Array(await response.arrayBuffer());
	} catch {
		return null;
	}
}

export async function rangeStreamFrom(
	url: string,
	start: number,
	end: number | null,
	fetchFn: typeof fetch = fetch,
	signal?: AbortSignal
): Promise<ReelBody | null> {
	try {
		const response = await fetchFn(url, {
			headers: { Range: `bytes=${start}-${end === null ? '' : end}` },
			signal
		});
		if (response.status !== 206) {
			void response.body?.cancel().catch(() => {});
			return null;
		}
		const range = parseContentRange(response.headers.get('content-range'));
		if (!range || range.start !== start) {
			void response.body?.cancel().catch(() => {});
			return null;
		}
		return responseBody(response);
	} catch {
		return null;
	}
}

export interface SourceCacheOptions {
	fetch?: typeof fetch;
	fetchInit?: FetchInit | null;
	tailBytes?: number;
	logger?: ReelLogger | null;
	/**
	 * How many reels' headers to keep by URL past `evict()`, so a URL opened again doesn't ask for
	 * its tail again (that request skips the HTTP cache). Only for URLs whose bytes never change.
	 * Default 0: none.
	 */
	keepTails?: number;
}

export class SourceCache {
	#map = new Map<string, ReelSource>();
	#fetch: typeof fetch;
	#logger: ReelLogger | null;
	#warned = new Set<string>();
	#reasked = new Set<string>();
	#tails = new Map<string, ReelTail>();
	#keepTails: number;
	readonly tailBytes: number;

	constructor(options: SourceCacheOptions = {}) {
		this.#logger = options.logger ?? null;
		this.#keepTails = Math.max(0, options.keepTails ?? 0);
		const raw: typeof fetch = options.fetch ?? ((input, init) => fetch(input, init));
		const base = options.fetchInit ?? null;
		this.#fetch = base
			? (input, init) =>
					raw(input, {
						...init,
						credentials: base.credentials ?? init?.credentials,
						headers: { ...base.headers, ...(init?.headers as Record<string, string> | undefined) }
					})
			: raw;
		this.tailBytes = options.tailBytes ?? REEL_TAIL_BYTES;
	}

	get fetch(): typeof fetch {
		return this.#fetch;
	}

	open(url: string, hooks?: SourceHooks, fetchFn?: typeof fetch): ReelSource {
		const existing = this.#map.get(url);
		if (existing) {
			existing.subscribe(hooks?.onProgress);
			return existing;
		}
		const f = fetchFn ?? this.#fetch;
		const source = new ReelSource(
			url,
			hooks,
			(error, late) => this.#failed(url, source, error, late),
			(why) => this.#fellBack(url, why, false),
			{ bytes: this.tailBytes, onReask: (why) => this.#reaskedFrom(url, why) }
		);
		this.#map.set(url, source);
		const controller = new AbortController();
		const outer = hooks?.signal;
		if (outer?.aborted) controller.abort(outer.reason);
		else outer?.addEventListener('abort', () => controller.abort(outer.reason), { once: true });
		const signal = controller.signal;
		const tailBytes = this.tailBytes;
		const priority = hooks?.priority ? { priority: hooks.priority } : {};
		const body = f(url, { signal, ...priority, ...bodyInit(url) } as RequestInit).then(
			responseBody
		);
		const kept = this.#tails.get(url);
		if (kept) {
			this.#tails.delete(url);
			this.#tails.set(url, kept);
		}
		const tail = kept
			? Promise.resolve(kept)
			: f(url, {
					headers: { Range: `bytes=-${tailBytes}` },
					cache: 'no-store',
					signal,
					...priority
				} as RequestInit)
					.then((response) => responseTail(response, tailBytes))
					.then((fetched) => {
						this.#keepTail(url, fetched);
						return fetched;
					});
		source.attachStreams(
			(start, end, sig) => rangeStreamFrom(url, start, end, f, sig ?? signal),
			(sig) => f(url, { signal: sig ?? signal }).then(responseBody),
			() => controller.abort(new DOMException(message('E31', url), 'AbortError'))
		);
		source.run(body, tail, (start) => rangeFrom(url, start, f, signal), signal);
		return source;
	}

	openWith(
		url: string,
		hooks: SourceHooks | undefined,
		body: Promise<ReelBody>,
		tail: Promise<ReelTail> | null,
		followUpRange?: RangeFetch
	): ReelSource {
		const existing = this.#map.get(url);
		if (existing) {
			existing.subscribe(hooks?.onProgress);
			return existing;
		}
		const source = new ReelSource(
			url,
			hooks,
			(error, late) => this.#failed(url, source, error, late),
			(why) => this.#fellBack(url, why, true),
			{ bytes: this.tailBytes, onReask: (why) => this.#reaskedFrom(url, why) }
		);
		this.#map.set(url, source);
		source.run(body, tail, followUpRange, hooks?.signal);
		return source;
	}

	#reaskedFrom(url: string, why: string): void {
		const host = hostOf(url);
		if (this.#reasked.has(host)) return;
		this.#reasked.add(host);
		log(this.#logger, 'warn', 'W17', url, why);
	}

	#failed(url: string, source: ReelSource, error: unknown, late: boolean): void {
		this.#forget(url, source);
		if (!late || (error as { name?: string } | null)?.name === 'AbortError') return;
		log(this.#logger, 'warn', 'W5', url, error instanceof Error ? error.message : String(error));
	}

	#fellBack(url: string, why: string, adopted: boolean): void {
		const host = hostOf(url);
		if (this.#warned.has(host)) return;
		this.#warned.add(host);
		log(this.#logger, 'warn', adopted ? 'W4' : 'W3', url, why);
	}

	#forget(url: string, source: ReelSource): void {
		if (this.#map.get(url) === source) this.#map.delete(url);
	}

	#keepTail(url: string, tail: ReelTail): void {
		if (this.#keepTails <= 0 || tail.status !== 206 || tail.total === null || !tail.bytes) return;
		let start: number;
		try {
			start = parseTrailer(tail.bytes, tail.total) - (tail.total - tail.bytes.byteLength);
		} catch {
			return;
		}
		if (start < 0) return;
		this.#tails.delete(url);
		this.#tails.set(url, { status: 206, total: tail.total, bytes: tail.bytes.slice(start) });
		while (this.#tails.size > this.#keepTails) {
			this.#tails.delete(this.#tails.keys().next().value as string);
		}
	}

	mount(url: string, bytes: Uint8Array): ReelSource {
		const existing = this.#map.get(url);
		if (existing) return existing;
		return this.openWith(url, undefined, Promise.resolve(bytesBody(bytes)), null);
	}

	get(url: string): ReelSource | null {
		return this.#map.get(url) ?? null;
	}

	isComplete(url: string): boolean {
		return this.#map.get(url)?.completed ?? false;
	}

	evict(url: string): void {
		const source = this.#map.get(url);
		this.#map.delete(url);
		source?.abandon();
	}

	clear(): void {
		const sources = [...this.#map.values()];
		this.#map.clear();
		for (const source of sources) source.abandon();
	}

	get size(): number {
		return this.#map.size;
	}
}
