import { attachKeyboard } from './a11y';
import type { Reel } from './handle';
import { session as defaultSession } from './default-session';
import type { ReelCodec } from './manifest';
import { pickReel, type PickedReel } from './pick';
import { poolFrom, type Pooled } from './internal/pooled';
import { fail, log, ReelError } from './log';
import type { ReelPool } from './pool';
import type { Scrubreel } from './scrubreel';
import type { ReelSession } from './session';
import { createCanvasSink, loadWebGLSink, type CanvasFit, type CanvasSink } from './sink';

const ATTRIBUTES = [
	'src',
	'manifest',
	'reel',
	'base',
	'progress',
	'fit',
	'poster',
	'label'
] as const;

/**
 * `<scrub-reel>`: a reel as an element. Register it once with `defineScrubReel()`, and size it
 * with CSS: it has no height of its own.
 *
 * ```html
 * <scrub-reel manifest="/reels/manifest.json" reel="hero" progress="0.3"></scrub-reel>
 * ```
 *
 * Give it `src` (a `.reel` URL), or `manifest` with an optional `reel` id (default: its first reel)
 * and `base`, and drive `progress`. It picks the rung, draws to its own canvas, hides the poster on
 * the first frame and is keyboard-scrubbable. `fit`, `poster` and `label` (the `aria-label`) are
 * optional. Changing any attribute but `progress` and `poster` re-opens the reel.
 *
 * It dispatches `reel-ready` (detail: the `Reel`) and `reel-error` (detail: the `Error`). When it
 * opens the reel itself, it also dispatches `reel-frame` (detail: the frame index) on every frame
 * shown. A rung picked from `manifest` that the decoder refuses (`E5`) is picked again without
 * its codec, with a `W16` warning, and `reel-error` fires only when no rung is left. `reel-error` also fires, with a "reel disposed" error, when the element restarts or leaves
 * the page before its reel is ready, which an element already in the markup does as it upgrades.
 *
 * With `pool` or `reels` the `poster` attribute is not shown, and `reel-ready` fires on each
 * re-arm.
 */
export class ScrubReelElement extends HTMLElement {
	static observedAttributes = ATTRIBUTES;

	/**
	 * The session to open reels on. Default: the library's default session. It is read when the
	 * element starts, so set it before connecting.
	 */
	session: ReelSession | null = null;

	#pool: ReelPool | null = null;

	/**
	 * Hand the decoder to a pool; the element keeps only the canvas. The `reel` attribute names
	 * the reel in the pool, and `src` and `manifest` are then ignored; without it the pool is
	 * ignored and the element opens `src` or `manifest` itself. Setting it on a connected element
	 * restarts it.
	 */
	get pool(): ReelPool | null {
		return this.#pool;
	}

	set pool(value: ReelPool | null) {
		if (value === this.#pool) return;
		this.#pool = value;
		if (this.isConnected) void this.#start();
	}

	#reels: Scrubreel | null = null;

	/**
	 * Hand the page's `Scrubreel` over; the element keeps only the canvas. The `reel` attribute
	 * names which of its reels, and may be left off when it holds one. `src` and `manifest` are
	 * ignored. Set it or `pool`, not both. Setting it on a connected element restarts it.
	 */
	get reels(): Scrubreel | null {
		return this.#reels;
	}

	set reels(value: Scrubreel | null) {
		if (value === this.#reels) return;
		this.#reels = value;
		if (this.isConnected) void this.#start();
	}

	#canvas: HTMLCanvasElement;
	#poster: HTMLImageElement;
	#reel: Reel | null = null;
	#sink: CanvasSink | null = null;
	#detachKeyboard: (() => void) | null = null;
	#observer: ResizeObserver | null = null;
	#generation = 0;
	#offPool: Array<() => void> = [];
	#detach: (() => void) | null = null;
	#pooled = false;
	#refused = new Set<ReelCodec>();
	#refusedFor = '';

	constructor() {
		super();
		const root = this.attachShadow({ mode: 'open' });
		root.innerHTML = `<style>
	:host { display: block; position: relative; overflow: hidden; }
	canvas, img { position: absolute; inset: 0; width: 100%; height: 100%; }
	img { object-fit: cover; }
	img[hidden] { display: none; }
</style><img alt="" hidden><canvas></canvas>`;
		this.#poster = root.querySelector('img')!;
		this.#canvas = root.querySelector('canvas')!;
	}

	/** The live handle. null until one opens, and while a pooled reel holds no decoder. */
	get reel(): Reel | null {
		return this.#reel;
	}

	/** The `progress` attribute, 0..1. Setting it scrubs the reel. */
	get progress(): number {
		return Number(this.getAttribute('progress') ?? 0);
	}

	set progress(value: number) {
		this.setAttribute('progress', String(value));
	}

	connectedCallback(): void {
		void this.#start();
	}

	disconnectedCallback(): void {
		this.#stop();
	}

	attributeChangedCallback(name: string, oldValue: string | null, newValue: string | null): void {
		if (oldValue === newValue) return;
		if (name === 'progress') {
			this.#apply(Number(newValue ?? 0));
			return;
		}
		if (name === 'poster') {
			if (newValue) this.#poster.src = newValue;
			return;
		}
		if (this.isConnected) void this.#start();
	}

	#apply(progress: number): void {
		const footing = this.#footing();
		if (footing) footing.setProgress(progress);
		else this.#reel?.setProgress(progress);
	}

	#footing(): Pooled | null {
		return poolFrom({
			pool: this.pool ?? undefined,
			reels: this.reels ?? undefined,
			reelId: this.getAttribute('reel') ?? undefined
		});
	}

