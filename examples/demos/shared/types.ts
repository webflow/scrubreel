/**
 * What a host and a feature owe each other.
 *
 * A host answers "who owns the canvas and where does progress come from":
 * ScrollTrigger, Lenis, three.js, a framework wrapper. A feature answers
 * "what is being shown off": markers, the pool, progressive loading. Every
 * page in these demos is one of each. The code a page shows is a host's
 * `drive` and a feature's `setup`: library calls and nothing else. Everything
 * else here is the scaffolding around them.
 */
import type { PickedReel, PickReelOptions, Reel, Scrubreel } from '@webflow/scrubreel';

/** One reel's place on the page, as a host is handed it. */
export interface Picture {
	id: string;
	/**
	 * Every reel on the page. It picked the rungs, it owns the decoders, and
	 * unless the host draws for itself it has already put a canvas in the box
	 * and drawn on it. A host binds a driver to one of these and opens nothing.
	 */
	reels: Scrubreel;
	/** The scrolled element; its travel is the reel's 0..1. */
	section: HTMLElement;
	/** The pinned box the picture fills: the wrapper the reel was given. */
	stage: HTMLElement;
	/** The canvas in that box. Only a host that draws for itself has any use for it. */
	canvas: HTMLCanvasElement;
}

/** What a host answers for one picture: how to stop. */
export interface Driven {
	stop(): void;
}

export type Drive = (picture: Picture) => Driven;

/**
 * The native infinite scroll host's stage: a box the page is pinned inside.
 * The empty runway it scrolls is runway-scroll's, and runway-scroll inserts it.
 */
export interface Loop {
	box: HTMLElement;
	paper: HTMLElement;
	lap: HTMLElement;
	pictures: Picture[];
}

/** One reel on screen, for a feature. */
export interface Section {
	id: string;
	/**
	 * The URL opened, after any rewrite. Null for a reel with no rung this
	 * browser decodes, which never opens and keeps its poster: only a mount that
	 * allows one has such a reel.
	 */
	url: string | null;
	/** The scrolled element. On the loop host, a stand-in at the folded coordinate. */
	element: HTMLElement;
	stage: HTMLElement;
	/** Null while a pooled reel holds no decoder; read it, do not keep it. */
	readonly reel: Reel | null;
	picked: PickedReel;
	hud: HTMLElement;
	bar: HTMLElement;
	poster: HTMLImageElement;
}

export interface MountRequest {
	/** Reel ids from the ladder. One section each, in order. */
	ids: string[];
	/** The ladder. Default the main one. */
	manifest?: string;
	/** Narrow the pick, as the picker and the progressive feature do. */
	pick?: PickReelOptions;
	/**
	 * True where a reel with no rung this browser decodes is part of the
	 * subject, as it is for the picker. It is mounted like any other, never
	 * opens, and keeps its poster for good, which is what a page does with it.
	 * Otherwise the mount fails, since every other feature needs a decoder to
	 * show anything.
	 */
	allowUndecodable?: boolean;
	/**
	 * 'sections' is a tall scrolled element per reel, the shape a scroll driver
	 * wants. 'preview' is one short box for a feature whose subject is not the
	 * scroll. Default 'sections'.
	 */
	layout?: 'sections' | 'preview';
	/**
	 * The picture's size, for a feature whose subject is the size: `width` CSS
	 * pixels wide at most, in the shape `aspect`. A preview is that box. A
	 * section given one pins that box under the chooser for its scroll, where
	 * it would otherwise fill the screen. Default the stage's own width, at 16:9.
	 */
	size?: { width?: number; aspect?: number };
	/** Last chance to rewrite the URL, for a run that must download again. */
	urlFor?: (url: string) => string;
	/**
	 * Where a host that scrolls a box of its own starts: the `place` of the
	 * mount this one replaces. The page's own scroll needs none, since it
	 * outlives the mount.
	 */
	place?: number;
	/** Set by the page from the host, not by a feature. */
	draws?: 'wrapper' | 'own';
	/** False when the feature drives progress itself; the reel is then opened plainly, with no scroll binding. */
	scrollDriven?: boolean;
	/** Where a host puts a control of its own. */
	controls?: HTMLElement;
	/** False to leave the host's own controls out. */
	hostControls?: boolean;
}

export interface Mounted {
	sections: Section[];
	/** The page's reels, on `window.__demo` for the console. */
	reels: Scrubreel;
	/**
	 * How far a host that scrolls a box of its own has got, for a mount that
	 * replaces this one to start from. Undefined where the page's own scroll is
	 * the place.
	 */
	readonly place?: number;
	dispose(): void;
}

export interface Host {
	id: string;
	label: string;
	/**
	 * 'wrapper' lets `Scrubreel` put a canvas in the box and draw on it, which is
	 * what a page normally wants. 'own' is for a host whose whole point is owning
	 * the pixels — three.js, the framework components, `<scrub-reel>` — which
	 * takes the frames through `attach` instead.
	 */
	draws: 'wrapper' | 'own';
	/** The files under `hosts/` a page using this host would write; their code and imports are shown. */
	files: string[];
	/** One line: what this host is responsible for. */
	note: string;
	/** How many reels it can show at once. */
	maxSections: number;
	mount(root: HTMLElement, request: MountRequest): Promise<Mounted>;
}

export interface FeatureContext {
	host: Host;
	/** Buttons and selects, at the head of the card docked in the corner of the stage. */
	controls: HTMLElement;
	/** A table or a pre, under the controls in the same card. */
	readout: HTMLElement;
	/** Where sections go. */
	stage: HTMLElement;
	mount(request: MountRequest): Promise<Mounted>;
	/** Put something on `window.__demo` for the console. */
	expose(extra: Record<string, unknown>): void;
	/** Run on teardown, in reverse order. */
	cleanup(fn: () => void): void;
}

/** A setup: a function of one input, or of none, answering whatever its `run` needs. */
export type Setup = (...args: never[]) => unknown;

/**
 * A feature is also its source: the page cuts the body of `setup` out of
 * `features/<id>.ts` for the code panel, so the id is the file's name, and
 * `setup` holds nothing but library calls. Everything the page itself needs,
 * mounting, controls, readouts, lives in `run`, which is handed a `setup`: the
 * file's own, or the panel's edit of it, with the file's imports in scope
 * either way.
 */
export interface Feature<S extends Setup = Setup> {
	id: string;
	label: string;
	/** The problem it solves. One or two sentences. */
	why: string;
	/** How to work it and how to read what comes back. */
	how: string;
	/** 'fit' sizes the docked card to what it holds rather than to the standard column: a small table, or a wide one. */
	panel?: 'fit';
	/** Why this feature cannot run on that host, or null when it can. */
	blocks?(hostId: string): string | null;
	/**
	 * The few library calls this feature adds to the host's code, where it adds
	 * any: the editable half of the panel. Most add none — what they are about
	 * is what `Scrubreel` already does behind the constructor — and show that
	 * constructor and nothing else.
	 */
	setup?: S;
	/** Everything else, driven by what `setup` answers. */
	run(ctx: FeatureContext, setup: S): Promise<void>;
}
