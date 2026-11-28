import { onReducedMotionChange, prefersReducedMotion } from './a11y';
import { REEL_TAIL_BYTES, type ReelHeader } from './container';
import type { BackwardSeek, DecoderOptions, DecoderState, ReelDiagnostics } from './decoder';
import { ReelHandle, type Reel, type ReelOptions } from './handle';
import { takeHandoff } from './handoff';
import { withTimeout } from './internal/timeout';
import { consoleLogger, fail, fromWire, log, ReelError, type ReelLogger } from './log';
import type { FetchInit, FromWorker, ToWorker } from './protocol';
import { cacheApiStore, type ReelStore } from './persist';
import type { SourceCache } from './source';

/** @internal The main-thread decode path, loaded on first need. */
export type MainThread = typeof import('./main-thread');

let mainThread: Promise<MainThread> | null = null;
const loadMainThread = (): Promise<MainThread> => (mainThread ??= import('./main-thread'));

export type DecodeMode = 'undecided' | 'worker' | 'main';

const isAndroid = () => typeof navigator !== 'undefined' && /android/i.test(navigator.userAgent);

export interface SessionOptions {
	/**
	 * `'auto'` (default): worker where `Worker` and `VideoDecoder` exist and the hello handshake
	 * succeeds, else main. `'worker'`: no fallback when the worker cannot start, so reels and
	 * prefetches reject with `WorkerLostError`; a worker that dies later still fails over to the
	 * main thread. `'main'`: never spawn.
	 */
	mode?: 'auto' | 'worker' | 'main';
	/**
	 * How to obtain the worker: a factory (recommended, since your bundler owns the URL), a URL,
	 * or a URL string. Default `new URL('./worker.js', import.meta.url)`, next to the library's own
	 * bundle. Where that does not load, the handshake fails and the session falls back to main.
	 * Workers must be same-origin (or `blob:`).
	 */
	worker?: (() => Worker) | URL | string;
	/**
	 * Milliseconds to wait for the worker's hello before falling back. A script that fails to
	 * load falls back at once. Default 3000.
	 */
	helloTimeoutMs?: number;
	/**
	 * Where the session's warnings go, the decode worker's included. null silences them. Default:
	 * console warn/error.
	 */
	logger?: ReelLogger | null;
	/** Default `'prefer-hardware'`, or `'prefer-software'` on Android. */
	hardwareAcceleration?: HardwareAcceleration;
	/** Default `'resync'`. See `BackwardSeek`. */
	backwardSeek?: BackwardSeek;
	/** Default 0: none. See `ReelOptions.keepFrames`. */
	keepFrames?: number;
	/**
	 * The `fetch` reels are downloaded with on the main thread. The worker ignores it. The request
	 * for a reel's header carries `cache: 'no-store'`, which a replacement must pass on.
	 */
	fetch?: typeof fetch;
	/** Request options honored in both modes: `credentials` and extra `headers`. */
	fetchInit?: FetchInit | null;
	/**
	 * `'auto'` (default): `open()` and `prefetch()` adopt a parked handoff whose URL matches
	 * exactly. `'manual'`: only `adoptHandoff()` does.
	 */
	handoffs?: 'auto' | 'manual';
	/**
	 * Suffix length of the header range request, in bytes. A handoff's tail request must use the
	 * same length. Default `REEL_TAIL_BYTES`.
	 */
	tailBytes?: number;
	/**
	 * How many reels' headers to keep in memory by URL after `evict()`, so a reel opened again in
	 * the same session doesn't ask the network for its tail: that request carries
	 * `cache: 'no-store'`, so without `persist` every open fetches it. The header and trailer
	 * alone are kept, usually a few KB. Only for URLs whose bytes never change (a `?v=` content
	 * hash). Default 0: none.
	 */
	keepTails?: number;
	/**
	 * The fetch priority of `prefetch()`'s requests: `'low'` keeps a reel being fetched ahead from
	 * competing with what's on screen. A reel opened while its prefetch is still running goes on at
	 * that priority. Default: the browser's.
	 */
	prefetchPriority?: 'high' | 'low' | 'auto';
	/**
	 * Keep complete reels across visits. Default true: the Cache API under `'scrubreel'`, where the
	 * browser offers it. The store is read before a URL's first fetch, and again once `evict()` or
	 * a lost worker has dropped the session's copy, and each completed download is written to it.
	 * Entries are never revalidated, so the bytes behind a URL must never change: the manifest's
	 * `?v=` content hash sees to that. `false` keeps nothing; `{ name }` names the cache and
	 * `{ store }` supplies a store.
	 */
	persist?: boolean | { name?: string; store?: ReelStore };
}

