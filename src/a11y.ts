import { markerRange } from './container';
import type { Reel } from './handle';
import { markerAt } from './markers';

/** The slice of `HTMLElement` that `attachKeyboard` is typed against, or a double in tests. */
export interface SliderElement {
	setAttribute(name: string, value: string): void;
	getAttribute(name: string): string | null;
	hasAttribute(name: string): boolean;
	removeAttribute(name: string): void;
	addEventListener(type: 'keydown', fn: (event: KeyboardLike) => void): void;
	removeEventListener(type: 'keydown', fn: (event: KeyboardLike) => void): void;
}

export interface KeyboardLike {
	key: string;
	shiftKey?: boolean;
	preventDefault(): void;
}

export interface KeyboardOptions {
	/** Frames per arrow press. Default 1. */
	step?: number;
	/** Fraction of the reel per Page Up/Down, or false to leave those keys alone. Default 0.1. */
	page?: number | false;
	/** Home and End jump to the ends. Default true. */
	ends?: boolean;
	/** Shift+arrow jumps to the next/previous marker start. Default true. */
	markers?: boolean;
	/** Wrap from the last frame to the first and back. Default false. */
	wrap?: boolean;
	/** `aria-label`. Default 'Scrub video'. */
	label?: string;
	/** `aria-valuetext` for a frame. Default: the marker at the frame, and a percentage. */
	valueText?: (reel: Reel, frame: number) => string;
}

/** The default `valueText`: `'dock, 42%'`, or `'42%'` where no marker is at or before the frame. */
export function defaultValueText(reel: Reel, frame: number): string {
	const n = reel.frameCount;
	const percent = n > 1 ? Math.round((frame / (n - 1)) * 100) : 0;
	const marker = markerAt(reel, frame);
	return marker ? `${marker.name}, ${percent}%` : `${percent}%`;
}

/**
 * Make `element` a keyboard-scrubbable slider for `reel`: arrows step frames,
 * Page Up/Down jump a fraction, Home/End the ends, Shift+arrows the markers.
 * Sets `role="slider"`, `aria-label` (replacing one already there),
 * `aria-orientation`, `aria-busy` while the reel opens, `tabindex` where
 * there is none, and the `aria-value*` attributes, kept current from the
 * reel's shown frame. Returns a detach function, which leaves `aria-label`
 * and `tabindex` in place.
 *
 * Every key is on by default. Pass `page: false` and `ends: false` when the
 * page already owns those keys.
 */
export function attachKeyboard(
	reel: Reel,
	element: SliderElement,
	options: KeyboardOptions = {}
): () => void {
	const step = options.step ?? 1;
	const page = options.page ?? 0.1;
	const useEnds = options.ends ?? true;
	const useMarkers = options.markers ?? true;
	const wrap = options.wrap ?? false;
	const valueText = options.valueText ?? defaultValueText;

	if (!element.hasAttribute('tabindex')) element.setAttribute('tabindex', '0');
	element.setAttribute('role', 'slider');
	element.setAttribute('aria-label', options.label ?? 'Scrub video');
	element.setAttribute('aria-valuemin', '0');
	element.setAttribute('aria-orientation', 'horizontal');

	const current = () => reel.requestedFrame ?? reel.shownFrame ?? 0;
	const reflect = (frame: number) => {
		element.setAttribute('aria-valuemax', String(Math.max(0, reel.frameCount - 1)));
		element.setAttribute('aria-valuenow', String(frame));
		element.setAttribute('aria-valuetext', valueText(reel, frame));
	};
	reflect(current());
	const offShown = reel.on('shown', reflect);
	const offState = reel.on('state', (state) => {
		if (state === 'ready') reflect(current());
		element.setAttribute('aria-busy', state === 'opening' ? 'true' : 'false');
	});

	const go = (frame: number) => {
		const max = Math.max(0, reel.frameCount - 1);
		let target = frame;
		if (wrap && max > 0) target = ((frame % (max + 1)) + max + 1) % (max + 1);
		else target = target < 0 ? 0 : target > max ? max : target;
		reel.setFrame(target);
		reflect(target);
	};
	const nextMarker = (from: number, direction: 1 | -1): number | null => {
		const starts = (reel.header?.markers ?? []).map((m) => markerRange(m)[0]);
		const candidates =
			direction > 0 ? starts.filter((s) => s > from) : starts.filter((s) => s < from);
		if (!candidates.length) return null;
		return direction > 0 ? Math.min(...candidates) : Math.max(...candidates);
	};

	const onKey = (event: KeyboardLike) => {
		const frame = current();
		const n = reel.frameCount;
		let target: number | null = null;
		switch (event.key) {
			case 'ArrowRight':
			case 'ArrowUp':
				target = useMarkers && event.shiftKey ? (nextMarker(frame, 1) ?? n - 1) : frame + step;
				break;
			case 'ArrowLeft':
			case 'ArrowDown':
				target = useMarkers && event.shiftKey ? (nextMarker(frame, -1) ?? 0) : frame - step;
				break;
			case 'PageUp':
				if (page === false) return;
				target = frame + Math.max(1, Math.round(page * n));
				break;
			case 'PageDown':
				if (page === false) return;
				target = frame - Math.max(1, Math.round(page * n));
				break;
			case 'Home':
				if (!useEnds) return;
				target = 0;
				break;
			case 'End':
				if (!useEnds) return;
				target = n - 1;
				break;
		}
		if (target === null) return;
		event.preventDefault();
		go(target);
	};
	element.addEventListener('keydown', onKey);

	return () => {
		element.removeEventListener('keydown', onKey);
		offShown();
		offState();
		for (const name of [
			'role',
			'aria-valuemin',
			'aria-valuemax',
			'aria-valuenow',
			'aria-valuetext',
			'aria-busy',
			'aria-orientation'
		]) {
			element.removeAttribute(name);
		}
	};
}

/** `prefers-reduced-motion: reduce`, false where it cannot be asked. */
export function prefersReducedMotion(): boolean {
	return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/** Subscribe to the preference changing. Returns an unsubscribe. */
export function onReducedMotionChange(fn: (reduced: boolean) => void): () => void {
	if (typeof matchMedia !== 'function') return () => {};
	const query = matchMedia('(prefers-reduced-motion: reduce)');
	const handler = (event: MediaQueryListEvent) => fn(event.matches);
	query.addEventListener('change', handler);
	return () => query.removeEventListener('change', handler);
}
