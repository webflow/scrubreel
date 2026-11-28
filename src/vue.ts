import {
	defineComponent,
	h,
	onBeforeUnmount,
	onMounted,
	ref,
	shallowRef,
	toValue,
	watch,
	type MaybeRefOrGetter,
	type PropType,
	type Ref,
	type ShallowRef
} from 'vue';
import { session as defaultSession } from './default-session';
import type { Reel, ReelOptions, ReelState } from './handle';
import { poolFrom } from './internal/pooled';
import type { ReelPool } from './pool';
import type { Scrubreel } from './scrubreel';
import type { ReelSession } from './session';
import { createCanvasSink, type CanvasFit, type CanvasSink } from './sink';

/**
 * Of the inherited `ReelOptions`, only `initialProgress`, `hardwareAcceleration`, `backwardSeek`
 * and `keepFrames` are used, and only when the composable opens `url` itself.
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
	/** Let a `ReelPool` own the decoder; this composable owns only the canvas. Needs `reelId`. */
	pool?: ReelPool;
	/** Which reel in `pool` or `reels`. Optional when `reels` holds exactly one. */
	reelId?: string;
	/**
	 * The page's `Scrubreel`. It owns the pick and the decoder; this composable owns only the
	 * canvas. Pass it or `pool`, not both.
	 */
	reels?: Scrubreel;
}

export interface UseReelResult {
	/**
	 * Bind to a `<canvas ref>`. Size the canvas with CSS: its `width` and `height` are set from its
	 * CSS box, and an unstyled canvas grows without limit on a dense screen.
	 */
	canvasRef: Ref<HTMLCanvasElement | null>;
	/** The live handle. null until one opens, and while a pooled reel holds no decoder. */
	reel: ShallowRef<Reel | null>;
	/** `'idle'` while no reel is open. */
	state: Ref<ReelState | 'idle'>;
	/** 0..1. A pool remembers it while the reel holds no decoder. */
	setProgress: (progress: number) => void;
	/** Ignored while no reel is open. */
	setFrame: (frame: number) => void;
}

/**
 * Draw a reel on the canvas bound to `canvasRef`. The composable opens `url` on mount, re-opens
 * it when the canvas arrives (a ref inside a `v-if`) or when anything its options getter reads
 * changes, `initialProgress` included, and disposes it on unmount. With `pool` or `reels` it
 * attaches to their reel instead.
 */
export function useReel(options: MaybeRefOrGetter<UseReelOptions>): UseReelResult {
	const canvasRef = ref<HTMLCanvasElement | null>(null);
	const reel = shallowRef<Reel | null>(null);
	const state = ref<ReelState | 'idle'>('idle');
	let sink: CanvasSink | null = null;
	let observer: ResizeObserver | null = null;
	let offState: (() => void) | null = null;
	let offPool: Array<() => void> = [];
	let detach: (() => void) | null = null;
	let pooled = false;

	const close = () => {
		observer?.disconnect();
		observer = null;
		offState?.();
		offState = null;
		for (const off of offPool) off();
		offPool = [];
		detach?.();
		detach = null;
		if (!pooled) reel.value?.dispose();
		pooled = false;
		reel.value = null;
		sink?.dispose();
		sink = null;
		state.value = 'idle';
	};

	const open = () => {
		close();
		const o = toValue(options);
		const canvas = canvasRef.value;
		if (!canvas) return;
		const makeSink = (): CanvasSink => createCanvasSink(canvas, { fit: o.fit });

		const footing = poolFrom(o);
		if (footing) {
			const { pool, reelId } = footing;
			pooled = true;
			sink = makeSink();
			const attached = footing.attach(sink.onFrame);
			detach = () => attached.dispose();
			const sync = (id: string) => {
				if (id !== reelId) return;
				reel.value = pool.reel(reelId);
				state.value = pool.state(reelId);
			};
			sync(reelId);
			offPool = [
				pool.on('arm', sync),
				pool.on('ready', sync),
				pool.on('release', sync),
				pool.on('fail', sync)
			];
			observer = new ResizeObserver(() => {
				if (sink?.resize()) pool.reel(reelId)?.repaint();
			});
			observer.observe(canvas);
			return;
		}

		if (!o.url) return;
		sink = makeSink();
		const opened = (o.session ?? defaultSession()).open(o.url, {
			onFrame: sink.onFrame,
			initialProgress: o.initialProgress,
			hardwareAcceleration: o.hardwareAcceleration,
			backwardSeek: o.backwardSeek,
			keepFrames: o.keepFrames
		});
		reel.value = opened;
		state.value = opened.state;
		offState = opened.on('state', (s) => {
			state.value = s;
		});
		observer = new ResizeObserver(() => {
			if (sink?.resize()) opened.repaint();
		});
		observer.observe(canvas);
	};

	onMounted(open);
	watch(
		() => {
			const o = toValue(options);
			return [
				canvasRef.value,
				o.url,
				o.fit,
				o.session,
				o.hardwareAcceleration,
				o.backwardSeek,
				o.keepFrames,
				o.pool,
				o.reels,
				o.reelId
			];
		},
		open,
		{ flush: 'post' }
	);
	onBeforeUnmount(close);

	return {
		canvasRef,
		reel,
		state,
		setProgress: (p) => {
			const footing = poolFrom(toValue(options));
			if (footing) footing.setProgress(p);
			else reel.value?.setProgress(p);
		},
		setFrame: (f) => reel.value?.setFrame(f)
	};
}

/**
 * A canvas that shows `url` at `progress`. Emits `ready` with the handle. Size it with CSS (`style`
 * or `class`).
 */
export const ScrubReel = defineComponent({
	name: 'ScrubReel',
	props: {
		url: { type: String as PropType<string | null>, default: null },
		/**
		 * 0..1; applied whenever it changes. Unless `initialProgress` is also given, each change
		 * re-opens a reel the component opened from `url`.
		 */
		progress: { type: Number },
		fit: { type: String as PropType<CanvasFit> },
		initialProgress: { type: Number },
		session: { type: Object as PropType<ReelSession> },
		/** Hand the decoder to a pool; this component owns only the canvas. */
		pool: { type: Object as PropType<ReelPool> },
		/** The page's `Scrubreel`; this component owns only the canvas. */
		reels: { type: Object as PropType<Scrubreel> },
		/** Which reel in `pool` or `reels`. Optional when `reels` holds exactly one. */
		reelId: { type: String }
	},
	emits: {
		ready: (reel: Reel) => !!reel
	},
	setup(props, { emit }) {
		const { canvasRef, reel, setProgress } = useReel(() => ({
			url: props.url,
			fit: props.fit,
			initialProgress: props.initialProgress ?? props.progress,
			session: props.session,
			pool: props.pool,
			reels: props.reels,
			reelId: props.reelId
		}));
		watch(
			() => props.progress,
			(p) => {
				if (p !== undefined) setProgress(p);
			}
		);
		watch(reel, (opened) => {
			if (!opened) return;
			opened.ready.then(
				() => reel.value === opened && emit('ready', opened),
				() => {}
			);
		});
		return () => h('canvas', { ref: canvasRef });
	}
});
