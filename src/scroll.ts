import type { ProgressTarget } from './handle';

export interface SectionProgressOptions {
	/**
	 * What scrolls. Default `window`. An element scroller must have its top edge at the window's
	 * top: only its height is read, and the position is measured from the window.
	 */
	scroller?: Window | Element;
	/** Viewport height to measure against. Default the scroller's. */
	viewportHeight?: number;
}

/**
 * Where the viewport is through an element: 0 when the element's top reaches
 * the viewport's top, 1 when its bottom reaches the viewport's bottom. An
 * element no taller than the viewport has no travel: it reads 0 until its top
 * passes the viewport's top, then 1. For a pinned section, make the element
 * the pin's full travel (the section plus its pin spacing).
 */
export function sectionProgress(element: Element, options: SectionProgressOptions = {}): number {
	const box = element.getBoundingClientRect();
	const scroller = options.scroller ?? (typeof window === 'undefined' ? null : window);
	const viewport =
		options.viewportHeight ??
		(scroller && 'innerHeight' in scroller
			? scroller.innerHeight
			: (scroller as Element | null)?.clientHeight) ??
		0;
	const travel = box.height - viewport;
	if (travel <= 0) return box.top <= 0 ? 1 : 0;
	const p = -box.top / travel;
	return p <= 0 ? 0 : p > 1 ? 1 : p;
}

/** Seconds the picture takes to catch up to the scroll position. */
export const DEFAULT_SMOOTH = 0.35;

/** How near the scroll position, as progress, the picture comes before it lands there. */
export const DEFAULT_SETTLE = 1e-4;

const MAX_STEP = 0.1;

export interface SmoothOptions {
	/**
	 * Seconds for the picture to catch up to the scroll position. `false` drives raw: one
	 * `setProgress` per scroll event. Default `DEFAULT_SMOOTH`, or raw while the visitor asks for
	 * reduced motion: asked at each request, so a change mid-session is taken at once.
	 */
	smooth?: number | false;
	/**
	 * How near the scroll position the picture comes, as progress, before it lands there and stops
	 * asking for animation frames. Default `DEFAULT_SETTLE`, as is anything not above 0. A reel
	 * shows whole frames, so a quarter of one, `0.25 / (frameCount - 1)`, lands on the same frame
	 * sooner.
	 */
	settle?: number;
}

export interface Smoother {
	/** Ease toward `progress`. */
	to(progress: number): void;
	/** Arrive at `progress` now: a resize, a first paint, a handover. */
	set(progress: number): void;
	/** Where the picture is being driven, which lags `to` while easing. */
	readonly progress: number;
	stop(): void;
}

/**
 * Ease a 0..1 progress toward the value last given to `to`, calling `apply` on each animation
 * frame until it arrives. A settled smoother makes no calls. Without `requestAnimationFrame` every
 * request lands at once.
 */
export function smoothProgress(
	apply: (progress: number) => void,
	options: SmoothOptions = {}
): Smoother {
	const animated = typeof requestAnimationFrame === 'function';
	const reduced =
		options.smooth === undefined && typeof matchMedia === 'function'
			? matchMedia('(prefers-reduced-motion: reduce)')
			: null;
	const tauOf = () => {
		const seconds =
			options.smooth === undefined ? (reduced?.matches ? 0 : DEFAULT_SMOOTH) : options.smooth;
		return !animated || seconds === false || seconds <= 0 ? 0 : seconds / 3;
	};
	let tau = tauOf();
	const settle =
		options.settle !== undefined && options.settle > 0 ? options.settle : DEFAULT_SETTLE;
	const still = Math.min(settle, DEFAULT_SETTLE);
	let current = 0;
	let target = 0;
	let frame: number | null = null;
	let last = 0;

	const cancel = () => {
		if (frame !== null) cancelAnimationFrame(frame);
		frame = null;
	};
	const arrive = (progress: number) => {
		current = progress;
		apply(progress);
	};
	const tick = (now: number) => {
		frame = null;
		const step = Math.min((now - last) / 1000, MAX_STEP);
		last = now;
		const gap = target - current;
		if (Math.abs(gap) < settle) {
			arrive(target);
			return;
		}
		arrive(current + gap * (1 - Math.exp(-step / tau)));
		frame = requestAnimationFrame(tick);
	};

	return {
		to(progress) {
			target = progress;
			tau = tauOf();
			if (!tau) {
				cancel();
				arrive(progress);
				return;
			}
			if (frame !== null || Math.abs(target - current) < still) return;
			last = performance.now();
			frame = requestAnimationFrame(tick);
		},
		set(progress) {
			cancel();
			target = progress;
			arrive(progress);
		},
		get progress() {
			return current;
		},
		stop: cancel
	};
}

export interface BindScrollOptions extends SectionProgressOptions, SmoothOptions {
	/** Override the progress measurement. */
	progress?: (element: Element) => number;
}

/**
 * Drive a reel from native scrolling: a passive listener on the scroller and
 * on resize, measuring `sectionProgress(element)`. Returns an unbind function.
 * Lenis and other smooth scrollers that move the window work as-is; for one
 * with its own event, call `reel.setProgress(sectionProgress(el))` from it.
 *
 * Takes anything with a `setProgress`, so a pooled reel is bound the same way:
 * `bindScroll(pool.target(id), element)`.
 *
 * Progress is smoothed by default; pass `smooth: false` for raw. The position
 * at binding, and after each resize, is applied at once.
 */
export function bindScroll(
	reel: ProgressTarget,
	element: Element,
	options: BindScrollOptions = {}
): () => void {
	const scroller = options.scroller ?? window;
	const measure = options.progress ?? ((el: Element) => sectionProgress(el, options));
	const smoother = smoothProgress((p) => reel.setProgress(p), options);
	const update = () => smoother.to(measure(element));
	const relayout = () => smoother.set(measure(element));
	scroller.addEventListener('scroll', update, { passive: true });
	window.addEventListener('resize', relayout);
	relayout();
	return () => {
		smoother.stop();
		scroller.removeEventListener('scroll', update);
		window.removeEventListener('resize', relayout);
	};
}

/**
 * The ScrollTrigger callbacks a reel needs:
 * `ScrollTrigger.create({ trigger, pin: true, ...scrollTriggerVars(reel) })`. `onUpdate` eases
 * toward the trigger's progress, `onRefresh` lands on it at once, and `onKill` cancels the ease.
 *
 * The trigger's `scrub` does not reach these callbacks: it retimes only an animation attached to
 * the trigger. They get the scroll's own progress, and this smooths it. Pass `smooth: false` for
 * raw.
 *
 * Takes anything with a `setProgress`, `pool.target(id)` included.
 */
export function scrollTriggerVars(
	reel: ProgressTarget,
	options: SmoothOptions = {}
): {
	onUpdate: (self: { progress: number }) => void;
	onRefresh: (self: { progress: number }) => void;
	onKill: () => void;
} {
	const smoother = smoothProgress((p) => reel.setProgress(p), options);
	return {
		onUpdate: (self) => smoother.to(self.progress),
		onRefresh: (self) => smoother.set(self.progress),
		onKill: () => smoother.stop()
	};
}
