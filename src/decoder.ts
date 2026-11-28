/**
 * Rewritten in TypeScript from activeframe (MIT); the container and the core
 * decode strategy are theirs. docs/upstream.md catalogs every divergence.
 */

import { clampIndex, decoderConfigCandidates, maxDecodableFrame, type ReelHeader } from './format';
import { fail, log, type ReelLogger } from './log';
import type { SourceCache, ReelSource } from './source';

export type { ReelChunkType, ReelFrameMeta, ReelHeader } from './format';

/** The state of the decoder behind a `Reel`, as `ReelDiagnostics.state` reports it. */
export type DecoderState = 'opening' | 'ready' | 'failed' | 'disposed';

export interface DecoderDeps {
	cache: SourceCache;
	logger?: ReelLogger | null;
	/**
	 * Whether a request past what has downloaded keeps the frame on show until the frame asked
	 * for decodes, then cuts to it, rather than showing the furthest frame it can as bytes land.
	 * Asked at each request and as bytes land. Default never; a session holds while the visitor
	 * asks for reduced motion.
	 */
	hold?: () => boolean;
	/** @internal How a kept frame is copied. Default: drawn to an `OffscreenCanvas`. */
	copy?: (frame: VideoFrame) => VideoFrame;
}

/**
 * What a backward seek does with work already queued in the decoder.
 *
 * - `'reset'`: discards the queue and reconfigures the decoder whenever the queue is not empty.
 *   A sustained backward scrub reconfigures on nearly every frame.
 * - `'resync'` (the default): feeds the keyframe-to-target range on top of the queue and drops
 *   the outputs it supersedes. It reconfigures only when 24 or more chunks are queued.
 *
 * `Reel.setBackwardSeek` switches a live reel. `ReelDiagnostics.stats` counts the reconfigures.
 */
export type BackwardSeek = 'reset' | 'resync';

export interface DecoderOptions {
	process: (frame: VideoFrame, index: number) => void;
	hardwareAcceleration?: HardwareAcceleration;
	onProgress?: (loaded: number, total: number) => void;
	signal?: AbortSignal;
	backwardSeek?: BackwardSeek;
	/** See `ReelOptions.keepFrames`. Default 0. */
	keepFrames?: number;
}

const MAX_QUEUE = 24;
const MAX_REOPENS = 3;
const DRAIN_DELAY_MS = 50;
const PACE = 2;

function canvasCopier(): (frame: VideoFrame) => VideoFrame {
	let context: OffscreenCanvasRenderingContext2D | null = null;
	return (frame) => {
		const width = frame.displayWidth;
		const height = frame.displayHeight;
		if (!context || context.canvas.width !== width || context.canvas.height !== height) {
			context = new OffscreenCanvas(width, height).getContext('2d', { alpha: false });
			if (!context) throw new Error('OffscreenCanvas has no 2d context');
		}
		context.drawImage(frame, 0, 0);
		return new VideoFrame(context.canvas, { timestamp: frame.timestamp });
	};
}

export class ReelDecoder {
	readonly mode = 'main' as const;
	readonly ready: Promise<void>;

	header: ReelHeader | null = null;

	#url: string;
	#options: DecoderOptions;
	#cache: SourceCache;
	#logger: ReelLogger | null;
	#source: ReelSource | null = null;
	#state: DecoderState = 'opening';
	#requested: number | null = null;
	#shownListeners = new Set<(index: number) => void>();
	#stateListeners = new Set<(state: DecoderState, error?: Error) => void>();
	#samples: Uint8Array[] = [];
	#decoder: VideoDecoder | null = null;
	#config: VideoDecoderConfig | null = null;

	#displayed: number | null = null;
	#fed: number | null = null;
	#pending: number | null = null;
	#deferred: number | null = null;
	#decodableThrough = -1;
	#islandFrom = -1;
	#islandThrough = -1;
	#islandByte: number | null = null;
	#unsubscribeAdvance: (() => void) | null = null;
	#releaseSource: (() => void) | null = null;
	#indexByTimestamp = new Map<number, number>();
	#flushing = false;
	#drainTimer: ReturnType<typeof setTimeout> | null = null;
	#asked = new Map<number, number>();
	#asks = 0;
	#shownAsk = -1;
	#behind = false;
	#disposed = false;
	#reopens = 0;
	#backwardSeek: BackwardSeek;
	#hold: () => boolean;
	#keepFrames: number;
	#copyFrame: ((frame: VideoFrame) => VideoFrame) | null;
	#kept = new Map<number, VideoFrame>();
	#keep = new Set<number>();
	#owed: number[] = [];
	#stats = { configures: 0, decodes: 0, dropped: 0, displayed: 0, reused: 0 };

