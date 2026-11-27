import type { BackwardSeek } from './decoder';
import { session as defaultSession } from './default-session';
import { fail, log } from './log';
import type { ProgressTarget, Reel, ReelOptions } from './handle';
import { planKey, planReels, type ReelPlanOptions } from './plan';
import type { ReelSession } from './session';

export interface PoolReel {
	id: string;
	/** The rung to open, already picked. */
	url: string;
	/** Where frames go. Optional: a renderer that mounts later than the pool calls `attach` itself. */
	onFrame?: ReelOptions['onFrame'];
	onProgress?: ReelOptions['onProgress'];
	hardwareAcceleration?: HardwareAcceleration;
	backwardSeek?: BackwardSeek;
	/** Default: the session's. See `ReelOptions.keepFrames`. */
	keepFrames?: number;
	/** The progress the reel first shows, 0..1. Default 0. */
	progress?: number;
}

/** What the pool listens to for the background release. `document`, or a double. */
export interface VisibilitySource {
	readonly hidden: boolean;
	addEventListener(type: 'visibilitychange', fn: () => void): void;
	removeEventListener(type: 'visibilitychange', fn: () => void): void;
}

/**
 * What `attach` returns: a `setProgress` for the scroll adapters, the live handle while there is
 * one, and `dispose`, which hands the frames back to the reel's own `onFrame` from the next request
 * on. Nothing is redrawn until then: call `repaint()` on the reel to redraw at once.
 */
export interface PoolHandle extends ProgressTarget {
	/** The live handle, or null while the reel holds no decoder. Read it, do not keep it. */
	readonly reel: Reel | null;
	dispose(): void;
}

/**
 * Every planner option is optional here, and its own doc gives the `ReelPool` default. The reaches
 * are in whatever unit `update` is fed. Left unset they are pixels: `armReach` one screen height
 * (800 where there is no window), the others multiples of it. A page measuring in another unit
 * (`arrivalTimes`) sets them in it.
 */
export interface ReelPoolOptions extends Partial<ReelPlanOptions> {
	/** Default: the default session. */
	session?: ReelSession;
	/**
	 * Pull bytes in from this far out, further than decoders are armed, so arming is a decoder
	 * configure rather than a download. Default 1.5 × `releaseReach`.
	 */
	prefetchReach?: number;
	/**
	 * How long a reel may be out of view, holding a decoder, before that decoder is let go, in ms.
	 * The countdown starts when the reel leaves the screen, or when it is armed off screen, and
	 * restarts whenever the visitor heads back toward it. A released reel is armed again once
	 * approached. Reels at distance 0 are never idle-released. Default 3000; 0 disables.
	 */
	idleReleaseMs?: number;
	/**
	 * How long the page has to have been hidden, in ms, before every decoder, the one on screen
	 * included, is released when the page is shown again. Default `idleReleaseMs`; 0 disables.
	 */
	hiddenReleaseMs?: number;
	/** Start without arming or prefetching; `resume()` opens the budget. */
	paused?: boolean;
	/** Clock, for tests. Default `performance.now`. */
	now?: () => number;
	/** Default `document`; null for none. */
	visibility?: VisibilitySource | null;
}

export const DEFAULT_MAX_ACTIVE = 2;

const RETRY_FIRST_MS = 2000;
const RETRY_MAX_MS = 60_000;

/** `idle`: no decoder. `opening`, `ready`: holds one. `failed`: could not open; never retried. */
export type PoolReelState = 'idle' | 'opening' | 'ready' | 'failed';

export type PoolEvent = 'arm' | 'ready' | 'release' | 'fail';

interface Entry {
	spec: PoolReel;
	sink: ReelOptions['onFrame'] | null;
	reel: Reel | null;
	state: PoolReelState;
	progress: number;
	distance: number;
	awaySince: number | null;
	prefetch: 'idle' | 'loading' | 'done';
	retryAt: number | null;
	backoff: number;
	idleHold: boolean;
	planKey: number;
}

