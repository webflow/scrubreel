import type { FakeReel } from './fake-reel';
import * as mainThread from './main-thread';
import type { ReelSession } from './session';
import type { ReelBody, ReelTail, SourceCache } from './source';

export { FAKE_FRAME_US, fakeReel, type FakeReel, type FakeReelSpec } from './fake-reel';

/** A body input whose chunks are released by hand. */
export interface ControlledBody {
	input: Promise<ReelBody>;
	/** Release the next `n` bytes of the file to the consumer. */
	feed(n: number): void;
	/** Release everything left and close the stream. */
	finish(): void;
	fail(error: Error): void;
	readonly sent: number;
}

/**
 * A `ControlledBody` over `bytes`, for `SourceCache.openWith`. `status` defaults to 200 and
 * `contentLength` to the byte length.
 */
export function controlledBody(
	bytes: Uint8Array,
	{ status = 200, contentLength = bytes.byteLength as number | null } = {}
): ControlledBody {
	const queue: Array<Uint8Array | Error | null> = [];
	let sent = 0;
	let wake: (() => void) | null = null;
	const notify = () => {
		wake?.();
		wake = null;
	};
	const chunks: AsyncIterable<Uint8Array> = {
		async *[Symbol.asyncIterator]() {
			for (;;) {
				if (queue.length) {
					const next = queue.shift()!;
					if (next === null) return;
					if (next instanceof Error) throw next;
					yield next;
					continue;
				}
				await new Promise<void>((resolve) => {
					wake = resolve;
				});
			}
		}
	};
	return {
		input: Promise.resolve({ status, contentLength, chunks }),
		feed(n: number) {
			const take = Math.min(n, bytes.byteLength - sent);
			if (take <= 0) return;
			queue.push(bytes.subarray(sent, sent + take));
			sent += take;
			notify();
		},
		finish() {
			if (sent < bytes.byteLength) {
				queue.push(bytes.subarray(sent));
				sent = bytes.byteLength;
			}
			queue.push(null);
			notify();
		},
		fail(error: Error) {
			queue.push(error);
			notify();
		},
		get sent() {
			return sent;
		}
	};
}

/** The tail input a range-supporting server would answer with. */
export function goodTail(file: FakeReel, tailBytes = 65536): Promise<ReelTail> {
	const take = Math.min(tailBytes, file.bytes.byteLength);
	return Promise.resolve({
		status: 206,
		total: file.bytes.byteLength,
		bytes: file.bytes.subarray(file.bytes.byteLength - take)
	});
}

/** The tail input from a server that ignored the Range header. */
export function ignoredTail(): Promise<ReelTail> {
	return Promise.resolve({ status: 200, total: null, bytes: null });
}

/** Flush enough microtasks for the source's internal awaits to settle. */
export async function settle(times = 10): Promise<void> {
	for (let i = 0; i < times; i++) await Promise.resolve();
}

/**
 * Register a whole fake file as a complete source, synchronously, for tests: in a session's
 * main-thread byte cache, or in a `SourceCache`. A session in worker mode does not see it. Unlike
 * `mountBytes`, it neither marks the session used nor settles its decode mode.
 */
export function mountReel(
	target: ReelSession | SourceCache,
	url: string,
	file: FakeReel | Uint8Array
): void {
	const cache = 'mount' in target ? target : target.mainThreadCache(mainThread);
	cache.mount(url, file instanceof Uint8Array ? file : file.bytes);
}

/** One request a `rangeServer` is serving, released by hand. */
export interface ServedRequest {
	/** The Range header as sent, or null for the plain body request. */
	range: string | null;
	/** The resolved span, inclusive end. */
	start: number;
	end: number;
	/** Release `n` more bytes of this span to the consumer. */
	feed(n: number): void;
	/** Release everything left and close. */
	finish(): void;
	/** True once the consumer cancelled, which is what a seek does to the body, or aborted. */
	readonly cancelled: boolean;
	readonly sent: number;
}

export interface RangeServer {
	/** Sees a Range only as `headers: { Range }` on a plain object, the way the library sends it. */
	fetchFn: typeof fetch;
	/** Every request it answered with a body, in the order it arrived. A 416 is not recorded. */
	requests: ServedRequest[];
	/** Just the Range headers, for asserting what was actually asked for. */
	readonly ranges: Array<string | null>;
	/** The request for a given Range header, most recent first. */
	find(range: string): ServedRequest | undefined;
}

