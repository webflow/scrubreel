import type { ProgressTarget, Reel, ReelOptions } from './handle';
import { consoleLogger, fail, log, ReelError, type ReelLogger } from './log';
import type { ReelCodec, ReelManifest } from './manifest';
import { pickReel, type PickedReel, type PickReelOptions } from './pick';
import { DEFAULT_MAX_ACTIVE, ReelPool, type PoolHandle, type ReelPoolOptions } from './pool';
import { createCanvasSink, loadWebGLSink, type CanvasSink, type CanvasSinkOptions } from './sink';

/** A selector, an element, or a list of elements. */
export type ElementSource = string | Element | Iterable<Element>;

/** One reel: an id from the manifest, or the whole description of one. */
export type ReelInput = string | ScrubreelReel;

export interface ScrubreelReel {
	/**
	 * The manifest entry to pick, and the name this reel answers to. Without one, the manifest's
	 * first reel is picked, and the reel answers to its index in `reels`, as a string.
	 */
	id?: string;
	/** A `.reel` URL to open directly, instead of picking from a manifest. */
	url?: string;
	/**
	 * This reel's box: a selector or an element, used in place of the box the page's `wrapper`
	 * gives it. A selector that matches nothing warns and leaves that box in place. Prefer it when
	 * a page holds several reels.
	 */
	wrapper?: string | Element;
	/**
	 * Take the frames yourself: a WebGL texture, a three.js material, a framework component. The
	 * box is then left alone: no canvas is made and its `<img>` is not managed. The frame is closed
	 * the instant this returns: read `ReelOptions.onFrame` before writing one.
	 */
	onFrame?: ReelOptions['onFrame'];
	/**
	 * What this reel's distance is measured from: a selector or an element. Default: the reel's own
	 * box. Give one to a reel with no box, naming the element that stands for it on the page.
	 */
	section?: string | Element;
	/** The frame it first shows, 0..1. Default 0. */
	progress?: number;
	/** Pick options for this reel, merged over the page's `pick`. */
	pick?: PickReelOptions;
	/**
	 * Sink options for this reel's canvas, merged over the page's. Ignored when the page's `sink`
	 * is a function.
	 */
	sink?: CanvasSinkOptions;
}

export interface ScrubreelOptions extends ReelPoolOptions {
	/**
	 * Where the pictures go: one box per reel, in the reels' own order. Any other count but zero
	 * throws; a selector that matches nothing warns. For several reels, prefer a `wrapper` on each.
	 *
	 * A `<canvas>` already in the box is drawn on, and is neither styled nor removed on `dispose`.
	 * Size it with CSS: the built-in sink sets its `width` and `height` from its CSS box. Otherwise
	 * one is made and stretched to fill. An `<img>` in the box is the poster: it is given the
	 * picked poster unless it has a `src`, and is hidden on the first frame. A reel without a box
	 * draws nowhere, which is right only for a renderer taking the frames itself.
	 */
	wrapper?: ElementSource;
	/** The reels: one id, a list of ids, or a description each. Two with the same id throw. */
	reels: ReelInput | ReelInput[];
	/**
	 * The ladder every reel without a `url` is picked from: the URL of a `manifest.json`, or the
	 * object that file holds, in which case nothing is fetched. Throws without one if any reel
	 * lacks a `url`.
	 *
	 * A URL names a directory, and the ladder's `file` and poster paths resolve against it. An
	 * object names none, so those paths resolve against the page: say where the files live with
	 * `pick: { base: '/reels/' }`, or write the ladder with absolute paths.
	 */
	manifest?: string | ReelManifest;
	/** Narrow every pick: a codec to pin, a rung to cap. */
	pick?: PickReelOptions;
	/**
	 * How a canvas is drawn to. An options object tunes the built-in sink, which takes its context
	 * on the first frame: 2D for an ordinary reel, WebGL for a stacked alpha one, whose matte it
	 * turns back into transparency. A function supplies a sink of your own instead.
	 */
	sink?: CanvasSinkOptions | ((canvas: HTMLCanvasElement) => CanvasSink);
	/**
	 * False to measure distances yourself and drive `update`. Default true: each reel's box is
	 * measured every animation frame. A reel with neither a box nor a `section` measures 0, which
	 * reads as on screen: give those a `section` once there are more of them than `maxActive`.
	 */
	measure?: boolean;
	/**
	 * Where this object's own warnings go. `null` silences them. Default: console. The session logs
	 * through `SessionOptions.logger`.
	 */
	logger?: ReelLogger | null;
}