/**
 * The decode worker is unavailable or gone: a `ReelError` whose code is `E34` and whose one value
 * is the reason. Under `mode: 'worker'`, reels and prefetches reject with it when the worker
 * cannot start; under `'auto'` they fall back to the main thread instead. A prefetch pending in
 * the worker at `dispose()` rejects with it too.
 */
export class WorkerLostError extends ReelError {
	constructor(reason: string) {
		super('E34', [reason]);
		this.name = 'WorkerLostError';
	}
}

/** @internal The decoder surface a handle drives: a `ReelDecoder` or its worker remote. */
export interface ReelBackend {
	readonly mode: 'main' | 'worker';
	readonly ready: Promise<void>;
	readonly header: ReelHeader | null;
	readonly frameCount: number;
	readonly shownFrame: number | null;
	readonly requestedFrame: number | null;
	readonly state: DecoderState;
	readonly diagnostics: ReelDiagnostics;
	setFrame(index: number): void;
	setBackwardSeek(mode: BackwardSeek): void;
	invalidate(): void;
	inspect(): Promise<ReelDiagnostics>;
	on(event: 'shown', fn: (index: number) => void): () => void;
	on(event: 'state', fn: (state: DecoderState, error?: Error) => void): () => void;
	dispose(options?: { evictCache?: boolean }): void;
}

interface WorkerHandle {
	worker: Worker;
	remotes: Map<number, RemoteReel>;
	prefetches: Map<
		number,
		{
			resolve: () => void;
			reject: (error: Error) => void;
			onProgress?: (loaded: number, total: number) => void;
		}
	>;
	reads: Map<number, (buffer: ArrayBuffer | null) => void>;
	cached: Set<string>;
}

interface Resolved {
	mode: 'auto' | 'worker' | 'main';
	worker: (() => Worker) | URL | string | undefined;
	helloTimeoutMs: number;
	hardwareAcceleration: HardwareAcceleration;
	backwardSeek: BackwardSeek;
	keepFrames: number;
	fetch: typeof fetch | undefined;
	fetchInit: FetchInit | null;
	handoffs: 'auto' | 'manual';
	tailBytes: number;
	keepTails: number;
	prefetchPriority: 'high' | 'low' | 'auto' | undefined;
}

type SessionEvent = 'worker-lost' | 'mode';

/**
 * One decode worker and one byte cache, shared by every reel opened through it. The root
 * functions (`openReel`, `prefetchReel`, ...) drive a default session; `createSession()` makes an
 * independent one. By default it decodes in a worker where `Worker` and `VideoDecoder` exist. If
 * the worker dies, the session decodes on the main thread for the rest of its life, and its open
 * reels re-bind by themselves. A worker that fails to start does the same, except under
 * `mode: 'worker'`.
 */
export class ReelSession {
	readonly logger: ReelLogger | null;
	/** @internal */
	readonly defaults: {
		hardwareAcceleration: HardwareAcceleration;
		backwardSeek: BackwardSeek;
		keepFrames: number;
	};

