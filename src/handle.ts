import type { ReelHeader } from './container';
import type { BackwardSeek, DecoderOptions, ReelDiagnostics } from './decoder';
import { fail, log } from './log';
import type { ReelBackend, ReelSession } from './session';
import { WorkerLostError } from './session';

export interface ReelOptions {
	/**
	 * The frame consumer. Called once per delivered frame with the frame that
	 * answers the LATEST request, or, where the decoder answers late, an earlier
	 * request's frame as it lands: in the order they were asked for, never one
	 * asked for before the frame last delivered. Intermediate frames of a GOP
	 * walk are decoded but never delivered.
	 *
	 * CONTRACT: consume synchronously, never retain. The frame is closed the
	 * instant this returns, even if it throws. Draw it (`drawImage`), upload it
	 * (`texImage2D`, or three's `VideoFrameTexture.setFrame` followed by
	 * `renderer.initTexture(texture)`) or copy it before returning.
	 * Do not `await`, do not `createImageBitmap(frame)` and read the result
	 * later, do not stash the frame: a VideoFrame pins a decoder output buffer,
	 * hardware decoders have a handful, and holding two or three stalls decoding
	 * outright with no error.
	 *
	 * Runs on the main thread in both modes, from a decoder callback or a
	 * message event, not from your animation frame.
	 *
	 * `header` is the reel's own, so a sink learns the frames' layout (a
	 * stacked alpha reel's `alpha`) from the reel rather than from you.
	 */
	onFrame: (frame: VideoFrame, index: number, header: ReelHeader) => void;
	/**
	 * Bytes toward the reel being usable, the gate a loading meter should wait on: whole-file
	 * bytes until the header is known, then bytes toward frame 0 being decodable. On hosts without
	 * Range support it is whole-file bytes until the file has landed, and the last call then gives
	 * the bytes of frame 0 as both numbers. `total` is 0 while the size is unknown.
	 */
	onProgress?: (loaded: number, total: number) => void;
	/** Aborts the download this open starts. Main-thread decode only: ignored in worker mode. */
	signal?: AbortSignal;
	/** Default: the session's `hardwareAcceleration`. */
	hardwareAcceleration?: HardwareAcceleration;
	/** Default: the session's `backwardSeek`. See `BackwardSeek`. */
	backwardSeek?: BackwardSeek;
	/**
	 * How many decoded frames to keep, so that a step back onto one shows it with no decode. A
	 * backward request decodes from the keyframe before it, and the last `keepFrames` frames of that
	 * walk are kept, the target included. The copies nearest the latest request stay. Each one costs
	 * width × height × 4 bytes of memory, about 8 MB at 1920×1080: keep it at the GOP or less, and
	 * small on phones. Default: the session's `keepFrames`, 0 unless set, which keeps none.
	 */
	keepFrames?: number;
	/** The frame the reel first shows, 0..1. Same as `setProgress()` right after opening. */
	initialProgress?: number;
	/**
	 * Decode on the main thread whatever the session's mode. In a worker-mode session it reads the
	 * main-thread byte cache, so a file the session prefetched, mounted or adopted is fetched again.
	 */
	forceMain?: boolean;
}

export type ReelState = 'opening' | 'ready' | 'failed' | 'disposed';

export type ReelMode = 'pending' | 'worker' | 'main';

/**
 * Anything a scroll driver can point at: the adapters in `@webflow/scrubreel/scroll` ask for no more. A
 * `Reel` is one; so are `Scrubreel.target()` and `ReelPool.target(id)`.
 */
export interface ProgressTarget {
	/** `progress` is 0..1. */
	setProgress(progress: number): void;
}

/**
 * The handle `openReel` and `ReelSession.open` return at once. The last request made before
 * `ready` is parked and issued once the decoder is up. No frame is delivered until one is
 * requested: pass `initialProgress`, or call `setFrame` or `setProgress`. If the decode worker
 * dies, the reel re-binds to a main-thread decoder by itself and re-issues the last request.
 */