interface Entry {
	key: string;
	input: ScrubreelReel;
	box: Element | null;
	section: Element | null;
	made: HTMLCanvasElement | null;
	sink: CanvasSink | null;
	poster: HTMLImageElement | null;
	observer: ResizeObserver | null;
	base: ReelOptions['onFrame'] | null;
	attached: ReelOptions['onFrame'] | null;
	handle: PoolHandle | null;
	picked: PickedReel | null;
	refused: Set<ReelCodec>;
	added: boolean;
	progress: number;
	watching: Array<() => void>;
}

/**
 * How far `element` is above or below the viewport, in pixels, and 0 while any part of it is on
 * screen. The distance `Scrubreel` measures for each reel. Vertical only: an element off to the
 * side, or one with no box (`display: none`), also measures 0.
 */
export function distanceToViewport(element: Element): number {
	const box = element.getBoundingClientRect();
	const height = typeof innerHeight === 'number' ? innerHeight : 0;
	if (box.bottom >= 0 && box.top <= height) return 0;
	return box.top > height ? box.top - height : -box.bottom;
}

function toElements(from: ElementSource | undefined): Element[] {
	if (from == null) return [];
	if (typeof from === 'string') {
		return typeof document === 'undefined' ? [] : Array.from(document.querySelectorAll(from));
	}
	return 'nodeType' in from ? [from as Element] : Array.from(from as Iterable<Element>);
}

function normalize(reels: ReelInput | ReelInput[]): ScrubreelReel[] {
	const list = Array.isArray(reels) ? reels : [reels];
	return list.map((one) => (typeof one === 'string' ? { id: one } : one));
}

/**
 * The whole pipeline behind one constructor. For each reel it picks the rung for this browser and
 * viewport from the manifest, opens it, draws its frames on a canvas in the reel's box, hides the
 * poster on the first frame, and repaints when the box changes size.
 *
 * ```js
 * new Scrubreel({ wrapper: '#hero', reels: 'hero', manifest: '/reels/manifest.json' });
 * ```
 *
 * One reel or many, the call is the same. At most `maxActive` reels hold a decoder at a time
 * (`pool.prime` adds one outside that count). A reel is opened as the visitor nears it, and released when it is far away or has been out of view
 * for `idleReleaseMs`; it keeps its last pixels. Drive a reel with `setProgress`, or hand
 * `target(id)` to a scroll adapter.
 *
 * The constructor returns at once. A consumer attached or a progress set before its reel exists is
 * held and applied when it does, as is a cue from `@webflow/scrubreel/cues`. Await `ready` to wait for the
 * picks. A method's `id` may be omitted while this holds one reel; among several, omitting it
 * throws.
 *
 * Nothing touches `window`, `Worker` or `VideoDecoder` at import time: safe to import under SSR.
 */
export class Scrubreel {
	/**
	 * Resolves once every pick has landed and every decodable reel is in the pool. A reel with no
	 * rung this browser decodes resolves too: it never opens, and its poster stays. Rejects if a
	 * manifest cannot be loaded or an id is not in it, which is also logged as an error.
	 */
	readonly ready: Promise<void>;

	#pool: ReelPool;
	#entries = new Map<string, Entry>();
	#order: string[] = [];
	#offs: Array<() => void> = [];
	#logger: ReelLogger | null;
	#ladder: string | ReelManifest;
	#pick: PickReelOptions | undefined;
	#sinkFor: (canvas: HTMLCanvasElement, own?: CanvasSinkOptions) => CanvasSink;
	#manual: boolean;
	#frame = 0;
	#disposed = false;

