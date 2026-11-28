import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSession } from './index';
import type { ReelManifest } from './manifest';
import { Scrubreel, type ScrubreelOptions } from './scrubreel';
import type { ReelSession } from './session';
import { fakeReel, FakeVideoDecoder, installFakeWebCodecs, mountReel, settle } from './testing';

/** Distances, for the tests that budget. The defaults are cut from a screen there is none of here. */
const REACH = { armReach: 260, releaseReach: 480, evictMargin: 60, step: 20 };

let restore: () => void;
let session: ReelSession;
let made: Scrubreel[];

beforeEach(() => {
	restore = installFakeWebCodecs();
	made = [];
	session = createSession({
		mode: 'main',
		logger: null,
		fetch: vi.fn(() => new Promise<Response>(() => {})) as unknown as typeof fetch
	});
});

afterEach(() => {
	for (const one of made) one.dispose();
	session.dispose();
	restore();
});

/** A reel whose bytes are already in the cache, so arming needs no network. */
function mounted(id: string): string {
	const url = `test://scrubreel/${id}.reel`;
	mountReel(
		session,
		url,
		fakeReel({ frameCount: 12, gop: 4, markers: [{ name: 'middle', start: 6 }] })
	);
	return url;
}

/**
 * A ladder holding one mounted reel, passed to `Scrubreel` already loaded: the
 * pick is the thing under test here, not the fetch that would carry it.
 */
function ladder(id: string): ReelManifest {
	return {
		reels: [
			{
				id,
				poster: `test://scrubreel/${id}-poster.jpg`,
				posterEnd: `test://scrubreel/${id}-poster-end.jpg`,
				width: 64,
				height: 36,
				variants: [{ width: 64, height: 36, codec: 'h264', file: mounted(id), bytes: 1000 }]
			}
		]
	};
}

/** Every Scrubreel a test makes is disposed with it, whatever the test does next. */
function scrubreel(options: ScrubreelOptions): Scrubreel {
	const one = new Scrubreel({ session, visibility: null, logger: null, ...options });
	made.push(one);
	return one;
}

