import type { HandoffStartOptions } from './index.js';

declare global {
	/**
	 * Set by `@webflow/scrubreel/handoff` (`dist/handoff.js`) once a page inlines it: by hand, with a `?raw`
	 * import, or through `scrubreelHandoffPlugin`. An inline script then calls
	 * `scrubreelHandoff.start({ manifest, reel })`. See `docs/handoff.md`.
	 */
	// eslint-disable-next-line no-var
	var scrubreelHandoff: {
		/** Resolves with the URL it picked, or null when it picked none. Never rejects. */
		start(options: HandoffStartOptions): Promise<string | null>;
	};
}

export {};