/**
 * A server that honors Range, reached through `fetchFn`. Every response is held open until the
 * test releases it through `requests`; `auto: true` finishes each as it is requested. Use it to
 * test a seek: only a source that fetches for itself (`SourceCache.open`) can seek.
 */
export function rangeServer(
	file: FakeReel,
	{ auto = false }: { auto?: boolean } = {}
): RangeServer {
	const total = file.bytes.byteLength;
	const requests: ServedRequest[] = [];

	const fetchFn = async (_input: unknown, init?: RequestInit): Promise<Response> => {
		const header = (init?.headers as Record<string, string> | undefined)?.Range ?? null;
		let start = 0;
		let end = total - 1;
		let status = 200;
		const headers: Record<string, string> = {};
		if (header) {
			status = 206;
			const suffix = /^bytes=-(\d+)$/.exec(header);
			if (suffix) {
				start = Math.max(0, total - Number(suffix[1]));
			} else {
				const span = /^bytes=(\d+)-(\d*)$/.exec(header);
				if (!span) throw new Error(`rangeServer: unparseable range ${header}`);
				start = Number(span[1]);
				if (span[2] !== '') end = Math.min(Number(span[2]), total - 1);
			}
			if (start > end || start >= total) {
				return new Response(null, {
					status: 416,
					headers: { 'content-range': `bytes */${total}` }
				});
			}
			headers['content-range'] = `bytes ${start}-${end}/${total}`;
		}
		headers['content-length'] = String(end + 1 - start);

		let push!: (bytes: Uint8Array) => void;
		let close!: () => void;
		let errorBody!: (reason: unknown) => void;
		let cancelled = false;
		let sent = 0;
		const stream = new ReadableStream<Uint8Array>({
			start(controller) {
				push = (bytes) => {
					try {
						controller.enqueue(bytes);
					} catch {
						/* consumer already went away */
					}
				};
				close = () => {
					try {
						controller.close();
					} catch {
						/* already closed */
					}
				};
				errorBody = (reason) => controller.error(reason);
			},
			cancel() {
				cancelled = true;
			}
		});
		const signal = init?.signal;
		const abort = () => {
			cancelled = true;
			try {
				errorBody(signal?.reason ?? new DOMException('Aborted', 'AbortError'));
			} catch {
				/* already closed */
			}
		};
		if (signal?.aborted) abort();
		else signal?.addEventListener('abort', abort, { once: true });

		const entry: ServedRequest = {
			range: header,
			start,
			end,
			feed(n: number) {
				const take = Math.min(n, end + 1 - start - sent);
				if (take <= 0) return;
				push(file.bytes.slice(start + sent, start + sent + take));
				sent += take;
			},
			finish() {
				entry.feed(end + 1 - start - sent);
				close();
			},
			get cancelled() {
				return cancelled;
			},
			get sent() {
				return sent;
			}
		};
		requests.push(entry);
		if (auto) entry.finish();
		return new Response(stream, { status, headers });
	};

	return {
		fetchFn: fetchFn as unknown as typeof fetch,
		requests,
		get ranges() {
			return requests.map((r) => r.range);
		},
		find(range: string) {
			for (let i = requests.length - 1; i >= 0; i--) {
				if (requests[i].range === range) return requests[i];
			}
			return undefined;
		}
	};
}

export type FakeDecoderMode = 'auto' | 'hold' | 'queue';

export class FakeVideoFrame {
	closed = false;
	readonly displayWidth: number;
	readonly displayHeight: number;
	constructor(
		public timestamp: number,
		size: { width?: number; height?: number } = {}
	) {
		this.displayWidth = size.width ?? 64;
		this.displayHeight = size.height ?? 36;
	}
	/** A new frame with the same timestamp and size, as `VideoFrame.clone()` gives. */
	clone(): FakeVideoFrame {
		return new FakeVideoFrame(this.timestamp, {
			width: this.displayWidth,
			height: this.displayHeight
		});
	}
	close() {
		this.closed = true;
	}
}

export interface FedChunk {
	type: string;
	timestamp: number;
}

/**
 * A scripted `VideoDecoder`. `FakeVideoDecoder.mode` sets how `decode` answers: `'auto'` outputs
 * at once, `'hold'` holds every output until `flush()`, and `'queue'` outputs on `deliver()`,
 * with `decodeQueueSize` counting the backlog and `ondequeue` called after each output.
 */
