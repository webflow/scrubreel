import {
	createElement,
	useEffect,
	useRef,
	useState,
	type CSSProperties,
	type RefObject
} from 'react';
import type { Reel, ReelOptions, ReelState } from './handle';
import { session as defaultSession } from './default-session';
import { poolFrom } from './internal/pooled';
import type { ReelPool } from './pool';
import type { Scrubreel } from './scrubreel';
import type { ReelSession } from './session';
import { createCanvasSink, type CanvasFit, type CanvasSink } from './sink';

/**
 * Of the inherited `ReelOptions`, only `initialProgress`, `hardwareAcceleration`, `backwardSeek`
 * and `keepFrames` are used, and only when the hook opens `url` itself.
 */
export interface UseReelOptions extends Omit<ReelOptions, 'onFrame'> {
	/**
	 * The `.reel` URL; null opens nothing. Ignored when `pool` or `reels` supplies the reel: `pool`
	 * with a `reelId`, `reels` with one or holding exactly one. A `pool` given without a `reelId` is
	 * itself ignored.
	 */
	url?: string | null;
	/** Default 'cover'; 'contain' for a stacked alpha reel. */
	fit?: CanvasFit;
	/** The session to open `url` on. Default: the default session. */
	session?: ReelSession;
	/** Let a `ReelPool` own the decoder; this hook owns only the canvas. Needs `reelId`. */
	pool?: ReelPool;
	/** Which reel in `pool` or `reels`. Optional when `reels` holds exactly one. */
	reelId?: string;
	/**
	 * The page's `Scrubreel`. It owns the pick and the decoder; this hook owns only the canvas.
	 * Pass it or `pool`, not both.
	 */
	reels?: Scrubreel;
}

export interface UseReelResult {
	/**
	 * Attach to a `<canvas>` rendered on the first commit: one that appears later is not picked up.
	 * Size the canvas with CSS: its `width` and `height` are set from its CSS box, and an unstyled
	 * canvas grows without limit on a dense screen.
	 */
	canvasRef: RefObject<HTMLCanvasElement | null>;
	/** The live handle. null until one opens, and while a pooled reel holds no decoder. */
	reel: Reel | null;
	/** `'idle'` while no reel is open. */
	state: ReelState | 'idle';
	/** 0..1. A pool remembers it while the reel holds no decoder. */
	setProgress: (progress: number) => void;
	/** Ignored while no reel is open. */
	setFrame: (frame: number) => void;
}

/**
 * Draw a reel on the canvas `canvasRef` is attached to. The hook opens `url` on mount, re-opens
 * it when its options change and disposes it on unmount. With `pool` or `reels` it attaches to
 * their reel instead.
 */
export function useReel(options: UseReelOptions): UseReelResult {
	const canvasRef = useRef<HTMLCanvasElement | null>(null);
	const reelRef = useRef<Reel | null>(null);
	const [reel, setReel] = useState<Reel | null>(null);
	const [state, setState] = useState<ReelState | 'idle'>('idle');
	const {
		url,
		fit,
		session,
		initialProgress,
		hardwareAcceleration,
		backwardSeek,
		keepFrames,
		reels
	} = options;
	const footing = poolFrom(options);
	const pool = footing?.pool;
	const reelId = footing?.reelId;

	useEffect(() => {
		const canvas = canvasRef.current;
		if (!canvas) return;
		const makeSink = (): CanvasSink => createCanvasSink(canvas, { fit });

		if (footing) {
			const { pool, reelId } = footing;
			const sink = makeSink();
			const attached = footing.attach(sink.onFrame);
			const sync = (id: string) => {
				if (id !== reelId) return;
				const live = pool.reel(reelId);
				reelRef.current = live;
				setReel(live);
				setState(pool.state(reelId));
			};
			sync(reelId);
			const offs = [
				pool.on('arm', sync),
				pool.on('ready', sync),
				pool.on('release', sync),
				pool.on('fail', sync)
			];
			const observer = new ResizeObserver(() => {
				if (sink.resize()) pool.reel(reelId)?.repaint();
			});
			observer.observe(canvas);
			return () => {
				observer.disconnect();
				for (const off of offs) off();
				attached.dispose();
				sink.dispose();
				reelRef.current = null;
				setReel(null);
				setState('idle');
			};
		}

		if (!url) return;
		const sink = makeSink();
		const opened = (session ?? defaultSession()).open(url, {
			onFrame: sink.onFrame,
			initialProgress,
			hardwareAcceleration,
			backwardSeek,
			keepFrames
		});
		reelRef.current = opened;
		setReel(opened);
		setState(opened.state);
		const offState = opened.on('state', (s) => setState(s));
		const observer = new ResizeObserver(() => {
			if (sink.resize()) opened.repaint();
		});
		observer.observe(canvas);
		return () => {
			observer.disconnect();
			offState();
			opened.dispose();
			sink.dispose();
			reelRef.current = null;
			setReel(null);
			setState('idle');
		};
	}, [url, fit, session, hardwareAcceleration, backwardSeek, keepFrames, pool, reels, reelId]); // eslint-disable-line react-hooks/exhaustive-deps

	return {
		canvasRef,
		reel,
		state,
		setProgress: (p) => (footing ? footing.setProgress(p) : reelRef.current?.setProgress(p)),
		setFrame: (f) => reelRef.current?.setFrame(f)
	};
}

export interface ScrubReelProps extends UseReelOptions {
	/** 0..1; applied whenever it changes. */
	progress?: number;
	className?: string;
	style?: CSSProperties;
	onReady?: (reel: Reel) => void;
}

/** A canvas that shows `url` at `progress`. Size it with CSS (`style` or `className`). */
export function ScrubReel(props: ScrubReelProps) {
	const { progress, className, style, onReady, ...options } = props;
	const { canvasRef, reel, setProgress } = useReel(options);
	useEffect(() => {
		if (progress !== undefined) setProgress(progress);
	}, [progress, reel]); // eslint-disable-line react-hooks/exhaustive-deps
	useEffect(() => {
		if (!reel || !onReady) return;
		let live = true;
		reel.ready.then(
			() => live && onReady(reel),
			() => {}
		);
		return () => {
			live = false;
		};
	}, [reel]); // eslint-disable-line react-hooks/exhaustive-deps
	return createElement('canvas', { ref: canvasRef, className, style });
}