describe('Scrubreel', () => {
	it('takes one reel, addressed without an id', async () => {
		const shown: number[] = [];
		const reels = scrubreel({ reels: { url: mounted('solo'), onFrame: (_f, i) => shown.push(i) } });
		reels.setProgress(0);
		await settle(20);

		expect(reels.ids).toEqual(['0']);
		expect(shown).toEqual([0]);
		expect(reels.reel()?.frameCount).toBe(12);
	});

	it('takes an array, and holds two of them at once without being asked', async () => {
		const shown: Record<string, number[]> = { a: [], b: [], c: [] };
		const reels = scrubreel({
			reels: ['a', 'b', 'c'].map((id) => ({
				id,
				url: mounted(id),
				onFrame: (_f: VideoFrame, i: number) => shown[id].push(i)
			})),
			// These three name no box and no section, so they tie at distance 0
			// and the budget hands its two slots to the first that asked.
			logger: null
		});
		for (const id of reels.ids) reels.setProgress(id, 0);
		await settle(20);

		expect(reels.ids).toEqual(['a', 'b', 'c']);
		expect(reels.reel('a')).not.toBeNull();
		expect(reels.reel('b')).not.toBeNull();
		expect(reels.reel('c')).toBeNull();
		expect(shown).toEqual({ a: [0], b: [0], c: [] });
	});

	it('says so when more reels than the budget have nothing to measure', () => {
		const warn = vi.fn();
		scrubreel({
			reels: ['a', 'b', 'c'].map((id) => ({ id, url: mounted(id), onFrame: () => {} })),
			logger: { warn }
		});
		expect(warn).toHaveBeenCalledWith('W12', 'a,b,c', 2);
	});

	it('leaves a reel three screens down closed until it is approached', async () => {
		// The budget is not opt-in, so the distance is taken from the section and
		// a reel far below the fold spends no decoder on arrival.
		const far = { nodeType: 1, getBoundingClientRect: () => ({ top: 9000, bottom: 12000 }) };
		const reels = scrubreel({
			reels: { url: mounted('solo'), section: far as unknown as HTMLElement, onFrame: () => {} },
			...REACH
		});
		reels.setProgress(0);
		await settle(20);
		expect(reels.reel()).toBeNull();

		reels.update({ 0: 0 });
		await settle(20);
		expect(reels.reel()).not.toBeNull();
	});

	it('moves the budget with maxActive', async () => {
		const reels = scrubreel({
			reels: ['a', 'b', 'c'].map((id) => ({ id, url: mounted(id), onFrame: () => {} })),
			maxActive: 1,
			...REACH
		});
		reels.update({ a: 0, b: 600, c: 900 });
		await settle(20);
		expect(reels.reel('a')).not.toBeNull();
		expect(reels.reel('b')).toBeNull();

		reels.update({ a: 900, b: 0, c: 600 });
		await settle(20);
		expect(reels.reel('a')).toBeNull();
		expect(reels.reel('b')).not.toBeNull();
	});

	it('refuses an id-less call when it holds more than one reel', () => {
		const reels = scrubreel({
			reels: [
				{ id: 'a', url: mounted('a') },
				{ id: 'b', url: mounted('b') }
			]
		});
		expect(() => reels.setProgress(0.5)).toThrow(/E15 a,b/);
		expect(() => reels.setProgress('a', 0.5)).not.toThrow();
	});

	it('picks from a manifest, and holds what was attached while the pick was in flight', async () => {
		const shown: number[] = [];
		const reels = scrubreel({
			reels: 'hero',
			manifest: ladder('hero'),
			pick: { codecs: ['h264'] }
		});
		// Attached and driven before the pick has landed.
		const handle = reels.attach((_f, i) => shown.push(i));
		handle.setProgress(0);
		expect(reels.reel()).toBeNull();

		await reels.ready;
		await settle(20);
		expect(reels.picked()?.variant?.codec).toBe('h264');
		expect(shown).toEqual([0]);
	});

	it('picks again without a codec whose rung the decoder refuses (E5), and says so', async () => {
		// The probe passes for h265, but this rung's own config does not: a level the decoder lacks.
		const refused = 'hvc1.1.6.L153.90';
		FakeVideoDecoder.supported = (config) => config.codec !== refused;
		const h265 = 'test://scrubreel/split-h265.reel';
		const h264 = 'test://scrubreel/split-h264.reel';
		mountReel(session, h265, fakeReel({ frameCount: 12, gop: 4, codec: refused }));
		mountReel(session, h264, fakeReel({ frameCount: 12, gop: 4 }));
		const manifest: ReelManifest = {
			reels: [
				{
					id: 'split',
					poster: 'test://scrubreel/split-poster.jpg',
					posterEnd: 'test://scrubreel/split-poster-end.jpg',
					width: 64,
					height: 36,
					variants: [
						{ width: 64, height: 36, codec: 'h265', file: h265, bytes: 500 },
						{ width: 64, height: 36, codec: 'h264', file: h264, bytes: 1000 }
					]
				}
			]
		};
		const warn = vi.fn();
		const shown: number[] = [];
		const reels = scrubreel({
			reels: { id: 'split', onFrame: (_f, i) => shown.push(i) },
			manifest,
			pick: { codecs: ['h265', 'h264'] },
			logger: { warn }
		});
		reels.setProgress(0);
		await reels.ready;
		await settle(40);

		expect(warn).toHaveBeenCalledTimes(1);
		expect(warn).toHaveBeenCalledWith('W16', 'split', h265, 'h265');
		expect(reels.picked()?.variant?.codec).toBe('h264');
		expect(reels.reel()?.url).toBe(h264);
		expect(shown).toEqual([0]);
	});

	it('picks once and says nothing when the picked rung decodes', async () => {
		const warn = vi.fn();
		const reels = scrubreel({
			reels: 'hero',
			manifest: ladder('hero'),
			pick: { codecs: ['h264'] },
			logger: { warn }
		});
		reels.setProgress(0);
		await reels.ready;
		await settle(20);
		expect(reels.reel()?.state).toBe('ready');
		expect(warn).not.toHaveBeenCalled();
	});

	it('resolves for a reel with no rung this browser decodes, and never opens it', async () => {
		const reels = scrubreel({ reels: 'hero', manifest: ladder('hero'), pick: { codecs: [] } });
		await expect(reels.ready).resolves.toBeUndefined();
		expect(reels.picked()?.variant).toBeNull();
		expect(reels.reel()).toBeNull();
	});

	it('hands the frames back when an attached consumer is disposed', async () => {
		const base: number[] = [];
		const over: number[] = [];
		const reels = scrubreel({ reels: { url: mounted('solo'), onFrame: (_f, i) => base.push(i) } });
		const handle = reels.attach((_f, i) => over.push(i));
		reels.setProgress(0);
		await settle(20);
		expect(over).toEqual([0]);
		expect(base).toEqual([]);

		handle.dispose();
		reels.setProgress(1);
		await settle(20);
		expect(base).toEqual([11]);
		expect(over).toEqual([0]);
	});

	/**
	 * A box and the canvas it already holds, distinct per name so a test can say
	 * which reel drew where. Node has no DOM, and this is all `#draw` reads.
	 */
	function box(name: string) {
		const canvas = { name };
		return {
			el: {
				nodeType: 1,
				querySelector: (what: string) => (what === 'img' ? null : canvas),
				getBoundingClientRect: () => ({ top: 0, bottom: 600 })
			} as unknown as HTMLElement,
			canvas
		};
	}

	/** A sink that draws nowhere and records the canvas it was handed. */
	function sinkSpy(into: unknown[]) {
		return (given: HTMLCanvasElement) => {
			into.push(given);
			return { onFrame: () => {}, resize: () => false, clear: () => {}, dispose: () => {} };
		};
	}

	it('refuses a wrapper count that is not the reel count', () => {
		const one = box('one');
		const two = box('two');
		// The case that used to pass silently: the first reel got the box and the
		// rest got nothing, drew nowhere, and measured 0 forever.
		expect(() =>
			scrubreel({
				wrapper: one.el,
				reels: [
					{ id: 'a', url: mounted('a') },
					{ id: 'b', url: mounted('b') }
				]
			})
		).toThrow(/E14 1 2\b/);
		expect(() =>
			scrubreel({
				wrapper: [one.el, two.el, box('three').el],
				reels: [
					{ id: 'a', url: mounted('a') },
					{ id: 'b', url: mounted('b') }
				]
			})
		).toThrow(/E14 3 2\b/);
	});

	it('pairs one box to each reel, in the order they were given', async () => {
		const first = box('first');
		const second = box('second');
		const sinks: unknown[] = [];
		scrubreel({
			wrapper: [first.el, second.el],
			reels: [
				{ id: 'a', url: mounted('a') },
				{ id: 'b', url: mounted('b') }
			],
			sink: sinkSpy(sinks)
		});
		expect(sinks).toEqual([first.canvas, second.canvas]);
	});

	it("takes each reel's own wrapper, with no page wrapper at all", async () => {
		const solar = box('solar');
		const rail = box('rail');
		const sinks: unknown[] = [];
		scrubreel({
			reels: [
				{ id: 'solar', url: mounted('solar'), wrapper: solar.el },
				{ id: 'rail', url: mounted('rail'), wrapper: rail.el }
			],
			sink: sinkSpy(sinks)
		});
		expect(sinks).toEqual([solar.canvas, rail.canvas]);
	});

	it('warns when a wrapper selector matched nothing', () => {
		const warned: string[] = [];
		const had = 'document' in globalThis;
		Object.defineProperty(globalThis, 'document', {
			value: { querySelectorAll: () => [] },
			configurable: true
		});
		try {
			scrubreel({
				wrapper: '#nowhere',
				reels: { id: 'a', url: mounted('a') },
				logger: { warn: (...said) => warned.push(said.join(' ')) }
			});
		} finally {
			if (!had) delete (globalThis as { document?: unknown }).document;
		}
		expect(warned).toEqual(['W8 #nowhere']);
	});

	it("warns when a reel's own wrapper or section selector matched nothing", () => {
		const warned: string[] = [];
		const had = 'document' in globalThis;
		Object.defineProperty(globalThis, 'document', {
			value: { querySelectorAll: () => [] },
			configurable: true
		});
		try {
			scrubreel({
				reels: { id: 'a', url: mounted('a'), wrapper: '#no-box', section: '#no-section' },
				logger: { warn: (...said) => warned.push(said.join(' ')) }
			});
		} finally {
			if (!had) delete (globalThis as { document?: unknown }).document;
		}
		expect(warned).toEqual(['W10 #no-box a', 'W11 #no-section a']);
	});

	it('logs a pick that fails, as well as rejecting ready', async () => {
		const errors: Array<[string, unknown]> = [];
		const reels = scrubreel({
			reels: 'missing',
			manifest: ladder('hero'),
			logger: { error: (message, error) => errors.push([message, error]) }
		});

		await expect(reels.ready).rejects.toThrow(/E19 missing/);
		await settle();
		expect(errors).toHaveLength(1);
		expect(errors[0]![0]).toBe('W13');
		expect(String(errors[0]![1])).toContain('E19 missing');
	});

	it('takes the canvas and the poster out of the wrapper, and lifts the poster', async () => {
		// Stand-ins for the box and its two children: node has no DOM, and these
		// are all that is read of them.
		let hidden = false;
		let lifts = 0;
		const poster = {
			src: '',
			getAttribute: () => null,
			get hidden() {
				return hidden;
			},
			set hidden(value: boolean) {
				lifts++;
				hidden = value;
			}
		};
		const canvas = {};
		const wrapper = {
			nodeType: 1,
			querySelector: (what: string) => (what === 'img' ? poster : canvas),
			// The budget measures this box every frame, so it needs a place to be.
			getBoundingClientRect: () => ({ top: 0, bottom: 600 })
		} as unknown as HTMLElement;
		const sinks: unknown[] = [];
		const reels = scrubreel({
			wrapper,
			reels: 'hero',
			manifest: ladder('hero'),
			pick: { codecs: ['h264'] },
			// The 2D sink wants a real canvas; the wiring is what is under test.
			sink: (given) => {
				sinks.push(given);
				return { onFrame: () => {}, resize: () => false, clear: () => {}, dispose: () => {} };
			}
		});
		expect(sinks).toEqual([canvas]);

		// The frames go to a consumer that arrived later and knows nothing about
		// the poster, which is the case that would otherwise leave it up.
		reels.attach(() => {});
		await reels.ready;
		expect(poster.src).toBe('test://scrubreel/hero-poster.jpg');
		expect(poster.hidden).toBe(false);

		reels.setProgress(0);
		await settle(20);
		expect(poster.hidden).toBe(true);

		// Once: the frames after the first leave it as it is, so a scrub does not
		// restyle it on every frame.
		reels.setProgress(0.5);
		await settle(20);
		reels.setProgress(1);
		await settle(20);
		expect(lifts).toBe(1);
	});

	it('disposes the decoders it opened', async () => {
		const reels = scrubreel({ reels: { url: mounted('solo'), onFrame: () => {} } });
		reels.setProgress(0);
		await settle(20);
		const reel = reels.reel()!;
		expect(reel.state).not.toBe('disposed');

		reels.dispose();
		expect(reel.state).toBe('disposed');
	});
});