	constructor(url: string, options: DecoderOptions, deps: DecoderDeps) {
		this.#url = url;
		this.#options = options;
		this.#cache = deps.cache;
		this.#logger = deps.logger === undefined ? null : deps.logger;
		this.#backwardSeek = options.backwardSeek ?? 'resync';
		this.#hold = deps.hold ?? (() => false);
		this.#keepFrames = Math.max(0, Math.floor(options.keepFrames ?? 0)) || 0;
		this.#copyFrame = this.#keepFrames > 0 ? (deps.copy ?? canvasCopier()) : null;
		this.ready = this.#init().then(
			() => {
				if (!this.#disposed) this.#setState('ready');
			},
			(error: unknown) => {
				if (!this.#disposed) {
					this.#setState('failed', error instanceof Error ? error : new Error(String(error)));
				}
				throw error;
			}
		);
	}

	async #init(): Promise<void> {
		const { onProgress, signal } = this.#options;
		const source = this.#cache.open(this.#url, { onProgress, signal });
		this.#source = source;
		this.#releaseSource = source.hold();
		const { header, buffer } = await source.header;
		if (this.#disposed) return;

		this.header = header;

		this.#samples = header.frames.map((frame) => new Uint8Array(buffer, frame.o, frame.l));
		for (const frame of header.frames) {
			this.#indexByTimestamp.set(frame.t, frame.i);
		}

		this.#decodableThrough = maxDecodableFrame(header.frames, source.validBytes);
		this.#adoptIsland();
		this.#unsubscribeAdvance = source.onAdvance(() => this.#onBytesAdvanced());

		await this.#initDecoder();
	}

	async #initDecoder(): Promise<void> {
		const header = this.header;
		if (!header) throw fail('E7');

		const candidates = decoderConfigCandidates(
			header,
			this.#options.hardwareAcceleration ?? 'prefer-hardware'
		);

		const answers = await Promise.all(
			candidates.map((candidate) =>
				VideoDecoder.isConfigSupported(candidate).then(
					(result) => result.supported === true,
					() => false
				)
			)
		);
		this.#config = candidates[answers.indexOf(true)] ?? null;

		if (!this.#config) {
			throw fail('E5', header.codec);
		}

		if (this.#disposed) return;

		this.#openDecoder(this.#config);
	}

	#openDecoder(config: VideoDecoderConfig): VideoDecoder {
		const decoder = new VideoDecoder({
			output: (frame) => this.#onFrame(frame),
			error: (error) => {
				log(this.#logger, 'error', 'W14', this.#url, error);
				this.#settle();
				this.#fed = null;
				this.#forgetOwed();
			}
		});
		decoder.ondequeue = () => this.#paced();
		decoder.configure(config);
		this.#stats.configures++;
		this.#decoder = decoder;
		return decoder;
	}

	#reopen(): VideoDecoder | null {
		const config = this.#config;
		if (!config || this.#disposed) return null;
		if (this.#reopens >= MAX_REOPENS) {
			this.#setState('failed', fail('E6', this.#url));
			return null;
		}
		this.#reopens++;
		this.#settle();
		this.#fed = null;
		this.#forgetOwed();
		this.#flushing = false;
		return this.#openDecoder(config);
	}