export class FakeVideoDecoder {
	/** Every decoder constructed since the last `FakeVideoDecoder.reset()`. */
	static all: FakeVideoDecoder[] = [];
	/** What `isConfigSupported` answers. Default: every config is supported. */
	static supported: (config: { codec: string }) => boolean = () => true;
	/** Default 'auto'. */
	static mode: FakeDecoderMode = 'auto';

	state: 'unconfigured' | 'configured' | 'closed' = 'unconfigured';
	decodeQueueSize = 0;
	/** Called after each output `deliver()` makes, as a real decoder's `dequeue` event fires. */
	ondequeue: (() => void) | null = null;
	configures = 0;
	resets = 0;
	flushes = 0;
	fed: FedChunk[] = [];
	#held: number[] = [];
	#queued: number[] = [];
	#output: (frame: FakeVideoFrame) => void;
	#error: (error: Error) => void;
	#flushReject: ((error: Error) => void) | null = null;

	constructor(init: { output: (f: FakeVideoFrame) => void; error: (e: Error) => void }) {
		this.#output = init.output;
		this.#error = init.error;
		FakeVideoDecoder.all.push(this);
	}

	static async isConfigSupported(config: { codec: string }) {
		return { supported: FakeVideoDecoder.supported(config), config };
	}

	/** Empty `all` and restore the default `mode` and `supported`. */
	static reset(): void {
		FakeVideoDecoder.all = [];
		FakeVideoDecoder.mode = 'auto';
		FakeVideoDecoder.supported = () => true;
	}

	/** The most recently constructed decoder. */
	static get last(): FakeVideoDecoder {
		return FakeVideoDecoder.all[FakeVideoDecoder.all.length - 1];
	}

	configure() {
		if (this.state === 'closed') throw new DOMException('closed', 'InvalidStateError');
		this.state = 'configured';
		this.configures++;
	}

	decode(chunk: { type: string; timestamp: number }) {
		if (this.state !== 'configured') {
			throw new DOMException('decode on unconfigured decoder', 'InvalidStateError');
		}
		this.fed.push({ type: chunk.type, timestamp: chunk.timestamp });
		const mode = FakeVideoDecoder.mode;
		if (mode === 'auto') {
			this.#output(new FakeVideoFrame(chunk.timestamp));
		} else if (mode === 'hold') {
			this.#held.push(chunk.timestamp);
		} else {
			this.#queued.push(chunk.timestamp);
			this.decodeQueueSize++;
		}
	}

	/** In `'queue'` mode: emit the next `n` outputs in feed order. Default: all of them. */
	deliver(n = Infinity) {
		while (n-- > 0 && this.#queued.length) {
			const timestamp = this.#queued.shift()!;
			this.decodeQueueSize--;
			this.#output(new FakeVideoFrame(timestamp));
			this.ondequeue?.();
		}
	}

	fail(error: Error) {
		this.#error(error);
	}

	reset() {
		this.state = 'unconfigured';
		this.resets++;
		this.#queued = [];
		this.#held = [];
		this.decodeQueueSize = 0;
		this.#flushReject?.(new DOMException('reset', 'AbortError'));
		this.#flushReject = null;
	}

	flush(): Promise<void> {
		this.flushes++;
		for (const timestamp of this.#held.splice(0)) {
			this.#output(new FakeVideoFrame(timestamp));
		}
		this.deliver();
		return new Promise((resolve, reject) => {
			this.#flushReject = reject;
			queueMicrotask(() => {
				this.#flushReject = null;
				resolve();
			});
		});
	}

	close() {
		this.state = 'closed';
	}
}

export class FakeEncodedVideoChunk {
	type: string;
	timestamp: number;
	data: Uint8Array;
	constructor(init: { type: string; timestamp: number; data: Uint8Array }) {
		this.type = init.type;
		this.timestamp = init.timestamp;
		this.data = init.data;
	}
}

/**
 * Put the fakes on `globalThis` (`VideoDecoder`, `EncodedVideoChunk`) and
 * reset their scripts. Returns a restore function for `afterEach`.
 */
export function installFakeWebCodecs(): () => void {
	const g = globalThis as Record<string, unknown>;
	const realDecoder = g.VideoDecoder;
	const realChunk = g.EncodedVideoChunk;
	g.VideoDecoder = FakeVideoDecoder;
	g.EncodedVideoChunk = FakeEncodedVideoChunk;
	FakeVideoDecoder.reset();
	return () => {
		g.VideoDecoder = realDecoder;
		g.EncodedVideoChunk = realChunk;
	};
}