	#options: Resolved;
	#cache: SourceCache | null = null;
	#handle: WorkerHandle | null = null;
	#modePromise: Promise<WorkerHandle | null> | null = null;
	#mode: DecodeMode = 'undecided';
	#nextInstance = 1;
	#nextRequest = 1;
	#listeners: Record<SessionEvent, Set<(...args: never[]) => void>> = {
		'worker-lost': new Set(),
		mode: new Set()
	};
	#reels = new Set<ReelHandle>();
	#mounting = new Set<Promise<void>>();
	#store: ReelStore | null;
	#restoring = new Map<string, Promise<void>>();
	#adopting = new Map<string, Promise<boolean>>();
	#persisted = new Set<string>();
	#used = false;
	#disposed = false;
	#stopMotion: () => void;

	constructor(options: SessionOptions = {}) {
		this.logger = options.logger === undefined ? consoleLogger : options.logger;
		this.#options = {
			mode: options.mode ?? 'auto',
			worker: options.worker,
			helloTimeoutMs: options.helloTimeoutMs ?? 3000,
			hardwareAcceleration:
				options.hardwareAcceleration ?? (isAndroid() ? 'prefer-software' : 'prefer-hardware'),
			backwardSeek: options.backwardSeek ?? 'resync',
			keepFrames: options.keepFrames ?? 0,
			fetch: options.fetch,
			fetchInit: options.fetchInit ?? null,
			handoffs: options.handoffs ?? 'auto',
			tailBytes: options.tailBytes ?? REEL_TAIL_BYTES,
			keepTails: options.keepTails ?? 0,
			prefetchPriority: options.prefetchPriority
		};
		this.defaults = {
			hardwareAcceleration: this.#options.hardwareAcceleration,
			backwardSeek: this.#options.backwardSeek,
			keepFrames: this.#options.keepFrames
		};
		const persist = options.persist ?? true;
		this.#store = !persist
			? null
			: persist === true
				? cacheApiStore()
				: (persist.store ?? cacheApiStore(persist.name));
		this.#stopMotion = onReducedMotionChange((on) =>
			this.#handle?.worker.postMessage({ t: 'hold', on } as ToWorker)
		);
	}

	/**
	 * Which decode mode the session settled on. `'undecided'` until the first use, or `warm()`,
	 * has settled it.
	 */
	get mode(): DecodeMode {
		return this.#mode;
	}

	/** True once anything has been opened, prefetched, mounted, warmed or adopted. */
	get used(): boolean {
		return this.#used;
	}

	/** @internal The main-thread byte cache, or null until main-thread decoding first needs it. */
	get cache(): SourceCache | null {
		return this.#cache;
	}

	/** @internal For `@webflow/scrubreel/testing`: the main-thread cache, built from a module in hand. */
	mainThreadCache(main: MainThread): SourceCache {
		mainThread ??= Promise.resolve(main);
		return this.#cacheFrom(main);
	}

	/** Start the worker handshake now, during your manifest fetch, instead of on the first open. */
	warm(): Promise<'worker' | 'main'> {
		return this.#ensureWorker().then(
			(h) => (h ? 'worker' : 'main'),
			() => 'main'
		);
	}

	/**
	 * Open the reel at `url`. Returns its handle at once: the decoder comes up behind it, and
	 * requests made meanwhile are parked. Throws once the session is disposed.
	 */
	open(url: string, options: ReelOptions): Reel {
		this.#assertLive();
		this.#used = true;
		const handle = new ReelHandle(this, url, options);
		this.#reels.add(handle);
		return handle;
	}

	/** @internal */
	forget(handle: ReelHandle): void {
		this.#reels.delete(handle);
	}

	/** @internal The decoder for a handle: worker-backed when available. */
	async createBackend(
		url: string,
		options: DecoderOptions,
		{ forceMain = false }: { forceMain?: boolean } = {}
	): Promise<ReelBackend> {
		await this.#restore(url);
		if (this.#mounting.size) await Promise.all([...this.#mounting]);
		await this.#adoptParked(url);
		const h = forceMain ? null : await this.#ensureWorker();
		if (!h) {
			const local = await this.#mainCache();
			if (!local) throw fail('E4');
			const decoder = new local.main.ReelDecoder(url, options, {
				cache: local.cache,
				logger: this.logger,
				hold: prefersReducedMotion
			});
			this.#persistWhenComplete(url);
			return decoder;
		}
		return new RemoteReel(this, h, this.#nextInstance++, url, options);
	}

	/**
	 * Download a reel's bytes ahead of opening it. Resolves once the whole file is resident and
	 * rejects when the download fails. `onProgress` reports as `ReelOptions.onProgress` does.
	 * `signal` aborts the download when this call started it; in worker mode a signal aborted
	 * before the request has reached the worker is ignored. If the worker is lost mid-flight, the
	 * download retries on the main thread.
	 */
	async prefetch(
		url: string,
		{
			onProgress,
			signal
		}: { onProgress?: (loaded: number, total: number) => void; signal?: AbortSignal } = {}
	): Promise<void> {
		this.#assertLive();
		this.#used = true;
		await this.#restore(url);
		if (this.#mounting.size) await Promise.all([...this.#mounting]);
		await this.#adoptParked(url);
		const priority = this.#options.prefetchPriority;
		const h = await this.#ensureWorker();
		if (!h) {
			const local = await this.#mainCache();
			if (!local) throw fail('E4');
			const done = local.cache.open(url, { onProgress, signal, priority }).complete;
			this.#persistWhenComplete(url);
			return done;
		}
		try {
			await new Promise<void>((resolve, reject) => {
				const req = this.#nextRequest++;
				h.prefetches.set(req, { resolve, reject, onProgress });
				h.worker.postMessage({
					t: 'prefetch',
					req,
					url,
					wantProgress: !!onProgress,
					priority
				} as ToWorker);
				signal?.addEventListener(
					'abort',
					() => {
						if (this.#handle === h) h.worker.postMessage({ t: 'abort-prefetch', req } as ToWorker);
					},
					{ once: true }
				);
			});
		} catch (error) {
			if (!(error instanceof WorkerLostError) || this.#disposed) throw error;
			await this.#restore(url);
			const local = await this.#mainCache();
			if (!local) throw error;
			const done = local.cache.open(url, { onProgress, signal, priority }).complete;
			this.#persistWhenComplete(url);
			return done;
		}
	}

	/**
	 * True when a file's bytes are fully resident in the live cache. In worker mode it is what the
	 * worker last reported, which a reel's `dispose({ evictCache: true })` does not update.
	 */
	isCached(url: string): boolean {
		return this.#handle ? this.#handle.cached.has(url) : !!this.#cache?.isComplete(url);
	}

	/**
	 * Register a whole file already in hand as the complete bytes of `url`, so opening or
	 * prefetching that URL never touches the network. The session takes the bytes over, and an
	 * `ArrayBuffer` is transferred to the worker in worker mode: do not reuse them. Resolves once
	 * the bytes are registered. `open` and `prefetch` of that URL wait for it, even when called
	 * first in the same tick. A URL the session already holds, even part-downloaded, keeps what it
	 * has, and the bytes given are dropped. In a worker-mode session a `forceMain` reel does not
	 * see them: it reads the main-thread cache.
	 */
	mountBytes(url: string, bytes: ArrayBuffer | Uint8Array): Promise<void> {
		this.#assertLive();
		this.#used = true;
		const pending = (async () => {
			const h = await this.#ensureWorker().catch(() => null);
			if (this.#disposed) return;
			if (h) {
				const buffer =
					bytes instanceof Uint8Array
						? (bytes.buffer.slice(
								bytes.byteOffset,
								bytes.byteOffset + bytes.byteLength
							) as ArrayBuffer)
						: bytes;
				h.worker.postMessage({ t: 'mount', url, buffer } as ToWorker, [buffer]);
				h.cached.add(url);
			} else {
				const local = await this.#mainCache();
				local?.cache.mount(url, bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes));
			}
		})();
		this.#mounting.add(pending);
		void pending.finally(() => this.#mounting.delete(pending));
		return pending;
	}

	/**
	 * Drop a file's bytes from the live cache. A download the session started for it is stopped,
	 * unless an open reel is still reading it, and a `prefetch` still pending for it rejects. The
	 * persistent store keeps its copy, and the next `open` or `prefetch` of the URL reads it there.
	 */
	evict(url: string): void {
		this.#restoring.delete(url);
		this.#cache?.evict(url);
		this.#handle?.cached.delete(url);
		this.#handle?.worker.postMessage({ t: 'evict', url } as ToWorker);
	}

	/**
	 * Adopt a handoff as the download of `expectedUrl`, and answer true. A handoff whose `url` is
	 * not `expectedUrl` is cancelled and answers false; a value that is not a handoff answers false
	 * too. Call it before the same URL is opened or prefetched: an `open` or `prefetch` of that URL
	 * made while it runs waits for it. Automatic with `handoffs: 'auto'`.
	 */
	async adoptHandoff(raw: unknown, expectedUrl: string): Promise<boolean> {
		this.#assertLive();
		this.#used = true;
		return this.#adopt(raw, expectedUrl, false);
	}

	/** The persistent store in use, or null. */
	get store(): ReelStore | null {
		return this.#store;
	}

	/** Drop every persisted reel. Does nothing when the store has no `clear`. */
	async clearPersisted(): Promise<void> {
		await this.#store?.clear?.();
	}

	/**
	 * `'worker-lost'` fires with the reason when the worker dies: open reels re-bind to the main
	 * thread by themselves, and their bytes download again. `'mode'` fires once the decode mode is
	 * settled, and again if the worker is then lost. Returns an unsubscribe.
	 */
	on(event: 'worker-lost', fn: (reason: string) => void): () => void;
	on(event: 'mode', fn: (mode: 'worker' | 'main') => void): () => void;
	on(event: SessionEvent, fn: (...args: never[]) => void): () => void {
		this.#listeners[event].add(fn);
		return () => this.#listeners[event].delete(fn);
	}

	/**
	 * Terminate the worker, dispose every open reel, drop the cache. The persistent store stays.
	 * Idempotent. A disposed session cannot be used again: `open`, `prefetch`, `mountBytes` and
	 * `adoptHandoff` then fail.
	 */
	dispose(): void {
		if (this.#disposed) return;
		this.#disposed = true;
		this.#stopMotion();
		for (const reel of [...this.#reels]) reel.dispose();
		this.#reels.clear();
		const h = this.#handle;
		this.#handle = null;
		this.#modePromise = null;
		if (h) {
			h.worker.terminate();
			h.remotes.clear();
			for (const pending of h.prefetches.values()) {
				pending.reject(new WorkerLostError('E4'));
			}
			h.prefetches.clear();
		}
		this.#cache?.clear();
	}

	#assertLive(): void {
		if (this.#disposed) throw fail('E4');
	}

	#cacheFrom(main: MainThread): SourceCache {
		return (this.#cache ??= new main.SourceCache({
			fetch: this.#options.fetch,
			fetchInit: this.#options.fetchInit,
			tailBytes: this.#options.tailBytes,
			keepTails: this.#options.keepTails,
			logger: this.logger
		}));
	}

	async #mainCache(): Promise<{ main: MainThread; cache: SourceCache } | null> {
		const main = await loadMainThread();
		return this.#disposed ? null : { main, cache: this.#cacheFrom(main) };
	}

	#restore(url: string): Promise<void> {
		const store = this.#store;
		if (!store) return Promise.resolve();
		let pending = this.#restoring.get(url);
		if (!pending) {
			pending = this.#readStore(store, url);
			this.#restoring.set(url, pending);
		}
		return pending;
	}

	async #readStore(store: ReelStore, url: string): Promise<void> {
		if (this.isCached(url)) return;
		const bytes = await store.get(url).catch(() => null);
		if (!bytes || this.#disposed) return;
		this.#persisted.add(url);
		await this.mountBytes(url, bytes);
	}

	#persistWhenComplete(url: string): void {
		const store = this.#store;
		if (!store || this.#persisted.has(url)) return;
		const source = this.#cache?.get(url);
		if (!source) return;
		this.#persisted.add(url);
		source.complete
			.then(() => source.header)
			.then(({ buffer }) => (this.#disposed ? undefined : store.put(url, new Uint8Array(buffer))))
			.catch(() => this.#persisted.delete(url));
	}

	#persistFromWorker(h: WorkerHandle, url: string): void {
		const store = this.#store;
		if (!store || this.#persisted.has(url)) return;
		this.#persisted.add(url);
		const req = this.#nextRequest++;
		h.reads.set(req, (buffer) => {
			if (!buffer || this.#disposed) {
				this.#persisted.delete(url);
				return;
			}
			void store.put(url, new Uint8Array(buffer)).catch(() => this.#persisted.delete(url));
		});
		h.worker.postMessage({ t: 'read', req, url } as ToWorker);
	}

	async #adoptParked(url: string): Promise<void> {
		let pending = this.#adopting.get(url);
		if (!pending && this.#options.handoffs === 'auto') {
			const raw = takeHandoff(url);
			if (raw !== undefined) pending = this.#adopt(raw, url, true);
		}
		await pending?.catch(() => false);
	}

	#adopt(raw: unknown, url: string, parked: boolean): Promise<boolean> {
		const pending = (async () => {
			const { adopt } = await import('./adopt');
			return adopt(raw, url, parked, {
				logger: this.logger,
				tailBytes: this.#options.tailBytes,
				isCached: (cached) => this.isCached(cached),
				worker: async () => {
					const h = await this.#ensureWorker().catch(() => null);
					return h && ((msg, transfer) => h.worker.postMessage(msg, transfer ?? []));
				},
				mainCache: () => this.#mainCache()
			});
		})();
		this.#adopting.set(url, pending);
		const settled = () => {
			if (this.#adopting.get(url) === pending) this.#adopting.delete(url);
		};
		void pending.then(settled, settled);
		return pending;
	}

	#emit(event: SessionEvent, ...args: unknown[]): void {
		for (const fn of [...this.#listeners[event]]) (fn as (...a: unknown[]) => void)(...args);
	}

	#settle(mode: 'worker' | 'main'): void {
		if (this.#mode === mode) return;
		this.#mode = mode;
		this.#emit('mode', mode);
	}

	#spawn(): Worker {
		const w = this.#options.worker;
		if (typeof w === 'function') return w();
		const url = w ?? new URL('./worker.js', import.meta.url);
		return new Worker(url, { type: 'module', name: 'scrubreel' });
	}

	#ensureWorker(): Promise<WorkerHandle | null> {
		if (this.#modePromise) return this.#modePromise;
		this.#used = true;
		this.#modePromise = (async () => {
			const strict = this.#options.mode === 'worker';
			const unavailable = (reason: string): null => {
				log(this.logger, 'warn', 'W1', reason);
				if (strict) throw new WorkerLostError(reason);
				this.#settle('main');
				return null;
			};
			if (this.#options.mode === 'main') {
				this.#settle('main');
				return null;
			}
			if (typeof Worker === 'undefined' || typeof VideoDecoder === 'undefined') {
				return unavailable('R10');
			}
			let worker: Worker;
			try {
				worker = this.#spawn();
			} catch (error) {
				return unavailable(error instanceof Error ? error.message : String(error));
			}
			const h: WorkerHandle = {
				worker,
				remotes: new Map(),
				prefetches: new Map(),
				reads: new Map(),
				cached: new Set()
			};
			let sayHello!: (webcodecs: boolean) => void;
			const hello = new Promise<boolean>((resolve) => {
				sayHello = resolve;
			});
			worker.onmessage = (event: MessageEvent<FromWorker>) => {
				const msg = event.data;
				if (msg.t === 'hello') sayHello(msg.webcodecs);
				else this.#dispatch(h, msg);
			};
			worker.onerror = (event) => {
				if (this.#handle === h) this.#workerFailed(event.message || 'R12');
				else sayHello(false);
			};
			worker.onmessageerror = () => this.#workerFailed('R13');
			worker.postMessage({
				t: 'init',
				fetchInit: this.#options.fetchInit,
				tailBytes: this.#options.tailBytes,
				keepTails: this.#options.keepTails
			} as ToWorker);

			const webcodecs = await withTimeout(hello, this.#options.helloTimeoutMs, false);
			if (!webcodecs) {
				worker.terminate();
				return unavailable('R11');
			}
			this.#handle = h;
			worker.postMessage({ t: 'hold', on: prefersReducedMotion() } as ToWorker);
			this.#settle('worker');
			return h;
		})();
		return this.#modePromise;
	}

	#dispatch(h: WorkerHandle, msg: FromWorker): void {
		switch (msg.t) {
			case 'frame': {
				const remote = h.remotes.get(msg.id);
				if (remote) remote.receive(msg);
				else msg.frame.close();
				break;
			}
			case 'ready':
			case 'ready-error':
			case 'state':
			case 'diag':
				h.remotes.get(msg.id)?.receive(msg);
				break;
			case 'progress':
				if (msg.id !== undefined) h.remotes.get(msg.id)?.receive(msg);
				else if (msg.req !== undefined)
					h.prefetches.get(msg.req)?.onProgress?.(msg.loaded, msg.total);
				break;
			case 'prefetch-done':
				h.prefetches.get(msg.req)?.resolve();
				h.prefetches.delete(msg.req);
				break;
			case 'prefetch-error':
				h.prefetches.get(msg.req)?.reject(fromWire(msg));
				h.prefetches.delete(msg.req);
				break;
			case 'cached':
				h.cached.add(msg.url);
				this.#persistFromWorker(h, msg.url);
				break;
			case 'bytes':
				h.reads.get(msg.req)?.(msg.buffer);
				h.reads.delete(msg.req);
				break;
			case 'log':
				log(this.logger, msg.level, msg.code, ...msg.values);
				break;
		}
	}

	#workerFailed(reason: string): void {
		const h = this.#handle;
		if (!h) return;
		log(this.logger, 'warn', 'W2', reason);
		this.#handle = null;
		this.#modePromise = Promise.resolve(null);
		this.#restoring.clear();
		this.#settle('main');
		for (const remote of h.remotes.values()) remote.workerDied(reason);
		h.remotes.clear();
		for (const pending of h.prefetches.values()) {
			pending.reject(new WorkerLostError(reason));
		}
		h.prefetches.clear();
		for (const read of h.reads.values()) read(null);
		h.reads.clear();
		h.worker.terminate();
		this.#emit('worker-lost', reason);
		for (const reel of [...this.#reels]) reel.workerLost();
	}

	/** @internal True while `h` is the live worker: a remote posts nothing to a dead one. */
	owns(h: WorkerHandle): boolean {
		return this.#handle === h;
	}
}

class RemoteReel implements ReelBackend {
	readonly mode = 'worker' as const;
	readonly ready: Promise<void>;
	header: ReelHeader | null = null;

	#session: ReelSession;
	#handle: WorkerHandle;
	#id: number;
	#options: DecoderOptions;
	#state: DecoderState = 'opening';
	#displayed: number | null = null;
	#requested: number | null = null;
	#lastRequested: number | null = null;
	#disposed = false;
	#resolveReady!: () => void;
	#rejectReady!: (error: Error) => void;
	#readySettled = false;
	#inspecting: Array<(d: ReelDiagnostics) => void> = [];
	#shownListeners = new Set<(index: number) => void>();
	#stateListeners = new Set<(state: DecoderState, error?: Error) => void>();
	#diag: ReelDiagnostics = {
		mode: 'worker',
		state: 'opening',
		displayed: null,
		requested: null,
		pending: null,
		deferred: null,
		decodableThrough: -1,
		islandFrom: -1,
		islandThrough: -1,
		loadedBytes: 0,
		totalBytes: null,
		fed: null,
		decoder: null,
		queue: null,
		reopens: 0,
		backwardSeek: 'resync',
		keepFrames: 0,
		kept: 0,
		stats: { configures: 0, decodes: 0, dropped: 0, displayed: 0, reused: 0 }
	};

	constructor(
		session: ReelSession,
		h: WorkerHandle,
		id: number,
		url: string,
		options: DecoderOptions
	) {
		this.#session = session;
		this.#handle = h;
		this.#id = id;
		this.#options = options;
		this.#diag.backwardSeek = options.backwardSeek ?? 'resync';
		this.#diag.keepFrames = options.keepFrames ?? 0;
		this.ready = new Promise<void>((resolve, reject) => {
			this.#resolveReady = resolve;
			this.#rejectReady = reject;
		});
		this.ready.catch(() => {});
		h.remotes.set(id, this);
		h.worker.postMessage({
			t: 'create',
			id,
			url,
			hardwareAcceleration: options.hardwareAcceleration,
			backwardSeek: options.backwardSeek,
			keepFrames: options.keepFrames,
			wantProgress: !!options.onProgress
		} as ToWorker);
	}

	receive(msg: FromWorker): void {
		switch (msg.t) {
			case 'ready':
				this.header = msg.header;
				this.#setState('ready');
				this.#settleReady();
				break;
			case 'ready-error': {
				const error = fromWire(msg);
				this.#setState('failed', error);
				this.#settleReady(error);
				this.#handle.remotes.delete(this.#id);
				break;
			}
			case 'state':
				if (msg.state === 'failed')
					this.#setState(
						'failed',
						msg.message
							? fromWire({ message: msg.message, code: msg.code, values: msg.values })
							: fail('E8')
					);
				break;
			case 'frame': {
				const frame = msg.frame;
				if (this.#disposed) {
					frame.close();
					return;
				}
				try {
					this.#options.process(frame, msg.index);
					this.#displayed = msg.index;
					this.#diag.displayed = msg.index;
					this.#diag.stats = msg.stats;
				} finally {
					frame.close();
				}
				for (const fn of [...this.#shownListeners]) fn(msg.index);
				break;
			}
			case 'progress':
				this.#options.onProgress?.(msg.loaded, msg.total);
				break;
			case 'diag':
				this.#diag = { ...msg.diagnostics, mode: 'worker' };
				for (const resolve of this.#inspecting.splice(0)) resolve(this.diagnostics);
				break;
		}
	}

	workerDied(reason: string): void {
		this.#settleReady(new WorkerLostError(reason));
	}

	#settleReady(error?: Error): void {
		if (this.#readySettled) return;
		this.#readySettled = true;
		if (error) this.#rejectReady(error);
		else this.#resolveReady();
	}

	#setState(state: DecoderState, error?: Error): void {
		if (this.#state === state) return;
		this.#state = state;
		this.#diag.state = state;
		for (const fn of [...this.#stateListeners]) fn(state, error);
	}

	setFrame(index: number): void {
		if (this.#disposed) return;
		const total = this.header?.totalFrames ?? 0;
		const target = Math.round(index);
		const clamped = total > 0 ? Math.min(Math.max(0, target), total - 1) : Math.max(0, target);
		this.#requested = clamped;
		if (clamped === this.#lastRequested) return;
		this.#lastRequested = clamped;
		this.#post({ t: 'set-frame', id: this.#id, index: clamped });
	}

	setBackwardSeek(mode: BackwardSeek): void {
		if (this.#disposed) return;
		this.#diag.backwardSeek = mode;
		this.#post({ t: 'set-backward', id: this.#id, mode });
	}

	invalidate(): void {
		if (this.#disposed) return;
		this.#displayed = null;
		this.#lastRequested = null;
		this.#post({ t: 'invalidate', id: this.#id });
	}

	inspect(): Promise<ReelDiagnostics> {
		if (this.#disposed || !this.#session.owns(this.#handle)) {
			return Promise.resolve(this.diagnostics);
		}
		return new Promise((resolve) => {
			this.#inspecting.push(resolve);
			this.#post({ t: 'diag', id: this.#id });
		});
	}

	on(event: 'shown', fn: (index: number) => void): () => void;
	on(event: 'state', fn: (state: DecoderState, error?: Error) => void): () => void;
	on(event: 'shown' | 'state', fn: (...args: never[]) => void): () => void {
		const set = (event === 'shown' ? this.#shownListeners : this.#stateListeners) as Set<
			(...args: never[]) => void
		>;
		set.add(fn);
		return () => set.delete(fn);
	}

	dispose({ evictCache = false }: { evictCache?: boolean } = {}): void {
		if (this.#disposed) return;
		this.#disposed = true;
		this.#handle.remotes.delete(this.#id);
		this.#post({ t: 'dispose', id: this.#id, evictCache });
		this.#setState('disposed');
		this.#shownListeners.clear();
		this.#stateListeners.clear();
		for (const resolve of this.#inspecting.splice(0)) resolve(this.diagnostics);
	}

	#post(msg: ToWorker): void {
		if (this.#session.owns(this.#handle)) this.#handle.worker.postMessage(msg);
	}

	get state(): DecoderState {
		return this.#state;
	}

	get frameCount(): number {
		return this.header?.totalFrames ?? 0;
	}

	get shownFrame(): number | null {
		return this.#displayed;
	}

	get requestedFrame(): number | null {
		return this.#requested;
	}

	get diagnostics(): ReelDiagnostics {
		return { ...this.#diag, requested: this.#requested, stats: { ...this.#diag.stats } };
	}
}
