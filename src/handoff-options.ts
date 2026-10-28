import type { ReelCodec, ReelOrientation } from './manifest';

export interface HandoffStartOptions {
	/** URL of the ladder (`manifest.json`). */
	manifest: string;
	/** Where the reel files live. Default: the manifest's directory, unless that is the site root. */
	base?: string;
	/** Reel id. Default: the first in the manifest. */
	reel?: string;
	/** Skip probing and use these. */
	codecs?: ReelCodec[];
	/** Cap on the rung's width, whatever the viewport asks for. See `PickOptions.maxWidth`. */
	maxWidth?: number;
	/** Override the viewport-derived orientation outright. */
	orientation?: ReelOrientation;
	/** Override what `suggestTarget` reads from the window. */
	env?: { width?: number; height?: number; touch?: boolean; saveData?: boolean };
	/** Do nothing under `prefers-reduced-motion: reduce`. Default true. */
	respectReducedMotion?: boolean;
	/** Do nothing on save-data / 2g connections. Default true. */
	respectSaveData?: boolean;
	/**
	 * Suffix length of the header range request, in bytes. Must equal the session's `tailBytes`, or
	 * the adopted reel downloads whole before it shows a frame. Default 65536.
	 */
	tailBytes?: number;
	/** Bound on the codec probes, ms. Default 2500. */
	timeoutMs?: number;
	/**
	 * Skip the fetch when the session's persistent store already holds the file. Default true: the
	 * Cache API under `'scrubreel'`, the session's default. A string names another cache; `false`
	 * never looks.
	 */
	persist?: boolean | string;
}