	#onFrame(frame: VideoFrame): void {
		const index = this.#indexByTimestamp.get(frame.timestamp);
		if (this.#keepFrames > 0 && index !== undefined && !this.#disposed) this.#landed(frame, index);

		if (this.#disposed || index === undefined || !this.#wanted(index)) {
			this.#stats.dropped++;
			frame.close();
			this.#paced();
			return;
		}

		try {
			this.#options.process(frame, index);
			this.#displayed = index;
			this.#shownAsk = this.#asked.get(index) ?? this.#asks;
			this.#stats.displayed++;
			this.#reopens = 0;
		} finally {
			if (index === this.#pending) this.#settle();
			else this.#prune();
			frame.close();
		}
		this.#paced();
		for (const fn of [...this.#shownListeners]) fn(index);
	}

	#landed(frame: VideoFrame, index: number): void {
		const at = this.#owed.indexOf(index);
		if (at >= 0) this.#owed.splice(0, at + 1);
		if (!this.#keep.delete(index) || this.#kept.has(index) || !this.#copyFrame) return;
		let copy: VideoFrame;
		try {
			copy = this.#copyFrame(frame);
		} catch (error) {
			log(this.#logger, 'warn', 'W18', this.#url, error);
			this.#keepFrames = 0;
			this.#copyFrame = null;
			this.#forgetOwed();
			return;
		}
		this.#kept.set(index, copy);
		while (this.#kept.size > this.#keepFrames) {
			const near = this.#requested ?? index;
			let far = index;
			for (const kept of this.#kept.keys()) {
				if (Math.abs(kept - near) > Math.abs(far - near)) far = kept;
			}
			this.#kept.get(far)?.close();
			this.#kept.delete(far);
		}
	}

	#showKept(index: number, kept: VideoFrame): void {
		const copy = kept.clone();
		try {
			this.#options.process(copy, index);
			this.#displayed = index;
			this.#shownAsk = ++this.#asks;
			this.#stats.displayed++;
			this.#stats.reused++;
		} finally {
			copy.close();
			this.#settle();
		}
		for (const fn of [...this.#shownListeners]) fn(index);
	}

	#forgetOwed(): void {
		this.#owed.length = 0;
		this.#keep.clear();
	}

	#wanted(index: number): boolean {
		const pending = this.#pending;
		if (pending === null) return false;
		if (index === pending) return true;
		const ask = this.#asked.get(index);
		return ask !== undefined && ask > this.#shownAsk;
	}

	#prune(): void {
		for (const [index, ask] of this.#asked) {
			if (ask <= this.#shownAsk) this.#asked.delete(index);
		}
	}

	#settle(): void {
		this.#pending = null;
		this.#behind = false;
		this.#asked.clear();
	}

	#onBytesAdvanced(): void {
		const header = this.header;
		const source = this.#source;
		if (!header || !source || this.#disposed) return;
		this.#decodableThrough = maxDecodableFrame(
			header.frames,
			source.validBytes,
			this.#decodableThrough
		);
		this.#adoptIsland();
		if (this.#islandFrom >= 0 && this.#islandByte !== null) {
			this.#islandThrough = maxDecodableFrame(
				header.frames,
				source.residentEndFrom(this.#islandByte),
				this.#islandThrough
			);
		}
		if (this.#deferred !== null) this.setFrame(this.#deferred);
	}

	#adoptIsland(): void {
		const frames = this.header?.frames;
		const byte = this.#source?.seekStart ?? null;
		if (!frames || byte === null || byte === this.#islandByte) return;
		const index = frames.findIndex((frame) => frame.o === byte);
		if (index < 0) return;
		this.#islandByte = byte;
		this.#islandFrom = index;
		this.#islandThrough = index - 1;
	}

	#reachable(target: number): number {
		let best = Math.min(target, this.#decodableThrough);
		if (this.#islandFrom >= 0 && target >= this.#islandFrom) {
			const inIsland = Math.min(target, this.#islandThrough);
			if (inIsland >= this.#islandFrom && inIsland > best) best = inIsland;
		}
		return best;
	}

	#resident(from: number, to: number): boolean {
		const frames = this.header?.frames;
		const source = this.#source;
		if (!frames || !source || from > to) return true;
		const first = frames[from];
		const last = frames[to];
		return !!first && !!last && source.covers(first.o, last.o + last.l);
	}

	#requestSeek(target: number): void {
		const frames = this.header?.frames;
		const source = this.#source;
		if (!frames || !source || this.#islandFrom >= 0) return;
		const key = this.#lastKeyAtOrBefore(target);
		const frame = key >= 0 ? frames[key] : null;
		if (!frame) return;
		source.seek(frame.o);
		this.#adoptIsland();
	}

	setFrame(index: number): void {
		const header = this.header;
		let decoder = this.#decoder;
		if (!header || !decoder || this.#disposed) return;
		if (decoder.state === 'closed') {
			const fresh = this.#reopen();
			if (!fresh) return;
			decoder = fresh;
		}

		const target = clampIndex(Math.round(index), header.totalFrames);
		this.#requested = target;
		const effective = this.#reachable(target);
		this.#deferred = effective === target ? null : target;
		if (effective !== target) this.#requestSeek(target);
		if (effective < 0) return;
		if (this.#islandFrom >= 0 && target >= this.#islandFrom && effective < this.#islandFrom) {
			return;
		}
		if (effective !== target && this.#displayed !== null && this.#hold()) return;
		if (effective === this.#pending) return;
		if (effective === this.#displayed) {
			this.#settle();
			return;
		}
		const kept = this.#kept.get(effective);
		if (kept) {
			this.#showKept(effective, kept);
			return;
		}

		this.#pending = effective;
		this.#asked.set(effective, ++this.#asks);
		if (this.#keepFrames > 0 && this.#owed.includes(effective)) {
			this.#behind = false;
			this.#scheduleDrain();
			return;
		}
		this.#feed();
	}

	#feed(): void {
		const decoder = this.#decoder;
		const effective = this.#pending;
		this.#behind = false;
		if (!decoder || effective === null || this.#disposed) return;

		const keyIndex = this.#lastKeyAtOrBefore(effective);
		if (keyIndex < 0) return;

		const fed = this.#fed;
		const configured = decoder.state === 'configured';
		const backlog = decoder.decodeQueueSize;

		if (configured && fed !== null && effective > fed && backlog < MAX_QUEUE) {
			let from = keyIndex > fed ? keyIndex : fed + 1;
			if (this.#resident(from, effective)) {
				for (;;) {
					const room = PACE - decoder.decodeQueueSize;
					if (room <= 0) {
						this.#behind = true;
						break;
					}
					const to = Math.min(effective, from + room - 1);
					this.#decodeRange(from, to);
					if (to >= effective || this.#fed !== to) break;
					from = to + 1;
				}
				this.#scheduleDrain();
				return;
			}
		}

		const abandon = this.#backwardSeek === 'reset' ? backlog > 0 : backlog >= MAX_QUEUE;
		if (!configured || abandon) {
			decoder.reset();
			decoder.configure(this.#config!);
			this.#stats.configures++;
			this.#fed = null;
			this.#forgetOwed();
		}
		if (this.#keepFrames > 0) {
			for (let i = Math.max(keyIndex, effective - this.#keepFrames + 1); i <= effective; i++) {
				if (!this.#kept.has(i)) this.#keep.add(i);
			}
		}
		this.#decodeRange(keyIndex, effective);
		this.#scheduleDrain();
	}

	#paced(): void {
		const decoder = this.#decoder;
		if (!this.#behind || !decoder || this.#disposed || decoder.state !== 'configured') return;
		if (decoder.decodeQueueSize < PACE) this.#feed();
	}

	setBackwardSeek(mode: BackwardSeek): void {
		this.#backwardSeek = mode;
	}

	#scheduleDrain(): void {
		if (this.#disposed) return;
		if (this.#drainTimer !== null) clearTimeout(this.#drainTimer);
		this.#drainTimer = setTimeout(() => {
			this.#drainTimer = null;
			this.#drainIfStalled();
		}, DRAIN_DELAY_MS);
	}

	#drainIfStalled(): void {
		const decoder = this.#decoder;
		if (!decoder || this.#disposed || this.#flushing) return;
		if (decoder.state !== 'configured') return;
		if (this.#pending === null) return;
		this.#paced();
		if (this.#behind || decoder.decodeQueueSize > 0) {
			this.#scheduleDrain();
			return;
		}

		this.#flushing = true;
		this.#fed = null;

		decoder
			.flush()
			.catch(() => {})
			.finally(() => {
				this.#flushing = false;
				if (!this.#disposed && this.#pending !== null) this.#scheduleDrain();
			});
	}

	#decodeRange(from: number, to: number): void {
		const decoder = this.#decoder;
		const header = this.header;
		if (!decoder || !header) return;

		try {
			for (let i = from; i <= to; i++) {
				const meta = header.frames[i];
				if (!meta) break;
				if (this.#keepFrames > 0) this.#owed.push(i);
				decoder.decode(
					new EncodedVideoChunk({
						type: meta.ty,
						timestamp: meta.t,
						data: this.#samples[i]
					})
				);
				this.#stats.decodes++;
				this.#fed = i;
			}
		} catch (error) {
			log(this.#logger, 'warn', 'W7', this.#url, error);
			this.#fed = null;
			this.#settle();
			this.#forgetOwed();
		}
	}

	#lastKeyAtOrBefore(index: number): number {
		const frames = this.header?.frames;
		if (!frames) return -1;
		for (let i = index; i >= 0; i--) {
			if (frames[i].ty === 'key') return i;
		}
		return -1;
	}

	get frameCount(): number {
		return this.header?.totalFrames ?? 0;
	}

	get state(): DecoderState {
		return this.#state;
	}

	get requestedFrame(): number | null {
		return this.#requested;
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

	#setState(state: DecoderState, error?: Error): void {
		if (this.#state === state) return;
		this.#state = state;
		for (const fn of [...this.#stateListeners]) fn(state, error);
	}

	get diagnostics(): ReelDiagnostics {
		return {
			mode: 'main',
			state: this.#state,
			displayed: this.#displayed,
			requested: this.#requested,
			pending: this.#pending,
			deferred: this.#deferred,
			decodableThrough: this.#decodableThrough,
			islandFrom: this.#islandFrom,
			islandThrough: this.#islandThrough,
			loadedBytes: this.#source?.loaded ?? 0,
			totalBytes: this.#source?.totalBytes ?? null,
			fed: this.#fed,
			decoder: this.#decoder?.state ?? null,
			queue: this.#decoder?.decodeQueueSize ?? null,
			reopens: this.#reopens,
			backwardSeek: this.#backwardSeek,
			keepFrames: this.#keepFrames,
			kept: this.#kept.size,
			stats: { ...this.#stats }
		};
	}

	get shownFrame(): number | null {
		return this.#displayed;
	}

	invalidate(): void {
		this.#displayed = null;
		this.#shownAsk = -1;
	}

	inspect(): Promise<ReelDiagnostics> {
		return Promise.resolve(this.diagnostics);
	}

	dispose({ evictCache = false }: { evictCache?: boolean } = {}): void {
		if (this.#disposed) return;
		this.#disposed = true;
		this.#setState('disposed');
		this.#shownListeners.clear();
		this.#stateListeners.clear();

		if (this.#drainTimer !== null) {
			clearTimeout(this.#drainTimer);
			this.#drainTimer = null;
		}
		this.#unsubscribeAdvance?.();
		this.#unsubscribeAdvance = null;

		if (this.#decoder && this.#decoder.state !== 'closed') {
			this.#decoder.close();
		}
		this.#decoder = null;
		this.#config = null;
		for (const kept of this.#kept.values()) kept.close();
		this.#kept.clear();
		this.#forgetOwed();
		this.#copyFrame = null;
		this.#samples = [];
		this.#indexByTimestamp.clear();
		this.#settle();
		this.#deferred = null;
		this.#fed = null;
		this.#islandFrom = -1;
		this.#islandThrough = -1;
		this.#islandByte = null;

		this.#releaseSource?.();
		this.#releaseSource = null;
		if (evictCache) this.#cache.evict(this.#url);
		this.#source = null;
	}
}

/**
 * What the decoder behind a `Reel` is doing, for debugging. `Reel.diagnostics` and
 * `Reel.inspect()` return it. Frames are given as indices.
 */
export interface ReelDiagnostics {
	/** Which side of the worker boundary this decoder runs on. */
	mode: 'main' | 'worker';
	state: DecoderState;
	/** The last frame delivered to `onFrame`. null before the first, and after `invalidate()`. */
	displayed: number | null;
	/** The last request, clamped to the frame grid. null before any request. */
	requested: number | null;
	/**
	 * The frame last requested and not yet delivered: being decoded, or waiting for a decoder
	 * that is behind to take it. null once it is delivered.
	 */
	pending: number | null;
	/** A requested frame whose bytes have not landed. It is re-issued as they land. */
	deferred: number | null;
	/**
	 * The highest frame decodable from the bytes that arrived in order from the start of the
	 * file. -1 while not even frame 0 has landed.
	 */
	decodableThrough: number;
	/**
	 * The first frame of the seek island: the keyframe the download was re-aimed at by a request
	 * deep in the reel. -1 when no seek ran.
	 */
	islandFrom: number;
	/**
	 * The highest frame decodable in the seek island. Below `islandFrom` while it has none, and
	 * -1 when no seek ran.
	 */
	islandThrough: number;
	/** Bytes of the file downloaded so far. */
	loadedBytes: number;
	/** The file's size in bytes. null until it is known. */
	totalBytes: number | null;
	/**
	 * The last sample fed to the `VideoDecoder`: its stream position. null when the next request
	 * starts over from a keyframe.
	 */
	fed: number | null;
	/** The `VideoDecoder`'s own `state`, or null without one. */
	decoder: string | null;
	/** The `VideoDecoder`'s `decodeQueueSize`, or null without one. */
	queue: number | null;
	/**
	 * Times the `VideoDecoder` was re-opened after closing by itself, since the last delivered
	 * frame. The reel fails past 3.
	 */
	reopens: number;
	backwardSeek: BackwardSeek;
	/** How many decoded frames this reel may keep. 0 when it keeps none. See `ReelOptions.keepFrames`. */
	keepFrames: number;
	/** How many decoded frames it keeps now. */
	kept: number;
	/**
	 * Counts since the decoder was created: `VideoDecoder` configures, chunks fed, outputs not
	 * delivered (the frames a GOP walk passes through, and requests a later one has overtaken on
	 * screen), frames delivered, and of those, frames delivered from a kept copy.
	 */
	stats: {
		configures: number;
		decodes: number;
		dropped: number;
		displayed: number;
		reused: number;
	};
}
