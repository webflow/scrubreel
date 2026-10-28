/**
 * Pointer and wheel scrubbing over a picture: the driver for a reel that has no
 * scroll of its own. A preview box is as good a place to scrub from as a
 * scrollbar, and it is the only way to feel what a reel does under the hand.
 */
export interface DragScrub {
	/** Move to `progress` without a gesture: a load handing back to the driver. */
	set(progress: number): void;
	readonly progress: number;
	stop(): void;
}

export function dragScrub(
	stage: HTMLElement,
	apply: (progress: number) => void,
	initial = 0
): DragScrub {
	let progress = initial;
	const to = (next: number) => {
		progress = Math.min(1, Math.max(0, next));
		apply(progress);
	};

	let dragging: { x: number; from: number } | null = null;
	const down = (e: PointerEvent) => {
		dragging = { x: e.clientX, from: progress };
		stage.setPointerCapture(e.pointerId);
	};
	const move = (e: PointerEvent) => {
		if (!dragging) return;
		to(dragging.from + (e.clientX - dragging.x) / stage.clientWidth);
	};
	const up = () => (dragging = null);
	const wheel = (e: WheelEvent) => {
		// A wheel that would push past either end is the page's: a reel parked
		// on its last frame must not swallow the scroll that leaves it.
		if ((e.deltaY > 0 && progress >= 1) || (e.deltaY < 0 && progress <= 0)) return;
		e.preventDefault();
		to(progress + e.deltaY / 2000);
	};
	stage.addEventListener('pointerdown', down);
	stage.addEventListener('pointermove', move);
	stage.addEventListener('pointerup', up);
	stage.addEventListener('wheel', wheel, { passive: false });
	stage.classList.add('scrubbable');

	return {
		set: to,
		get progress() {
			return progress;
		},
		stop() {
			stage.removeEventListener('pointerdown', down);
			stage.removeEventListener('pointermove', move);
			stage.removeEventListener('pointerup', up);
			stage.removeEventListener('wheel', wheel);
			stage.classList.remove('scrubbable');
		}
	};
}
