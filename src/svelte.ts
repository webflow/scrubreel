import type { Reel, ReelOptions } from './handle';
import { session as defaultSession } from './default-session';
import { poolFrom } from './internal/pooled';
import type { ReelPool } from './pool';
import type { Scrubreel } from './scrubreel';
import type { ReelSession } from './session';
import { createCanvasSink, type CanvasFit, type CanvasSink } from './sink';

/**
 * Of the inherited `ReelOptions`, only `hardwareAcceleration`, `backwardSeek` and `keepFrames`
 * are used, and only when the action opens `url` itself.
 */
export interface ScrubReelParams extends Omit<ReelOptions, 'onFrame' | 'initialProgress'> {
	/**
	 * The `.reel` URL. Ignored when `pool` or `reels` supplies the reel: `pool` with a `reelId`,
	 * `reels` with one or holding exactly one. A `pool` given without a `reelId` is itself ignored.
	 */
	url?: string;
	/** 0..1; applied on every update. A pool remembers it while the reel holds no decoder. */
	progress?: number;
	/** Default 'cover'; 'contain' for a stacked alpha reel. */
	fit?: CanvasFit;
	/** The session to open `url` on. Default: the default session. */
	session?: ReelSession;
	/** Let a `ReelPool` own the decoder; the action owns only the canvas. Needs `reelId`. */
	pool?: ReelPool;
	/** Which reel in `pool` or `reels`. Optional when `reels` holds exactly one. */
	reelId?: string;
	/**
	 * The page's `Scrubreel`. It owns the pick and the decoder; the action owns only the canvas.
	 * Pass it or `pool`, not both.
	 */
	reels?: Scrubreel;
	onReady?: (reel: Reel) => void;
	onError?: (error: Error) => void;
}

export interface ScrubReelAction {
	update(params: ScrubReelParams): void;
	destroy(): void;
	/** The live handle. null until one opens, and while a pooled reel holds no decoder. */
	readonly reel: Reel | null;
}

/**
 * A Svelte action for a `<canvas>`: `<canvas use:scrubReel={{ url, progress }}>`. It opens the
 * reel, draws to the canvas and follows `progress` through updates. A changed
 * `hardwareAcceleration`, `backwardSeek`, `keepFrames`, `onReady` or `onError` applies from the
 * next re-open.
 * Size the canvas with CSS: its `width` and `height` are set from its CSS box, and an unstyled
 * canvas grows without limit on a dense screen.
 */
export function scrubReel(node: HTMLCanvasElement, params: ScrubReelParams): ScrubReelAction {
	let current: ScrubReelParams = params;
	let reel: Reel | null = null;
	let sink: CanvasSink | null = null;
	let observer: ResizeObserver | null = null;
	let offPool: Array<() => void> = [];
	let detach: (() => void) | null = null;
	let pooled = false;

	const close = () => {
		observer?.disconnect();
		observer = null;
		for (const off of offPool) off();
		offPool = [];
		detach?.();
		detach = null;
		if (!pooled) reel?.dispose();
		pooled = false;
		reel = null;
		sink?.dispose();
		sink = null;
	};

	const open = () => {
		close();
		const {
			url,
			fit,
			session,
			onReady,
			onError,
			progress,
			hardwareAcceleration,
			backwardSeek,
			keepFrames
		} = current;
		const footing = poolFrom(current);
		sink = createCanvasSink(node, { fit });

		if (footing) {
			const { pool, reelId } = footing;
			pooled = true;
			const attached = footing.attach(sink.onFrame);
			detach = () => attached.dispose();
			const sync = (id: string) => {
				if (id !== reelId) return;
				reel = pool.reel(reelId);
			};
			sync(reelId);
			offPool = [
				pool.on('arm', sync),
				pool.on('release', sync),
				pool.on('fail', (id, error) => {
					sync(id);
					if (id === reelId) onError?.(error);
				}),
				pool.on('ready', (id, opened) => {
					sync(id);
					if (id === reelId) onReady?.(opened);
				})
			];
			observer = new ResizeObserver(() => {
				if (sink?.resize()) pool.reel(reelId)?.repaint();
			});
			observer.observe(node);
			if (progress !== undefined) footing.setProgress(progress);
			return;
		}

		if (!url) return;
		const opened = (session ?? defaultSession()).open(url, {
			onFrame: sink.onFrame,
			initialProgress: progress ?? 0,
			hardwareAcceleration,
			backwardSeek,
			keepFrames
		});
		reel = opened;
		observer = new ResizeObserver(() => {
			if (sink?.resize()) opened.repaint();
		});
		observer.observe(node);
		opened.ready.then(
			() => reel === opened && onReady?.(opened),
			(error) =>
				reel === opened && onError?.(error instanceof Error ? error : new Error(String(error)))
		);
	};

	open();
	return {
		get reel() {
			return reel;
		},
		update(next) {
			const reopen =
				next.url !== current.url ||
				next.fit !== current.fit ||
				next.session !== current.session ||
				next.pool !== current.pool ||
				next.reels !== current.reels ||
				next.reelId !== current.reelId;
			current = next;
			if (reopen) open();
			else if (next.progress === undefined) return;
			else {
				const footing = poolFrom(next);
				if (footing) footing.setProgress(next.progress);
				else reel?.setProgress(next.progress);
			}
		},
		destroy: close
	};
}