export interface Reel extends ProgressTarget {
	readonly url: string;
	/**
	 * `'opening'` until header and decoder are up. `'failed'` on no codec, HTTP failure, corrupt
	 * file, or a decoder reclaimed past recovery. A download that fails after `ready` leaves it
	 * `'ready'`: the reel shows what it has, and the session logs a warning.
	 */
	readonly state: ReelState;
	/** Where this reel decodes. `'pending'` until the session decides. */
	readonly mode: ReelMode;
	/**
	 * Resolves when the header is parsed and a decoder is configured: long
	 * before the file has landed where the host answers the header's Range
	 * request, and once the whole file has landed where it does not. Rejects on:
	 * no supported decoder config, HTTP failure, corrupt trailer, abort, dispose.
	 * Pre-marked handled; still `.catch` it and keep your poster.
	 */
	readonly ready: Promise<void>;
	/**
	 * Resolves with the index of the first delivered frame: the moment to hide a poster. Stays
	 * pending until a frame is requested. Rejects if the reel fails or is disposed before a frame
	 * is delivered. Pre-marked handled too.
	 */
	readonly firstFrame: Promise<number>;
	/**
	 * The file's embedded header. null until it is parsed, which on the main thread is shortly
	 * before `ready`, and null again after `dispose()` and during a worker failover.
	 */
	readonly header: ReelHeader | null;
	/** 0 while `header` is null, as are `fps`, `width` and `height`. */
	readonly frameCount: number;
	readonly fps: number;
	/** Seconds: frameCount / fps. */
	readonly duration: number;
	readonly width: number;
	readonly height: number;
	/** width / height, 16/9 until ready. */
	readonly aspect: number;
	/**
	 * Stacked color-over-matte frames: the visible picture is the top half. `aspect`, `width` and
	 * `height` describe the visible picture.
	 */
	readonly alpha: boolean;
	/**
	 * The last request, clamped to the frame grid once the reel is `ready`; before that a frame
	 * request is only rounded. null until a request settles into an index.
	 */
	readonly requestedFrame: number | null;
	/**
	 * The last frame handed to `onFrame`. null before the first, and from `invalidate()` or
	 * `repaint()` until the next.
	 */
	readonly shownFrame: number | null;
	/**
	 * `shownFrame` on the 0..1 grid, or null. Sample it to move with the picture: display lags a
	 * request by a decode.
	 */
	readonly shownProgress: number | null;
	/**
	 * True when the reel is `ready`, no request is parked and `shownFrame === requestedFrame`.
	 * False while opening, failed or disposed.
	 */
	readonly settled: boolean;
	/**
	 * Request a frame. Deduped; safe at any event rate. Beyond the download
	 * watermark: shows the furthest decodable frame and catches up as bytes land.
	 * A request whose GOP starts more than 256 KB past the download re-aims the
	 * download at that GOP instead, once per file, and the picture holds until it
	 * lands. Before `ready`: parked, issued on ready.
	 */
	setFrame(index: number): void;
	/**
	 * `setFrame(round(clamp(progress) * (frameCount - 1)))`; parked and resolved against the real
	 * frame count before `ready`.
	 */
	setProgress(progress: number): void;
	/** The frame `setProgress(progress)` asks for. 0 until `ready`. */
	frameAt(progress: number): number;
	/** `index` on the 0..1 grid, clamped. 0 until `ready`. */
	progressAt(index: number): number;
	/**
	 * `invalidate()` + re-issue the last request: after a canvas resize, a WebGL context restore,
	 * anything that lost the pixels.
	 */
	repaint(): void;
	/** Forget what is on screen so the next request for the same index decodes again. */
	invalidate(): void;
	/** Change how a backward request is decoded, from the next one on. See `BackwardSeek`. */
	setBackwardSeek(mode: BackwardSeek): void;
	/**
	 * The handle's snapshot of its decoder. Exact on the main thread. In worker mode `state` and
	 * `requested` are current, `displayed` and `stats` are as sent with the last delivered frame
	 * (`invalidate()` does not clear `displayed`, and `stats.displayed` does not count that
	 * frame), and the rest is as of the last `inspect()`. Empty before the decoder exists and
	 * after `dispose()`.
	 */
	readonly diagnostics: ReelDiagnostics;
	/**
	 * An exact snapshot, round-tripping to the worker when there is one. In worker mode it stays
	 * pending for a reel that failed to open.
	 */
	inspect(): Promise<ReelDiagnostics>;
	/**
	 * `'shown'` fires synchronously after `onFrame` returns, the frame already closed, with the
	 * frame shown before it: null for the first frame, and for the first after `invalidate()`,
	 * `repaint()` or a worker failover. `'state'` fires on every transition, with the error on
	 * `'failed'`. A worker failover announces only the `'ready'` that ends it. Returns an
	 * unsubscribe.
	 */
	on(event: 'shown', fn: (index: number, previous: number | null) => void): () => void;
	on(event: 'state', fn: (state: ReelState, error?: Error) => void): () => void;
	/** Close the decoder. Bytes stay in the session cache unless `evictCache`. Idempotent. */
	dispose(options?: { evictCache?: boolean }): void;
}

type Parked = { kind: 'frame'; value: number } | { kind: 'progress'; value: number };