	constructor(options: ScrubreelOptions) {
		const { wrapper, reels, manifest, pick, sink, measure, logger, ...pool } = options;
		const list = normalize(reels);

		const keys = list.map((input, index) => input.id ?? String(index));
		const clash = keys.find((key, i) => keys.indexOf(key) !== i);
		if (clash !== undefined) throw fail('E12', clash);
		const unpickable = manifest === undefined ? list.findIndex((input) => !input.url) : -1;
		if (unpickable >= 0) throw fail('E13', keys[unpickable]);
		const ladder = manifest as string | ReelManifest;
		this.#ladder = ladder;
		this.#pick = pick;
		const boxes = toElements(wrapper);
		if (boxes.length > 0 && boxes.length !== list.length) {
			throw fail('E14', boxes.length, list.length);
		}

		this.#logger = logger === undefined ? consoleLogger : logger;
		if (typeof wrapper === 'string' && boxes.length === 0 && typeof document !== 'undefined') {
			log(this.#logger, 'warn', 'W8', wrapper);
		}
		this.#sinkFor = (canvas, own) =>
			typeof sink === 'function' ? sink(canvas) : createCanvasSink(canvas, { ...sink, ...own });

		this.#manual = measure === false;
		this.#pool = new ReelPool([], pool);

		this.#offs.push(
			this.#pool.on('arm', (id, reel) => {
				const entry = this.#entries.get(id);
				if (!entry) return;
				const poster = entry.poster;
				if (poster) {
					entry.watching.push(
						reel.on('shown', () => {
							if (!poster.hidden) poster.hidden = true;
						})
					);
				}
			}),
			this.#pool.on('release', (id) => {
				const entry = this.#entries.get(id);
				if (!entry) return;
				for (const off of entry.watching) off();
				entry.watching.length = 0;
			}),
			this.#pool.on('fail', (id, error) => {
				const entry = this.#entries.get(id);
				if (entry && error instanceof ReelError && error.code === 'E5') this.#repick(entry);
			})
		);

		const picking: Array<Promise<unknown>> = [];
		list.forEach((input, index) => {
			const key = keys[index];
			const own = toElements(input.wrapper);
			const sections = toElements(input.section);
			if (typeof document !== 'undefined') {
				if (typeof input.wrapper === 'string' && own.length === 0) {
					log(this.#logger, 'warn', boxes[index] ? 'W9' : 'W10', input.wrapper, key);
				}
				if (typeof input.section === 'string' && sections.length === 0) {
					log(this.#logger, 'warn', 'W11', input.section, key);
				}
			}
			const entry: Entry = {
				key,
				input,
				box: own[0] ?? boxes[index] ?? null,
				section: sections[0] ?? null,
				made: null,
				sink: null,
				poster: null,
				observer: null,
				base: null,
				attached: null,
				handle: null,
				picked: null,
				refused: new Set(),
				added: false,
				progress: input.progress ?? 0,
				watching: []
			};
			this.#entries.set(key, entry);
			this.#order.push(key);
			this.#draw(entry);
			if (input.url) this.#add(entry, input.url);
			else {
				picking.push(
					pickReel(ladder, input.id, { ...pick, ...input.pick }).then((picked) => {
						entry.picked = picked;
						if (this.#disposed) return;
						if (entry.poster && !entry.poster.getAttribute('src')) {
							entry.poster.src = picked.poster;
						}
						if (picked.variant?.alpha === 'stacked' && entry.sink && typeof sink !== 'function') {
							void loadWebGLSink().catch(() => {});
						}
						if (picked.url) this.#add(entry, picked.url);
					})
				);
			}
		});

		const unmeasured = [...this.#entries.values()].filter((e) => !e.section && !e.box);
		const budget = options.maxActive ?? DEFAULT_MAX_ACTIVE;
		if (unmeasured.length > budget) {
			log(this.#logger, 'warn', 'W12', unmeasured.map((e) => e.key).join(','), budget);
		}

		this.ready = Promise.all(picking).then(() => undefined);
		this.ready.catch((error: unknown) => {
			if (!this.#disposed) {
				log(this.#logger, 'error', 'W13', error);
			}
		});

		if (!this.#manual) this.#loop();
	}

	/** The reel ids, in the order they were given. */
	get ids(): readonly string[] {
		return this.#order;
	}

	/** The pool underneath, for its diagnostics, its events, and `prime`. */
	get pool(): ReelPool {
		return this.#pool;
	}

	/**
	 * Point a reel's frames at a renderer this cannot draw for: a WebGL texture, a three.js
	 * material, a framework component owning its own canvas. Returns a `setProgress` for the scroll
	 * adapters; `dispose` on it hands the frames back, from the next request on. With a `wrapper`
	 * there is nothing to attach.
	 */
	attach(onFrame: ReelOptions['onFrame']): PoolHandle;
	attach(id: string, onFrame: ReelOptions['onFrame']): PoolHandle;
	attach(a: string | ReelOptions['onFrame'], b?: ReelOptions['onFrame']): PoolHandle {
		const key = typeof a === 'string' ? this.#key(a) : this.#key();
		const onFrame = (typeof a === 'string' ? b : a) as ReelOptions['onFrame'];
		const entry = this.#entry(key);
		entry.attached = onFrame;
		if (entry.added) entry.handle = this.#pool.attach(key, onFrame);
		const self = this;
		return {
			setProgress: (progress) => self.setProgress(key, progress),
			get reel() {
				return self.#pool.reel(key);
			},
			dispose() {
				if (entry.attached !== onFrame) return;
				entry.attached = null;
				entry.handle?.dispose();
				entry.handle = null;
			}
		};
	}

	/** A `setProgress`-shaped handle for one reel: `bindScroll(reels.target('solar'), section)`. */
	target(id?: string): ProgressTarget {
		const key = this.#key(id);
		return { setProgress: (progress: number) => this.setProgress(key, progress) };
	}

	/** What a reel should show, 0..1. Held while it has no decoder, and applied when it does. */
	setProgress(progress: number): void;
	setProgress(id: string, progress: number): void;
	setProgress(a: string | number, b?: number): void {
		const key = typeof a === 'string' ? this.#key(a) : this.#key();
		const progress = (typeof a === 'string' ? b : a) as number;
		const entry = this.#entry(key);
		entry.progress = progress;
		if (entry.added) this.#pool.setProgress(key, progress);
	}

	/** The live handle, or null while a reel holds no decoder. Read it, do not keep it. */
	reel(id?: string): Reel | null {
		return this.#pool.reel(this.#key(id));
	}

	/** What the picker chose. Null until the pick lands, and for a reel given a `url`. */
	picked(id?: string): PickedReel | null {
		return this.#entry(this.#key(id)).picked;
	}

	/**
	 * Hand the planner distances measured your way, one per reel id, in whatever unit the reaches
	 * are set in. The first call turns the built-in measurement off for good.
	 */
	update(distances: Record<string, number>): void {
		this.#manual = true;
		if (this.#frame) cancelAnimationFrame(this.#frame);
		this.#frame = 0;
		this.#pool.update(distances);
	}

	/** Re-decode what is on screen: after a WebGL context restore, or a resize this did not see. */
	repaint(): void {
		this.#pool.repaint();
	}

	/**
	 * Dispose everything this made (decoders, canvases, sinks, observers, the frame loop) and
	 * nothing it was given. Afterwards `setProgress` throws, so unbind scroll drivers first.
	 */
	dispose(): void {
		if (this.#disposed) return;
		this.#disposed = true;
		if (this.#frame) cancelAnimationFrame(this.#frame);
		this.#frame = 0;
		for (const off of this.#offs) off();
		this.#offs = [];
		this.#pool.dispose();
		for (const entry of this.#entries.values()) {
			for (const off of entry.watching) off();
			entry.watching.length = 0;
			entry.observer?.disconnect();
			entry.sink?.dispose();
			entry.made?.remove();
		}
		this.#entries.clear();
		this.#order = [];
	}

	#draw(entry: Entry): void {
		const { onFrame } = entry.input;
		if (onFrame) {
			entry.base = onFrame;
			return;
		}
		const box = entry.box;
		if (!box) return;
		entry.poster = box.querySelector('img');
		let canvas = box.querySelector('canvas');
		if (!canvas) {
			if (typeof document === 'undefined') return;
			canvas = document.createElement('canvas');
			canvas.style.display = 'block';
			canvas.style.width = '100%';
			canvas.style.height = '100%';
			box.append(canvas);
			entry.made = canvas;
		}
		const sink = this.#sinkFor(canvas, entry.input.sink);
		entry.sink = sink;
		entry.base = sink.onFrame.bind(sink);
		if (typeof ResizeObserver === 'function') {
			entry.observer = new ResizeObserver(() => {
				if (sink.resize()) this.#pool.reel(entry.key)?.repaint();
			});
			entry.observer.observe(canvas);
		}
	}

	#add(entry: Entry, url: string): void {
		if (this.#disposed) return;
		this.#pool.add({
			id: entry.key,
			url,
			onFrame: entry.base ?? undefined,
			progress: entry.progress
		});
		entry.added = true;
		if (entry.attached) entry.handle = this.#pool.attach(entry.key, entry.attached);
		if (!this.#manual) this.#sync();
	}

	#repick(entry: Entry): void {
		const picked = entry.picked;
		const codec = picked?.variant?.codec;
		if (!picked || !codec || this.#disposed) return;
		entry.refused.add(codec);
		log(this.#logger, 'warn', 'W16', entry.key, picked.url, codec);
		const options = { ...this.#pick, ...entry.input.pick };
		const codecs = (options.codecs ?? picked.support.codecs).filter((c) => !entry.refused.has(c));
		pickReel(this.#ladder, entry.input.id, { ...options, codecs }).then(
			(next) => {
				if (this.#disposed || entry.picked !== picked) return;
				this.#pool.remove(entry.key);
				entry.added = false;
				entry.handle = null;
				entry.picked = next;
				if (next.url) this.#add(entry, next.url);
			},
			(error: unknown) => log(this.#logger, 'error', 'W13', error)
		);
	}

	#sync(): void {
		const distances: Record<string, number> = {};
		for (const entry of this.#entries.values()) {
			const from = entry.section ?? entry.box;
			distances[entry.key] = from ? distanceToViewport(from) : 0;
		}
		this.#pool.update(distances);
	}

	#loop(): void {
		if (typeof requestAnimationFrame !== 'function') return;
		const tick = () => {
			this.#sync();
			this.#frame = requestAnimationFrame(tick);
		};
		tick();
	}

	#key(id?: string): string {
		if (id !== undefined) return id;
		if (this.#order.length === 1) return this.#order[0];
		throw fail('E15', this.#order.join(','));
	}

	#entry(key: string): Entry {
		const entry = this.#entries.get(key);
		if (!entry) throw fail('E16', key);
		return entry;
	}
}
