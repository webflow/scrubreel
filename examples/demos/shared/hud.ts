/**
 * Redraw a HUD every animation frame from a function of lines. Returns a stop.
 * Written only when the text changes, so a HUD at rest is one the DOM never
 * hears from: nothing repaints while nothing moves.
 */
export function liveHud(element: HTMLElement, lines: () => string | string[]): () => void {
	let running = true;
	const tick = () => {
		if (!running) return;
		const out = lines();
		setText(element, Array.isArray(out) ? out.join('\n') : out);
		requestAnimationFrame(tick);
	};
	tick();
	return () => {
		running = false;
	};
}

/** Set an element's text only when it differs, so a live cell at rest never repaints. */
export function setText(element: HTMLElement, text: string): void {
	if (element.textContent !== text) element.textContent = text;
}

export const fmtBytes = (n: number) =>
	n >= 1e6 ? `${(n / 1e6).toFixed(2)} MB` : `${Math.round(n / 1000)} kB`;