	async #start(): Promise<void> {
		this.#stop();
		const generation = ++this.#generation;
		const session = this.session ?? defaultSession();
		const fit = (this.getAttribute('fit') as CanvasFit | null) ?? undefined;
		let url = this.getAttribute('src');
		const posterAttr = this.getAttribute('poster');
		if (posterAttr) this.#poster.src = posterAttr;

		const footing = this.#footing();
		if (footing) {
			this.#startPooled(footing, fit);
			return;
		}

		let picked: PickedReel | null = null;
		try {
			if (!url) {
				const manifestUrl = this.getAttribute('manifest');
				if (!manifestUrl) return;
				const id = this.getAttribute('reel') ?? undefined;
				const base = this.getAttribute('base') ?? undefined;
				const asked = `${manifestUrl} ${id ?? ''} ${base ?? ''}`;
				if (asked !== this.#refusedFor) {
					this.#refused.clear();
					this.#refusedFor = asked;
				}
				picked = await pickReel(manifestUrl, id, { base });
				if (this.#refused.size) {
					const codecs = picked.support.codecs.filter((c) => !this.#refused.has(c));
					picked = await pickReel(manifestUrl, id, { base, codecs });
				}
				if (generation !== this.#generation) return;
				if (!posterAttr) this.#poster.src = picked.poster;
				this.#poster.hidden = false;
				if (!picked.url) {
					this.dispatchEvent(new CustomEvent('reel-error', { detail: fail('E33') }));
					return;
				}
				if (picked.variant?.alpha === 'stacked') void loadWebGLSink().catch(() => {});
				url = picked.url;
			} else if (posterAttr) {
				this.#poster.hidden = false;
			}

			this.#sink = createCanvasSink(this.#canvas, { fit });
			const reel = session.open(url, {
				onFrame: this.#sink.onFrame,
				initialProgress: this.progress
			});
			this.#reel = reel;
			this.#detachKeyboard = attachKeyboard(reel, this, {
				label: this.getAttribute('label') ?? undefined
			});
			this.#observer = new ResizeObserver(() => {
				if (this.#sink?.resize()) reel.repaint();
			});
			this.#observer.observe(this.#canvas);
			reel.on('shown', (index) =>
				this.dispatchEvent(new CustomEvent('reel-frame', { detail: index }))
			);
			reel.firstFrame.then(
				() => {
					if (this.#reel === reel) this.#poster.hidden = true;
				},
				() => {}
			);
			const opened = url;
			const codec = picked?.variant?.codec;
			reel.ready.then(
				() => this.dispatchEvent(new CustomEvent('reel-ready', { detail: reel })),
				(error) => {
					const refused = error instanceof ReelError && error.code === 'E5';
					if (picked && codec && refused && generation === this.#generation) {
						this.#refused.add(codec);
						log(session.logger, 'warn', 'W16', picked.id, opened, codec);
						void this.#start();
						return;
					}
					this.dispatchEvent(new CustomEvent('reel-error', { detail: error }));
				}
			);
		} catch (error) {
			this.dispatchEvent(new CustomEvent('reel-error', { detail: error }));
		}
	}

	#startPooled(footing: Pooled, fit: CanvasFit | undefined): void {
		const { pool, reelId: id } = footing;
		this.#pooled = true;
		const sink = createCanvasSink(this.#canvas, { fit });
		this.#sink = sink;
		const attached = footing.attach((frame, index, header) => {
			sink.onFrame(frame, index, header);
			this.#poster.hidden = true;
		});
		this.#detach = () => attached.dispose();
		const sync = (which: string) => {
			if (which !== id) return;
			this.#reel = pool.reel(id);
			this.#detachKeyboard?.();
			this.#detachKeyboard = this.#reel
				? attachKeyboard(this.#reel, this, { label: this.getAttribute('label') ?? undefined })
				: null;
		};
		sync(id);
		this.#offPool = [
			pool.on('arm', sync),
			pool.on('release', sync),
			pool.on('fail', (which, error) => {
				sync(which);
				if (which === id) this.dispatchEvent(new CustomEvent('reel-error', { detail: error }));
			}),
			pool.on('ready', (which, reel) => {
				sync(which);
				if (which === id) this.dispatchEvent(new CustomEvent('reel-ready', { detail: reel }));
			})
		];
		this.#observer = new ResizeObserver(() => {
			if (sink.resize()) pool.reel(id)?.repaint();
		});
		this.#observer.observe(this.#canvas);
		footing.setProgress(this.progress);
	}

	#stop(): void {
		this.#generation++;
		this.#observer?.disconnect();
		this.#observer = null;
		this.#detachKeyboard?.();
		this.#detachKeyboard = null;
		for (const off of this.#offPool) off();
		this.#offPool = [];
		this.#detach?.();
		this.#detach = null;
		if (!this.#pooled) this.#reel?.dispose();
		this.#pooled = false;
		this.#reel = null;
		this.#sink?.dispose();
		this.#sink = null;
	}
}

/**
 * Register the element, as `<scrub-reel>` by default. Calling it again with the same name does
 * nothing; the class cannot be registered under a second name. Nothing registers on import, but
 * the module needs `HTMLElement`: import it in the browser only.
 */
export function defineScrubReel(name = 'scrub-reel'): void {
	if (!customElements.get(name)) customElements.define(name, ScrubReelElement);
}