/**
 * Several reels on one decoder budget. The planner keeps at most `maxActive` reels on a decoder,
 * armed and released from the distances `update` is fed; `prime` adds one outside that count. A
 * reel left out of view (`idleReleaseMs`), and
 * every reel after a spell in the background (`hiddenReleaseMs`), is released too. Nearby reels are
 * downloaded ahead of time, one at a time, nearest first. One whose download fails is tried again
 * after 2 s, then after twice as long each time up to a minute, and the next reel goes ahead
 * meanwhile; what the session's worker had downloaded is downloaded again once it is lost. The
 * progress each reel should show is remembered whether or not it is live.
 *
 * Not scroll-aware, and not renderer-aware either. Call `update` every frame with a distance per
 * reel. Call `setProgress` with what each reel should show, or hand `target(id)` to a scroll
 * adapter. Frames go wherever `onFrame` says, or wherever a later `attach` points them. A released
 * reel's pixels stay wherever its last consumer put them.
 *
 * `new ReelPool(reels)` is a working pool; every option retunes it. The constructor throws unless
 * `releaseReach` exceeds `armReach` and `evictMargin` is under `releaseReach - armReach`.
 */
export class ReelPool {
	#entries = new Map<string, Entry>();
	#session: ReelSession;
	#plan: ReelPlanOptions;
	#prefetchReach: number;
	#idleReleaseMs: number;
	#hiddenReleaseMs: number;
	#now: () => number;
	#visibility: VisibilitySource | null;
	#paused: boolean;
	#planDirty = true;
	#prefetching = false;
	#hiddenAt: number | null = null;
	#warned = new Set<string>();
	#stopWorkerLost: () => void;
	#listeners: Record<PoolEvent, Set<(id: string, detail?: unknown) => void>> = {
		arm: new Set(),
		ready: new Set(),
		release: new Set(),
		fail: new Set()
	};
	#disposed = false;

	constructor(reels: PoolReel[], options: ReelPoolOptions = {}) {
		const screen = typeof innerHeight === 'number' && innerHeight > 0 ? innerHeight : 800;
		const armReach = options.armReach ?? screen;
		const releaseReach = options.releaseReach ?? armReach * 2;
		const maxActive = options.maxActive ?? DEFAULT_MAX_ACTIVE;
		const evictMargin = options.evictMargin ?? armReach * 0.9;
		const step = options.step ?? armReach * 0.04;
		if (!(releaseReach > armReach)) throw fail('E20', releaseReach, armReach);
		if (!(evictMargin < releaseReach - armReach)) {
			throw fail('E21', evictMargin, releaseReach - armReach);
		}
		this.#session = options.session ?? defaultSession();
		this.#stopWorkerLost = this.#session.on('worker-lost', this.#onWorkerLost);
		this.#plan = { armReach, releaseReach, maxActive, evictMargin, step };
		this.#prefetchReach = options.prefetchReach ?? releaseReach * 1.5;
		this.#idleReleaseMs = options.idleReleaseMs ?? 3000;
		this.#hiddenReleaseMs = options.hiddenReleaseMs ?? this.#idleReleaseMs;
		this.#paused = options.paused ?? false;
		this.#now = options.now ?? (() => performance.now());
		this.#visibility =
			options.visibility === undefined
				? typeof document === 'undefined'
					? null
					: document
				: options.visibility;
		this.#visibility?.addEventListener('visibilitychange', this.#onVisibility);
		for (const reel of reels) this.add(reel);
	}

	/** Add a reel. Throws if the pool already has its `id`. */
	add(spec: PoolReel): void {
		if (this.#entries.has(spec.id)) throw fail('E22', spec.id);
		this.#entries.set(spec.id, {
			spec,
			sink: spec.onFrame ?? null,
			reel: null,
			state: 'idle',
			progress: spec.progress ?? 0,
			distance: Infinity,
			awaySince: null,
			prefetch: 'idle',
			retryAt: null,
			backoff: 0,
			idleHold: false,
			planKey: -2
		});
		this.#planDirty = true;
	}

	/** Dispose a reel's decoder and forget the reel, without a `release` event. */
	remove(id: string): void {
		const entry = this.#entries.get(id);
		if (!entry) return;
		this.#release(entry, false);
		this.#entries.delete(id);
		this.#planDirty = true;
	}

	/**
	 * Reconcile the decoder budget and the prefetch queue. Cheap enough to call every frame.
	 * `distances`: one per reel id, in the reaches' unit; a missing reel counts as infinitely far.
	 * `moving` is accepted and ignored.
	 */
	update(distances: Record<string, number>, _hint: { moving?: boolean } = {}): void {
		if (this.#disposed) return;
		const now = this.#now();

		let planChanged = false;
		let unfetched = 0;
		for (const entry of this.#entries.values()) {
			const d = distances[entry.spec.id];
			const distance = typeof d === 'number' && Number.isFinite(d) ? Math.max(0, d) : Infinity;
			const approaching = distance < entry.distance;
			entry.distance = distance;

			const live = entry.state === 'opening' || entry.state === 'ready';
			if (!live || distance <= 0 || approaching) entry.awaySince = null;
			else entry.awaySince ??= now;
			if (
				this.#idleReleaseMs > 0 &&
				entry.awaySince !== null &&
				now - entry.awaySince >= this.#idleReleaseMs
			) {
				this.#release(entry);
				entry.idleHold = true;
			}
			if (approaching || distance <= 0) entry.idleHold = false;

			const active = entry.state === 'opening' || entry.state === 'ready';
			const eligible = entry.state !== 'failed' && !entry.idleHold;
			const key = planKey(entry.distance, active, eligible, this.#plan);
			if (key !== entry.planKey) {
				entry.planKey = key;
				planChanged = true;
			}
			if (entry.prefetch === 'idle' && entry.state === 'idle') unfetched++;
		}

		if (this.#paused) return;

		if (planChanged || this.#planDirty) {
			this.#planDirty = false;
			const plan = planReels(
				[...this.#entries.values()]
					.filter((entry) => entry.state !== 'failed' && !entry.idleHold)
					.map((entry) => ({
						id: entry.spec.id,
						distance: entry.distance,
						active: entry.state === 'opening' || entry.state === 'ready'
					})),
				this.#plan
			);
			for (const id of plan.release) {
				const entry = this.#entries.get(id);
				if (entry) this.#release(entry);
			}
			for (const id of plan.arm) {
				const entry = this.#entries.get(id);
				if (entry) this.#arm(entry);
			}
		}

		if (unfetched > 0) this.#prefetchNext(now);
	}

	/**
	 * Point a reel's frames at `onFrame`, in place of its current consumer. The handle stands in
	 * for a `Reel` wherever one is driven: `bindScroll(pool.attach(id, sink.onFrame), section)`. A
	 * reel that is already live repaints into the new consumer at once. Throws for an unknown `id`.
	 */
	attach(id: string, onFrame: ReelOptions['onFrame']): PoolHandle {
		const entry = this.#entries.get(id);
		if (!entry) throw fail('E23', id);
		entry.sink = onFrame;
		if (entry.state === 'ready') entry.reel?.repaint();
		return {
			setProgress: (progress) => this.setProgress(id, progress),
			get reel() {
				return entry.reel;
			},
			dispose: () => {
				if (entry.sink !== onFrame) return;
				entry.sink = entry.spec.onFrame ?? null;
			}
		};
	}

	/** A `setProgress`-shaped handle for one reel: `bindScroll(pool.target(id), section)`. */
	target(id: string): ProgressTarget {
		return { setProgress: (progress: number) => this.setProgress(id, progress) };
	}

	/**
	 * What a reel should show, 0..1, applied now if it is live, remembered either way. An unknown
	 * `id` is ignored.
	 */
	setProgress(id: string, progress: number): void {
		const entry = this.#entries.get(id);
		if (!entry) return;
		entry.progress = progress;
		entry.reel?.setProgress(progress);
	}

	/** The progress a reel was last asked for. 0 for an unknown `id`. */
	progressOf(id: string): number {
		return this.#entries.get(id)?.progress ?? 0;
	}

	/** The live handle, or null while the reel holds no decoder. */
	reel(id: string): Reel | null {
		return this.#entries.get(id)?.reel ?? null;
	}

	/** A reel's state. `'idle'` for an unknown `id`. */
	state(id: string): PoolReelState {
		return this.#entries.get(id)?.state ?? 'idle';
	}

	/**
	 * Whether a reel shows the frame it was last asked for. True for a reel without a decoder;
	 * false while one is opening.
	 */
	settled(id: string): boolean {
		const entry = this.#entries.get(id);
		if (!entry || !entry.reel || entry.state !== 'ready') return entry?.state !== 'opening';
		return entry.reel.settled;
	}

	/**
	 * The progress of the last frame a reel's decoder delivered, or null: no decoder, one still
	 * opening, or no frame yet.
	 */
	shownProgress(id: string): number | null {
		const entry = this.#entries.get(id);
		return entry?.reel && entry.state === 'ready' ? entry.reel.shownProgress : null;
	}

	/**
	 * Bring one reel up now, outside the budget and even while paused. Resolves when its first
	 * frame has been delivered, when it has failed, or when it is released first. Rejects for an
	 * unknown `id`, and when the session is disposed. A primed reel is released like any other:
	 * beyond `releaseReach` on the next `update`, or after `idleReleaseMs` out of view.
	 */
	async prime(id: string): Promise<void> {
		const entry = this.#entries.get(id);
		if (!entry) throw fail('E23', id);
		if (entry.state === 'idle') this.#arm(entry);
		const reel = entry.reel;
		if (!reel) return;
		await reel.firstFrame.catch(() => {});
	}

	/**
	 * Stop arming, prefetching and releasing by distance. Live reels keep decoding, except that the
	 * idle release and the background release still run, and what they release stays down until
	 * `resume()`.
	 */
	pause(): void {
		this.#paused = true;
	}

	/** Let the planner and the prefetcher run on the next `update`. */
	resume(): void {
		this.#paused = false;
		this.#planDirty = true;
	}

	/**
	 * Hand every decoder back; the next `update` builds fresh ones. Every reel keeps its pixels.
	 */
	releaseAll(): void {
		for (const entry of this.#entries.values()) {
			if (entry.state === 'opening' || entry.state === 'ready') this.#release(entry);
		}
		this.#planDirty = true;
	}

	/** After a WebGL context restore: every live reel decodes its frame again. */
	repaint(): void {
		for (const entry of this.#entries.values()) {
			if (entry.state === 'ready') entry.reel?.repaint();
		}
	}

	/**
	 * `arm`: a reel was given a decoder, with a new handle. `ready`: that decoder is up. `release`:
	 * the handle was disposed. `fail`: the reel could not open; no `release` follows, and it is
	 * never armed again. A failure after `ready` is not reported here: watch the reel's own
	 * `state`. Returns an unsubscribe.
	 */
	on(event: 'arm' | 'ready' | 'release', fn: (id: string, reel: Reel) => void): () => void;
	on(event: 'fail', fn: (id: string, error: Error) => void): () => void;
	on(event: PoolEvent, fn: (...args: never[]) => void): () => void {
		const set = this.#listeners[event] as Set<(...args: never[]) => void>;
		set.add(fn);
		return () => set.delete(fn);
	}

	/**
	 * A snapshot per reel id, for debugging: `state`, `distance`, `progress`, `prefetch`,
	 * `idleHold`, `settled`, `reel` (the handle's own diagnostics, or null) and `idleIn`, the ms
	 * until the reel's idle release, or null while no countdown is running.
	 */
	get diagnostics(): Record<string, unknown> {
		const now = this.#now();
		const out: Record<string, unknown> = {};
		for (const [id, entry] of this.#entries) {
			out[id] = {
				state: entry.state,
				distance: entry.distance,
				progress: entry.progress,
				prefetch: entry.prefetch,
				idleHold: entry.idleHold,
				idleIn: this.#idleIn(entry, now),
				settled: this.settled(id),
				reel: entry.reel?.diagnostics ?? null
			};
		}
		return out;
	}

	#idleIn(entry: Entry, now: number): number | null {
		if (this.#idleReleaseMs <= 0 || entry.awaySince === null) return null;
		if (entry.state !== 'opening' && entry.state !== 'ready') return null;
		return Math.max(0, this.#idleReleaseMs - (now - entry.awaySince));
	}

	/**
	 * Dispose every decoder and forget every reel and listener, without `release` events. The
	 * session is left open.
	 */
	dispose(): void {
		if (this.#disposed) return;
		this.#disposed = true;
		this.#visibility?.removeEventListener('visibilitychange', this.#onVisibility);
		this.#stopWorkerLost();
		for (const entry of this.#entries.values()) this.#release(entry, false);
		this.#entries.clear();
		for (const set of Object.values(this.#listeners)) set.clear();
	}

	#arm(entry: Entry): void {
		if (entry.state !== 'idle' || this.#disposed) return;
		const spec = entry.spec;
		const reel = this.#session.open(spec.url, {
			onFrame: (frame, index, header) => entry.sink?.(frame, index, header),
			onProgress: spec.onProgress,
			hardwareAcceleration: spec.hardwareAcceleration,
			backwardSeek: spec.backwardSeek,
			keepFrames: spec.keepFrames,
			initialProgress: entry.progress
		});
		entry.reel = reel;
		entry.state = 'opening';
		entry.awaySince = entry.distance > 0 ? this.#now() : null;
		entry.prefetch = 'done';
		this.#emit('arm', spec.id, reel);
		reel.ready.then(
			() => {
				if (entry.reel !== reel) return;
				entry.state = 'ready';
				this.#emit('ready', spec.id, reel);
			},
			(error: unknown) => {
				if (entry.reel !== reel) return;
				reel.dispose();
				entry.reel = null;
				entry.state = 'failed';
				this.#planDirty = true;
				this.#emit('fail', spec.id, error instanceof Error ? error : new Error(String(error)));
			}
		);
	}

	#release(entry: Entry, notify = true): void {
		const reel = entry.reel;
		entry.reel = null;
		entry.awaySince = null;
		if (entry.state === 'opening' || entry.state === 'ready') entry.state = 'idle';
		reel?.dispose();
		if (reel && notify) this.#emit('release', entry.spec.id, reel);
	}

	#prefetchNext(now: number): void {
		if (this.#prefetching) return;
		let best: Entry | null = null;
		for (const entry of this.#entries.values()) {
			if (entry.prefetch !== 'idle' || entry.state !== 'idle') continue;
			if (this.#session.isCached(entry.spec.url)) {
				entry.prefetch = 'done';
				continue;
			}
			if (entry.retryAt !== null && now < entry.retryAt) continue;
			if (!best || entry.distance < best.distance) best = entry;
		}
		if (!best || best.distance > this.#prefetchReach) return;
		const target = best;
		const url = target.spec.url;
		target.prefetch = 'loading';
		this.#prefetching = true;
		this.#session
			.prefetch(url)
			.then(() => {
				target.prefetch = 'done';
				target.backoff = 0;
				target.retryAt = null;
			})
			.catch((error: unknown) => {
				target.prefetch = 'idle';
				target.backoff = Math.min(target.backoff * 2 || RETRY_FIRST_MS, RETRY_MAX_MS);
				target.retryAt = this.#now() + target.backoff;
				if (this.#disposed || this.#warned.has(url)) return;
				this.#warned.add(url);
				const reason = error instanceof Error ? error.message : String(error);
				log(this.#session.logger, 'warn', 'W15', url, reason);
			})
			.finally(() => {
				this.#prefetching = false;
			});
	}

	#onWorkerLost = (): void => {
		if (this.#disposed) return;
		for (const entry of this.#entries.values()) {
			if (!entry.reel && entry.prefetch === 'done') entry.prefetch = 'idle';
			entry.backoff = 0;
			entry.retryAt = null;
		}
		this.#planDirty = true;
	};

	#onVisibility = (): void => {
		if (this.#disposed || !this.#visibility) return;
		if (this.#visibility.hidden) {
			this.#hiddenAt = this.#now();
			return;
		}
		const hidden = this.#hiddenAt;
		this.#hiddenAt = null;
		if (
			hidden !== null &&
			this.#hiddenReleaseMs > 0 &&
			this.#now() - hidden >= this.#hiddenReleaseMs
		) {
			this.releaseAll();
		}
	};

	#emit(event: PoolEvent, id: string, detail?: unknown): void {
		for (const fn of [...this.#listeners[event]]) fn(id, detail);
	}
}