const EMPTY_DIAGNOSTICS: ReelDiagnostics = {
	mode: 'main',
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

export class ReelHandle implements Reel {
	readonly url: string;
	readonly ready: Promise<void>;
	readonly firstFrame: Promise<number>;

	#session: ReelSession;
	#options: ReelOptions;
	#backend: ReelBackend | null = null;
	#state: ReelState = 'opening';
	#mode: ReelMode = 'pending';
	#parked: Parked | null = null;
	#shown: number | null = null;
	#backwardSeek: BackwardSeek | undefined;
	#unsubscribe: Array<() => void> = [];
	#shownListeners = new Set<(index: number, previous: number | null) => void>();
	#stateListeners = new Set<(state: ReelState, error?: Error) => void>();
	#resolveReady!: () => void;
	#rejectReady!: (error: Error) => void;
	#resolveFirst!: (index: number) => void;
	#rejectFirst!: (error: Error) => void;
	#readySettled = false;
	#firstSettled = false;
	#disposed = false;

	/** @internal Construct through `ReelSession.open`. */
	constructor(session: ReelSession, url: string, options: ReelOptions) {
		this.url = url;
		this.#session = session;
		this.#options = options;
		this.#backwardSeek = options.backwardSeek;
		this.ready = new Promise<void>((resolve, reject) => {
			this.#resolveReady = resolve;
			this.#rejectReady = reject;
		});
		this.firstFrame = new Promise<number>((resolve, reject) => {
			this.#resolveFirst = resolve;
			this.#rejectFirst = reject;
		});
		this.ready.catch(() => {});
		this.firstFrame.catch(() => {});
		if (options.initialProgress !== undefined) {
			this.#parked = { kind: 'progress', value: options.initialProgress };
		}
		void this.#bind(!!options.forceMain);
	}

	async #bind(forceMain: boolean): Promise<void> {
		let backend: ReelBackend;
		try {
			backend = await this.#session.createBackend(this.url, this.#decoderOptions(), { forceMain });
		} catch (error) {
			this.#fail(toError(error));
			return;
		}
		if (this.#disposed) {
			backend.dispose();
			return;
		}
		this.#attach(backend);
		try {
			await backend.ready;
		} catch (error) {
			if (this.#backend !== backend || this.#disposed) return;
			if (error instanceof WorkerLostError) return;
			this.#fail(toError(error));
			return;
		}
		if (this.#backend !== backend || this.#disposed) return;
		this.#setState('ready');
		if (!this.#readySettled) {
			this.#readySettled = true;
			this.#resolveReady();
		}
		this.#issueParked();
	}

	#decoderOptions(): DecoderOptions {
		const defaults = this.#session.defaults;
		return {
			process: (frame, index) => this.#options.onFrame(frame, index, this.header!),
			onProgress: this.#options.onProgress,
			signal: this.#options.signal,
			hardwareAcceleration: this.#options.hardwareAcceleration ?? defaults.hardwareAcceleration,
			backwardSeek: this.#backwardSeek ?? defaults.backwardSeek,
			keepFrames: this.#options.keepFrames ?? defaults.keepFrames
		};
	}

	#attach(backend: ReelBackend): void {
		this.#backend = backend;
		this.#mode = backend.mode;
		this.#unsubscribe.push(
			backend.on('shown', (index) => {
				const previous = this.#shown;
				this.#shown = index;
				if (!this.#firstSettled) {
					this.#firstSettled = true;
					this.#resolveFirst(index);
				}
				for (const fn of [...this.#shownListeners]) fn(index, previous);
			}),
			backend.on('state', (state, error) => {
				if (state === 'failed' && this.#backend === backend) {
					this.#fail(error ?? fail('E8', this.url));
				}
			})
		);
	}

	#detach(): void {
		for (const fn of this.#unsubscribe) fn();
		this.#unsubscribe = [];
		this.#backend = null;
	}

	#issueParked(): void {
		const parked = this.#parked;
		if (!parked || !this.#backend || this.#state !== 'ready') return;
		this.#parked = null;
		this.#backend.setFrame(parked.kind === 'frame' ? parked.value : this.frameAt(parked.value));
	}

	#fail(error: Error): void {
		if (this.#disposed) return;
		log(this.#session.logger, 'warn', 'W6', this.url, error);
		this.#setState('failed', error);
		if (!this.#readySettled) {
			this.#readySettled = true;
			this.#rejectReady(error);
		}
		if (!this.#firstSettled) {
			this.#firstSettled = true;
			this.#rejectFirst(error);
		}
	}

	#setState(state: ReelState, error?: Error): void {
		if (this.#state === state) return;
		this.#state = state;
		for (const fn of [...this.#stateListeners]) fn(state, error);
	}

	/** @internal The worker died: re-bind on the main thread and re-issue the last request. */
	workerLost(): void {
		if (this.#disposed || !this.#backend || this.#backend.mode !== 'worker') return;
		const old = this.#backend;
		const requested = old.requestedFrame;
		this.#detach();
		old.dispose();
		if (requested !== null) this.#parked = { kind: 'frame', value: requested };
		this.#shown = null;
		this.#mode = 'pending';
		if (this.#state === 'ready') this.#state = 'opening';
		void this.#bind(true);
	}

	setFrame(index: number): void {
		if (this.#disposed) return;
		if (this.#backend && this.#state === 'ready') {
			this.#parked = null;
			this.#backend.setFrame(index);
		} else {
			this.#parked = { kind: 'frame', value: index };
		}
	}

	setProgress(progress: number): void {
		if (this.#disposed) return;
		if (this.#backend && this.#state === 'ready') {
			this.#parked = null;
			this.#backend.setFrame(this.frameAt(progress));
		} else {
			this.#parked = { kind: 'progress', value: progress };
		}
	}

	frameAt(progress: number): number {
		const n = this.frameCount;
		if (n <= 1) return 0;
		const p = Number.isFinite(progress) ? (progress < 0 ? 0 : progress > 1 ? 1 : progress) : 0;
		return Math.round(p * (n - 1));
	}

	progressAt(index: number): number {
		const n = this.frameCount;
		if (n <= 1) return 0;
		const p = index / (n - 1);
		return p < 0 ? 0 : p > 1 ? 1 : p;
	}

	repaint(): void {
		const backend = this.#backend;
		if (this.#disposed || !backend || this.#state !== 'ready') return;
		const requested = backend.requestedFrame;
		backend.invalidate();
		this.#shown = null;
		if (requested !== null) backend.setFrame(requested);
	}

	invalidate(): void {
		if (this.#disposed) return;
		this.#shown = null;
		this.#backend?.invalidate();
	}

	setBackwardSeek(mode: BackwardSeek): void {
		this.#backwardSeek = mode;
		this.#backend?.setBackwardSeek(mode);
	}

	inspect(): Promise<ReelDiagnostics> {
		return this.#backend ? this.#backend.inspect() : Promise.resolve(this.diagnostics);
	}

	on(event: 'shown', fn: (index: number, previous: number | null) => void): () => void;
	on(event: 'state', fn: (state: ReelState, error?: Error) => void): () => void;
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
		const backend = this.#backend;
		this.#detach();
		backend?.dispose({ evictCache });
		if (!backend && evictCache) this.#session.evict(this.url);
		this.#session.forget(this);
		this.#parked = null;
		this.#setState('disposed');
		const error = fail('E9', this.url);
		if (!this.#readySettled) {
			this.#readySettled = true;
			this.#rejectReady(error);
		}
		if (!this.#firstSettled) {
			this.#firstSettled = true;
			this.#rejectFirst(error);
		}
		this.#shownListeners.clear();
		this.#stateListeners.clear();
	}

	get alpha(): boolean {
		return this.header?.alpha === 'stacked';
	}

	get state(): ReelState {
		return this.#state;
	}

	get mode(): ReelMode {
		return this.#mode;
	}

	get header(): ReelHeader | null {
		return this.#backend?.header ?? null;
	}

	get frameCount(): number {
		return this.header?.totalFrames ?? 0;
	}

	get fps(): number {
		return this.header?.fps ?? 0;
	}

	get duration(): number {
		const fps = this.fps;
		return fps > 0 ? this.frameCount / fps : 0;
	}

	get width(): number {
		return this.header?.width ?? 0;
	}

	get height(): number {
		const h = this.header;
		if (!h) return 0;
		return h.alpha === 'stacked' ? h.height / 2 : h.height;
	}

	get aspect(): number {
		const height = this.height;
		return height > 0 ? this.width / height : 16 / 9;
	}

	get requestedFrame(): number | null {
		if (this.#backend && this.#state === 'ready') return this.#backend.requestedFrame;
		const parked = this.#parked;
		if (!parked) return null;
		return parked.kind === 'frame' ? Math.round(parked.value) : null;
	}

	get shownFrame(): number | null {
		return this.#shown;
	}

	get shownProgress(): number | null {
		const shown = this.#shown;
		const n = this.frameCount;
		if (shown === null || n <= 1) return null;
		return shown / (n - 1);
	}

	get settled(): boolean {
		if (this.#state !== 'ready' || !this.#backend || this.#parked) return false;
		const requested = this.#backend.requestedFrame;
		return requested === null || this.#shown === requested;
	}

	get diagnostics(): ReelDiagnostics {
		return this.#backend?.diagnostics ?? { ...EMPTY_DIAGNOSTICS, state: this.#state };
	}
}

function toError(error: unknown): Error {
	return error instanceof Error ? error : new Error(String(error));
}
